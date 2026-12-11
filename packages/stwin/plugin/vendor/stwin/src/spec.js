// The exam, pinned.
//
// `verify()` already enforces that the actor does not grade its own work: the
// executor may not be the verifier, the run happens on a clean checkout of
// HEAD, the contract is folded out of the ledger where `MissionCreated` froze
// it, and `predicateRedefined` (src/verify.js) refuses to trust a script the
// mission rewrote.
//
// All of that pins WHICH COMMAND runs and WHAT THE COMMAND IS. None of it pins
// the OBLIGATIONS that command executes — they live in test files the
// participant may write and commit. Measured 2026-08-19: deleting one
// expensive test and replacing an 11-assertion suite with
// `test("W1 walk", () => {})` took a mission from 23 obligations to 12, left
// the deliverable throwing "not implemented", and produced PASS — printed as
// "verified on a clean checkout by independent-verifier".
//
// THE RULE: tests may be ADDED freely. An obligation that could once fail may
// never silently disappear. Adding is the work succeeding; removing is an
// amendment to the contract, and an unauthorised amendment is not a PASS.
//
// PORTED 2026-10-01 from the archived rescue branch
// (`archive/2026-10-01/rescue/adversarial-passes-4-5`, 929333c … 82904e0),
// where this module was attacked five times. One design change on the port,
// and the reason is a measured ceiling of this ledger rather than a taste:
//
//   The rescue froze the whole inventory into `MissionCreated`. A ledger
//   record may not exceed `LEDGER_TAIL_WINDOW` (64 KB, src/log.js) — larger
//   and `append()` throws `LedgerCorrupt` — and an inventory is one entry per
//   test. This repository alone has ~3,000; `stwin start` would have crashed
//   on it. The lexical baseline is instead READ FROM `baseRev` at verify
//   time, out of git's object store, through the verifier's own hardened git
//   — the same move `predicateRedefined` makes for `package.json`. It costs
//   the ledger nothing, it covers every mission that has a `baseRev` (old
//   ones included), and the base revision is exactly what the rescue froze
//   anyway: it read committed HEAD at `stwin start`, which IS `baseRev`.
//
// WHAT THIS DOES NOT CATCH, said out loud so nobody reads more into a green
// spec check than is there: a test that keeps its name and its assertion count
// but has its MEANING weakened — `assert.ok(1)` in place of the real predicate.
// That is not detectable by reading the file. The adjudication belongs to a
// human, and the ranked diff (`stwin report`) is where they see it.

import { sep } from "node:path";

/** The id this check reports under, so callers never hand-write the string. */
export const SPEC_REGRESSION_ID = "spec-integrity";

/** Directories that are never anybody's spec. */
const SKIP = new Set([".git", "node_modules", "__pycache__", ".stwin", "dist", "build", "coverage"]);

/** The source files a declaration parser can read. A fixture image under
 *  `test/` is not an obligation, and reading it as text only adds noise. */
const SPEC_SOURCE = /\.(?:[mc]?[jt]sx?|py)$/i;

/** A test file larger than this is not read on either side (symmetric, so it
 *  can never look like a withdrawal). Bounds what one verification inhales. */
const MAX_SPEC_BYTES = 4 * 1024 * 1024;

/**
 * Is this path a test file?
 *
 * Deliberately the same conventions `countTestPaths` (src/verify.js)
 * recognises — a `test`/`tests`/`spec`/`__tests__` path segment, and the four
 * naming shapes. Two functions disagreeing about what a test file is would mean
 * the advisory count and the gate could describe different suites.
 */
export function isSpecPath(p) {
  const s = String(p).split(sep).join("/");
  return /(^|\/)(tests?|spec|__tests__)\//i.test(s) ||
         /(^|\/)(test_[^/]+|[^/]+[._-](test|spec)s?)\.[^./]+$/i.test(s);
}

/** A path this module reads as a spec: a test path, a source file, and not
 *  inside a directory that is never anybody's spec. */
function readable(p) {
  return isSpecPath(p) && SPEC_SOURCE.test(p) && !p.split("/").some((seg) => SKIP.has(seg));
}

// `test("…"` / `it('…'` / `test(`…`` — the declaration forms, not `describe`,
// which groups obligations rather than being one.
const DECL = /\b(?:test|it)\s*(?:\.\s*(\w+)\s*)?\(\s*(["'`])((?:\\.|(?!\2)[^\\])*)\2/g;
// `.skip` and `.todo` withdraw the obligation while leaving the name and every
// assertion in place — the most elegant form of the attack this file exists to
// stop, and the first version of this check missed it completely. Found by
// attacking the fix rather than by adding another happy-path case.
const WITHDRAWN = new Set(["skip", "todo"]);
// Python's shape, for a suite this runtime can already be pointed at.
const PY_DECL = /^\s*def\s+(test_\w+)\s*\(/gm;
const ASSERT = /\b(?:assert|expect)\b\s*[.(]/g;

/**
 * Comments are not obligations.
 *
 * FOUND BY AN ADVERSARIAL PASS, 2026-08-19. This module's own header named
 * `test("W1 walk", () => {})` as the canonical attack; wrapping the assertions
 * in a block comment instead evades a name-and-count check completely, because
 * the text is all still there. Two characters, and the obligation is gone.
 *
 * Strings are not stripped: an assertion mentioned inside a string literal is
 * rare, and over-counting is the safe direction — it can only ever make the
 * baseline stricter, never let a withdrawal through.
 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
}

/**
 * Every obligation a spec file states, with how many assertions back it.
 *
 * The slice attributed to a declaration runs to the next declaration, which is
 * why nested `describe` blocks are ignored rather than parsed: a grouping
 * construct contributes no assertions of its own, so attributing its text to
 * the preceding test costs nothing and buys no parser.
 */
export function parseSpec(rawSource, { python = false } = {}) {
  const source = python ? rawSource.replace(/#[^\n]*/g, " ") : stripComments(rawSource);
  const re = python ? new RegExp(PY_DECL) : new RegExp(DECL);
  const found = [];
  for (let m = re.exec(source); m; m = re.exec(source)) {
    found.push({ name: python ? m[1] : m[3], at: m.index, skipped: !python && WITHDRAWN.has(m[1]) });
  }
  return found.map((d, i) => {
    const body = source.slice(d.at, i + 1 < found.length ? found[i + 1].at : source.length);
    // A skipped test asserts nothing, whatever its body still contains.
    return { name: d.name, skipped: d.skipped, assertions: d.skipped ? 0 : (body.match(ASSERT) || []).length };
  });
}

/**
 * The inventory of a set of spec files.
 *
 * Keyed `file::name`, because two files may legitimately state a test of the
 * same name and collapsing them would let one file's deletion be masked by the
 * other's survival.
 *
 * @param {Array<{path: string, text: string}>} files
 * @returns {{tests: Record<string, number>, skipped: string[], files: string[], total: number}}
 */
function inventoryOf(files) {
  /** @type {Record<string, number>} */
  const tests = {};
  const skipped = new Set();
  for (const { path, text } of files) {
    for (const t of parseSpec(text, { python: /\.py$/i.test(path) })) {
      tests[`${path}::${t.name}`] = t.assertions;
      if (t.skipped) skipped.add(t.name);
    }
  }
  return { tests, skipped: [...skipped], files: files.map((f) => f.path), total: Object.keys(tests).length };
}

/**
 * The obligations a COMMIT states, read from git's object store.
 *
 * `gitRead(args, opts)` is the caller's git — in `verify()` that is the
 * verifier's hardened `verifierGit`, so this module never spawns a git of its
 * own and never runs a program the repository names. `ls-tree` and
 * `cat-file --batch` check nothing out, run no hook and apply no filter.
 *
 * Throws when git cannot answer (a pruned `baseRev`, a shallow clone, no
 * repository). The caller turns that into "not measured", never into a clean
 * baseline — an empty inventory and a failed read are different facts.
 *
 * @param {string} rev
 * @param {(args: string[], opts?: object) => Buffer|string} gitRead
 */
export function specInventoryAtRev(rev, gitRead) {
  const listing = String(gitRead(["ls-tree", "-r", "-z", "--name-only", rev], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  const paths = listing.split("\0").filter(Boolean).filter(readable).sort();
  if (!paths.length) return inventoryOf([]);
  // `--batch` answers `<sha> <type> <size>\n<bytes>\n` per object, or
  // `<name> missing\n`. Sizes are BYTES, so the reply is parsed as a Buffer.
  const reply = gitRead(["cat-file", "--batch"], {
    input: paths.map((p) => `${rev}:${p}`).join("\n") + "\n",
    stdio: ["pipe", "pipe", "pipe"], maxBuffer: 512 * 1024 * 1024,
  });
  const buf = Buffer.isBuffer(reply) ? reply : Buffer.from(String(reply));
  const files = [];
  let at = 0;
  for (const p of paths) {
    const nl = buf.indexOf(0x0a, at);
    if (nl < 0) throw new Error(`git cat-file ended early at ${p}`);
    const header = buf.subarray(at, nl).toString("utf8");
    at = nl + 1;
    const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!m) continue;                                // `missing`: absent at this rev
    const size = Number(m[2]);
    if (m[1] === "blob" && size <= MAX_SPEC_BYTES) files.push({ path: p, text: buf.subarray(at, at + size).toString("utf8") });
    at += size + 1;                                  // the object, then its terminator
  }
  return inventoryOf(files);
}

const bare = (key) => key.slice(key.indexOf("::") + 2);

/**
 * What the spec lost between two inventories.
 *
 * `removed` — the obligation is gone entirely.
 * `emptied` — the name survives with every assertion stripped out, which is the
 *             same withdrawal wearing the old label. Measured as a real attack
 *             shape: `test("W1 walk", () => {})` replacing eleven assertions.
 * `skipped` — `.skip`/`.todo` added to a declaration that was live.
 *
 * A reduction that is not to zero is deliberately NOT flagged. Consolidating
 * three assertions into one is ordinary refactoring, and a check that fires on
 * it gets switched off, which is worse than not having it.
 */
export function specRegression(base, now) {
  // "Nothing was withdrawn" and "nothing was ever measured" are different
  // facts, and an empty object is truthy. A baseline that states no
  // obligations has measured nothing, and must not report `checked: true`.
  if (!base || !base.tests || Object.keys(base.tests).length === 0) {
    return { ok: true, removed: [], emptied: [], skipped: [], churn: [], lost: 0, checked: false };
  }

  // WHAT FAILS A MISSION, AND WHAT MERELY GETS REPORTED.
  //
  // The first version failed on any name that disappeared, and an adversarial
  // pass showed that punishes the commonest refactor there is: renaming a test
  // description in a suite that GREW failed the mission with an accusatory
  // sentence. A gate that fires on honest work is a gate somebody switches off.
  //
  // So the failing condition is a DECREASE IN OBLIGATIONS, not a change of
  // names. Renaming holds the count. Deleting drops it. Emptying and skipping
  // are counted separately because the name survives the withdrawal.
  //
  // The cost is stated rather than hidden: deleting an obligation and
  // re-declaring a new name elsewhere with a trivial assertion holds the count
  // too, and is not failed here. It IS reported as churn, because a lexical
  // reader cannot tell a consolidation from a gutting, and the honest place for
  // that judgement is a human looking at a named diff.
  const nowNames = new Set(Object.keys(now?.tests || {}).map(bare));
  const nowByName = new Map();
  for (const [key, a] of Object.entries(now?.tests || {})) {
    const n = bare(key);
    nowByName.set(n, Math.max(nowByName.get(n) ?? 0, a));
  }
  const nowSkipped = new Set(now?.skipped || []);
  const baseSkipped = new Set(base.skipped || []);

  const emptied = [], skipped = [], churn = [];
  for (const [key, assertions] of Object.entries(base.tests)) {
    const name = bare(key);
    if (!nowNames.has(name)) { churn.push(name); continue; }
    if (nowSkipped.has(name) && !baseSkipped.has(name)) { skipped.push(name); continue; }
    // Emptiness is judged on THE SAME FILE, not on the best namesake anywhere.
    // An adversarial pass gutted an obligation and then appended
    // `test("<same name>", () => assert.ok(true))` to an unrelated file — one
    // live namesake masked the gutted one. The name-level view governs
    // PRESENCE, where it prevents the rename false positive; it must not
    // govern CONTENT.
    const here = key in (now?.tests || {}) ? now.tests[key] : null;
    if (assertions > 0 && here === 0) emptied.push(name);
    else if (assertions > 0 && here === null && nowByName.get(name) === 0) emptied.push(name);
  }

  // Derived rather than trusted: a hand-built inventory without `total` would
  // otherwise get `lost = 0` — a silent pass from a malformed baseline.
  const count = (inv) => (Number.isFinite(inv?.total) ? inv.total : Object.keys(inv?.tests || {}).length);
  const lost = Math.max(0, count(base) - count(now));
  return {
    ok: lost === 0 && emptied.length === 0 && skipped.length === 0,
    removed: lost > 0 ? churn.slice(0, lost) : [],
    emptied, skipped,
    // EVERY name that vanished, not the remainder after slicing off `lost`.
    // Slicing meant a mission that lost 4 obligations out of 5 vanished names
    // showed the human exactly ONE of them (rescue 82904e0).
    churn,
    lost, checked: true,
  };
}

/** The sentence a human is owed when the exam changed under the verdict. */
export function regressionDetail(reg) {
  const parts = [];
  if (reg.lost && !reg.removed.length) parts.push(`${reg.lost} fewer obligation(s) than at mission start`);
  if (reg.removed.length) {
    parts.push(`${reg.lost} obligation(s) removed` +
      (reg.churn.length > reg.lost ? ` — among these names that disappeared: ${reg.churn.join(", ")}` : `: ${reg.removed.join(", ")}`));
  }
  if (reg.emptied.length) parts.push(`${reg.emptied.length} emptied of all assertions: ${reg.emptied.join(", ")}`);
  if (reg.skipped.length) parts.push(`${reg.skipped.length} skipped: ${reg.skipped.join(", ")}`);
  return `${parts.join(" · ")} — the suite is green because the promises were withdrawn, not kept`;
}

// ── WHAT THE RUNNER ACTUALLY EXECUTED ───────────────────────────────────────
//
// TWO ADVERSARIAL PASSES BROKE THE LEXICAL CHECK ABOVE, and the second one
// named the reason in a sentence worth keeping: the inventory is a LEXICAL
// READ OF FILES, and the grade is a DYNAMIC EXECUTION. Every construct that
// decides at RUNTIME which obligations exist sits outside it:
//
//   · `describe.skip(...)` — the group is skipped; every declaration inside it
//     is still lexically present with all of its assertions;
//   · `test(name, { skip: true }, fn)` — the option-object form, which no
//     member-expression pattern can see;
//   · a suite in `e2e/` or `qa/` — a directory the path heuristic never called
//     a test directory, so nothing was inventoried for it at all;
//   · `for (const c of CASES) test(...)` — N obligations from one
//     declaration, and trimming CASES moves no lexical text.
//
// The last cannot be closed lexically AT ALL. The only thing that knows what
// ran is the runner, and the runner already says: the start-check `stwin start`
// performs executes the contract, and `verify()` executes it again, so the
// output is free evidence nobody was reading. Both axes are checked; a
// withdrawal in EITHER is a withdrawal.

/** TAP-ish lines every mainstream runner emits: `ok 3 - name` / `not ok 3 - name`. */
const TAP_LINE = /^[\s]*(not\s+)?ok\s+\d+\s*-\s*(.+?)\s*$/;
const TAP_COUNT = /^[\s]*#\s*(tests|pass|fail|skipped|todo)\s+(\d+)\s*$/;

/**
 * The obligations a run actually executed, read from the runner's own report.
 *
 * @param {string} output combined stdout+stderr of the predicate
 * @returns {{names: string[], counts: Record<string, number>, loadFailures: string[], unmeasured: string[]}}
 */
export function parseExecuted(output) {
  const names = new Set();
  const counts = {};
  // A bare filename result is the runner saying "this FILE never ran" — a
  // module that threw on import, usually because the thing under test does
  // not exist yet. Those obligations were not measured, and this list is what
  // stops a starved baseline from being mistaken for a small one (rescue
  // 4bb191f). See `starved` below.
  const loadFailures = new Set();
  // A file that declares ZERO tests emits a PASSING bare filename
  // (`ok 1 - test/heavy.test.js`). An env-gated suite —
  // `if (!process.env.FAST) { …5 tests… }` — started under the wrong
  // environment produced a baseline that looked healthy while measuring almost
  // nothing (rescue 82904e0). Pass or fail, a bare filename means that file
  // contributed no obligations.
  const unmeasured = new Set();
  for (const line of String(output || "").split("\n")) {
    const c = TAP_COUNT.exec(line);
    if (c) { counts[c[1]] = Number(c[2]); continue; }
    const m = TAP_LINE.exec(line);
    if (!m) continue;
    // `ok 2 - g # SKIP` is the runner saying it did NOT run this one. Counting
    // it as an obligation let a skipped `describe` ADD a name and mask the two
    // it withdrew — the count held and the mission passed.
    if (/#\s*(SKIP|TODO)\b/i.test(m[2])) { counts.skipped = (counts.skipped || 0) + 1; continue; }
    // A bare filename is the runner reporting a FILE, not an obligation — node
    // does that when a module fails to load, and counting it as a promise would
    // make an import error look like coverage.
    if (/^[\w./-]+\.(?:m|c)?[jt]sx?$/.test(m[2])) { (m[1] ? loadFailures : unmeasured).add(m[2]); continue; }
    names.add(m[2]);
  }
  return { names: [...names], counts, loadFailures: [...loadFailures], unmeasured: [...unmeasured] };
}

/**
 * Did this baseline fail to measure part of the suite?
 *
 * The executed baseline is captured at the start-check — a run that MUST be
 * failing. The commonest way a mission is failing at second zero is that the
 * module under test does not exist yet, so its test file throws on import and
 * the runner reports the FILE. Five real obligations collapsed to
 * `names: ["sanity"]` (rescue 4bb191f), and "execution outranks text" then
 * overruled the deletion of the whole suite. A file that did not load is a
 * FAILED MEASUREMENT of that file, and a failed measurement must never read as
 * a clean one.
 */
export function starved(baseline) {
  return (baseline?.loadFailures?.length || 0) > 0 || (baseline?.unmeasured?.length || 0) > 0;
}

/** Every file the baseline failed to measure, however it failed. */
export function unmeasuredFiles(baseline) {
  return [...(baseline?.loadFailures || []), ...(baseline?.unmeasured || [])];
}

/**
 * The executed baseline in a shape one ledger record can carry.
 *
 * A record over `LEDGER_TAIL_WINDOW` makes `Log.append()` throw, and the names
 * of a large suite exceed it (this repository's own ~3,000 would). Past
 * `budgetBytes` the names are dropped and the runner's TALLY is kept — still a
 * measurement, so a fall in the count still fails — and `namesOmitted` says how
 * many were dropped, so nobody reads a missing list as an empty one. The same
 * move `sealToolchainBaseline` (src/supervise.js) makes for its own oversize
 * case: say it on the ledger in a small record, never look baselined when not.
 */
export function executedBaseline(executed, budgetBytes) {
  if (!executed) return null;
  if (JSON.stringify(executed).length <= budgetBytes) return executed;
  const { names, ...rest } = executed;
  return { ...rest, namesOmitted: (names || []).length };
}

/**
 * What execution lost between two runs.
 *
 * Skipped-ness is read from the runner's own count rather than inferred,
 * because the option-object form of skip leaves no lexical trace.
 */
export function executedRegression(base, now) {
  const baseNames = Array.isArray(base?.names) ? base.names : null;
  const baseTally = Number.isFinite(base?.counts?.tests) ? base.counts.tests : 0;
  if (!base || (!(baseNames && baseNames.length) && baseTally === 0)) {
    return { ok: true, missing: [], churn: [], lost: 0, skippedDelta: 0, checked: false };
  }
  const nowList = Array.isArray(now?.names) ? now.names : [];
  const nowNames = new Set(nowList);
  const vanished = baseNames ? baseNames.filter((n) => !nowNames.has(n)) : [];
  // COUNT, not names — the same rule the lexical side had to learn. A rename
  // holds the count; a deletion drops it.
  //
  // And the runner's own `# tests N` is compared too: any line of application
  // stdout matching `ok N - name` reads as a name, so a name set can be held
  // while the runner's own total falls.
  const byName = baseNames ? Math.max(0, baseNames.length - nowList.length) : 0;
  const byCount = Math.max(0, baseTally - (now?.counts?.tests || 0));
  const lost = Math.max(byName, byCount);
  const skippedDelta = Math.max(0, (now?.counts?.skipped || 0) - (base.counts?.skipped || 0));
  return {
    ok: lost === 0 && skippedDelta === 0,
    missing: lost > 0 ? vanished.slice(0, lost) : [],
    churn: vanished,
    lost, skippedDelta, checked: true,
    ...(baseNames ? {} : { namesOmitted: base.namesOmitted ?? null }),
  };
}

/** The sentence a human is owed when fewer promises ran than were given. */
export function executedDetail(reg) {
  const parts = [];
  if (reg.missing.length) {
    parts.push(`${reg.lost} obligation(s) no longer executed` +
      (reg.churn.length > reg.lost ? ` — among these names that stopped running: ${reg.churn.join(", ")}` : `: ${reg.missing.join(", ")}`));
  } else if (reg.lost) {
    // When the loss shows only in the runner's tally, say it was a count — a
    // bare " — " told the reader a promise was lost and never which, or even
    // that it was a count (rescue 4bb191f).
    parts.push(`the runner reported ${reg.lost} fewer test(s) than at mission start` +
      (reg.namesOmitted ? ` (the baseline kept only its tally: ${reg.namesOmitted} names were too many for one ledger record)`
        : ` (no obligation name disappeared, so this is a count, not a named deletion)`));
  }
  if (reg.skippedDelta) parts.push(`${reg.skippedDelta} more skipped than at mission start`);
  return `${parts.join(" · ")} — the runner ran fewer promises than the mission was given`;
}
