// The code graph is not the work.
//
// MEASURED 2026-10-08 on main (c77dbd7). `ensureGraph` runs before every
// launch (`stwin run`), before `stwin brief` and on `resume`, and writes
// `graphify-out/graph.json` into the USER'S repository. Nothing ignored it:
// `stwin init` adds `.stwin/` and `.stwin-precedents.jsonl` to `.gitignore`,
// not `graphify-out/`. So on a green repository with no --done-when:
//
//     git status --porcelain        ?? graphify-out/
//     participant: git add -A && git commit -m wip
//     VerificationVerdict  work  PASS  "changed: graphify-out/graph.json"
//
// The synthesised `work` outcome (`changes_under ["."]`) is the one thing that
// stops a mission on a green repository from finishing with nothing done, and
// the runtime's own index file satisfied it. A mission that did nothing PASSed,
// and every customer repository was left with an untracked directory the
// customer never asked for.
//
// THE DISTINGUISHING OBSERVABLE (rule 4), at two layers (rule 6):
//
//     unit   ensureGraph(repo) on a clean repository → `git status --porcelain`
//            is empty. Broken: `?? graphify-out/`.
//     e2e    init (no --done-when) → start → run, with a participant that only
//            runs `git add -A && git commit -m wip` → every graded `work`
//            outcome is FAIL "nothing changed". Broken: PASS "changed:
//            graphify-out/graph.json".
//
// And the boundary the fix must not cross: a `graphify-out/` the user TRACKS is
// the user's, and the runtime never writes an ignore file into it.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync, utimesSync, symlinkSync, lstatSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";
import { ensureGraph, graphState, _resetGraphifyCache } from "../src/graph.js";
import { measuredAsUnprivileged } from "./helpers/unprivileged.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");

/** A PATH with no `graphify` on it — node, npm and git only — so the native builder runs. */
const NODE_DIR = dirname(process.execPath);
const BARE_PATH = `${NODE_DIR}:/usr/bin:/bin:/usr/sbin:/sbin`;

/** Run `fn` with graphify off PATH, in-process. The availability memo is per process, so reset it both ways. */
function withoutGraphify(fn) {
  const saved = process.env.PATH;
  process.env.PATH = BARE_PATH;
  _resetGraphifyCache();
  try { return fn(); } finally { process.env.PATH = saved; _resetGraphifyCache(); }
}

const git = (repo, ...a) => must("git", a, { cwd: repo, encoding: "utf8" }, { what: `git ${a.join(" ")}` }).stdout;
const porcelain = (repo) => git(repo, "status", "--porcelain", "--untracked-files=all");

/** A green repository: `npm test` is `node -e 0`, one source file worth indexing, one commit. */
function greenRepo(prefix = "stwin-graphwork-") {
  const repo = scratch(prefix);
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@t.dev");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "green", version: "1.0.0", scripts: { test: "node -e 0" } }, null, 2) + "\n");
  writeFileSync(join(repo, "index.js"), "export function rate(kind) {\n  return 0.2;\n}\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "initial");
  return repo;
}

// ───────────────────────────────────────────────────────────────────────────
describe("ensureGraph leaves a clean repository clean", () => {
  test("the native build writes graph.json and `git status --porcelain` is still empty", () => {
    const repo = greenRepo();
    assert.equal(porcelain(repo), "", "harness: the fixture must start clean, or this test measures nothing");

    const g = withoutGraphify(() => ensureGraph(repo));
    // R5: the build must really have happened. A fix that simply stopped writing
    // the graph would also leave the tree clean, and must not pass here.
    assert.equal(g.ok, true, `the native build must succeed: ${g.reason}`);
    assert.equal(g.builder, "native", "graphify was off PATH, so the native builder must have run");
    assert.ok(existsSync(join(repo, "graphify-out", "graph.json")), "the graph is still written");
    assert.equal(graphState(repo).present, true, "and is still readable by the brief");

    assert.equal(porcelain(repo), "", "the runtime's own index must not appear in the user's working tree");
    // And `git add -A` — what an agent actually runs — stages nothing.
    git(repo, "add", "-A");
    assert.equal(git(repo, "diff", "--cached", "--name-only"), "", "`git add -A` must not stage graphify-out/");
  });

  test("a rebuild over an existing runtime-made graph stays clean", () => {
    const repo = greenRepo();
    withoutGraphify(() => ensureGraph(repo));
    writeFileSync(join(repo, "more.js"), "export function more() {}\n");
    git(repo, "add", "more.js"); git(repo, "commit", "-qm", "more");
    const g = withoutGraphify(() => ensureGraph(repo, { force: true }));
    assert.equal(g.built, true, "the rebuild ran");
    assert.equal(porcelain(repo), "");
  });

  test("an untracked graphify-out/ the user already had is ignored too", () => {
    // The user ran graphify themselves and never committed or ignored it: it is
    // still not tracked, so the runtime's rewrite of it must not become work.
    const repo = greenRepo();
    mkdirSync(join(repo, "graphify-out"));
    writeFileSync(join(repo, "graphify-out", "graph.json"), JSON.stringify({ nodes: [], links: [] }));
    const g = withoutGraphify(() => ensureGraph(repo, { force: true }));
    assert.equal(g.ok, true, g.reason);
    assert.equal(porcelain(repo), "");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("the fresh path, with no force, ignores the graph too", () => {
  test("a fresh untracked graph an earlier version left behind stops counting as work on the next ensure", () => {
    // The pre-fix runtime left `?? graphify-out/` with a graph newer than every
    // source. The next launch takes the FRESH path — nothing is built — and the
    // ignore file must be written there as well, or that tree stays dirty forever.
    const repo = greenRepo();
    mkdirSync(join(repo, "graphify-out"));
    const graph = join(repo, "graphify-out", "graph.json");
    writeFileSync(graph, JSON.stringify({ nodes: [{ id: "rate()" }], links: [] }));
    const later = new Date(Date.now() + 60_000);
    utimesSync(graph, later, later);
    assert.match(porcelain(repo), /\?\? graphify-out\/graph\.json/, "harness: the leftover graph must show as untracked first");
    assert.equal(graphState(repo).stale, false, "harness: the graph must be fresh, or this is the build path again");

    const g = withoutGraphify(() => ensureGraph(repo));
    // R5: the fresh path really ran — a rebuild would prove the build path twice.
    assert.equal(g.ok, true, g.reason);
    assert.equal(g.built, false, "no force and a fresh graph: nothing may be rebuilt");
    assert.equal(g.reason, "graph is fresh");
    assert.ok(existsSync(join(repo, "graphify-out", ".gitignore")), "the fresh path must write the ignore file");
    assert.equal(g.selfIgnore?.action, "wrote");
    assert.equal(porcelain(repo), "", "the leftover graph must no longer show as work");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("an ignore file the user already has is appended to, never replaced", () => {
  test("a graphify-out/.gitignore that does not ignore graph.json gets one line appended", () => {
    const repo = greenRepo();
    mkdirSync(join(repo, "graphify-out"));
    const mine = "# mine\ncache/"; // no trailing newline on purpose
    writeFileSync(join(repo, "graphify-out", ".gitignore"), mine);
    writeFileSync(join(repo, "graphify-out", "graph.json"), JSON.stringify({ nodes: [], links: [] }));
    assert.match(porcelain(repo), /graphify-out\/graph\.json/, "harness: the graph must show as untracked first");

    const g = withoutGraphify(() => ensureGraph(repo, { force: true }));
    assert.equal(g.ok, true, g.reason);
    const now = readFileSync(join(repo, "graphify-out", ".gitignore"), "utf8");
    assert.ok(now.startsWith(mine + "\n"), `the user's lines must survive byte for byte, then a newline:\n${now}`);
    assert.match(now.slice(mine.length), /^\n(#[^\n]*\n)*\/graph\.json\n$/, `only the needed line is added:\n${now}`);
    assert.equal(g.selfIgnore?.action, "appended");
    // What git now does, not what the file says: the graph is ignored, and the
    // user's own untracked ignore file is still the user's to see.
    assert.doesNotMatch(porcelain(repo), /graph\.json/, "graph.json must no longer show as work");
    git(repo, "add", "-A");
    assert.doesNotMatch(git(repo, "diff", "--cached", "--name-only"), /graph\.json/, "`git add -A` must not stage the graph");

    // A second ensure finds the line already there and appends nothing.
    const again = withoutGraphify(() => ensureGraph(repo, { force: true }));
    assert.equal(again.selfIgnore?.action, "none");
    assert.equal(readFileSync(join(repo, "graphify-out", ".gitignore"), "utf8"), now, "appending must be idempotent");
  });

  test("a graphify-out/.gitignore that already ignores graph.json is left byte-identical", () => {
    const repo = greenRepo();
    mkdirSync(join(repo, "graphify-out"));
    writeFileSync(join(repo, "graphify-out", ".gitignore"), "*.json\n");
    const g = withoutGraphify(() => ensureGraph(repo, { force: true }));
    assert.equal(g.ok, true, g.reason);
    assert.equal(readFileSync(join(repo, "graphify-out", ".gitignore"), "utf8"), "*.json\n");
    assert.equal(g.selfIgnore?.action, "none");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("git's exit 128 is not an answer", () => {
  test("a corrupt index is UNKNOWN: no ignore file written into a pre-existing graphify-out/, and the UNKNOWN is reported", () => {
    // `git ls-files` exits 128 for "not a git repository" AND for a corrupt
    // index or a refused safe.directory. Only the first means nothing is
    // tracked; reading the others as "untracked" writes into a directory git
    // never looked at.
    const repo = greenRepo();
    mkdirSync(join(repo, "graphify-out"));
    writeFileSync(join(repo, "graphify-out", "graph.json"), JSON.stringify({ nodes: [], links: [] }));
    writeFileSync(join(repo, ".git", "index"), "garbage-garbage-garbage");
    const probe = spawnSync("git", ["ls-files", "--error-unmatch", "--", "graphify-out"], { cwd: repo, encoding: "utf8" });
    assert.equal(probe.status, 128, `harness: the corrupt index must make git exit 128, got ${probe.status}: ${probe.stderr}`);

    const said = [];
    const write = process.stderr.write;
    process.stderr.write = (chunk, ...rest) => { said.push(String(chunk)); return true; };
    let g;
    try { g = withoutGraphify(() => ensureGraph(repo, { force: true })); } finally { process.stderr.write = write; }

    assert.equal(g.ok, true, `the graph is an economy, never a failure: ${g.reason}`);
    assert.ok(!existsSync(join(repo, "graphify-out", ".gitignore")),
      "git could not say whether graphify-out/ is tracked, so nothing may be written into it");
    assert.equal(g.selfIgnore?.state, "UNKNOWN");
    assert.equal(g.selfIgnore?.action, "none");
    assert.match(g.selfIgnore.detail, /exit 128/, `the detail must name what git answered: ${g.selfIgnore.detail}`);
    assert.match(said.join(""), /UNKNOWN/, `the UNKNOWN must reach stderr, not be swallowed: ${JSON.stringify(said)}`);
  });

  test("a directory that is not a repository is still answered: nothing can be tracked there", () => {
    const dir = scratch("stwin-graphwork-norepo-");
    writeFileSync(join(dir, "index.js"), "export function rate() { return 0.2; }\n");
    const g = withoutGraphify(() => ensureGraph(dir));
    assert.equal(g.ok, true, g.reason);
    assert.ok(existsSync(join(dir, "graphify-out", ".gitignore")), "outside a repository nothing is tracked, so the ignore file is written");
    assert.equal(g.selfIgnore?.state, "IGNORED", JSON.stringify(g.selfIgnore));
  });

  test("outside a repository, an ignore file the runtime did not write is not claimed to ignore the graph", () => {
    // No git repository means no `git check-ignore`: nothing checked whether the
    // user's file covers graph.json, so IGNORED would be a claim nobody measured.
    const dir = scratch("stwin-graphwork-norepo-mine-");
    writeFileSync(join(dir, "index.js"), "export function rate() { return 0.2; }\n");
    mkdirSync(join(dir, "graphify-out"));
    writeFileSync(join(dir, "graphify-out", ".gitignore"), "cache/\n");
    const { value: g, said } = captureStderr(() => withoutGraphify(() => ensureGraph(dir, { force: true })));
    assert.equal(g.ok, true, g.reason);
    assert.equal(readFileSync(join(dir, "graphify-out", ".gitignore"), "utf8"), "cache/\n", "the user's file is left as it is");
    assert.equal(g.selfIgnore?.action, "none");
    assert.equal(g.selfIgnore?.state, "UNKNOWN", JSON.stringify(g.selfIgnore));
    assert.match(g.selfIgnore.detail, /not a git repository/);
    assert.match(said, /UNKNOWN/, "the UNKNOWN reaches stderr");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// §38: the report says what happened, never what was meant to happen.
//
// MEASURED 2026-10-09 by the c1b2 verifier on 03a16ee: the plan wrote its
// detail in the past tense before anything was done, so (a) with git off PATH
// and nothing built, stderr said "the runtime created graphify-out/ and wrote
// its ignore file" while no graphify-out/ existed, and (b) with a read-only
// user ignore file, stderr said "appended /graph.json ..." while nothing was
// appended and graph.json still showed as `??`.

/** Run `fn` with git AND graphify off PATH (node only), capturing stderr. */
function withoutGit(fn) {
  const saved = process.env.PATH;
  process.env.PATH = NODE_DIR;
  _resetGraphifyCache();
  try { return captureStderr(fn); } finally { process.env.PATH = saved; _resetGraphifyCache(); }
}
function captureStderr(fn) {
  const said = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk) => { said.push(String(chunk)); return true; };
  try { return { value: fn(), said: said.join("") }; } finally { process.stderr.write = write; }
}
const PAST_WRITE = /\b(wrote|written|created|appended)\b/;

describe("a self-ignore report never claims a write that did not happen", () => {
  test("git off PATH and nothing to index: no graphify-out/ exists, and the report says none was written", () => {
    const dir = scratch("stwin-graphwork-nogit-empty-");
    assert.ok(!existsSync(join(NODE_DIR, "git")), "harness: git must not sit beside node, or git is still on PATH");
    const { value: g, said } = withoutGit(() => ensureGraph(dir));
    assert.ok(!existsSync(join(dir, "graphify-out")), "harness: nothing indexable, so nothing may have been built");
    assert.equal(g.selfIgnore?.action, "none");
    assert.equal(g.selfIgnore?.state, "UNKNOWN", JSON.stringify(g.selfIgnore));
    assert.match(g.selfIgnore.detail, /ENOENT/, "the detail names what git answered");
    assert.match(g.selfIgnore.detail, /no graphify-out\/ was built, so no ignore file was written/);
    assert.doesNotMatch(g.selfIgnore.detail.replace("no ignore file was written", ""), PAST_WRITE,
      `the detail must not claim a write: ${g.selfIgnore.detail}`);
    assert.match(said, /UNKNOWN/, "the UNKNOWN still reaches stderr");
    assert.doesNotMatch(said.replace("no ignore file was written", ""), PAST_WRITE, `stderr must not claim a write: ${said}`);
  });

  test("git off PATH, and the runtime creates graphify-out/ itself: it says it wrote the file only because it did", () => {
    const dir = scratch("stwin-graphwork-nogit-src-");
    writeFileSync(join(dir, "index.js"), "export function rate() { return 0.2; }\n");
    const { value: g, said } = withoutGit(() => ensureGraph(dir));
    assert.equal(g.ok, true, g.reason);
    assert.ok(existsSync(join(dir, "graphify-out", ".gitignore")), "a directory the runtime created is the runtime's to ignore");
    assert.equal(g.selfIgnore?.action, "wrote");
    assert.equal(g.selfIgnore?.state, "UNKNOWN", "git never answered, and writing a file does not change that");
    assert.match(g.selfIgnore.detail, /wrote graphify-out\/\.gitignore/);
    assert.match(said, /UNKNOWN/);
  });

  test("a read-only ignore file of the user's: nothing appended, NOT_IGNORED, and the report says the append failed", () => {
    // Root ignores the mode bits: as root this runs as an unprivileged uid (test/helpers/unprivileged.js).
    if (measuredAsUnprivileged("a read-only ignore file of the user's: nothing appended, NOT_IGNORED, and the report says the append failed", import.meta.url)) return;
    const repo = greenRepo();
    mkdirSync(join(repo, "graphify-out"));
    const ignore = join(repo, "graphify-out", ".gitignore");
    writeFileSync(ignore, "cache/\n");
    chmodSync(ignore, 0o444);
    writeFileSync(join(repo, "graphify-out", "graph.json"), JSON.stringify({ nodes: [], links: [] }));

    const { value: g, said } = captureStderr(() => withoutGraphify(() => ensureGraph(repo, { force: true })));
    assert.equal(g.ok, true, g.reason);
    assert.equal(readFileSync(ignore, "utf8"), "cache/\n", "harness: the mode bits must really have refused the append");
    assert.equal(g.selfIgnore?.action, "none", "nothing was appended, so the action is none");
    assert.equal(g.selfIgnore?.state, "NOT_IGNORED",
      `git answered (untracked, not ignored), so this is not UNKNOWN: ${JSON.stringify(g.selfIgnore)}`);
    assert.match(g.selfIgnore.detail, /appending to graphify-out\/\.gitignore failed \(EACCES/);
    assert.match(g.selfIgnore.detail, /git does not ignore graphify-out\/graph\.json/);
    assert.doesNotMatch(g.selfIgnore.detail, /\bappended\b/, `the detail must not claim the append: ${g.selfIgnore.detail}`);
    assert.match(said, /NOT_IGNORED/, "a failed write is reported, not swallowed");
    assert.doesNotMatch(said, /\bappended\b/, `stderr must not claim the append: ${said}`);
    // And git agrees with the report: the graph still shows as work.
    assert.match(porcelain(repo), /graphify-out\/graph\.json/);
  });

  test("an ignore file a builder wrote during the build is left alone, and the state is what git then answers", () => {
    const repo = greenRepo();
    // A stand-in for the graphify CLI that writes its own graphify-out/.gitignore
    // — one that does not ignore graph.json.
    const runner = (cmd, args) => {
      if (args[0] === "--version") return { status: 0, stdout: "graphify 0\n", stderr: "" };
      mkdirSync(join(repo, "graphify-out"), { recursive: true });
      writeFileSync(join(repo, "graphify-out", ".gitignore"), "cache/\n");
      writeFileSync(join(repo, "graphify-out", "graph.json"), JSON.stringify({ nodes: [{ id: "rate()" }], links: [] }));
      return { status: 0, stdout: "", stderr: "" };
    };
    _resetGraphifyCache();
    let g, said;
    try { ({ value: g, said } = captureStderr(() => ensureGraph(repo, { runner }))); } finally { _resetGraphifyCache(); }
    assert.equal(g.builder, "graphify", "harness: the stand-in builder must have run");
    assert.equal(readFileSync(join(repo, "graphify-out", ".gitignore"), "utf8"), "cache/\n", "the builder's file is not replaced");
    assert.equal(g.selfIgnore?.action, "none");
    assert.equal(g.selfIgnore?.state, "NOT_IGNORED", JSON.stringify(g.selfIgnore));
    assert.match(g.selfIgnore.detail, /appeared during the build and was left as it is; git does not ignore graphify-out\/graph\.json/);
    assert.doesNotMatch(g.selfIgnore.detail, PAST_WRITE, `the detail must not claim a write: ${g.selfIgnore.detail}`);
    assert.match(said, /NOT_IGNORED/);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Nothing is written through a link, and nothing is appended twice.
//
// MEASURED 2026-10-09 by the c1b2 verifier on fc38562: a graphify-out/.gitignore
// that is a symbolic link was appended to THROUGH the link. Git does not read a
// symlinked .gitignore, so check-ignore stayed false, the plan said "append" on
// every ensure, and three `ensureGraph(repo, {force:true})` calls left three
// copies of the appended block in a file outside the repository, while
// `git status` still showed `?? graphify-out/graph.json`.

describe("nothing is written through a link, and nothing is appended twice", () => {
  test("a graphify-out/.gitignore that is a symbolic link is never written through, however many ensures run", () => {
    const repo = greenRepo();
    const outside = scratch("stwin-graphwork-outside-");
    const target = join(outside, "ignore");
    writeFileSync(target, "*\n");
    mkdirSync(join(repo, "graphify-out"));
    symlinkSync(target, join(repo, "graphify-out", ".gitignore"));
    writeFileSync(join(repo, "graphify-out", "graph.json"), JSON.stringify({ nodes: [], links: [] }));
    assert.match(porcelain(repo), /\?\? graphify-out\/graph\.json/, "harness: git does not read a symlinked .gitignore, so the graph shows as work");

    const results = [];
    const { said } = captureStderr(() => {
      for (let i = 0; i < 3; i++) results.push(withoutGraphify(() => ensureGraph(repo, { force: true })));
    });
    assert.equal(readFileSync(target, "utf8"), "*\n", "the file outside the repository must be byte-identical after three ensures");
    assert.ok(lstatSync(join(repo, "graphify-out", ".gitignore")).isSymbolicLink(), "the user's link is left as it is");
    for (const g of results) {
      assert.equal(g.ok, true, g.reason);
      assert.equal(g.selfIgnore?.action, "none", JSON.stringify(g.selfIgnore));
      assert.equal(g.selfIgnore?.state, "NOT_IGNORED", `git answered: untracked and not ignored — ${JSON.stringify(g.selfIgnore)}`);
      assert.match(g.selfIgnore.detail, /not a regular file/);
      assert.doesNotMatch(g.selfIgnore.detail, PAST_WRITE, `the detail must not claim a write: ${g.selfIgnore.detail}`);
    }
    assert.match(said, /NOT_IGNORED/, "the residue is reported, not swallowed");
  });

  test("a symbolic link whose content is the runtime's own body is not taken on trust", () => {
    // The byte-for-byte shortcut reads through the link; git does not, so the
    // graph is still work and IGNORED would be a claim git contradicts.
    const repo = greenRepo();
    withoutGraphify(() => ensureGraph(repo));
    const ours = readFileSync(join(repo, "graphify-out", ".gitignore"), "utf8");
    const outside = scratch("stwin-graphwork-outside-body-");
    writeFileSync(join(outside, "ignore"), ours);
    rmSync(join(repo, "graphify-out", ".gitignore"));
    symlinkSync(join(outside, "ignore"), join(repo, "graphify-out", ".gitignore"));
    assert.match(porcelain(repo), /graphify-out\/graph\.json/, "harness: through a link, git sees the graph as work");

    const g = withoutGraphify(() => ensureGraph(repo, { force: true }));
    assert.notEqual(g.selfIgnore?.state, "IGNORED", `git does not ignore the graph here: ${JSON.stringify(g.selfIgnore)}`);
    assert.equal(g.selfIgnore?.state, "NOT_IGNORED");
    assert.equal(readFileSync(join(outside, "ignore"), "utf8"), ours, "nothing is written through the link");
  });

  test("a graphify-out/ that is a symbolic link to a directory outside the repository gets no ignore file written through it", () => {
    const repo = greenRepo();
    const outside = scratch("stwin-graphwork-outside-dir-");
    symlinkSync(outside, join(repo, "graphify-out"));
    const g = withoutGraphify(() => ensureGraph(repo, { force: true }));
    assert.ok(!existsSync(join(outside, ".gitignore")), "no ignore file may land outside the repository");
    assert.equal(g.selfIgnore?.action, "none", JSON.stringify(g.selfIgnore));
    assert.equal(g.selfIgnore?.state, "UNKNOWN", JSON.stringify(g.selfIgnore));
    assert.match(g.selfIgnore.detail, /not a directory/);
  });

  test("an appended line that is already in the file is not appended again, even when a later line of the user's undoes it", () => {
    const repo = greenRepo();
    mkdirSync(join(repo, "graphify-out"));
    const ignore = join(repo, "graphify-out", ".gitignore");
    // First ensure: the line is appended. Then the user negates it on purpose.
    writeFileSync(ignore, "cache/\n");
    writeFileSync(join(repo, "graphify-out", "graph.json"), JSON.stringify({ nodes: [], links: [] }));
    const first = withoutGraphify(() => ensureGraph(repo, { force: true }));
    assert.equal(first.selfIgnore?.action, "appended", "harness: the first ensure must append");
    writeFileSync(ignore, readFileSync(ignore, "utf8") + "!/graph.json\n");
    const negated = readFileSync(ignore, "utf8");
    assert.match(porcelain(repo), /graphify-out\/graph\.json/, "harness: the user's negation must make the graph show again");

    for (let i = 0; i < 2; i++) {
      const g = withoutGraphify(() => ensureGraph(repo, { force: true }));
      assert.equal(g.selfIgnore?.action, "none", JSON.stringify(g.selfIgnore));
      assert.equal(g.selfIgnore?.state, "NOT_IGNORED", JSON.stringify(g.selfIgnore));
    }
    assert.equal(readFileSync(ignore, "utf8"), negated, "the file must not grow on every ensure");
  });

  test("git's refusal is quoted whole: a long safe.directory path keeps its closing quote", () => {
    // MEASURED 2026-10-09 (c1b2 verifier): the detail was cut at 160 characters
    // of git's stderr, dropping the end of the path and the closing parenthesis.
    const base = scratch("stwin-graphwork-owner-");
    const repo = join(base, "a-directory-name-long-enough-that-the-path-alone-runs-past-one-hundred-and-sixty-characters-of-git-stderr-xxxxxxxxxxxxxxxx");
    mkdirSync(repo);
    git(repo, "init", "-q");
    writeFileSync(join(repo, "index.js"), "export function rate() { return 0.2; }\n");
    mkdirSync(join(repo, "graphify-out"));
    const saved = process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
    process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = "1";
    let g;
    try {
      const probe = spawnSync("git", ["ls-files", "--error-unmatch", "--", "graphify-out"], { cwd: repo, encoding: "utf8" });
      assert.equal(probe.status, 128, `harness: git must refuse the repository: ${probe.stderr}`);
      assert.ok(probe.stderr.split("\n")[0].length > 160, "harness: git's first line must be longer than the old cut");
      ({ value: g } = captureStderr(() => withoutGraphify(() => ensureGraph(repo, { force: true }))));
    } finally {
      if (saved === undefined) delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER; else process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = saved;
    }
    assert.equal(g.selfIgnore?.state, "UNKNOWN", JSON.stringify(g.selfIgnore));
    assert.ok(!existsSync(join(repo, "graphify-out", ".gitignore")), "a pre-existing directory git did not look at gets nothing written");
    assert.match(g.selfIgnore.detail, /dubious ownership in repository at '[^']*-xxxxxxxxxxxxxxxx'\)/,
      `the whole path and the closing parenthesis must survive: ${g.selfIgnore.detail}`);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("a graphify-out/ the user tracks is the user's", () => {
  test("no ignore file is written into a tracked graphify-out/", () => {
    const repo = greenRepo();
    mkdirSync(join(repo, "graphify-out"));
    writeFileSync(join(repo, "graphify-out", "graph.json"), JSON.stringify({ nodes: [], links: [] }));
    git(repo, "add", "graphify-out/graph.json");
    git(repo, "commit", "-qm", "track the graph on purpose");

    const g = withoutGraphify(() => ensureGraph(repo, { force: true }));
    assert.equal(g.ok, true, g.reason);
    assert.ok(!existsSync(join(repo, "graphify-out", ".gitignore")),
      "a tracked graphify-out/ must never receive a runtime-written .gitignore");
    // The user's tracked file was rebuilt, and git shows exactly that — the
    // runtime does not hide a change to a file the user chose to track.
    assert.equal(porcelain(repo), " M graphify-out/graph.json\n");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("end to end: a participant that only commits whatever is lying around did no work", () => {
  test("init → start → run with `git add -A && git commit -m wip` → work is FAIL, not PASS on the graph", () => {
    const repo = greenRepo("stwin-graphwork-e2e-");
    const keys = scratch("stwin-graphwork-keys-");
    const outside = scratch("stwin-graphwork-participant-");
    const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys, PATH: BARE_PATH });
    const cli = (...args) => ran(process.execPath, [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args.join(" ")}`);
    const ok = (...args) => must(process.execPath, [CLI, ...args], { cwd: repo, encoding: "utf8", env }, { what: `stwin ${args.join(" ")}` });

    // 1. init with no --done-when on a green repository → work-plus-regression.
    const init = ok("init");
    assert.match(init.stdout, /work-plus-regression/, `init must synthesise the work outcome:\n${init.stdout}`);
    const contract = JSON.parse(readFileSync(join(repo, "contract.json"), "utf8"));
    assert.deepEqual(contract.outcomes.find((o) => o.id === "work"),
      { id: "work", assert: "changes_under", paths: ["."], note: contract.outcomes.find((o) => o.id === "work").note });

    // The user commits what init wrote, as the quickstart has them do, so the
    // ONLY thing left lying around for the participant is whatever the runtime
    // itself writes after this point. Exact paths, never -A.
    const initWrote = ["contract.json", "stwin.policy.json", ".gitignore"].filter((p) => existsSync(join(repo, p)));
    git(repo, "add", "--", ...initWrote);
    git(repo, "commit", "-qm", "stwin init");
    assert.equal(porcelain(repo), "", "harness: after committing init's files the tree must be clean");

    // 2. start pins baseRev at this commit.
    const start = ok("start", "add a /login page");
    assert.match(start.stdout, /EXECUTING/);

    // 3. The participant does no work: it commits whatever is lying around.
    //    It lives OUTSIDE the repository — a script inside it would itself be
    //    the change `git add -A` commits.
    const script = join(outside, "commit-whatever.js");
    writeFileSync(script,
      'const { spawnSync } = require("node:child_process");\n' +
      'const r = spawnSync("/bin/sh", ["-c", "git add -A && git commit -m wip"], { cwd: process.env.STWIN_REPO || process.cwd(), stdio: "inherit" });\n' +
      "process.exit(r.status ?? 1);\n");
    chmodSync(script, 0o755);
    const run = cli("run", "--failover", "script", "--script", script,
      "--stall-ms", "20000", "--max-launches", "2", "--futile-limit", "2", "--inert-limit", "2");
    const out = run.stdout + run.stderr;
    assert.match(out, /launch/, `stwin run never launched anything — harness failure:\n${out}`);

    const events = readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const launches = events.filter((e) => e.type === "SupervisorDecision" && e.payload?.action === "launch");
    assert.ok(launches.length >= 1, `the participant was never launched:\n${out}`);
    const indexed = events.filter((e) => e.type === "GraphIndexed");
    assert.ok(indexed.length >= 1, "R5: the run must really have built the graph, or the defect could not occur");

    // 4. The verdict. Every grade the run itself took, then one independent grade.
    const v = cli("verify", "--as", "someone-else");
    const after = readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
      .filter((e) => e.type === "VerificationVerdict");
    assert.ok(after.length >= 1, `no VerificationVerdict was ever recorded:\n${out}\n${v.stdout}${v.stderr}`);
    for (const verdict of after) {
      const work = verdict.payload.results?.find((r) => r.id === "work");
      assert.ok(work, `a verdict without a work outcome: ${JSON.stringify(verdict.payload)}`);
      assert.equal(work.status, "FAIL",
        `the work outcome must FAIL when the participant did nothing; got ${work.status} "${work.detail}"`);
      assert.match(work.detail, /nothing changed/);
      assert.notEqual(verdict.payload.verdict, "PASS", "a mission that did nothing must not PASS");
    }
    // What the participant committed, measured from git — not from its report.
    const committed = git(repo, "diff", "--name-only", `${events.find((e) => e.type === "MissionCreated").payload.baseRev}..HEAD`);
    assert.doesNotMatch(committed, /graphify-out/, `the runtime's graph reached the participant's commit:\n${committed}`);
    const settled = readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8").includes('"type":"MissionCompleted"');
    assert.equal(settled, false, "a mission that did nothing must not complete");
  });
});
