#!/usr/bin/env node
/**
 * The gate a judge is, expressed as a script.
 *
 * Written before the work it gates, and watched failing first — the same order
 * this runtime forces on its own missions, applied to the repository that
 * ships it. A gate authored after the thing it approves is a gate shaped like
 * its subject.
 *
 * It checks the deployed site and the live backend, not the working copy.
 * Every green here is a fact about what a stranger would find, which is the
 * only kind of green that matters at this point.
 *
 *   npm run judge-check
 *   npm run judge-check -- --local     # skip the live checks, for offline work
 */
import { readFile, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/* The deployed site to judge is configuration (2026-10-24): it was the hosted
 * product's own origin, so a self-hoster's `npm run judge-check` judged
 * somebody else's site. Unset, the live checks are NOT MEASURED, by name,
 * exit 3 — `--local` needs no site. */
const SITE = String(process.env.JUDGE_SITE ?? "").trim().replace(/\/$/, "");
const LOCAL_ONLY = process.argv.includes("--local");
if (!LOCAL_ONLY && !SITE) {
  console.error("judge-check: NOT MEASURED — JUDGE_SITE is not set, so there is no deployed site to judge.\n"
    + "  Set JUDGE_SITE to your site's origin (JUDGE_SITE=https://office.example.com npm run judge-check),\n"
    + "  or run `npm run judge-check -- --local` for the checks that need no site.");
  process.exit(3);
}

const results = [];
/**
 * Three states, not two.
 *
 * `ok` is `true` (observed to hold), `false` (observed not to hold), or `null`
 * — UNVERIFIED, meaning the question could not be asked at all. The third state
 * exists because a check that cannot reach its subject must not be allowed to
 * borrow either verdict: `.claude/AGENTS.md` §38 gives it the vocabulary
 * (`UNKNOWN` / `NOT_MEASURED` / `UNVERIFIED` — never a number, never `PASS`),
 * and `check-folder-docs.sh:14-21` gives it the shape — healthy, rotted,
 * crashed, where "crashed" never says the docs are fine.
 *
 * The marker is deliberately neither a tick nor a cross, and it spells the word
 * out. Nothing on a skimmed line of output should read like a pass.
 */
const record = (id, title, ok, detail) => {
  results.push({ id, title, ok, detail });
  const mark = ok === true ? "  ✓" : ok === false ? "  ✗" : "  ? UNVERIFIED —";
  console.log(`${mark} ${id}  ${title}${detail ? `\n         ${detail}` : ""}`);
};
const read = (p) => readFile(join(ROOT, p), "utf8");

/**
 * Strip comments before looking for banned claims.
 *
 * The first run of this gate failed `index.html` on "87% confidence" — inside an
 * HTML comment explaining that an unauditable score had been *removed*. A gate
 * that fires on a note about the thing rather than the thing punishes the one
 * behaviour it exists to encourage, and its author learns to delete the note.
 */
const prose = (text) => text
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "")
  .replace(/^\s*\*.*$/gm, "");

/** Ask the live backend a question through the CLI, which holds the credential. */
async function backend(script) {
  const { stdout } = await run("bash", ["-lc", `cd ${JSON.stringify(ROOT)} && printf %s ${JSON.stringify(script)} | base44 exec`], { timeout: 90_000 });
  return stdout;
}

async function get(path) {
  const t0 = Date.now();
  const res = await fetch(SITE + path, { redirect: "follow", headers: { "cache-control": "no-cache" } });
  return { status: res.status, ms: Date.now() - t0, body: await res.text() };
}

console.log(`\njudge-check  ${LOCAL_ONLY ? "(local only)" : SITE}\n`);

/* ── J1 ── a judge with no account reaches a verified mission ────────────── */
if (!LOCAL_ONLY) {
  try {
    const landing = await get("/");
    const app = await get("/app.html");
    // "No account" means the exhibit renders without one. The composer may
    // still ask for sign-in to run a NEW mission — that is a different thing
    // and is allowed.
    const wall = /please (sign|log) in to (view|continue)|<form[^>]*login/i.test(landing.body);
    const reachable = landing.status === 200 && app.status === 200;
    const linked = /href="\.?\/?app\.html"/.test(landing.body);
    record("J1", "landing → runtime, no account, ≤3 clicks",
      reachable && !wall && linked,
      `landing ${landing.status} in ${landing.ms}ms · app.html ${app.status} in ${app.ms}ms · linked from landing: ${linked} · auth wall: ${wall}`);
  } catch (e) { record("J1", "landing → runtime", false, e.message); }
}

/* ── J2 ── the exhibited mission is real, and its chain verifies ─────────── */
if (!LOCAL_ONLY) {
  try {
    // The frontend does not pin an id — it exhibits whichever mission is
    // published (`is_public`). Grepping the source for a hex string found the
    // APP id instead and reported a false failure, so ask the backend the same
    // question the page asks.
    const pub = await backend(
      `const [m] = await base44.entities.Mission.filter({ is_public: true }, "-created_date", 1);` +
      `console.log(JSON.stringify({ id: m?.id ?? null }));`);
    const id = JSON.parse(pub.match(/\{"id".*\}/)?.[0] ?? "{}").id;
    if (!id) {
      record("J2", "exhibited mission is real", false, "no mission is published (is_public), so the page has nothing real to show");
    } else {
      const out = await backend(
        `const a = await base44.functions.invoke("audit", { mission_id: ${JSON.stringify(id)} });` +
        `const m = await base44.entities.Mission.get(${JSON.stringify(id)});` +
        `console.log(JSON.stringify({ok:a?.data?.ok, size:a?.data?.size, findings:a?.data?.findings?.length, root:a?.data?.root, status:m.status}));`);
      const j = JSON.parse(out.match(/\{"ok".*\}/)?.[0] ?? "{}");
      record("J2", "exhibited mission is real and its chain verifies",
        j.ok === true && j.size > 0 && j.findings === 0,
        `${id} · ${j.size} steps · audit ok=${j.ok} · findings=${j.findings} · root ${String(j.root).slice(0, 16)}`);
    }
  } catch (e) { record("J2", "exhibited mission is real", false, e.message); }
}

/* ── J3 ── tampering is caught, and named ───────────────────────────────── */
if (!LOCAL_ONLY) {
  try {
    // Idempotent, and it never touches the published mission.
    //
    // The first version tampered whatever completed mission was newest and left
    // it permanently broken — tampering is irreversible by design. Running the
    // gate twice therefore found no clean baseline and reported a false failure,
    // and a third run would have corrupted the exhibit itself. So: prefer a
    // ledger already broken by an earlier run as the evidence, and only break a
    // fresh scratch mission when there is none.
    const out = await backend(
      `const [pub] = await base44.entities.Mission.filter({ is_public: true }, "-created_date", 1);` +
      `const ms = (await base44.entities.Mission.list("-created_date", 30)).filter(m => m.id !== pub?.id && m.status === "completed");` +
      `let evidence = null;` +
      `for (const m of ms) {` +
      `  const a = await base44.functions.invoke("audit", { mission_id: m.id });` +
      `  if (a?.data?.ok === false && a?.data?.first_break?.kind === "signature") {` +
      `    evidence = { mission: m.id, reused: true, after: false, kind: a.data.first_break.kind, at: a.data.first_break.seq, seq: a.data.first_break.seq, before: null }; break; }` +
      `}` +
      `if (!evidence) {` +
      `  const clean = [];` +
      `  for (const m of ms) { const a = await base44.functions.invoke("audit", { mission_id: m.id }); if (a?.data?.ok === true) { clean.push(m); break; } }` +
      `  const m = clean[0];` +
      `  if (m) {` +
      `    const steps = await base44.entities.Step.filter({ mission_id: m.id }, "seq", 50);` +
      `    const t = steps.find(s => s.kind === "edit") || steps[1];` +
      `    const before = await base44.functions.invoke("audit", { mission_id: m.id });` +
      `    await base44.functions.invoke("tamper", { mode: "edit", mission_id: m.id, seq: t.seq, field: "title", value: "quietly changed by judge-check" });` +
      `    const after = await base44.functions.invoke("audit", { mission_id: m.id });` +
      `    evidence = { mission: m.id, reused: false, seq: t.seq, before: before?.data?.ok, after: after?.data?.ok, kind: after?.data?.first_break?.kind, at: after?.data?.first_break?.seq };` +
      `  }` +
      `}` +
      `console.log(JSON.stringify(evidence ?? { none: true }));`);
    const j = JSON.parse(out.match(/\{.*\}/s)?.[0] ?? "{}");
    const caught = j.after === false && j.kind === "signature" && j.at === j.seq;
    record("J3", "a tampered row is caught, and the break is named",
      caught,
      j.none
        ? "no non-published completed mission to test against"
        : `${j.mission} · ${j.reused ? "reusing a ledger a previous run broke" : `clean before=${j.before}, tampered seq ${j.seq}`} · caught: ${j.kind} at seq ${j.at}`);
  } catch (e) { record("J3", "tampering is caught", false, e.message); }
}

/* ── J4 ── a refusal is visible, in a real mission ──────────────────────── */
if (!LOCAL_ONLY) {
  try {
    const out = await backend(
      `const ms = await base44.entities.Mission.list("-created_date", 30);` +
      `const found = [];` +
      `for (const m of ms) { const v = await base44.entities.Verdict.filter({ mission_id: m.id }, "created_date", 10);` +
      `  if (v.some(x => x.passed === false)) found.push({ id: m.id, status: m.status, rejected: v.filter(x=>!x.passed).length, verdicts: v.length }); }` +
      `console.log(JSON.stringify(found.slice(0,5)));`);
    const found = JSON.parse(out.match(/\[.*\]/s)?.[0] ?? "[]");
    // Not just "a rejection exists somewhere" — it must be the one on screen,
    // which is whichever mission is published.
    const pub = await backend(
      `const [m] = await base44.entities.Mission.filter({ is_public: true }, "-created_date", 1);` +
      `console.log(JSON.stringify({ id: m?.id ?? null }));`);
    const shown = JSON.parse(pub.match(/\{"id".*\}/)?.[0] ?? "{}").id ?? "";
    const exhibited = found.find((f) => f.id === shown);
    record("J4", "the exhibited mission contains a real refusal",
      Boolean(exhibited),
      exhibited
        ? `${exhibited.id} · ${exhibited.rejected} rejected verdict(s) of ${exhibited.verdicts}`
        : `no rejection in the exhibited mission (${shown || "none pinned"}); ${found.length} other mission(s) do have one`);
  } catch (e) { record("J4", "a refusal is exhibited", false, e.message); }
}

/* ── J5 ── the suite runs in CI ─────────────────────────────────────────── */
/*
 * A CHECK THAT HAD CEASED TO EXIST. Found and measured 2026-08-30.
 *
 * This grepped `.github/workflows/*.yml` for a job mentioning `npm test` and
 * then printed, to a judge, "✓ the test suite runs in CI — test job in:
 * ci.yml". It read a YAML file and reported a fact about the world. There was
 * no input short of deleting the workflow that could turn it red, so it could
 * not go red for the one reason that matters, and today it was green while its
 * own sentence was false: Actions billing lapsed on 2026-08-12, and
 * `gh run list --workflow ci.yml --limit 200` over this repository's entire
 * history returns 20 runs, 20 of them `failure`, 0 `success`. The recent ones
 * have no logs at all (`gh run view --log-failed` → "log not found") because
 * the jobs never started. A YAML file is not a run.
 *
 * That is `stwin/CLAUDE.md` rule 13 exactly: a gate that can silently pass is
 * worse than no gate, because it licenses the action. So J5 asks the platform.
 *
 * THREE STATES, NEVER TWO:
 *
 *   ✓             observed — a completed run exists in which every job that
 *                 runs the suite concluded `success`. Reported with its URL
 *                 and date, so the claim is checkable by hand.
 *   ✗             observed — the platform was asked and answered no. Either
 *                 the workflow has never run, or no run has the suite green.
 *   UNVERIFIED    the platform could not be asked: gh missing, unauthenticated,
 *                 offline, rate-limited, API error. Not a pass. Exits 2.
 *
 * WHY THE JOB AND NOT THE RUN'S CONCLUSION. Asking "has any `ci` run concluded
 * success" would deadlock this workflow permanently. `claims` runs
 * `judge-check --local`, and `claims` is a job inside `ci` — so no run could be
 * green until J5 was green, and J5 could not be green until a run was. A gate
 * that refuses for a reason the machine has already answered is the defect
 * `scripts/one-gate-not-two.test.mjs` exists for. Asking about the jobs that
 * run the suite removes the self-reference (the suite can be green in a run
 * whose `claims` job is red) and is the more precise question anyway: J5's
 * subject is the SUITE, not the workflow's overall colour.
 *
 * TWO EMPTY-COLLECTION TRAPS, both named because both are in this repository's
 * scar list. `.some()` on an empty array is false, which is the safe direction:
 * a repository that has never run CI reports ✗. The inverted spelling with
 * `.every()` would report ✓ for it, because `[].every` is true on empty — so
 * the per-run test below guards `suiteJobs.length > 0` explicitly before using
 * `.every`, since a run in which no suite job exists must never count as a run
 * in which every suite job passed.
 *
 * NOTE FOR WHOEVER OWNS `.github/workflows/ci.yml` (not this lane): the
 * `claims` job needs `GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}` in its env, or J5
 * there will be UNVERIFIED and exit 2. That is the honest result — the job
 * genuinely cannot see the platform without a token — and the message below
 * names the remedy rather than leaving a reader to guess.
 */
try {
  const flows = await readdir(join(ROOT, ".github", "workflows"));
  const SUITE_CMD = /npm (run )?test|node --test/;
  /*
   * Comments are not commands — the YAML sibling of `prose()` above.
   *
   * Caught by this gate's own first run: `ci.yml:78` is a COMMENT inside the
   * `e2e` job reading "a machine where `npm test` has already run", and it made
   * `e2e` count as a job that runs the suite. It would then have demanded a
   * green `e2e` before J5 could say the suite runs — a stricter bar sourced
   * from a sentence rather than from a step. Same lesson as the "87%
   * confidence" false failure documented at the top of this file: strip the
   * commentary, then look for the thing.
   */
  const yamlCode = (y) => y
    .replace(/^[ \t]*#.*$/gm, "")
    .replace(/[ \t]#.*$/gm, "");

  // Which JOBS, by key, actually run the suite — derived from the workflow,
  // never hardcoded as the name "test". A job called `test` that runs a linter
  // must not satisfy this, and a job called `supabase-unit` that runs
  // `node --test` must.
  const suiteJobKeys = new Map(); // workflow file -> [job keys]
  for (const f of flows) {
    const y = yamlCode(await read(join(".github", "workflows", f)));
    if (!SUITE_CMD.test(y)) continue;
    const jobsAt = y.search(/^jobs:\s*$/m);
    if (jobsAt < 0) continue;
    const body = y.slice(jobsAt);
    // Top-level job keys are the two-space-indented `name:` lines under `jobs:`.
    const keys = [...body.matchAll(/^ {2}([A-Za-z0-9_-]+):[ \t]*$/gm)];
    const found = [];
    for (let i = 0; i < keys.length; i++) {
      const start = keys[i].index;
      const end = i + 1 < keys.length ? keys[i + 1].index : body.length;
      const job = body.slice(start, end);
      if (!SUITE_CMD.test(job)) continue;
      // A job the workflow itself allows to fail is not a gate: its red never
      // fails the run, so its green would prove nothing about the suite. The
      // `desks` job in ci.yml is the case — it runs `npm run test:desks`, which
      // is red BY DESIGN while a department desk is empty. Counting it here
      // would make J5 demand a green that the repository forbids. Job-level
      // only (four-space indent): a step-level continue-on-error does not
      // change what the job as a whole concludes.
      if (/^ {4}continue-on-error:[ \t]*true[ \t]*$/m.test(job)) continue;
      found.push(keys[i][1]);
    }
    if (found.length) suiteJobKeys.set(f, found);
  }

  if (suiteJobKeys.size === 0) {
    record("J5", "the test suite runs in CI", false,
      `no workflow runs the suite (found: ${flows.join(", ")})`);
  } else {
    const declared = [...suiteJobKeys].map(([f, k]) => `${f}:[${k.join(" ")}]`).join(" ");
    const gh = async (args) => {
      const { stdout } = await run("gh", args, { cwd: ROOT, timeout: 60_000 });
      return JSON.parse(stdout);
    };
    // Any inability to ask is UNVERIFIED. It is never allowed to fall through
    // into a verdict — that fall-through is how the original J5 was born.
    let unaskable = "";
    let evidence = null;   // the successful run, once observed
    let looked = 0;        // completed runs actually inspected
    let seen = 0;          // runs the platform reported at all
    try {
      for (const [file, keys] of suiteJobKeys) {
        const runs = await gh(["run", "list", "--workflow", file, "--limit", "20",
                               "--json", "databaseId,conclusion,status,url,createdAt"]);
        seen += runs.length;
        for (const r of runs) {
          if (r.status !== "completed") continue;   // in-flight answers nothing
          looked++;
          const { jobs } = await gh(["run", "view", String(r.databaseId), "--json", "jobs"]);
          const suiteJobs = (jobs ?? []).filter((j) =>
            keys.some((k) => j.name === k || j.name.startsWith(`${k} (`)));
          // The guard, not the shorthand: `[].every` is true on empty.
          if (suiteJobs.length > 0 && suiteJobs.every((j) => j.conclusion === "success")) {
            evidence = { file, url: r.url, createdAt: r.createdAt,
                         jobs: suiteJobs.map((j) => j.name).join(", ") };
            break;
          }
        }
        if (evidence) break;
      }
    } catch (e) {
      unaskable = e.code === "ENOENT"
        ? "the gh CLI is not installed"
        : String(e.stderr || e.message || e).trim().split("\n")[0];
    }

    if (unaskable) {
      record("J5", "the test suite runs in CI", null,
        `could not ask GitHub Actions: ${unaskable} · `
        + `the way out: install gh and \`gh auth login\`, or set GH_TOKEN for this job · `
        + `${declared} declares a suite job, but that is a YAML file, not a run`);
    } else if (evidence) {
      record("J5", "the test suite runs in CI", true,
        `observed green: ${evidence.jobs} in ${evidence.file} · ${evidence.createdAt} · ${evidence.url}`);
    } else {
      record("J5", "the test suite runs in CI", false,
        `${declared} declares a suite job and the platform has never run it green · `
        + `${seen} run(s) reported, ${looked} completed run(s) inspected, none with the suite job(s) green · `
        + `a YAML file is not a run`);
    }
  }
} catch (e) {
  // Reaching here means J5 itself broke — the workflow directory is missing or
  // unreadable. That is not evidence about CI either way.
  record("J5", "the test suite runs in CI", null, `J5 could not run: ${e.message}`);
}

/* ── J6 ── the routes a judge takes do not break ────────────────────────── */
if (!LOCAL_ONLY) {
  try {
    const paths = ["/", "/app.html", "/web/ledger.html", "/does-not-exist"];
    const seen = [];
    for (const p of paths) {
      const r = await get(p);
      const trace = /TypeError|ReferenceError|Uncaught|Traceback|Internal Server Error/i.test(r.body);
      seen.push(`${p} ${r.status}${trace ? " STACKTRACE" : ""}`);
    }
    const bad = seen.filter((s) => /STACKTRACE|\b5\d\d\b/.test(s));
    record("J6", "no stack trace or 5xx on any judge path", bad.length === 0, seen.join(" · "));
  } catch (e) { record("J6", "judge paths survive", false, e.message); }
}

/* ── J8 ── unpublishing actually unpublishes ────────────────────────────── */
if (!LOCAL_ONLY) {
  try {
    // A found leak, kept found. `Step`, `Verdict` and `Contract` are read-gated
    // on `data.is_public`, and demoting an exhibit used to clear that flag on
    // the Mission alone — so every mission ever published stayed world-readable
    // through its child rows. Three were exposed, one of them with deliberately
    // tampered steps in it.
    //
    // The observable is simple and does not care how the bug comes back: an
    // anonymous reader must see exactly one mission's rows, and it must be the
    // one on the front page.
    const APP = (await read("web/connect.js")).match(/APP_ID\s*=\s*"([0-9a-f]+)"/)?.[1];
    const anon = async (entity) => {
      const r = await fetch(`https://app.base44.com/api/apps/${APP}/entities/${entity}`);
      return r.ok ? await r.json() : [];
    };
    const [mission] = await anon("Mission");
    const exposed = {};
    for (const e of ["Step", "Verdict", "Contract"]) {
      exposed[e] = [...new Set((await anon(e)).map((r) => r.mission_id))];
    }
    const stray = Object.entries(exposed)
      .filter(([, ids]) => ids.some((id) => id !== mission?.id))
      .map(([e, ids]) => `${e}→${ids.length} missions`);
    record("J8", "an anonymous reader sees only the published mission",
      Boolean(mission) && stray.length === 0,
      stray.length
        ? `leaking: ${stray.join(", ")} (exhibit is ${mission?.id})`
        : `${mission?.id} only · ${Object.entries(exposed).map(([e, i]) => `${e} ${i.length}`).join(" · ")}`);
  } catch (e) { record("J8", "unpublishing actually unpublishes", false, e.message); }
}

/* ── J9 ── the exhibit does not depend on a third-party CDN ─────────────── */
if (!LOCAL_ONLY) {
  try {
    // During testing the SDK import from esm.sh failed once. The page fell back
    // to its written script and said so honestly — and the visitor still lost
    // the only thing on the site worth looking at. The exhibit is read-only and
    // world-readable, so it needs no SDK; this asserts both halves of that.
    const app = await (await fetch(SITE + "/app.html")).text();
    const usesFetchClient = /publicClient\(/.test(app) && /public-read\.js/.test(app);
    // Structural, but the ordering is the property that matters: the exhibit has
    // to be resolved before anything awaits the CDN import.
    const exhibitFirst = app.indexOf("publicClient(") < app.indexOf("await connect()");

    const APP = (await read("web/connect.js")).match(/APP_ID\s*=\s*"([0-9a-f]+)"/)?.[1];
    // With an Origin header, because that is the only condition under which a
    // CORS header is returned at all. Asking without one and then asserting on
    // the answer was a check that could only ever fail.
    const r = await fetch(`https://app.base44.com/api/apps/${APP}/entities/Mission?is_public=true&limit=1`, {
      headers: { Origin: SITE },
    });
    const cors = r.headers.get("access-control-allow-origin");
    const rows = r.ok ? await r.json() : [];

    record("J9", "the exhibit loads over plain fetch, before any CDN",
      usesFetchClient && exhibitFirst && rows.length === 1 && cors === "*",
      `publicClient in page: ${usesFetchClient} · resolved before connect(): ${exhibitFirst} · anonymous REST: ${rows.length} row, CORS ${cors}`);
  } catch (e) { record("J9", "the exhibit avoids the CDN", false, e.message); }
}

/* ── J7 ── every judge-facing claim is traceable ────────────────────────── */
try {
  // Claims that cannot be true of this product today. Each one is here because
  // it was actually written and shipped, not as a hypothetical.
  const BANNED = [
    [/real overnight run/i, "no overnight run has ever happened — the longest real run is seconds"],
    [/\b\d+\s*hours?\s+(unattended|overnight)/i, "hours unattended is not a number this product can cite"],
    [/what an agent actually did/i, "claims real provenance for generated demo events"],
    [/\b\d{1,3}\s*%\s*(confiden|certain|accura)/i, "a confidence percentage is exactly the thing this product argues against"],
  ];
  const FACES = ["index.html", "app.html", "web/ledger.html", "base44/shared/demo-data.js", "README.md"];
  const hits = [];
  for (const f of FACES) {
    const text = prose(await read(f).catch(() => ""));
    for (const [re, why] of BANNED) {
      const m = text.match(re);
      if (m) hits.push(`${f}: "${m[0]}" — ${why}`);
    }
  }
  record("J7", "no untraceable claim on a judge-facing surface",
    hits.length === 0,
    hits.length ? hits.join("\n         ") : "clean across " + FACES.length + " surfaces");
} catch (e) { record("J7", "claims are traceable", false, e.message); }

/* ── J10 ── nothing world-readable identifies a person ──────────────────── */
if (!LOCAL_ONLY) {
  try {
    // Asked with no credential of any kind, because that is the request that
    // leaked. Note what J8 does and does not do: it asks *which mission* an
    // anonymous reader can reach, and it passed — correctly — while every step
    // of that mission carried the operator's personal address in a field the
    // row rules have no way to withhold. Scoping and disclosure are two checks,
    // and this repository shipped only the first one.
    //
    // It reads the deployed API rather than the working copy on purpose: the
    // rows that leak were written by an earlier deploy, so a gate that reads
    // `publish/entry.js` would go green the moment the source was fixed and
    // say nothing about the sixteen rows still exposed.
    const APP = (await read("web/connect.js")).match(/APP_ID\s*=\s*"([0-9a-f]+)"/)?.[1];
    const EXHIBIT = "exhibit@sessiontwin.ai";
    const ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

    const leaks = [];
    for (const name of ["Mission", "Step", "Verdict", "Contract", "Checkpoint", "Approval"]) {
      const res = await fetch(`https://app.base44.com/api/apps/${APP}/entities/${name}?limit=500`);
      if (!res.ok) continue;
      for (const found of new Set((await res.text()).match(ADDRESS) ?? [])) {
        if (found !== EXHIBIT) leaks.push(`${name}: ${found}`);
      }
    }
    record("J10", "an anonymous read of the exhibit identifies no person",
      leaks.length === 0,
      leaks.length ? leaks.join(" · ") : `6 entities read unauthenticated · no address but ${EXHIBIT}`);
  } catch (e) { record("J10", "the exhibit identifies no person", false, e.message); }
}

/* ── verdict ────────────────────────────────────────────────────────────── */
/*
 * The passed count is counted, not subtracted.
 *
 * It used to read `results.length - failed.length`, which silently defines
 * "passed" as "did not fail" — so the moment a third state existed, every
 * UNVERIFIED check would have been reported to a judge as a pass. That is the
 * arithmetic form of the defect J5 was.
 *
 * Exit codes carry the same three states, so a caller cannot collapse them:
 *   0  every check was asked and every check held
 *   1  at least one check was asked and answered no
 *   2  nothing answered no, but at least one check could not be asked at all
 *      — NOT a pass. `check-folder-docs.sh` reserves 2 for exactly this.
 */
const passed = results.filter((r) => r.ok === true);
const failed = results.filter((r) => r.ok === false);
const unverified = results.filter((r) => r.ok !== true && r.ok !== false);
console.log(`\n${passed.length}/${results.length} passed`);
if (failed.length) console.log(`failing: ${failed.map((f) => f.id).join(", ")}`);
if (unverified.length) {
  console.log(`UNVERIFIED (nothing was measured — this is not a pass): ${unverified.map((u) => u.id).join(", ")}`);
}
console.log("");
process.exit(failed.length ? 1 : unverified.length ? 2 : 0);
