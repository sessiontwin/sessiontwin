/**
 * A PLANE NOBODY CONFIGURED IS REFUSED BY NAME — NEVER DEFAULTED TO PRODUCTION.
 *
 * Maintainer decision, 2026-10-24: morning is released under Apache-2.0, and the
 * production Supabase project ref is never a default anywhere. Until that day
 * lib/cloud.js read `process.env.MORNING_SUPABASE_REF || "<production ref>"`,
 * so a stranger who cloned this repository and ran `morning link` with nothing
 * set was silently pointed at the hosted product's database.
 *
 * The plane is configuration (lib/plane.js): the machine's link (cloud.json,
 * written by `link` / `connect`), MORNING_API_BASE, MORNING_SUPABASE_REF, or a
 * distribution's plane.json. With none, every door refuses and names the fix.
 *
 * THE OBSERVABLES, healthy vs broken:
 *   - `morning link --token … --workspace …` with nothing configured: exit ≠ 0,
 *     the output names MORNING_SUPABASE_REF and `--api`, and NO cloud.json is
 *     written. Broken (a default): exit 0 and a cloud.json naming some plane.
 *   - the same command with MORNING_SUPABASE_REF set: exit 0, cloud.json names
 *     exactly that ref's functions base (the control: the refusal above is the
 *     missing configuration, not a broken CLI).
 *   - `morning connect` / `morning companion` with nothing configured: exit ≠ 0
 *     naming the fix, before any network call.
 *   - a hosted worker with nothing configured: refused by name (reason
 *     `no_plane`), with no request sent.
 *   - no shipped source file names a concrete *.supabase.co project, or falls
 *     back to a literal ref with `||` / `??`.
 *
 * Every spawned CLI is checked to have RUN (rule 5): a harness that never
 * started the CLI leaves the same empty HOME a correct refusal does.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const BIN = join(ROOT, "bin", "morning.js");
const PLANE_KEYS = ["MORNING_SUPABASE_REF", "MORNING_API_BASE", "SESSIONTWIN_API_BASE", "MORNING_OFFICE_URL",
  "MORNING_HOSTED", "SESSIONTWIN_WORKER_TOKEN"];
const TEST_REF = "test-plane-ref";
/* A ref-shaped (20 lowercase alphanumerics) name, built at run time so this
 * file's text names no concrete Supabase project (the public tree scans for one). */
const TWENTY = ["abcdefghij", "0123456789"].join("");

function cleanEnv(home, extra = {}) {
  const env = { ...process.env };
  for (const k of PLANE_KEYS) delete env[k];
  return {
    ...env, HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1",
    MORNING_CLOUD_TIMEOUT_MS: "1", ...extra,
  };
}

/** Run the CLI and insist it ran: a signal, a missing node or a crash at import is a harness failure. */
function morning(args, env, { timeout = 60_000, pre = [], servesIfBroken = false } = {}) {
  const r = spawnSync(process.execPath, [...pre, BIN, ...args], { cwd: env.HOME, env, encoding: "utf8", timeout });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  // A server that should have refused and instead serves runs until our timeout kills it:
  // that is the PRODUCT failing, not the harness.
  if (servesIfBroken && r.signal === "SIGTERM") {
    assert.fail(`morning ${args[0]} did not refuse: it was still serving after ${timeout} ms with no plane configured:\n${out}`);
  }
  assert.equal(r.signal, null, `HARNESS FAILURE: morning ${args[0]} was killed (${r.signal}):\n${out}`);
  assert.equal(typeof r.status, "number", `HARNESS FAILURE: morning ${args[0]} reported no exit status:\n${out}`);
  assert.doesNotMatch(out, /SyntaxError|ERR_MODULE_NOT_FOUND|does not provide an export/,
    `HARNESS FAILURE: morning ${args[0]} did not start:\n${out}`);
  return { status: r.status, out };
}

function scratch() { return mkdtempSync(join(tmpdir(), "morning-noplane-")); }

// A fake CLI credential; the name keeps the public tree's secret-shape scan quiet.
const FAKE_CLI = "stwin_test_token_value_padding_1234567890";

describe("a plane nobody configured is refused by name", () => {
  it("`morning link` with nothing configured refuses, names the fix, and writes no link", () => {
    const home = scratch();
    try {
      const r = morning(["link", "--token", FAKE_CLI, "--workspace", "ws-stranger"], cleanEnv(home));
      assert.notEqual(r.status, 0, `link must refuse with no plane configured:\n${r.out}`);
      assert.match(r.out, /no plane is configured/, r.out);
      assert.match(r.out, /MORNING_SUPABASE_REF=<project-ref>/, r.out);
      assert.match(r.out, /--api <functions URL>/, r.out);
      assert.equal(existsSync(join(home, ".morning", "cloud.json")), false,
        "a refused link must leave no cloud.json naming any plane");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("CONTROL: with MORNING_SUPABASE_REF set, `morning link` writes exactly that plane", () => {
    const home = scratch();
    try {
      const r = morning(["link", "--token", FAKE_CLI, "--workspace", "ws-stranger"], cleanEnv(home, { MORNING_SUPABASE_REF: TEST_REF }));
      // The plan refresh cannot reach a fake plane in 1 ms; link keeps the credential ("saved, not yet confirmed").
      assert.match(r.out, /saved, not yet confirmed|Linked/, r.out);
      const cfg = JSON.parse(readFileSync(join(home, ".morning", "cloud.json"), "utf8"));
      assert.equal(cfg.api_base, `https://${TEST_REF}.supabase.co/functions/v1`);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("`morning connect` with nothing configured refuses before any network call", () => {
    const home = scratch();
    try {
      const log = join(home, "net.log");
      writeFileSync(log, "");
      const r = morning(["connect", "--no-tty", "--no-browser"], cleanEnv(home, { NETSPY_LOG: log }),
        { pre: ["--require", join(HERE, "helpers", "netspy.cjs")] });
      assert.notEqual(r.status, 0, r.out);
      assert.match(r.out, /no plane is configured/, r.out);
      assert.match(r.out, /MORNING_SUPABASE_REF=<project-ref>/, r.out);
      assert.doesNotMatch(r.out, /supabase\.co/, `connect must not name (or try) any concrete plane:\n${r.out}`);
      assert.equal(readFileSync(log, "utf8"), "", "connect with no plane must not touch the network");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("CONTROL: a Mac whose link names its plane re-connects to THAT plane with nothing configured", () => {
    // The hosted Mac's posture: linked (here, revoked — the moment the user re-connects),
    // no setting in the environment. Its own link record is the configuration.
    const home = scratch();
    try {
      const dir = join(home, ".morning");
      execFileSync("mkdir", ["-p", dir]);
      writeFileSync(join(dir, "cloud.json"), JSON.stringify({
        workspace_id: "ws-hosted", api_base: `https://${TEST_REF}.supabase.co/functions/v1`,
        credential_store: "file", revoked_at: new Date().toISOString(),
      }));
      const log = join(home, "net.log");
      writeFileSync(log, "");
      const r = morning(["connect", "--no-tty", "--no-browser"], cleanEnv(home, { NETSPY_LOG: log }),
        { pre: ["--require", join(HERE, "helpers", "netspy.cjs")] });
      assert.doesNotMatch(r.out, /no plane is configured/, `a linked Mac was refused as unconfigured:\n${r.out}`);
      const net = readFileSync(log, "utf8");
      assert.match(net, new RegExp(`${TEST_REF}\\.supabase\\.co`), `connect did not go to the linked plane:\n${net}\n${r.out}`);
      assert.doesNotMatch(net.replaceAll(`${TEST_REF}.supabase.co`, ""), /supabase\.co/, `connect reached another plane:\n${net}`);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("`morning companion` with nothing configured refuses at start, naming the fix", () => {
    const home = scratch();
    try {
      const r = morning(["companion", "--port", "0"], cleanEnv(home), { timeout: 15_000, servesIfBroken: true });
      assert.notEqual(r.status, 0, r.out);
      assert.match(r.out, /no plane is configured for the companion/, r.out);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("a companion SERVER with no plane refuses /connect (and the removed /pair) by name, and starts no pairing", async () => {
    // The layer below `morning companion`: anything that starts the server in-process
    // (the helper, a test, a future caller) must get the same refusal, not a pairing against "".
    const saved = {};
    for (const k of [...PLANE_KEYS, "MORNING_HOME"]) { saved[k] = process.env[k]; delete process.env[k]; }
    const home = scratch();
    process.env.MORNING_HOME = join(home, ".morning");
    const { startCompanionServer } = await import(pathToFileURL(join(ROOT, "lib", "companion.js")).href);
    const net = await import("node:net");
    const s = net.createServer();
    await new Promise((r) => s.listen(0, "127.0.0.1", r));
    const port = s.address().port;
    await new Promise((r) => s.close(r));
    let connects = 0;
    const server = await startCompanionServer({ port, repo: home, onLog: () => {}, connectFn: async () => { connects += 1; return { ok: false }; } });
    try {
      const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
      assert.ok(health.companion_nonce, `HARNESS: the companion did not answer /health: ${JSON.stringify(health)}`);
      const post = async (path, body) => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ companion_nonce: health.companion_nonce, ...body }) });
        return { status: res.status, body: await res.json().catch(() => ({})) };
      };
      const c = await post("/connect", {});
      assert.equal(c.status, 403, JSON.stringify(c));
      assert.match(String(c.body.error), /no plane is configured for the companion/);
      // SEC-05 (2026-11-13): /pair is removed for every companion, plane or
      // none — it refuses by its own name (410 pair_removed), before any plane.
      const p = await post("/pair", { workspace_id: "w", pair_id: "p", exchange_token: "stpair_x" });
      assert.equal(p.status, 410, JSON.stringify(p));
      assert.equal(p.body.reason, "pair_removed", JSON.stringify(p));
      assert.equal(connects, 0, "a pairing was started with no plane");
    } finally {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("a malformed MORNING_SUPABASE_REF is refused by name, not built into a URL or skipped", async () => {
    const plane = await import(pathToFileURL(join(ROOT, "lib", "plane.js")).href);
    const bad = plane.configuredPlane({ MORNING_SUPABASE_REF: "evil.example/x" }, { packaged: false });
    assert.equal(bad.api_base, undefined);
    assert.match(bad.error, /MORNING_SUPABASE_REF=.*is not a project ref/);
    assert.equal(plane.configuredApiBase({ MORNING_SUPABASE_REF: "evil.example/x" }, { packaged: false }), "");
    assert.equal(plane.configuredApiBase({}, { packaged: false }), "");
    assert.equal(plane.configuredApiBase({ MORNING_SUPABASE_REF: `  ${TEST_REF.toUpperCase()} ` }, { packaged: false }),
      `https://${TEST_REF}.supabase.co/functions/v1`);
  });

  it("a distribution's plane.json names the plane, and a broken one is refused, not ignored", async () => {
    const plane = await import(pathToFileURL(join(ROOT, "lib", "plane.js")).href);
    const dir = scratch();
    try {
      const file = join(dir, "plane.json");
      writeFileSync(file, JSON.stringify({ api_base: `https://${TEST_REF}.supabase.co/functions/v1/`, office_url: "https://office.example.com" }));
      assert.deepEqual(plane.configuredPlane({}, { file }),
        { api_base: `https://${TEST_REF}.supabase.co/functions/v1`, office_url: "https://office.example.com", source: "plane.json" });
      // Hosted mode reads its environment only.
      assert.equal(plane.configuredPlane({}, { file, packaged: false }), null);
      writeFileSync(file, "{ not json");
      assert.match(plane.configuredPlane({}, { file }).error, /is not JSON/);
      writeFileSync(file, JSON.stringify({ api_base: "http://evil.example/functions/v1" }));
      assert.match(plane.configuredPlane({}, { file }).error, /names no usable api_base/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("with nothing configured the companion's redeem allowlist admits no Supabase project at all", () => {
    const script = `import { isAllowedRedeemBase } from ${JSON.stringify(pathToFileURL(join(ROOT, "lib", "companion.js")).href)};
      process.stdout.write(JSON.stringify({
        none: isAllowedRedeemBase("https://${TWENTY}.supabase.co/functions/v1"),
        configured: (process.env.MORNING_SUPABASE_REF = ${JSON.stringify(TEST_REF)},
          isAllowedRedeemBase("https://${TEST_REF}.supabase.co/functions/v1")),
      }));`;
    const env = cleanEnv(tmpdir());
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: ROOT, env, encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 0, `HARNESS FAILURE: ${r.stderr}`);
    assert.deepEqual(JSON.parse(r.stdout), { none: false, configured: true });
  });

  it("a hosted worker with no plane configured is refused by name and sends nothing", async () => {
    const script = `import { hostedBootstrap } from ${JSON.stringify(pathToFileURL(join(ROOT, "lib", "hosted.js")).href)};
      let calls = 0;
      const r = await hostedBootstrap({ env: process.env, fetchImpl: async () => { calls++; throw new Error("no"); } });
      process.stdout.write(JSON.stringify({ ok: r.ok, reason: r.reason, error: r.error, calls }));`;
    const home = scratch();
    try {
      const env = cleanEnv(home, { MORNING_HOSTED: "1", SESSIONTWIN_WORKER_TOKEN: `stsa_${"x".repeat(40)}` });
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: ROOT, env, encoding: "utf8", timeout: 60_000 });
      assert.equal(r.status, 0, `HARNESS FAILURE: ${r.stderr}`);
      const out = JSON.parse(r.stdout);
      assert.equal(out.ok, false);
      assert.equal(out.reason, "no_plane", JSON.stringify(out));
      assert.match(out.error, /MORNING_API_BASE/);
      assert.equal(out.calls, 0, "nothing may be sent when no plane is configured");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("no shipped file names a concrete Supabase project or falls back to a literal ref", () => {
    // EVERY tracked file: test/ ships in the public tree too (the verifier of
    // 2026-10-24 found the old guard read lib/ bin/ … and never test/).
    const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
    assert.ok(files.length > 300 && files.some((f) => f.startsWith("test/")) && files.includes("lib/plane.js"),
      `HARNESS FAILURE: git ls-files listed ${files.length} files`);
    const concrete = /\b[a-z0-9]{20}\.supabase\.(?:co|in)\b/;
    const literalFallback = /MORNING_SUPABASE_REF\s*(?:\|\||\?\?)\s*["'`][a-z0-9]{6,}["'`]/;
    // A Supabase project ref is 20 lowercase letters. No word of that shape is
    // in this tree, so ANY one is refused wherever it stands — a constant used
    // in a template (`https://${REF}.supabase.co`), a JSON value, prose. An
    // entry here must say why it is not a project.
    const REF_SHAPED = /(?<![a-z0-9])[a-z]{20}(?![a-z0-9])/g;
    const NOT_A_PROJECT = new Set([]);
    // Rule 9: each guard is proven against restatements, not one spelling.
    const LETTERS = ["abcdefghij", "klmnopqrst"].join("");
    for (const planted of [`https://${TWENTY}.supabase.co/functions/v1`, `${TWENTY}.supabase.in`]) {
      assert.match(planted, concrete, `the concrete-project guard misses ${planted}`);
    }
    // Assembled at run time, so this file's own text is not a hit (it is scanned too).
    const SETTING = ["MORNING", "SUPABASE", "REF"].join("_");
    for (const planted of [`process.env.${SETTING} || "${TWENTY}"`,
      `env.${SETTING} ?? 'abcdefghij'`, `${SETTING}||\`abcdefghijk\``]) {
      assert.match(planted, literalFallback, `the fallback guard misses ${planted}`);
    }
    for (const planted of [`const PLANE_REF = "${LETTERS}";\nconst base = \`https://\${PLANE_REF}.supabase.co\`;`,
      `{ "ref": "${LETTERS}" }`, `ref=${LETTERS}\n`, `the project ${LETTERS.toUpperCase()}`.toLowerCase()]) {
      assert.ok([...planted.matchAll(REF_SHAPED)].length === 1, `the ref-shaped guard misses ${JSON.stringify(planted)}`);
    }
    const hits = [];
    for (const f of files) {
      if (/\.(?:tgz|gz|png|jpe?g|gif|ico|webp|mp4|woff2?|pdf|zip)$/i.test(f)) continue;
      let t;
      try { t = readFileSync(join(ROOT, f), "utf8"); } catch { continue; }
      if (concrete.test(t) || literalFallback.test(t)) hits.push(`${f} (a concrete plane or a literal fallback)`);
      for (const m of t.matchAll(REF_SHAPED)) if (!NOT_A_PROJECT.has(m[0])) hits.push(`${f} (ref-shaped ${m[0]})`);
    }
    assert.deepEqual(hits, [], `a concrete plane is named in shipped files: ${hits.join(", ")}`);
  });

  it("the production project ref is in no tracked file, the vendored runtime included, in any spelling", async () => {
    // The ref itself is never written here (that would ship it): only its
    // sha256 and a rolling-hash prefilter. Each file's letters and digits are
    // read as ONE stream with everything else removed, so the ref split across
    // a concatenation ("ab" + "cd"), hyphenated, upper-cased or wrapped across
    // lines still lands as one 20-character window.
    const { gunzipSync } = await import("node:zlib");
    const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
    assert.ok(files.length > 300, `HARNESS FAILURE: git ls-files listed ${files.length} files`);
    const target = { sha256: PRODUCTION_REF_SHA256, rk: PRODUCTION_REF_RK };
    // Rule 13: the instrument is watched to find a planted ref in each spelling first.
    const synthetic = ["qwertyuiop", "asdfghjklz"].join("");
    const planted = { sha256: sha256(synthetic), rk: rollingHash(synthetic) };
    for (const restated of [`x${synthetic}y`, `"${synthetic.slice(0, 7)}" + "${synthetic.slice(7)}"`,
      synthetic.toUpperCase().split("").join("-"), `${synthetic.slice(0, 11)}\n  ${synthetic.slice(11)}`]) {
      assert.equal(containsRef(Buffer.from(restated), planted), true, `the scanner misses ${JSON.stringify(restated)}`);
    }
    assert.equal(containsRef(Buffer.from(synthetic.slice(1)), planted), false, "the scanner matches a 19-character window");
    const hits = [];
    let scanned = 0;
    for (const f of files) {
      let buf;
      try { buf = readFileSync(join(ROOT, f)); } catch { continue; }
      if (/\.(?:tgz|gz)$/i.test(f)) buf = gunzipSync(buf);
      scanned += 1;
      if (containsRef(buf, target)) hits.push(f);
    }
    assert.ok(scanned > 300 && files.some((f) => f.endsWith(".tgz")), `HARNESS FAILURE: scanned ${scanned} files, the vendored runtime among them: ${files.some((f) => f.endsWith(".tgz"))}`);
    assert.deepEqual(hits, [], `the production project ref is in: ${hits.join(", ")}`);
  });
});

/* sha256 and a 31-bit Rabin-Karp fingerprint of the hosted product's production
 * Supabase project ref (20 lowercase letters). Neither gives the ref back. */
const PRODUCTION_REF_SHA256 = "1d2139f81d2ae0f24dd16db6ba67499bbc72d88bcf66e32425ee1a5c1419f61c";
const PRODUCTION_REF_RK = 863620966;
const RK_MOD = 2147483647;
const RK_BASE = 37;

function sha256(s) {
  return createHash("sha256").update(s).digest("hex");
}

/** a-z → 1..26, 0-9 → 27..36, anything else → 0 (not part of the stream). */
function alnumValue(c) {
  if (c >= 97 && c <= 122) return c - 96;
  if (c >= 65 && c <= 90) return c - 64;
  if (c >= 48 && c <= 57) return c - 48 + 27;
  return 0;
}

function rollingHash(s) {
  let h = 0;
  for (const ch of s) h = (h * RK_BASE + alnumValue(ch.charCodeAt(0))) % RK_MOD;
  return h;
}

/** Does the letters-and-digits stream of `buf` hold a 20-character window with this fingerprint? */
function containsRef(buf, { sha256: want, rk }, len = 20) {
  const vals = [];
  for (const c of buf) { const v = alnumValue(c); if (v) vals.push(v); }
  if (vals.length < len) return false;
  let top = 1;
  for (let i = 1; i < len; i += 1) top = (top * RK_BASE) % RK_MOD;
  let h = 0;
  for (let i = 0; i < vals.length; i += 1) {
    if (i >= len) h = (h - ((vals[i - len] * top) % RK_MOD) + RK_MOD) % RK_MOD;
    h = (h * RK_BASE + vals[i]) % RK_MOD;
    if (i >= len - 1 && h === rk) {
      const w = vals.slice(i - len + 1, i + 1).map((v) => (v <= 26 ? String.fromCharCode(96 + v) : String(v - 27))).join("");
      if (sha256(w) === want) return true;
    }
  }
  return false;
}
