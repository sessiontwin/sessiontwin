// N5-b-ii — bootstrap's marker guard was bypassable with `..`.
//
// N5's fix reads:
//
//     case "$REPO" in
//       "$HERE"/*) ;;                    # demo/repo, demo/twin-repo — ours
//       *) …refuse unless .stwin-demo-scratch… ;;
//     esac
//
// `case` matches the literal string, not the resolved path. So
// `$HERE/../../my-project` satisfies `"$HERE"/*`, takes the "ours by
// construction" branch, and is deleted with no marker check and no refusal
// printed at all — the guard does not merely fail, it never runs.
//
// Verified: a decoy at <base>/victim, addressed as <base>/stwin/demo/../../victim,
// was removed and replaced with the fixture, exit 0, no refusal on stderr.
//
// This is worse than the ignored-refusal half (N5-b-i), because there the operator
// at least saw the refusal. Here bootstrap believes the path is its own.
//
// The distinguishing observable is the decoy's own file: a traversal path must
// leave `NOTES.md` exactly as it was, and a genuine `demo/`-internal path must
// still be rebuilt. Both directions are asserted, so the guard cannot pass by
// refusing everything.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, cpSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function copyRuntime(to) {
  mkdirSync(to, { recursive: true });
  for (const d of ["bin", "src", "demo", "hooks"]) cpSync(join(ROOT, d), join(to, d), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(to, "package.json"));  // "type":"module" — Node 18 does not guess
  cpSync(join(ROOT, "package.json"), join(to, "package.json"));
  for (const scratch of ["repo", "twin-repo"]) rmSync(join(to, "demo", scratch), { recursive: true, force: true });
}

const cleanEnv = () => {
  const e = scrubbedStwinEnv();
  return e;
};

const bootstrap = (copy, target) =>
  ran("bash", [join(copy, "demo", "bootstrap.sh"), target],
      { cwd: copy, encoding: "utf8", timeout: 120000, env: cleanEnv() },
      "demo/bootstrap.sh");

describe("bootstrap resolves the path before deciding it owns it", () => {
  test("a `..` traversal out of demo/ is refused, not adopted", () => {
    const base = mkdtempSync(join(tmpdir(), "stwin-traversal-"));
    try {
      const copy = join(base, "stwin");
      copyRuntime(copy);

      const victim = join(base, "victim");
      mkdirSync(join(victim, "src"), { recursive: true });
      writeFileSync(join(victim, "NOTES.md"), "irreplaceable\n");
      writeFileSync(join(victim, "src", "important.py"), "print('important')\n");

      // String-matches "$HERE/*"; resolves outside demo/ entirely.
      //
      // Built by concatenation, NOT by path.join: join() normalises `..` away, so
      // the first version of this test handed bootstrap an already-collapsed
      // `<base>/victim`, which it correctly refused. The test passed while the
      // bypass was wide open — the defect has to reach the shell as written.
      const traversal = `${copy}/demo/../../victim`;

      const r = bootstrap(copy, traversal);
      const out = (r.stdout || "") + (r.stderr || "");

      // It must refuse, and be seen to refuse. Without this assertion, a
      // bootstrap that crashed on startup would satisfy the survival checks.
      assert.match(out, /refusing to delete/,
        `bootstrap adopted a path that resolves outside demo/ — no refusal was printed.\n${out.slice(0, 600)}`);
      assert.notEqual(r.status, 0, "the refusal must be fatal");

      assert.ok(existsSync(victim), "bootstrap deleted a directory outside demo/ reached via ..");
      assert.equal(readFileSync(join(victim, "NOTES.md"), "utf8"), "irreplaceable\n",
        "bootstrap overwrote a file outside demo/ reached via ..");
      assert.ok(existsSync(join(victim, "src", "important.py")),
        "bootstrap deleted a subtree outside demo/ reached via ..");
      assert.ok(!existsSync(join(victim, "contract.json")),
        "bootstrap installed the fixture into a directory it does not own");
    } finally { rmSync(base, { recursive: true, force: true }); }
  });

  test("a genuine demo/-internal path is still owned and rebuilt", () => {
    // The other direction. `demo/repo` and `demo/twin-repo` carry no marker on a
    // first run and must still be created, so the fix cannot be "refuse anything
    // without a marker".
    const base = mkdtempSync(join(tmpdir(), "stwin-traversal-ok-"));
    try {
      const copy = join(base, "stwin");
      copyRuntime(copy);
      const mine = join(copy, "demo", "repo");

      const r = bootstrap(copy, mine);

      assert.equal(r.status, 0, `bootstrap must own demo/repo: ${r.stderr}`);
      assert.ok(existsSync(join(mine, "contract.json")),
        "the fixture must be installed into demo/repo");
      assert.ok(existsSync(join(mine, ".stwin-demo-scratch")),
        "a tree bootstrap created must carry the marker that says so");
    } finally { rmSync(base, { recursive: true, force: true }); }
  });

  test("a symlink out of demo/ is refused too", () => {
    // The same defect through the other mechanism a string comparison misses.
    const base = mkdtempSync(join(tmpdir(), "stwin-symlink-"));
    try {
      const copy = join(base, "stwin");
      copyRuntime(copy);

      const victim = join(base, "victim2");
      mkdirSync(victim, { recursive: true });
      writeFileSync(join(victim, "NOTES.md"), "irreplaceable\n");

      const link = join(copy, "demo", "looks-like-ours");
      symlinkSync(victim, link);

      const r = bootstrap(copy, link);
      const out = (r.stdout || "") + (r.stderr || "");

      assert.match(out, /refusing to delete/,
        `bootstrap adopted a symlink pointing outside demo/.\n${out.slice(0, 600)}`);
      assert.ok(existsSync(join(victim, "NOTES.md")),
        "bootstrap followed a symlink out of demo/ and deleted the target");
      assert.equal(readFileSync(join(victim, "NOTES.md"), "utf8"), "irreplaceable\n");
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
});
