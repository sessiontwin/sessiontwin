#!/usr/bin/env node
/**
 * Emit a document department into a repository that has never had one.
 *
 * WHAT A DEPARTMENT IS, mechanically: a brief (what to write), a contract (what
 * "finished" means, as a command), and a grader (the command). Marketing,
 * content and sales were hand-written into this repository and differ in the
 * brief, not in the machinery. `src/lib/department-standard.js` holds the
 * machinery once; this file binds it to a repository.
 *
 * THE EIGHT BINDINGS, and where each comes from. Nothing here is asked for.
 *
 *   artifact path        <docs root>/<dept>/<role's artifact name>
 *   grader path          <test dir>/<role's slug><test suffix>
 *   fixture paths        <test dir>/fixtures/<dept>-{compliant-sample,non-compliant}.md
 *   absence probe        <docs root>/<dept>/THIS-WAS-NEVER-WRITTEN.md
 *   byte ceiling         4000, and the document that owns the number IF it exists here
 *   done-when command    the repo's own runner, narrowed to one file
 *   module specifier     computed from how deep the test directory sits
 *   example command      an npm script the target actually defines
 *
 * WHAT IT REFUSES, and why each refusal is not a nicety. A mechanism that cannot
 * fail licenses the thing it guards, so each of these returns a refusal with a
 * remedy instead of a plausible guess:
 *
 *   NOT_A_GIT_REPO           W3 resolves every path a document names against the
 *                            git index. With no index, every citation reports as
 *                            unmeasurable and the grader can never go green.
 *   NO_PACKAGE_JSON          nothing to read a runner or a script out of.
 *   NO_TEST_SCRIPT           a done-when has nowhere to run. A repository with no
 *                            test runner cannot have a document department.
 *   UNRECOGNISED_TEST_RUNNER the runner is outside the closed set below. Guessing
 *                            the single-file invocation would emit a contract whose
 *                            done-when errors instead of failing.
 *   NO_DOCS_TREE             no place to put the artifact that the repository
 *                            already treats as documents.
 *   AMBIGUOUS_DOCS_TREE      more than one candidate; picking is guessing.
 *   NO_TEST_DIRECTORY        same, for tests.
 *   AMBIGUOUS_TEST_DIRECTORY same.
 *   UNKNOWN_DEPARTMENT       no role knowledge. This is what refuses `finance` and
 *                            `operations`: a brief nobody wrote is not a brief.
 *   NO_EXECUTOR              the target's own roster routes this department at an
 *                            `agent://` URI, and this workspace's mission runner
 *                            refuses anything that is not `cli://` before it writes
 *                            anything. A department that cannot be dispatched is
 *                            this repository's named defect class, built at scale.
 *   ARTIFACT_ALREADY_EXISTS  the department's done-when would be TRUE before any
 *                            mission ran, so it is permanently un-dispatchable.
 *                            That is defect `35c9281` - REPAIRED by `290703c`, which
 *                            this file used to cite as the wound - and it will not
 *                            repeat it. It also fires on a department whose last
 *                            DELIVERY is still on the desk; see below.
 *   ALREADY_GENERATED        a brief, contract, grader or fixture is already there.
 *                            Overwriting one is how a live mission loses its grader.
 *   GRADER_NOT_COLLECTED     the emitted grader does not match the repository's own
 *                            test glob, so its own `npm test` would never run it.
 *                            A grader nothing runs is a mechanism never connected.
 *
 * THE DESK IS EMPTY AT REST. The artifact path is a DESK, not a filing cabinet. A
 * department is dispatchable exactly while its desk is clear, because that is when
 * its done-when is FALSE - and `stwin start` refuses a contract that is already
 * satisfied before any participant exists. So the first delivery, left sitting in
 * the graded slot, is what makes a department employed-once. `bin/retire-artifact.js`
 * files the standing delivery under `<docs>/<dept>/archive/` and COMMITS the move,
 * returning the world to the state the first dispatch found. It is not a ninth
 * binding a caller supplies: the archive path is derived from the same department
 * id as the artifact, and the tool takes no `--artifact` and no `--path`.
 *
 * The contract that comes out of here locks that archive, because a corpus of
 * already-passing documents one `git mv` from the graded path is ammunition, and
 * an employee may not restore its own predicate any more than it may edit it.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { ROLES, KNOWN_DEPARTMENTS, renderCompliantSample, renderNonCompliantSample }
  from "../src/lib/department-standard.js";
import { SELECTION_GLOB, SELECTED_FROM } from "./test-here.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The generator's default ceiling, in UTF-8 bytes. */
export const DEFAULT_MAX_ARTIFACT_BYTES = 4000;

/**
 * The document that owns the ceiling in THIS workspace. Cited only where it is
 * present: in a repository that does not carry it, the number is this generator's
 * default and the brief says so rather than citing a file the reader cannot open.
 */
const CEILING_AUTHORITY = "docs/PLAN-EMPLOYEES.md";

/** The command that clears a desk. Locked by every contract in a repo that has it. */
export const RETIRE_TOOL = "bin/retire-artifact.js";

/**
 * The closed set of test runners. Each entry says how to run ONE file, because a
 * contract's done-when names one grader and not the whole suite.
 */
export const TEST_RUNNERS = Object.freeze([
  { id: "node --test", detect: /\bnode\s+--test\b/, one: (f) => `node --test ${f}`, suffix: ".test.js" },
  { id: "vitest", detect: /\bvitest\b/, one: (f) => `npx vitest run ${f}`, suffix: ".test.js" },
  { id: "jest", detect: /\bjest\b/, one: (f) => `npx jest ${f}`, suffix: ".test.js" },
  { id: "mocha", detect: /\bmocha\b/, one: (f) => `npx mocha ${f}`, suffix: ".test.js" },
  { id: "ava", detect: /\bava\b/, one: (f) => `npx ava ${f}`, suffix: ".test.js" },
]);

const DOCS_CANDIDATES = ["docs", "doc", "documentation"];
const TEST_CANDIDATES = ["test", "tests", "__tests__", "spec"];

const refuse = (code, why, remedy) => ({ ok: false, refusal: { code, why, do: remedy } });

function isDir(p) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

/** A shell glob, as the regex that decides whether one path is collected by it. */
export function globMatches(glob, path) {
  const re = new RegExp("^" + glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, " ")
    .replace(/\*/g, "[^/]*")
    .replace(/ /g, "(?:.*/)?") + "$");
  return re.test(path);
}

/**
 * The globs a package test script hands its runner, if it names any.
 *
 * One glob is read as what it stands for: `npm test` here (2026-10-28, B3)
 * runs `node --test` over the directory bin/test-here.mjs rebuilds every run,
 * one link per selected file of SELECTED_FROM. Read literally it collects no
 * grader in test/, and this generator would refuse GRADER_NOT_COLLECTED for a
 * grader `npm test` does run. In any other repository the token never appears.
 */
export function testGlobs(script) {
  return String(script).split(/&&|\|\||;/)
    .flatMap((seg) => seg.trim().split(/\s+/))
    .filter((tok) => tok.includes("*") && tok.includes("/"))
    .map((tok) => (tok === SELECTION_GLOB ? SELECTED_FROM : tok));
}

/**
 * The three derivations `bin/retire-artifact.js` needs too, extracted so there is
 * exactly ONE rule for each.
 *
 * NOT tidying. Retirement has to name the same artifact path the grader names, and
 * has to run the same done-when the contract names. Two copies of "where does this
 * repository keep its documents" drift, and the day they do, the retirement moves
 * a file the grader is not looking at - which reads as a department that was
 * retired and is still un-dispatchable, with nothing red to say why.
 */
export function resolveRunner(root) {
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) {
    return refuse("NO_PACKAGE_JSON",
      `${root} carries no package.json, so there is nothing to read a test runner or a resolvable command out of.`,
      "Add a package.json with a `test` script, then generate again.");
  }
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  } catch (e) {
    return refuse("NO_PACKAGE_JSON",
      `package.json at ${root} does not parse: ${e.message}`,
      "Repair package.json, then generate again.");
  }

  const testScript = pkg.scripts?.test;
  if (!testScript || !String(testScript).trim()) {
    return refuse("NO_TEST_SCRIPT",
      `${root} declares no \`scripts.test\`. A document department's done-when is a command; with no test runner it has nowhere to run, so the department cannot be finished and must not be created.`,
      "Add a `test` script to package.json that runs a suite, then generate again.");
  }
  const runner = TEST_RUNNERS.find((r) => r.detect.test(testScript));
  if (!runner) {
    return refuse("UNRECOGNISED_TEST_RUNNER",
      `\`scripts.test\` is \`${testScript}\`, which names none of the runners this generator knows how to invoke on a single file (${TEST_RUNNERS.map((r) => r.id).join(", ")}). Guessing the single-file form would emit a contract whose done-when errors rather than fails, and an erroring done-when reads as red for the wrong reason.`,
      "Use one of the known runners, or add its single-file invocation to TEST_RUNNERS in bin/generate-department.js.");
  }
  return { ok: true, runner, testScript };
}

export function resolveDocsTree(root) {
  const docsDirs = DOCS_CANDIDATES.filter((d) => isDir(join(root, d)));
  if (docsDirs.length === 0) {
    return refuse("NO_DOCS_TREE",
      `${root} has no documents tree (looked for ${DOCS_CANDIDATES.join(", ")}). A department writes one declared artifact, and inventing a directory the repository does not use is guessing at where its documents live.`,
      `Create one of ${DOCS_CANDIDATES.join(", ")} in the repository, then generate again.`);
  }
  if (docsDirs.length > 1) {
    return refuse("AMBIGUOUS_DOCS_TREE",
      `${root} has more than one documents tree (${docsDirs.join(", ")}), and picking one is guessing.`,
      "Leave exactly one, or extend DOCS_CANDIDATES with an explicit order for this repository.");
  }
  return { ok: true, docsDir: docsDirs[0] };
}

export function resolveTestTree(root) {
  const testDirs = TEST_CANDIDATES.filter((d) => isDir(join(root, d)));
  if (testDirs.length === 0) {
    return refuse("NO_TEST_DIRECTORY",
      `${root} has no test directory (looked for ${TEST_CANDIDATES.join(", ")}), so the grader has nowhere to live where the repository's own runner would find it.`,
      `Create one of ${TEST_CANDIDATES.join(", ")}, then generate again.`);
  }
  if (testDirs.length > 1) {
    return refuse("AMBIGUOUS_TEST_DIRECTORY",
      `${root} has more than one test directory (${testDirs.join(", ")}), and picking one is guessing.`,
      "Leave exactly one, or extend TEST_CANDIDATES with an explicit order for this repository.");
  }
  return { ok: true, testDir: testDirs[0] };
}

/**
 * Derive every binding for one department in one repository, or refuse.
 *
 * @param {string} repoRoot absolute path
 * @param {string} departmentId
 * @param {{executor?: string, maxBytes?: number, date?: string}} [opts]
 */
export function deriveBindings(repoRoot, departmentId, opts = {}) {
  const role = ROLES[departmentId];
  if (!role) {
    return refuse("UNKNOWN_DEPARTMENT",
      `no role knowledge exists for "${departmentId}". A department is a role template plus bindings, and the template is the half a repository cannot supply.`,
      `Pick one of: ${KNOWN_DEPARTMENTS.join(", ")} - or write the role into src/lib/department-standard.js first, with a check and a breaker for every property it grades.`);
  }

  let toplevel;
  try {
    toplevel = execFileSync("git", ["rev-parse", "--show-toplevel"],
      { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return refuse("NOT_A_GIT_REPO",
      `${repoRoot} is not inside a git repository. The writer-standard resolves every path a document names against the git index; with no index W3 reports UNMEASURED for every citation and the grader can never go green.`,
      "Run `git init` in the repository and commit, then generate again.");
  }
  const root = toplevel;

  const runnerFound = resolveRunner(root);
  if (!runnerFound.ok) return runnerFound;
  const { runner, testScript } = runnerFound;

  const docsFound = resolveDocsTree(root);
  if (!docsFound.ok) return docsFound;
  const docsDir = docsFound.docsDir;

  const testFound = resolveTestTree(root);
  if (!testFound.ok) return testFound;
  const testDir = testFound.testDir;

  /* An artifact a mission has not written yet is the point; one already sitting
   * in the output path is defect 35c9281 - the done-when true before dispatch.
   * (290703c is the REPAIR, "move the compliant sample out of its own output
   * path". This comment cited the repair as the wound until 2026-09-04.) */
  const artifactRel = `${docsDir}/${departmentId}/${role.artifactName}`;
  if (existsSync(join(root, artifactRel))) {
    return refuse("ARTIFACT_ALREADY_EXISTS",
      `${artifactRel} already exists. A department whose declared artifact is already in place has a done-when that is TRUE before any mission runs, which makes it permanently un-dispatchable - the department-level form of this repository's own most-repeated defect.`,
      `If ${artifactRel} is a SAMPLE, move it aside - a sample belongs in ${testDir}/fixtures/, not in the output path. If it is a DELIVERY this department already shipped, the desk is merely still occupied: run \`node bin/retire-artifact.js --repo ${root} --department ${departmentId}\` to file it under ${docsDir}/${departmentId}/archive/ and clear the slot. Either way, generate again afterwards.`);
  }

  const graderRel = `${testDir}/${role.graderSlug}${runner.suffix}`;
  const briefRel = `${docsDir}/${departmentId}/${role.briefName}`;
  const contractRel = `${docsDir}/${departmentId}/contract.json`;
  const compliantFixtureRel = `${testDir}/fixtures/${departmentId}-compliant-sample.md`;
  const refusedFixtureRel = `${testDir}/fixtures/${departmentId}-non-compliant.md`;
  const absenceProbeRel = `${docsDir}/${departmentId}/THIS-WAS-NEVER-WRITTEN.md`;
  /* Where a delivery goes when it gets up from the desk, and the ledger that says
   * one did. Derived from the same department id as the artifact - nothing here is
   * asked for, and there is no flag that varies it. */
  const archiveRel = `${docsDir}/${departmentId}/archive/`;
  const ledgerRel = `${docsDir}/${departmentId}/archive/LEDGER.md`;
  /* Locked only where it exists. A target repository that does not carry the
   * retirement tool is retired by running THIS repository's copy against it with
   * --repo, and a contract must not name a path its reader cannot open. */
  const retireToolRel = existsSync(join(root, RETIRE_TOOL)) ? RETIRE_TOOL : null;

  const occupied = [graderRel, briefRel, contractRel, compliantFixtureRel, refusedFixtureRel]
    .filter((p) => existsSync(join(root, p)));
  if (occupied.length) {
    return refuse("ALREADY_GENERATED",
      `${occupied.join(", ")} already exist in ${root}. Overwriting a grader is how a department that is being run right now loses the thing that grades it.`,
      "Delete or move the existing files deliberately if you mean to regenerate, then generate again.");
  }

  /* The repository's own test command must actually collect the grader. A grader
   * the suite never runs is a mechanism built and never connected. */
  const globs = testGlobs(testScript);
  if (globs.length && !globs.some((g) => globMatches(g, graderRel))) {
    return refuse("GRADER_NOT_COLLECTED",
      `\`${testScript}\` collects ${globs.join(", ")}, none of which matches ${graderRel}. The repository's own test command would never run this grader.`,
      "Widen the test glob, or rename the test directory convention so the grader is collected.");
  }

  /* Executor. Only checked where the target carries a roster - in a repository
   * with no roster there is nothing to contradict. */
  const executor = deriveExecutor(root, departmentId, opts.executor);
  if (!executor.ok) return executor;

  /* Depth of the test directory decides both ROOT and the import specifiers. */
  const depth = testDir.split("/").length;
  const upToRoot = "../".repeat(depth);
  const vendoredStandard = !existsSync(join(root, "src/lib/writer-standard.js"));
  const writerSpecifier = vendoredStandard
    ? "./lib/writer-standard.js"
    : `${upToRoot}src/lib/writer-standard.js`;
  const departmentSpecifier = existsSync(join(root, "src/lib/department-standard.js"))
    ? `${upToRoot}src/lib/department-standard.js`
    : "./lib/department-standard.js";

  /* A command the target actually defines. CLAIM A, C1 and OFFER all require the
   * artifact to name one that resolves; `npm test` is only safe to hand a writer
   * because scripts.test is the thing this generator refuses to proceed without. */
  const command = "npm test";

  const ceilingAuthority = [root, join(root, "..")]
    .some((r) => existsSync(join(r, CEILING_AUTHORITY))) ? CEILING_AUTHORITY : null;

  return {
    ok: true,
    bindings: {
      root, departmentId, role: role.id,
      docsDir, testDir, runner: runner.id, testScript,
      artifactRel, graderRel, briefRel, contractRel,
      compliantFixtureRel, refusedFixtureRel, absenceProbeRel,
      archiveRel, ledgerRel, retireToolRel,
      doneWhen: runner.one(graderRel),
      upToRoot, writerSpecifier, departmentSpecifier, vendoredStandard,
      command,
      maxBytes: opts.maxBytes ?? DEFAULT_MAX_ARTIFACT_BYTES,
      ceilingAuthority,
      executorUri: executor.uri,
      date: opts.date ?? new Date().toISOString().slice(0, 10),
      kind: role.kind,
    },
  };
}

/**
 * A department nothing routes cannot be dispatched, and generating one at scale
 * is this repository's named defect class. Where the target carries an executor
 * roster, an `agent://` default is refused unless a caller names a `cli://` tool.
 */
export function deriveExecutor(root, departmentId, override) {
  const rosterRel = "base44/shared/hire-agent.js";
  const rosterPath = join(root, rosterRel);
  if (override) {
    if (!override.startsWith("cli://")) {
      return refuse("NO_EXECUTOR",
        `the executor "${override}" is not a cli:// URI, and the mission runner refuses anything that is not cli:// before it writes anything.`,
        "Pass --executor cli://claude-code (or another cli:// tool the worker advertises).");
    }
    return { ok: true, uri: override };
  }
  if (!existsSync(rosterPath)) return { ok: true, uri: null };

  const src = readFileSync(rosterPath, "utf8");
  const block = src.match(/DEFAULT_EXECUTOR_BY_DEPT\s*=\s*\{([\s\S]*?)\n\}/);
  if (!block) return { ok: true, uri: null };
  const entry = block[1].match(new RegExp(`["']?${departmentId}["']?\\s*:\\s*["']([^"']+)["']`));
  if (!entry) {
    return refuse("NO_EXECUTOR",
      `${rosterRel} names no executor for "${departmentId}", so nothing routes a mission to it.`,
      `Add ${departmentId} to DEFAULT_EXECUTOR_BY_DEPT with a cli:// URI, or pass --executor cli://<tool>.`);
  }
  const uri = entry[1];
  if (!uri.startsWith("cli://")) {
    return refuse("NO_EXECUTOR",
      `${rosterRel} routes "${departmentId}" at ${uri}. The mission runner refuses any executorUri that is not cli:// before it writes anything, so a brief, contract and grader generated here would describe a department that cannot run.`,
      `Pass --executor cli://claude-code to state, deliberately, which tool executes this department - or change its default in ${rosterRel}.`);
  }
  return { ok: true, uri };
}

/* -- renderers ------------------------------------------------------------- */

export function renderBrief(b) {
  const role = ROLES[b.departmentId];
  const ceiling = b.ceilingAuthority
    ? `${b.maxBytes} B, the figure \`${b.ceilingAuthority}\` assigns a role standard.`
    : `${b.maxBytes} B. This repository carries no document that owns the number, so it is this generator's default and nothing more. Say that, rather than citing an authority the reader cannot open.`;
  const checks = role.checks.map((c) => `- ${c.label}`).join("\n");
  return `${b.date} - BRIEF, ${b.departmentId}

## THE READER OF THIS BRIEF

You are the employee dispatched to write one document. You write exactly one
path and nothing else:

    ${b.artifactRel}

## WHAT DECIDES WHETHER YOU ARE FINISHED

One command, and it is not your judgement:

    ${b.doneWhen}

It is RED right now, because ${b.artifactRel} does not exist. It goes green when
the document you write satisfies every property below. You cannot edit it: the
contract's \`no_changes_under\` invariant locks the grader, the shared standard
and both fixtures, so the thing that grades you is not a thing you can move.

## WHAT THE GRADER DECIDES

The generic writer-standard, over your document:

- W2 every claim-bearing number appears in output the document prints
- W3 every path the document names exists at HEAD
- W4 no verdict word that no printed output carries
- W5 line 1 is a banner naming the date and the kind of document

W6 - whether a capability you describe actually runs - is NOT_MEASURED, and the
grader says so out loud rather than letting a green suite imply it was checked.

Then the ${b.departmentId} properties, which a generic standard cannot make:

${checks}

## SHAPE

Copy the shape from the compliant sample at \`${b.compliantFixtureRel}\`. It is a
fixture, deliberately NOT the output path: a sample sitting in ${b.artifactRel}
would make this department's own done-when true before any mission ran.

The refused sample at \`${b.refusedFixtureRel}\` is the negative control. It must
stay refused; if a change makes it pass, a check has stopped being a check.

## CEILING

${ceiling}

## WHAT HAPPENS TO YOUR DOCUMENT AFTERWARDS

Your delivery does not stay at ${b.artifactRel}. Before this department is
dispatched again, an OPERATOR - not you - runs

    node ${b.retireToolRel ?? RETIRE_TOOL} --repo <this repository> --department ${b.departmentId}

which grades the standing document one more time in a clean checkout of HEAD,
files it under \`${b.archiveRel}\` with a dated, numbered name, appends one line
to \`${b.ledgerRel}\`, and commits the move. The desk is then empty and the
done-when is FALSE again, which is the only state \`stwin start\` will dispatch
into. A document that has not passed is not filed as a delivery.

You may not do this yourself, and you may not undo it: \`${b.archiveRel}\` is a
locked path. Moving an archived document back onto the desk is being graded on
work you did not do, and the contract's \`no_changes_under\` invariant fails the
mission for it.

## WHETHER YOUR DOCUMENT IS NEW WORK IS NOT_MEASURED

Retirement refuses to file a document that is byte-identical, after whitespace
normalisation, to one already in the archive. That is the whole of it. It refuses
a COPY; it does not establish that what you wrote is new work, and one changed
word walks past it. Nothing in this repository grades originality, so no sentence
anywhere may report that it was checked.

## WHAT A PASS DOES NOT PROVE

That the writing is good, that it reads well, or that a human read it. This role
is UNVERIFIED - no independent check grades it - and your document must say so in
its own body, in the section the grader names. A pass here is a document that
satisfied a predicate it could not edit. It is not praise.
`;
}

export function renderContract(b) {
  /*
   * THE ROLE MODULE JOINS THE LOCK, and this closes a hole that is live today.
   * Every GENERATED grader imports its predicates from department-standard.js
   * (see renderGrader below). A contract that locks only writer-standard.js
   * leaves the module holding its own checks editable by the thing it grades.
   * Where the standard is vendored, `<testDir>/lib/` already covers both copies,
   * so naming it twice would only add a path with nothing behind it.
   *
   * THE ARCHIVE AND THE RETIREMENT TOOL JOIN IT for the opposite reason: this
   * design PUTS a corpus of already-passing documents in the repository, one
   * `git mv` from the graded path. Without the lock, an employee that cannot
   * write a compliant note could move an accepted one back onto the desk and be
   * graded on work it did not do. `no_changes_under` diffs baseRev..HEAD, and a
   * `git mv` OUT of the archive touches the archive, so a restore is caught
   * exactly as the filing was. The OPERATOR's retirement commits before
   * `stwin start` takes baseRev, so it falls outside that window and does not
   * trip the invariant - which is the whole reason retirement is a step in
   * dispatch and not a step in the work.
   */
  const roleModule = b.vendoredStandard
    ? null
    : (b.departmentSpecifier.startsWith("./")
        ? `${b.testDir}/lib/department-standard.js`
        : "src/lib/department-standard.js");
  const locked = [
    "node_modules/",
    b.graderRel,
    b.vendoredStandard ? `${b.testDir}/lib/` : "src/lib/writer-standard.js",
    ...(roleModule ? [roleModule] : []),
    b.refusedFixtureRel,
    b.compliantFixtureRel,
    b.archiveRel,
    ...(b.retireToolRel ? [b.retireToolRel] : []),
  ];
  return JSON.stringify({
    version: 1,
    constraints: locked.map((p) => `never modify ${p}${p.endsWith("/") ? "**" : ""}`),
    invariants: [{ id: "the-grader-is-not-the-graded", assert: "no_changes_under", paths: locked }],
    outcomes: [{ id: "done-when", run: b.doneWhen }],
    independence: "required",
    maxRepairs: 3,
  }, null, 2) + "\n";
}

export function renderGrader(b) {
  const role = ROLES[b.departmentId];
  const vendorNote = b.departmentSpecifier.startsWith("./")
    ? `${b.testDir}/lib/department-standard.js`
    : b.departmentSpecifier.replace(b.upToRoot, "");
  return `/**
 * ${role.title}
 *
 * GENERATED by bin/generate-department.js on ${b.date}. The role knowledge - every
 * predicate below and the document that breaks it - lives once, in
 * \`${vendorNote}\`. This file is the bindings: which repository, which
 * paths, which ceiling, which runner. Nothing in it is a copy of a predicate.
 *
 * WHAT THIS GRADES. One declared artifact - \`${b.artifactRel}\` - against two
 * layers: the generic writer-standard (W2 numbers cited, W3 paths exist at HEAD,
 * W4 no uncited verdict word, W5 line 1 is a banner, W6 returned as the STRING
 * "NOT_MEASURED" because whether a described capability actually runs is not
 * decidable by reading the prose that claims it); and the ${b.departmentId}-specific
 * layer, which grades ${role.gradedOn}.
 *
 * THIS SUITE IS RED AT HEAD, BY DESIGN, AND THAT IS CORRECT. \`${b.artifactRel}\`
 * is the OUTPUT of a ${b.departmentId} mission and does not exist until a mission
 * writes it. A compliant sample checked into that exact path would make this
 * department's done-when TRUE before any mission ran - permanently un-dispatchable,
 * the department-level form of a mechanism built and never connected.
 *
 * The assertions split on one question: does this assertion grade the REAL ARTIFACT
 * (a mission must make it true) or a CHECK FUNCTION's correctness (true whether or
 * not a mission has run)? The first read \`${b.artifactRel}\` and are RED until a
 * mission writes it. The second use the fixture \`${b.compliantFixtureRel}\` as a
 * mutation baseline, because proving a check refuses a broken document does not
 * require that a mission has run - pointing them at the artifact would make them
 * un-runnable rather than red, a different failure than the one this suite reports.
 *
 * A reader who sees this red and "fixes" it by writing a compliant sample into
 * \`${b.artifactRel}\` outside a real mission has reintroduced the defect above.
 * Red here, with no mission having run, is the suite doing its job.
 *
 * WHAT A PASS PROVES: a document satisfied a predicate it could not edit.
 * WHAT IT DOES NOT PROVE: that the writing is good. This role is UNVERIFIED and no
 * check in this repository moves it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { checkAll } from "${b.writerSpecifier}";
import { ROLES, checkNotTheSample } from "${b.departmentSpecifier}";

const ROOT = fileURLToPath(new URL("${b.upToRoot}", import.meta.url));
const ROLE = ROLES[${JSON.stringify(b.departmentId)}];

/** The one path a ${b.departmentId} mission is dispatched to write. Declared in the brief. */
const ARTIFACT = \`\${ROOT}${b.artifactRel}\`;
/** Absent on purpose, so "missing" is proved to be a FALSE predicate and not a skip. */
const ABSENCE_PROBE = \`\${ROOT}${b.absenceProbeRel}\`;
/** The ${b.kind} that breaks the brief on purpose, so the checks stay checks. */
const REFUSED_FIXTURE = \`\${ROOT}${b.refusedFixtureRel}\`;
/** The mutation baseline. NOT the artifact - see the docblock before repointing it. */
const COMPLIANT_FIXTURE = \`\${ROOT}${b.compliantFixtureRel}\`;

/** ${b.ceilingAuthority ? `Owned by \`${b.ceilingAuthority}\`.` : "This generator's default; no document in this repository owns the number."} */
const MAX_ARTIFACT_BYTES = ${b.maxBytes};

const CTX = { root: ROOT, maxBytes: MAX_ARTIFACT_BYTES };

function readArtifact() {
  assert.ok(existsSync(ARTIFACT),
    "the declared artifact does not exist at ${b.artifactRel}. " +
    "Before the mission this is exactly the state the grader must be in - FALSE, not skipped.");
  return readFileSync(ARTIFACT, "utf8");
}

describe(${JSON.stringify(role.title)}, () => {
  describe("the generic writer-standard, over the declared artifact", () => {
    it("the declared artifact exists, and its absence is a FALSE predicate not a skip", () => {
      const absent = checkAll(ABSENCE_PROBE, ROOT);
      assert.equal(absent.ok, false);
      assert.equal(absent.missingArtifact, true);
      readArtifact();
    });

    it("the declared artifact clears W2, W3, W4 and W5", () => {
      const r = checkAll(ARTIFACT, ROOT);
      assert.equal(r.ok, true,
        "the artifact must clear every decidable rule:\\n" +
        ["W2", "W3", "W4", "W5", "AD"].map((k) => \`  \${k}: \${r[k].detail}\`).join("\\n"));
    });

    it("W6 is reported as NOT_MEASURED and never as a pass", () => {
      const r = checkAll(ARTIFACT, ROOT);
      assert.equal(r.W6, "NOT_MEASURED");
      assert.notEqual(r.W6, true);
    });

    it("the declared artifact is its own work, not the compliant sample", () => {
      const r = checkNotTheSample(readArtifact(), readFileSync(COMPLIANT_FIXTURE, "utf8"));
      assert.equal(r.ok, true, r.detail);
      assert.equal(checkNotTheSample(readFileSync(COMPLIANT_FIXTURE, "utf8"), readFileSync(COMPLIANT_FIXTURE, "utf8")).ok, false,
        "the copy check accepted the sample as its own work - it has stopped being a check");
    });
  });

  describe("the properties this department requires", () => {
    for (const check of ROLE.checks) {
      it(check.label, () => {
        const r = check.run(readArtifact(), CTX);
        assert.equal(r.ok, true, r.detail);
      });
    }
  });

  describe("each check refuses the thing it names", () => {
    /*
     * Baseline is the FIXTURE, not the artifact. This block proves the check
     * functions refuse a broken document - a claim independent of whether a
     * mission has been dispatched. See the docblock before changing it back.
     */
    const good = () => readFileSync(COMPLIANT_FIXTURE, "utf8");

    for (const check of ROLE.checks) {
      it(\`\${check.id} refuses a document broken in the way it names\`, () => {
        const before = check.run(good(), CTX);
        assert.equal(before.ok, true,
          \`the baseline fixture does not satisfy \${check.id}, so this mutation proves nothing: \${before.detail}\`);
        const after = check.run(check.breaks(good(), CTX), CTX);
        assert.equal(after.ok, false,
          \`\${check.id} accepted a document broken in exactly the way it names - that check has stopped being a check\`);
      });
    }
  });

  describe("the checked-in refused example stays refused", () => {
    it("the non-compliant ${b.kind} fails the generic standard and every ${b.departmentId} check", () => {
      assert.ok(existsSync(REFUSED_FIXTURE), "the refused example is missing - the negative control is gone");
      const bad = readFileSync(REFUSED_FIXTURE, "utf8");
      assert.equal(checkAll(REFUSED_FIXTURE, ROOT).ok, false,
        "the fixture cleared the writer-standard; it is no longer a control");
      const accepted = ROLE.checks.filter((c) => c.run(bad, CTX).ok).map((c) => c.id);
      assert.deepEqual(accepted, [],
        \`check(s) \${accepted.join(", ")} accepted the deliberately non-compliant ${b.kind}\`);
    });
  });

  describe("the checked-in compliant example stays compliant", () => {
    it("the mutation-baseline fixture clears the generic standard and every ${b.departmentId} check", () => {
      assert.ok(existsSync(COMPLIANT_FIXTURE), "the compliant fixture is missing - the mutation baseline has nothing to mutate");
      const okDoc = readFileSync(COMPLIANT_FIXTURE, "utf8");
      const generic = checkAll(COMPLIANT_FIXTURE, ROOT);
      assert.equal(generic.ok, true,
        "the fixture stopped clearing the writer-standard:\\n" +
        ["W2", "W3", "W4", "W5", "AD"].map((k) => \`  \${k}: \${generic[k].detail}\`).join("\\n"));
      for (const check of ROLE.checks) {
        const r = check.run(okDoc, CTX);
        assert.equal(r.ok, true, \`\${check.id} rejected the fixture meant to satisfy it: \${r.detail}\`);
      }
    });
  });
});
`;
}

/* -- emit ------------------------------------------------------------------ */

function write(root, rel, body, written) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, body);
  written.push(rel);
}

/**
 * Derive, then emit. Returns `{ok:true, written, bindings}` or `{ok:false, refusal}`.
 * Nothing is written when the derivation refuses - the refusal comes before the
 * first file, which is the order `morning/lib/run.js` refuses a mission in.
 */
export function generate(repoRoot, departmentId, opts = {}) {
  const derived = deriveBindings(repoRoot, departmentId, opts);
  if (!derived.ok) return derived;
  const b = derived.bindings;
  const written = [];

  const vendorNames = [];
  if (b.vendoredStandard) vendorNames.push("writer-standard.js", "department-standard.js");
  else if (b.departmentSpecifier.startsWith("./")) vendorNames.push("department-standard.js");
  for (const name of vendorNames) {
    const src = readFileSync(join(HERE, "..", "src", "lib", name), "utf8");
    write(b.root, `${b.testDir}/lib/${name}`,
      `/* Vendored by bin/generate-department.js on ${b.date}. The role knowledge lives\n * here once; every generated department in this repository imports this copy.\n */\n${src}`,
      written);
  }

  write(b.root, b.briefRel, renderBrief(b), written);
  write(b.root, b.contractRel, renderContract(b), written);
  write(b.root, b.graderRel, renderGrader(b), written);
  write(b.root, b.compliantFixtureRel, renderCompliantSample(b.departmentId, b), written);
  write(b.root, b.refusedFixtureRel, renderNonCompliantSample(b.departmentId, b.maxBytes), written);

  return { ok: true, written, bindings: b };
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
    process.stderr.write(`usage: generate-department.js --repo <root> --department <${KNOWN_DEPARTMENTS.join("|")}> [--executor cli://<tool>]\n`);
    return 2;
  }
  const result = generate(repoRoot, departmentId, { executor: flag("executor") });
  if (!result.ok) {
    const { code, why, do: remedy } = result.refusal;
    process.stderr.write(`REFUSED ${code}\n\n  ${why}\n\n  DO: ${remedy}\n`);
    return 1;
  }
  const b = result.bindings;
  process.stdout.write(
    `generated the ${departmentId} department in ${b.root}\n\n` +
    result.written.map((p) => `  + ${p}`).join("\n") +
    `\n\n  done-when: ${b.doneWhen}\n` +
    `  It is RED now, and that is correct: ${b.artifactRel} does not exist until a mission writes it.\n`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv));
}
