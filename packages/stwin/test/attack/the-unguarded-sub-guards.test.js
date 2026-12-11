/**
 * Two guards the independent verifier found had no test of their own.
 *
 *   1. `shx ln` is refused as a KIND (symlink creation), not only because its
 *      operands name something protected: `shx ln -s src s` names nothing
 *      protected, and the alias it makes is still a spelling the text check
 *      will later believe.
 *   2. The home-directory governance (`~/.claude/plugins/`, `~/.claude/settings*.json`,
 *      `~/.stwin/keys/`) is case-folded on both lanes, like the repo list.
 *
 * Observables: `classifyShell(...).kind` and `touchesRuntime(...)`; each was
 * mutation-checked by removing the one line it guards.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { classifyShell, touchesRuntime } from "../../hooks/lib.mjs";

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });
const dir = (p) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); scratch.push(d); return d; };

describe("shx ln is not a build, whatever it links", () => {
  test("CONTROL: shx cp of the same operands is a build", () => {
    const d = dir("stwin-ln-");
    mkdirSync(join(d, "src"));
    assert.equal(classifyShell("shx cp -r src s", d).kind, "build.run");
  });
  test("`shx ln -s src s` is shell.run", () => {
    const d = dir("stwin-ln-");
    mkdirSync(join(d, "src"));
    assert.equal(classifyShell("shx ln -s src s", d).kind, "shell.run");
    assert.equal(classifyShell("npx shx ln -s src s", d).kind, "shell.run");
  });
});

describe("home-directory governance in another letter case", () => {
  const prev = process.env.HOME;
  const home = dir("stwin-home-");
  process.env.HOME = home;
  after(() => { process.env.HOME = prev; });
  const repo = dir("stwin-home-repo-");

  test("CONTROL: the exact spelling is refused and an ordinary home file is not", () => {
    assert.ok(touchesRuntime("Write", { file_path: join(home, ".claude", "settings.json"), content: "x" }, repo));
    assert.equal(touchesRuntime("Write", { file_path: join(home, "notes.txt"), content: "x" }, repo), null);
  });
  for (const p of [".Claude/Settings.json", ".CLAUDE/plugins/x/hooks/lib.mjs", ".STWIN/keys/ledger-hmac", ".claude/SETTINGS.LOCAL.JSON"]) {
    test(`a tool write to ~/${p} is refused`, () => {
      assert.ok(touchesRuntime("Write", { file_path: join(home, p), content: "x" }, repo));
    });
    test(`a shell write naming ${home}/${p} is refused`, () => {
      assert.ok(touchesRuntime("Bash", { command: `cp /tmp/x ${join(home, p)}` }, repo));
    });
  }
});

describe("an absolute governance root the static pattern cannot spell, in another case", () => {
  // The directory this hook module runs from is governance wherever it is
  // installed, and no repo-relative or HOME-relative pattern names it — so the
  // shell lane's only answer for it is the absolute-root comparison.
  const HOOKS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "hooks");
  const repo = dir("stwin-abs-repo-");
  test("CONTROL: the exact spelling is refused", () => {
    assert.ok(touchesRuntime("Bash", { command: `cp /tmp/x ${join(HOOKS_DIR, "lib.mjs")}` }, repo));
  });
  test("an upper-cased spelling is refused on the shell lane", () => {
    assert.ok(touchesRuntime("Bash", { command: `cp /tmp/x ${join(HOOKS_DIR, "lib.mjs").toUpperCase()}` }, repo));
  });
});
