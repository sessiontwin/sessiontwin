// Continuous self-check — the runtime looking for the way it actually breaks.
//
// WHY THIS EXISTS. On 2026-08-10 this repository ran a mission against itself
// for the first time. It worked: 47 effects proposed, 39 authorised, the guard
// written, the commit landed. Reading its ledger afterwards, BY HAND, turned up
// three defects within the hour:
//
//   1. `src/verify.js` bounded the verification command at an inlined 120s
//      against a suite that takes 184s, so the independent verifier could never
//      verify this repository — or any repository with a real suite.
//   2. The same file chose the reason for a FAIL by matching /FAILED|failed/
//      over output lines, which matched the TITLES of tests that had PASSED. A
//      real failure was reported as the name of a passing test.
//   3. `src/backlog.js` parsed `goal: >` as the string `">"`. 1193 characters
//      became 1, silently, so both self-build missions to date started with no
//      goal at all — and prose lines beneath it were re-read as YAML, so a
//      sentence beginning `word:` became a FIELD on a frozen contract.
//
// Every one was silent. Every one was found by a human reading a file. That is
// the work this product exists to remove, so a mechanism that only a human
// operates is the wrong answer to it.
//
// WHAT THIS IS, AND WHAT IT IS NOT. Not a linter, and not a style pass. Every
// check below is derived from a defect that actually happened here, states a
// falsifiable assertion, and can fail. CLAUDE.md's central claim is that this
// codebase "builds mechanisms reliably and wires them unreliably" — so the
// checks look for wiring, not for functions.
//
// THE RATCHET. `runSelfcheck` reports; it does not decide. `.stwin/selfcheck-
// baseline.json` records the findings that are known and open, each with a
// reason and a date, and `test/selfcheck.test.js` fails when the two disagree
// in EITHER direction — a new finding appears, or a recorded one vanishes with
// nobody writing down that it was fixed. That is what makes it continuous
// rather than a report someone remembers to run: the suite is the trigger.
//
// A baseline is an admission, not an exemption. Anything in it is a defect this
// repository knows it has.

import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** Source trees that ship. `test/` is deliberately excluded: a guard that only
 *  its own test calls is precisely what several checks below are looking for,
 *  and including test/ would make every one of them pass by construction. */
const SHIPPING = ["src", "bin", "hooks"];

function sourceFiles(repo, dirs = SHIPPING) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir); } catch { return; }
    for (const name of entries) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(js|mjs)$/.test(name)) out.push(full);
    }
  };
  for (const d of dirs) walk(join(repo, d));
  return out;
}

/**
 * Strip comments before scanning source.
 *
 * Learned the hard way on 2026-08-09: a structural test matched the prose in
 * its own explanatory comments and passed while the code it described was
 * absent. A scanner that reads comments is measuring documentation.
 */
function code(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/(^|[^:])\/\/.*$/, "$1"))
    .join("\n");
}

/**
 * A finding's identity is what it IS, never where it currently sits.
 *
 * The first version keyed on `file:line`, and it broke within the hour: adding
 * a comment block to `src/adapters.js` moved `kinds()` from line 184 to 214,
 * and the ratchet reported one finding fixed and one new — for an edit that
 * changed no behaviour at all. A baseline that cries wolf on every comment is a
 * baseline people start passing over, which is the one failure mode a
 * continuous check cannot survive.
 *
 * So `where` is stable — a file and a symbol — and the line number rides in
 * `detail`, where it helps a reader and binds nothing.
 */
const finding = (check, where, detail, why) => ({ check, where, detail, why });

// ─────────────────────────────────────────────────────────────────────────────
// C1 — a budget that bounds a project's own command is not a literal.
//
// Defect 1's real shape was not "120000 is too small". It was that THREE places
// each carried their own number for the same thing (`src/verify.js`'s predicate,
// `runCommand`'s default, `tryCommand`'s default), so fixing the one that was
// convenient to reach left the others at the old ceiling — and the entry gate
// went on rejecting work the exit gate would have accepted.
//
// FALSIFIABLE ASSERTION: no numeric literal is used as the timeout for a command
// this runtime did not author. Every such budget names a shared constant, so
// there is one number to be wrong about instead of three.
// ─────────────────────────────────────────────────────────────────────────────
/**
 * The files that bound a command this runtime did NOT author.
 *
 * Deliberately narrow. The first version of this check flagged every
 * `timeoutMs` literal in the tree and returned six, four of which were correct
 * — a lock wait, an HTTP readback, a capability broker. A check that reports
 * things that are fine trains its reader to skim it, and a self-check nobody
 * reads is the same as no self-check.
 *
 * These three files are where a string that came from a contract, a backlog or
 * the network gets a time budget. That is the class the defect was in.
 */
const COMMAND_BUDGET_FILES = ["src/command.js", "src/init.js", "src/verify.js"];

export function checkCommandBudgets(repo) {
  const out = [];
  for (const rel of COMMAND_BUDGET_FILES) {
    const file = join(repo, rel);
    if (!existsSync(file)) continue;
    const text = code(readFileSync(file, "utf8"));
    const rx = /\btimeoutMs\s*[:=]\s*(\d[\d_]*)/g;
    let m;
    while ((m = rx.exec(text))) {
      const line = text.slice(0, m.index).split("\n").length;
      out.push(finding("command-budget-is-a-named-constant",
        `${rel} timeoutMs=${m[1]}`,
        `line ${line}`,
        "three sites each carrying their own number is how the entry gate kept " +
        "rejecting work the exit gate would have accepted"));
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// C2 — a failure reason is never the name of something that passed.
//
// Defect 2, generalised. Any place that picks a line, a name, an id or a reason
// by pattern-matching over text that contains labels a HUMAN wrote can name the
// wrong thing, and it will do it most confidently when the labels are about
// failure — which is exactly when someone is reading.
//
// FALSIFIABLE ASSERTION: fed the output of a run in which everything passed, the
// failure-reason extractor names nothing.
// ─────────────────────────────────────────────────────────────────────────────
const GREEN_TAP = [
  "TAP version 13",
  "# Subtest: the reason a command failed is reported, not just that it failed",
  "ok 1 - the reason a command failed is reported, not just that it failed",
  "# Subtest: a file probe reports FAILED when the change is not there",
  "ok 2 - a file probe reports FAILED when the change is not there",
  "ok 3 - an Error thrown in a hook is not swallowed",
  "1..3",
  "# tests 3",
  "# pass 3",
  "# fail 0",
].join("\n");

export function checkFailureReasons(repo, { failureLine } = {}) {
  if (typeof failureLine !== "function") {
    return [finding("failure-reason-never-names-a-pass", "src/verify.js",
      "the extractor could not be loaded, so this check did not run",
      "a check that cannot reach its subject is INCONCLUSIVE, never PASS")];
  }
  const picked = failureLine(GREEN_TAP);
  const named = picked.split("\n").filter((l) => /^\s*ok\b|^\s*#\s*Subtest/.test(l.trim()));
  if (!named.length) return [];
  return [finding("failure-reason-never-names-a-pass", "src/verify.js",
    `given all-green output the reason was: ${JSON.stringify(picked)}`,
    "a reader is told a passing test is the reason their run failed")];
}

// ─────────────────────────────────────────────────────────────────────────────
// C3 — a value this runtime parses survives being parsed.
//
// Defect 3. `goal: >` came back as `">"`: not an error, not a warning, a
// one-character contract. The generalisation is cheap and total — after
// parsing, no value may be a YAML control token, and no declared key may have
// arrived empty.
//
// FALSIFIABLE ASSERTION: every backlog this repository ships or uses round-trips
// through its own parser without a single scalar coming back as `>`, `|`, `>-`,
// `|-` or "".
// ─────────────────────────────────────────────────────────────────────────────
const YAML_CONTROL = /^[|>][-+]?\d*$/;

export function checkParsedScalars(repo, { parseBacklogContent } = {}) {
  if (typeof parseBacklogContent !== "function") {
    return [finding("parsed-scalars-survive-parsing", "src/backlog.js",
      "the parser could not be loaded, so this check did not run",
      "a check that cannot reach its subject is INCONCLUSIVE, never PASS")];
  }
  const out = [];
  const candidates = ["build-backlog.yaml", "build-backlog.example.yaml"]
    .map((f) => join(repo, ".stwin", f)).filter((p) => existsSync(p));

  for (const path of candidates) {
    let doc;
    try { doc = parseBacklogContent(readFileSync(path, "utf8")); }
    catch (err) {
      // A refusal is the CORRECT outcome for something unrepresentable, so it is
      // not a finding — silence was the defect, not strictness.
      if (/not supported|nothing is indented|empty/i.test(err.message)) continue;
      out.push(finding("parsed-scalars-survive-parsing", relative(repo, path),
        `the parser threw: ${err.message}`, "a file this runtime ships cannot be read by it"));
      continue;
    }
    for (const [i, item] of (doc.items || []).entries()) {
      for (const [key, value] of Object.entries(item)) {
        if (typeof value !== "string") continue;
        if (YAML_CONTROL.test(value.trim())) {
          out.push(finding("parsed-scalars-survive-parsing", `${relative(repo, path)} items[${i}].${key}`,
            `parsed to the YAML control token ${JSON.stringify(value)}`,
            "the field was silently discarded and a contract would be frozen around nothing"));
        } else if (key === "goal" && !value.trim()) {
          out.push(finding("parsed-scalars-survive-parsing", `${relative(repo, path)} items[${i}].goal`,
            "parsed to an empty string",
            "the only field that says what to do arrived blank"));
        }
      }
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// C4 — no PASS was ever taken while the tests were invisible.
//
// The open finding from the same evening, turned into a check. A clean worktree
// of HEAD ran 1091 tests; the working tree ran 1396. The verifier grades HEAD by
// design — that is the product — so ~305 tests took no part in any verdict, and
// the verdict still said PASS.
//
// FALSIFIABLE ASSERTION: no `VerificationVerdict` on the ledger reports PASS
// while its own `uncommittedTests` count was above zero. Reads the field the
// verdict now carries, so this check gets sharper as the ledger grows rather
// than re-deriving anything.
// ─────────────────────────────────────────────────────────────────────────────
export function checkBlindVerdicts(repo) {
  const path = join(repo, ".stwin", "events.jsonl");
  if (!existsSync(path)) return [];
  const out = [];
  let torn = 0;
  let raw;
  try { raw = readFileSync(path, "utf8"); } catch { return []; }

  for (const [n, line] of raw.trim().split("\n").entries()) {
    if (!line.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      // A line this check cannot parse is a line this check does not examine.
      // Skipping it silently is the "the check does not fail, it ceases to
      // exist" shape rule 11 names: a torn or tampered VerificationVerdict
      // would quietly shrink the evidence set and the run would still look
      // clean. Count it and report it as a finding of its own.
      torn += 1;
      continue;
    }
    // A line that parses to something other than a record (`null`, `5`, `[]`)
    // is just as unreadable. `null` used to reach `ev.type` and throw, taking
    // the whole self-check down with it rather than becoming a finding.
    if (ev === null || typeof ev !== "object" || Array.isArray(ev)) { torn += 1; continue; }
    if (ev.type !== "VerificationVerdict") continue;
    const body = ev.data ?? ev.payload ?? ev;
    if (body.verdict !== "PASS") continue;
    // `undefined` means the verdict predates the field. That is history, not a
    // hole — and it is NOT reported as 0, which would be the failed-measurement-
    // reads-as-clean shape this runtime keeps catching itself in.
    if (!Number.isFinite(body.uncommittedTests)) continue;
    if (body.uncommittedTests > 0) {
      out.push(finding("no-pass-verdict-taken-blind", `.stwin/events.jsonl:${n + 1}`,
        `PASS recorded with ${body.uncommittedTests} test file(s) absent from HEAD`,
        "the verdict covered less than the reader believes it covered"));
    }
  }
  if (torn > 0) {
    out.push(finding("ledger-lines-unreadable", ".stwin/events.jsonl",
      `${torn} line(s) could not be parsed and took no part in this check`,
      "this check examined fewer events than the ledger contains — its silence is not evidence"));
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// C5 — a guard whose only caller is its own test.
//
// The defect class in its purest form, and the one CLAUDE.md opens with: "the
// fencing token is presented by no production call site — only its own test."
// A mechanism that ships, is tested, is green, and never runs.
//
// FALSIFIABLE ASSERTION: every function exported from `src/` is referenced from
// somewhere in `src/`, `bin/` or `hooks/` other than the file that defines it.
//
// The allowlist is a real file with a reason per entry, because some exports are
// the package's public API and have no in-tree caller by design. Enumerating
// what is permitted is the model the founder set for governance holes — never a
// growing list of strings to ignore.
// ─────────────────────────────────────────────────────────────────────────────
export function checkOrphanExports(repo, { allow = new Set() } = {}) {
  const files = sourceFiles(repo);
  const bodies = new Map(files.map((f) => [f, code(readFileSync(f, "utf8"))]));
  const out = [];

  for (const [file, text] of bodies) {
    if (!/\/src\//.test(file)) continue;
    const rx = /^export\s+(?:async\s+)?function\s+(\w+)/gm;
    let m;
    while ((m = rx.exec(text))) {
      const name = m[1];
      if (allow.has(name)) continue;
      // A caller in the SAME file is a production caller.
      //
      // The first version excluded the defining file and returned 85 findings,
      // nearly all of them wrong: `validateBacklog` is called by `loadBacklog`
      // three lines down, `consumed` by `check`, `saveState` by `markItem`.
      // Being exported does not stop a function from also being the internal
      // implementation of the module that exports it — and a check whose output
      // is mostly false is not a stricter check, it is a broken one.
      // Counted, not tested. `RegExp.test` with a /g flag carries `lastIndex`
      // between calls and would answer differently depending on what was asked
      // before it — a check that depends on the order it was run in.
      const occurrences = (body) => (body.match(new RegExp(`\\b${name}\\s*\\(`, "g")) || []).length;
      const used = [...bodies].some(([other, body]) =>
        // In its own file the DECLARATION is one occurrence and is not a call,
        // so a second one is required there and a first one is enough elsewhere.
        other === file ? occurrences(body) > 1 : occurrences(body) > 0);
      if (used) continue;
      const line = text.slice(0, m.index).split("\n").length;
      out.push(finding("no-guard-without-a-production-caller",
        `${relative(repo, file)} ${name}()`,
        `exported at line ${line} and called from nowhere that ships`,
        "a mechanism that is built, tested, green, and never runs"));
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// C6 — a protection this runtime SHIPS must be able to fire.
//
// `stwin init` writes a policy bundle into every repository that uses this
// product. One of its rules is:
//
//   { id: "tainted-escalation", decision: "REQUIRE_APPROVAL",
//     when: { "taint.untrusted": { eq: true }, … } }
//
// It has never fired, in any repository, since it was written. The single
// production proposal site hard-codes `taint: { untrusted: false }`, and no code
// anywhere in `src/`, `bin/` or `hooks/` ever sets it true — so the rule's first
// condition is false for every effect that will ever be proposed. It ships as
// visible evidence of a protection that is not running.
//
// That is this codebase's thesis turned against its own security posture, and it
// is the shape that matters most once other companies' agents run here: a
// customer reads `stwin.policy.json`, sees prompt-injection escalation, and
// reasonably believes it is on.
//
// FALSIFIABLE ASSERTION: for every field a shipped rule tests, some shipping
// code must be able to produce the value that rule is looking for. A field that
// is only ever assigned the opposite literal cannot satisfy the rule, and the
// rule cannot fire.
//
// Deliberately weak in one direction and strict in the other: it proves a field
// is ASSIGNABLE, not that any real path assigns it. A rule that passes this
// check may still never fire in practice. A rule that fails it can never fire at
// all, and that is worth stopping for on its own.
// ─────────────────────────────────────────────────────────────────────────────
export function checkShippedRulesCanFire(repo) {
  const init = join(repo, "src/init.js");
  if (!existsSync(init)) return [];
  const bundleSrc = code(readFileSync(init, "utf8"));

  // The fields the shipped rules test, with the literal each one needs.
  const conditions = [...bundleSrc.matchAll(/id:\s*"([\w-]+)"[\s\S]{0,400}?when:\s*\{([\s\S]{0,300}?)\}\s*,\s*reason/g)]
    .flatMap(([, id, when]) =>
      [...when.matchAll(/"([\w.]+)":\s*\{\s*eq:\s*(true|false)\s*\}/g)]
        .map(([, path, want]) => ({ id, path, want })));

  const shipping = sourceFiles(repo, ["src", "bin", "hooks"])
    .filter((f) => !/\/selfcheck\.js$/.test(f))          // this file names them to explain them
    .map((f) => code(readFileSync(f, "utf8")))
    .join("\n");

  const out = [];
  for (const { id, path, want } of conditions) {
    const leaf = path.split(".").pop();
    // Assignable at all? `untrusted: true`, `untrusted = true`, or computed —
    // anything that is not exclusively the opposite literal.
    const assignedTo = new RegExp(`\\b${leaf}\\s*[:=]\\s*([^,;}\\n]+)`, "g");
    const values = [...shipping.matchAll(assignedTo)].map((m) => m[1].trim());
    if (!values.length) {
      out.push(finding("a-shipped-rule-can-fire", `src/init.js rule ${id}`,
        `nothing in src/, bin/ or hooks/ ever assigns \`${path}\``,
        "the rule ships into every customer's policy and cannot fire"));
      continue;
    }
    const opposite = String(want === "true" ? false : true);
    if (values.every((v) => v === opposite)) {
      out.push(finding("a-shipped-rule-can-fire", `src/init.js rule ${id}`,
        `\`${path}\` is only ever assigned ${opposite}, and the rule needs ${want}`,
        "a customer reads this rule in their policy and reasonably believes it is on"));
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// C7 — nothing on the effects path hands a string to a shell.
//
// Two were found this week and both were reachable from a proposal:
// `command_succeeds` built its command out of `target.verifyWith`, and the
// capability broker runs `spawnSync(broker.command, {shell: true})` from a file
// in the governed repository. The rest of this runtime executes argv, through
// one shared executor that refuses composition for anything it did not author.
//
// FALSIFIABLE ASSERTION: no file on the path from a proposal to execution
// passes a bare string to a shell. The exceptions are enumerated in the
// baseline with a reason, never inferred.
// ─────────────────────────────────────────────────────────────────────────────
const EFFECT_PATH_FILES = [
  "src/effects.js", "src/adapters.js", "src/capability.js",
  "src/recover.js", "src/verify.js", "src/init.js",
];

export function checkNoShellOnTheEffectsPath(repo) {
  const out = [];
  for (const rel of EFFECT_PATH_FILES) {
    const file = join(repo, rel);
    if (!existsSync(file)) continue;
    const text = code(readFileSync(file, "utf8"));
    for (const m of text.matchAll(/shell:\s*true/g)) {
      const line = text.slice(0, m.index).split("\n").length;
      out.push(finding("no-shell-on-the-effects-path", `${rel}:shell`,
        `\`shell: true\` at line ${line}`,
        "a string that reached here from a proposal becomes a command; this path " +
        "already produced two remote-code-execution routes this week"));
    }
  }
  return out;
}

/**
 * Run every check and return findings, newest concern first.
 *
 * Dependencies are INJECTED rather than imported at the top of this file. Two
 * reasons, and the second is the one that matters: a check that imports its own
 * subject cannot report "I could not reach it" — the module would fail to load
 * and the whole self-check would disappear, which is the failure mode it exists
 * to catch. Injection lets an unreachable subject become a finding.
 */
export function runSelfcheck(repo, deps = {}) {
  return [
    ...checkShippedRulesCanFire(repo),
    ...checkNoShellOnTheEffectsPath(repo),
    ...checkBlindVerdicts(repo),
    ...checkParsedScalars(repo, deps),
    ...checkFailureReasons(repo, deps),
    ...checkCommandBudgets(repo),
    ...checkOrphanExports(repo, deps),
  ];
}

/**
 * The findings this repository knows about and has written down.
 *
 * A MISSING baseline is not an EMPTY one, and the difference is the whole
 * ratchet. This returned `{ known: [] }` for a file that does not exist —
 * which is byte-for-byte what a real baseline recording zero findings returns.
 * On a repository with nothing left to find, that is the state the ratchet
 * exists to hold, deleting the record left every check green: `unrecorded` was
 * empty because there were no findings, and `fixed` was empty because there was
 * nothing recorded to stop reproducing. The gate passed by having no opinion.
 *
 * Measured 2026-08-11: `.gitignore` swallowed `.stwin/` wholesale, so the
 * baseline never left the machine it was written on and no fresh clone or
 * worktree had one. The check had been green in exactly one directory.
 *
 * So absence is now reported as itself, and `compareToBaseline()` turns it into
 * a finding rather than silence.
 */
export function loadBaseline(repo) {
  const path = join(repo, ".stwin", "selfcheck-baseline.json");
  if (!existsSync(path)) return { known: [], missing: path };
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * Compare findings against the baseline, in BOTH directions.
 *
 * `fixed` matters as much as `unrecorded`. A finding that quietly disappears is
 * usually good news and is occasionally a check that stopped being a check —
 * rule 11 — and there is no way to tell which without a person looking. So the
 * suite stops on both, and the baseline is edited deliberately either way.
 */
export function compareToBaseline(findings, baseline) {
  const key = (f) => `${f.check}::${f.where}`;
  const known = new Set((baseline.known || []).map((k) => `${k.check}::${k.where}`));
  const seen = new Set(findings.map(key));
  const unrecorded = findings.filter((f) => !known.has(key(f)));

  // No record at all is a finding, and it rides the same channel every other
  // finding does — so the suite and `stwin selfcheck` both already stop on it,
  // and neither needed a new failure mode to learn about this one.
  if (baseline.missing) {
    unrecorded.unshift({
      check: "the-baseline-itself-is-missing",
      where: baseline.missing,
      detail: "there is no baseline to ratchet against, so nothing below was compared to anything. "
        + "A missing baseline is not an empty one — restore the file, or write a new one with "
        + "`node bin/stwin.js selfcheck` and record each finding deliberately.",
    });
  }

  return {
    unrecorded,
    fixed: (baseline.known || []).filter((k) => !seen.has(`${k.check}::${k.where}`)),
  };
}
