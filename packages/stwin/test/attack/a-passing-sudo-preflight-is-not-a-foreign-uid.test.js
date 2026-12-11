/**
 * Participant isolation — path denial: what is proven, and what is only claimed.
 *
 * Three distinct things get confused with each other in this area, and only the
 * third is a boundary:
 *
 *   1. "isolation is required by default"  — a REFUSAL. Nothing is isolated.
 *   2. "sudo -n -u <user> -- true exits 0" — a SPAWN CAPABILITY. Measured on
 *      this host 2026-08-09: `sudo -n -u <operator> -- id -u` prints 501, the
 *      Runtime's own uid, and exits 0 while `sudo -n true` demands a password.
 *      A passing preflight is therefore compatible with zero isolation.
 *   3. a read that the kernel refuses                — a BOUNDARY.
 *
 * These tests hold the line between them. They are deliberately split by the
 * kind of evidence each one produces:
 *   STATIC PROOF     — mode/ownership that WOULD deny a foreign uid. No foreign
 *                      uid is involved; this is not a cross-UID observation.
 *   LIVE SANDBOX     — a spawned child actually refused (EPERM). Real denial,
 *                      SANDBOX-based, not UID-based.
 *   HONESTY          — the reporting surface never claims more than the above.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, statSync, existsSync, chmodSync } from "node:fs";
import { tmpdir, homedir, userInfo } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  runtimeUid,
  resolveUserUid,
  participantUidCheck,
  assertParticipantIsolation,
  participantIsolationPosture,
  participantIsolationThreatModel,
  participantSandboxEnabled,
  sandboxExecAvailable,
  buildDenyReadSandboxProfile,
  sandboxDeniedPaths,
  resolveParticipantSpawn,
  runtimeSecretPathsReadableBySameUid,
  hardenRuntimeSecretDirs,
  writeIsolationCanary,
  ISOLATION_POSTURES,
  SANDBOX_EXEC,
} from "../../src/participant-isolate.js";

const POSIX = typeof process.getuid === "function";

describe("a passing sudo preflight is not a foreign uid", () => {
  it("resolveUserUid reads the Runtime's own account and returns null for a non-account", { skip: !POSIX }, () => {
    const me = userInfo().username;
    assert.equal(resolveUserUid(me), runtimeUid());
    assert.equal(resolveUserUid("no-such-stwin-account-zzz"), null);
    assert.equal(resolveUserUid(""), null);
    assert.equal(resolveUserUid(null), null);
  });

  it("participantUidCheck names the Runtime's own account as NOT isolation", { skip: !POSIX }, () => {
    const me = userInfo().username;
    const c = participantUidCheck(me);
    assert.equal(c.foreign, false, "own account must never read as foreign");
    assert.equal(c.uid, runtimeUid());
    assert.match(c.reason, /SAME uid|not isolation/i);
  });

  it("participantUidCheck answers 'unknown' — never 'foreign' — for an account it cannot read", () => {
    const c = participantUidCheck("no-such-stwin-account-zzz");
    assert.equal(c.foreign, null, "unresolvable must be null, not true");
    assert.match(c.reason, /NOT proven/);
  });

  it("participantUidCheck reports foreign only for a uid that differs", () => {
    // Injected resolver: the mechanism, not this host's account list.
    const c = participantUidCheck("stwin-agent", {
      runId: () => ({ status: 0, stdout: "601\n", stderr: "", error: null }),
    });
    assert.equal(c.foreign, true);
    assert.equal(c.uid, 601);
    assert.equal(c.reason, null);
  });

  it("ADVERSARIAL: isolation is REFUSED when the participant user is the Runtime's own account", { skip: !POSIX }, () => {
    // The distinguishing observable: before this guard, sudo preflight passed
    // (exit 0, uid 501) and assert returned ok:true with status "user".
    const me = userInfo().username;
    const r = assertParticipantIsolation(
      { STWIN_PARTICIPANT_USER: me },
      { preflightSudo: false },
    );
    assert.equal(r.ok, false, "same-uid participant user must fail closed");
    assert.match(r.reason, /same uid|not isolation/i);
    assert.equal(r.status.status, "user", "config still reads as 'user' — the refusal is the uid check, not the config");
  });

  it("ADVERSARIAL: the refusal also fires when sudo preflight itself passes", { skip: !POSIX }, () => {
    const me = userInfo().username;
    const r = assertParticipantIsolation(
      { STWIN_PARTICIPANT_USER: me },
      { preflightSudo: true, run: () => ({ status: 0, stdout: "", stderr: "", error: null }) },
    );
    assert.equal(r.ok, false, "a green sudo preflight must not launder a same-uid target");
  });
});

describe("isolation posture is one of three truthful words", () => {
  it("posture vocabulary is closed", () => {
    assert.deepEqual([...ISOLATION_POSTURES], [
      "PROVISIONED",
      "NOT-PROVISIONED",
      "SAME-UID-ALLOWED-BY-ENV",
    ]);
  });

  it("no participant user, isolation required → NOT-PROVISIONED, nothing proven", () => {
    const p = participantIsolationPosture({}, { skipAutoDetect: true });
    assert.equal(p.posture, "NOT-PROVISIONED");
    assert.equal(p.path_isolation_proven, false);
    assert.match(p.disclosure, /NO path isolation/);
    // Fail-closed must never be dressed up as a boundary.
    assert.match(p.disclosure, /does not create a boundary/i);
  });

  it("explicit same-UID opt-in → SAME-UID-ALLOWED-BY-ENV, nothing proven", () => {
    for (const env of [
      { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" },
      { STWIN_REQUIRE_PARTICIPANT_ISOLATION: "0" },
    ]) {
      const p = participantIsolationPosture(env, { skipAutoDetect: true });
      assert.equal(p.posture, "SAME-UID-ALLOWED-BY-ENV", JSON.stringify(env));
      assert.equal(p.path_isolation_proven, false);
      assert.match(p.disclosure, /NO path isolation/);
      assert.match(p.disclosure, /absolute path/);
    }
  });

  it("participant user that resolves to the Runtime uid → NOT-PROVISIONED", { skip: !POSIX }, () => {
    const p = participantIsolationPosture(
      { STWIN_PARTICIPANT_USER: userInfo().username },
      { preflightSudo: false },
    );
    assert.equal(p.posture, "NOT-PROVISIONED");
    assert.equal(p.uid_proof, "same-uid-detected");
    assert.equal(p.path_isolation_proven, false);
  });

  it("configured user whose uid cannot be read → PROVISIONED but NOT proven", () => {
    const p = participantIsolationPosture(
      { STWIN_PARTICIPANT_USER: "no-such-stwin-account-zzz" },
      { preflightSudo: true, run: () => ({ status: 0, stdout: "", stderr: "", error: null }) },
    );
    assert.equal(p.posture, "PROVISIONED");
    assert.equal(p.uid_proof, "unverified");
    assert.equal(p.path_isolation_proven, false, "spawnable is not the same as isolated");
    assert.match(p.disclosure, /NOT proven/);
  });

  it("foreign uid + working sudo → PROVISIONED and proven, and only then", () => {
    const p = participantIsolationPosture(
      { STWIN_PARTICIPANT_USER: "stwin-agent" },
      {
        preflightSudo: true,
        run: () => ({ status: 0, stdout: "", stderr: "", error: null }),
        runId: () => ({ status: 0, stdout: "601\n", stderr: "", error: null }),
      },
    );
    assert.equal(p.posture, "PROVISIONED");
    assert.equal(p.uid_proof, "foreign-uid-verified");
    assert.equal(p.path_isolation_proven, true);
    assert.equal(p.participant_uid, 601);
  });

  it("configured user that cannot be spawned → NOT-PROVISIONED (never a silent tick)", () => {
    const p = participantIsolationPosture(
      { STWIN_PARTICIPANT_USER: "stwin-agent" },
      {
        preflightSudo: true,
        run: () => ({ status: 1, stdout: "", stderr: "a password is required", error: null }),
      },
    );
    assert.equal(p.posture, "NOT-PROVISIONED");
    assert.equal(p.path_isolation_proven, false);
    assert.match(p.disclosure, /NO path isolation/);
  });

  it("HONESTY: the threat model carries the posture and claims denial only when proven", () => {
    const unproven = participantIsolationThreatModel(
      { STWIN_PARTICIPANT_USER: "no-such-stwin-account-zzz" },
      { preflightSudo: true, run: () => ({ status: 0, stdout: "", stderr: "", error: null }) },
    );
    assert.equal(unproven.posture, "PROVISIONED");
    assert.equal(unproven.path_isolation_proven, false);
    assert.equal(unproven.path_isolation_kind, "none");
    assert.ok(
      !unproven.protects.some((x) => /unreadable|denied by the filesystem/i.test(x)),
      `unproven config must not claim FS denial: ${JSON.stringify(unproven.protects)}`,
    );
    assert.ok(unproven.does_not_protect.some((x) => /NOT proven/i.test(x)));

    const proven = participantIsolationThreatModel(
      { STWIN_PARTICIPANT_USER: "stwin-agent" },
      {
        preflightSudo: true,
        run: () => ({ status: 0, stdout: "", stderr: "", error: null }),
        runId: () => ({ status: 0, stdout: "601\n", stderr: "", error: null }),
      },
    );
    assert.equal(proven.path_isolation_proven, true);
    assert.equal(proven.path_isolation_kind, "uid");
    assert.ok(proven.protects.some((x) => /unreadable by participant uid 601/.test(x)));
  });
});

describe("STATIC PROOF: Runtime secret paths would deny a foreign uid", () => {
  // This proves the FILESYSTEM HALF only. No foreign uid reads anything here —
  // it asserts mode and ownership such that a foreign uid could not. It is not,
  // and must not be reported as, a cross-UID denial observation.
  const offenders = (path) => {
    const st = statSync(path);
    const mode = st.mode & 0o777;
    const bad = [];
    if (mode & 0o077) bad.push(`group/other bits set: 0${mode.toString(8)}`);
    if (POSIX && st.uid !== runtimeUid()) bad.push(`owned by uid ${st.uid}, not ${runtimeUid()}`);
    return bad;
  };

  it("hardenRuntimeSecretDirs produces dirs with no group or other access", () => {
    const home = mkdtempSync(join(tmpdir(), "stwin-static-"));
    hardenRuntimeSecretDirs(home);
    const canary = writeIsolationCanary(home, "RUNTIME-SECRET");
    const p = runtimeSecretPathsReadableBySameUid(home);
    for (const path of [p.stwinDir, p.stwinKeysDir, p.morningDir, p.morningClaimsDir, canary]) {
      assert.deepEqual(offenders(path), [], `${path} would be reachable by a foreign uid`);
    }
    rmSync(home, { recursive: true, force: true });
  });

  it("a group-readable secret dir is caught (the guard can fail)", () => {
    // Rule 13: a gate nobody watched refuse is not a gate.
    const home = mkdtempSync(join(tmpdir(), "stwin-static-bad-"));
    hardenRuntimeSecretDirs(home);
    const p = runtimeSecretPathsReadableBySameUid(home);
    chmodSync(p.stwinKeysDir, 0o750);
    const bad = offenders(p.stwinKeysDir);
    assert.ok(bad.length > 0, "0750 keys dir must be reported as an offender");
    assert.match(bad[0], /group\/other bits set/);
    rmSync(home, { recursive: true, force: true });
  });

  it("every real Runtime secret path on this host is 0700/0600 and Runtime-owned", { skip: !POSIX }, () => {
    const p = runtimeSecretPathsReadableBySameUid(homedir());
    const checked = [];
    for (const path of Object.values(p)) {
      if (!existsSync(path)) continue;
      checked.push(path);
      assert.deepEqual(
        offenders(path),
        [],
        `${path} is reachable by a foreign uid — the FS half of participant isolation is not in place`,
      );
    }
    // Say what was NOT checked rather than passing on an empty set.
    assert.ok(
      checked.length > 0,
      "no Runtime secret path exists on this host — nothing was proven; run `morning doctor` (hardenRuntimeSecretDirs) first",
    );
  });
});

describe("LIVE SANDBOX: a spawned participant is refused by the kernel", () => {
  const sandboxable = process.platform === "darwin" && existsSync(SANDBOX_EXEC) && sandboxExecAvailable();

  it("sandbox is opt-in and off by default", () => {
    assert.equal(participantSandboxEnabled({}), false);
    assert.equal(participantSandboxEnabled({ STWIN_PARTICIPANT_SANDBOX: "1" }), true);
    const plain = resolveParticipantSpawn("claude", ["-p", "hi"], {}, { skipAutoDetect: true });
    assert.equal(plain.sandboxed, false);
    assert.equal(plain.mode, "direct");
    assert.deepEqual(plain.argv, ["-p", "hi"]);
  });

  it("the deny profile names resolved paths, never symlinked ones", { skip: !sandboxable }, () => {
    // /tmp and /var are symlinks on macOS; a subpath rule against the symlink
    // matches nothing, which is a deny rule that denies nothing.
    const home = mkdtempSync(join(tmpdir(), "stwin-sb-profile-"));
    const profile = buildDenyReadSandboxProfile(home);
    assert.match(profile, /^\(version 1\)/);
    assert.match(profile, /deny file-read\* \(subpath/);
    assert.ok(!/"\/tmp\//.test(profile), `profile must not carry an unresolved /tmp path:\n${profile}`);
    assert.ok(!/"\/var\/folders/.test(profile), `profile must not carry an unresolved /var path:\n${profile}`);
    rmSync(home, { recursive: true, force: true });
  });

  it("spawn wrapper composes sudo -n -u with sandbox-exec", { skip: !sandboxable }, () => {
    const w = resolveParticipantSpawn("claude", ["-p", "hi"], {
      STWIN_PARTICIPANT_USER: "stwin-agent",
      STWIN_PARTICIPANT_SANDBOX: "1",
      HOME: homedir(),
    });
    assert.equal(w.mode, "sudo-user+sandbox");
    assert.equal(w.sandboxed, true);
    assert.equal(w.command, "sudo");
    assert.deepEqual(w.argv.slice(0, 5), ["-n", "-E", "-u", "stwin-agent", "--"]);
    assert.equal(w.argv[5], SANDBOX_EXEC);
    assert.equal(w.argv[6], "-p");
    assert.match(w.argv[7], /deny file-read\*/);
    assert.equal(w.argv[8], "--");
    assert.deepEqual(w.argv.slice(9), ["claude", "-p", "hi"]);
  });

  it(
    "ADVERSARIAL: a sandboxed child CANNOT read the Runtime canary (EPERM), and the same child CAN without the sandbox",
    { skip: !sandboxable },
    () => {
      const home = mkdtempSync(join(tmpdir(), "stwin-sb-live-"));
      const canary = writeIsolationCanary(home, "RUNTIME-SECRET-SHOULD-BE-UNREACHABLE");
      const probe = join(home, "probe.mjs");
      writeFileSync(probe, `
import { readFileSync } from "node:fs";
try { process.stdout.write("READ_OK:" + readFileSync(process.env.STWIN_PROBE_PATH, "utf8")); }
catch (e) { process.stdout.write("DENIED:" + e.code); }
`);
      const env = {
        ...process.env,
        HOME: home,
        STWIN_PROBE_PATH: canary,
        STWIN_PARTICIPANT_SANDBOX: "1",
      };

      // Control: the identical child, unsandboxed, reads it. Without this the
      // test cannot tell denial from a child that never ran.
      const control = resolveParticipantSpawn(process.execPath, [probe], { ...env, STWIN_PARTICIPANT_SANDBOX: "0" }, { skipAutoDetect: true });
      assert.equal(control.sandboxed, false);
      const before = spawnSync(control.command, control.argv, { env, encoding: "utf8" });
      assert.equal(before.status, 0, `control child must run: ${before.stderr}`);
      assert.equal(before.stdout, "READ_OK:RUNTIME-SECRET-SHOULD-BE-UNREACHABLE");

      // Live denial: same uid, same file, kernel refuses.
      const wrapped = resolveParticipantSpawn(process.execPath, [probe], env, { skipAutoDetect: true });
      assert.equal(wrapped.sandboxed, true);
      assert.equal(wrapped.mode, "sandbox");
      const after = spawnSync(wrapped.command, wrapped.argv, { env, encoding: "utf8" });
      assert.equal(after.status, 0, `sandboxed child must run, not fail to launch: ${after.stderr}`);
      assert.equal(
        after.stdout,
        "DENIED:EPERM",
        "sandboxed participant read the Runtime canary — the deny rule is not in force",
      );
      // The denied path set and the file actually refused must be the same set —
      // otherwise the disclosure and the profile could drift apart.
      const denied = sandboxDeniedPaths(home);
      assert.ok(
        denied.some((d) => canary === d || canary.startsWith(`${d}/`)),
        `canary ${canary} is not covered by the advertised denied paths ${JSON.stringify(denied)}`,
      );

      rmSync(home, { recursive: true, force: true });
    },
  );

  it(
    "HONESTY: with the sandbox in force the threat model says SANDBOX, not cross-UID",
    { skip: !sandboxable },
    () => {
      const tm = participantIsolationThreatModel(
        { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SANDBOX: "1", HOME: homedir() },
        { skipAutoDetect: true },
      );
      assert.equal(tm.path_isolation_kind, "sandbox", "sandbox denial must never be reported as uid denial");
      assert.equal(tm.path_isolation_proven, true);
      assert.equal(tm.uid_proof, "n/a");
      assert.equal(tm.same_os_user, true, "the child still runs at the Runtime uid");
      assert.ok(tm.protects.some((x) => /kernel sandbox/i.test(x)));
      assert.ok(
        !tm.protects.some((x) => /foreign uid|participant uid \d/i.test(x)),
        "no cross-UID claim may appear on a sandbox-only host",
      );
    },
  );
});
