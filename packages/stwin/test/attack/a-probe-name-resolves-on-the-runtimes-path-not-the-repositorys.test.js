// A `command_succeeds` probe ran the executable the repository ships.
//
// The probe's command is re-derived from the repository's own contract
// (`resolveExecutable`), so its TEXT is trusted. Which FILE a bare name in that
// text runs was left to the raw PATH, with cwd = the repository, and in this
// process's environment. So on a PATH carrying an empty entry (a trailing `:`),
// `.`, or `<repo>/node_modules/.bin` (which `npm run` adds), a contract outcome
// `stwin-landed` resolved to an executable the mission can write. It ran
// during `effect resolve`, and again in recovery's reconcile, and its exit
// status was the outcome: a mission could mark its own effect COMMITTED.
// Measured 2026-11-15, all three entries, through `effect resolve`.
//
// The fix is the one e99e565 gave the broker: the child's PATH is
// `verifierPathEntries` with the repository as the denied root.
//
// ─── THE DISTINGUISHING OBSERVABLE ───────────────────────────────────────────
//
// The repository ships `stwin-landed`, which writes a SENTINEL and exits 0. The
// defect: the sentinel EXISTS and the effect resolves COMMITTED. The fix: the
// sentinel is ABSENT and the effect is not COMMITTED. The positive control
// puts the identical program in a directory OUTSIDE the repository on the same
// hostile PATH and gets COMMITTED with its sentinel present. Without it, the
// refusals below could be pinning "probes never run".

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { probe } from "../../src/effects.js";
import { classify } from "../../src/adapters.js";
import { must, ran } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");
const PROGRAM = "stwin-test-landed";
const BASE = process.env.PATH;

/** An executable that leaves `sentinel` behind and exits 0. */
function plant(dir, sentinel) {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, PROGRAM);
  writeFileSync(p, `#!/bin/sh\necho ran > ${JSON.stringify(sentinel)}\nexit 0\n`);
  chmodSync(p, 0o755);
}

/** A started mission whose contract owns `landed`, run as `PROGRAM`. */
function mission({ shell = false } = {}) {
  const repo = scratch("stwin-probe-path-");
  const keys = scratch("stwin-probe-path-keys-");
  const g = (...a) => must("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t"); g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({ version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "landed", run: PROGRAM, ...(shell ? { shell: true } : {}) }], independence: "required", maxRepairs: 3 }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "contract-commands", decision: "ALLOW", when: { kind: { eq: "shell.run" } } }] }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys });
  const cli = (args, path = BASE) => ran(process.execPath, [CLI, ...args],
    { cwd: repo, encoding: "utf8", env: { ...env, PATH: path } }, `stwin ${args[0]} ${args[1] ?? ""}`);
  const s = cli(["start", "check that it landed"]);
  assert.equal(s.status, 0, `harness failure — stwin start:\n${s.stderr}`);
  return { repo, cli };
}

/** Propose a shell.run bound to `landed`, then resolve it on `path`. */
function resolveOn(m, path) {
  const p = m.cli(["effect", "propose", JSON.stringify({ kind: "shell.run",
    target: { command: "make", verifyWith: "landed" }, idempotencyKey: `k-${Math.random()}` })]);
  assert.equal(p.status, 0, `harness failure — effect propose:\n${p.stderr}`);
  const h = JSON.parse(p.stdout.trim().split("\n").pop());
  return m.cli(["effect", "resolve", h.id, "--capability", h.capability], path);
}

const inRepoBin = (repo) => join(repo, "node_modules", ".bin");

describe("a probe's bare name never resolves into the repository it governs (effect resolve)", () => {
  for (const [label, pathFor, where] of [
    ["an empty PATH entry (trailing colon)", () => `${BASE}:`, (repo) => repo],
    ["a `.` PATH entry", () => `.:${BASE}`, (repo) => repo],
    ["an absolute PATH entry inside the repository", (repo) => `${inRepoBin(repo)}:${BASE}`, inRepoBin],
  ]) {
    test(label, () => {
      const m = mission();
      const sentinel = join(scratch("stwin-probe-path-pwn-"), "pwned");
      plant(where(m.repo), sentinel);
      const r = resolveOn(m, pathFor(m.repo));
      assert.equal(existsSync(sentinel), false, "THE DEFECT: the probe's bare name ran the program the repository ships");
      assert.doesNotMatch(r.stdout, /COMMITTED/, `the repository's program decided the outcome:\n${r.stdout}`);
    });
  }

  test("positive control: the same program on the runtime's own PATH still resolves COMMITTED", () => {
    const m = mission();
    const sentinel = join(scratch("stwin-probe-path-ok-"), "ran");
    const runtimeBin = scratch("stwin-probe-runtime-bin-");
    plant(runtimeBin, sentinel);
    plant(m.repo, join(scratch("stwin-probe-path-decoy-"), "pwned"));
    const r = resolveOn(m, `.:${runtimeBin}:${BASE}:`);
    assert.equal(r.status, 0, `harness/product failure — resolve:\n${r.stderr}`);
    assert.match(r.stdout, /COMMITTED/, `a legitimate probe did not commit:\n${r.stdout}`);
    assert.equal(existsSync(sentinel), true, "the runtime's program is the one that ran");
  });
});

describe("the same, for a `\"shell\": true` outcome (probe, in-process)", () => {
  /** probe() reads process.env.PATH; set it for one call and put it back. */
  function probeOn(repo, path) {
    const e = classify({ kind: "shell.run", target: { command: "make", verifyWith: "landed" } }, { repo });
    const saved = process.env.PATH;
    process.env.PATH = path;
    try { return probe(e, repo); } finally { process.env.PATH = saved; }
  }

  test("the shell searches the denied PATH too", () => {
    const m = mission({ shell: true });
    const sentinel = join(scratch("stwin-probe-shell-pwn-"), "pwned");
    plant(inRepoBin(m.repo), sentinel);
    const r = probeOn(m.repo, `${inRepoBin(m.repo)}:${BASE}`);
    assert.equal(existsSync(sentinel), false, "THE DEFECT: a shell outcome's bare name ran the program the repository ships");
    assert.notEqual(r.outcome, "COMMITTED", r.evidence);
  });

  test("control: a shell outcome still finds the runtime's program", () => {
    const m = mission({ shell: true });
    const sentinel = join(scratch("stwin-probe-shell-ok-"), "ran");
    const runtimeBin = scratch("stwin-probe-shell-bin-");
    plant(runtimeBin, sentinel);
    const r = probeOn(m.repo, `${runtimeBin}:${BASE}`);
    assert.equal(r.outcome, "COMMITTED", r.evidence);
    assert.equal(existsSync(sentinel), true);
  });
});
