#!/usr/bin/env node
// stwin verify — the done gate, run where the model cannot reach it.
//
// The plugin's Stop hook grades the work on the developer's own machine, as the
// developer's own user, so its receipt says "local, unsigned: this receipt
// proves nothing off this machine" — Claude runs as that user and can rewrite
// it (KNOWN-LIMITS: two same-user recipes reach a false PASS). This is the same
// check, `check()` from plugin/lib/gate.mjs, run by GitHub Actions on a runner
// the agent that wrote the change never had a shell on. The run's log and its
// job summary are kept by GitHub; that is the receipt off the machine.
//
// What is graded, and against what:
//   the work  the checked-out tree of the pull request's head (or the pushed
//             commit), tracked and untracked files, .gitignore respected
//   the bar   `.stwin/done-when` (or the detected test command) as committed in
//             the BASE: the merge-base of the pull request with its target
//             branch, or the commit before a push. A pull request that edits
//             the bar, or deletes or edits a committed test, does not change
//             what is checked — the base's test files are put back first.
//
// Verdicts and exit codes:
//   PASS          0
//   FAIL          1 — the bar ran and failed; the failing test names are listed
//   INCONCLUSIVE  1 by default (`inconclusive: pass` makes it 0) — the check
//                 could not tell; this is never reported as PASS or as FAIL
//   NOT_CHECKED   1 — nothing was graded (no bar committed, no base); says why
//   harness error 2 — this script could not do its job (bad event, no git)
//
// It writes: a job summary ($GITHUB_STEP_SUMMARY), step outputs ($GITHUB_OUTPUT:
// verdict, receipt), one `::error`/`::notice` annotation, and the receipt as
// JSON at $RUNNER_TEMP/stwin-receipt.json (or STWIN_RECEIPT_PATH). It opens no
// network connection itself; the verifier's install step (`npm ci
// --ignore-scripts` in the clean copy) fetches the project's dependencies.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { check, redact, redactDeep, pluginVersion } = await import(path.join(HERE, "..", "plugin", "lib", "gate.mjs"));

export const VERIFIED_BY_ACTION = "stwin verify (GitHub Actions runner; not the model, not the author's machine)";
const ZERO = /^0{40}$/;

function out(line) { process.stdout.write(`${line}\n`); }
function fail(msg) { out(`::error title=stwin verify::${oneLine(msg)}`); process.stderr.write(`stwin verify: ${msg}\n`); process.exit(2); }
function oneLine(s) { return String(s).replace(/\r?\n/g, " ").replace(/%/g, "%25"); }
function gitIn(dir, args) { return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); }
function hasCommit(dir, rev) { try { gitIn(dir, ["cat-file", "-e", `${rev}^{commit}`]); return true; } catch { return false; } }

/**
 * The base the bar is read from, and why. Pure over its inputs so the choice is
 * tested without a runner: { base, why } or { base: null, why }.
 */
export function chooseBase({ eventName, event, explicitBase, dir }) {
  if (explicitBase) {
    if (!hasCommit(dir, explicitBase)) return { base: null, why: `the base input ${explicitBase} is not a commit in this checkout (fetch it, e.g. actions/checkout with fetch-depth: 0)` };
    return { base: gitIn(dir, ["rev-parse", `${explicitBase}^{commit}`]), why: "the base input" };
  }
  if (eventName === "pull_request" || eventName === "pull_request_target" || eventName === "merge_group") {
    const target = event?.pull_request?.base?.sha || event?.merge_group?.base_sha;
    if (!target) return { base: null, why: `the ${eventName} event carries no base sha` };
    if (!hasCommit(dir, target)) return { base: null, why: `the target branch's commit ${target.slice(0, 12)} is not in this checkout; use actions/checkout with fetch-depth: 0` };
    try {
      const mb = gitIn(dir, ["merge-base", target, "HEAD"]);
      return { base: mb, why: `the merge-base of HEAD with the target branch (${String(event?.pull_request?.base?.ref || "base")} @ ${target.slice(0, 12)})` };
    } catch { return { base: null, why: `HEAD and the target branch ${target.slice(0, 12)} share no history in this checkout; use fetch-depth: 0` }; }
  }
  if (eventName === "push") {
    const before = event?.before;
    if (!before || ZERO.test(before)) return { base: null, why: "a push that created a branch has no commit before it; set the `base` input (e.g. the default branch) to grade it" };
    if (!hasCommit(dir, before)) return { base: null, why: `the commit before the push, ${before.slice(0, 12)}, is not in this checkout; use fetch-depth: 0` };
    return { base: before, why: `the commit before the push (${before.slice(0, 12)})` };
  }
  return { base: null, why: `the ${eventName || "unknown"} event names no base; set the \`base\` input` };
}

/** The receipt: what was graded, against what, the verdict, and where the run that says so lives. */
export function receiptOf(result, { env = process.env, baseWhy, eventName } = {}) {
  const server = env.GITHUB_SERVER_URL || "https://github.com";
  const run = env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
    ? `${server}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}${env.GITHUB_RUN_ATTEMPT ? `/attempts/${env.GITHUB_RUN_ATTEMPT}` : ""}`
    : null;
  return {
    v: 1,
    kind: "stwin verify receipt",
    verdict: result.verdict,
    at: new Date().toISOString(),
    verifiedBy: { who: VERIFIED_BY_ACTION, runner: env.RUNNER_OS || null, plugin: pluginVersion() },
    repository: env.GITHUB_REPOSITORY || null,
    event: eventName || null,
    run,
    workflow: env.GITHUB_WORKFLOW_REF || null,
    base: result.base || null,
    baseWhy: baseWhy || null,
    head: result.head || null,
    snapshot: result.snapshot || null,
    bar: result.bar ? { command: result.bar.command, source: result.bar.source } : null,
    graded: result.graded || null,
    reason: result.reason || result.why || null,
    failing: result.failing || [],
    restoredTests: !!result.restoredTests,
    proves: run
      ? "this verdict was computed on a GitHub Actions runner; the run linked above, and its log, are kept by GitHub, not by the author's machine"
      : "this verdict was computed outside a GitHub Actions run (no GITHUB_RUN_ID): it proves nothing more than a local receipt",
  };
}

/** The job summary, in Markdown. */
export function summaryOf(r) {
  const icon = { PASS: "✅", FAIL: "❌", INCONCLUSIVE: "⚠️", NOT_CHECKED: "⏸️", NO_CHANGE: "⏸️" }[r.verdict] || "⚠️";
  const lines = [`## ${icon} stwin verify: ${r.verdict}`, ""];
  if (r.bar) lines.push(`- **Bar:** \`${r.bar.command}\` (${r.bar.source})`);
  if (r.base) lines.push(`- **Base:** \`${r.base.slice(0, 12)}\` — ${r.baseWhy}`);
  if (r.head) lines.push(`- **Work:** \`${r.head.slice(0, 12)}\` (${r.graded || "the checked-out tree"})`);
  if (r.failing.length) lines.push(`- **Failing:** ${r.failing.map((n) => `\`${n.replace(/`/g, "'")}\``).join(", ")}`);
  if (r.reason) lines.push(`- **Why:** ${r.reason}`);
  lines.push(`- **Verified by:** ${r.verifiedBy.who}`);
  if (r.run) lines.push(`- **Run:** ${r.run}`);
  lines.push("", "<details><summary>Receipt (JSON)</summary>", "", "```json", JSON.stringify(r, null, 2), "```", "", "</details>", "");
  return lines.join("\n");
}

/** The exit code for a verdict. */
export function exitFor(verdict, { inconclusive = "fail" } = {}) {
  if (verdict === "PASS") return 0;
  if (verdict === "INCONCLUSIVE") return inconclusive === "pass" ? 0 : 1;
  return 1;
}

export async function main(env = process.env) {
  const dir = path.resolve(env.STWIN_WORKING_DIRECTORY || env.GITHUB_WORKSPACE || process.cwd());
  const inconclusive = String(env.STWIN_INCONCLUSIVE || "fail").trim().toLowerCase();
  if (!["fail", "pass"].includes(inconclusive)) fail(`inconclusive must be "fail" or "pass", not ${JSON.stringify(env.STWIN_INCONCLUSIVE)}`);
  let event = {};
  if (env.GITHUB_EVENT_PATH) {
    try { event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8")); }
    catch (e) { fail(`could not read the event payload at ${env.GITHUB_EVENT_PATH}: ${e.message}`); }
  }
  const eventName = env.GITHUB_EVENT_NAME || "";
  try { gitIn(dir, ["rev-parse", "--verify", "HEAD^{commit}"]); }
  catch { fail(`${dir} is not a git checkout with a commit; run actions/checkout first`); }
  if (gitIn(dir, ["rev-parse", "--is-shallow-repository"]) === "true") {
    out("::notice title=stwin verify::shallow checkout — the base may be missing; actions/checkout with fetch-depth: 0 avoids that");
  }

  const chosen = chooseBase({ eventName, event, explicitBase: (env.STWIN_BASE || "").trim(), dir });
  const result = chosen.base
    ? check(dir, { base: chosen.base })
    : { verdict: "NOT_CHECKED", why: chosen.why, head: gitIn(dir, ["rev-parse", "HEAD"]) };
  // NO_CHANGE: the work's tree is the base's and HEAD is the base: nothing to grade.
  if (result.verdict === "NO_CHANGE") { result.verdict = "NOT_CHECKED"; result.why = "the work is the base itself: no change to grade"; }
  const receipt = redactDeep(receiptOf(result, { env, baseWhy: chosen.why, eventName }), [dir]);

  const receiptPath = env.STWIN_RECEIPT_PATH || path.join(env.RUNNER_TEMP || dir, "stwin-receipt.json");
  fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summaryOf(receipt) + "\n");
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `verdict=${receipt.verdict}\nreceipt=${receiptPath}\n`);

  const why = redact(receipt.reason || "", [dir]);
  const head = `stwin verify: ${receipt.verdict}${receipt.bar ? ` — \`${receipt.bar.command}\`` : ""}`;
  if (receipt.verdict === "PASS") out(`::notice title=stwin verify::${oneLine(`${head} passed against the bar committed in ${receipt.base.slice(0, 12)}`)}`);
  else out(`::error title=stwin verify::${oneLine(`${head}${receipt.failing.length ? ` — failing: ${receipt.failing.join(", ")}` : ""}${why ? ` — ${why}` : ""}`)}`);
  process.stderr.write(`${head}\n${why ? `  ${why}\n` : ""}  receipt: ${receiptPath}\n`);
  return exitFor(receipt.verdict, { inconclusive });
}

if (path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => fail(e?.stack || String(e)));
}
