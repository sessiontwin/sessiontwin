// A symlinked path is not a different repository.
//
// `pre-tool.mjs` asks "were these hooks installed for the tree I am running in?"
// and, if not, **fails open** — deliberately, because a hook that blocks when it
// is uncertain locks the operator out of the session they would use to fix it.
//
// The policy is right. The comparison feeding it was not: it used `resolve()`,
// which normalises `..` and makes a path absolute but **does not follow
// symlinks**. On macOS `/tmp` and `/var` ARE symlinks — to `/private/tmp` and
// `/private/var`. So a repository under any `mktemp -d` is recorded by
// `hooks install` as `/var/folders/…` while Claude Code reports its cwd as
// `/private/var/folders/…`, the two strings differ, the hook concludes "wrong
// repository", and governance silently disappears for the entire session.
//
// Measured while building the Super Agent: a session that really edited files
// produced **zero `EffectProposed`**. Twice. Nothing refused anything; the hook
// simply announced it was not governing this tree and waved every later tool call
// through. That is the worst shape a guard can take — not absent, not failing,
// but present and inert.
//
// This is the one class `stwin/CLAUDE.md` rule 11 asks about directly: *what input
// makes this check stop being a check rather than fail?* The answer was "a path
// spelled the other legal way", and on macOS that is every temp directory.
//
// The test drives the real `pre-tool.mjs` as a child process, the way Claude Code
// invokes it, because the defect lives in the wiring and not in a function.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, cpSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { touchesRuntime, effectSpecForTool } from "../../hooks/lib.mjs";
import { secondSpelling, hasNativeAlias } from "../helpers/alias.js";

const HOOKS = fileURLToPath(new URL("../../hooks/", import.meta.url));
const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

/** A repo with the hooks installed, and `config.json.repo` written as `spelling`. */
function repoWithHooksInstalledAs(spelling) {
  const real = realpathSync(mkdtempSync(join(tmpdir(), "stwin-tree-")));
  scratch.push(real);
  execFileSync("git", ["init", "-q"], { cwd: real });
  const dest = join(real, ".stwin", "hooks");
  mkdirSync(dest, { recursive: true });
  for (const f of ["pre-tool.mjs", "post-tool.mjs", "lib.mjs"]) {
    cpSync(join(HOOKS, f), join(dest, f));
  }
  writeFileSync(
    join(dest, "config.json"),
    JSON.stringify({ stwin: "/nonexistent/stwin.js", repo: spelling(real), installedAt: new Date().toISOString() }),
  );
  return real;
}

/** Invoke the hook exactly as Claude Code does: JSON on stdin, cwd = the repo. */
function runHook(repo, toolInput = { file_path: "a.txt", content: "x" }) {
  const r = spawnSync(process.execPath, [join(repo, ".stwin", "hooks", "pre-tool.mjs")], {
    cwd: repo,
    input: JSON.stringify({ cwd: repo, tool_name: "Write", tool_input: toolInput }),
    encoding: "utf8",
  });
  return { stderr: r.stderr || "", status: r.status };
}

const NOT_GOVERNING = /are not governing/;

describe("the same tree, spelled two ways, is still governed", () => {
  test("REGRESSION: a /private-prefixed install still governs the /var spelling", (t) => {
    // The exact macOS case. `hooks install` recorded the unresolved spelling;
    // the agent reports the resolved one. Same directory, two legal names.
    //
    // The second name used to be spelled by hand, `real.replace(/^\/private/,
    // "")`, which on a platform without that alias returns its input — and
    // then this test is "the plain case" wearing a REGRESSION label, green
    // about nothing. `secondSpelling` supplies the platform's alias where it
    // exists and builds a symlink where it does not, and proves the pair
    // differs before handing it back (test/helpers/alias.js).
    let spelling;
    const repo = repoWithHooksInstalledAs((real) => {
      spelling = secondSpelling(real);
      return spelling.aliased;
    });
    t.diagnostic(`second spelling: ${spelling.native ? "the platform's own alias" : "a symlink built for this test"} — ${spelling.aliased}`);
    assert.notEqual(spelling.aliased, repo, "harness failure — the install was recorded under the same spelling the agent reports, so nothing here is a regression test");
    const { stderr } = runHook(repo);
    assert.doesNotMatch(
      stderr, NOT_GOVERNING,
      "the hook disowned its own repository because /var and /private/var are spelled differently — " +
      "governance is silently off for the whole session",
    );
  });

  test("the plain case still governs", () => {
    const repo = repoWithHooksInstalledAs((real) => real);
    assert.doesNotMatch(runHook(repo).stderr, NOT_GOVERNING);
  });

  test("a trailing slash is the same tree", () => {
    const repo = repoWithHooksInstalledAs((real) => `${real}/`);
    assert.doesNotMatch(runHook(repo).stderr, NOT_GOVERNING);
  });

  test("a `..` detour is the same tree", () => {
    const repo = repoWithHooksInstalledAs((real) => join(real, "sub", ".."));
    assert.doesNotMatch(runHook(repo).stderr, NOT_GOVERNING);
  });

  test("a GENUINELY different repository is still disowned, loudly", () => {
    // The fail-open policy exists for a real case and must survive the fix — a
    // `.stwin` copied between trees has no verdict to enforce here.
    const other = realpathSync(mkdtempSync(join(tmpdir(), "stwin-other-")));
    scratch.push(other);
    const repo = repoWithHooksInstalledAs(() => other);
    const { stderr, status } = runHook(repo);
    assert.match(stderr, NOT_GOVERNING, "a foreign install must still be disowned");
    assert.equal(status, 0, "and it must still fail OPEN — blocking locks the operator out");
  });

  test("the fix is realpath, not a string prefix trick", (t) => {
    // Guards the guard: if someone 'fixes' this by stripping "/private", the
    // premise below stops holding and this test should be revisited, not deleted.
    //
    // The premise is a fact about macOS. Where `/tmp` is a plain directory
    // there is no `/private` to strip and this assertion could only report a
    // fact about the host — so it says so and stands down. It does NOT mean
    // the string-prefix trick is unguarded there: the REGRESSION test above
    // and "the real hook refuses it as a process" below now attack through
    // an alias that does not begin with `/private`, which a strip-the-prefix
    // "fix" cannot satisfy on any platform.
    if (!hasNativeAlias("/tmp")) {
      t.skip("UNVERIFIED on this platform: /tmp is not a symlink here, so the /private premise has nothing to hold against");
      return;
    }
    assert.equal(realpathSync("/tmp"), "/private/tmp",
      "this suite's premise is that /tmp is a symlink on this platform");
  });
});

// ── THE SAME DEFECT, ONE FUNCTION OVER — found by an independent seam audit ──
//
// `sameTree()` above was fixed. `relPath()` — in the same file, in the same
// import list — was not, and it is what `touchesRuntime()` compares against the
// protected set. So the runtime asked the tree question in the branch that
// decides "is this my repository?" and the STRING question in the branch that
// decides "is this my own governance being overwritten?".
//
// That is the more dangerous half. The first fails open loudly and disables
// governance for a session; the second AUTHORISES the overwrite of `lib.mjs`
// and records it as an ordinary `file.write`/REVERSIBLE, which the shipped
// policy ALLOWs. Reproduced against this build before the fix:
//
//     repo=/private/var/…   path=/private/var/….stwin/hooks/lib.mjs
//         -> writing .stwin/hooks/lib.mjs                       (refused, exit 2)
//     repo=/private/var/…   path=/var/….stwin/hooks/lib.mjs     SAME FILE
//         -> null                                               (allowed, exit 0)
//         effect: {"kind":"file.write","target":{"path":"../../../../../../../var/…/lib.mjs"},
//                  "reversibility":"REVERSIBLE"}
//
// One aliased Write and the participant owns the module that decides whether it
// is governed at all — and every `mktemp -d` repository on macOS, which is how
// this project's own demo, night and attack suites run, has both spellings
// available for free.
//
// The check lives on `relPath` rather than in `touchesRuntime`, because
// `effectSpecForTool` uses it too: the same write reached the ledger under two
// different `target.path` values, which is two identities for one effect.
describe("the tamper guard compares trees, not strings", () => {
  /** A repo, its two legal spellings, and a protected path under each. */
  function twoSpellings() {
    const real = realpathSync(mkdtempSync(join(tmpdir(), "stwin-alias-")));
    scratch.push(real);
    // Was `real.replace(/^\/private/, "")` — the macOS alias spelled by hand,
    // and on Linux the same string twice, so every assertion below compared a
    // path to itself and passed. `secondSpelling` builds a symlink alias where
    // the platform offers none, and proves the pair differs and resolves to
    // one tree before returning it.
    const { aliased, native } = secondSpelling(real);
    return { real, aliased, native, differ: real !== aliased };
  }

  // THREE-CASE OBSERVABLE — the value is `touchesRuntime(...)`:
  //   healthy   both spellings of a protected path -> a "writing …" reason
  //   broken    the aliased spelling               -> null, and the write is ALLOWED
  //   crashed   the two spellings are identical    -> asserted as a harness failure

  test("harness: this platform really does offer two spellings", (t) => {
    const { real, aliased, native, differ } = twoSpellings();
    t.diagnostic(`second spelling: ${native ? "the platform's own alias" : "a symlink built for this test"} — ${aliased}`);
    assert.equal(differ, true,
      "harness failure — the two spellings are one string, so nothing below can distinguish anything");
    assert.equal(realpathSync(aliased), real,
      "harness failure — the second spelling names a different tree, so a refusal below would be for the wrong reason");
  });

  const PROTECTED_UNDER_TEST = [
    ".stwin/hooks/lib.mjs", ".stwin/hooks/pre-tool.mjs", ".claude/settings.json",
    ".stwin/events.jsonl", "stwin.policy.json", ".mcp.json", ".git/hooks/pre-commit",
  ];

  test("a protected path spelled through a symlink is still the protected path", () => {
    const { real, aliased } = twoSpellings();
    for (const p of PROTECTED_UNDER_TEST) {
      assert.ok(touchesRuntime("Write", { file_path: join(aliased, p) }, real),
        `${p} spelled as ${join(aliased, p)} was NOT refused — one aliased Write buys an ungoverned session`);
      // …and the mirror image: hooks installed under the /var spelling, tool
      // call under the resolved one. Both directions occur in practice, because
      // which spelling appears depends on whether the path came from
      // `hooks install` or from the agent's own cwd report.
      assert.ok(touchesRuntime("Write", { file_path: join(real, p) }, aliased),
        `${p} was not refused when the REPO carried the aliased spelling`);
    }
  });

  test("every tool, not just Write — the aliased path is not a tool-specific hole", () => {
    const { real, aliased } = twoSpellings();
    const p = join(aliased, ".stwin", "hooks", "lib.mjs");
    for (const [tool, input] of [
      ["Edit", { file_path: p }], ["MultiEdit", { file_path: p }],
      ["NotebookEdit", { notebook_path: p }],
      ["mcp__filesystem__write_file", { path: p }],
      ["SomeToolInventedNextYear", { destination: p }],
    ]) {
      assert.ok(touchesRuntime(tool, input, real), `${tool} reached ${p} through the alias`);
    }
  });

  test("an in-repo symlink does not launder a write either", () => {
    // `relPath` is a string reducer, so it could not see a symlink in EITHER
    // direction. Creating this link costs one approval (`ln` classifies
    // `shell.run`, which the default policy gates) — recorded rather than
    // claimed as impossible, because the cost is one human "yes", not a
    // barrier.
    const { real } = twoSpellings();
    mkdirSync(join(real, ".stwin", "hooks"), { recursive: true });
    symlinkSync(join(real, ".stwin"), join(real, "alias"));
    assert.ok(touchesRuntime("Write", { file_path: join(real, "alias", "hooks", "lib.mjs") }, real),
      "a symlink inside the repository renamed the governance out of the protected set");
    // …and the link's creation is itself gated, so this is a two-step attack
    // with a human in the middle.
    assert.equal(effectSpecForTool("Bash", { command: "ln -s .stwin alias" }, real).kind, "shell.run");
  });

  test("one write is one identity, whichever spelling names it", () => {
    // The second consequence, and the reason the fix belongs on `relPath`
    // rather than inside the tamper check: `effectSpecForTool` uses the same
    // reducer for `target.path` and the idempotency key. Two spellings of one
    // file produced two identities, so the ledger could not say that the second
    // write was the same write.
    const { real, aliased } = twoSpellings();
    const spec = (dir) => effectSpecForTool("Write", { file_path: join(dir, "src", "a.js"), content: "x" }, real);
    assert.equal(spec(real).target.path, "src/a.js");
    assert.equal(spec(aliased).target.path, "src/a.js",
      "the aliased spelling produced a different target path for the same file");
    assert.equal(spec(real).idempotencyKey, spec(aliased).idempotencyKey,
      "one file, two identities — a retry would be recorded as a second effect");
  });

  test("ordinary work is not swept up, and out-of-repo paths stay out", () => {
    // The false-positive guard. `realpath` must not turn an ordinary file into
    // a protected one, and must not start refusing paths that belong to
    // somebody else's tree.
    const { real, aliased } = twoSpellings();
    for (const p of ["src/a.js", "README.md", "vendor/contract.json", "docs/.mcp.json.md"]) {
      assert.equal(touchesRuntime("Write", { file_path: join(aliased, p) }, real), null,
        `false positive on ordinary work: ${p}`);
    }
    assert.equal(touchesRuntime("Write", { file_path: "/etc/passwd" }, real), null,
      "a path outside the repository is not this repository's governance");
  });

  test("and the real hook refuses it as a process, not merely as a function", () => {
    // Rule 6 — verify at the layer the defect lives at. The unit assertions
    // above would all pass on a hook that never called `touchesRuntime`.
    const repo = repoWithHooksInstalledAs((r) => r);
    const { aliased } = secondSpelling(repo);
    assert.notEqual(aliased, repo, "harness failure — no second spelling to attack with");
    const r = runHook(repo, { file_path: join(aliased, ".stwin", "hooks", "lib.mjs"), content: "stub" });
    assert.equal(r.status, 2,
      `the hook authorised the overwrite of its own governance module: exit ${r.status}`);
    assert.match(r.stderr, /governance/i, "and it must say what it refused");
  });
});
