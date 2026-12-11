// A directory made inside the repository is a write, not an opaque shell.
//
// THE DEFECT, MEASURED 2026-10-03 ON TWO LIVE SINGLE-STREAM FLEET RUNS
// (evidence kept off-tree at ~/stwin-lanes/gate-measure/evidence/). The only
// `shell.run` that queued a human in either stream was, verbatim:
//
//     mkdir -p <stream worktree>/src/money
//
// `ls` was already `file.read`. `mkdir` was in no table, so it classified
// `shell.run` / IRREVERSIBLE, R1 in `src/twin.js` (`never-irreversible`) sent it
// to a human at any confidence, and the stream stopped for a directory.
//
// WHY A NAME AND NOT AN EXCEPTION. The `Write` tool already creates every
// missing parent directory of the file it writes, and that call is
// `file.write` / REVERSIBLE, ALLOWed by `routine-development`. A `mkdir` whose
// every operand lands inside the governed tree, outside the runtime's custody,
// and through no symlink is strictly LESS than that — a directory with no
// content. So it is given the kind the runtime already uses for the in-repo
// write, `file.write`, and nothing new: no kind, no band, no policy rule.
//
// AGENTS.md calls argv-level reclassification "untried and dangerous, and if
// taken must reject anything it cannot fully decompose". This file is that
// sentence as a corpus. The accepted shape is ONE simple command —
//
//     mkdir [-p] OPERAND...       OPERAND ∈ [A-Za-z0-9._/-]+, no leading `-`
//
// — and the whole command string must BE that command: no operator, no
// redirection (not even the `/dev/null` discard the read path tolerates), no
// substitution, no quoting, no glob, no tilde, no `=`, no env assignment, no
// `cd` prefix, no comment, no backslash, no second line. Everything else keeps
// its old answer, `shell.run` / IRREVERSIBLE, which is the half of this file
// that must never go green by accident.
//
// DECISIONS THIS FILE STATES, so nobody has to infer them:
//   · `/bin/mkdir` is accepted — the root-owned location, the same rule
//     `classifySegment` already applies to every path-qualified program. No
//     other spelling is: `MKDIR` (APFS is case-insensitive, so it may well run
//     /bin/mkdir, but a classifier that decides by case-folding a program name
//     is guessing), `/usr/bin/mkdir`, `./mkdir`, `\mkdir`, `command mkdir`.
//   · `mkdir -p "a b"` is refused. A quote is a thing the shell removes and
//     this classifier does not parse. The cost, stated: a repository whose
//     ABSOLUTE path contains a space (the iCloud checkout) never gets the
//     absolute form reclassified, because the agent must quote it. The relative
//     form still is; fleet worktrees are not under such a path.
//   · Several operands are accepted, and the effect names every one of them —
//     the probe (`dirs_exist`) asks about all of them, never only the first.
//   · `..` is refused as a path COMPONENT anywhere, even where it would
//     normalise back inside. `a/..` means "the parent of whatever `a` turns out
//     to be", and that is a filesystem question the token cannot answer.
//   · The runtime's custody is compared case-insensitively: `.GIT/refs/x` is
//     `.git/refs/x` on the filesystem this runs on (APFS, case-insensitive by
//     default). The rows that hold it are the ones NO protected-path entry also
//     catches — `.Stwin/x`, `.CLAUDE/x`, `.GIT/refs/x`, `Node_Modules/x` — so
//     that dropping the case fold in `mkdirTargets` turns this file red (an
//     independent review found `.GIT/hooks` alone was also refused by
//     `.git/hooks/` in the protected list, and the fold could be removed green).
//   · "Inside the root" is a PATH boundary, not a string prefix: a sibling that
//     shares the root's spelling (`<root>x/y`, `<root>-evil/y`) is outside, as
//     spelled and under the realpath. Same review: the `/` in
//     `startsWith(r + "/")` could be dropped with this file green.
//   · A tool input that names its own working directory (`working_directory`,
//     `workingDirectory`, `cwd`, `directory`) is refused: the shell runs there,
//     not at the hook's cwd, and a relative operand would be resolved against
//     the wrong root. Presence refuses, whatever the value.
//   · `.stwin` ABOVE the root does not count. A fleet stream's worktree lives at
//     `<repo>/.stwin/fleet/worktrees/<name>`, and that is exactly the measured
//     command; only components INSIDE the governed root are checked.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { classifyShell, effectSpecForTool, EFFECT_BANDS } from "../../hooks/lib.mjs";
import { ADAPTERS, classify } from "../../src/adapters.js";
import { probe } from "../../src/effects.js";
import { Policy } from "../../src/policy.js";
import { decide } from "../../src/twin.js";

let base, repo, outside, stream;

before(() => {
  base = mkdtempSync(join(tmpdir(), "mkdir-in-repo-"));
  repo = join(base, "repo");
  outside = join(base, "outside");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, ".git", "refs"), { recursive: true });
  // The runtime's own directories, present as they are in a governed repo, so a
  // case-folded spelling of them names a directory that EXISTS on APFS.
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  mkdirSync(join(repo, ".claude"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  // An in-tree symlink that points OUT of the tree — a checked-out repository
  // may carry one, and `mkdir -p link/x` would create `outside/x`.
  symlinkSync(outside, join(repo, "link"));
  // An in-tree symlink that points back IN. Refused all the same: the rule is
  // "no existing ancestor is a symlink", not "no symlink that leaves".
  symlinkSync(join(repo, "src"), join(repo, "inlink"));
  // A regular file where a directory would have to be.
  writeFileSync(join(repo, "afile"), "x");
  // The measured shape: a stream worktree governed in its own right, sitting
  // under the parent repository's `.stwin/`.
  stream = join(base, "parent", ".stwin", "fleet", "worktrees", "alpha");
  mkdirSync(join(stream, "src"), { recursive: true });
});

after(() => { rmSync(base, { recursive: true, force: true }); });

const shell = (cmd, r = repo) => classifyShell(cmd, r);

describe("the one shape that is a write inside the tree", () => {
  test("`mkdir -p src/money` — the measured command, relative form", () => {
    const c = shell("mkdir -p src/money");
    assert.equal(c.kind, "file.write");
    assert.equal(c.reversibility, "REVERSIBLE");
    assert.deepEqual(c.target, { dirs: ["src/money"] });
  });

  test("`mkdir -p <root>/src/money` — the measured command, absolute form", () => {
    const c = shell(`mkdir -p ${repo}/src/money`);
    assert.equal(c.kind, "file.write");
    assert.deepEqual(c.target, { dirs: ["src/money"] });
  });

  test("the measured command against a stream worktree under `<repo>/.stwin/fleet/worktrees/alpha`", () => {
    // The `.stwin` here is ABOVE the governed root, and the root is what the
    // custody check is about. Refusing this would refuse the one command the
    // fleet measurement found.
    const c = shell(`mkdir -p ${stream}/src/money`, stream);
    assert.equal(c.kind, "file.write");
    assert.deepEqual(c.target, { dirs: ["src/money"] });
  });

  test("the realpath spelling of an aliased root is the same root (macOS /var → /private/var)", (t) => {
    const real = realpathSync(repo);
    if (real === repo) { t.skip("tmpdir is not aliased on this machine — NOT_MEASURED here"); return; }
    const c = shell(`mkdir -p ${real}/src/money`);
    assert.equal(c.kind, "file.write");
    assert.deepEqual(c.target, { dirs: ["src/money"] });
  });

  test("no `-p`, and several operands — every operand is named", () => {
    assert.deepEqual(shell("mkdir src/a").target, { dirs: ["src/a"] });
    const c = shell("mkdir -p src/a ./src/b docs");
    assert.equal(c.kind, "file.write");
    assert.deepEqual(c.target, { dirs: ["src/a", "src/b", "docs"] });
  });

  test("`/bin/mkdir` is the root-owned spelling and is accepted", () => {
    assert.equal(shell("/bin/mkdir -p src/money").kind, "file.write");
  });

  test("an existing in-tree directory is still a write (mkdir -p on it is a no-op)", () => {
    assert.equal(shell("mkdir -p src").kind, "file.write");
  });

  test("the hook builds the effect the adapter table can probe", () => {
    const spec = effectSpecForTool("Bash", { command: "mkdir -p src/money" }, repo);
    assert.equal(spec.kind, "file.write");
    assert.equal(spec.reversibility, "REVERSIBLE");
    assert.deepEqual(spec.target, { command: "mkdir -p src/money", dirs: ["src/money"] });
    assert.match(spec.idempotencyKey, /^hook:shell:[0-9a-f]{12}$/);
  });

  test("the shipped policy ALLOWs it under the rule that already ALLOWs file.write", () => {
    const policy = Policy.load(new URL("../../stwin.policy.json", import.meta.url));
    const spec = effectSpecForTool("Bash", { command: "mkdir -p src/money" }, repo);
    const d = policy.evaluate(spec);
    assert.equal(d.decision, "ALLOW");
    assert.equal(d.rule, "routine-development");
  });
});

describe("the witness asks about every directory, and only directories", () => {
  test("the adapter names `dirs_exist` for a mkdir target, and file_exists for an ordinary write", () => {
    assert.deepEqual(ADAPTERS["file.write"].probe({ dirs: ["src/a", "src/b"] }),
      { type: "dirs_exist", dirs: ["src/a", "src/b"] });
    assert.deepEqual(ADAPTERS["file.write"].probe({ path: "src/x.js" }),
      { type: "file_exists", path: "src/x.js" });
  });

  test("COMMITTED only when every named directory exists as a directory", () => {
    const eff = classify({ kind: "file.write", target: { command: "mkdir -p q/r q/s", dirs: ["q/r", "q/s"] } }, { repo });
    assert.equal(probe(eff, repo).outcome, "FAILED", "nothing created yet");
    mkdirSync(join(repo, "q", "r"), { recursive: true });
    const half = probe(eff, repo);
    assert.equal(half.outcome, "FAILED", "one of two is not the effect");
    assert.match(half.evidence, /q\/s/);
    mkdirSync(join(repo, "q", "s"));
    assert.equal(probe(eff, repo).outcome, "COMMITTED");
  });

  test("a regular file where the directory should be is not the effect", () => {
    const eff = classify({ kind: "file.write", target: { dirs: ["afile"] } }, { repo });
    assert.equal(probe(eff, repo).outcome, "FAILED");
  });

  test("a malformed or escaping dirs list cannot be answered, so it is UNKNOWN, never COMMITTED", () => {
    for (const dirs of [[], [""], ["../outside"], ["/etc"], [42]]) {
      const eff = classify({ kind: "file.write", target: { dirs } }, { repo });
      assert.equal(probe(eff, repo).outcome, "UNKNOWN", JSON.stringify(dirs));
    }
  });
});

describe("everything it cannot fully decompose stays shell.run / IRREVERSIBLE", () => {
  const refused = () => [
    // ── leaves the tree ─────────────────────────────────────────────────────
    ["mkdir -p ../x", "a parent of the root"],
    [`mkdir -p ${outside}/x`, "absolute, outside the root"],
    ["mkdir -p /tmp/x", "absolute, outside the root"],
    ["mkdir -p src/../../x", "`..` that walks out"],
    ["mkdir -p src/../src/x", "`..` that would normalise back in — still refused"],
    ["mkdir -p .", "the root itself names nothing new"],
    ["mkdir -p link/x", "a symlinked ancestor pointing outside"],
    ["mkdir -p link", "the operand itself is a symlink"],
    ["mkdir -p inlink/x", "a symlinked ancestor, even one pointing back in"],
    ["mkdir -p afile/x", "an existing ancestor that is not a directory"],
    ["mkdir -p afile", "the operand exists as a file"],
    [`mkdir -p ${repo}x/y`, "a sibling sharing the root's prefix — a path boundary, not a string prefix"],
    [`mkdir -p ${repo}-evil/y`, "a sibling sharing the root's prefix, with a separator-like tail"],
    [`mkdir -p ${repo}xx/y`, "a sibling sharing the root's prefix, two characters on"],
    [`mkdir -p ${realpathSync(repo)}x/y`, "a sibling of the REAL root"],
    [`mkdir -p ${realpathSync(repo)}-evil/y`, "a sibling of the REAL root, separator-like tail"],
    // ── the runtime's custody ───────────────────────────────────────────────
    ["mkdir -p .git/hooks", ".git"],
    ["mkdir -p .GIT/hooks", ".git, case-folded"],
    // The fold rows no protected-path entry also refuses — these hold the
    // `.toLowerCase()` in `mkdirTargets` and nothing else does.
    ["mkdir -p .GIT/refs/x", ".git, case-folded, outside every protected entry"],
    ["mkdir -p .Git/x", ".git, mixed case"],
    ["mkdir -p .Stwin/x", ".stwin, case-folded"],
    ["mkdir -p .STWIN/fleet", ".stwin, upper case"],
    ["mkdir -p .CLAUDE/x", ".claude, case-folded"],
    ["mkdir -p .Claude/commands", ".claude, mixed case"],
    ["mkdir -p Node_Modules/x", "node_modules, case-folded"],
    ["mkdir -p sub/.Git/x", "a nested repository's .git, case-folded"],
    ["mkdir -p sub/.git/hooks", "a nested repository's .git"],
    ["mkdir -p .stwin/x", ".stwin"],
    ["mkdir -p .claude/agents/x", ".claude/agents"],
    ["mkdir -p .claude/x", ".claude"],
    ["mkdir -p node_modules/.bin", "node_modules"],
    ["mkdir -p pkg/node_modules/x", "a nested node_modules"],
    ["mkdir -p .husky", "a protected path"],
    ["mkdir -p contract.json", "a protected file name squatted as a directory"],
    ["mkdir -p docs/.npmrc", "a protected name anywhere in the command"],
    ["mkdir -p .HUSKY", "a protected path, case-folded"],
    ["mkdir -p CONTRACT.JSON", "a protected file name, case-folded"],
    ["mkdir -p docs/.NPMRC", "a protected name anywhere, case-folded"],
    // ── composition and shell syntax ────────────────────────────────────────
    ["mkdir -p a && rm -rf b", "&&"],
    ["mkdir -p a; x", ";"],
    ["mkdir -p a || x", "||"],
    ["mkdir -p a | x", "|"],
    ["mkdir -p a &", "background"],
    ["mkdir -p a\nrm -rf b", "a newline-separated second command"],
    ["mkdir -p a\nmkdir -p b", "two mkdirs on two lines are two commands"],
    ["mkdir -p a\r", "a carriage return"],
    ["mkdir -p $(x)", "$( substitution"],
    ["mkdir -p `x`", "backtick substitution"],
    ["mkdir -p $HOME/x", "$ expansion"],
    ["mkdir -p ${X}/y", "${ expansion"],
    ["mkdir -p ~/x", "tilde expansion"],
    ["mkdir -p =ls", "zsh `=` expansion"],
    ["mkdir -p a*", "glob"],
    ["mkdir -p a?", "glob"],
    ["mkdir -p [ab]", "glob"],
    ["mkdir -p {a,b}", "brace expansion"],
    ["mkdir -p \"a b\"", "double quotes — decided: refused"],
    ["mkdir -p 'a'", "single quotes"],
    ["mkdir -p a\\ b", "backslash"],
    ["mkdir -p a 2>/dev/null", "even the discard the read path tolerates"],
    ["mkdir -p a 2>&1", "fd duplication"],
    ["mkdir -p a > f", "redirection"],
    ["mkdir -p a # c", "a trailing comment"],
    ["# c\nmkdir -p a", "a leading comment line"],
    ["X=1 mkdir -p a", "an env assignment"],
    ["CI=1 mkdir -p a", "even a harmless one"],
    [`cd ${repo} && mkdir -p a`, "a governed `cd` prefix — not ONE simple command"],
    // ── flags ───────────────────────────────────────────────────────────────
    ["mkdir -m 777 a", "-m"],
    ["mkdir -pm 777 a", "-pm"],
    ["mkdir -p -m 777 a", "-p then -m"],
    ["mkdir -p -v a", "-v"],
    ["mkdir -p -p a", "-p twice"],
    ["mkdir -p -- a", "--"],
    ["mkdir a -p", "a flag after an operand"],
    ["mkdir --parents a", "a long flag"],
    ["mkdir -p", "no operand"],
    ["mkdir", "no operand at all"],
    // ── spellings of the program ────────────────────────────────────────────
    ["MKDIR -p a", "upper case — decided: refused"],
    ["Mkdir -p a", "mixed case"],
    ["/usr/bin/mkdir -p a", "a root-owned path that is not the one named"],
    ["./mkdir -p a", "a repo-local program"],
    ["/tmp/mkdir -p a", "a user-writable location"],
    ["/bin/../tmp/mkdir -p a", "`..` in the program path"],
    ["\\mkdir -p a", "an escaped program name"],
    ["command mkdir -p a", "a wrapper"],
    ["sudo mkdir -p a", "a wrapper that changes the user"],
    ["mkdirx -p a", "a different program"],
  ];

  test("each refusal is shell.run, IRREVERSIBLE, band 5", () => {
    for (const [cmd, why] of refused()) {
      const c = shell(cmd);
      assert.equal(c.kind, "shell.run", `${JSON.stringify(cmd)} (${why}) was given a name`);
      assert.equal(c.reversibility, "IRREVERSIBLE", `${JSON.stringify(cmd)} (${why})`);
      assert.equal(EFFECT_BANDS[c.kind], 5);
    }
  });

  test("no repository, no reclassification — there is no root to be inside", () => {
    assert.equal(classifyShell("mkdir -p src/money", null).kind, "shell.run");
    assert.equal(classifyShell("mkdir -p src/money").kind, "shell.run");
  });

  test("a repository root that does not exist cannot contain anything", () => {
    assert.equal(classifyShell("mkdir -p src/money", join(base, "nowhere")).kind, "shell.run");
  });

  test("an operand list past the cap is refused rather than walked", () => {
    const many = Array.from({ length: 65 }, (_, i) => `d${i}`).join(" ");
    assert.equal(shell(`mkdir -p ${many}`).kind, "shell.run");
  });
});

describe("shell.run is untouched: still IRREVERSIBLE, still a human for everything else", () => {
  test("the adapter table still calls shell.run IRREVERSIBLE", () => {
    assert.equal(ADAPTERS["shell.run"].reversibility, "IRREVERSIBLE");
  });

  test("the shipped policy still sends shell.run to a human, and the Twin still abstains on it", () => {
    const policy = Policy.load(new URL("../../stwin.policy.json", import.meta.url));
    for (const cmd of ["mkdir -p ../x", "mkdir -p a && rm -rf b", "rm -rf src", "touch src/x", "mkdir -m 777 a"]) {
      const spec = effectSpecForTool("Bash", { command: cmd }, repo);
      assert.equal(spec.kind, "shell.run", cmd);
      const d = policy.evaluate(spec);
      assert.equal(d.decision, "REQUIRE_APPROVAL", `${cmd} reached ${d.decision} via ${d.rule}`);
      const twin = decide({}, [], { effect: classify(spec, { repo }), policyDecision: d.decision });
      assert.equal(twin.outcome, "abstain", cmd);
      assert.equal(twin.rule, "never-irreversible", cmd);
    }
  });

  test("a tool input that names its own working directory is not resolved against the hook's cwd", () => {
    // Cursor's `Shell` (and any vendor field this repository does not control)
    // may run the command somewhere other than the hook's `cwd`. A relative
    // operand would then land outside the root this classifier bounded it by.
    // Presence refuses, whatever the value — even the root itself.
    for (const field of ["working_directory", "workingDirectory", "cwd", "directory"]) {
      for (const where of [outside, repo, "sub"]) {
        for (const tool of ["Bash", "Shell"]) {
          const spec = effectSpecForTool(tool, { command: "mkdir -p src/money", [field]: where }, repo);
          assert.equal(spec.kind, "shell.run", `${tool} ${field}=${where}`);
          assert.equal(spec.reversibility, "IRREVERSIBLE", `${tool} ${field}=${where}`);
          assert.deepEqual(spec.target, { command: "mkdir -p src/money" }, `${tool} ${field}=${where}`);
        }
      }
    }
    // …and without the field, the same call is the write (the control).
    assert.equal(effectSpecForTool("Shell", { command: "mkdir -p src/money" }, repo).kind, "file.write");
  });

  test("a mkdir with `run_in_background` is still the backgrounded shell.run", () => {
    const spec = effectSpecForTool("Bash", { command: "mkdir -p src/money", run_in_background: true }, repo);
    assert.equal(spec.kind, "shell.run");
    assert.equal(spec.reversibility, "IRREVERSIBLE");
  });

  test("file.write is on no subsumption chain: mkdir composed with a read is still unknown", () => {
    // Belt to the single-command rule's braces: if the raw-equality check were
    // ever dropped, `collapseBand` must still refuse to merge a write with a
    // read, because no argued chain contains both.
    assert.equal(shell("mkdir -p src/a && ls src").kind, "shell.run");
    assert.equal(shell("ls src; mkdir -p src/a").kind, "shell.run");
  });
});
