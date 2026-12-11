#!/usr/bin/env node
/**
 * THE PROGRAM A TYPED DONE-WHEN RUNS. Two verifiers, in node, no shell.
 *
 *   node typed-verifier.js path-exists <path>
 *   node typed-verifier.js grep-q <path> <pattern>
 *   node typed-verifier.js department <department> <path> --base=<commit>
 *
 * The last argument of a department bar is the one the wire never supplies:
 * the commit the mission started from, which `resolveClaimedDoneWhen` reads
 * from the repository and appends. The grade is the travelling grader's
 * checks plus morning's own (lib/department-substance.js), several of which
 * are answered against that commit — so a department argv without it is
 * refused, never graded as if those checks were not there.
 *
 * `stwin`'s verifier spawns this as argv in a clean `git worktree` of HEAD,
 * with that worktree as `cwd`. The exit code is the verdict, exactly as for
 * `npm test`: 0 is PASS, 1 is FAIL. 2 is a refusal — the arguments were not
 * ones `done-when.js` would have written, or the path resolves (through a
 * symlink) to somewhere outside the checkout — and a refusal is never PASS.
 *
 * The arguments are re-validated here with the SAME functions that validated
 * them at the network boundary (`validateTypedDoneWhen`): the contract file
 * sits on disk between the two, and a check that trusts the file would be a
 * check that stopped existing the day something else wrote that file.
 *
 * One line is printed either way, naming what was measured. It never prints
 * file content: `grep-q` reports HOW MANY lines matched, not which. The one
 * exception is `department`, which also prints each failing check's reason —
 * those quote numbers and paths from the deliverable (the employee's own
 * document), never the lines of a source it cites.
 */
import { realpathSync, readFileSync, statSync, rmSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { validateTypedDoneWhen, TYPED_VERIFIERS, DEPARTMENT_BASE_FLAG, COMMIT_ID } from "./done-when.js";
import { gradeDepartmentDeliverable } from "./department/department-grade.js";
import { substanceChecks, substanceCheckIds, sourcesView, SUBSTANCE_NOT_MEASURED } from "./department-substance.js";
import { git } from "./git.js";

/**
 * Where `path` really points, or why it may not be graded.
 * @returns {{real: string}|{missing: string}|{refused: string}}
 */
function contained(cwd, path) {
  let root;
  try { root = realpathSync(cwd); } catch (err) { return { refused: `cannot resolve the checkout ${cwd}: ${err.message}` }; }
  const abs = resolve(root, path);
  let real;
  try {
    real = realpathSync(abs);
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return { missing: abs };
    return { refused: `cannot resolve ${path}: ${err.message}` };
  }
  if (real !== root && !real.startsWith(root + sep)) {
    return { refused: `${path} resolves to ${real}, outside the checkout — a link that leaves the repository is not graded` };
  }
  return { real };
}

/**
 * A department grade as this program's exit code and line.
 *
 * Exit 0 only for a grade that says ok AND carries at least one check AND has
 * none failing — each condition on its own. The first version decided from
 * the failing checks alone, so a grade with no checks (which is what a
 * refusal carries) had nothing failing, and one deleted line would have made
 * a refusal a PASS. A refusal is exit 2; anything else that is not a PASS is
 * exit 1 (rule 11: no shape of grade stops being a check).
 *
 * @param {{ok?: boolean, refused?: string, missing?: boolean, checks?: {id: string, ok: boolean, detail: string}[], notMeasured?: readonly string[]}} g
 * @returns {{exit: 0|1|2, line: string}}
 */
export function departmentVerdict(g, department, path) {
  if (!g || typeof g !== "object") return { exit: 2, line: "refused: the department grader returned no grade" };
  if (g.refused) return { exit: 2, line: `refused: ${g.refused}` };
  if (g.missing) return { exit: 1, line: `department: no ${department} deliverable at ${path}` };
  const checks = Array.isArray(g.checks) ? g.checks : [];
  const failed = checks.filter((c) => !c || c.ok !== true);
  if (g.ok === true && checks.length > 0 && failed.length === 0) {
    const notMeasured = `NOT_MEASURED: ${(g.notMeasured || []).join("; ")}`;
    return { exit: 0, line: `department: ${path} meets the ${department} rules — ${checks.length} checks\n${notMeasured}` };
  }
  if (!failed.length) {
    return { exit: 1, line: `not ok 1 - department: the grade for ${path} is not a PASS (ok=${g.ok}, ${checks.length} checks) — nothing is graded PASS without checks behind it` };
  }
  return {
    exit: 1,
    line: failed.map((c, i) => `not ok ${i + 1} - ${c?.id}: ${String(c?.detail ?? "").replace(/\s*\n\s*/g, " ")}`).join("\n")
      + `\ndepartment: ${path} fails ${failed.length} of ${checks.length} ${department} checks`,
  };
}

/**
 * The department bar: the travelling grader's checks, then morning's own
 * (`lib/department-substance.js`), in one grade. Both halves need `base`, the
 * commit the mission started from, which the contract's argv carries
 * (`--base=<commit>`, written by `resolveClaimedDoneWhen`). Without it, a file
 * the mission wrote would count as a source — so a department bar with no
 * base, or one this checkout does not hold, is REFUSED, never graded as if
 * the check were not there (rule 11). So is a grade in which morning's
 * checks threw (a git failure, or a base object that does not hash to its
 * id — see "READING THE BASE COMMIT TRUSTWORTHILY") or did not each
 * answer a verdict for every id `substanceCheckIds` says is due. `substance`
 * exists so a test can watch those refusals happen; production passes none.
 *
 * The travelling grader itself is given the base commit too, as `sources`: a
 * directory of the repository as it was then (sourcesView), in which every
 * citation is resolved — so a figure cited to a file the mission wrote fails
 * the grader's own numbers-cite check, in sessiontwin's code, not only
 * morning's sources-predate-the-mission (H3, 2026-10-24).
 */
export function departmentGrade(department, path, cwd, base, { substance = substanceChecks } = {}) {
  if (base === null || base === undefined || base === "") {
    return { refused: `a department bar is graded against the commit its mission started from, and this one carries none (${DEPARTMENT_BASE_FLAG}<commit>) — without it a file the mission wrote would count as a source; re-queue the mission so its contract is written again` };
  }
  if (typeof base !== "string" || !COMMIT_ID.test(base)) {
    return { refused: `${JSON.stringify(String(base).slice(0, 80))} is not a full commit id` };
  }
  try {
    git(cwd, ["cat-file", "-e", `${base}^{commit}`], { stdio: ["ignore", "ignore", "ignore"], timeout: 30_000 });
  } catch {
    return { refused: `the base commit ${base.slice(0, 12)} is not a commit of this checkout's repository, so what the mission wrote cannot be told from what it found` };
  }
  let view;
  try {
    view = sourcesView(cwd, base, path);
  } catch (err) {
    return { refused: `the repository at the base commit ${base.slice(0, 12)} could not be read (${String(err?.message || err).split("\n")[0].slice(0, 200)}) — with no sources, nothing it cites can be checked, so it is not graded` };
  }
  let full;
  let extra;
  try {
    full = gradeDepartmentDeliverable({ department, path, root: cwd, sources: view });
    if (full.refused || full.missing || !Array.isArray(full.checks)) return full;
    try {
      extra = substance({ department, path, root: cwd, base, full, view });
    } catch (err) {
      return { refused: `morning's substance checks could not run (${String(err?.message || err).split("\n")[0].slice(0, 200)}) — a check that did not run is not a PASS` };
    }
  } finally { rmSync(view, { recursive: true, force: true }); }
  // Every check morning owes this department ran and answered a boolean; a
  // check that is missing is a refusal, never a PASS by its absence (rule 11).
  const due = substanceCheckIds(department);
  const ran = Array.isArray(extra) ? extra.filter((c) => c && typeof c.ok === "boolean").map((c) => c.id) : [];
  const absent = due.filter((id) => !ran.includes(id));
  if (absent.length) {
    return { refused: `morning's substance checks did not all run (${absent.join(", ")} gave no verdict) — a check that did not run is not a PASS` };
  }
  return {
    ok: full.ok === true && extra.every((c) => c.ok === true),
    checks: [...full.checks, ...extra],
    notMeasured: [...(full.notMeasured || []), ...SUBSTANCE_NOT_MEASURED],
  };
}

/**
 * @param {{verifier: string, path: string, pattern?: string}} typed
 * @param {string} cwd  the clean checkout
 * @returns {{exit: 0|1|2, line: string}}
 */
export function runTyped(typed, cwd = process.cwd(), { base = null } = {}) {
  const v = validateTypedDoneWhen(typed);
  if (!v.ok) return { exit: 2, line: `refused: ${v.reason}` };
  const { verifier, path, pattern } = v.typed;
  // `repo-tests` has no path and is never run by this program: stwin's verifier
  // grades it as the repository's own `npm test` beside a test-file guard
  // (`resolveRepoTestsBar` in done-when.js). Reaching here means a contract
  // this machine did not write — refused, never PASS.
  if (verifier === "repo-tests") {
    return { exit: 2, line: "refused: repo-tests is graded by stwin's verifier as the repository's own test command beside a test-file guard, not by this program" };
  }
  const where = contained(cwd, path);
  if (where.refused) return { exit: 2, line: `refused: ${where.refused}` };

  if (verifier === "department") {
    /* A non-engineering deliverable, graded against THIS checkout only —
     * `lib/department/` is sessiontwin's `src/lib/department-grade.js` and the
     * two role modules it imports, byte for byte. Every failing check is
     * printed with its reason, one TAP `not ok` line each, because that is
     * the shape stwin's `failureLine` lifts into a FAIL's detail (the first
     * two, and how many more) and the repair loop hands that to the employee:
     * "FAIL" alone tells it nothing to fix. */
    return departmentVerdict(departmentGrade(v.typed.department, path, cwd, base), v.typed.department, path);
  }

  if (verifier === "path-exists") {
    if (where.missing) return { exit: 1, line: `path-exists: ${path} does not exist` };
    return { exit: 0, line: `path-exists: ${path} exists` };
  }

  if (verifier === "grep-q") {
    if (where.missing) return { exit: 1, line: `grep-q: ${path} does not exist` };
    let st;
    try { st = statSync(where.real); } catch (err) { return { exit: 2, line: `refused: cannot stat ${path}: ${err.message}` }; }
    if (!st.isFile()) return { exit: 1, line: `grep-q: ${path} is not a file` };
    let body;
    try { body = readFileSync(where.real, "utf8"); } catch (err) { return { exit: 2, line: `refused: cannot read ${path}: ${err.message}` }; }
    const hits = body.split("\n").filter((line) => line.includes(pattern)).length;
    return hits > 0
      ? { exit: 0, line: `grep-q: ${hits} line${hits === 1 ? "" : "s"} of ${path} contain the pattern` }
      : { exit: 1, line: `grep-q: no line of ${path} contains the pattern` };
  }

  // Unreachable while `validateTypedDoneWhen` and `TYPED_VERIFIERS` agree; said
  // rather than assumed, so a verifier added to the table without a branch
  // here refuses instead of passing (rule 11).
  return { exit: 2, line: `refused: no implementation for ${verifier}` };
}

function main(argv) {
  /* argv is `<verifier> <params...>` in the order TYPED_VERIFIERS declares —
   * the order `typedDoneWhenArgv` writes them — so a verifier whose first
   * parameter is not a path is read correctly. Arguments beyond the declared
   * ones are kept, so the validator refuses them instead of this parser
   * dropping them. */
  const [verifier, ...rest] = argv;
  const spec = Object.prototype.hasOwnProperty.call(TYPED_VERIFIERS, verifier) ? TYPED_VERIFIERS[verifier] : null;
  const names = spec ? [...spec.params] : ["path", "pattern"];
  // A department bar's base is the one argument the wire never supplies: the
  // machine appended it, last, when it resolved the bar. Taken only from the
  // position after the declared parameters, so it cannot stand in for one.
  let base = null;
  if (verifier === "department" && rest.length === names.length + 1 && String(rest[rest.length - 1]).startsWith(DEPARTMENT_BASE_FLAG)) {
    base = String(rest.pop()).slice(DEPARTMENT_BASE_FLAG.length);
  }
  const typed = { verifier };
  rest.forEach((value, i) => { typed[names[i] ?? `extra${i}`] = value; });
  const r = runTyped(typed, process.cwd(), { base });
  (r.exit === 0 ? process.stdout : process.stderr).write(`${r.line}\n`);
  process.exit(r.exit);
}

/**
 * Whether node was asked to run THIS file. Compared as real paths: node
 * realpaths the main module, so `import.meta.url` names the real file while
 * `argv[1]` may name it through a symlinked directory; and `URL#pathname` is
 * percent-encoded, so a checkout with a space ("my project dir") never
 * matched. Either mismatch skipped main() and the process exited 0 having
 * checked nothing — a PASS for every typed done-when (F66).
 */
function isEntryPoint() {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return realpathSync(process.argv[1]) === realpathSync(self);
  } catch {
    return resolve(process.argv[1]) === resolve(self);
  }
}

if (isEntryPoint()) {
  main(process.argv.slice(2));
}
