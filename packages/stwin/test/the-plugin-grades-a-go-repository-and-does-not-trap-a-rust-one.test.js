// THE PLUGIN GRADES A GO REPOSITORY, AND DOES NOT TRAP A RUST ONE (GO1, 2026-12-18).
//
// Measured before GO1, driving `plugin/hooks/gate-hook.mjs` as Claude Code does:
//   - a Go repository with `go test ./...` committed as its bar, and correct
//     code, was blocked at every stop: "INCONCLUSIVE — this verifier reads no
//     machine report from `go` yet". The README listed Go as supported.
//   - a Rust repository with NO `.stwin/done-when` got `cargo test` DETECTED
//     from Cargo.toml, and was blocked the same way at every stop of every
//     session, for a bar the person never chose and the verifier can never pass.
//
// DISTINGUISHING OBSERVABLE: stdout `{"decision":"block"}` versus no decision,
// and the verdict on the receipt the stop wrote.
//   Go, green          allowed, receipt PASS          (blocked INCONCLUSIVE before)
//   Go, red            blocked, naming TestAdd, FAIL
//   Rust, no bar       allowed, "nothing checked", the reason names cargo (blocked INCONCLUSIVE before)

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const HOOK = join(PLUGIN, "hooks", "gate-hook.mjs");
const { readReceipts } = await import(join(PLUGIN, "lib", "gate.mjs"));
const stops = (dir) => readReceipts(dir).receipts.filter((r) => r.event !== "SessionStart");

const which = (b) => { try { execFileSync("sh", ["-c", `command -v ${b}`], { stdio: "ignore" }); return true; } catch { return false; } };
const NO_GO = which("go") ? false : "NOT_MEASURED: no go on PATH on this host";

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" }).trim();

function repo(files) {
  const dir = scratch("stwin-gate-go-");
  for (const [p, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), t); }
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  return dir;
}

function hook(dir, data, payload) {
  const r = must(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data },
    timeout: 300_000,
  }, { what: `gate hook ${payload.hook_event_name}` });
  assert.match(r.stderr, /^stwin: /m, `harness failure — the hook printed no stwin line, so it may not have run:\n${r.stderr}`);
  const out = r.stdout.trim();
  return out ? JSON.parse(out) : null;
}

function session(files) {
  const dir = repo(files);
  const data = scratch("stwin-gate-go-data-");
  hook(dir, data, { hook_event_name: "SessionStart", source: "startup" });
  return { dir, stop: () => hook(dir, data, { hook_event_name: "Stop", stop_hook_active: false }) };
}

const GO = {
  "go.mod": "module example.com/calc\n\ngo 1.21\n",
  "calc.go": "package calc\n\nfunc Add(a, b int) int { return a + b }\n",
  "calc_test.go": "package calc\n\nimport \"testing\"\n\nfunc TestAdd(t *testing.T) {\n\tif Add(2, 3) != 5 {\n\t\tt.Fatal(\"Add(2, 3) != 5\")\n\t}\n}\n",
  ".stwin/done-when": "go test ./...\n",
};

describe("a Go repository, through the hook", () => {
  test("GREEN: the stop is allowed with a PASS receipt", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const s = session(GO);
    writeFileSync(join(s.dir, "calc.go"), "package calc\n\n// Add adds.\nfunc Add(a, b int) int { return b + a }\n");
    const out = s.stop();
    assert.equal(out?.decision, undefined, JSON.stringify(out));
    assert.match(out.systemMessage, /^stwin receipt #\d+: PASS$/m);
    assert.equal(stops(s.dir).at(-1).verdict, "PASS");
  });

  test("RED: the stop is blocked, naming the failing Go test", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const s = session(GO);
    writeFileSync(join(s.dir, "calc.go"), "package calc\n\nfunc Add(a, b int) int { return a - b }\n");
    const out = s.stop();
    assert.equal(out?.decision, "block", JSON.stringify(out));
    assert.match(out.reason, /Failing: TestAdd/);
    const r = stops(s.dir).at(-1);
    assert.equal(r.verdict, "FAIL");
    assert.deepEqual(r.failing, ["TestAdd"]);
  });

  test("with no done-when, `go test ./...` is detected from go.mod and graded", (t) => {
    if (NO_GO) { t.skip(NO_GO); return; }
    const files = { ...GO };
    delete files[".stwin/done-when"];
    const s = session(files);
    writeFileSync(join(s.dir, "calc.go"), "package calc\n\nfunc Add(a, b int) int { return a - b }\n");
    const out = s.stop();
    assert.equal(out?.decision, "block", JSON.stringify(out));
    assert.equal(stops(s.dir).at(-1).bar.command, "go test ./...");
  });
});

describe("a Rust repository with no committed bar", () => {
  test("is not blocked for a detected `cargo test` no reader can grade: not checked, and it says why", () => {
    const s = session({
      "Cargo.toml": "[package]\nname = \"calc\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
      "src/lib.rs": "pub fn add(a: i32, b: i32) -> i32 { a + b }\n",
    });
    writeFileSync(join(s.dir, "src/lib.rs"), "pub fn add(a: i32, b: i32) -> i32 { b + a }\n");
    const out = s.stop();
    assert.equal(out?.decision, undefined, JSON.stringify(out));
    assert.match(out.systemMessage, /cargo/);
    assert.match(out.systemMessage, /NOT CHECKED|nothing checked|not checked/i);
  });
});
