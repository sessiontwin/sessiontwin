/**
 * Participant isolation — adversarial + honesty tests.
 *
 * Production default: isolation REQUIRED (refuse same-UID) unless
 * STWIN_ALLOW_SAME_UID_PARTICIPANT=1. Auto-detect stwin-agent when sudo works.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  scrubParticipantEnv,
  participantIsolationStatus,
  resolveParticipantSpawn,
  claimTokenExposedInRepo,
  runtimeSecretPathsReadableBySameUid,
  hardenRuntimeSecretDirs,
  secretDirMode,
  isolationRequired,
  sameUidParticipantAllowed,
  assertParticipantIsolation,
  preflightSudoUser,
  participantIsolationThreatModel,
  resolveConfiguredParticipantUser,
  writeIsolationCanary,
  canReadSecretPath,
  PARTICIPANT_FORBIDDEN_ENV,
  DEFAULT_PARTICIPANT_OS_USER,
} from "../../src/participant-isolate.js";
import { launch } from "../../src/participant.js";

describe("participant isolation", () => {
  it("scrubParticipantEnv removes STWIN_KEY_HOME and token env vars", () => {
    const { env, stripped } = scrubParticipantEnv({
      PATH: "/usr/bin",
      HOME: "/home/op",
      STWIN_KEY_HOME: "/secret/keys",
      SESSIONTWIN_CLI_TOKEN: "stwin_leak",
      GITHUB_TOKEN: "ghp_leak",
      STWIN_LEDGER_HMAC_KEY: "ledger-hmac-key-32bytes!!",
      STWIN_REPO: "/repo",
    });
    assert.equal(env.STWIN_KEY_HOME, undefined);
    assert.equal(env.SESSIONTWIN_CLI_TOKEN, undefined);
    assert.equal(env.GITHUB_TOKEN, undefined);
    assert.equal(env.STWIN_LEDGER_HMAC_KEY, undefined);
    assert.ok(stripped.includes("STWIN_KEY_HOME"));
    assert.ok(stripped.includes("STWIN_LEDGER_HMAC_KEY"));
  });

  it("forbidden env list covers Runtime secret pointers (attack surface)", () => {
    for (const key of [
      "STWIN_KEY_HOME",
      "MORNING_CLI_TOKEN",
      "SESSIONTWIN_CLI_TOKEN",
      "LICENSE_SIGNING_SECRET",
      "GIT_TOKEN_ENCRYPTION_SECRET",
      "STWIN_LEDGER_HMAC_KEY",
    ]) {
      assert.ok(PARTICIPANT_FORBIDDEN_ENV.includes(key), key);
    }
  });

  it("production default: isolationRequired without allow", () => {
    assert.equal(isolationRequired({}), true);
    assert.equal(isolationRequired({ STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" }), false);
    assert.equal(isolationRequired({ STWIN_REQUIRE_PARTICIPANT_ISOLATION: "0" }), false);
    assert.equal(sameUidParticipantAllowed({ STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" }), true);
  });

  it("default status without allow is incomplete + require (fail closed)", () => {
    const s = participantIsolationStatus({}, { skipAutoDetect: true });
    assert.equal(s.status, "incomplete");
    assert.equal(s.require, true);
    assert.equal(s.same_os_user, true);
  });

  it("assert refuses incomplete when isolation required (no allow)", () => {
    const r = assertParticipantIsolation({}, { preflightSudo: false, skipAutoDetect: true });
    assert.equal(r.ok, false);
    assert.match(r.reason, /isolation required|provision/i);
  });

  it("STWIN_ALLOW_SAME_UID_PARTICIPANT permits incomplete (CI/demo only)", () => {
    const r = assertParticipantIsolation(
      { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" },
      { preflightSudo: false, skipAutoDetect: true },
    );
    assert.equal(r.ok, true);
    assert.equal(r.status.status, "incomplete");
  });

  it("auto-detect uses conventional user when sudo preflight passes", () => {
    const resolved = resolveConfiguredParticipantUser(
      {},
      { run: () => ({ status: 0, stderr: "", error: null }) },
    );
    assert.equal(resolved.user, DEFAULT_PARTICIPANT_OS_USER);
    assert.equal(resolved.source, "auto");
    const spawn = resolveParticipantSpawn("claude", ["-p", "hi"], {}, {
      run: () => ({ status: 0, stderr: "", error: null }),
    });
    assert.equal(spawn.mode, "sudo-user");
    assert.equal(spawn.isolatedUser, DEFAULT_PARTICIPANT_OS_USER);
  });

  it("threat model does not claim path protection under same UID", () => {
    const tm = participantIsolationThreatModel(
      { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" },
      { skipAutoDetect: true },
    );
    assert.equal(tm.same_os_user, true);
    assert.ok(tm.does_not_protect.some((x) => /absolute-path|same UID/i.test(x)));
    assert.ok(!tm.protects.some((x) => /unreadable by participant/i.test(x)));
  });

  it("STWIN_PARTICIPANT_USER selects sudo -n -u spawn wrapper", () => {
    const r = resolveParticipantSpawn("claude", ["-p", "hi"], { STWIN_PARTICIPANT_USER: "stwin-agent" });
    assert.equal(r.mode, "sudo-user");
    assert.equal(r.command, "sudo");
    assert.deepEqual(r.argv, ["-n", "-E", "-u", "stwin-agent", "--", "claude", "-p", "hi"]);
  });

  it("hardenRuntimeSecretDirs creates 0700 secret dirs under HOME", () => {
    const home = mkdtempSync(join(tmpdir(), "stwin-home-"));
    const { hardened, mode } = hardenRuntimeSecretDirs(home);
    assert.equal(mode, 0o700);
    assert.ok(hardened.length >= 4);
    const paths = runtimeSecretPathsReadableBySameUid(home);
    assert.equal(secretDirMode(paths.stwinKeysDir), 0o700);
    assert.equal(secretDirMode(paths.morningClaimsDir), 0o700);
    rmSync(home, { recursive: true, force: true });
  });

  it("ADVERSARIAL: same-UID can read Runtime canary (boundary incomplete without OS user)", () => {
    const home = mkdtempSync(join(tmpdir(), "stwin-canary-"));
    const canary = writeIsolationCanary(home, "RUNTIME-SECRET-SHOULD-BE-UNREACHABLE");
    assert.equal(canReadSecretPath(canary), true, "same UID must be able to read — honesty");
    assert.match(readFileSync(canary, "utf8"), /RUNTIME-SECRET/);
    rmSync(home, { recursive: true, force: true });
  });

  it("ADVERSARIAL: child process cannot see Runtime secret env after scrub", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-iso-"));
    const script = join(dir, "probe.mjs");
    writeFileSync(script, `
import { writeFileSync } from "node:fs";
const out = {
  hasKeyHome: Boolean(process.env.STWIN_KEY_HOME),
  hasHmac: Boolean(process.env.STWIN_LEDGER_HMAC_KEY),
  hasMorning: Boolean(process.env.MORNING_CLI_TOKEN),
  hasCli: Boolean(process.env.SESSIONTWIN_CLI_TOKEN),
  stripped: process.env.STWIN_STRIPPED_PARTICIPANT_ENV || null,
};
writeFileSync(process.env.STWIN_PROBE_OUT, JSON.stringify(out));
`);
    const outFile = join(dir, "out.json");
    const adapter = {
      id: "script",
      command: process.execPath,
      args: [script],
      brief: "env",
    };
    const { child } = launch(adapter, {
      repo: dir,
      missionId: "m-iso",
      briefPath: "",
      briefText: "",
      goal: "probe",
      script,
      env: {
        STWIN_KEY_HOME: join(dir, "keys-must-not-leak"),
        STWIN_LEDGER_HMAC_KEY: "ledger-hmac-key-must-not-leak",
        MORNING_CLI_TOKEN: "morning-must-not-leak",
        SESSIONTWIN_CLI_TOKEN: "cli-must-not-leak",
        STWIN_PROBE_OUT: outFile,
        STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
        // Scrub is what this test measures — stay same-uid so auto-detect /
        // ambient STWIN_PARTICIPANT_USER cannot pick stwin-agent and then fail
        // writing the probe under a foreign uid.
        STWIN_PARTICIPANT_USER: "",
        STWIN_PARTICIPANT_SAME_UID: "1",
      },
      stdio: "ignore",
    });
    await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
    });
    const probe = JSON.parse(readFileSync(outFile, "utf8"));
    assert.equal(probe.hasKeyHome, false);
    assert.equal(probe.hasHmac, false);
    assert.equal(probe.hasMorning, false);
    assert.equal(probe.hasCli, false);
    assert.match(String(probe.stripped || ""), /STWIN_KEY_HOME/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("ADVERSARIAL: launch refuses when require default and no OS user", () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-refuse-"));
    const script = join(dir, "noop.mjs");
    writeFileSync(script, "process.exit(0)");
    const adapter = {
      id: "script",
      command: process.execPath,
      args: [script],
      brief: "env",
    };
    assert.throws(
      () => launch(adapter, {
        repo: dir,
        missionId: "m-refuse",
        briefPath: "",
        briefText: "",
        goal: "x",
        script,
        env: {
          STWIN_ALLOW_SAME_UID_PARTICIPANT: "0",
          STWIN_PARTICIPANT_USER: "no-such-stwin-iso-user-zzz",
        },
        stdio: "ignore",
      }),
      (err) => err && (err.code === "PARTICIPANT_ISOLATION" || /isolation refused/i.test(err.message)),
    );
    rmSync(dir, { recursive: true, force: true });
  });

  it("user mode with failing sudo preflight fails closed", () => {
    const r = assertParticipantIsolation(
      { STWIN_PARTICIPANT_USER: "no-such-stwin-agent-user" },
      {
        preflightSudo: true,
        run: () => ({ status: 1, stderr: "sorry, a password is required", error: null }),
      },
    );
    assert.equal(r.ok, false);
    assert.match(r.reason, /sudo/i);
  });

  it("user mode with passing sudo preflight is ok", () => {
    const r = assertParticipantIsolation(
      { STWIN_PARTICIPANT_USER: "stwin-agent" },
      {
        preflightSudo: true,
        run: () => ({ status: 0, stderr: "", error: null }),
      },
    );
    assert.equal(r.ok, true);
    assert.equal(r.status.status, "user");
  });

  it("preflightSudoUser surfaces spawn errors", () => {
    const r = preflightSudoUser("x", {
      run: () => ({ status: null, error: new Error("ENOENT"), stderr: "" }),
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /ENOENT/);
  });

  it("legacy claim token in repo is detectable", () => {
    const dir2 = mkdtempSync(join(tmpdir(), "stwin-claim-"));
    const st = join(dir2, ".stwin");
    mkdirSync(st, { recursive: true });
    writeFileSync(join(st, "sessiontwin.json"), JSON.stringify({ claim_token: "morning:host:secret" }));
    assert.equal(claimTokenExposedInRepo(dir2, "morning:host:secret"), true);
    assert.equal(claimTokenExposedInRepo(dir2, "other"), false);
    rmSync(dir2, { recursive: true, force: true });
  });
});
