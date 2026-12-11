/**
 * THE REPO'S OWN TESTS, CARRIED BESIDE A CLAIMED MISSION'S DONE-WHEN.
 *
 * MEASURED ON THE LIVE PLANE, 2026-09-30 (mission e8bdb7d7). A mission with a
 * typed done-when — `grep-q`: `test/tax.test.js` contains the new test's name —
 * was claimed by `morning watch`. `runMission` forced `stwin init` (which DOES
 * infer the repository's `npm test` as the regression half, src/init.js
 * `contractFor`) and then SLIMMED the contract to the typed outcome alone. The
 * employee added `lineTotal` and a test that fails (3.01 !== 3.02); the grep
 * was satisfied; the verifier ran only the grep; the plane recorded PASS. The
 * repository's own suite passed before the mission and failed after it.
 *
 * The slim was there for a real reason: a proof mission on a repository whose
 * suite is already red must not be kept REPAIRING by tests it never touched.
 * So the rule here keeps both halves true:
 *
 *   GREEN before the participant runs   the command is carried as an outcome
 *                                       beside the done-when. A mission that
 *                                       breaks it is not verified.
 *   RED before the participant runs     not carried — it would fail correct
 *                                       work — and the contract says so, by
 *                                       command, on `repo_tests`, which lands
 *                                       on the ledger in `MissionCreated` and
 *                                       on the plane in that step's detail.
 *   COULD NOT BE MEASURED               not carried, recorded the same way with
 *                                       the verifier's own reason. "We could
 *                                       not tell" is never spent as "green".
 *   NO TEST COMMAND                     nothing changes and nothing is written.
 *
 * WHAT COUNTS AS THE REPO'S TEST COMMAND. `package.json` `scripts.test` (as
 * `npm test`, the text `stwin init` infers) — unless it is npm's own
 * placeholder, which is not a test — and any outcome of the repository's
 * PREVIOUS `contract.json` whose command is in this machine's vocabulary
 * (`lib/done-when.js`). The previous contract is read BEFORE `stwin init
 * --force` overwrites it. G-4 still holds: what is carried is always this
 * machine's own command text (`vocabularyCommand`), never a string out of a
 * file; an outcome that is not in the vocabulary is named as not carried, and
 * a typed outcome is a previous mission's predicate about its own work, not
 * the repository's tests.
 *
 * HOW THE BASELINE IS MEASURED. Exactly the way the verifier will grade it:
 * stwin's own `verify()` (`stwin/verify`), on a clean checkout of HEAD — the
 * tree as claimed, before the participant runs — with its install step, its
 * egress sandbox, its per-predicate time budget and its toolchain checks. It
 * runs in a CHILD process so the watch's event loop is not blocked, under the
 * same child environment `stwin` gets (`stwinChildEnv`), and the child is
 * killed if it outlives a bound computed from the verifier's own budget.
 */
import { spawn } from "node:child_process";
import { git } from "./git.js";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { vocabularyCommand } from "./done-when.js";
import { stwinChildEnv } from "./stwin.js";

const THIS_FILE = fileURLToPath(import.meta.url);

/** The id the carried command gets in the contract; a second one is `repo-tests-2`. */
export const REPO_TESTS_ID = "repo-tests";

export const GREEN_AT_BASE = "the repo's own tests passed before this mission, so a mission that breaks them is not verified";
export const RED_AT_BASE = "the repo's own tests were red before this mission, so they do not grade it";
export const UNMEASURED_AT_BASE = "the repo's own tests could not be measured before this mission, so they do not grade it";
export const NOT_CARRIED = "the repository's previous contract ran this command, and a claimed mission runs only commands this machine's vocabulary names, so it was not carried over and does not grade this mission";

/** Mirrors `DEFAULT_COMMAND_TIMEOUT_MS` in stwin/src/command.js — the verifier's own per-predicate budget. */
const PREDICATE_BUDGET_MS = 600_000;
/** Room for the clean checkout and the install step on top of the predicates. */
const SETUP_BUDGET_MS = 300_000;

/** `npm init`'s default `scripts.test` — it exits 1 by design and tests nothing. */
const NPM_PLACEHOLDER = /no test specified/i;

function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

function previousOutcomes(repo) {
  const contract = readJson(join(repo, "contract.json"));
  return Array.isArray(contract?.outcomes) ? contract.outcomes : [];
}

/**
 * The repository's own test commands, as this machine would run them.
 *
 * @param {string} repo
 * @param {{exclude?: string[]}} [opts]  commands already in the contract (the
 *   done-when itself) — a vocabulary done-when of `npm test` is not added twice
 * @returns {Array<{command: string, from: string}>}
 */
export function repoTestCommands(repo, { exclude = [] } = {}) {
  const out = [];
  const seen = new Set(exclude.map((c) => String(c || "").trim()).filter(Boolean));
  const add = (command, from) => {
    if (!command || seen.has(command)) return;
    seen.add(command);
    out.push({ command, from });
  };

  const pkg = readJson(join(repo, "package.json"));
  const script = pkg?.scripts?.test;
  if (typeof script === "string" && script.trim() && !NPM_PLACEHOLDER.test(script)) {
    add("npm test", "package.json scripts.test");
  }

  for (const o of previousOutcomes(repo)) {
    if (!o || typeof o.run !== "string" || o.typed) continue;
    add(vocabularyCommand(o.run), `contract.json outcome ${JSON.stringify(String(o.id ?? "").slice(0, 60))}`);
  }
  return out;
}

/**
 * Outcomes of the previous `contract.json` that `stwin init --force` is about
 * to overwrite and that `repoTestCommands` will not carry: a `run` that is not
 * in this machine's vocabulary. Named, so the overwrite is not silent. A typed
 * outcome is a previous mission's own predicate and is not listed.
 *
 * @returns {Array<{command: string, from: string}>}
 */
export function uncarriedContractCommands(repo) {
  const out = [];
  for (const o of previousOutcomes(repo)) {
    if (!o || typeof o.run !== "string" || !o.run.trim() || o.typed) continue;
    if (vocabularyCommand(o.run)) continue;
    out.push({
      command: o.run.trim().slice(0, 200),
      from: `contract.json outcome ${JSON.stringify(String(o.id ?? "").slice(0, 60))}`,
    });
  }
  return out;
}

function idFor(i) {
  return i === 0 ? REPO_TESTS_ID : `${REPO_TESTS_ID}-${i + 1}`;
}

/** The bound on the whole child: the verifier's budget for every command, plus setup. */
export function baselineBoundMs(n) {
  return PREDICATE_BUDGET_MS * Math.max(1, n) + SETUP_BUDGET_MS;
}

/**
 * Measure each command against a clean checkout of HEAD, as the verifier will.
 *
 * Never throws and never answers PASS for something it did not see pass:
 * every failure to measure comes back INCONCLUSIVE with the reason.
 *
 * @param {string} repo
 * @param {Array<{command: string, from: string}>} commands
 * @param {{boundMs?: number, env?: Record<string,string>}} [opts]
 * @returns {Promise<Array<{command: string, from: string, baseline: "PASS"|"FAIL"|"INCONCLUSIVE", detail: string}>>}
 */
export function measureRepoTests(repo, commands, { boundMs = baselineBoundMs(commands.length), env = {} } = {}) {
  const unmeasured = (detail) => commands.map((c) => ({ ...c, baseline: "INCONCLUSIVE", detail }));
  if (!commands.length) return Promise.resolve([]);
  return new Promise((done) => {
    let child;
    try {
      child = spawn(process.execPath, [THIS_FILE, "--measure", resolve(repo), JSON.stringify(commands.map((c) => c.command))], {
        cwd: repo,
        env: stwinChildEnv(repo, env),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      done(unmeasured(`the baseline could not be started: ${err?.message || err}`));
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (rows) => { if (!settled) { settled = true; clearTimeout(timer); done(rows); } };
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      finish(unmeasured(`the baseline did not finish within ${Math.round(boundMs / 1000)}s`));
    }, boundMs);
    timer.unref?.();
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (err) => finish(unmeasured(`the baseline could not be started: ${err?.message || err}`)));
    child.on("close", (code) => {
      const line = stdout.split("\n").reverse().find((l) => l.startsWith("##repo-tests "));
      let parsed = null;
      try { parsed = line ? JSON.parse(line.slice("##repo-tests ".length)) : null; } catch { parsed = null; }
      if (!parsed || !Array.isArray(parsed.results)) {
        const tail = (stderr || stdout).trim().split("\n").slice(-2).join(" ").slice(0, 300);
        finish(unmeasured(`the baseline exited ${code} without a measurement${tail ? `: ${tail}` : ""}`));
        return;
      }
      finish(commands.map((c, i) => {
        const r = parsed.results.find((x) => x && x.id === idFor(i));
        if (!r) return { ...c, baseline: "INCONCLUSIVE", detail: parsed.note || "the verifier returned no result for this command" };
        const status = r.status === "PASS" || r.status === "FAIL" ? r.status : "INCONCLUSIVE";
        return { ...c, baseline: status, detail: String(r.detail || "").slice(0, 500) };
      }));
    });
  });
}

/**
 * What a measured baseline becomes in the contract: outcomes for the green
 * commands, and one record per command — green, red, unmeasured, or not
 * carried — for `contract.repo_tests`.
 */
export function repoTestsContract(measured, uncarried = []) {
  const outcomes = [];
  const record = [];
  for (const m of measured) {
    if (m.baseline === "PASS") {
      outcomes.push({ id: idFor(outcomes.length), run: m.command, from: m.from, baseline: "PASS" });
      record.push({ command: m.command, from: m.from, baseline: "PASS", grades: true, reason: GREEN_AT_BASE });
    } else {
      record.push({
        command: m.command,
        from: m.from,
        baseline: m.baseline,
        grades: false,
        reason: m.baseline === "FAIL" ? RED_AT_BASE : UNMEASURED_AT_BASE,
        ...(m.detail ? { detail: m.detail } : {}),
      });
    }
  }
  for (const u of uncarried) {
    record.push({ command: u.command, from: u.from, baseline: "NOT_RUN", grades: false, reason: NOT_CARRIED });
  }
  return { outcomes, record };
}

/** One line per record, for the operator's console. */
export function repoTestsLine(r) {
  return `  ⛨ repo tests: \`${r.command}\` (${r.from}) — ${r.reason}${r.detail && !r.grades ? ` [${r.detail.split("\n")[0].slice(0, 160)}]` : ""}`;
}

/* ─────────────────────────── the child: one verify() call ─────────────────────────── */

async function measureMain(repo, commandsJson) {
  const emit = (obj) => process.stdout.write(`\n##repo-tests ${JSON.stringify(obj)}\n`);
  let commands;
  try { commands = JSON.parse(commandsJson); } catch { commands = null; }
  if (!Array.isArray(commands) || !commands.every((c) => typeof c === "string" && c)) {
    emit({ results: [], note: "no commands were handed to the baseline" });
    return;
  }
  let baseRev = null;
  try {
    baseRev = git(repo, ["rev-parse", "--verify", "HEAD"], { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    emit({ results: [], note: "the repository has no commit to measure" });
    return;
  }
  const { verify } = await import("stwin/verify");
  const contract = {
    version: 1,
    constraints: [],
    invariants: [],
    outcomes: commands.map((run, i) => ({ id: idFor(i), run })),
    independence: "required",
    maxRepairs: 0,
  };
  // `preflight: true` for the same reason `stwin start` passes it: at second
  // zero there is no executor, and that is a fact about the moment.
  const v = verify(contract, repo, { verifier: "repo-tests-baseline", baseRev, preflight: true });
  emit({
    verdict: v.verdict,
    note: v.note || null,
    results: (v.results || []).map((r) => ({ id: r.id, status: r.status, detail: r.detail || "" })),
  });
}

function isMain() {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(THIS_FILE); }
  catch { return false; }
}

if (process.argv[2] === "--measure" && isMain()) {
  const [, , , repo, commandsJson] = process.argv;
  if (!repo || !existsSync(repo)) {
    process.stdout.write(`\n##repo-tests ${JSON.stringify({ results: [], note: "no repository to measure" })}\n`);
    process.exit(0);
  }
  measureMain(repo, commandsJson).then(
    () => process.exit(0),
    (err) => {
      process.stdout.write(`\n##repo-tests ${JSON.stringify({ results: [], note: `the verifier threw: ${String(err?.message || err).slice(0, 300)}` })}\n`);
      process.exit(0);
    },
  );
}
