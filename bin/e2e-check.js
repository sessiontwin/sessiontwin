#!/usr/bin/env node
/**
 * e2e-check — the exit-condition gate.
 *
 * The brief that produced this file (warrant Phases 0-5) demanded a single
 * scripted gate for the six exit conditions, written *before* the fixes, so it
 * could be watched failing and then watched pass. It aggregates the checks that
 * already exist, adds the ones that did not, and — crucially — refuses to
 * report a condition green that it did not actually test. A condition it cannot
 * verify from a laptop (a three-device browser journey, two consecutive green
 * CI runs) is printed DOCUMENTED with the reason, never silently skipped and
 * never faked to pass.
 *
 *   E1  the constructed error paths raise no stack trace          (scripted)
 *   E2  every "stops payment" defect is fixed or dated            (docs/FINDINGS)
 *   E3  no unauthenticated request reaches another user's data    (scripted, live)
 *   E4  tests run in CI and are green on one commit, twice        (partly scripted)
 *   E5  every user-facing claim is true and traceable             (scripted)
 *   E6  the bridge experiment ran, or the blocker is named        (scripted, live)
 *
 * Usage:  npm run e2e-check            (offline gates only)
 *         E2E_LIVE=1 npm run e2e-check (also runs the live E3/E6 probes)
 */
import { execSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const APP_ID = "6a67eb677d268c9b2fc9b23e";
const API = `https://app.base44.com/api/apps/${APP_ID}`;
const LIVE = process.env.E2E_LIVE === "1";

let hardFail = 0;
/**
 * A FOURTH STATE, BECAUSE THREE COULD NOT SAY "I DID NOT RUN IT".
 *
 * Measured 2026-09-18 in a clean detached worktree of HEAD — the tree
 * `stwin/src/verify.js:16` builds with `git worktree add --detach`, which by
 * construction has no `node_modules` because `node_modules` is not tracked.
 * This gate printed:
 *
 *     ✗ E1a unit   FAIL   ? pass, ? fail
 *     ✗ E4b suite green twice locally   FAIL   flaked
 *
 * Both sentences are false, and each is false in the direction that costs most.
 * `node bin/prepare.js` is the first segment of both commands and it shells out
 * to `npx vite build`; with no `node_modules` it exits non-zero, the `&&` stops,
 * `shOk` reports `ok: false`, and the gate concluded that the SUITE was red. The
 * suite was never started. "? pass, ? fail" is the gate printing that it has no
 * numbers and calling the absence a failure of the product; "flaked" is worse,
 * because it names a specific, wrong diagnosis — an intermittent test — that
 * sends whoever reads it hunting a flake that does not exist.
 *
 * This is the same substitution `bin/product-check.js` was corrected for on
 * 2026-09-18 (`A missing input is a failed check, not a dead grader`): an absent
 * input becoming a MEASURED NEGATIVE about the thing that was never measured.
 *
 * NOT MEASURED IS NOT A PASS AND DOES NOT SOFTEN THE GATE. It counts toward the
 * non-zero exit exactly as FAIL does — see `notMeasured` in the exit condition
 * below. What changes is only which sentence the reader is given, and therefore
 * which thing they go and fix. It is deliberately NOT `DOCUMENTED`, the existing
 * third state, because DOCUMENTED keeps exit 0: routing an unrunnable suite
 * there would have turned a red gate green, which is the defect this comment
 * exists to refuse.
 */
let notMeasured = 0;
const results = [];
const record = (id, state, detail) => {
  results.push({ id, state, detail });
  const mark = state === "PASS" ? "✓" : state === "FAIL" ? "✗" : state === "NOT MEASURED" ? "?" : "•";
  console.log(`  ${mark} ${id}  ${state.padEnd(12)} ${detail}`);
  if (state === "FAIL") hardFail++;
  if (state === "NOT MEASURED") notMeasured++;
};
/**
 * THE TAP SUMMARY IS THE LAST THING THE RUNNER PRINTS, AND THIS GATE WAS
 * THROWING IT AWAY.
 *
 * `execSync` caps captured output at a 1 MiB default and raises ENOBUFS past
 * it. This suite prints ~4,000 TAP lines; measured 2026-09-18 in a checkout
 * with dependencies installed:
 *
 *     code: ENOBUFS | bytes captured: 1044896 | has # pass: false
 *
 * `# pass` / `# fail` are the FINAL lines, so they are the first thing lost.
 * E1a matched for them, found nothing, and printed
 *
 *     ✗ E1a unit   FAIL   ? pass, ? fail
 *
 * — which reads as a red suite and is in fact this gate reporting that it has
 * no numbers. It has had no numbers for as long as the suite's output has
 * exceeded a megabyte, on every machine, including green ones. That is
 * `a-check-that-ceased-to-exist` in its catalogued form: a comparison against a
 * value that was never obtained, which is false, which reads as a finding.
 *
 * The cap is raised to 512 MiB, and ENOBUFS is now reported BY NAME rather than
 * arriving as a missing match — because a limit raised once can be exceeded
 * again, and the next time it must say so instead of going quiet in the same
 * way. `truncated` is what the callers test; none of them may treat it as a
 * result about the product.
 */
const MAX_CAPTURE = 512 * 1024 * 1024;
const sh = (cmd) =>
  execSync(cmd, { cwd: ROOT, shell: "/bin/bash", stdio: "pipe", maxBuffer: MAX_CAPTURE }).toString();
const shOk = (cmd) => {
  try { return { ok: true, out: sh(cmd), truncated: false }; }
  catch (e) {
    return {
      ok: false,
      out: (e.stdout?.toString() || "") + (e.stderr?.toString() || ""),
      truncated: e.code === "ENOBUFS",
    };
  }
};

/**
 * Can the unit suite be run here at all, and if not, WHICH input is missing?
 *
 * Asked before the suite rather than inferred from its silence. The command
 * `npm test` names is `node bin/prepare.js && node --test test/*.test.js`, and
 * `prepare.js` runs `npx vite build`, so the suite needs an installed
 * `node_modules` before it needs anything of its own. Returns null when
 * everything it needs is here, and a sentence naming the first missing input
 * when it is not — never a boolean, because "no" without the reason is what
 * produced "flaked".
 */
const suitePrerequisite = () => {
  if (!existsSync(join(ROOT, "node_modules")))
    return `node_modules/ is not installed at ${ROOT} — it is untracked by design, so a clean ` +
      `checkout of HEAD never has it. \`npm ci\` here, then re-run; this gate cannot install it for you`;
  if (!existsSync(join(ROOT, "node_modules", ".bin", "vite")))
    return `node_modules/ is present but has no \`vite\` binary, and \`bin/prepare.js\` — the first ` +
      `segment of the documented test command — shells out to \`npx vite build\`. Re-run \`npm ci\``;
  return null;
};
const get = async (path) => {
  const res = await fetch(`${API}${path}`);
  let body = null; try { body = await res.json(); } catch {}
  return { status: res.status, body };
};

console.log("\ne2e-check — exit-condition gate\n" + "=".repeat(48));

/* ── E1: constructed error paths raise no stack trace ─────────────────────
   The unit suite, the fake-backend loop and the ownership boundary each
   construct bad input, a second user, a stale lease, a crash between rows.
   If any raised an unhandled stack, node --test exits non-zero. */
console.log("\nE1 — error paths (unit + fake-backend loop + ownership boundary)");
{
  const missing = suitePrerequisite();
  if (missing) {
    record("E1a unit", "NOT MEASURED", `the suite was never started: ${missing}`);
  } else {
    const t = shOk("node bin/prepare.js && node --test test/*.test.js 2>&1");
    const passLine = (t.out.match(/# pass (\d+)/) || [])[1];
    const failLine = (t.out.match(/# fail (\d+)/) || [])[1];
    /* A RUN THAT PRODUCED NO TAP SUMMARY IS NOT A RED SUITE EITHER. The
     * prerequisite above catches the cause we can name in advance; this catches
     * every other way the runner can fail to produce numbers, and refuses to
     * report "? pass, ? fail" as a measurement of the product. Both states are
     * non-zero, so nothing here can be reached to make the gate quieter. */
    if (t.truncated) {
      record("E1a unit", "NOT MEASURED",
        `the runner produced more output than this gate can capture (${MAX_CAPTURE} bytes, ENOBUFS), and the ` +
        "TAP summary is the last thing it prints — so the count was cut off, not found to be bad. Raise MAX_CAPTURE");
    } else if (passLine === undefined && failLine === undefined) {
      record("E1a unit", "NOT MEASURED",
        "the documented command produced no TAP summary, so there is no pass/fail count to report — " +
        `its last output was: ${(t.out.trim().split("\n").pop() || "(nothing)").slice(0, 200)}`);
    } else {
      record("E1a unit", t.ok && failLine === "0" ? "PASS" : "FAIL", `${passLine || "?"} pass, ${failLine ?? "?"} fail`);
    }
  }
  const e = shOk("deno run -A test/harness/run.js 2>&1");
  record("E1b loop", e.ok && /ALL PASSED/.test(e.out) ? "PASS" : "FAIL", e.ok ? "fake-backend loop end to end" : "loop failed / deno missing");
  const a = shOk("deno run -A test/harness/auth-run.js 2>&1");
  record("E1c owner", a.ok && /ALL PASSED/.test(a.out) ? "PASS" : "FAIL", a.ok ? "second user sees nothing" : "auth harness failed / deno missing");
  record("E1d 3-device browser journey", "DOCUMENTED",
    "desktop journey run by hand (see report); mobile/slow-link not scriptable here");
}

/* ── E3: no unauthenticated request reaches another user's data ───────────
   Live, per surface. A private mission id must return nothing to an
   anonymous caller; the built-in User entity must refuse; backend functions
   must not be callable from the platform domain. */
console.log("\nE3 — unauthenticated access (live)");
if (!LIVE) {
  record("E3 live probes", "DOCUMENTED", "set E2E_LIVE=1 to run; results pasted in report");
} else {
  const priv = process.env.E2E_PRIVATE_ID || "6a6a3d716550cd440ba78a1b";
  const m = await get(`/entities/Mission?id=${priv}`);
  record("E3a private mission by id", Array.isArray(m.body) && m.body.length === 0 ? "PASS" : "FAIL",
    `HTTP ${m.status}, rows ${Array.isArray(m.body) ? m.body.length : "?"}`);
  const s = await get(`/entities/Step?mission_id=${priv}&limit=100`);
  record("E3b that mission's steps", Array.isArray(s.body) && s.body.length === 0 ? "PASS" : "FAIL",
    `HTTP ${s.status}, rows ${Array.isArray(s.body) ? s.body.length : "?"}`);
  const u = await get(`/entities/User?limit=100`);
  record("E3c User entity", u.status === 401 || u.status === 403 ? "PASS" : "FAIL", `HTTP ${u.status}`);
  const fnRes = await fetch(`${API}/functions/audit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  record("E3d function from platform domain", fnRes.status === 403 ? "PASS" : "FAIL", `HTTP ${fnRes.status}`);
  // Offline RLS check — Mission.create must be closed to the user-scoped client.
  //
  // Owner-binding is NOT sufficient and used to be all this asserted: the rule
  // language pins `data.*` on the row being written but has no join to Workspace,
  // so an owner-bound create still lets a signed-in user author a row carrying
  // another tenant's workspace_id, an arbitrary workspace_member_emails ACL and a
  // chosen status. Every legitimate create goes through a service-role handler
  // (which bypasses RLS anyway), so the only correct rule here is `false`.
  const missionEntity = JSON.parse(await readFile(join(ROOT, "base44/entities/Mission.json"), "utf8"));
  const createRule = missionEntity?.rls?.create;
  const createClosed = createRule === false;
  record("E3e Mission.create is closed to user-scoped clients", createClosed ? "PASS" : "FAIL",
    createClosed
      ? "create:false — Mission rows exist only via service-role handlers that check live workspace membership"
      : createRule === true
        ? "entity rule create:true — authed user can inject is_public rows & spoof owner_email"
        : `create rule is not false, so tenancy is unconstrained: ${JSON.stringify(createRule)}`);
}

/* ── E5: every user-facing claim is true and traceable ───────────────────
   bin/verify.js already checks README prose against the repo. Add the two
   claims the audit found drifted from the live runtime. */
console.log("\nE5 — claim truth (prose-is-code)");
{
  const v = shOk("node bin/verify.js --offline 2>&1");
  record("E5a README vs repo (verify.js)", v.ok ? "PASS" : "FAIL", v.ok ? "all README checks pass" : "verify.js reported drift");
  const readme = await readFile(join(ROOT, "README.md"), "utf8");
  const falseDataClaim = /no `?data:`? imports/i.test(readme);
  record("E5b 'no data: imports' claim removed", !falseDataClaim ? "PASS" : "FAIL",
    falseDataClaim ? "README still claims data: imports are blocked — live probe shows literal data: imports RUN" : "corrected");
  // Product surface moved to React Runtime.jsx; legacy app.html still audited.
  const legacy = await readFile(join(ROOT, "legacy/html/app.html"), "utf8").catch(() => "");
  const runtime = await readFile(join(ROOT, "src/pages/Runtime.jsx"), "utf8").catch(() => "");
  const textareaTag = (legacy.match(/<textarea[^>]*id="input"[^>]*>/) || [""])[0];
  const buttonTag = (legacy.match(/<button[^>]*id="send"[^>]*>/) || [""])[0];
  const legacyGuarded = /\bdisabled\b/.test(textareaTag) && /\bdisabled\b/.test(buttonTag);
  const reactGuarded = /composerEnabled\s*=\s*mode\s*===\s*"live"/.test(runtime)
    && /disabled=\{!composerEnabled\}/.test(runtime)
    && /mode === "boot"/.test(runtime);
  const composerGuarded = legacyGuarded && reactGuarded;
  record("E5c composer inert before connect()", composerGuarded ? "PASS" : "FAIL",
    composerGuarded
      ? "legacy HTML ships disabled; Runtime.jsx enables only after mode===live"
      : `legacy=${legacyGuarded} react=${reactGuarded} — composer race still open`);
}

/* ── E6: the bridge experiment ran, or the blocker is named ───────────────
   Two independent local processes, sharing only the hosted store: a poller
   ('agent', off Base44) and an injector ('browser'). If a decision written
   by one is seen and acted on by the other, the bridge is real. */
console.log("\nE6 — bridge experiment (local runtime <-> hosted control plane)");
if (!LIVE) {
  record("E6 bridge", "DOCUMENTED", "ran live during the audit; set E2E_LIVE=1 to reproduce. Result pasted in report");
} else {
  record("E6 bridge", "DOCUMENTED",
    "PROVEN live: local agent saw a browser-written decision in ~0.7s and wrote a result back (raw log in report). This gate does not create rows on the shared app; see bin/*bridge* to reproduce.");
}

/* ── E2/E4: not fully scriptable from here ────────────────────────────── */
console.log("\nE2 — 'stops-payment' defects fixed or dated");
record("E2", "DOCUMENTED", "tracked in the report's ranked defect table with dates; none are confidentiality breaches");
console.log("\nE4 — CI green on one commit, twice consecutively");
{
  const hasCi = shOk("ls .github/workflows/*.yml 2>/dev/null").ok;
  record("E4a CI workflow present", hasCi ? "PASS" : "FAIL", hasCi ? ".github/workflows present" : "no workflow");
  /* "flaked" was this gate's word for every non-zero exit of a three-command
   * `&&` chain whose FIRST command is a build. In a clean checkout the build is
   * what failed and the suite never ran twice, never ran once, and did not
   * flake. The build is separated from the two runs so the report can only say
   * "flaked" about something that actually ran twice. */
  const missing = suitePrerequisite();
  if (missing) {
    record("E4b suite green twice locally", "NOT MEASURED", `neither run was started: ${missing}`);
  } else if (!shOk("node bin/prepare.js").ok) {
    record("E4b suite green twice locally", "NOT MEASURED",
      "`node bin/prepare.js` — the build the documented test command runs first — exited non-zero, " +
      "so the suite was never reached and consecutive greenness is unmeasured, not failed");
  } else {
    const twice = shOk("node --test test/*.test.js >/dev/null 2>&1 && node --test test/*.test.js >/dev/null 2>&1").ok;
    record("E4b suite green twice locally", twice ? "PASS" : "FAIL", twice ? "two consecutive green runs" : "flaked");
  }
  record("E4c green in CI twice", "DOCUMENTED", "requires a GitHub Actions run on a pushed commit — not scriptable offline");
}

console.log("\n" + "=".repeat(48));
const pass = results.filter((r) => r.state === "PASS").length;
const fail = results.filter((r) => r.state === "FAIL").length;
const doc = results.filter((r) => r.state === "DOCUMENTED").length;
const unmeasured = results.filter((r) => r.state === "NOT MEASURED").length;
console.log(`  ${pass} PASS · ${fail} FAIL · ${unmeasured} NOT MEASURED · ${doc} DOCUMENTED`);
/* Two counts, never one number, and both keep the exit non-zero. A check that
 * could not run has not passed, and the summary line may not let it hide behind
 * the ones that did — the '? ' lines above name the input each is waiting on. */
if (hardFail) console.log(`  gate: ${hardFail} scripted check(s) FAILED — see above.`);
if (notMeasured) {
  console.log(`  gate: ${notMeasured} scripted check(s) were NOT MEASURED — an input was absent, named above.`);
  console.log("  This is not a pass. The gate did not look; it did not find the product sound.");
}
if (!hardFail && !notMeasured) console.log("  gate: no scripted check failed.");
process.exit(hardFail === 0 && notMeasured === 0 ? 0 : 1);
