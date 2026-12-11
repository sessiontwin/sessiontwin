/**
 * AN EMPLOYEE MAY RUN ITS OWN REPOSITORY'S TESTS WITHOUT WAKING ANYONE — ONCE.
 *
 * MEASURED ON LIVE MISSIONS (cli://claude-code, 2026-10). On a repository whose
 * suite lives in a subdirectory — `app/package.json` scripts.test, a README
 * that says `cd app && npm test` — the employee ran `cd app && npm test`,
 * `npm test --prefix app` and `node --test app/test`. stwin's classifier
 * (`classifyShell`, hooks/lib.mjs) reads a script body only at the repository
 * root, so it names none of those: each is `shell.run`, IRREVERSIBLE, and the
 * policy `stwin init` writes sends that to `defaults.unclassified:
 * REQUIRE_APPROVAL`. Every test run waited MORNING_MAX_WAIT_MS (300s) for a
 * human decision — most of each ~6-minute mission.
 *
 * THE MECHANISM IS stwin's OWN, and so is its premise. `contractCommandRule`
 * (stwin src/init.js) writes `contract-commands`: ALLOW, `target.command` `in`
 * a list of EXACT strings, "the contract's own commands — the verifier runs
 * these on every check regardless". That premise is what makes such a run
 * ACCOUNTABLE: a `shell.run` has no probe, except that a command which IS a
 * frozen contract outcome names itself (`contractOutcomeRun`, stwin
 * src/adapters.js), so PostToolUse can settle it COMMITTED or FAILED.
 *
 * A grant that is not also an outcome breaks that premise, and the cost was
 * measured: the run resolves UNKNOWN, `all-effects-resolved` can never hold,
 * and a mission whose verdict is PASS goes VERIFYING → QUARANTINED — a human
 * woken at the END instead of the middle. So a test command is granted only by
 * being CARRIED: it becomes a contract outcome first, and the rule is derived
 * from that outcome by stwin's own function. Nothing is granted that the
 * verifier does not run.
 *
 * CARRIED ONLY WHEN GREEN AT BASE, measured the way the verifier will grade it
 * (`measureRepoTests`, lib/repo-tests.js: stwin's own `verify()` on a clean
 * checkout of HEAD). A suite already red would fail correct work, so it is
 * neither carried nor granted, `contract.repo_tests` says why, and the brief
 * says the command waits for a human. This is the rule lib/repo-tests.js
 * already applies to the root `npm test` of a claimed mission, and the shape
 * `stwin init` itself writes for a root suite (work plus regression).
 *
 * WHAT IS CARRIED: a package one directory down, from a TRACKED package.json
 * (the verifier's clean checkout sees only tracked files), whose `scripts.test`
 * stwin's own classifier reads as `test.run` from inside that directory — the
 * reading it gives `npm test` at the root, where the shipped policy already
 * ALLOWs it — and whose directory name is a plain word. ONE spelling,
 * `npm test --prefix D`, the one the brief names. Every extra spelling would be
 * one more graded run of the same suite and one more irreversible effect, so
 * `npm --prefix D test` and the README's `cd D && npm test` are NOT granted.
 * Nor is `node --test D/test`: measured under Node 22, a directory operand is
 * loaded as a module and fails (`Cannot find module '…/app/test'`).
 *
 * Anything appended — `; curl x`, `&& rm`, a pipe — is a different string and
 * still goes to a human. So does the same command run in the background: the
 * merged rule carries `target.background exists false`, because a backgrounded
 * run is a different effect (the hook spells it `{command, background: true}`)
 * that kill -9 recovery cannot see, and it is not the run the verifier makes.
 *
 * WHAT THE EMPLOYEE IS TOLD is computed, not asserted. Each command the brief
 * names is evaluated by stwin's own `Policy` against the effect the hook will
 * propose for it, with the taint `stwin effect propose` will derive for this
 * contract (`deriveTaint`), and its kind's repeatability is read from stwin's
 * adapter table. A `test.run` (root `npm test`) runs as often as needed. A
 * granted `shell.run` runs ONCE: stwin refuses a settled `shell.run` identity
 * a second time ("an identity names one effect"; only test.run, build.run and
 * file.read are re-attemptable), and each run spends one of the mission's
 * irreversible-effect budget. The brief says exactly that. A claimed mission
 * whose done-when came off the wire is tainted, `tainted-escalation` keeps an
 * IRREVERSIBLE `shell.run` with a human, and the brief says the command waits.
 *
 * WHEN IT WRITES. Only when this preparation's `stwin init` wrote
 * `stwin.policy.json` (`grant: true`; run.js measures it — init keeps an
 * operator's existing policy). Contract first, then policy: a carried outcome
 * without its grant is a graded command whose run still queues; a grant
 * without its outcome is an effect nobody can account for.
 *
 * RESIDUAL, stated:
 *   · once per mission. The repeatable fix — `npm test --prefix D` read as
 *     `test.run` from D's own script body — is stwin's classifier
 *     (hooks/lib.mjs), not this file.
 *   · the grant is an exact string read once, at preparation. An employee that
 *     rewrites `D/package.json` scripts.test mid-mission and then runs the
 *     granted command runs the new script unasked (the verifier then grades
 *     that same script).
 *   · the measured live forms `cd app && node --test …` and pipes to `tail`
 *     are not granted, and under exact-string matching never can be; whether a
 *     live model follows the brief to `npm test --prefix D` is not measured.
 */
import { writeFileNoFollowWithin } from "./fs-trust.js";
import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Policy, validateBundle } from "stwin/policy";
import { classify, isRepeatable } from "stwin/adapters";
import { stwinBin } from "./stwin.js";
import { git } from "./git.js";
import { measureRepoTests, GREEN_AT_BASE, RED_AT_BASE, UNMEASURED_AT_BASE } from "./repo-tests.js";

/** The id of stwin's rule. Merged into, never duplicated. */
export const TEST_COMMANDS_RULE_ID = "contract-commands";

/** At most this many packages are registered; more are named as not registered. */
export const MAX_TEST_PACKAGES = 8;

/** A directory name that can be spelled into a command and mean only itself. */
const PLAIN_DIR = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;

/** The one spelling carried and granted for a package in `dir`, and named in the brief. */
export function testCommandFor(dir) {
  return `npm test --prefix ${dir}`;
}

/* The same stwin that `morning` spawns (`stwinBin`), so the classifier that
 * decides here is the classifier that will decide at run time. */
let internals = null;
async function stwinInternals() {
  if (!internals) {
    const root = dirname(dirname(stwinBin()));
    const load = (rel) => import(pathToFileURL(join(root, rel)).href);
    const [hooks, init] = await Promise.all([load("hooks/lib.mjs"), load("src/init.js")]);
    internals = {
      classifyShell: hooks.classifyShell,
      effectSpecForTool: hooks.effectSpecForTool,
      contractCommandRule: init.contractCommandRule,
      deriveTaint: init.deriveTaint,
    };
  }
  return internals;
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

function scriptsTest(path) {
  const t = readJson(path)?.scripts?.test;
  return typeof t === "string" && t.trim() ? t : null;
}

/**
 * The repository's runnable test packages: the root, and any directory one
 * level down, whose `package.json` is TRACKED (the verifier's clean checkout
 * sees only tracked files) and whose `scripts.test` stwin's classifier reads as
 * a test runner from inside that directory.
 *
 * @param {string} repo
 * @returns {Promise<Array<{dir: string, command: string, from: string}>>}
 *   `dir` is "." for the root, whose `npm test` is already `test.run` and is
 *   never carried or granted here
 */
export async function runnableTestPackages(repo) {
  const { classifyShell } = await stwinInternals();
  let listed;
  try {
    // Through lib/git.js: `ls-files` runs the repository's core.fsmonitor,
    // and this repository is the customer's, read before any mission starts.
    listed = git(repo, ["ls-files", "-z", "--", ":(glob)package.json", ":(glob)*/package.json"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 4 << 20 })
      .split("\0").filter(Boolean);
  } catch {
    return [];
  }
  const out = [];
  for (const rel of listed.sort()) {
    const dir = rel === "package.json" ? "." : rel.slice(0, -"/package.json".length);
    if (dir !== "." && (!PLAIN_DIR.test(dir) || dir === "node_modules")) continue;
    if (!scriptsTest(join(repo, rel))) continue;
    const cwd = dir === "." ? repo : join(repo, dir);
    if (classifyShell("npm test", cwd).kind !== "test.run") continue;
    out.push(dir === "."
      ? { dir, command: "npm test", from: "package.json scripts.test" }
      : { dir, command: testCommandFor(dir), from: `${dir}/package.json scripts.test` });
  }
  return out;
}

/**
 * Carry the repository's green test commands as contract outcomes, grant
 * exactly those through `contract-commands` in the policy `stwin init` just
 * wrote, and say — for the brief — what the frozen policy will let the
 * employee run without a decision, and how often.
 *
 * Never throws. A grant it cannot make is said in `log` and `error`, and the
 * brief lines are then computed against the files as they stand, so they stay
 * true either way.
 *
 * @param {string} repo
 * @param {{grant?: boolean}} [opts]  `grant` true only when this preparation's
 *   own `stwin init` wrote `stwin.policy.json`
 * @returns {Promise<{ok: boolean, granted: string[], brief: string[], log: string[], error?: string}>}
 */
export async function grantRepoTestCommands(repo, { grant = false } = {}) {
  const log = [];
  const granted = [];
  let ints;
  try { ints = await stwinInternals(); } catch (e) {
    return { ok: false, granted, brief: [], log: [`  ⚠ test commands: not registered — stwin could not be loaded (${e?.message || e})`], error: String(e?.message || e) };
  }
  const found = await runnableTestPackages(repo);
  const packages = found.slice(0, MAX_TEST_PACKAGES);
  if (found.length > packages.length) {
    log.push(`  ⚠ test commands: ${found.length} test packages, only the first ${MAX_TEST_PACKAGES} registered — `
      + `not registered: ${found.slice(MAX_TEST_PACKAGES).map((p) => p.dir).join(", ")}`);
  }
  if (!packages.length) return { ok: true, granted, brief: [], log };

  const policyPath = join(repo, "stwin.policy.json");
  const contractPath = join(repo, "contract.json");
  let contract = readJson(contractPath);
  let bundle = readJson(policyPath);
  let error = null;

  if (grant && !bundle) error = `${policyPath} could not be read as JSON`;
  else if (grant && !Array.isArray(contract?.outcomes)) error = `${contractPath} has no outcomes to carry the tests beside`;
  if (grant && !error) {
    const carried = await carryGreenTests(repo, contract, packages, log);
    if (carried.error) error = carried.error;
    if (carried.contract) contract = carried.contract;
    const rule = carried.added.length ? ints.contractCommandRule({ outcomes: carried.added }, repo) : null;
    const add = rule?.when?.["target.command"]?.in || [];
    if (add.length && !error) {
      const next = mergeIntoContractCommands(bundle, add, rule);
      const problems = validateBundle(next);
      if (problems.length) {
        error = `the merged policy would not validate: ${problems.join("; ")}`;
      } else {
        const w = writeAtomically(policyPath, next);
        if (w) error = `stwin.policy.json could not be written: ${w}`;
        else { bundle = next; granted.push(...add); }
      }
    }
  }
  if (error) log.push(`  ⚠ test commands: not registered — ${error}`);
  if (granted.length) {
    log.push(`  ⛨ test commands: ${granted.map((c) => `\`${c}\``).join(", ")} carried as outcomes and allowed by exact string (rule ${TEST_COMMANDS_RULE_ID})`);
  }

  const brief = [];
  for (const p of packages) {
    const verdict = assess(ints, repo, bundle, contract, p.command);
    if (verdict.decision === "ALLOW" && verdict.repeatable) {
      brief.push(`Tests: run them with exactly \`${p.command}\` (${p.from}). It runs without a human decision, as often as you need;`
        + " anything added to it is a different command, judged on its own, and may wait for one.");
    } else if (verdict.decision === "ALLOW") {
      brief.push(`Tests: run them with exactly \`${p.command}\` (${p.from}). That exact command runs without a human decision once on this mission:`
        + " stwin does not run the identical shell command a second time, each run spends one of the mission's irreversible-effect budget,"
        + " and anything added to it is a different command that may wait for a human. Run it when you expect it to pass;"
        + " the verifier runs it again on a clean checkout.");
    } else {
      brief.push(`Tests: \`${p.command}\` (${p.from}) is not pre-approved on this mission`
        + `${verdict.why ? ` (${verdict.why})` : ""}, so running it waits for a human decision.`);
    }
  }
  return { ok: !error, granted, brief, log, ...(error ? { error } : {}) };
}

/**
 * The subdirectory packages' commands, measured at base; the green ones
 * appended to the contract as outcomes, and every measurement recorded on
 * `contract.repo_tests` (the record lib/repo-tests.js keeps for the root).
 *
 * @returns {Promise<{added: object[], contract: object|null, error?: string}>}
 */
async function carryGreenTests(repo, contract, packages, log) {
  const outcomes = contract.outcomes;
  const runs = new Set(outcomes.map((o) => (typeof o?.run === "string" ? o.run.trim() : "")));
  const ids = new Set(outcomes.map((o) => o?.id));
  // Already an outcome (an operator's done-when of `npm test --prefix app`):
  // stwin's own rule already grants it, and it is not measured twice.
  const candidates = packages
    .filter((p) => p.dir !== "." && !runs.has(p.command))
    .map((p) => ({ dir: p.dir, command: p.command, from: p.from }));
  if (!candidates.length) return { added: [], contract: null };

  const measured = await measureRepoTests(repo, candidates);
  const added = [];
  const record = [];
  for (const m of measured) {
    const id = `tests-${m.dir}`;
    if (m.baseline === "PASS" && !ids.has(id)) {
      added.push({ id, run: m.command, from: m.from, baseline: "PASS" });
      record.push({ command: m.command, from: m.from, baseline: "PASS", grades: true, reason: GREEN_AT_BASE });
    } else {
      const reason = m.baseline === "PASS" ? `the contract already has an outcome named ${id}`
        : m.baseline === "FAIL" ? RED_AT_BASE : UNMEASURED_AT_BASE;
      record.push({ command: m.command, from: m.from, baseline: m.baseline, grades: false, reason,
        ...(m.detail ? { detail: m.detail } : {}) });
      log.push(`  ⚠ test commands: \`${m.command}\` not granted — ${reason}`);
    }
  }
  const next = {
    ...contract,
    outcomes: [...outcomes, ...added],
    repo_tests: [...(Array.isArray(contract.repo_tests) ? contract.repo_tests : []), ...record],
  };
  const w = writeAtomically(join(repo, "contract.json"), next);
  if (w) return { added: [], contract: null, error: `contract.json could not be written: ${w}` };
  return { added, contract: next };
}

/** Write JSON by rename. Returns null, or why it could not. */
function writeAtomically(path, value) {
  // Both callers write a file at the repository root (contract.json,
  // stwin.policy.json): temp + rename, never through a symlink (SEC-09 class).
  try {
    writeFileNoFollowWithin(dirname(path), path, JSON.stringify(value, null, 2) + "\n", { mode: 0o644, dirMode: 0o755 });
    return null;
  } catch (e) {
    return String(e?.code || e?.message || e);
  }
}

/**
 * The bundle with `add` merged into its `contract-commands` rule — or, when
 * `stwin init` wrote none (its contract's commands were all classifiable), with
 * stwin's own rule inserted where `policyFor` puts it: first. The rule also
 * stops matching a backgrounded run (see the header).
 */
function mergeIntoContractCommands(bundle, add, fresh) {
  const rules = Array.isArray(bundle.rules) ? bundle.rules : [];
  const at = rules.findIndex((r) => r?.id === TEST_COMMANDS_RULE_ID);
  const base = at >= 0 ? rules[at] : fresh;
  const had = Array.isArray(base?.when?.["target.command"]?.in) ? base.when["target.command"].in : [];
  // The reason lands on the ledger beside every decision this rule makes, so
  // it says what the rule now grants and why the verifier runs it.
  const ours = "this repository's own test commands, carried as outcomes because they were green at base — by exact string, the spelling of a scripts.test the classifier cannot name";
  const merged = {
    ...base,
    reason: at >= 0 && base.reason ? `${base.reason}; and ${ours}` : ours,
    when: {
      ...base.when,
      "target.command": { in: [...new Set([...had, ...add])] },
      "target.background": { exists: false },
    },
  };
  const nextRules = at >= 0
    ? rules.map((r, i) => (i === at ? merged : r))
    : [merged, ...rules];
  return { ...bundle, rules: nextRules };
}

/** What stwin's policy will answer when the hook proposes `command` on this mission. */
function assess(ints, repo, bundle, contract, command) {
  try {
    const spec = ints.effectSpecForTool("Bash", { command }, repo);
    if (!spec) return { decision: "UNKNOWN", why: "the hook names no effect for it" };
    const effect = classify({ ...spec, id: "ef_brief", taint: ints.deriveTaint({ contract, effects: new Map() }) },
      { trusted: false, repo });
    const r = new Policy(bundle).evaluate(effect);
    return { decision: r.decision, repeatable: isRepeatable(effect.kind), why: r.decision === "ALLOW" ? null : `${r.rule}: ${r.reason}` };
  } catch (e) {
    // Could not tell is not "allowed".
    return { decision: "UNKNOWN", why: `could not evaluate the policy: ${e?.message || e}` };
  }
}
