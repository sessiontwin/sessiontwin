#!/usr/bin/env node
/**
 * Take a department's standing delivery off the desk, so the department can be
 * employed again.
 *
 * THE PROBLEM THIS EXISTS FOR. A document department is dispatchable exactly
 * while its done-when is FALSE, and its done-when is FALSE exactly while its one
 * declared artifact is absent. `stwin start` refuses a contract that is already
 * satisfied - `contractSatisfiedAlready` runs the done-when in a clean checkout of
 * HEAD BEFORE any participant exists (stwin/bin/stwin.js:692-712, :829-835). So the
 * first delivery, left sitting in the graded slot, makes the department
 * permanently un-dispatchable. Marketing could be employed once, ever.
 *
 * THE REFRAME. `docs/marketing/LAUNCH-NOTE.md` is not a document. It is a DESK.
 * A desk is empty at rest; a filing cabinet is not. Retirement moves the delivery
 * from the desk to the cabinet and returns the world to the state the FIRST
 * dispatch found, which is the only state a second dispatch can start from.
 *
 * WHY THIS IS A COMMAND AND NOT A STEP INSIDE THE MISSION. Because that step would
 * be unreachable code. If the artifact is at HEAD when `stwin start` is called, the
 * preflight passes and start dies with "this contract is already satisfied"; the
 * employee is never launched, so it never reaches an archiving step it was supposed
 * to run. Retirement has to happen BEFORE dispatch, by the operator.
 *
 * AND WHY THAT PLACEMENT IS ALSO WHAT KEEPS THE LOCK HONEST. `no_changes_under`
 * diffs `baseRev..HEAD`, and `baseRev` is taken at `stwin start`
 * (stwin/bin/stwin.js:808). A retirement that commits BEFORE start is at or below
 * baseRev, so it is outside the window and does not trip the invariant. The same
 * move made by the employee, mid-mission, lands inside the window and FAILS it.
 * Same command, same paths - the operator's is invisible, the employee's is caught.
 *
 * WHAT IT WILL NOT DO.
 *   - It takes no `--artifact` and no `--path`. The department id is the only thing
 *     that can name a file, derived through the same frozen ROLES map and the same
 *     expression `bin/generate-department.js` derives the artifact path from. There
 *     is no input to repoint.
 *   - It does not file a document that has not passed. A note that never went green
 *     was never a delivery, and filing it would launder a failed mission into the
 *     cabinet as though it shipped. `--abandon` files it on a separate shelf, marked
 *     ABANDONED, and see the WARNING on that flag below.
 *   - It never records a verdict it did not observe. A grader that could not be RUN
 *     yields UNMEASURABLE and a refusal, not a PASS - the posture `checkW3` already
 *     takes at src/lib/writer-standard.js:170-172.
 *
 * IT IS IDEMPOTENT, ON PURPOSE. Run against a department whose desk is already
 * clear it prints "already at rest", writes nothing, and exits 0. The first
 * dispatch and the tenth take the identical command, so an operator never has to
 * know which one this is - and the day the dispatch wire carries a department id,
 * this can be put on it unconditionally.
 *
 * WHAT IT DOES NOT MEASURE. Whether the retired document was new work. The
 * duplicate floor below refuses a byte-identical copy after whitespace
 * normalisation and nothing more; one changed word walks past it. Originality is
 * NOT_MEASURED here, and no output of this tool may be read as saying otherwise.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { ROLES, KNOWN_DEPARTMENTS } from "../src/lib/department-standard.js";
import { resolveRunner, resolveDocsTree, resolveTestTree, RETIRE_TOOL }
  from "./generate-department.js";

const refuse = (code, why, remedy) => ({ ok: false, refusal: { code, why, do: remedy } });

/** The two shelves. An unaccepted draft and a delivery are different facts. */
const REJECTED_SHELF = "rejected";

/* -- git, read-only -------------------------------------------------------- */

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function gitQuiet(root, args) {
  try { return { ok: true, out: git(root, args) }; }
  catch (e) { return { ok: false, err: String(e.stderr || e.message).trim() }; }
}

/** True when the path is in the COMMITTED tree. Never the working tree. */
function existsAtHead(root, rel) {
  const r = gitQuiet(root, ["cat-file", "-e", `HEAD:${rel}`]);
  return r.ok;
}

/* -- the verdict ----------------------------------------------------------- */

/**
 * Three outcomes, not two.
 *
 * Rule 11 on this function itself: a grader that could not be RUN must never be
 * read as a grader that PASSED. `node --test` on a missing file exits 1, which is
 * a measured FAIL; a spawn that never produced an exit status at all is not a
 * measurement of anything, and the only honest thing to write in a ledger for it
 * is that nothing was measured.
 */
export function classifyVerdict(spawned) {
  if (!spawned || spawned.error) return "UNMEASURABLE";
  if (typeof spawned.status !== "number") return "UNMEASURABLE";
  return spawned.status === 0 ? "PASS" : "FAIL";
}

/**
 * Run the done-when against a CLEAN CHECKOUT OF HEAD, the way the verifier does
 * (`cleanCheckout`, stwin/src/verify.js:139-143, called for every predicate at
 * :2930). Grading the working tree instead would let an uncommitted edit decide
 * what gets filed as a delivery, and the ledger would then assert a verdict that
 * no dispatch would ever reproduce.
 */
export function gradeAtHead(root, doneWhen) {
  const tmp = mkdtempSync(join(tmpdir(), "retire-grade-"));
  const checkout = join(tmp, "head");
  const added = gitQuiet(root, ["worktree", "add", "--detach", checkout, "HEAD"]);
  if (!added.ok) return { verdict: "UNMEASURABLE", detail: `could not check out HEAD: ${added.err}` };
  try {
    /*
     * The environment scrub is NOT a nicety, and the round-trip suite carries the
     * measurement: a `node --test` spawned from inside a `node --test` inherits
     * NODE_TEST_CONTEXT=child-v8, prints nothing and EXITS 0 WITH FAILING TESTS.
     * Without this, a failed document would be graded PASS and filed as a delivery.
     */
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_OPTIONS;
    const parts = String(doneWhen).trim().split(/\s+/);
    const cmd = parts[0] === "node" ? process.execPath : parts[0];
    const spawned = spawnSync(cmd, parts.slice(1), { cwd: checkout, encoding: "utf8", env });
    return {
      verdict: classifyVerdict(spawned),
      detail: spawned.error ? String(spawned.error.message) : `exit ${spawned.status}`,
      stdout: spawned.stdout ?? "",
    };
  } finally {
    gitQuiet(root, ["worktree", "remove", "--force", checkout]);
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

/* -- the duplicate floor --------------------------------------------------- */

/**
 * Whitespace-normalised content, hashed. This is a FLOOR and nothing more: it
 * refuses filing the same bytes twice. It says nothing about paraphrase, and
 * calling it an originality check would be a claim of exactly the kind the banned
 * lists exist to refuse.
 */
export function contentDigest(text) {
  const normalised = String(text)
    .replace(/\r\n?/g, "\n")
    .split("\n").map((l) => l.replace(/\s+$/, "")).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return createHash("sha256").update(normalised, "utf8").digest("hex");
}

/* -- the derivation -------------------------------------------------------- */

/**
 * Every path this tool touches, from the department id and nothing else. The
 * artifact expression is character-for-character the one at
 * bin/generate-department.js: two derivations of the same path drift, and the day
 * they do the retirement moves a file the grader is not looking at.
 */
export function retirementBindings(repoRoot, departmentId) {
  const role = ROLES[departmentId];
  if (!role) {
    return refuse("UNKNOWN_DEPARTMENT",
      `no role knowledge exists for "${departmentId}", so this tool cannot know which single path that department's desk is.`,
      `Pick one of: ${KNOWN_DEPARTMENTS.join(", ")}.`);
  }
  let root;
  try {
    root = git(repoRoot, ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    return refuse("NOT_A_GIT_REPO",
      `${repoRoot} is not inside a git repository. Retirement grades a clean checkout of HEAD and commits a move; with no git there is neither a HEAD to grade nor a commit to make, and an uncommitted move is invisible to every dispatch.`,
      "Run `git init` in the repository and commit, then retire again.");
  }

  const runnerFound = resolveRunner(root);
  if (!runnerFound.ok) return runnerFound;
  const docsFound = resolveDocsTree(root);
  if (!docsFound.ok) return docsFound;
  const testFound = resolveTestTree(root);
  if (!testFound.ok) return testFound;

  const { runner } = runnerFound;
  const docsDir = docsFound.docsDir;
  const testDir = testFound.testDir;

  const artifactRel = `${docsDir}/${departmentId}/${role.artifactName}`;
  const graderRel = `${testDir}/${role.graderSlug}${runner.suffix}`;
  return {
    ok: true,
    bindings: {
      root, departmentId, role: role.id,
      artifactRel, graderRel,
      contractRel: `${docsDir}/${departmentId}/contract.json`,
      archiveRel: `${docsDir}/${departmentId}/archive/`,
      ledgerRel: `${docsDir}/${departmentId}/archive/LEDGER.md`,
      doneWhen: runner.one(graderRel),
      artifactName: role.artifactName,
    },
  };
}

/* -- the ledger ------------------------------------------------------------ */

const LEDGER_HEADER = (dept, artifactName) => `# ${dept.toUpperCase()} - RETIREMENT LEDGER

One line per delivery taken off the desk at \`${artifactName}\` so this department
could be dispatched again. Written by \`${RETIRE_TOOL}\`, never by hand and never
by an employee: this directory is a locked path in the department's contract.

VERDICT AT RETIREMENT is what the department's own done-when returned, in a clean
checkout of HEAD, at the moment of filing. PASS means it was observed to pass.
ABANDONED means it did not, and was filed anyway by an operator who passed
\`--abandon\`. There is no third word, and neither one is ever written for a
grader that could not be run.

WHAT THIS LEDGER DOES NOT SAY: that any two of these documents are different work.
Filing refuses a byte-identical copy and nothing more. Originality is NOT_MEASURED.

| date | filed as | verdict at retirement | introduced by |
|---|---|---|---|
`;

/* -- the command ----------------------------------------------------------- */

/**
 * Retire, or refuse, or report that the desk is already clear.
 *
 * Returns `{ok:true, retired:false}` when there was nothing to do - that is the
 * idempotent path and it writes nothing at all.
 */
export function retire(repoRoot, departmentId, opts = {}) {
  const derived = retirementBindings(repoRoot, departmentId);
  if (!derived.ok) return derived;
  const b = derived.bindings;
  const { root } = b;
  const date = opts.date ?? new Date().toISOString().slice(0, 10);

  const atHead = existsAtHead(root, b.artifactRel);
  const inWorktree = existsSync(join(root, b.artifactRel));

  if (!atHead && !inWorktree) {
    return { ok: true, retired: false, reason: "AT_REST", bindings: b,
      message: `${b.artifactRel} is absent at HEAD. The desk is already clear, so ${departmentId} is dispatchable. Nothing was written.` };
  }
  if (!atHead && inWorktree) {
    return refuse("ARTIFACT_NOT_COMMITTED",
      `${b.artifactRel} exists in the working tree but not at HEAD. Every grader in this system reads a clean checkout of HEAD, so this file has never been delivered and there is no verdict to file it under.`,
      `Commit ${b.artifactRel} if it is the delivery, or delete it if it is a draft - then retire again.`);
  }
  const dirty = gitQuiet(root, ["diff", "--name-only", "HEAD", "--", b.artifactRel]);
  if (dirty.ok && dirty.out.trim()) {
    return refuse("ARTIFACT_MODIFIED_IN_WORKTREE",
      `${b.artifactRel} differs between HEAD and the working tree. The verdict below is measured against HEAD, so filing the working-tree bytes would record a verdict about a document that was never graded.`,
      `Commit or discard the change to ${b.artifactRel}, then retire again.`);
  }

  /* The done-when this tool grades with is DERIVED, never read out of a file the
   * employee can edit. The committed contract is cross-checked against it and a
   * disagreement is refused rather than silently resolved either way. */
  let contractDoneWhen = "NOT_MEASURED";
  if (existsAtHead(root, b.contractRel)) {
    const shown = gitQuiet(root, ["show", `HEAD:${b.contractRel}`]);
    if (shown.ok) {
      try {
        const run = JSON.parse(shown.out).outcomes?.[0]?.run;
        contractDoneWhen = run ?? "NOT_MEASURED";
        if (run && run !== b.doneWhen) {
          return refuse("CONTRACT_DONE_WHEN_DRIFTED",
            `${b.contractRel} at HEAD names the done-when \`${run}\`, but this department's role knowledge derives \`${b.doneWhen}\`. Grading with one and dispatching with the other means the verdict filed in the ledger is not the verdict that decides a mission.`,
            `Bring ${b.contractRel} back into agreement with src/lib/department-standard.js, or regenerate the department deliberately.`);
        }
      } catch { contractDoneWhen = "UNMEASURABLE"; }
    }
  }

  const graded = gradeAtHead(root, b.doneWhen);
  if (graded.verdict === "UNMEASURABLE") {
    return refuse("VERDICT_UNMEASURABLE",
      `the department's own done-when (\`${b.doneWhen}\`) could not be run against a clean checkout of HEAD: ${graded.detail}. A verdict that was not observed must not be written into a ledger, and a document filed with no verdict is a filing cabinet asserting something nothing checked.`,
      "Make the done-when runnable at HEAD, then retire again.");
  }
  const abandon = opts.abandon === true;
  if (graded.verdict === "FAIL" && !abandon) {
    return refuse("STANDING_ARTIFACT_NOT_ACCEPTED",
      `${b.artifactRel} is on the desk but its own done-when is RED at HEAD (${graded.detail}). A document that never passed was never a delivery, and filing it as one would launder a failed mission into the archive as though it shipped.`,
      `Finish or fix the document so \`${b.doneWhen}\` passes and retire it as a delivery - or, deliberately, retire it with --abandon to file it as an abandoned draft on a separate shelf.`);
  }
  const verdict = graded.verdict === "PASS" ? "PASS" : "ABANDONED";

  /* Sequence from the COMMITTED tree, not the filesystem: a plant in the archive
   * that nobody committed must not move the next number, and a plant that WAS
   * committed had to pass a human on the way in. */
  const listed = gitQuiet(root, ["ls-tree", "-r", "--name-only", "HEAD", "--", b.archiveRel]);
  const archived = listed.ok
    ? listed.out.split("\n").map((l) => l.trim()).filter((l) => l && l !== b.ledgerRel)
    : [];
  const seq = String(archived.length + 1).padStart(3, "0");

  /* The floor. Refuses the same bytes twice; refuses nothing else. */
  const standing = readFileSync(join(root, b.artifactRel), "utf8");
  const digest = contentDigest(standing);
  for (const rel of archived) {
    const prior = gitQuiet(root, ["show", `HEAD:${rel}`]);
    if (prior.ok && contentDigest(prior.out) === digest) {
      return refuse("DUPLICATE_OF_ARCHIVED",
        `${b.artifactRel} is byte-identical (after whitespace normalisation) to ${rel}, which this department already filed. Filing it again would put the same document in the cabinet twice and let a mission that copied its own back catalogue read as a second delivery.`,
        `Write a document that is not a copy of ${rel}, then retire again. Note that this refuses a COPY only - a paraphrase is NOT_MEASURED and would pass.`);
    }
  }

  const shelf = verdict === "PASS" ? b.archiveRel : `${b.archiveRel}${REJECTED_SHELF}/`;
  const filedRel = `${shelf}${date}-${seq}-${b.artifactName}`;
  const introducedBy = (() => {
    const r = gitQuiet(root, ["log", "--diff-filter=A", "-1", "--format=%H", "--", b.artifactRel]);
    const sha = r.ok ? r.out.trim() : "";
    return sha || "UNKNOWN";
  })();

  mkdirSync(join(root, shelf), { recursive: true });
  const moved = gitQuiet(root, ["mv", b.artifactRel, filedRel]);
  if (!moved.ok) {
    return refuse("MOVE_FAILED",
      `git could not move ${b.artifactRel} to ${filedRel}: ${moved.err}`,
      "Resolve the git error and retire again. Nothing was committed.");
  }

  const ledgerAbs = join(root, b.ledgerRel);
  const ledgerExisted = existsSync(ledgerAbs);
  const ledgerBefore = ledgerExisted ? readFileSync(ledgerAbs, "utf8") : null;
  const head = ledgerExisted ? readFileSync(ledgerAbs, "utf8") : LEDGER_HEADER(departmentId, b.artifactName);
  const line = `| ${date} | ${filedRel} | ${verdict} | ${introducedBy} |\n`;
  mkdirSync(dirname(ledgerAbs), { recursive: true });
  writeFileSync(ledgerAbs, head + line);

  const message =
    `${departmentId} retires ${b.artifactName} so the department can be dispatched again\n\n` +
    `Verdict at retirement: ${verdict}, measured by \`${b.doneWhen}\` in a clean\n` +
    `checkout of HEAD. Filed as ${filedRel}.\n\n` +
    `The desk is empty again, which is the state \`stwin start\`'s preflight must\n` +
    `find for this department to be dispatchable. Whether the next document is new\n` +
    `work is NOT_MEASURED.\n`;

  /*
   * Staged and committed BY EXACT PATH. Never `git add -A`: this repository is
   * routinely shared by more than one session, and a retirement that sweeps up
   * somebody else's working tree is a worse defect than the one it fixes. The
   * pathspec on `commit` is what makes that true - it takes these three paths and
   * leaves anything else in the index alone.
   *
   * Only the paths that still EXIST are added: `git mv` has already staged the
   * removal of the old one, and `git add` on a path git just moved away fails
   * with "did not match any files". Measured, on the first run of this file.
   */
  const paths = [b.artifactRel, filedRel, b.ledgerRel];
  const staged = gitQuiet(root, ["add", "--", filedRel, b.ledgerRel]);
  const committed = staged.ok ? gitQuiet(root, ["commit", "-q", "-m", message, "--", ...paths]) : staged;
  if (!committed.ok) {
    /* Unwind. A refusal that already moved the file has done the damage it is
     * reporting, and left the department neither delivered nor dispatchable. */
    gitQuiet(root, ["mv", filedRel, b.artifactRel]);
    if (ledgerBefore === null) { try { rmSync(ledgerAbs, { force: true }); } catch { /* best effort */ } }
    else writeFileSync(ledgerAbs, ledgerBefore);
    gitQuiet(root, ["reset", "-q", "HEAD", "--", ...paths]);
    return refuse("COMMIT_FAILED",
      `the move was made but could not be committed: ${committed.err}. An uncommitted move is invisible to every grader in this system, so the department would still be un-dispatchable with no red anywhere saying why. The move has been undone.`,
      "Resolve the git error (an unset user.email is the usual one), then retire again.");
  }

  return {
    ok: true, retired: true, bindings: b,
    filedRel, verdict, seq, date, introducedBy, contractDoneWhen,
    commit: gitQuiet(root, ["rev-parse", "HEAD"]).out.trim(),
    message: `${b.artifactRel} filed as ${filedRel} (${verdict}). The desk is clear.`,
  };
}

/* -- CLI ------------------------------------------------------------------- */

export function main(argv) {
  const args = argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(`--${name}`);
    return i === -1 ? undefined : args[i + 1];
  };
  const departmentId = flag("department");
  const repoRoot = flag("repo") ?? process.cwd();
  if (!departmentId) {
    process.stderr.write(
      `usage: retire-artifact.js --repo <root> --department <${KNOWN_DEPARTMENTS.join("|")}> [--abandon]\n\n` +
      `  Files the department's standing delivery under <docs>/<dept>/archive/ and commits\n` +
      `  the move, so its done-when is FALSE again and the department can be dispatched.\n` +
      `  Safe to run when the desk is already clear: it writes nothing and exits 0.\n\n` +
      `  --abandon  file a document whose done-when is RED, on a separate shelf, marked\n` +
      `             ABANDONED. An OPERATOR-only escape hatch. It must never be put on an\n` +
      `             automated dispatch wire: a machine that can run it can discard its\n` +
      `             own failures.\n`);
    return 2;
  }
  const result = retire(repoRoot, departmentId, { abandon: args.includes("--abandon"), date: flag("date") });
  if (!result.ok) {
    const { code, why, do: remedy } = result.refusal;
    process.stderr.write(`REFUSED ${code}\n\n  ${why}\n\n  DO: ${remedy}\n`);
    return 1;
  }
  if (!result.retired) {
    process.stdout.write(`${result.message}\n`);
    return 0;
  }
  process.stdout.write(
    `retired the ${departmentId} department's standing delivery\n\n` +
    `  - ${result.bindings.artifactRel}\n` +
    `  + ${result.filedRel}\n` +
    `  + ${result.bindings.ledgerRel} (one line)\n\n` +
    `  verdict at retirement: ${result.verdict}, measured by \`${result.bindings.doneWhen}\` at HEAD\n` +
    `  introduced by: ${result.introducedBy}\n` +
    `  committed: ${result.commit}\n\n` +
    `  ${departmentId} is dispatchable again: its done-when is FALSE, because the desk is empty.\n` +
    `  Whether the next document is new work is NOT_MEASURED.\n`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv));
}
