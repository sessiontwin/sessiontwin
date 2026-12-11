/**
 * `morning doctor` may not print green while the pre-claim gate refuses.
 *
 * Until 2026-10-07 the two asked different questions. The gate
 * (`executorStartRefusal`, lib/watch.js) runs `probeExecutorStart`:
 * `<bin> --version`, then for Claude Code `claude auth status`. Doctor ran a
 * `--version` with no credential question, and "Execution tools" is green on
 * PATH presence alone. A signed-out `claude` therefore read ✓ in doctor while
 * the worker refused every Claude Code mission.
 *
 * The executor here is a real program on a real PATH: it answers `--version`
 * and says `loggedIn: false` to `auth status` — the exact state measured for an
 * empty HOME. Nothing about the probe is stubbed in the first two tests, so
 * they hold doctor to the gate's own function and not to a copy of it.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeExecutorStart } from "../lib/executor-ready.js";
import { executorStartChecks, doctorAll, checkState, startOutranksPresence } from "../lib/doctor.js";

function signedOutClaude() {
  const root = mkdtempSync(join(tmpdir(), "morning-gate-doctor-"));
  const bin = join(root, "bin");
  const home = join(root, "home");
  mkdirSync(bin);
  mkdirSync(home);
  const claude = join(bin, "claude");
  writeFileSync(claude, [
    "#!/bin/sh",
    'if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi',
    'if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo \'{"loggedIn": false}\'; exit 1; fi',
    "exit 2",
    "",
  ].join("\n"));
  chmodSync(claude, 0o755);
  return { root, env: { PATH: bin, HOME: home } };
}

describe("doctor cannot be green while the gate refuses", () => {
  test("the gate's probe refuses a signed-out executor — the premise", async () => {
    const { root, env } = signedOutClaude();
    try {
      const gate = await probeExecutorStart("cli://claude-code", { env, timeoutMs: 5_000 });
      assert.equal(gate.ok, false);
      assert.equal(gate.stage, "credential");
      assert.equal(gate.credential, "absent");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("doctor's executor row asks the same probe and fails, required, naming the stage", async () => {
    const { root, env } = signedOutClaude();
    try {
      const rows = await executorStartChecks({ tools: ["cli://claude-code"], env });
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.equal(row.name, "Executor start · cli://claude-code");
      assert.equal(checkState(row), "fail", `a signed-out claude must not read ${checkState(row)}: ${row.detail}`);
      assert.equal(row.required, true, "the only advertised tool cannot start: the gate refuses everything — a broken machine, not a warning");
      assert.equal(row.probe_stage, "credential");
      assert.equal(row.credential, "absent");
      assert.match(row.detail, /loggedIn: false/);
      assert.match(row.fix, /claude auth login/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("doctorAll carries that row and exits non-zero on it (injected failing executor)", async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-gate-doctor-repo-"));
    let probed = 0;
    try {
      const d = await doctorAll(repo, {
        executor: {
          tools: ["cli://claude-code"],
          probe: async (uri) => {
            probed++;
            return {
              ok: false,
              slug: "claude-code",
              label: "Claude Code CLI",
              stage: "version",
              credential: "unknown",
              detail: "`claude --version` did not answer within 1s and was killed",
              fix: "repair or reinstall claude",
            };
          },
        },
        skipWorker: true,
        fetchImpl: async () => { throw Object.assign(new Error("offline"), { code: "ENOTFOUND" }); },
        timeoutMs: 100,
      });
      assert.equal(probed, 1, "doctorAll must run the start probe once per advertised tool");
      const row = d.checks.find((c) => c.name === "Executor start · cli://claude-code");
      assert.ok(row, `no executor-start row in doctorAll: ${d.checks.map((c) => c.name).join(", ")}`);
      assert.equal(checkState(row), "fail");
      assert.equal(d.ok, false, "doctor printed green while the gate would refuse every claude-code mission");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("a ready executor is a pass, and the probe throwing is UNKNOWN, never green", async () => {
    const ready = await executorStartChecks({
      tools: ["cli://codex"],
      probe: async () => ({ ok: true, label: "Codex CLI", stage: "ready", credential: "not_checked", detail: "codex 1.0 · credential not checked" }),
    });
    assert.equal(checkState(ready[0]), "pass");
    const threw = await executorStartChecks({
      tools: ["cli://codex"],
      probe: async () => { throw new Error("boom"); },
    });
    assert.equal(checkState(threw[0]), "fail");
    assert.match(threw[0].detail, /UNKNOWN/);
  });

  test("with another tool that starts, the refused one is a warning — still never a tick", async () => {
    const rows = await executorStartChecks({
      tools: ["cli://claude-code", "cli://codex"],
      probe: async (uri) => (uri === "cli://codex"
        ? { ok: true, label: "Codex CLI", stage: "ready", credential: "not_checked", detail: "codex 1.0" }
        : { ok: false, label: "Claude Code CLI", stage: "credential", credential: "absent", detail: "loggedIn: false", fix: "claude auth login" }),
    });
    const claude = rows.find((r) => r.name.endsWith("cli://claude-code"));
    const codex = rows.find((r) => r.name.endsWith("cli://codex"));
    assert.equal(checkState(codex), "pass");
    assert.equal(checkState(claude), "warn", "a tool the gate refuses is never ✓");
    assert.equal(claude.required, false, "an optional tool never changes the exit code while another one works");
    assert.equal(claude.ok, false);
  });

  test("no advertised tool → no executor rows (Execution tools already fails for that)", async () => {
    assert.deepEqual(await executorStartChecks({ tools: [] }), []);
  });
});

describe("the start probe outranks presence: no ✓ beside the ✗ for the same tool", () => {
  const presence = [
    { name: "Execution tools", ok: true, detail: "available: cli://claude-code" },
    { name: "Claude Code CLI", ok: true, state: "pass", required: false, detail: "9.9.9 (Claude Code)" },
  ];

  test("the only tool cannot start: Execution tools and Claude Code CLI are ✗, and Claude Code CLI stays optional", async () => {
    const start = await executorStartChecks({
      tools: ["cli://claude-code"],
      probe: async () => ({ ok: false, label: "Claude Code CLI", stage: "credential", credential: "absent", detail: "loggedIn: false", fix: "claude auth login" }),
    });
    const [tools, cli] = startOutranksPresence(presence, start);
    assert.equal(checkState(tools), "fail", tools.detail);
    assert.match(tools.detail, /none of them can start \(cli:\/\/claude-code\)/);
    assert.equal(checkState(cli), "fail", cli.detail);
    assert.equal(cli.required, false);
    assert.match(cli.detail, /cannot start \(credential\)/);
  });

  test("another tool starts: Claude Code CLI warns, Execution tools stays ✓ and names the one that cannot", async () => {
    const start = await executorStartChecks({
      tools: ["cli://claude-code", "cli://codex"],
      probe: async (uri) => (uri === "cli://codex"
        ? { ok: true, label: "Codex CLI", stage: "ready", credential: "not_checked", detail: "codex 1.0" }
        : { ok: false, label: "Claude Code CLI", stage: "credential", credential: "absent", detail: "loggedIn: false" }),
    });
    const [tools, cli] = startOutranksPresence(presence, start);
    assert.equal(checkState(tools), "pass");
    assert.match(tools.detail, /cannot start: cli:\/\/claude-code/);
    assert.equal(checkState(cli), "warn");
  });

  test("every tool starts, or no start rows ran: the presence rows are untouched", async () => {
    const start = await executorStartChecks({
      tools: ["cli://claude-code"],
      probe: async () => ({ ok: true, label: "Claude Code CLI", stage: "ready", credential: "present", detail: "ready" }),
    });
    assert.deepEqual(startOutranksPresence(presence, start), presence);
    assert.deepEqual(startOutranksPresence(presence, []), presence);
  });

  test("doctorAll, on a PATH whose only claude is signed out: no presence row reads ✓ beside the failing start row", async () => {
    const { root, env } = signedOutClaude();
    const repo = mkdtempSync(join(tmpdir(), "morning-gate-doctor-repo-"));
    const savedPath = process.env.PATH;
    try {
      // The local half of doctor reads process.env.PATH; the start half gets the same PATH.
      process.env.PATH = `${env.PATH}:/usr/bin:/bin`;
      const d = await doctorAll(repo, {
        executor: { tools: ["cli://claude-code"], env: { ...env, PATH: process.env.PATH } },
        skipWorker: true,
        fetchImpl: async () => { throw Object.assign(new Error("offline"), { code: "ENOTFOUND" }); },
        timeoutMs: 100,
      });
      const row = (n) => d.checks.find((c) => c.name === n);
      assert.equal(checkState(row("Executor start · cli://claude-code")), "fail", "HARNESS: the signed-out claude must fail the start probe");
      for (const n of ["Execution tools", "Claude Code CLI"]) {
        assert.ok(row(n), `no ${n} row`);
        assert.notEqual(checkState(row(n)), "pass", `${n} reads ✓ beside ✗ Executor start: ${row(n).detail}`);
      }
    } finally {
      process.env.PATH = savedPath;
      rmSync(root, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
