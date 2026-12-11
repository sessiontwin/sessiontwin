/**
 * A MOVED MORNING HOME IS STILL A SECRET.
 *
 * morning keeps its machine credential (`cloud.json`), its claim leases and the
 * rest of its state in ONE directory, resolved by `morningHome()` in morning's
 * `lib/paths.js`: `$MORNING_HOME` when that is a non-empty absolute path outside
 * any git repository, otherwise `$HOME/.morning`. Until 2026-10-07 there was no
 * override, and stwin's participant isolation hard-coded `join(home, ".morning")`
 * in four places — the 0700 hardening, the sandbox deny profile, the advertised
 * deny list and the same-UID disclosure.
 *
 * So the day morning learned MORNING_HOME, an operator who used it moved them
 * live credential OUT of everything stwin protects: the directory that really
 * held `cloud.json` was neither chmodded 0700 nor named in the sandbox profile,
 * and a sandboxed participant could read it by absolute path while the
 * disclosure said `~/.morning` was denied. A deny rule over a directory that no
 * longer holds the secret is rule 11 — the check did not fail, it ceased to
 * exist.
 *
 * What these tests hold:
 *   · MORNING_HOME, when morning would use it, is hardened 0700 and denied.
 *   · the default `~/.morning` STAYS hardened and denied beside it — a
 *     participant must read neither, and an old credential left in the default
 *     dir after a move is still a credential.
 *   · the rules morning refuses are not guessed at here either: a relative, an
 *     empty, or an in-repository MORNING_HOME is ignored (morning would refuse
 *     to start with it, so no secret lives there), and is never chmodded.
 *   · the value is the RUNTIME's: a participant cannot point the protection
 *     somewhere else through `adapter.env`.
 *   · LIVE, where the kernel sandbox exists: a sandboxed child is refused the
 *     moved credential (EPERM), and the identical unsandboxed child reads it.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync, existsSync, chmodSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  runtimeSecretPathsReadableBySameUid,
  hardenRuntimeSecretDirs,
  buildDenyReadSandboxProfile,
  sandboxDeniedPaths,
  resolveParticipantSpawn,
  participantContributedEnv,
  sandboxExecAvailable,
  participantIsolationThreatModel,
  SANDBOX_EXEC,
} from "../../src/participant-isolate.js";

const mode = (p) => statSync(p).mode & 0o777;

/** A scratch root holding a fake HOME and a separate MORNING_HOME, outside any repo. */
function scratch() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "stwin-morning-home-")));
  const home = join(root, "home");
  const morningHome = join(root, "elsewhere", "morning-state");
  mkdirSync(home, { recursive: true });
  return { root, home, morningHome };
}

describe("a moved morning home is still a secret", () => {
  let saved;
  before(() => { saved = process.env.MORNING_HOME; delete process.env.MORNING_HOME; });
  after(() => { if (saved === undefined) delete process.env.MORNING_HOME; else process.env.MORNING_HOME = saved; });

  it("the secret-path plan names MORNING_HOME and keeps the default ~/.morning beside it", () => {
    const { root, home, morningHome } = scratch();
    try {
      const p = runtimeSecretPathsReadableBySameUid(home, { MORNING_HOME: morningHome });
      const values = Object.values(p);
      assert.ok(values.includes(morningHome), `MORNING_HOME ${morningHome} missing from ${JSON.stringify(p)}`);
      assert.ok(values.includes(join(morningHome, "cloud.json")), "the moved credential file is not named");
      assert.ok(values.includes(join(morningHome, "claims")), "the moved claims dir is not named");
      assert.ok(values.includes(join(home, ".morning")), "the default ~/.morning must stay in the plan");
      assert.ok(values.includes(join(home, ".morning", "cloud.json")), "the default credential must stay in the plan");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("hardenRuntimeSecretDirs chmods MORNING_HOME (from the runtime's own environment) to 0700, and the default too", () => {
    const { root, home, morningHome } = scratch();
    try {
      // Pre-existing and wide open — the state an operator's `mkdir` leaves.
      mkdirSync(join(morningHome, "claims"), { recursive: true });
      chmodSync(morningHome, 0o755);
      chmodSync(join(morningHome, "claims"), 0o755);
      process.env.MORNING_HOME = morningHome;
      // The exact call src/participant.js makes: a home and nothing else.
      const { hardened } = hardenRuntimeSecretDirs(home);
      assert.equal(mode(morningHome), 0o700, `MORNING_HOME left 0${mode(morningHome).toString(8)}`);
      assert.equal(mode(join(morningHome, "claims")), 0o700, "MORNING_HOME/claims not hardened");
      assert.equal(mode(join(home, ".morning")), 0o700, "default ~/.morning no longer hardened");
      assert.equal(mode(join(home, ".morning", "claims")), 0o700, "default ~/.morning/claims no longer hardened");
      assert.ok(hardened.includes(morningHome), "the report must name what was hardened");
    } finally {
      delete process.env.MORNING_HOME;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the sandbox profile and the advertised deny list cover BOTH morning homes", () => {
    const { root, home, morningHome } = scratch();
    try {
      const env = { MORNING_HOME: morningHome };
      const profile = buildDenyReadSandboxProfile(home, env);
      assert.ok(profile.includes(`(deny file-read* (subpath ${JSON.stringify(morningHome)}))`),
        `profile does not deny MORNING_HOME:\n${profile}`);
      assert.ok(profile.includes(`(deny file-read* (subpath ${JSON.stringify(join(home, ".morning"))}))`),
        `profile stopped denying the default ~/.morning:\n${profile}`);
      const denied = sandboxDeniedPaths(home, env);
      for (const want of [
        join(morningHome, "cloud.json"), join(morningHome, "claims"),
        join(home, ".morning", "cloud.json"), join(home, ".morning", "claims"),
      ]) {
        assert.ok(denied.includes(want), `${want} not in advertised deny list ${JSON.stringify(denied)}`);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("resolveParticipantSpawn puts MORNING_HOME in the profile it actually hands sandbox-exec", () => {
    const { root, home, morningHome } = scratch();
    try {
      const w = resolveParticipantSpawn(process.execPath, ["x.js"], {
        HOME: home, MORNING_HOME: morningHome, STWIN_PARTICIPANT_SANDBOX: "1",
      }, { skipAutoDetect: true, runSandboxProbe: () => ({ status: 0 }) });
      if (process.platform !== "darwin" || !existsSync(SANDBOX_EXEC)) {
        assert.equal(w.sandboxed, false); // no sandbox-exec: nothing to inspect, said so
        return;
      }
      assert.equal(w.sandboxed, true);
      const profile = w.argv[w.argv.indexOf("-p") + 1];
      assert.ok(profile.includes(JSON.stringify(morningHome)), `spawned profile misses MORNING_HOME:\n${profile}`);
      assert.ok(profile.includes(JSON.stringify(join(home, ".morning"))), `spawned profile misses ~/.morning:\n${profile}`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("a participant cannot choose MORNING_HOME through adapter.env", () => {
    const r = participantContributedEnv({ MORNING_HOME: "/tmp/participant-chosen", OTHER: "1" });
    assert.deepEqual(r.refused, ["MORNING_HOME"]);
    assert.equal(Object.hasOwn(r.env, "MORNING_HOME"), false);
    assert.equal(r.env.OTHER, "1");
  });

  it("a relative, empty, or in-repository MORNING_HOME is ignored exactly as morning refuses it — and never chmodded", () => {
    const { root, home } = scratch();
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, ".git"), { recursive: true });
      const inRepo = join(repo, "state");
      mkdirSync(inRepo, { recursive: true });
      chmodSync(inRepo, 0o755);
      const baseline = Object.values(runtimeSecretPathsReadableBySameUid(home, {})).sort();
      for (const bad of ["relative/morning", "", inRepo]) {
        const p = Object.values(runtimeSecretPathsReadableBySameUid(home, { MORNING_HOME: bad })).sort();
        assert.deepEqual(p, baseline, `MORNING_HOME=${JSON.stringify(bad)} changed the plan: ${JSON.stringify(p)}`);
        assert.ok(p.every((x) => x.startsWith("/")), "a relative path reached the plan");
      }
      process.env.MORNING_HOME = inRepo;
      hardenRuntimeSecretDirs(home);
      assert.equal(mode(inRepo), 0o755, "an in-repository MORNING_HOME must not be chmodded — morning never uses it");
      assert.equal(mode(join(home, ".morning")), 0o700, "the default is still hardened when MORNING_HOME is refused");
    } finally {
      delete process.env.MORNING_HOME;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("MORNING_HOME equal to the default is one directory, not two entries", () => {
    const { root, home } = scratch();
    try {
      const def = join(home, ".morning");
      const denied = sandboxDeniedPaths(home, { MORNING_HOME: `${def}/` });
      assert.equal(denied.length, new Set(denied).size, `duplicate entries: ${JSON.stringify(denied)}`);
      assert.deepEqual(denied.sort(), sandboxDeniedPaths(home, {}).sort());
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it(
    "the threat model's deny list and its sentence name the moved directory, not only ~/.morning",
    { skip: !(process.platform === "darwin" && existsSync(SANDBOX_EXEC)) && "no sandbox-exec binary — NOT_MEASURED" },
    () => {
      const { root, home, morningHome } = scratch();
      try {
        const tm = participantIsolationThreatModel(
          { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SANDBOX: "1", HOME: home, MORNING_HOME: morningHome },
          { skipAutoDetect: true, runSandboxProbe: () => ({ status: 0 }) },
        );
        assert.ok(tm.sandbox.denies.includes(join(morningHome, "cloud.json")), JSON.stringify(tm.sandbox.denies));
        assert.ok(tm.protects.some((x) => /kernel sandbox/.test(x) && x.includes(morningHome)),
          `no protects line names ${morningHome}: ${JSON.stringify(tm.protects)}`);
      } finally { rmSync(root, { recursive: true, force: true }); }
    },
  );

  const sandboxable = process.platform === "darwin" && existsSync(SANDBOX_EXEC) && sandboxExecAvailable();
  it(
    "LIVE: a sandboxed child cannot read the credential under MORNING_HOME (EPERM); the same child unsandboxed can",
    { skip: !sandboxable && "no working sandbox-exec on this host — NOT_MEASURED" },
    () => {
      const { root, home, morningHome } = scratch();
      try {
        mkdirSync(morningHome, { recursive: true });
        const secret = join(morningHome, "cloud.json");
        writeFileSync(secret, "MOVED-CREDENTIAL", { mode: 0o600 });
        const probe = join(root, "probe.mjs");
        writeFileSync(probe, `
import { readFileSync } from "node:fs";
try { process.stdout.write("READ_OK:" + readFileSync(process.env.STWIN_PROBE_PATH, "utf8")); }
catch (e) { process.stdout.write("DENIED:" + e.code); }
`);
        const env = { ...process.env, HOME: home, MORNING_HOME: morningHome, STWIN_PROBE_PATH: secret, STWIN_PARTICIPANT_SANDBOX: "1" };

        const control = resolveParticipantSpawn(process.execPath, [probe], { ...env, STWIN_PARTICIPANT_SANDBOX: "0" }, { skipAutoDetect: true });
        assert.equal(control.sandboxed, false);
        const before = spawnSync(control.command, control.argv, { env, encoding: "utf8" });
        assert.equal(before.status, 0, `control child must run: ${before.stderr}`);
        assert.equal(before.stdout, "READ_OK:MOVED-CREDENTIAL");

        const wrapped = resolveParticipantSpawn(process.execPath, [probe], env, { skipAutoDetect: true });
        assert.equal(wrapped.sandboxed, true);
        const after = spawnSync(wrapped.command, wrapped.argv, { env, encoding: "utf8" });
        assert.equal(after.status, 0, `sandboxed child must run, not fail to launch: ${after.stderr}`);
        assert.equal(after.stdout, "DENIED:EPERM",
          "a sandboxed participant read the credential under MORNING_HOME — the deny rule does not cover it");
      } finally { rmSync(root, { recursive: true, force: true }); }
    },
  );
});
