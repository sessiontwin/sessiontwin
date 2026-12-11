/**
 * SEC-07 — the hook never asks for, or uses, a participant -> key-owner sudo.
 *
 * `runStwin` used to run `sudo -n -H -u <runtime_user> -- stwin …` whenever the
 * hook's user differed from `config.json`'s `runtime_user`, and its comment told
 * ops to grant that escalation in sudoers. That rule would hand the isolated
 * participant the key owner's whole account. `scripts/provision-participant-user.sh`
 * refuses to write it; the hook must not ask for it, and must not exercise one
 * somebody granted anyway.
 *
 * The distinguishing observable is a stand-in `sudo` first on PATH that records
 * that it was invoked: on base the marker file appears; after the fix it does
 * not, and the hook refuses (exit 2) under a live ledger, naming the supervisor
 * channel.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, chmodSync, mkdirSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { must } from "../helpers/spawn.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, "..", "..");
const CLI = join(PKG, "bin", "stwin.js");

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

function governed() {
  const d = mkdtempSync(join(tmpdir(), "stwin-nosudo-"));
  scratch.push(d);
  const g = (...a) => must("git", a, { cwd: d });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  writeFileSync(join(d, "f.txt"), "x"); g("add", "-A"); g("commit", "-q", "-m", "i");
  const env = scrubbedStwinEnv({ STWIN_REPO: d });
  must("node", [CLI, "hooks", "install", "--claude"], { cwd: d, env }, { what: "stwin hooks install" });

  // A control plane that always answers "fine", so the only way to a refusal is
  // the hook's own decision about WHO runs it.
  const stub = join(d, "stub-stwin.js");
  writeFileSync(stub, `
const a = process.argv.slice(2);
if (a[0] === "effect" && a[1] === "propose") { process.stdout.write(JSON.stringify({ id: "eff_1", capability: "cap_1" })); }
process.exit(0);
`);
  const cfgPath = join(d, ".stwin", "hooks", "config.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.stwin = stub;
  writeFileSync(cfgPath, JSON.stringify(cfg));
  writeFileSync(join(d, ".stwin", "events.jsonl"), JSON.stringify({ seq: 1, type: "MissionStarted" }) + "\n");

  // The stand-in sudo: records that it ran, then runs what it was handed.
  const bin = join(d, "fakebin");
  mkdirSync(bin);
  const marker = join(d, "SUDO_WAS_INVOKED");
  writeFileSync(join(bin, "sudo"), `#!/bin/sh\necho "$@" >> "${marker}"\nwhile [ "$1" != "--" ] && [ $# -gt 0 ]; do shift; done\nshift\nexec "$@"\n`);
  chmodSync(join(bin, "sudo"), 0o755);

  const hook = (extra) => spawnSync("node", [join(d, ".stwin", "hooks", "pre-tool.mjs")], {
    cwd: d, encoding: "utf8",
    env: { ...env, CLAUDE_PROJECT_DIR: d, PATH: `${bin}:${process.env.PATH}`, ...extra },
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: d, tool_name: "Bash", tool_input: { command: "echo hi > out.txt" } }),
  });
  return { d, marker, hook };
}

describe("the hook never escalates to the key owner", () => {
  test("CONTROL: as the key owner itself, the hook runs the CLI directly and authorises", () => {
    const m = governed();
    const r = m.hook({ STWIN_RUNTIME_USER: userInfo().username });
    assert.notEqual(r.status, null, "harness failure: the hook did not run");
    assert.equal(r.status, 0, `harness failure: ${r.stderr}`);
    assert.match(r.stdout, /"permissionDecision":"allow"/);
    assert.equal(existsSync(m.marker), false);
  });

  test("as a different user, the hook does not invoke sudo, and refuses under a mission", () => {
    const m = governed();
    const r = m.hook({ STWIN_RUNTIME_USER: "stwin-key-owner-who-is-not-me" });
    assert.notEqual(r.status, null, "harness failure: the hook did not run");
    assert.equal(existsSync(m.marker), false,
      `the hook ran sudo: ${existsSync(m.marker) ? readFileSync(m.marker, "utf8") : ""}`);
    assert.equal(r.status, 2, `hook answered ${r.status}: ${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stdout, /"permissionDecision":"allow"/);
    assert.match(r.stderr, /supervisor channel/);
  });

  test("the shipped hook source asks nobody to grant a reverse sudo rule, and spawns no sudo", () => {
    const src = readFileSync(join(PKG, "hooks", "lib.mjs"), "utf8");
    assert.doesNotMatch(src, /must grant\s+that\s+one\s+escalation/i);
    assert.doesNotMatch(src, /spawnSync\(\s*["']sudo["']/);
  });
});
