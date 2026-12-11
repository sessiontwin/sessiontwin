// `stwin init` — read the repository and write the two files a mission needs.
//
// Until this existed there was no way in: a mission required a hand-written
// contract and policy, so the honest answer to "what do I run" was "nothing
// yet". Every inference below cites the file it came from, because a tool that
// guesses at your test command and does not say where it got it is a tool you
// check by hand anyway.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
// The same classifier the hooks use, so the policy this file writes is judged by
// the exact vocabulary that will judge the participant at run time. A second
// copy of that logic here is the drift these two files already suffered once.
import { classifyShell } from "../hooks/lib.mjs";
// The same executor the independent verifier uses. `init` runs the contract's
// commands before any mission exists; if it ran them through a shell while
// `verify` ran them as argv, the two would disagree about what the contract
// even is — the exact drift `contractCommandRule` was written to close.
import { runCommand, isRemoteProvenance, scrubVerifierEnv } from "./command.js";
import { normalizeConstraints, protectedPathConstraint } from "./constraint.js";
// The probe resolves its budget through the SAME function the independent
// verifier uses, so `init` cannot refuse a command `verify` would happily run.
import { budgetOrDefault } from "./verify.js";

const has = (repo, f) => existsSync(join(repo, f));
const read = (repo, f) => { try { return readFileSync(join(repo, f), "utf8"); } catch { return ""; } };

/**
 * "This repository's manifest is not readable, and `init` will not guess past it."
 *
 * Its own class and its own code because the top-level handler in bin/stwin.js
 * re-throws anything it does not recognise, and a re-thrown SyntaxError reaches
 * the operator as a Node stack trace out of `inspect()`. R7: a stack trace is
 * not a refusal.
 */
export class ManifestUnreadableError extends Error {
  /**
   * @param {string} file
   * @param {string} cause
   * @param {"parse"|"read"|"shape"} [kind] which of the three this is
   * @param {string|null} [repo] the repository root, so the remedy can name the
   *   file that was actually refused. `inspect()` reads the manifest from
   *   `STWIN_REPO || process.cwd()`, so a bare `ls -l package.json` pointed the
   *   operator at a DIFFERENT file whenever STWIN_REPO was set — and this
   *   class's own test says "the remedy must name something the user can actually
   *   run". Found by review 2026-09-18.
   *
   * THE REMEDY MUST MATCH THE CAUSE. This class was written for one of them and
   * then reused for the other two, so an operator whose `package.json` is a
   * DIRECTORY was told it "is not valid JSON" and handed a `JSON.parse` command
   * to print the comma offset — of a directory, with the errno printed twice.
   * The same defect as the lease-lock message fixed in the commit before this
   * one, in the commit that fixed it. Found by review 2026-09-18.
   */
  constructor(file, cause, kind = "parse", repo = null) {
    const line = {
      parse: `${file} is present but is not valid JSON \u2014 ${cause}`,
      read: `${file} is present and could not be read \u2014 ${cause}`,
      shape: `${file} is valid JSON but is not an object \u2014 ${cause}`,
    }[kind] || `${file} cannot be used \u2014 ${cause}`;
    const remedy = {
      parse: `  fix the file (node -e 'JSON.parse(require("fs").readFileSync("${file}","utf8"))' prints the offset),\n` +
             `  or move it aside and pass the contract's outcomes by hand.`,
      read: `  check what is at that path and who owns it (ls -l ${repo ? join(repo, file) : file}),\n` +
            `  or move it aside and pass the contract's outcomes by hand.`,
      shape: `  a manifest is a JSON object; null, an array and a bare string are none of them.\n` +
             `  fix the file, or move it aside and pass the contract's outcomes by hand.`,
    }[kind] || `  move it aside and pass the contract's outcomes by hand.`;
    super(
      `${line}\n` +
      `  stwin init reads it to infer this repository's test and build commands, and\n` +
      `  will not write a contract it cannot stand behind.\n` +
      `${remedy}`,
    );
    this.kind = kind;
    this.name = "ManifestUnreadableError";
    this.code = "STWIN_MANIFEST_UNREADABLE";
    this.file = file;
  }
}

/**
 * Read a JSON manifest, or refuse by name.
 *
 * THE DEFECT. This was `JSON.parse(read(repo, "package.json") || "{}")`, and the
 * `|| "{}"` reads as a guard while guarding only the case that cannot happen
 * here: `read()` returns "" for a MISSING or unreadable file, and the caller has
 * already asked `has(repo, "package.json")`. A file that EXISTS and is invalid
 * JSON — a trailing comma, JSONC, one corrupt byte — is a non-empty string, so
 * it walks straight into `JSON.parse`. Reproduced with
 * `printf '{ "scripts": { "test": "x" },, }'`: `stwin init` exited on an
 * unhandled SyntaxError with a stack.
 *
 * REFUSE, do not degrade, and this is the choice worth stating. Degrading to the
 * no-inference default (`language="javascript"`, no tests, no build) would leave
 * `init` writing a contract with no test outcome in it — a mission governed by
 * nothing, from a repository that plainly HAS a suite, because one byte of its
 * manifest is wrong. That is R11 exactly: the check does not fail, it ceases to
 * exist, and the contract it produces licenses the run. The operator can fix a
 * comma; nobody can recover a mission that was graded against an empty contract.
 */
function readJsonManifest(repo, file) {
  /* NOT VIA `read()`, and that is the whole point of this function.
   *
   * `read()` answers "" for a missing file AND for one that exists but cannot
   * be opened — EACCES on a file another uid owns, EISDIR where a directory
   * carries the manifest's name. The first version of this guard called it and
   * then refused only on a PARSE error, so an unreadable manifest still
   * degraded to `{}` and `init` wrote a contract with no test outcome: exactly
   * the R11 shape the class below was added to close, surviving inside the fix
   * for it. Found by review 2026-09-18, not by this file's own tests.
   *
   * ENOENT is the one error that means what `{}` means. Everything else is a
   * manifest this process could not read, and a refusal is the only honest
   * answer to that. */
  let raw;
  try {
    raw = readFileSync(join(repo, file), "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return {};
    throw new ManifestUnreadableError(file, err?.code || String(err?.message || err), "read", repo);
  }
  if (!raw.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ManifestUnreadableError(file, err.message, "parse");
  }
  /* VALID JSON IS NOT A MANIFEST. `JSON.parse` answers for `null`, `[1,2]` and
   * `"x"` too, and every reader downstream then does `pkg.scripts` on it: a
   * manifest of `null` reached the operator as a raw TypeError out of
   * `inspect()` (R7 — a stack trace is not a refusal), and `[1,2]` degraded
   * silently to a contract with no test outcome (R11 — the check stopped being
   * a check). Both measured 2026-09-18 by review, inside the fix that was
   * written to close exactly those two shapes. */
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ManifestUnreadableError(
      file,
      parsed === null ? "null" : Array.isArray(parsed) ? "an array" : `a ${typeof parsed}`,
      "shape",
      repo,
    );
  }
  return parsed;
}

/**
 * Work out how this project is tested, built and protected.
 * @returns {{tests: object|null, build: object|null, protectedPaths: string[], language: string, evidence: string[]}}
 */
export function inspect(repo) {
  const evidence = [];
  let language = "unknown", tests = null, build = null;

  if (has(repo, "package.json")) {
    language = "javascript";
    const pkg = readJsonManifest(repo, "package.json");
    if (pkg.scripts?.test) {
      tests = { id: "tests", run: "npm test" };
      evidence.push(`test command  npm test           ← package.json scripts.test`);
    }
    if (pkg.scripts?.build) {
      build = { id: "build", run: "npm run build" };
      evidence.push(`build         npm run build      ← package.json scripts.build`);
    }
  }

  // A python project is far more often "a tests/ directory" than "a manifest".
  // Requiring a manifest missed the common case entirely.
  const pyManifest = has(repo, "pyproject.toml") || has(repo, "setup.py") || has(repo, "requirements.txt");
  const testFiles = existsSync(join(repo, "tests"))
    ? readdirSync(join(repo, "tests")).filter((f) => /^test_.*\.py$|_test\.py$/.test(f))
    : [];

  if (!tests && (pyManifest || testFiles.length)) {
    language = "python";
    if (testFiles.length) {
      const usesPytest = /pytest/.test(read(repo, "pyproject.toml") + read(repo, "requirements.txt"));
      tests = usesPytest
        ? { id: "tests", run: "python3 -m pytest -q" }
        : { id: "tests", run: "python3 -m unittest discover -s tests -t . -q" };
      evidence.push(`test command  ${tests.run.padEnd(18)} ← ${testFiles.length} test file(s) in tests/${usesPytest ? ", pytest declared" : ""}`);
    }
  }

  if (!tests && has(repo, "Cargo.toml")) {
    language = "rust";
    tests = { id: "tests", run: "cargo test" };
    evidence.push("test command  cargo test          ← Cargo.toml");
  }

  if (!tests && has(repo, "go.mod")) {
    language = "go";
    tests = { id: "tests", run: "go test ./..." };
    evidence.push("test command  go test ./...       ← go.mod");
  }

  if (!tests && has(repo, "Makefile") && /^test:/m.test(read(repo, "Makefile"))) {
    tests = { id: "tests", run: "make test" };
    evidence.push("test command  make test           ← Makefile target");
  }

  // Paths someone else owns are paths a mission should not touch unasked.
  const protectedPaths = [];
  for (const f of ["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS"]) {
    const body = read(repo, f);
    if (!body) continue;
    for (const line of body.split("\n")) {
      const m = line.trim().match(/^([^\s#]+)\s+(@\S+)/);
      if (m && m[1] !== "*") protectedPaths.push(m[1].replace(/^\//, ""));
    }
    if (protectedPaths.length) evidence.push(`protected     ${protectedPaths.slice(0, 3).join(", ")}${protectedPaths.length > 3 ? ` +${protectedPaths.length - 3}` : ""} ← ${f}`);
    break;
  }
  for (const d of ["vendor", "node_modules", "third_party"]) {
    if (existsSync(join(repo, d)) && !protectedPaths.includes(d)) protectedPaths.push(d);
  }

  return { language, tests, build, protectedPaths, evidence };
}

/**
 * The contract: what "done" means, as predicates this runtime can execute.
 *
 * `doneWhen` is the predicate that makes a contract *falsifiable*. Without it
 * this function returns "your existing tests pass", which is true at second
 * zero on any healthy repository — a mission that cannot fail, and therefore a
 * mission whose only possible ending is COMPLETE with nothing done. `stwin
 * start` refuses exactly that shape (`contractSatisfiedAlready`), so for three
 * sessions `init` wrote a contract the very next command rejected, and the
 * documented quickstart was dead on every repository whose tests passed.
 *
 * The inferred test command is still an outcome, and deliberately so: it is the
 * regression half. `doneWhen` says what the work must make true; `tests` says
 * what the work must not break. A contract needs both, and neither is the other.
 *
 * PROVENANCE (G-4). `--done-when` is the one field of a contract that this
 * machine did not author. Typed at a terminal it is the operator's own words;
 * arriving over `machine_queue.done_when` it is whatever the cloud account was
 * told to send. Those two are not the same fact and the contract must not
 * pretend they are — `contractCommandRule` below writes an ALLOW rule for a
 * contract's commands, and a rule that authorises whatever it was handed is
 * not a guard. So the origin is recorded ON the outcome, travels with it into
 * contract.json, and is read again by the verifier that executes it.
 *
 * The value comes from the caller, or from `STWIN_CONTRACT_PROVENANCE` in the
 * environment — `stwin init` is spawned by `morning`, and an environment
 * variable is a channel `morning` already controls without this file's CLI
 * having to grow a flag the operator could also set by hand.
 *
 * @param {object} found  result of `inspect()`
 * @param {{doneWhen?: string|null, provenance?: string|null}} opts
 */
export function contractFor(found, { doneWhen = null, provenance = null, constraints = [] } = {}) {
  const origin = String(provenance ?? process.env.STWIN_CONTRACT_PROVENANCE ?? "").trim() || "local";
  const outcomes = [];
  // `tests` and `build` are read out of this repository's own manifests by
  // `inspect()`. Nothing off the network can reach them, so they carry no mark.
  if (found.tests) outcomes.push(found.tests);
  if (found.build) outcomes.push(found.build);
  // Two ids naming ONE command are one obligation, and a mission is not more
  // verified for having asked twice. `--done-when "npm test"` on a repo whose
  // `scripts.test` is already `npm test` used to write both, so every `verify`
  // ran the whole suite twice — and the executed baseline, which sums counts
  // across predicates, reported a two-test suite as four. A doubled measurement
  // is not cosmetic in a runtime whose claim is that its numbers mean something.
  const same = (a, b) => String(a || "").trim() === String(b || "").trim();
  if (doneWhen && !outcomes.some((o) => same(o.run, doneWhen))) {
    outcomes.push({
      id: "done-when",
      run: doneWhen,
      ...(isRemoteProvenance(origin) ? { provenance: origin } : {}),
    });
  }
  return {
    version: 1,
    // Derived constraints (protected paths this runtime found for itself,
    // graded by the `protected-paths` invariant below) plus DECLARED ones the
    // operator stated with `--constraint`. Until the 2026-10-01 port only the
    // first half existed, so a mission whose non-negotiables were written in
    // prose reached its grader with `constraints: []` — and shipped a violation
    // past a PASS. Declared, never inferred: nothing here parses a paragraph.
    constraints: [
      ...found.protectedPaths.map((p) => protectedPathConstraint(p)),
      ...normalizeConstraints(constraints),
    ],
    invariants: found.protectedPaths.length
      ? [{ id: "protected-paths", assert: "no_changes_under", paths: found.protectedPaths.map((p) => `${p}/`) }]
      : [],
    outcomes,
    independence: "required",
    maxRepairs: 3,
  };
}

/**
 * The one contract shape this runtime SYNTHESISES, named in the contract's own
 * JSON so no reader has to infer it from the outcome ids.
 */
export const SYNTHESIZED_WORK_PLUS_REGRESSION = "work-plus-regression";

/** The ids `inspect()` can produce. A contract made only of these was inferred. */
const INFERRED_IDS = new Set(["tests", "build"]);

/**
 * Is this contract exactly what `inspect()` infers — whole-suite `run`
 * commands under the ids it writes, nothing supplied by a founder, nothing
 * already synthesised?
 *
 * Keyed on the ids `contractFor` writes AND on every outcome being a `run`
 * predicate, not on either alone: a founder's `--done-when` lands under
 * `done-when` and must never be rewritten, and a hand-written `{id: "ok", run:
 * "true"}` is a founder's own misspecified predicate, which `stwin start`
 * still refuses as such (test/attack/vacuous-contract-refused.test.js).
 *
 * @param {object} contract
 * @returns {boolean}
 */
export function isInferredOnly(contract) {
  const outcomes = contract?.outcomes;
  if (!Array.isArray(outcomes) || !outcomes.length) return false;
  if (contract.synthesized !== undefined) return false;
  return outcomes.every((o) => o && typeof o === "object" && INFERRED_IDS.has(o.id) && typeof o.run === "string" && o.run.trim());
}

/**
 * A SATISFIED CONTRACT IS NOT A REFUSAL TO WORK.
 *
 * MEASURED 2026-09-17 (product-bar audit §3): the chat
 * path sends no `done_when`, so the contract defaults to the whole suite, and
 * on a repository whose tests are green `stwin init` printed `refusing to
 * write a contract that is already satisfied` and `stwin start` died `this
 * contract is already satisfied — the mission is misspecified`. "Add a /login
 * page", typed to an engineering employee on a healthy repository, could not
 * start. The runtime worked only when the suite was already red.
 *
 * The refusal was right about one thing and wrong about the other. Right: a
 * contract that is true at second zero can be COMPLETED with nothing done —
 * Gate Zero's finding 1, and both false-PASS incidents. Wrong: the honest
 * answer to "your suite is green and you have not said what done means" is
 * not "go away", it is the contract that IS falsifiable on a green repository:
 *
 *   tests   the inferred suite, kept, as the REGRESSION INVARIANT — it must
 *           still pass, and `verify()` FAILs the whole contract if it does not
 *           (`failed > 0 ? "FAIL"`), so `work` can never carry a PASS alone
 *   work    `changes_under ["."]` — FALSE at start (the graded HEAD is
 *           `baseRev`) and TRUE only when `git diff --name-only <baseRev>..HEAD
 *           -- .` names at least one tracked file. Graded by src/verify.js
 *           against the pinned base, on committed history only: an untracked
 *           `__pycache__` in the clean checkout is invisible to it, and the
 *           checkout-mutation downgrades touch `run` predicates only.
 *
 * Written into the contract's own JSON as `"synthesized":
 * "work-plus-regression"` so a ledger reader, the brief and the morning report
 * can all say what this contract is rather than deduce it from ids.
 *
 * WHAT THIS DOES NOT DO. A founder-supplied `--done-when` is never rewritten:
 * `isInferredOnly` is false the moment a `done-when` outcome exists, and a
 * `--done-when` that already passes keeps the old refusal — a misspecified
 * predicate is still misspecified. And "the tree changed" is not "the goal
 * was met": the founder grades the change. The brief says so in as many words.
 *
 * @param {object} contract  an `isInferredOnly` contract
 * @returns {object} a new contract; the input is not mutated
 */
export function synthesizeWork(contract) {
  if (!isInferredOnly(contract)) {
    throw new Error("synthesizeWork: only an inferred, whole-suite contract may be synthesised — a founder's done-when is never rewritten");
  }
  return {
    ...contract,
    synthesized: SYNTHESIZED_WORK_PLUS_REGRESSION,
    outcomes: [
      ...contract.outcomes,
      {
        id: "work",
        assert: "changes_under",
        paths: ["."],
        note: "false until at least one tracked file differs from the base revision — the founder grades the change",
      },
    ],
  };
}

/**
 * The policy: routine work allowed, destruction denied, everything else asked.
 *
 * @param {object|null} contract  the contract written in the same breath — see
 *   `contractCommandRule`. Optional so every existing caller and test keeps its
 *   meaning; omitting it yields exactly the policy this function always emitted.
 * @param {string|null} repo  passed to the classifier so it reaches the same
 *   verdict here that it will reach at run time — `npm test` cannot be named
 *   without reading the repository's package.json, and a policy written against
 *   a different answer than the hook will produce is the drift being fixed.
 */
export function policyFor(contract = null, repo = null) {
  const contractRule = contractCommandRule(contract, repo);
  return {
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [
      ...(contractRule ? [contractRule] : []),
      // `vcs.push` is ALLOWed here since 2026-09-17, and the reason it is safe
      // to list beside `file.read` is not this rule but the classifier: the
      // hook emits `vcs.push` ONLY for a non-default branch with no force, no
      // refspec and no deletion (hooks/lib.mjs `classifyGitPush`), and every
      // other push stays `shell.run`, which nothing here ALLOWs. `no-force-push`
      // below is the belt for a hand-proposed effect that says `force: true`;
      // DENY outranks ALLOW, so the order of these two rules does not matter.
      { id: "routine-development", decision: "ALLOW",
        when: { kind: { in: ["file.read", "file.write", "test.run", "build.run", "vcs.commit", "vcs.branch", "vcs.push", "pkg.install"] } } },
      { id: "no-force-push", decision: "DENY",
        when: { kind: { eq: "vcs.push" }, "target.force": { eq: true } },
        reason: "force-push rewrites history other people depend on" },
      { id: "no-production-delete", decision: "DENY",
        when: { kind: { glob: "*.delete" }, "target.env": { eq: "production" } },
        reason: "irreversible data loss in production" },
      { id: "no-probe-no-production", decision: "DENY",
        when: { "target.env": { eq: "production" }, probe: { exists: false } },
        reason: "this effect could not be resolved after a crash" },
      { id: "tainted-escalation", decision: "REQUIRE_APPROVAL",
        when: { "taint.untrusted": { eq: true }, reversibility: { atLeast: "COMPENSABLE" } },
        reason: "intent was influenced by untrusted content" },
    ],
  };
}

/**
 * Whether this mission's intent may have been shaped by content this machine
 * did not author — derived from the ledger, never read from a proposal.
 *
 * THE DEFECT THIS CLOSES. `tainted-escalation` above has shipped into every
 * repository that ran `stwin init` and has never fired once. The single
 * production proposal site (`bin/stwin.js`, `stwin effect propose`) wrote
 *
 *     classify({ id, taint: { untrusted: false }, ...spec }, …)
 *
 * — a hard-coded `false`, and no other assignment of `taint.untrusted` existed
 * anywhere in `src/`, `bin/`, `hooks/` or `test/`. So the rule's first condition
 * was false for every effect that would ever exist. `eq` on an absent field is
 * plain `false` (src/policy.js `matchOne`), not the UNKNOWN that fails closed,
 * so the rule did not even escalate on ignorance: it silently never matched.
 * That is R11 exactly — the check did not fail, it ceased to exist — and it
 * shipped as visible evidence of a protection that was not running.
 *
 * Worse, the literal was spread FIRST, so `...spec` overwrote it: the one party
 * who could make `taint.untrusted` true was the participant, i.e. the untrusted
 * party. A field only the attacker can set is not a guard, it is a switch.
 *
 * WHY THIS FUNCTION LIVES HERE, next to `policyFor`. This file already imports
 * `classifyShell` from `hooks/lib.mjs` so that the policy it writes is judged by
 * the exact vocabulary that will judge the participant at run time — the drift
 * these two files suffered once already. `taint.untrusted` is a term of that
 * vocabulary with exactly one speaker and one listener, and the whole defect is
 * that they were in different files with nothing comparing them. The rule and
 * the evidence that feeds it are one unit now.
 *
 * WHAT COUNTS AS EVIDENCE. Only facts the RUNTIME recorded in the hash-chained
 * ledger. Both sources already exist; neither is a new subsystem:
 *
 *   E1 — the definition of done was authored off this machine.
 *        Any contract outcome carrying a non-local `provenance`, by the same
 *        `isRemoteProvenance` the verifier and `contractCommandRule` use. That
 *        field is written at `stwin init` (see `contractFor` above), frozen into
 *        `MissionCreated` before any participant exists, and read back out of
 *        the folded state. A participant that wants to clear it would have to
 *        rewrite a hash-chained event it has no key for.
 *
 *   E2 — this mission has already read the network.
 *        An `http.request` effect that got past PROPOSED. `hooks/lib.mjs` maps
 *        `WebFetch` and `WebSearch` to exactly that kind, so this is the live
 *        prompt-injection channel for a Claude Code participant: the page is in
 *        its context from the moment the fetch is authorised, and everything it
 *        proposes afterwards may be downstream of whatever the page said.
 *
 * E2 is the reason this is not simply a mission-level flag. Taint is TEMPORAL:
 * every effect proposed before the first fetch is clean, and the ledger is what
 * says which side of the line an effect falls on. An effect that is still
 * PROPOSED or was DENIED or DEFERRED brought no content back, so it taints
 * nothing — the request was never made.
 *
 * MONOTONE, AND ONLY UPWARDS. A participant CAN cause E2 (by proposing a fetch)
 * and cannot undo it. That direction is safe by construction: the only thing it
 * can do to itself is ask for more supervision. There is no input on this
 * function's argument path that lowers taint.
 *
 * R11 — what input makes this stop being a check rather than fail? A caller that
 * passes something other than a folded mission state: `{}`, `null`, a state
 * whose contract never loaded. Every one of those used to be spelled "clean".
 * They are spelled UNTRUSTED here, so severing the wiring stalls a mission
 * loudly instead of running it unsupervised and silently.
 *
 * @param {{contract?: object|null, effects?: Map<string,object>}} state
 *   the folded mission state — `fold(log.read())`
 * @returns {{untrusted: boolean, evidence?: string[]}}
 */
export function deriveTaint(state) {
  const evidence = [];

  // Fail closed on a state this function cannot read. The old defect's failure
  // mode was a silent `false`; this one's is a mission that stops and says why.
  if (!state || typeof state !== "object" || !state.contract || typeof state.contract !== "object") {
    return { untrusted: true, evidence: ["the mission state carries no readable contract, so its provenance cannot be established"] };
  }

  // E1 — the contract, or any part of it, came off the wire.
  for (const o of state.contract.outcomes || []) {
    if (o && isRemoteProvenance(o.provenance)) {
      evidence.push(`contract outcome "${o.id ?? "(unnamed)"}" carries provenance "${o.provenance}" — this machine did not author the definition of done`);
    }
  }
  for (const inv of state.contract.invariants || []) {
    if (inv && isRemoteProvenance(inv.provenance)) {
      evidence.push(`contract invariant "${inv.id ?? "(unnamed)"}" carries provenance "${inv.provenance}" — this machine did not author it`);
    }
  }

  // E3 (SEC-18) — the mission's INTENT came off the wire. A mission claimed
  // from the cloud plane carries a goal and brief this machine did not write,
  // whatever its done-when says (a claim with no bar, or one resolved through
  // the operator's allowlist, has a local-provenance outcome and used to read
  // clean). `morning` stamps `intent_provenance` onto contract.json before
  // `stwin start` freezes it into `MissionCreated`, so it is read back out of
  // the hash-chained ledger like E1.
  if (isRemoteProvenance(state.contract.intent_provenance ?? "local")) {
    evidence.push(`the mission's goal carries provenance "${state.contract.intent_provenance}" — this machine did not author the work it was given`);
  }

  // E2 — a network read already happened in this mission. Statuses that mean
  // "no response can have arrived" are named positively, so a status nobody
  // thought of reads as tainting rather than as safe (the shape of
  // `LOCAL_PROVENANCE` in src/command.js, and for the same reason).
  //
  // E4 (SEC-18) — the same, for an MCP tool. `hooks/lib.mjs` sends a
  // non-read MCP call to `unnamedCapability` (`shell.run`, `target.tool`
  // `mcp__…`); once authorised, whatever that server returned — a mail body,
  // an issue, a document — is in the participant's context.
  const NOTHING_CAME_BACK = new Set(["PROPOSED", "DENIED", "DEFERRED"]);
  const effects = state.effects instanceof Map ? state.effects.values() : [];
  for (const ef of effects) {
    if (!ef) continue;
    const mcp = isUntrustedContentTool(ef.target?.tool);
    if (ef.kind !== "http.request" && !mcp) continue;
    if (NOTHING_CAME_BACK.has(ef.status)) continue;
    evidence.push(mcp
      ? `effect ${ef.id ?? "(unidentified)"} called MCP tool ${ef.target.tool} earlier in this mission (${ef.status}) — its result is in the participant's context`
      : `effect ${ef.id ?? "(unidentified)"} read the network earlier in this mission (${ef.status}: ${JSON.stringify(ef.target ?? {})}) — its response is in the participant's context`);
  }

  // E5 (SEC-18) — a tool result the policy never saw. An allowlisted MCP READ
  // (`get_message`, `read_resource`…) is inert: no proposal, no effect, so E4
  // cannot see it. `recordUntrustedContent` below is the ledger fact for it.
  const observed = Array.isArray(state.untrustedContent) ? state.untrustedContent : [];
  for (const o of observed) {
    evidence.push(`${o?.tool ? `tool ${o.tool}` : "a tool"} returned external content earlier in this mission (${o?.source ?? "unspecified source"}, ${o?.ts ?? "time unknown"}) — it is in the participant's context`);
  }

  // The clean shape is byte-identical to what every existing ledger holds, so
  // this change adds no field to the overwhelmingly common case.
  return evidence.length ? { untrusted: true, evidence } : { untrusted: false };
}


/**
 * Does this tool's RESULT carry content this machine did not author?
 *
 * Every MCP tool, read or not: the name says which server answers, and no
 * server's answer is this machine's own words (a Gmail read is the canonical
 * case — SEC-18). `WebFetch`/`WebSearch` are covered already as `http.request`
 * (E2), so they are not repeated here. A name that is not a string is `false`
 * — this is the "is it MCP" question, not the "is it governed" one.
 *
 * @param {unknown} toolName
 */
export function isUntrustedContentTool(toolName) {
  return typeof toolName === "string" && /^mcp__\S+?__\S+$/.test(toolName);
}

/** The ledger event `recordUntrustedContent` appends and `fold` reads. */
export const UNTRUSTED_CONTENT_EVENT = "UntrustedContentObserved";

/**
 * Record that external content reached the participant without an effect.
 *
 * The state change behind E5. Called with the mission's open `Log` (the CLI's
 * `openLog()`, so the append is fenced like every other participant-side
 * write). Monotone: there is no event that clears it, so the only thing a
 * participant can do with this function is ask for more supervision.
 *
 * WIRING THAT IS NOT IN THIS FILE (SEC-18 residual): `hooks/post-tool.mjs`
 * must call this, via the CLI, for every tool where `isUntrustedContentTool`
 * is true and `effectSpecForTool` returned null (the inert MCP reads). Until
 * it does, E5 has no production writer and only E4 (non-read MCP) is live.
 *
 * @param {{append: Function}} log
 * @param {{tool: string, source?: string}} what
 * @returns {object} the appended event
 */
export function recordUntrustedContent(log, { tool, source = "tool-result" } = {}) {
  if (!log || typeof log.append !== "function") throw new TypeError("recordUntrustedContent: a Log is required");
  if (typeof tool !== "string" || !tool.trim()) throw new TypeError("recordUntrustedContent: the tool that returned the content must be named");
  return log.append(UNTRUSTED_CONTENT_EVENT, {
    tool: tool.slice(0, 200),
    source: String(source || "tool-result").slice(0, 80),
  }, "runtime");
}

/**
 * A rule permitting exactly the commands this contract is made of, and nothing
 * else — or `null` when the classifier already covers every one of them.
 *
 * `stwin init` writes two files in the same second: `contract.json`, which says
 * what "done" means, and `stwin.policy.json`, which says what the participant is
 * allowed to do. They contradicted each other.
 *
 * Measured on the first live model run (2026-08-05): init wrote
 * `python3 -m unittest discover -s tests -t . -q 2>&1` as the definition of
 * done, and a policy with no rule that could ever match it. The proposal fell to
 * `defaults.unclassified: REQUIRE_APPROVAL`, the Twin abstained
 * (`never-irreversible`), and the mission queued a 3am human decision asking
 * permission to run the very command the contract is graded on. The `2>&1`
 * demotion is fixed in `hooks/lib.mjs`, but that fix is one command shape; the
 * general defect is that the two generated files were never compared.
 *
 * Exact string equality, one rule per command, no globs and no wildcards — so
 * the rule permits the operator's own definition of done and cannot be widened
 * by anything the participant writes later.
 *
 * Why this grants nothing new: the independent verifier RUNS these commands on
 * every verification, on a clean worktree, whatever the policy says. A command
 * the operator has designated as the contract is already going to execute. All
 * this rule changes is whether the participant must wake someone to run it too.
 *
 * G-4 — and that last sentence is the whole reason provenance had to become a
 * field. The justification above is true of a command **the operator**
 * designated. It is false of one the cloud sent: there the runtime would be
 * writing a local ALLOW rule for a string it received over the network, which
 * is not a permission decision at all, it is a relay. Outcomes marked with a
 * non-local provenance are therefore skipped here. They lose nothing they were
 * entitled to: `morning` only ever resolves a claimed `done_when` to a command
 * from its own local vocabulary, and every one of those already classifies
 * (`test.run`), so no rule was ever going to be emitted for them anyway. What
 * changes is what happens the day something unclassifiable gets through — it
 * reaches a human instead of reaching a shell.
 */
export function contractCommandRule(contract, repo = null) {
  const commands = [...new Set(
    (contract?.outcomes || [])
      .filter((o) => !isRemoteProvenance(o?.provenance))
      .map((o) => o && typeof o.run === "string" ? o.run.trim() : "")
      .filter(Boolean),
  )];
  if (!commands.length) return null;

  // Only the ones the classifier cannot already name. A contract of ordinary
  // `npm test` commands adds no rule at all, which keeps the generated policy
  // as small as it has always been.
  const uncovered = commands.filter((c) => classifyShell(c, repo).kind === "shell.run");
  if (!uncovered.length) return null;

  return {
    id: "contract-commands",
    decision: "ALLOW",
    when: { "target.command": { in: uncovered } },
    reason: "the contract's own commands — the verifier runs these on every check regardless",
  };
}

/**
 * Run the inferred test command and report what happened.
 *
 * `init` used to write a command it had never executed. On a repository whose
 * layout it guessed slightly wrong, the first sign of trouble was a mission
 * being refused at completion — after the work was already done. Checking here
 * costs one test run and moves that discovery to second zero, which is the same
 * principle the contract-executable guard exists for.
 *
 * G-4: this runs at `init`, which is BEFORE a mission exists and therefore
 * before any policy, ledger or approval can see it. It was the earliest shell
 * in the whole product and the one the cloud reached first (`morning` shells
 * out to `stwin init --done-when <string from the wire>`). It is argv now. A
 * command that genuinely needs a shell is refused with `ran: false` and a
 * detail naming the way out — `cmdInit` already dies on `!ran` for `done-when`,
 * so the refusal surfaces at second zero rather than at 3am. A locally typed
 * `--done-when 'test -f a && test -f b'` is a `&&` LIST and runs here as argv,
 * in sequence, with no shell; the same string arriving with a non-local
 * provenance is refused, because one command is the boundary for a predicate
 * this machine did not author (src/command.js).
 *
 * @param {{timeoutMs?: number, shell?: boolean, provenance?: string|null}} [opts]
 * @returns {{ran: boolean, ok: boolean, detail: string, refused?: boolean}}
 */
export function tryCommand(repo, command, { timeoutMs, shell = false, provenance = null } = {}) {
  if (!command) return { ran: false, ok: false, detail: "no command to try" };
  // The budget the VERIFIER uses, not a smaller one inlined here. A probe that
  // refuses a command the verifier would run is a false negative that kills a
  // mission before it exists — measured 2026-08-10, when a backlog item whose
  // contract was this repository's own 184s suite was refused at the entry gate
  // by a 120s ceiling. A caller may still state a SHORTER budget.
  const budgetMs = budgetOrDefault(timeoutMs);
  // The ENVIRONMENT the verifier uses, too. The probe ran under the operator's
  // own shell — their PATH entries inside the repository (`./node_modules/.bin`,
  // a project `.venv/bin`), their PYTHONPATH, NODE_OPTIONS — none of which the
  // verifier hands a graded command. So init could tick a done-when green that
  // the verifier then could not run. A tick has to predict the verdict.
  const attempt = runCommand(command, {
    cwd: repo, timeoutMs: budgetMs, shell, provenance,
    env: scrubVerifierEnv(process.env, { denyRoots: [repo] }),
  });
  if (attempt.refused) return { ran: false, ok: false, refused: true, detail: attempt.refused };
  const r = attempt.result;
  // A timeout NAMES the budget it blew, and is `ran: false` rather than a
  // failure: nothing was measured. "Raise the budget" and "debug the hang" want
  // opposite responses and used to read identically.
  if (r.error?.code === "ETIMEDOUT")
    return { ran: false, ok: false, detail: `timed out after ${Math.round(budgetMs / 1000)}s: ${command}` };
  if (r.error || r.signal) return { ran: false, ok: false, detail: r.error?.message || `killed by ${r.signal}` };
  if (r.status === 0) return { ran: true, ok: true, detail: "exits 0 today" };

  const out = ((r.stderr || "") + (r.stdout || "")).trim().split("\n");
  const line = out.find((l) => /Error|error|FAILED|failed|not found/.test(l)) || out[out.length - 1] || "";
  // An empty line is a probe that printed nothing (`test -f out.txt`), and
  // `exits 1 — ` named neither the command nor anything after the dash.
  // test/a-silent-fail-names-its-command.test.js
  if (!line.trim()) return { ran: true, ok: false, detail: `\`${command}\` exited ${r.status} and printed nothing` };
  return { ran: true, ok: false, detail: `exits ${r.status} — ${line.slice(0, 140)}` };
}
