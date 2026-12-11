/**
 * A REFUSED TOKEN IS QUARANTINED, NOT DESTROYED.
 *
 * Two confirmed `401 "Unauthorized — unknown CLI token"` refusals revoke the
 * machine's credential — AUTH_FAILURES_BEFORE_REVOKE, fail-closed, unchanged.
 * Until this file, `revokeLocalCredential` did that by DELETING the only copy
 * of the token. The live workers have been disconnected since 2026-10-08
 * because a refusal deleted the only token: a refusal that turned out to be
 * false (a plane fault, a wrong deploy, a hash read that lied) left nothing to
 * go back to, and a customer's overnight worker could only be re-paired by a
 * human.
 *
 * Now the revoked token moves to its own slot, `cli.token.revoked-<stamp>-<ws>`
 * (0600, in MORNING_HOME), that no code path reads as the active credential.
 * cloud.json names the slot (`revoked_token_account`) and never holds the
 * secret. `restoreQuarantinedCredential` puts it back; `morning unlink`
 * (`clearAllCliTokens`) still removes it.
 *
 * RED ON main (b1a2648), measured 2026-10-08 with lib/cloud.js at main: 0/7.
 *   Test 1 failed at its first quarantine assertion, "the revoked token's
 *   bytes are gone — the refusal destroyed the only credential (quarantine
 *   files: none)", because the revoke deleted the bytes. Tests 2-3 failed on
 *   the same missing slot, 4-5 on restoreQuarantinedCredential not existing,
 *   6 on no revoked_token_account, 7 on no quarantine_failed record.
 *   Mutations of the fix measured red: no slot delete on restore (1),
 *   a plain slice instead of the digest (6), no `revoked-` prefix check (5),
 *   no quarantine_failed (7), auth_failures kept on restore (1).
 *
 * THE cloud.json WRITE THAT THROWS (test 7, added after verification FAILED
 * f138f2a). f138f2a wrote cloud.json before clearing the active slot, so an
 * immutable cloud.json (chflags uchg; EPERM) left the machine LINKED to the
 * token the server had just refused twice — a fail-closed regression against
 * main, which cleared first. Measured 2026-10-08: on f138f2a test 7 failed
 * with "a cloud.json write that threw left the refused token in the ACTIVE
 * slot" (7/8); on main it fails only at "the refused token was destroyed"
 * (main is fail-closed there, and destroys); whole file on main 0/8.
 * macOS only: chflags is how one file refuses a rename without root.
 *
 * The fail-closed half (revoked_token, isLinked() === false, cli.token.ws-live
 * absent) is asserted again here and is still the NEGATIVE CONTROL in
 * test/a-failed-token-lookup-is-not-a-revocation.test.js.
 */
import { it, beforeEach, afterEach, mock } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, readdirSync, statSync, realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOKEN = "stwin_quarantine_me_not_destroy_me_0123456789";
const SAVED = {
  HOME: process.env.HOME,
  MORNING_HOME: process.env.MORNING_HOME,
  MORNING_CREDENTIAL_STORE: process.env.MORNING_CREDENTIAL_STORE,
};
const realFetch = globalThis.fetch;
let dir;
let mh;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "morning-quarantine-")));
  mh = join(dir, "morning-home");
  process.env.HOME = dir;
  process.env.MORNING_HOME = mh;
  process.env.MORNING_CREDENTIAL_STORE = "file";
});
afterEach(() => {
  mock.timers.reset();
  globalThis.fetch = realFetch;
  for (const [k, v] of Object.entries(SAVED)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

async function freshCloud() {
  return import(`../lib/cloud.js?quarantine-${Math.random().toString(36).slice(2)}`);
}
async function freshStore() {
  return import(`../lib/credential-store.js?quarantine-${Math.random().toString(36).slice(2)}`);
}

function link(cloud, workspace_id = "ws-live") {
  cloud.saveCloudConfig({
    workspace_id,
    token: TOKEN,
    api_base: "https://example.test/api/functions",
  });
  assert.equal(cloud.isLinked(), true, "fixture failed to link");
}

function serve(status, body) {
  globalThis.fetch = async () => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const cloudJsonText = () => readFileSync(join(mh, "cloud.json"), "utf8");
const meta = () => JSON.parse(cloudJsonText());
const quarantineFiles = () => (existsSync(mh) ? readdirSync(mh) : [])
  .filter((n) => n.startsWith("cli.token.revoked-"));
const holdingToken = () => quarantineFiles()
  .filter((n) => readFileSync(join(mh, n), "utf8").trim() === TOKEN);

async function refuseTwice(cloud) {
  serve(401, { error: "Unauthorized — unknown CLI token" });
  const first = await cloud.report("claim", { workspace_id: "ws-live" });
  assert.equal(first.reason, "auth_unconfirmed", "one refusal already revoked");
  assert.equal(cloud.isLinked(), true, "one refusal unlinked the machine");
  return cloud.report("claim", { workspace_id: "ws-live" });
}

describe("two confirmed refusals revoke the machine but keep the token, quarantined", () => {
  it("revokes fail-closed, keeps the bytes in exactly one 0600 quarantine slot, names it in cloud.json, restores, and unlink removes it", async () => {
    const cloud = await freshCloud();
    link(cloud);

    const second = await refuseTwice(cloud);

    // Fail-closed, unchanged.
    assert.equal(second.reason, "revoked_token", "a confirmed revocation did not revoke");
    assert.equal(cloud.isLinked(), false, "a revoked machine still reads as linked");
    assert.equal(cloud.linkStatus().ok, false, "linkStatus reports a revoked machine as live");
    assert.equal(cloud.loadCloudConfig(), null, "loadCloudConfig resolved a credential after a revocation");
    assert.equal(existsSync(join(mh, "cli.token.ws-live")), false, "the ACTIVE slot survived a revocation");

    // The bytes were moved, not destroyed.
    const holders = holdingToken();
    assert.equal(holders.length, 1,
      `the revoked token's bytes are gone — the refusal destroyed the only credential (quarantine files: ${quarantineFiles().join(", ") || "none"})`);
    const file = holders[0];
    assert.equal(quarantineFiles().length, 1, `more than one quarantine slot: ${quarantineFiles().join(", ")}`);
    assert.equal(statSync(join(mh, file)).mode & 0o777, 0o600, "the quarantined secret is readable by more than its owner");

    // cloud.json names the slot and never carries the secret.
    const m = meta();
    assert.equal(`cli.token.${m.revoked_token_account}`, file, "cloud.json does not name the quarantine slot that holds the token");
    assert.match(m.revoked_token_account, /^revoked-\d{8}T\d{6}Z-ws-live$/);
    assert.ok(m.revoked_at, "no revocation timestamp");
    assert.match(String(m.revoke_reason), /unknown CLI token/);
    assert.equal(m.token_expires_at, new Date(0).toISOString(), "the epoch expiry was not written");
    assert.equal(m.token, undefined);
    assert.equal(m.quarantine_failed, undefined);
    const raw = cloudJsonText();
    assert.equal(raw.includes(TOKEN), false, "cloud.json holds the stwin_ secret");
    for (const hit of raw.match(/stwin_[A-Za-z0-9_]*/g) || []) {
      assert.ok(hit.length <= 12, `cloud.json holds more of a stwin_ secret than its 12-char prefix: ${hit}`);
    }

    // The quarantine slot is never the active credential: a later process sees revoked too.
    const restarted = await freshCloud();
    assert.equal(restarted.isLinked(), false, "a fresh process read the quarantine slot as the credential");
    assert.equal(restarted.cloudCredentialHorizon().state, "revoked");

    // Restore puts the original token back as the active credential.
    const restored = restarted.restoreQuarantinedCredential(process.env);
    assert.equal(restored.ok, true, `restore refused: ${JSON.stringify(restored)}`);
    assert.equal(restarted.isLinked(), true, "restore did not relink the machine");
    assert.equal(restarted.loadCloudConfig().token, TOKEN, "the restored credential is not the original token");
    assert.equal(restarted.linkStatus().ok, true);
    const after = meta();
    for (const k of ["revoked_at", "revoke_reason", "auth_failures", "revoked_token_account"]) {
      assert.equal(after[k], undefined, `restore left ${k} behind: ${JSON.stringify(after[k])}`);
    }
    assert.notEqual(after.token_expires_at, new Date(0).toISOString(), "restore kept the epoch expiry");
    assert.deepEqual(quarantineFiles(), [], "restore left the quarantine slot on disk");
    assert.equal(readFileSync(join(mh, "cli.token.ws-live"), "utf8").trim(), TOKEN);
    assert.equal(cloudJsonText().includes(TOKEN), false, "restore wrote the secret into cloud.json");

    // A restored machine is not one refusal away from the next revocation.
    serve(401, { error: "Unauthorized — unknown CLI token" });
    const afterRestore = await restarted.report("claim", { workspace_id: "ws-live" });
    assert.equal(afterRestore.reason, "auth_unconfirmed", "restore did not clear the refusal count");
  });

  it("morning unlink (clearAllCliTokens) removes the quarantine slot", async () => {
    const cloud = await freshCloud();
    link(cloud);
    await refuseTwice(cloud);
    assert.equal(holdingToken().length, 1, "harness — the quarantine slot must exist before unlink");
    const store = await freshStore();
    const { failed } = store.clearAllCliTokens(process.env);
    assert.deepEqual(failed, []);
    assert.deepEqual(quarantineFiles(), [], "unlink left a revoked token on disk");
    assert.equal(existsSync(join(mh, "cli.token.ws-live")), false);
  });

  it("an inline legacy token in cloud.json is quarantined too, and cloud.json loses it", async () => {
    const cloud = await freshCloud();
    mkdirSync(mh, { recursive: true, mode: 0o700 });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(mh, "cloud.json"), JSON.stringify({
      workspace_id: "ws-live", token: TOKEN, api_base: "https://example.test/api/functions",
    }), { mode: 0o600 });
    cloud.revokeLocalCredential("test", process.env);
    assert.equal(cloud.isLinked(), false);
    assert.equal(holdingToken().length, 1, "an inline legacy token was destroyed, not quarantined");
    assert.equal(cloudJsonText().includes(TOKEN), false, "the inline secret stayed in cloud.json");
  });

  it("restoring with no quarantine refuses with a reason and changes nothing", async () => {
    const cloud = await freshCloud();
    assert.equal(typeof cloud.restoreQuarantinedCredential, "function", "restoreQuarantinedCredential is not exported");
    const none = cloud.restoreQuarantinedCredential(process.env);
    assert.equal(none.ok, false);
    assert.ok(none.reason, "a refused restore must say why");

    link(cloud);
    const linked = cloud.restoreQuarantinedCredential(process.env);
    assert.equal(linked.ok, false, "restore claimed success with nothing quarantined");
    assert.ok(linked.reason);
    assert.equal(cloud.isLinked(), true, "a refused restore disturbed a live link");
  });

  it("restore refuses a revoked_token_account that is not a quarantine slot", async () => {
    const cloud = await freshCloud();
    link(cloud);
    // Another workspace's live slot, named by a hand-edited cloud.json.
    const store = await freshStore();
    store.storeCliToken("ws-other", "stwin_other_workspace_live_token_00000", process.env);
    cloud.revokeLocalCredential("test", process.env);
    const m = meta();
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(mh, "cloud.json"), JSON.stringify({ ...m, revoked_token_account: "ws-other" }));
    const res = cloud.restoreQuarantinedCredential(process.env);
    assert.equal(res.ok, false, "restore copied another account's slot into the active credential");
    assert.equal(cloud.isLinked(), false);
    assert.equal(existsSync(join(mh, "cli.token.ws-other")), true, "a refused restore deleted the account it was pointed at");
  });

  it("a long or unsafe workspace id still yields one unique quarantine name inside the 64-char slice", async () => {
    const cloud = await freshCloud();
    const longWs = `ws-${"x".repeat(80)}`;
    link(cloud, longWs);
    cloud.revokeLocalCredential("test", process.env);
    const m = meta();
    assert.ok(m.revoked_token_account.length <= 64, `account ${m.revoked_token_account.length} chars — fileSecretPath would truncate it`);
    assert.match(m.revoked_token_account, /^revoked-\d{8}T\d{6}Z-[A-Za-z0-9._-]+$/);
    assert.equal(holdingToken().length, 1);
    assert.equal(cloud.restoreQuarantinedCredential(process.env).ok, true);
    assert.equal(cloud.loadCloudConfig().token, TOKEN);

    // Two workspaces sharing a long prefix do not share a quarantine name. Each
    // id fits fileSecretPath's 64 on its own (50 chars), but not after the
    // 25-char `revoked-<stamp>-` head, where a plain slice would collapse them.
    const cloud2 = await freshCloud();
    const a = `ws-${"y".repeat(45)}-a`;
    const b = `ws-${"y".repeat(45)}-b`;
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-08T01:02:03.000Z") });
    link(cloud2, a);
    cloud2.revokeLocalCredential("test", process.env);
    const accA = meta().revoked_token_account;
    link(cloud2, b);
    cloud2.revokeLocalCredential("test", process.env);
    const accB = meta().revoked_token_account;
    assert.notEqual(accA, accB, "two workspaces collapsed onto one quarantine name");
  });

  it("a cloud.json that cannot be written still leaves the machine unlinked from the refused token", {
    skip: process.platform !== "darwin" && "chflags uchg is the macOS way to make one file refuse a rename",
  }, async () => {
    const cloud = await freshCloud();
    link(cloud);
    const { execFileSync } = await import("node:child_process");
    const file = join(mh, "cloud.json");
    execFileSync("chflags", ["uchg", file]);
    let threw = null;
    try {
      try {
        cloud.revokeLocalCredential("test", process.env);
      } catch (err) {
        threw = err;
      }
    } finally {
      execFileSync("chflags", ["nouchg", file]);
    }
    assert.ok(threw, "harness — the immutable cloud.json did not make the write throw");
    assert.equal(existsSync(join(mh, "cli.token.ws-live")), false,
      "a cloud.json write that threw left the refused token in the ACTIVE slot");
    assert.equal(cloud.isLinked(), false, "a cloud.json write that threw left the machine linked to the refused token");
    const restarted = await freshCloud();
    assert.equal(restarted.isLinked(), false, "a fresh process reads the refused token as live");
    // The bytes are still kept, even though cloud.json could not name them.
    assert.equal(holdingToken().length, 1, "the refused token was destroyed when cloud.json could not be written");
  });

  it("a quarantine that cannot be written still revokes, and says so", async () => {
    const cloud = await freshCloud();
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-08T01:02:03.000Z") });
    link(cloud);
    // Occupy the exact quarantine path with a directory so the write fails.
    mkdirSync(join(mh, "cli.token.revoked-20261008T010203Z-ws-live"));
    cloud.revokeLocalCredential("test", process.env);
    assert.equal(cloud.isLinked(), false, "a failed quarantine left the machine linked");
    const m = meta();
    assert.equal(m.quarantine_failed, true, "a failed quarantine was not recorded");
    assert.equal(m.revoked_token_account, undefined, "cloud.json names a quarantine that holds nothing");
    assert.ok(m.revoked_at);
    assert.equal(existsSync(join(mh, "cli.token.ws-live")), false);
    assert.equal(cloud.restoreQuarantinedCredential(process.env).ok, false);
  });
});

/*
 * A CRASH IN THE MIDDLE OF A REVOCATION, AND MORNING_TOKEN_TTL_MS=0.
 *
 * Round 3. Under MORNING_TOKEN_TTL_MS=0 resolveActiveToken ignores the epoch
 * expiry and never reads revoked_at, so the only thing that kept a revoked
 * machine unlinked was the cleared active slot. Any cloud.json that says
 * revoked while a token still resolves read as LINKED.
 *
 * The crash is real: a child node process, under this test's temp HOME and
 * MORNING_HOME, with a --import preload that patches node:fs and calls
 * module.syncBuiltinESMExports() so cloud.js's named imports see the patch,
 * and then process.exit(137) at one interruption point. No production seam.
 *
 *   P1  right after the quarantine slot is written, before anything else
 *   P2  at the cloud.json write (the rename that commits it)
 *   P3  at the active-slot clear (its existsSync/unlinkSync), once the
 *       quarantine slot exists
 *
 * Each point is run against both shapes a refused token can have: the token
 * in its file slot only, and a legacy plaintext `token` inside cloud.json.
 *
 * The invariant, checked in this process after each crash:
 *   A. the revocation did not happen: every file that existed is byte-identical
 *      (cloud.json included), the only new files are quarantine slots holding
 *      the token (and the inert cloud.json.*.tmp scratch of a killed rename),
 *      and the machine is still linked; or
 *   B. it did: isLinked() false, linkStatus().ok false, and the quarantine slot
 *      cloud.json names holds the refused token.
 *   Never linked while cloud.json carries revoked_at. Never unlinked with the
 *   token in no slot.
 *
 * RED ON THE ROUND-2 TREE (e6cf178 + f138f2a + bdd1d9d), measured 2026-10-08:
 * 14/16. P2 with the token in its slot failed with "unlinked, but cloud.json
 * names no quarantine slot (the token cannot be restored)" — the old order
 * cleared the active slot first, so a kill at the cloud.json write left the
 * token in a slot nothing names. The TTL=0 state test failed with "a cloud.json
 * that says revoked read as linked (token still in its slot)"; its legacy half
 * (revoked_at beside a plaintext token) was probed by hand on that tree and
 * read linked too, re-migrated into cli.token.ws-live. P3 with a legacy token
 * was GREEN there: the old order's clear removed nothing and cloud.json was
 * byte-identical — branch A, the revocation did not happen.
 * Mutations of the fix measured red: no revoked_at check (P3/slot "LINKED
 * while cloud.json carries revoked_at", and the TTL=0 state test); the old
 * order back (P2/slot); no clear when the cloud.json write throws (test 7).
 */
const CRASH_PRELOAD = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
const AT = process.env.CRASH_AT;
const ACTIVE = process.env.CRASH_ACTIVE_SLOT;
const orig = { writeFileSync: fs.writeFileSync, renameSync: fs.renameSync, unlinkSync: fs.unlinkSync, existsSync: fs.existsSync };
let quarantined = false;
const armed = () => globalThis.__crashArmed === true;
const die = (where) => { try { fs.writeSync(2, "CRASHED_AT " + where + "\\n"); } catch {} process.exit(137); };
fs.writeFileSync = function (p, ...rest) {
  const r = orig.writeFileSync.call(this, p, ...rest);
  if (armed() && typeof p === "string" && basename(p).startsWith("cli.token.revoked-")) {
    quarantined = true;
    if (AT === "P1") die("P1");
  }
  return r;
};
fs.renameSync = function (from, to) {
  if (armed() && AT === "P2" && typeof to === "string" && basename(to) === "cloud.json") die("P2");
  const r = orig.renameSync.call(this, from, to);
  // Since SEC-30 (2026-11-13) the file store writes temp + rename, so the
  // quarantine slot comes into being at this rename, not at a writeFileSync.
  if (armed() && typeof to === "string" && basename(to).startsWith("cli.token.revoked-")) {
    quarantined = true;
    if (AT === "P1") die("P1");
  }
  return r;
};
const atActive = (p) => armed() && AT === "P3" && quarantined && typeof p === "string" && basename(p) === ACTIVE;
fs.existsSync = function (p) { if (atActive(p)) die("P3"); return orig.existsSync.call(this, p); };
fs.unlinkSync = function (p) { if (atActive(p)) die("P3"); return orig.unlinkSync.call(this, p); };
syncBuiltinESMExports();
`;

const CRASH_CHILD = `
const cloud = await import(process.env.CRASH_CLOUD_URL);
globalThis.__crashArmed = true;
try {
  cloud.revokeLocalCredential("Unauthorized — unknown CLI token", process.env);
} catch (err) {
  process.stderr.write("THREW " + (err && err.message) + "\\n");
  process.exit(3);
}
process.stdout.write("COMPLETED\\n");
process.exit(0);
`;

function snapshot() {
  const out = new Map();
  for (const n of existsSync(mh) ? readdirSync(mh) : []) {
    const p = join(mh, n);
    if (statSync(p).isFile()) out.set(n, readFileSync(p));
  }
  return out;
}

async function crashRevocation(point) {
  const { spawnSync } = await import("node:child_process");
  const { writeFileSync } = await import("node:fs");
  const { pathToFileURL } = await import("node:url");
  const preload = join(dir, "crash-preload.mjs");
  writeFileSync(preload, CRASH_PRELOAD);
  const env = {
    ...process.env,
    MORNING_TOKEN_TTL_MS: "0",
    CRASH_AT: point,
    CRASH_ACTIVE_SLOT: "cli.token.ws-live",
    CRASH_CLOUD_URL: pathToFileURL(join(import.meta.dirname, "..", "lib", "cloud.js")).href,
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, "--input-type=module", "-e", CRASH_CHILD], {
    env, encoding: "utf8", timeout: 30_000,
  });
  return r;
}

function seedSlot(cloud, env0) {
  cloud.saveCloudConfig({ workspace_id: "ws-live", token: TOKEN, api_base: "https://example.test/api/functions" }, env0);
}
async function seedLegacy() {
  const { writeFileSync } = await import("node:fs");
  mkdirSync(mh, { recursive: true, mode: 0o700 });
  writeFileSync(join(mh, "cloud.json"), JSON.stringify({
    workspace_id: "ws-live", token: TOKEN, api_base: "https://example.test/api/functions",
  }), { mode: 0o600 });
}

describe("a revocation killed mid-flight under MORNING_TOKEN_TTL_MS=0 is all or nothing", () => {
  for (const point of ["P1", "P2", "P3"]) {
    for (const shape of ["slot", "legacy"]) {
      it(`${point}, token ${shape === "slot" ? "in its file slot" : "inline in cloud.json (legacy)"}`, async () => {
        const env0 = { ...process.env, MORNING_TOKEN_TTL_MS: "0" };
        const seeder = await freshCloud();
        if (shape === "slot") seedSlot(seeder, env0);
        else await seedLegacy();
        assert.equal(seeder.isLinked(env0), true, "harness — the seeded machine is not linked");
        // isLinked on the legacy shape migrates it; re-seed so the crash sees the legacy shape.
        if (shape === "legacy") {
          rmSync(join(mh, "cli.token.ws-live"), { force: true });
          await seedLegacy();
        }
        const before = snapshot();

        const r = await crashRevocation(point);
        assert.equal(r.status, 137,
          `harness — the child did not die at ${point} (status ${r.status}, signal ${r.signal}): ${r.stdout}${r.stderr}`);
        assert.match(r.stderr, new RegExp(`CRASHED_AT ${point}`));

        const after = snapshot();
        const cloudBefore = before.get("cloud.json");
        const cloudAfter = after.get("cloud.json");
        const m = cloudAfter ? JSON.parse(cloudAfter.toString("utf8")) : {};
        const cloud = await freshCloud();
        const status = cloud.linkStatus(env0);
        const linked = cloud.isLinked(env0);
        const describeState = () => `cloud.json ${cloudAfter && cloudBefore && cloudAfter.equals(cloudBefore) ? "unchanged" : "changed"}, `
          + `linked=${linked}, linkStatus.ok=${status.ok}, revoked_at=${m.revoked_at ?? "-"}, `
          + `revoked_token_account=${m.revoked_token_account ?? "-"}, files=[${[...after.keys()].join(", ")}]`;

        if (m.revoked_at) {
          assert.equal(linked, false, `${point}/${shape}: LINKED while cloud.json carries revoked_at — ${describeState()}`);
          assert.equal(status.ok, false, `${point}/${shape}: linkStatus ok while cloud.json carries revoked_at — ${describeState()}`);
        }
        const holders = [...after].filter(([, b]) => b.toString("utf8").includes(TOKEN)).map(([n]) => n);
        assert.ok(holders.length > 0, `${point}/${shape}: the refused token is in no slot — ${describeState()}`);

        const untouched = [...before].every(([n, b]) => after.has(n) && after.get(n).equals(b));
        const onlyQuarantineAdded = [...after.keys()].filter((n) => !before.has(n)).every((n) =>
          /^cloud\.json\..*\.tmp$/.test(n)
          || (n.startsWith("cli.token.revoked-") && after.get(n).toString("utf8").trim() === TOKEN));
        if (untouched && onlyQuarantineAdded) {
          assert.equal(linked, true, `${point}/${shape}: nothing changed but the machine unlinked — ${describeState()}`);
          return;
        }
        assert.equal(linked, false,
          `${point}/${shape}: the crash left neither the pre-revocation state nor a revoked machine — ${describeState()}`);
        assert.equal(status.ok, false, `${point}/${shape}: linkStatus ok on a half-revoked machine — ${describeState()}`);
        assert.ok(m.revoked_token_account,
          `${point}/${shape}: unlinked, but cloud.json names no quarantine slot (the token cannot be restored) — ${describeState()}`);
        const slot = after.get(`cli.token.${m.revoked_token_account}`);
        assert.equal(slot?.toString("utf8").trim(), TOKEN,
          `${point}/${shape}: the quarantine slot cloud.json names does not hold the refused token — ${describeState()}`);
      });
    }
  }

  it("a cloud.json that says revoked is not linked whatever the TTL, in both shapes", async () => {
    const env0 = { ...process.env, MORNING_TOKEN_TTL_MS: "0" };
    const { writeFileSync } = await import("node:fs");
    const revoked = { revoked_at: new Date().toISOString(), revoke_reason: "test", token_expires_at: new Date(0).toISOString() };

    // The token still in its slot — a clear that never ran.
    const cloud = await freshCloud();
    seedSlot(cloud, env0);
    writeFileSync(join(mh, "cloud.json"), JSON.stringify({ ...meta(), ...revoked }));
    assert.equal(cloud.isLinked(env0), false, "TTL=0: a cloud.json that says revoked read as linked (token still in its slot)");
    assert.equal(cloud.linkStatus(env0).ok, false, "TTL=0: linkStatus ok on a revoked cloud.json");
    assert.equal(cloud.loadCloudConfig(env0), null);

    // A legacy plaintext token beside revoked_at must not be migrated back into the store.
    rmSync(join(mh, "cli.token.ws-live"), { force: true });
    writeFileSync(join(mh, "cloud.json"), JSON.stringify({
      workspace_id: "ws-live", token: TOKEN, api_base: "https://example.test/api/functions", ...revoked,
    }));
    assert.equal(cloud.isLinked(env0), false, "TTL=0: a revoked cloud.json with a legacy token read as linked");
    assert.equal(cloud.linkStatus(env0).ok, false);
    assert.equal(existsSync(join(mh, "cli.token.ws-live")), false, "a revoked legacy token was migrated back into the active slot");
  });

  it("under TTL=0, restore and a fresh link both clear revoked_at and link again", async () => {
    const env0 = { ...process.env, MORNING_TOKEN_TTL_MS: "0" };
    const cloud = await freshCloud();
    seedSlot(cloud, env0);
    cloud.revokeLocalCredential("test", env0);
    assert.equal(cloud.isLinked(env0), false);

    assert.equal(cloud.restoreQuarantinedCredential(env0).ok, true);
    assert.equal(meta().revoked_at, undefined, "restore left revoked_at behind");
    assert.equal(cloud.isLinked(env0), true, "restore did not relink under TTL=0");

    cloud.revokeLocalCredential("test", env0);
    assert.ok(meta().revoked_at);
    cloud.saveCloudConfig({ workspace_id: "ws-live", token: `${TOKEN}_new`, api_base: "https://example.test/api/functions" }, env0);
    assert.equal(meta().revoked_at, undefined, "morning link carried revoked_at into the fresh link");
    assert.equal(cloud.isLinked(env0), true, "morning link after a revocation did not link");
  });
});
