/**
 * THE SYMBOL `morning doctor` PRINTS MUST AGREE WITH WHAT THE CHECK DECIDED.
 *
 * Found 2026-10-01 (fix-everything fleet, round 2), by reading `lib/doctor.js`
 * against `bin/morning.js`'s renderer, which prints
 * `CHECK_SYMBOL[checkState(c)]` and nothing else. `checkState(c)` is
 * `c.state || (c.ok ? "pass" : "fail")`, so a row that carries no `state` can
 * only ever be ✓ or ✗. Two rows contradicted the check that built them:
 *
 *   1. "Claude Code CLI" set `ok: false` when `claude` was absent. The
 *      aggregate exempted it by name, so the exit stayed 0 — and the founder
 *      on a codex-only Mac read `✗ Claude Code CLI — optional`: a red failure
 *      for a normal, healthy state.
 *
 *   2. "Participant isolation", same-uid, returned `ok: true, warning: true`.
 *      Nothing anywhere read `.warning`, so the one row that says "the agent
 *      can read anything you can" printed a plain green ✓.
 *
 * These tests run the real `morning doctor` binary on a PATH that holds node,
 * git and a codex stub — and no claude — and read the printed rows. node is
 * HARD-LINKED into that directory rather than symlinked, because `which()`
 * also searches `dirname(process.execPath)`, and the real node directory on a
 * dev machine usually holds `claude` too: a symlinked node would find it and
 * measure a machine that has Claude Code, which is not the state named here.
 * The first test asserts that harness fact before trusting anything else.
 *
 * MUTATION (each alone, restore): drop `state` from the Claude row's absent
 * shape → test 1 red (✗ is printed again). Drop `state: "warn"` from
 * `isolationCheck`'s same-uid branch → test 1 and the first isolationCheck
 * test red (✓). Mark the absent Claude row `required: true` → test 1 red on
 * the watch preflight (`doctorAll`'s exit reads `state`, so only `doctor().ok`
 * — the gate `morning watch` asks before every cycle — sees that one).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isolationCheck, checkState, CHECK_SYMBOL } from "../lib/doctor.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MORNING = join(ROOT, "bin", "morning.js");
const DOCTOR = pathToFileURL(join(ROOT, "lib", "doctor.js")).href;

/** A sandbox PATH: node (hard-linked), git, and whichever stubs are given. */
function sandbox(stubs) {
  const root = mkdtempSync(join(tmpdir(), "doctor-symbol-"));
  const bin = join(root, "bin");
  const home = join(root, "home");
  const repo = join(root, "repo");
  for (const d of [bin, home, repo]) mkdirSync(d, { recursive: true });
  const node = join(bin, "node");
  try {
    linkSync(process.execPath, node);
  } catch {
    // Different volume: a copy still puts execPath somewhere with no claude.
    copyFileSync(process.execPath, node);
    chmodSync(node, 0o755);
  }
  const git = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  assert.ok(git, "harness — git must exist on this machine");
  // A one-line wrapper, not a symlink: git's own directory may hold claude.
  writeFileSync(join(bin, "git"), `#!/bin/sh\nexec "${git}" "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  spawnSync(join(bin, "git"), ["init", "-q", repo]);
  return { root, bin, home, repo };
}

function sandboxEnv(box) {
  return {
    PATH: box.bin,
    HOME: box.home,
    TMPDIR: tmpdir(),
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    MORNING_DOCTOR_NO_NETWORK: "1",
    MORNING_CREDENTIAL_STORE: "file",
  };
}

/**
 * `doctor().ok` the way `morning watch` asks it before every cycle
 * (lib/watch.js: buildGraph, probeVersions and checkDisk all false). The
 * printed exit code is `doctorAll`'s; the watch gate is this one, and an
 * optional row must not close it either.
 */
function watchPreflight(box) {
  const src = `import { doctor } from ${JSON.stringify(DOCTOR)};`
    + `const d = doctor(${JSON.stringify(box.repo)}, { buildGraph: false, probeVersions: false, checkDisk: false });`
    + "console.log(JSON.stringify({ ok: d.ok, failed: d.checks.filter((c) => !c.ok).map((c) => c.name) }));";
  const r = spawnSync(join(box.bin, "node"), ["--input-type=module", "-e", src], {
    cwd: box.repo, encoding: "utf8", timeout: 60_000, env: sandboxEnv(box),
  });
  const line = String(r.stdout || "").trim().split("\n").pop();
  assert.ok(line && line.startsWith("{"), `harness — the preflight printed no verdict:\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(line);
}

function runDoctor(box) {
  const r = spawnSync(join(box.bin, "node"), [MORNING, "doctor", "--repo", box.repo], {
    cwd: box.repo,
    encoding: "utf8",
    timeout: 60_000,
    env: sandboxEnv(box),
  });
  const rows = String(r.stdout || "").split("\n").filter((l) => /^\S+ .+ — /.test(l));
  const row = (name) => rows.find((l) => l.slice(l.indexOf(" ") + 1).startsWith(`${name} — `));
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, rows, row };
}

describe("morning doctor prints the symbol its check decided", () => {
  it("a codex-only Mac: no ✗ anywhere, Claude Code CLI is a skip, same-uid isolation is a warning, exit 0", () => {
    const box = sandbox({ codex: 'echo "codex-cli 0.0.0-test"' });
    try {
      const d = runDoctor(box);
      const out = `${d.stdout}\n${d.stderr}`;
      const exec = d.row("Execution tools");
      assert.ok(exec, out);
      assert.match(exec, /cli:\/\/codex/, out);
      assert.doesNotMatch(exec, /claude-code/, `harness — claude must be absent from this sandbox, or this measures the wrong machine:\n${out}`);

      const claude = d.row("Claude Code CLI");
      assert.ok(claude, `the row is still reported:\n${out}`);
      assert.ok(claude.startsWith(`${CHECK_SYMBOL.skip} `), `an absent optional tool is a skip, not a failure: ${claude}`);
      assert.match(claude, /optional/);

      const iso = d.row("Participant isolation");
      assert.ok(iso, out);
      assert.ok(iso.startsWith(`${CHECK_SYMBOL.warn} `), `same-uid is a warning worth a symbol, not a green tick: ${iso}`);
      assert.match(iso, /read anything you can/);

      const red = d.rows.filter((l) => l.startsWith(`${CHECK_SYMBOL.fail} `));
      assert.deepEqual(red, [], `nothing on a healthy codex-only Mac is a failure:\n${out}`);
      assert.equal(d.status, 0, `and the exit code agrees:\n${out}`);

      const pre = watchPreflight(box);
      assert.equal(pre.ok, true, `and \`morning watch\`'s preflight is not refused by an optional tool: failed ${JSON.stringify(pre.failed)}`);
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });

  it("claude present but its version check fails: a warning naming why, never ✓ and never ✗", () => {
    const box = sandbox({
      codex: 'echo "codex-cli 0.0.0-test"',
      claude: 'echo "keychain locked" >&2; exit 1',
    });
    try {
      const d = runDoctor(box);
      const out = `${d.stdout}\n${d.stderr}`;
      const claude = d.row("Claude Code CLI");
      assert.ok(claude, out);
      assert.ok(claude.startsWith(`${CHECK_SYMBOL.warn} `), `installed but not answering is a warning: ${claude}`);
      assert.doesNotMatch(claude, /install if missions use/, `it IS installed — do not tell them to install it: ${claude}`);
      assert.equal(d.status, 0, `an optional tool never changes the exit code:\n${out}`);
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });

  it("the discrimination half: no agent CLI at all is still ✗ and exit 1", () => {
    const box = sandbox({});
    try {
      const d = runDoctor(box);
      const out = `${d.stdout}\n${d.stderr}`;
      const exec = d.row("Execution tools");
      assert.ok(exec, out);
      assert.ok(exec.startsWith(`${CHECK_SYMBOL.fail} `), `a required failure still prints ✗: ${exec}`);
      assert.equal(d.status, 1, `and still exits non-zero:\n${out}`);
      assert.equal(watchPreflight(box).ok, false, "and the watch preflight still refuses");
    } finally {
      rmSync(box.root, { recursive: true, force: true });
    }
  });
});

describe("isolationCheck states its own state", () => {
  it("same-uid chosen deliberately is `warn`, and still ok — the watch preflight is not blocked", () => {
    const c = isolationCheck(
      { require: false, status: "incomplete", participant_user: null, user_source: "none" },
      { ok: true, reason: null },
    );
    assert.equal(checkState(c), "warn");
    assert.equal(c.ok, true);
  });

  it("isolation required with no usable user is still `fail`", () => {
    const c = isolationCheck(
      { require: true, status: "incomplete", participant_user: null, user_source: "none" },
      { ok: false, reason: "no isolated participant" },
    );
    assert.equal(checkState(c), "fail");
  });

  it("a working isolated user is `pass`", () => {
    const c = isolationCheck(
      { require: true, status: "user", participant_user: "stwin-agent", user_source: "env" },
      { ok: true, reason: null },
    );
    assert.equal(checkState(c), "pass");
  });
});
