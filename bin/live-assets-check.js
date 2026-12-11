#!/usr/bin/env node
/**
 * Asks the DEPLOYED site for every asset the landing references, and reads what
 * comes back off the wire.
 *
 * Both halves of the 2026-08-27 hero-video failure were invisible to every
 * check that existed:
 *
 *   1. functions/_middleware.js answered /brand/outpost-hero-loop-v4.mp4 with
 *      its HTML password page at status 200. A <video> given an HTML body does
 *      not throw — devtools showed a green 200 and the hero rendered nothing.
 *   2. The mp4 had `moov` at byte 19,046,735, after 19MB of `mdat`, so no
 *      player could start before downloading the whole file.
 *
 * test/ now catches both against dist/. This catches them against production,
 * because this repository's most repeated defect is "fixed in git, not live" —
 * migrations sat unapplied for three days while the code that needed them was
 * green, and the landing served an old build for a week.
 *
 * ---------------------------------------------------------------------------
 * 2026-09-04 — THE GATE THAT COULD NOT FAIL, and what replaced it.
 *
 * This file is the last step of `npm run deploy` ("deploy:cf": wrangler pages
 * deploy … && sleep 25 && npm run live-assets-check). Its whole job is to
 * refuse a deploy that did not land. Measured tonight, it could not:
 *
 *   - sessiontwin.ai sits behind SITE_GATE_PASSWORD. public/_routes.json and
 *     dist/_routes.json are BOTH {include:["/*"], exclude:[]} today, so the
 *     door answers every path. (The comment at functions/_middleware.js:22
 *     saying "Media is excluded in _routes.json now" is stale — nothing is
 *     excluded. The asset-404 branch is the only thing holding.)
 *   - So a stranger's asset request returns 404 text/plain, always.
 *   - The old code recorded that 404 as `ok`, printed "All 15 live checks
 *     passed" (14 landing assets + the door), and exited 0. Every green run
 *     of this gate was the gate confirming the door was shut. It never once
 *     looked at the build.
 *
 * A gate that cannot fail is worse than no gate, because it licenses the
 * action. `npm run deploy` exited 0 on a Pages deploy that served stale assets.
 *
 * There is a second, quieter half to the same defect. Even with the door open,
 * every path this check knew about — /brand/mark.svg, the clearline cast pngs,
 * outpost-hero-loop-v4.mp4 — has the SAME URL in every build. Fetching them
 * proves *some* build is live. It cannot distinguish the build just built from
 * the one from a week ago. Build identity needed a content-addressed
 * observable, and this check had none.
 *
 * WHAT DISTINGUISHES "THE NEW BUILD IS LIVE" FROM "I LEARNED NOTHING".
 *
 * Vite writes /assets/index-<hash>.js, /assets/index-<hash>.css and friends,
 * where <hash> is derived from the bytes of THIS build. Fetch one of those
 * URLs from production and compare sha256 against the local dist file:
 *   - 200 with matching bytes  -> this exact build is on the origin. PASS.
 *   - 404, or different bytes  -> it is not. FAIL.
 * That is the only observable on the Pages origin that carries build identity,
 * and it is only reachable with the door open.
 *
 * THREE OUTCOMES, NOT TWO. The door being shut is the normal, intended state,
 * so "fail whenever the door is shut" would be as wrong as "pass whenever the
 * door is shut". The honest verdicts are:
 *
 *   PASS         exit 0  a content-addressed artifact from this build was
 *                        fetched from BASE and matched byte-for-byte.
 *   FAIL         exit 1  positive evidence of a defect: an asset served as
 *                        HTML, a wrong content-type, a non-faststart mp4, a
 *                        build artifact missing or different on the origin, or
 *                        a second origin reporting a different commit.
 *   NOT_MEASURED exit 3  the door prevented measurement. Says so, loudly, and
 *                        names the one thing that would fix it.
 *   (BROKEN      exit 2  the check itself could not run — dist missing, scan
 *                        returned nothing. Never says "the assets are fine".)
 *
 * HOW TO GET A PASS OUT OF A SHUT DOOR. Set SITE_GATE_PASSWORD (the same Pages
 * secret) in the environment that runs the deploy. This check then mints the
 * gate cookie with functions/_middleware.js's own gateToken() — imported, not
 * reimplemented, so the recipe cannot drift — walks through the door and
 * measures the real build. Without the password there is nothing on the Pages
 * origin that carries build identity, and the answer is NOT_MEASURED. That is
 * the correct output, not a workaround.
 *
 * THE SECOND ORIGIN. The Supabase `health` function is not behind the Pages
 * gate. If it grows a build/commit marker (a handoff, 2026-09-04), this check
 * reads it. It is corroboration only: health is deployed by `deploy:supabase`,
 * a different command against a different origin, so a matching marker can
 * never manufacture a PASS about the Pages build. A MISMATCHING marker is
 * positive evidence something did not land, and that does fail. Evidence of
 * failure is admissible from a weaker source; evidence of success is not.
 *
 * Usage: node bin/live-assets-check.js [base-url]
 * Env:   SITE_GATE_PASSWORD    opens the door so the build can be measured
 *        SITE_GATE_SALT        the same Pages secret, when the deploy sets one
 *        SITE_GATE_VERSION     the same Pages secret, when the deploy sets one
 *        LIVE_BASE             origin to check (no default: unset, NOT_MEASURED, exit 3)
 *        LIVE_HEALTH_URL       second-origin health endpoint (optional)
 *        LIVE_EXPECTED_COMMIT  overrides `git rev-parse HEAD` (optional)
 */
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gateToken } from "../functions/_middleware.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/* The origin is configuration (2026-10-24). It defaulted to the hosted
 * product's own site, so a self-hoster's `npm run deploy:cf` ended by
 * measuring somebody else's deploy. Unset is NOT_MEASURED by name. */
const BASE = String(process.argv[2] || process.env.LIVE_BASE || "").trim().replace(/\/$/, "");
if (!BASE) {
  console.error("live-assets-check: NOT_MEASURED — no origin to check. Pass it as the first argument or set LIVE_BASE\n"
    + "  (LIVE_BASE=https://office.example.com npm run live-assets-check).");
  process.exit(3);
}
const DIST = join(ROOT, "dist");
const LANDING = join(DIST, "index.html");

/** Must match COOKIE in functions/_middleware.js. If it ever drifts, the door
 *  stays shut to us and the verdict is NOT_MEASURED — it can never become a
 *  false PASS. gateToken() is imported rather than copied for the same reason. */
const GATE_COOKIE = "st_site_ok";

const EXPECTED_TYPE = {
  mp4: /video\/mp4/, webm: /video\/webm/, mov: /video\/quicktime/,
  png: /image\/png/, jpg: /image\/jpe?g/, jpeg: /image\/jpe?g/,
  webp: /image\/webp/, avif: /image\/avif/, gif: /image\/gif/,
  svg: /image\/svg/, ico: /image\/(x-icon|vnd\.microsoft\.icon)/,
  ttf: /font|octet-stream/, otf: /font|octet-stream/,
  woff: /font/, woff2: /font/,
  webmanifest: /manifest|json/,
};

const failures = [];
const notes = [];
/** Reasons a claim this check is supposed to make was not made at all. These
 *  are not failures and they are not passes — they are the third state, and
 *  collapsing them into either of the other two is the defect this file was
 *  rewritten to remove. */
const unmeasured = [];
/** Observations that carry build identity. PASS requires at least one. */
const proofs = [];

function fail(what, detail) {
  failures.push(`${what}\n    ${detail}`);
}

/** The gate cookie for this run, once we have proved it opens the door. */
let COOKIE = null;
const auth = (extra = {}) => (COOKIE ? { ...extra, cookie: COOKIE } : { ...extra });

function landingAssets() {
  if (!existsSync(LANDING)) {
    console.error("dist/index.html is missing — run `node bin/prepare.js` first.");
    process.exit(2);
  }
  const html = readFileSync(LANDING, "utf8");
  const paths = new Set();
  for (const m of html.matchAll(/(?:src|href)="(\/[^"#]+)"|url\("(\/[^"#)]+)"/g)) {
    const raw = m[1] || m[2];
    const ext = raw.split("?")[0].split(".").pop().toLowerCase();
    if (EXPECTED_TYPE[ext]) paths.add(raw);
  }
  return [...paths];
}

/**
 * The content-addressed half of the build. Vite writes /assets/<name>-<hash>.<ext>
 * where the hash comes from the bytes, so the URL itself is a build identity:
 * a previous deploy does not have this filename at all.
 *
 * Deliberately narrow — only paths under /assets/ that (a) some built HTML
 * actually references and (b) exist on disk in dist/. A path that is present
 * in every build (the landing's mp4, the brand mark) is not listed here no
 * matter how important it is, because fetching it proves nothing about WHICH
 * build answered.
 */
function buildArtifacts() {
  const referenced = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.endsWith(".html")) continue;
      const html = readFileSync(full, "utf8");
      for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"#?]+)"/g)) {
        referenced.add(m[1]);
      }
    }
  };
  walk(DIST);

  const artifacts = [];
  for (const path of [...referenced].sort()) {
    const local = join(DIST, path.slice(1));
    if (!existsSync(local)) continue;
    const bytes = readFileSync(local);
    artifacts.push({
      path,
      sha: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      from: relative(ROOT, local),
    });
  }
  return artifacts;
}

/**
 * The head of the file, without downloading the rest. A server that ignores
 * Range answers 200 with the whole body, so read a chunk and cancel rather
 * than buffering however many megabytes it decided to send.
 */
async function firstBytes(url, n) {
  const res = await fetchWithRetry(url, { headers: auth({ Range: `bytes=0-${n - 1}` }) });
  const chunks = [];
  let got = 0;
  const reader = res.body.getReader();
  while (got < n) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    got += value.length;
  }
  await reader.cancel().catch(() => {});
  return { status: res.status, head: Buffer.concat(chunks).subarray(0, n) };
}

/** The first 64 bytes carry the top-level atom types for a faststart file. */
function atomTypesIn(buffer) {
  const types = [];
  for (let i = 4; i + 4 <= buffer.length; i += 1) {
    const word = buffer.toString("latin1", i, i + 4);
    if (/^(ftyp|moov|mdat|free|skip|wide|mfra)$/.test(word)) types.push(word);
  }
  return types;
}

/**
 * A transport error is not a product failure. Firing all fifteen requests at
 * once made Cloudflare reset connections and the check reported seven false
 * failures — which is worse than no check, because the next real one gets
 * waved away too. Retry the transport, never the verdict.
 */
async function fetchWithRetry(url, init, tries = 3) {
  let last;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    try {
      return await fetch(url, init);
    } catch (err) {
      last = err;
      if (attempt < tries) await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  throw last;
}

/** Headers are all we wanted; releasing the socket keeps the edge from shedding
 *  the connections behind it. */
async function drop(res) {
  await res.body?.cancel().catch(() => {});
}

/** Keep concurrency low enough that the edge does not shed our connections. */
async function inBatches(items, size, worker) {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(worker));
  }
}

/**
 * What a stranger with no cookie receives. This is the 2026-08-27 guard and it
 * is a real claim — it is just not a claim about the build. A gated asset gets
 * a bodyless 404; anything else, and especially an HTML 200, is a failure.
 */
async function doorContract(path) {
  let res;
  try {
    res = await fetchWithRetry(`${BASE}${path}`, { redirect: "follow" });
  } catch (err) {
    fail(`${path} — request failed after 3 attempts`, String(err));
    return;
  }
  const type = res.headers.get("content-type") || "(none)";
  await drop(res);

  // 2026-08-28: an exclude prefix skipped the door and Cloudflare fell back to
  // index.html, so /brand/anything was the landing. Media must meet the door.
  // A stranger with no cookie never sees the film — gatePage() loads nothing.
  if (res.status === 200 && /text\/html/.test(type)) {
    fail(
      `${path} — served as HTML`,
      "This is the exact 2026-08-27 failure: the site gate is answering an asset " +
        "request with its password page at 200. The browser fails silently.",
    );
    return;
  }
  if (res.status === 404 && /text\/plain/.test(type)) {
    notes.push(`  ok  ${path}  door 404 — not a silent HTML 200 (contract held; says nothing about the build)`);
    return;
  }
  fail(
    `${path} — unexpected while the door is shut`,
    `HTTP ${res.status}, content-type ${type}. A closed door answers a gated ` +
      "asset with a bodyless 404, never with the file and never with a page.",
  );
}

/** The asset itself, read off the wire. Requires the door to be open to us. */
async function measureAsset(path) {
  const ext = path.split("?")[0].split(".").pop().toLowerCase();
  let res;
  try {
    res = await fetchWithRetry(`${BASE}${path}`, { redirect: "follow", headers: auth() });
  } catch (err) {
    fail(`${path} — request failed after 3 attempts`, String(err));
    return;
  }
  const type = res.headers.get("content-type") || "(none)";
  const length = Number(res.headers.get("content-length") || 0);
  await drop(res);

  if (res.status !== 200) {
    fail(`${path} — HTTP ${res.status}`, `expected 200, content-type ${type}`);
    return;
  }
  if (/text\/html/.test(type)) {
    fail(
      `${path} — served as HTML`,
      "This is the exact 2026-08-27 failure: the site gate is answering an asset " +
        "request with its password page at 200. The browser fails silently.",
    );
    return;
  }
  if (!EXPECTED_TYPE[ext].test(type)) {
    fail(`${path} — wrong content-type`, `got ${type}, expected to match ${EXPECTED_TYPE[ext]}`);
    return;
  }

  if (!/^(mp4|webm|mov)$/.test(ext)) {
    notes.push(`  ok  ${path}  ${type}`);
    return;
  }

  // Two independent defects, so two independent reports. A server that ignores
  // Range still hands back the head of the file, and faststart has to be
  // judged on those bytes either way — reporting only the first problem is how
  // the second one survives a green-looking fix.
  const ranged = await firstBytes(`${BASE}${path}`, 64);
  if (ranged.status !== 206) {
    fail(
      `${path} — no byte-range support (HTTP ${ranged.status} for a Range request)`,
      "A player cannot seek, and Safari may refuse the video outright.",
    );
  }

  const order = atomTypesIn(ranged.head);
  if (!order.includes("moov")) {
    fail(
      `${path} — not faststart`,
      `moov is not in the first 64 bytes (found ${order.join(" ") || "nothing"}). ` +
        "The browser must download the whole file before the first frame. " +
        "Re-encode with -movflags +faststart.",
    );
  }

  if (ranged.status === 206 && order.includes("moov")) {
    notes.push(
      `  ok  ${path}  ${type}  ${(length / 1024 / 1024).toFixed(1)}MB  faststart  206 ranges`,
    );
  }
}

/**
 * The only claim in this file that is about WHICH build is live. Downloads the
 * artifact and compares sha256 with the file `node bin/prepare.js` just wrote.
 * Anything other than an exact match is a failure: a 404 means the origin never
 * received this build, and different bytes at the same content-addressed URL
 * means something is serving a body that is not the one that was built.
 */
async function proveBuild(artifact) {
  let res;
  try {
    res = await fetchWithRetry(`${BASE}${artifact.path}`, { redirect: "follow", headers: auth() });
  } catch (err) {
    fail(`${artifact.path} — build artifact request failed after 3 attempts`, String(err));
    return;
  }
  if (res.status !== 200) {
    await drop(res);
    fail(
      `${artifact.path} — HTTP ${res.status} for a content-addressed artifact of THIS build`,
      `${artifact.from} exists locally and its name encodes its bytes. The origin ` +
        "does not have it, which means the build that is live is not the build that " +
        "was just made. This is the 'deployed, but stale' failure.",
    );
    return;
  }
  const body = Buffer.from(await res.arrayBuffer());
  const sha = createHash("sha256").update(body).digest("hex");
  if (sha !== artifact.sha) {
    fail(
      `${artifact.path} — served bytes are not the built bytes`,
      `local ${artifact.from} sha256 ${artifact.sha.slice(0, 16)} (${artifact.size}B), ` +
        `origin sha256 ${sha.slice(0, 16)} (${body.length}B). A content-addressed URL ` +
        "cannot legitimately hold two different bodies.",
    );
    return;
  }
  proofs.push(artifact.path);
  notes.push(
    `  PROOF  ${artifact.path}  sha256 ${artifact.sha.slice(0, 16)}…  matches ${artifact.from}`,
  );
}

/** shut = password page, open = the landing itself, unknown = neither. */
/**
 * What the front door answered, and — when it answered nothing this file can
 * read — WHO answered.
 *
 * THE DEFECT (measured 2026-09-18, on this container). `npm run check:prod`
 * printed `VERDICT: FAIL — the live site contradicts the build in dist/.` The
 * live site had contradicted nothing. This container's egress proxy refuses
 * `sessiontwin.ai` outright — `curl` reports `CONNECT tunnel failed, response
 * 403` — and the proxy's own error page came back instead. It matches neither
 * the gate's sentence nor the landing's markup, so this returned "unknown" and
 * the caller called that a finding about production.
 *
 * A check that reports a defect in the thing it is watching when what actually
 * happened is that it could not reach the thing is the single most-repeated
 * defect class in this repository, and this is a copy of it inside a
 * deploy gate.
 *
 * The body patterns are still tried FIRST and are unchanged, so a door that
 * serves its own sentence under any status code is read exactly as before —
 * this only splits what used to be the single "unknown" bucket. A response
 * that names neither page AND did not come back as a readable page from the
 * origin is not evidence about the build; it is the absence of evidence, and
 * `unmeasured` (exit 3) is what this file already calls that.
 */
async function doorState(cookie) {
  const res = await fetchWithRetry(`${BASE}/`, {
    redirect: "manual",
    headers: cookie ? { cookie } : {},
  });
  const body = await res.text();
  if (/This office is closed to the street/.test(body)) return "shut";
  if (/outpost-hero-loop|class="world"/.test(body)) return "open";
  /* Neither page. A 200 that is neither IS a finding about the origin — that is
   * the case this check was written for. Anything else did not come back as a
   * page from the origin at all. */
  return res.status === 200 ? "unknown" : `unreachable:${res.status}`;
}

/** The commit this working tree believes it is deploying. */
function expectedCommit() {
  const override = String(process.env.LIVE_EXPECTED_COMMIT || "").trim();
  if (override) return override;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

/** Whatever the second origin calls its build stamp. None of these exist today. */
function markerOf(payload) {
  if (!payload || typeof payload !== "object") return "";
  const candidates = [
    payload.commit, payload.build_sha, payload.git_sha, payload.revision,
    payload.build?.commit, payload.build?.sha, payload.build?.git_sha,
  ];
  for (const c of candidates) {
    const s = String(c || "").trim();
    if (/^[0-9a-f]{7,40}$/i.test(s)) return s;
  }
  return "";
}

/**
 * A second origin, outside the Pages gate. Corroboration only — see the header.
 * Unreachable health is no information (a note). Health reporting a DIFFERENT
 * commit is information, and it fails.
 */
async function healthCorroboration() {
  const configured = String(
    process.env.LIVE_HEALTH_URL ||
      (process.env.VITE_SUPABASE_FUNCTIONS_URL
        ? `${process.env.VITE_SUPABASE_FUNCTIONS_URL.replace(/\/$/, "")}/health`
        : ""),
  ).trim();
  if (!configured) {
    notes.push("  --  health  not configured (LIVE_HEALTH_URL unset) — second origin not consulted");
    return;
  }

  const key = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || "";
  let payload;
  try {
    const res = await fetchWithRetry(configured, {
      headers: key ? { authorization: `Bearer ${key}`, apikey: key } : {},
    });
    payload = await res.json();
    if (res.status !== 200) {
      notes.push(`  --  health  HTTP ${res.status} — UNKNOWN, no corroboration available`);
      return;
    }
  } catch (err) {
    notes.push(`  --  health  unreachable (${err}) — UNKNOWN, no corroboration available`);
    return;
  }

  const marker = markerOf(payload);
  if (!marker) {
    notes.push(
      "  --  health  reachable but carries no build marker — UNKNOWN. " +
        "A commit stamp on supabase/functions/health would make this a real second witness.",
    );
    return;
  }
  const expected = expectedCommit();
  if (!expected) {
    notes.push(`  --  health  build marker ${marker.slice(0, 12)} but expected commit is UNKNOWN`);
    return;
  }
  const n = Math.min(marker.length, expected.length, 40);
  if (marker.slice(0, n).toLowerCase() === expected.slice(0, n).toLowerCase()) {
    notes.push(
      `  ok  health  build marker ${marker.slice(0, 12)} matches ${expected.slice(0, 12)} ` +
        "(corroboration — a different origin and a different deploy command, so it " +
        "cannot stand in for the Pages proof)",
    );
    return;
  }
  fail(
    `health — the second origin is running a different build`,
    `health reports ${marker}, this tree expects ${expected}. Something in ` +
      "`npm run deploy` did not land. Set LIVE_EXPECTED_COMMIT if you are " +
      "deliberately checking a site built from another commit.",
  );
}

console.log(`live assets — ${BASE}\n`);

const assets = landingAssets();
if (assets.length < 10) {
  console.error(`Only ${assets.length} assets found in dist/index.html — the scan broke.`);
  process.exit(2);
}
const artifacts = buildArtifacts();

// `door` and the "not a silent HTML 200" note are pinned AS TEXT by
// test/a-door-that-answers-a-video-with-a-password-page.js ("the live check does
// not demand the file from a stranger"). Renaming either is not a refactor, it
// silently unhooks that test — which is the two-lists-for-one-question defect
// (stwin/hooks/lib.mjs PROTECTED vs its sibling regex) pointed at this file.
// The claims it pins are still true here; only the identifier had drifted.
const door = await doorState(null);
let access = "closed";
if (door === "open") {
  notes.push("  ok  /  landing served — the door is open to the street");
  access = "open";
} else if (door === "shut") {
  notes.push("  ok  /  password page — the door is shut");
  const secret = String(
    process.env.SITE_GATE_PASSWORD || process.env.LIVE_SITE_GATE_PASSWORD || "",
  ).trim();
  if (secret) {
    /* A deploy that set SITE_GATE_SALT (and SITE_GATE_VERSION) mints a keyed
     * cookie; the unsalted recipe would be refused at that door and this check
     * would report the password wrong. Same two Pages secrets, same names. */
    const salt = String(process.env.SITE_GATE_SALT || "").trim();
    const version = String(process.env.SITE_GATE_VERSION || "").trim();
    const cookie = `${GATE_COOKIE}=${await gateToken(secret, salt, version)}`;
    if ((await doorState(cookie)) === "open") {
      COOKIE = cookie;
      access = "credentialed";
      notes.push("  ok  /  gate cookie accepted — measuring the build behind the door");
    } else {
      unmeasured.push(
        "SITE_GATE_PASSWORD was set but did not open the door. Either it is the " +
          "wrong password, SITE_GATE_SALT / SITE_GATE_VERSION here differ from the " +
          "Pages secrets, or functions/_middleware.js changed its cookie recipe.",
      );
    }
  } else {
    unmeasured.push(
      "The door is shut and SITE_GATE_PASSWORD is not in this environment, so " +
        "nothing on this origin could be read. Set it (the same Pages secret) in " +
        "the shell that runs the deploy and this check measures the real build.",
    );
  }
} else if (String(door).startsWith("unreachable:")) {
  unmeasured.push(
    `${BASE}/ answered HTTP ${String(door).slice("unreachable:".length)} with a body that is ` +
      "neither the password page nor the landing, so nothing on this origin was read. " +
      "That is not a claim about the deployed build. A proxy, a captive network or an " +
      "edge error answers this way; so does an origin that is genuinely down, and this " +
      "check cannot tell those apart from here. Run it from a host that can reach the " +
      "site, or name the origin with LIVE_BASE.",
  );
} else {
  fail("/ — unrecognised response", "neither the password page nor the landing");
}

// The door's own contract is a separate claim from the build, and it is only
// meaningful against a stranger — so it always runs uncredentialed.
if (door === "shut") await inBatches(assets, 4, doorContract);

if (access === "closed") {
  unmeasured.push(
    `${assets.length} landing assets were not read off the wire — only the door's ` +
      "404 contract was confirmed, which is true of a correct deploy and of a " +
      "deploy that never landed.",
  );
  unmeasured.push(
    `${artifacts.length} content-addressed build artifacts were not fetched, so ` +
      "nothing here distinguishes THIS build from the one before it.",
  );
} else {
  await inBatches(assets, 4, measureAsset);
  if (artifacts.length === 0) {
    unmeasured.push(
      "dist/ contains no content-addressed artifact under /assets/, so there is " +
        "no observable that carries build identity. Check for a broken build.",
    );
  } else {
    await inBatches(artifacts, 4, proveBuild);
  }
}

await healthCorroboration();

for (const line of notes.sort()) console.log(line);

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n`);
  for (const f of failures) console.error(`  ✖ ${f}\n`);
  console.error("VERDICT: FAIL — the live site contradicts the build in dist/.");
  process.exit(1);
}

if (proofs.length === 0) {
  console.error("\nNOT_MEASURED — this check did not prove the deployed build is the built one.\n");
  for (const u of unmeasured) console.error(`  ?  ${u}\n`);
  console.error(
    "VERDICT: NOT_MEASURED — nothing above is evidence the deploy landed.\n" +
      "This is not a pass. A gate that cannot fail licenses the action it guards,\n" +
      "so this exits 3 rather than pretending the door's silence was an answer.",
  );
  process.exit(3);
}

console.log(
  `\nVERDICT: PASS — ${proofs.length} content-addressed artifact(s) of this build were ` +
    `fetched from ${BASE} and matched byte-for-byte:\n` +
    proofs.map((p) => `  ${p}`).join("\n") +
    `\n${assets.length} landing assets read off the wire and correct.`,
);
