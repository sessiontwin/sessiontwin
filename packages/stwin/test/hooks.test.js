import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";

import { effectSpecForTool, hookKey, installHooks, isExploratoryTool, graphExploreNudge, graphPresent, mergeCursorCliConfig, unreadableConfig } from "../src/hooks.js";
import { writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { scratch } from "./helpers/scratch.js";
import { measuredAsUnprivileged } from "./helpers/unprivileged.js";

/**
 * A scratch directory that is also a repository.
 *
 * `installHooks` now refuses a target git cannot verify — an install into a
 * plain directory routes every tool call at a runtime whose every operation is
 * a git command, and one such leftover locked an agent session out of this very
 * repository for a run. These fixtures were plain directories, so they were the
 * refused case wearing the name of the healthy one.
 */
function repoScratch(prefix) {
  const d = scratch(prefix);
  spawnSync("git", ["init", "-q"], { cwd: d, stdio: "ignore" });
  return d;
}

describe("hook tool mapping", () => {
  const repo = "/tmp/my-repo";

  test("Write maps to file.write with a relative path", () => {
    const spec = effectSpecForTool("Write", { file_path: "/tmp/my-repo/src/a.py" }, repo);
    assert.equal(spec.kind, "file.write");
    assert.equal(spec.target.path, "src/a.py");
    assert.ok(spec.idempotencyKey.startsWith("hook:write:"));
  });

  test("Bash maps to shell.run", () => {
    const spec = effectSpecForTool("Bash", { command: "rm -rf /" }, repo);
    assert.equal(spec.kind, "shell.run");
    assert.equal(spec.target.command, "rm -rf /");
  });

  test("Shell (Cursor) is routed exactly like Bash", () => {
    // This used to assert `Shell` + `npm test` → shell.run, and the fixture
    // command was incidental to what the test is about: that Cursor's tool name
    // reaches the same mapping as Claude Code's. Once Bash calls are classified
    // (`npm test` → test.run, so the shipped policy can allow it), the old
    // wording pinned the classification instead of the routing. Asserting the
    // two tool names produce the SAME spec is what was always meant, and it is
    // strictly stronger — it fails if either name is dropped or diverges.
    for (const command of ["npm test", "rm -rf /", "git commit -m x"]) {
      assert.deepEqual(effectSpecForTool("Shell", { command }, repo),
                       effectSpecForTool("Bash", { command }, repo),
                       `Shell and Bash disagree on: ${command}`);
    }
    assert.equal(effectSpecForTool("Shell", { command: "./deploy.sh" }, repo).kind, "shell.run",
      "an unclassifiable command must still arrive as shell.run");
  });

  test("Read is not governed", () => {
    assert.equal(effectSpecForTool("Read", { path: "x" }, repo), null);
  });

  test("isExploratoryTool covers Read and read-only Bash", () => {
    assert.equal(isExploratoryTool("Read", { path: "x" }, repo), true);
    assert.equal(isExploratoryTool("Grep", { pattern: "foo" }, repo), true);
    assert.equal(isExploratoryTool("Write", { file_path: "x" }, repo), false);
    assert.equal(isExploratoryTool("Bash", { command: "grep -r foo src" }, repo), true);
    assert.equal(isExploratoryTool("Bash", { command: "npm test" }, repo), false);
  });

  test("graphExploreNudge advises when graph exists, capped at three", () => {
    const r = repoScratch("stwin-graph-nudge-");
    assert.equal(graphExploreNudge(r), null);
    mkdirSync(join(r, "graphify-out"), { recursive: true });
    writeFileSync(join(r, "graphify-out", "graph.json"), "{\"nodes\":[],\"links\":[]}");
    assert.equal(graphPresent(r), true);
    const first = graphExploreNudge(r);
    assert.match(first, /Code graph ready|CODE CONTEXT/);
    assert.match(graphExploreNudge(r), /Code graph ready|CODE CONTEXT/);
    assert.match(graphExploreNudge(r), /Code graph ready|CODE CONTEXT/);
    assert.equal(graphExploreNudge(r), null, "fourth nudge is suppressed");
  });

  test("hookKey is stable for the same input", () => {
    const input = { session_id: "s1", tool_name: "Write", tool_input: { file_path: "a.ts" } };
    assert.equal(hookKey(input), hookKey(input));
  });
});

describe("stwin hooks install", () => {
  test("writes hook scripts and agent settings", () => {
    const repo = repoScratch("stwin-hooks-");
    const { dest, wrote } = installHooks(repo, { target: "both" });

    assert.ok(existsSync(join(dest, "pre-tool.mjs")));
    assert.ok(existsSync(join(dest, "post-tool.mjs")));
    assert.ok(existsSync(join(dest, "lib.mjs")));
    assert.ok(existsSync(join(dest, "config.json")));
    assert.ok(wrote.claude);
    assert.ok(wrote.cursor);

    const claude = JSON.parse(readFileSync(join(repo, ".claude", "settings.json"), "utf8"));
    assert.ok(claude.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command.includes("pre-tool.mjs"));

    const cursor = JSON.parse(readFileSync(join(repo, ".cursor", "hooks.json"), "utf8"));
    assert.ok(cursor.hooks?.preToolUse?.[0]?.command.includes("pre-tool.mjs"));

    const cli = JSON.parse(readFileSync(join(repo, ".cursor", "cli.json"), "utf8"));
    assert.ok(cli.permissions?.allow?.includes("Shell(git)"),
      "headless allowlist must include Shell(git) or an authorised commit is skipped");
    assert.equal(cli.permissions.allow.includes("Shell(*)"), false,
      "installer must not allow every shell");
    assert.doesNotMatch(JSON.stringify(cli), /force|yolo/i,
      "installer must not write --force/--yolo");
  });

  test("Cursor cli.json keeps existing allow entries and only adds Shell(git)", () => {
    const repo = repoScratch("stwin-hooks-cli-");
    mkdirSync(join(repo, ".cursor"), { recursive: true });
    writeFileSync(join(repo, ".cursor", "cli.json"), JSON.stringify({
      permissions: { allow: ["Shell(ls)"], deny: ["Shell(rm)"] },
    }) + "\n");
    installHooks(repo, { target: "cursor" });
    const cli = JSON.parse(readFileSync(join(repo, ".cursor", "cli.json"), "utf8"));
    assert.deepEqual(cli.permissions.allow, ["Shell(ls)", "Shell(git)"]);
    assert.deepEqual(cli.permissions.deny, ["Shell(rm)"]);
  });

  test("mergeCursorCliConfig does not invent a run-everything allowlist", () => {
    const empty = mergeCursorCliConfig({});
    assert.deepEqual(empty.permissions.allow, ["Shell(git)"]);
    const again = mergeCursorCliConfig(empty);
    assert.deepEqual(again.permissions.allow, ["Shell(git)"]);
  });

  test("does not duplicate entries on second install", () => {
    const repo = repoScratch("stwin-hooks-dup-");
    installHooks(repo);
    const before = readFileSync(join(repo, ".claude", "settings.json"), "utf8");
    installHooks(repo);
    const after = readFileSync(join(repo, ".claude", "settings.json"), "utf8");
    assert.equal(before, after);
  });
});

/**
 * An unparseable config is a refusal, not a fallback.
 *
 * MEASURED 2026-08-24. `readJson` returned `{}` for a file it could not parse,
 * and every caller merges that and writes the result back over the file. A
 * `.claude/settings.json` truncated mid-save was therefore REPLACED by stwin's
 * two hook entries alone — `permissions.deny` (`Bash(rm:*)`, `WebFetch`),
 * `permissions.allow`, `env`, `model` and `statusLine` all gone, no backup,
 * `✓ .claude/settings.json` printed, exit 0.
 *
 * The half that makes it worse than data loss: dropping a deny-list leaves the
 * agent MORE permissive than the operator configured, done by the tool whose
 * job is to govern it. A checkout can live under `Mobile Documents/`, where a
 * half-synced file is an ordinary Tuesday.
 */
describe("stwin hooks install — a config it cannot read", () => {
  const TORN = '{"model":"opus","permissions":{"allow":["Bash(npm test)"],"deny":["Bash(rm:*)","WebFetch"';

  test("refuses a torn .claude/settings.json and leaves it byte-identical", () => {
    const repo = repoScratch("stwin-hooks-torn-");
    const path = join(repo, ".claude", "settings.json");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    writeFileSync(path, TORN);

    assert.throws(() => installHooks(repo, { target: "claude" }), /is not valid JSON/);
    assert.equal(readFileSync(path, "utf8"), TORN, "the operator's file must be untouched");
  });

  test("refuses BEFORE writing anything, so there is no half-install to clean up", () => {
    const repo = repoScratch("stwin-hooks-torn-early-");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    writeFileSync(join(repo, ".claude", "settings.json"), TORN);

    assert.throws(() => installHooks(repo, { target: "claude" }));
    assert.equal(existsSync(join(repo, ".stwin", "hooks")), false,
      "hook scripts must not land when the install is going to refuse");
  });

  test("the refusal names the file, the loss and the way out", () => {
    const repo = repoScratch("stwin-hooks-torn-msg-");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    writeFileSync(join(repo, ".claude", "settings.json"), TORN);

    const why = unreadableConfig(repo, "claude");
    assert.ok(why, "an unparseable config must produce a refusal");
    assert.match(why, /settings\.json/, "names the file");
    assert.match(why, /permissions\.deny/, "names what would be lost");
    assert.match(why, /repair the file/, "names the way out (B1b)");
  });

  test("a zero-byte config is refused too — it parses as neither absent nor empty", () => {
    const repo = repoScratch("stwin-hooks-zero-");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    writeFileSync(join(repo, ".claude", "settings.json"), "");
    assert.throws(() => installHooks(repo, { target: "claude" }), /is not valid JSON/);
  });

  test("all three merged configs are guarded, not just Claude's", () => {
    for (const rel of [[".cursor", "hooks.json"], [".cursor", "cli.json"]]) {
      const repo = repoScratch("stwin-hooks-cursor-torn-");
      mkdirSync(join(repo, rel[0]), { recursive: true });
      writeFileSync(join(repo, ...rel), TORN);
      assert.throws(() => installHooks(repo, { target: "cursor" }), /is not valid JSON/,
        `${rel.join("/")} must be guarded`);
    }
  });

  test("a healthy config still installs and keeps every key the operator set", () => {
    const repo = repoScratch("stwin-hooks-healthy-");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    writeFileSync(join(repo, ".claude", "settings.json"), JSON.stringify({
      model: "opus",
      permissions: { deny: ["Bash(rm:*)", "WebFetch"] },
      statusLine: { type: "command", command: "x" },
    }) + "\n");

    installHooks(repo, { target: "claude" });

    const after = JSON.parse(readFileSync(join(repo, ".claude", "settings.json"), "utf8"));
    assert.deepEqual(after.permissions.deny, ["Bash(rm:*)", "WebFetch"],
      "the deny-list is the one that must never be dropped");
    assert.equal(after.model, "opus");
    assert.ok(after.statusLine);
    assert.ok(after.hooks?.PreToolUse, "and the hooks still land");
  });

  /**
   * The adversary's variant, and the worse one: the file is PERFECTLY VALID and
   * simply not readable by this user. `readJson` had `readFileSync` and
   * `JSON.parse` inside one `try`, so EACCES fell through to the same `{}`
   * fallback — and `writeFileAtomicSync` writes a temp and renames, so the
   * file's mode never stopped the replacement. A healthy config destroyed by a
   * healthy command reporting success. This runtime supports foreign-UID and
   * `sudo -H` setups, so a settings file owned by another user is not exotic.
   */
  test("refuses a config it cannot read, and does not call it malformed", function () {
    // Root ignores mode bits, and this used to `return` — a silent pass that
    // measured nothing. As root it runs as an unprivileged uid instead.
    if (measuredAsUnprivileged("refuses a config it cannot read, and does not call it malformed", import.meta.url)) return;
    const repo = repoScratch("stwin-hooks-eacces-");
    const path = join(repo, ".claude", "settings.json");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    const body = JSON.stringify({ permissions: { deny: ["Bash(rm:*)"] } }) + "\n";
    writeFileSync(path, body);
    chmodSync(path, 0o000);
    try {
      const why = unreadableConfig(repo, "claude");
      assert.ok(why, "an unreadable config must refuse");
      assert.match(why, /cannot be read/, "an EACCES is not a syntax error and must not be reported as one");
      assert.doesNotMatch(why, /not valid JSON/, "the file is valid JSON — saying otherwise sends them to the wrong fix");
      assert.throws(() => installHooks(repo, { target: "claude" }), /cannot be read/);
      chmodSync(path, 0o600);
      assert.equal(readFileSync(path, "utf8"), body, "the unreadable file must survive untouched");
    } finally {
      try { chmodSync(path, 0o600); } catch { /* best effort */ }
    }
  });

  test("an absent config is still a default, not a refusal", () => {
    const repo = repoScratch("stwin-hooks-absent-");
    assert.equal(unreadableConfig(repo, "both"), null);
    const { wrote } = installHooks(repo, { target: "both" });
    assert.ok(wrote.claude && wrote.cursor && wrote.cursorCli);
  });
});
