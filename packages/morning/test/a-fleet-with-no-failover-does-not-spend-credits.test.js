/**
 * Leaving out `--failover` must not start a live, billed fleet.
 *
 * REGRESSION SOURCE — 2026-10-01 docs-vs-behaviour hunt. README §Parallel live
 * fleet says `# CI / no credits: omit --failover (defaults to script)`, and the
 * Commands table says `(scripted workers in CI)`. `bin/morning.js` did
 * `flag("failover", demo ? "script" : "claude-code")`, so a reader following
 * the README to avoid spending credits launched two live Claude Code workers.
 * `lib/fleet.js` (`runFleet`, `failover = "script"`) and stwin's own
 * `fleet run` both default to script; only the CLI said otherwise.
 *
 * Measured from the real CLI, not a re-derivation of its default: the header
 * `morning fleet` prints is the same value it hands `runFleet`. A missing
 * streams file stops the run at `init` before stwin is spawned, so nothing
 * here starts a worker of any kind.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "morning.js");

function fleet(...extra) {
  const dir = mkdtempSync(join(tmpdir(), "morning-fleet-failover-"));
  try {
    const r = spawnSync(process.execPath, [BIN, "fleet",
      "--streams-file", join(dir, "no-such-streams.json"), "--no-cloud", ...extra], {
      cwd: dir,
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, HOME: dir, NO_COLOR: "1", MORNING_CREDENTIAL_STORE: "file" },
    });
    const out = `${r.stdout}\n${r.stderr}`;
    const m = out.match(/failover (\S+) · concurrency/);
    assert.ok(m, `morning fleet printed no failover header:\n${out}`);
    assert.match(out, /stopped at init/, `the run went past init — something may have started:\n${out}`);
    return m[1];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("`morning fleet` with no --failover runs the script participant", () => {
  assert.equal(fleet(), "script",
    "omitting --failover launched a live participant — a billed two-stream fleet the README says is the no-credits path");
});

test("live workers are an explicit choice, and --demo still forces script", () => {
  assert.equal(fleet("--failover", "claude-code"), "claude-code");
  assert.equal(fleet("--demo", "--failover", "claude-code"), "script");
});

test("the README's no-credits sentence names the default the CLI actually has", () => {
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  const said = readme.match(/omit --failover \(defaults to ([\w-]+)\)/);
  assert.ok(said, "README no longer states what omitting --failover does — say it, and keep this test pointed at it");
  assert.equal(said[1], fleet(), "README and `morning fleet` disagree about the default failover");
});

test("`morning --help` lists the fleet flags that choose and size the workers", () => {
  const r = spawnSync(process.execPath, [BIN, "--help"], { encoding: "utf8", timeout: 30_000 });
  const fleetBlock = r.stdout.split(/\n\s+morning fleet status/)[0].split(/\n\s+morning fleet\s/)[1] ?? "";
  for (const f of ["--failover", "--demo", "--concurrency"]) {
    assert.ok(fleetBlock.includes(f), `\`morning fleet\` help does not mention ${f}`);
  }
});
