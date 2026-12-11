/**
 * A REVOKED MACHINE SAYS ONE THING, AND CAN BE RESTORED.
 *
 * On 2026-10-08 a false 401 disconnected the founder's workers. Since loop
 * round 3 two credential-shaped refusals no longer destroy the token: it moves
 * to a quarantine slot named in cloud.json (`revoked_token_account`), and
 * `restoreQuarantinedCredential` in lib/cloud.js can put it back. Two things
 * were still wrong on that machine:
 *
 *   1. `morning doctor` contradicted itself. The "Cloud link" row said
 *      "credential revoked", and the "Cloud auth failures" row, reading the
 *      `auth_failures` bookkeeping the revocation leaves behind, said
 *      "2 of 2 ... this is NOT a revocation yet; 0 more ... would revoke
 *      locally". Two rows, opposite facts, one machine. §38.
 *   2. Nothing could call the restore. The only way back from a refusal the user
 *      believed was false was a full re-connect.
 *
 * So: the auth-failures row on a revoked machine says the credential WAS
 * revoked locally, when, and where the refused token is kept (or that the
 * quarantine failed and nothing is kept). The Cloud link fix offers
 * `morning link --restore-quarantined` first when a slot exists, and only for
 * a refusal the user believes was false. The verb calls the existing function,
 * names the workspace and the slot, and never prints the token.
 *
 * ISOLATION. Every test runs under a temp HOME and a temp MORNING_HOME, with
 * MORNING_CREDENTIAL_STORE=file and MORNING_DOCTOR_NO_NETWORK=1. The link's
 * api_base is http://127.0.0.1:1, a closed loopback port, and the two
 * refusals come from a fake fetch that records every URL it was asked for, so
 * the fixture token goes nowhere. PATH starts with a directory of logging
 * fakes for `launchctl`, `security` and `claude` (each exits 1), in this
 * process and in every child, and every test asserts the launchctl and
 * security fakes were never run. Doctor is called in-process (`cloudChecks`):
 * the CLI `morning doctor` also asks launchd about the worker, which is a
 * launchctl spawn this file must not make. The CLI is spawned only for
 * `morning link --restore-quarantined` and `morning help`.
 *
 * The revoked state is built through lib/cloud.js's own path, never written by
 * hand: `saveCloudConfig`, then two `report()` calls answered 401
 * "Unauthorized — unknown CLI token", so `noteAuthFailure` and
 * `revokeLocalCredential` leave both `auth_failures` and `revoked_at` behind.
 * The one hand edit in this file is the tampered `revoked_token_account` in
 * the last test, which is the case the guard exists for.
 */
import { it, beforeEach, afterEach, mock } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cloudChecks, checkState, CHECK_SYMBOL } from "../lib/doctor.js";
import { saveCloudConfig, report, isLinked, loadCloudConfig } from "../lib/cloud.js";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "morning.js");
const TOKEN = "stwin_r4Qx9ZkLm2VwPt7Hs_restore_fixture_0123456789";
const TOKEN_HEAD = TOKEN.slice(0, 16);
const OTHER_TOKEN = "stwin_otherAccountLiveToken_never_copy_me_987654";
const API_BASE = "http://127.0.0.1:1";
const REFUSAL = "Unauthorized — unknown CLI token";

const SAVED = {};
for (const k of ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "MORNING_DOCTOR_NO_NETWORK", "PATH"]) {
  SAVED[k] = process.env[k];
}
const realFetch = globalThis.fetch;

let root;
let mh;
let fakes;
let fakeLog;
let fetched;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "morning-revoked-restore-")));
  mh = join(root, "morning-home");
  fakes = join(root, "fakebin");
  fakeLog = join(root, "fake-calls.log");
  mkdirSync(fakes);
  for (const name of ["launchctl", "security", "claude"]) {
    const p = join(fakes, name);
    writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> '${fakeLog}'\nexit 1\n`);
    chmodSync(p, 0o755);
  }
  process.env.HOME = root;
  process.env.MORNING_HOME = mh;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  process.env.MORNING_DOCTOR_NO_NETWORK = "1";
  process.env.PATH = `${fakes}:${SAVED.PATH}`;
  fetched = [];
});

afterEach(() => {
  mock.timers.reset();
  globalThis.fetch = realFetch;
  for (const [k, v] of Object.entries(SAVED)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

const cloudJson = () => join(mh, "cloud.json");
const cloudJsonBytes = () => readFileSync(cloudJson());
const meta = () => JSON.parse(readFileSync(cloudJson(), "utf8"));
const fakeCalls = () => (existsSync(fakeLog) ? readFileSync(fakeLog, "utf8") : "");
const quarantineFiles = () => (existsSync(mh) ? readdirSync(mh) : []).filter((n) => n.startsWith("cli.token.revoked-"));

function assertNoRealBinaryWasAsked() {
  const calls = fakeCalls();
  assert.doesNotMatch(calls, /^launchctl/m, `launchctl was invoked:\n${calls}`);
  assert.doesNotMatch(calls, /^security/m, `security (the keychain) was invoked:\n${calls}`);
  for (const url of fetched) {
    assert.ok(url.startsWith(`${API_BASE}/`), `a request left for somewhere other than the closed loopback: ${url}`);
  }
}

/** Link the way `morning link` does: saveCloudConfig, with the closed loopback as the plane. */
function link() {
  saveCloudConfig({ workspace_id: "ws-live", token: TOKEN, api_base: API_BASE });
  assert.equal(isLinked(), true, "fixture failed to link");
}

/** Two credential-shaped refusals through report(): noteAuthFailure, then revokeLocalCredential. */
async function refuseTwice() {
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    return new Response(JSON.stringify({ error: REFUSAL }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  };
  const first = await report("claim", { workspace_id: "ws-live" });
  assert.equal(first.reason, "auth_unconfirmed", "one refusal already revoked");
  const second = await report("claim", { workspace_id: "ws-live" });
  assert.equal(second.reason, "revoked_token", "two refusals did not revoke");
  globalThis.fetch = realFetch;
  assert.equal(isLinked(), false, "a revoked machine still reads as linked");
  const m = meta();
  assert.ok(m.revoked_at, "the revocation left no revoked_at");
  assert.ok(m.auth_failures && m.auth_failures.count >= 2,
    `fixture: the revocation must leave its auth_failures behind, got ${JSON.stringify(m.auth_failures)}`);
  return m;
}

/** cloudChecks in-process, rendered exactly as `morning doctor` prints its rows. */
async function doctorRows() {
  let probed = 0;
  const fetchImpl = async () => { probed += 1; throw new Error("doctor must not probe under MORNING_DOCTOR_NO_NETWORK=1"); };
  const checks = await cloudChecks({ fetchImpl });
  assert.equal(probed, 0, "doctor reached for the network");
  const text = checks.map((c) => {
    const state = checkState(c);
    return `${CHECK_SYMBOL[state] || "?"} ${c.name} — ${c.detail}`
      + (c.fix && state !== "pass" ? `\n  → ${c.fix}` : "");
  }).join("\n");
  const row = (name) => {
    const c = checks.find((x) => x.name === name);
    assert.ok(c, `no "${name}" row`);
    return c;
  };
  return { checks, text, row };
}

function morning(args) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8",
    cwd: root,
    env: {
      HOME: root,
      MORNING_HOME: mh,
      MORNING_CREDENTIAL_STORE: "file",
      MORNING_DOCTOR_NO_NETWORK: "1",
      PATH: `${fakes}:${dirname(process.execPath)}:/usr/bin:/bin`,
    },
    timeout: 60_000,
  });
}

function assertNoToken(out, label) {
  for (const stream of ["stdout", "stderr"]) {
    const s = String(out[stream] || "");
    assert.equal(s.includes(TOKEN), false, `${label}: the token is in ${stream}`);
    assert.equal(s.includes(TOKEN_HEAD), false, `${label}: the token's first 16 characters are in ${stream}`);
  }
}

describe("(1) doctor on a revoked machine says one thing", () => {
  it("with a quarantine slot: revoked locally at <revoked_at>, names the slot, never 'NOT a revocation yet'; the fix offers the restore first", async () => {
    link();
    const m = await refuseTwice();
    assert.match(String(m.revoked_token_account), /^revoked-\d{8}T\d{6}Z-ws-live$/, "fixture: no quarantine slot");

    const { text, row } = await doctorRows();
    assert.doesNotMatch(text, /NOT a revocation yet/i, `doctor contradicts itself on a revoked machine:\n${text}`);
    assert.doesNotMatch(text, /would revoke locally/i, `doctor contradicts itself on a revoked machine:\n${text}`);

    const af = row("Cloud auth failures");
    assert.ok(af.detail.includes(`revoked locally at ${m.revoked_at}`),
      `the auth-failures row does not say when the credential was revoked: ${af.detail}`);
    assert.ok(af.detail.includes(m.revoked_token_account),
      `the auth-failures row does not name the quarantine slot: ${af.detail}`);
    assert.notEqual(checkState(af), "pass", "a revoked credential is not a passing auth row");

    const cl = row("Cloud link");
    assert.equal(checkState(cl), "fail");
    assert.match(cl.detail, /credential revoked/);
    const restoreAt = cl.fix.indexOf("morning link --restore-quarantined");
    assert.ok(restoreAt >= 0, `the fix does not offer the restore: ${cl.fix}`);
    const relinkAt = cl.fix.indexOf("morning connect");
    assert.ok(relinkAt < 0 || restoreAt < relinkAt, `the restore is not offered first: ${cl.fix}`);
    assert.match(cl.fix, /believe.*false|false.*believe/i, `the restore is not limited to a refusal the user believes was false: ${cl.fix}`);

    assert.equal(text.includes(TOKEN), false, "doctor printed the token");
    assert.equal(text.includes(TOKEN_HEAD), false, "doctor printed the token's first 16 characters");
    assertNoRealBinaryWasAsked();
  });

  it("with quarantine_failed: says the quarantine failed, and offers only the re-link", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-08T01:02:03.000Z") });
    link();
    // Occupy the exact quarantine slot with a directory so the quarantine write fails.
    mkdirSync(join(mh, "cli.token.revoked-20261008T010203Z-ws-live"));
    const m = await refuseTwice();
    assert.equal(m.quarantine_failed, true, "fixture: the quarantine did not fail");
    assert.equal(m.revoked_token_account, undefined);

    const { text, row } = await doctorRows();
    assert.doesNotMatch(text, /NOT a revocation yet/i, text);
    assert.doesNotMatch(text, /would revoke locally/i, text);
    const af = row("Cloud auth failures");
    assert.ok(af.detail.includes(`revoked locally at ${m.revoked_at}`), af.detail);
    assert.match(af.detail, /quarantine_failed/, `the row does not say the quarantine failed: ${af.detail}`);
    const cl = row("Cloud link");
    assert.doesNotMatch(cl.fix, /--restore-quarantined/, `doctor offers a restore with nothing to restore: ${cl.fix}`);
    assert.match(cl.fix, /morning connect/);
    assertNoRealBinaryWasAsked();
  });
});

describe("(2) morning link --restore-quarantined puts the kept token back", () => {
  it("restores, exits 0, names the workspace and the slot, never prints the token, and doctor's Cloud link is no longer revoked", async () => {
    link();
    const m = await refuseTwice();
    const slot = m.revoked_token_account;
    assert.ok(slot, "fixture: no quarantine slot");

    const out = morning(["link", "--restore-quarantined"]);
    assertNoToken(out, "morning link --restore-quarantined");
    assert.equal(out.status, 0, `restore exited ${out.status}\nstdout:\n${out.stdout}\nstderr:\n${out.stderr}`);
    assert.match(out.stdout, /ws-live/, `the workspace is not named:\n${out.stdout}`);
    assert.ok(out.stdout.includes(slot), `the restored slot is not named:\n${out.stdout}`);

    assert.equal(isLinked(), true, "the restore did not relink the machine");
    assert.equal(loadCloudConfig().token, TOKEN, "the restored credential is not the original token");
    assert.deepEqual(quarantineFiles(), [], "the quarantine slot is still on disk");
    const after = meta();
    assert.equal(after.revoked_at, undefined);
    assert.equal(after.auth_failures, undefined);

    const { text, row } = await doctorRows();
    const cl = row("Cloud link");
    assert.doesNotMatch(cl.detail, /credential revoked/, `doctor still says revoked after a restore: ${cl.detail}`);
    assert.notEqual(checkState(cl), "fail", `Cloud link after restore: ${cl.detail}`);
    assert.equal(text.includes(TOKEN_HEAD), false);
    assertNoRealBinaryWasAsked();
  });

  it("is in the help", () => {
    const out = morning(["help"]);
    assert.equal(out.status, 0);
    assert.match(out.stdout, /--restore-quarantined/, "the flag is not in `morning help`");
    assertNoRealBinaryWasAsked();
  });
});

describe("(3) with nothing to restore it refuses, with the function's own reason, and changes nothing", () => {
  it("a linked machine with no quarantine", async () => {
    link();
    const before = cloudJsonBytes();
    const out = morning(["link", "--restore-quarantined"]);
    assertNoToken(out, "restore with no quarantine");
    assert.notEqual(out.status, 0, `a restore with nothing to restore exited 0:\n${out.stdout}`);
    assert.match(`${out.stdout}\n${out.stderr}`, /no revoked token is quarantined on this machine/);
    assert.deepEqual(cloudJsonBytes(), before, "a refused restore changed cloud.json");
    assert.equal(loadCloudConfig().token, TOKEN, "a refused restore touched the live credential");
    assertNoRealBinaryWasAsked();
  });

  it("a revoked machine whose quarantine failed", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-08T01:02:03.000Z") });
    link();
    mkdirSync(join(mh, "cli.token.revoked-20261008T010203Z-ws-live"));
    const m = await refuseTwice();
    assert.equal(m.quarantine_failed, true, "fixture: the quarantine did not fail");
    mock.timers.reset();
    const before = cloudJsonBytes();
    const out = morning(["link", "--restore-quarantined"]);
    assertNoToken(out, "restore after a failed quarantine");
    assert.notEqual(out.status, 0);
    assert.match(`${out.stdout}\n${out.stderr}`, /no revoked token is quarantined on this machine/);
    assert.deepEqual(cloudJsonBytes(), before, "a refused restore changed cloud.json");
    assert.equal(isLinked(), false);
    assertNoRealBinaryWasAsked();
  });

  it("a revoked_token_account that is not a quarantine slot is refused, and another account's token is not copied", async () => {
    link();
    await refuseTwice();
    const slotsBefore = quarantineFiles();
    assert.equal(slotsBefore.length, 1, "fixture: no quarantine slot");
    // The hand edit this guard exists for: cloud.json pointed at a live account.
    const tampered = { ...meta(), revoked_token_account: "ws-other" };
    writeFileSync(cloudJson(), `${JSON.stringify(tampered, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(join(mh, "cli.token.ws-other"), `${OTHER_TOKEN}\n`, { mode: 0o600 });
    const before = cloudJsonBytes();

    const { row } = await doctorRows();
    assert.doesNotMatch(row("Cloud link").fix, /--restore-quarantined/,
      "doctor offers a restore of an account that is not a quarantine slot");

    const out = morning(["link", "--restore-quarantined"]);
    assertNoToken(out, "restore of a non-quarantine account");
    assert.equal(`${out.stdout}${out.stderr}`.includes(OTHER_TOKEN), false, "another account's token was printed");
    assert.notEqual(out.status, 0);
    assert.match(`${out.stdout}\n${out.stderr}`, /is not a quarantine slot/);
    assert.deepEqual(cloudJsonBytes(), before, "a refused restore changed cloud.json");
    assert.equal(existsSync(join(mh, "cli.token.ws-live")), false, "another account's token was copied into the active slot");
    assert.deepEqual(quarantineFiles(), slotsBefore, "a refused restore touched the quarantine slot");
    assert.equal(isLinked(), false);
    assertNoRealBinaryWasAsked();
  });
});
