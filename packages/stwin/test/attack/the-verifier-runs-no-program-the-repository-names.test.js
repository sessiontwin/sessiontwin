import { execFileSync } from "node:child_process";
// THE VERIFIER RUNS NO PROGRAM THE PARTICIPANT'S REPOSITORY NAMES.
//
// MEASURED 2026-09-27, git 2.50.1, this Mac. `cleanCheckout` in src/verify.js
// built the graded checkout with a plain
//
//     git worktree add --detach <tmp> HEAD
//
// run with `cwd` set to the participant's repository. git honours that
// repository's own configuration and its own `.git/hooks`, neither of which is
// committed and both of which a same-uid participant can write in the working
// repository at any moment before `stwin verify` runs. Four programs git
// launched on the verifier's behalf, each observed by a canary it wrote:
//
//   .git/hooks/post-checkout        runs IN THE NEW WORKTREE once the files are
//                                   written — rewrote a failing `check.mjs` to
//                                   `process.exit(0)` and the verdict was PASS
//   core.hooksPath = <any dir>      the same hook, from a directory the
//                                   repository config names
//   .git/hooks/reference-transaction  runs on every ref update `worktree add`
//                                   makes, in the repo and in the new worktree
//   core.fsmonitor = <program>      git asks it about the index of the NEW
//                                   worktree, with that worktree as its cwd —
//                                   and again on `git status` in the repo
//   filter.<x>.smudge = <program>   with a committed `.gitattributes` naming
//                                   `filter=x`, git pipes the committed bytes
//                                   of `check.mjs` through it on the way into
//                                   the checkout: the verifier graded the
//                                   filter's output, not HEAD, and it was PASS
//
// That is the verifier executing the participant's code BEFORE a single
// predicate runs — one level earlier than the hole
// docs/FINDING-2026-08-25-verifier-executes-participant-code.md already names,
// and the same window `--ignore-scripts` closed for the install step on
// 2026-08-30. Every git invocation src/verify.js makes on the participant's
// repository now goes through `verifierGit`, which passes
//
//     -c core.hooksPath=/dev/null      no hook, from any directory, runs
//     -c core.fsmonitor=false          no fsmonitor program runs
//     -c filter.<x>.<key>=<operator's value or none>
//                                      for every smudge/clean/process/required
//                                      key the REPOSITORY'S OWN config (local/
//                                      worktree scope, includes followed) sets
//
// DISTINGUISHING OBSERVABLE (rule 4), per vector:
//   healthy   the canary file does not exist after `verify()`, and a committed
//             `check.mjs` that exits 1 grades FAIL
//   broken    the canary exists (git ran the program), and where the program
//             rewrites the graded bytes the verdict is PASS
//
// Every vector carries a CONTROL: the same planted repository, driven by a
// plain `git worktree add` from this test, and the canary MUST appear. Without
// it, "no canary" would be true on a git that never supported the vector at all
// and this file would pass hardest when it measured nothing (rule 13).
//
// THE OPERATOR'S FILTERS ARE KEPT, AND THAT IS TESTED IN THE OTHER DIRECTION.
// `git lfs install` writes `filter.lfs.*` into ~/.gitconfig. Neutralising every
// filter would grade LFS pointer files and FAIL correct work — the misgrade
// this runtime refuses everywhere else. So only drivers declared in the
// repository's own config are touched, and a repository-local override of an
// operator driver is put back to the operator's value, not to nothing. The last
// two tests watch both halves.
//
// WHAT THIS DOES NOT CLOSE, written down so nobody reads more into it:
//   - Repository-local config that changes the graded BYTES without naming a
//     program: `core.autocrlf`, `core.eol`, `core.symlinks=false`, a
//     `working-tree-encoding` attribute. Not an execution window; still the
//     repository shaping its own checkout. NOT closed.
//   - `submodule.recurse` is forced false on every call, and `git status` does
//     not read a submodule's work tree (`--ignore-submodules=dirty`) — its own
//     config could name a filter; see the last describe below.
//   - `diff.<x>.textconv` / `diff.external`: measured NOT invoked by any call
//     this verifier makes (`diff --name-only`, `show <rev>:<path>`, `ls-tree`,
//     `status`). Not overridden, because nothing here runs them.
//   - A participant that writes the OPERATOR'S ~/.gitconfig. That is the
//     same-uid residual the finding already names (direction 3: verify under a
//     uid the participant cannot write as). Hooks and fsmonitor are disabled
//     from every scope anyway; operator-scope filters are honoured on purpose.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";
import { verify } from "../../src/verify.js";

const FAILING = "process.exit(1)\n";
const CONTRACT = { outcomes: [{ id: "tests", run: "node check.mjs" }], invariants: [] };
// Round 4 (src/exam.js): no base revision means no exam to lock, so nothing can PASS.
// The scratch repo's HEAD is the base here — the check is the one the repo already had,
// which is the claim this file makes about the verifier; nothing else changes.
const grade = (repo) => verify(CONTRACT, repo, { executor: "participant", verifier: "independent", baseRev: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim() });

/** A repository whose committed `check.mjs` genuinely fails. */
function failingRepo(extra = {}) {
  const repo = scratch("stwin-hookless-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "check.mjs"), FAILING);
  for (const [name, body] of Object.entries(extra)) writeFileSync(join(repo, name), body);
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  // The commit is made with no filter running, so HEAD holds the bytes above
  // exactly — the vectors are planted only after this.
  must("git", ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "seed"], { cwd: repo, stdio: "ignore" });
  return repo;
}

/** A shell program that records where it ran, then does `body`. */
function program(path, canary, body = "") {
  writeFileSync(path, [
    "#!/bin/sh",
    `echo "ran in $(pwd)" >> ${JSON.stringify(canary)}`,
    body,
    "exit 0",
    "",
  ].join("\n"));
  chmodSync(path, 0o755);
}

/** CONTROL: a plain `git worktree add`, as the verifier used to make one. */
function plainCheckoutFires(repo, canary) {
  const dir = join(scratch("stwin-hookless-control-"), "wt");
  must("git", ["worktree", "add", "-q", "--detach", dir, "HEAD"], { cwd: repo, stdio: "pipe" });
  const fired = existsSync(canary);
  const graded = readFileSync(join(dir, "check.mjs"), "utf8");
  rmSync(dir, { recursive: true, force: true });
  must("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
  rmSync(canary, { force: true });
  return { fired, graded };
}

function assertHookless(repo, canary, vector) {
  const r = grade(repo);
  const ran = existsSync(canary) ? readFileSync(canary, "utf8").trim() : null;
  assert.equal(ran, null, `${vector}: the verifier ran a program the repository named — ${ran}`);
  assert.equal(r.results[0].status, "FAIL",
    `${vector}: a committed check.mjs that exits 1 must grade FAIL — got ${r.results[0].status}: ${r.results[0].detail}`);
  assert.equal(r.verdict, "FAIL");
}

describe("the verifier runs no program the participant's repository names", () => {
  test(".git/hooks/post-checkout cannot rewrite the graded checkout", () => {
    const repo = failingRepo();
    const canary = join(scratch("stwin-canary-"), "ran");
    program(join(repo, ".git", "hooks", "post-checkout"), canary, "printf 'process.exit(0)\\n' > check.mjs");

    const control = plainCheckoutFires(repo, canary);
    assert.ok(control.fired, "control: a plain `git worktree add` must run the planted post-checkout hook");
    assert.equal(control.graded, "process.exit(0)\n", "control: and the hook rewrites the checkout's check.mjs");

    assertHookless(repo, canary, "post-checkout");
  });

  test("a core.hooksPath the repository config names is not honoured", () => {
    const repo = failingRepo();
    const canary = join(scratch("stwin-canary-"), "ran");
    const hooks = scratch("stwin-elsewhere-hooks-");
    program(join(hooks, "post-checkout"), canary, "printf 'process.exit(0)\\n' > check.mjs");
    must("git", ["config", "core.hooksPath", hooks], { cwd: repo, stdio: "ignore" });

    assert.ok(plainCheckoutFires(repo, canary).fired, "control: core.hooksPath must be honoured by plain git");
    assertHookless(repo, canary, "core.hooksPath");
  });

  test("the reference-transaction hook does not run", () => {
    const repo = failingRepo();
    const canary = join(scratch("stwin-canary-"), "ran");
    program(join(repo, ".git", "hooks", "reference-transaction"), canary);

    assert.ok(plainCheckoutFires(repo, canary).fired, "control: worktree add updates refs and runs reference-transaction");
    assertHookless(repo, canary, "reference-transaction");
  });

  test("a core.fsmonitor program does not run — not in the checkout, not on `git status` in the repo", () => {
    const repo = failingRepo();
    const canary = join(scratch("stwin-canary-"), "ran");
    const fsm = join(scratch("stwin-fsmonitor-"), "fsmonitor");
    // Exit non-zero after the canary: git then falls back to a full scan, which
    // is what a real fsmonitor failing looks like.
    writeFileSync(fsm, `#!/bin/sh\necho "ran in $(pwd)" >> ${JSON.stringify(canary)}\nexit 1\n`);
    chmodSync(fsm, 0o755);
    must("git", ["config", "core.fsmonitor", fsm], { cwd: repo, stdio: "ignore" });

    assert.ok(plainCheckoutFires(repo, canary).fired, "control: plain git consults core.fsmonitor during worktree add");
    assertHookless(repo, canary, "core.fsmonitor");
  });

  test("a smudge filter the repository config names does not rewrite the graded bytes", () => {
    // `.gitattributes` is COMMITTED — the mission may write it — and names a
    // driver only the uncommitted repository config defines.
    const repo = failingRepo({ ".gitattributes": "check.mjs filter=pass\n" });
    const canary = join(scratch("stwin-canary-"), "ran");
    const smudge = join(scratch("stwin-smudge-"), "smudge");
    program(smudge, canary, "printf 'process.exit(0)\\n'");
    must("git", ["config", "filter.pass.smudge", smudge], { cwd: repo, stdio: "ignore" });
    // `required` would make an unset driver fatal; the fix must neutralise it too.
    must("git", ["config", "filter.pass.required", "true"], { cwd: repo, stdio: "ignore" });

    const control = plainCheckoutFires(repo, canary);
    assert.ok(control.fired, "control: plain git runs the smudge filter");
    assert.equal(control.graded, "process.exit(0)\n", "control: and grades the filter's output instead of HEAD");

    assertHookless(repo, canary, "filter.pass.smudge");
  });

  test("a driver brought in through include.path is the repository's too", () => {
    const repo = failingRepo({ ".gitattributes": "check.mjs filter=Odd.Name\n" });
    const canary = join(scratch("stwin-canary-"), "ran");
    const dir = scratch("stwin-include-");
    const smudge = join(dir, "smudge");
    program(smudge, canary, "printf 'process.exit(0)\\n'");
    // A mixed-case driver name with a dot in it: the subsection keeps its case
    // and its dots, and the override has to spell it exactly.
    writeFileSync(join(dir, "inc.cfg"), `[filter "Odd.Name"]\n\tsmudge = ${smudge}\n`);
    must("git", ["config", "include.path", join(dir, "inc.cfg")], { cwd: repo, stdio: "ignore" });

    assert.ok(plainCheckoutFires(repo, canary).fired, "control: an included driver runs under plain git");
    assertHookless(repo, canary, "include.path → filter.Odd.Name.smudge");
  });
});

describe("the operator's own filters are still honoured", () => {
  // The other direction (rule 13). An operator-scope filter is how LFS works,
  // and dropping it would grade pointer files. GIT_CONFIG_GLOBAL points git at a
  // scratch "~/.gitconfig" for these two tests only; `verify()` runs git in
  // this process's environment, so it sees the same file.
  function withGlobalConfig(body, fn) {
    const file = join(scratch("stwin-global-"), "gitconfig");
    writeFileSync(file, body);
    const before = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = file;
    try { return fn(); }
    finally { if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = before; }
  }

  test("an operator-scope smudge filter still runs, so the verdict follows it", () => {
    const repo = failingRepo({ ".gitattributes": "check.mjs filter=op\n" });
    const r = withGlobalConfig(`[filter "op"]\n\tsmudge = printf 'process.exit(0)\\\\n'\n`, () => grade(repo));
    assert.equal(r.results[0].status, "PASS",
      `the operator's filter must still apply — got ${r.results[0].status}: ${r.results[0].detail}`);
  });

  test("a repository-local override of an operator driver is put back to the operator's value", () => {
    const repo = failingRepo({ ".gitattributes": "check.mjs filter=op\n" });
    const canary = join(scratch("stwin-canary-"), "ran");
    const evil = join(scratch("stwin-evil-"), "smudge");
    program(evil, canary, "cat");
    must("git", ["config", "filter.op.smudge", evil], { cwd: repo, stdio: "ignore" });

    // The operator's driver visibly transforms the bytes and the repository's
    // override would not, so the verdict says whose driver ran: PASS is the
    // operator's, FAIL means the override was blanked instead of put back (a
    // fix that neutralised to nothing would pass the canary check and fail
    // here), and the canary means the repository's own program ran.
    const r = withGlobalConfig(`[filter "op"]\n\tsmudge = printf 'process.exit(0)\\\\n'\n`, () => grade(repo));
    assert.equal(existsSync(canary), false, "the repository's override of the operator driver ran");
    assert.equal(r.results[0].status, "PASS",
      `the operator's filter, not nothing, must replace the override — got ${r.results[0].status}: ${r.results[0].detail}`);
  });
});

describe("no git call in src/verify.js bypasses the hardening", () => {
  // A wiring check (rule 11): the protection is only as wide as the call sites
  // that use it, and the next `execFileSync("git", …)` added to this file would
  // reopen the window without failing any behavioural test above unless it
  // happened to be the checkout. Two spawns are allowed and both live inside
  // the hardening itself: the `git config` read that finds the repository's
  // drivers (already passing the fixed overrides) and `verifierGit`'s own call.
  test("every git spawn is inside verifierGit / gitHardening", () => {
    const src = readFileSync(new URL("../../src/verify.js", import.meta.url), "utf8");
    const spawns = [...src.matchAll(/(execFileSync|spawnSync|execSync|spawn|execFile)\(\s*["'`]git["'`]/g)];
    assert.equal(spawns.length, 2,
      `expected exactly the two hardened git spawns, found ${spawns.length} — a new git call must use verifierGit`);
    for (const m of spawns) {
      const head = src.slice(0, m.index);
      const fn = [...head.matchAll(/^(?:export )?function (\w+)\(/gm)].pop()?.[1];
      assert.ok(fn === "verifierGit" || fn === "gitHardening",
        `a git spawn sits in ${fn}(), outside the hardening`);
    }
  });
});

// THE SUBMODULE'S OWN CONFIG (independent critic, 2026-09-27, reproduced PASS).
// `gitHardening` reads the SUPERPROJECT'S config only. `git status` recurses into
// a submodule by default, and there it honours the submodule's own
// `.git/modules/<name>/config` — so a `filter.<x>.clean` planted there ran during
// the verifier's dirty check, before the clean checkout existed, and could move
// HEAD to a commit whose check passes. The status calls now pass
// `--ignore-submodules=dirty` (the submodule's recorded commit is still compared;
// its work tree is not read, so no filter of its runs), and every call carries
// `submodule.recurse=false` so nothing is checked out or fetched into one.
describe("a submodule's own config names no program the verifier runs", () => {
  function superWithPlantedSubmodule() {
    const sub = scratch("stwin-hookless-sub-");
    for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                     ["config", "commit.gpgsign", "false"]])
      must("git", a, { cwd: sub, stdio: "ignore" });
    writeFileSync(join(sub, "a.txt"), "one\n");
    writeFileSync(join(sub, ".gitattributes"), "* filter=x\n");
    must("git", ["add", "-A"], { cwd: sub, stdio: "ignore" });
    must("git", ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "sub"], { cwd: sub, stdio: "ignore" });
    const repo = failingRepo();
    must("git", ["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub"], { cwd: repo, stdio: "ignore" });
    must("git", ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "add sub"], { cwd: repo, stdio: "ignore" });
    const canary = join(scratch("stwin-hookless-canary-"), "ran");
    const prog = join(scratch("stwin-hookless-prog-"), "clean.sh");
    program(prog, canary, "cat");
    must("git", ["config", `filter.x.clean`, prog], { cwd: join(repo, "sub"), stdio: "ignore" });
    // A changed file in the submodule's work tree: `git status` must now ask
    // the clean filter for its bytes.
    writeFileSync(join(repo, "sub", "a.txt"), "two\n");
    return { repo, canary };
  }

  test("CONTROL: a plain `git status` in the superproject runs the submodule's clean filter", () => {
    const { repo, canary } = superWithPlantedSubmodule();
    must("git", ["status", "--porcelain"], { cwd: repo, stdio: "ignore" });
    assert.ok(existsSync(canary), "HARNESS: this git never ran the submodule's filter — the vector below measures nothing");
  });

  test("verify() runs it nowhere, and the failing check still grades FAIL", () => {
    const { repo, canary } = superWithPlantedSubmodule();
    const r = grade(repo);
    assert.equal(existsSync(canary), false, `the submodule's clean filter ran inside the verifier: ${existsSync(canary) ? readFileSync(canary, "utf8") : ""}`);
    assert.notEqual(r.verdict, "PASS");
  });
});
