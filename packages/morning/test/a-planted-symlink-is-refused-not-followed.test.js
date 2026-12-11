/**
 * A PLANTED SYMLINK IS REFUSED, NOT FOLLOWED (SEC-09, SEC-30 — audit 2026-11-13).
 *
 * SEC-09: `writeWatchHeartbeat` mirrors the heartbeat into
 * `<repo>/.stwin/watch.heartbeat.json` with a plain writeFileSync. A repository
 * that commits that path as a symlink had its target overwritten, with this
 * account's permissions, every watch cycle. `writeClaimedStreams` (fleet-claim)
 * writes into the repository the same way.
 *
 * SEC-30: the credential file store wrote `cli.token.<ws>` through a symlink,
 * read a token through one, never checked who owns or can write the directory,
 * and wrote in place.
 *
 * THE OBSERVABLE: the bytes of the symlink's TARGET after the write (unchanged
 * when refused, the payload when followed), and whether the path is still a
 * link. Each case first proves the harness: the link really points at the
 * target before the write.
 */
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { describe } from "./loud-describe.js";
import {
  chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEYS = ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE"];
const SAVED = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const root = mkdtempSync(join(tmpdir(), "morning-symlink-"));
const home = join(root, "home");
mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.MORNING_HOME = join(home, ".morning");
process.env.MORNING_CREDENTIAL_STORE = "file";

const { writeWatchHeartbeat, inRepoHeartbeatPath } = await import("../lib/watch.js");
const { writeClaimedStreams, fleetStreamsPath } = await import("../lib/fleet-claim.js");
const { storeCliToken, loadCliToken, fileSecretPath } = await import("../lib/credential-store.js");

after(() => {
  for (const [k, v] of Object.entries(SAVED)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

const VICTIM = "operator file — must survive\n";

function victim(name) {
  const p = join(root, name);
  writeFileSync(p, VICTIM);
  return p;
}

function repoWith(name) {
  const repo = join(root, name);
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  return repo;
}

describe("SEC-09 — the watch heartbeat mirror refuses a committed symlink", () => {
  it("a symlink at .stwin/watch.heartbeat.json is not written through", () => {
    const repo = repoWith("repo-hb");
    const target = victim("victim-hb");
    symlinkSync(target, inRepoHeartbeatPath(repo));
    assert.ok(lstatSync(inRepoHeartbeatPath(repo)).isSymbolicLink(), "harness failure — no link planted");
    writeWatchHeartbeat(repo, { phase: "test" });
    assert.equal(readFileSync(target, "utf8"), VICTIM, "the heartbeat was written through the committed symlink");
  });

  it("a .stwin directory that is itself a symlink is not written into", () => {
    const repo = join(root, "repo-hb-dir");
    mkdirSync(repo, { recursive: true });
    const elsewhere = join(root, "elsewhere-hb");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(repo, ".stwin"));
    writeWatchHeartbeat(repo, { phase: "test" });
    assert.deepEqual(readdirSync(elsewhere), [], "the heartbeat was written into the directory .stwin points at");
  });

  it("CONTROL — a plain repository still gets its mirror", () => {
    const repo = repoWith("repo-hb-plain");
    writeWatchHeartbeat(repo, { phase: "test" });
    const hb = JSON.parse(readFileSync(inRepoHeartbeatPath(repo), "utf8"));
    assert.equal(hb.pid, process.pid);
    assert.equal(hb.phase, "test");
  });
});

describe("SEC-09 — the claimed fleet plan refuses a symlink in the repository", () => {
  const plan = { parent: { goal: "g", doneWhen: "true" }, streams: [] };

  it("a symlink at the streams path is not written through", () => {
    const repo = join(root, "repo-fleet");
    const path = fleetStreamsPath(repo, "m1");
    mkdirSync(join(path, ".."), { recursive: true });
    const target = victim("victim-fleet");
    symlinkSync(target, path);
    assert.throws(() => writeClaimedStreams(repo, "m1", plan), /symlink/);
    assert.equal(readFileSync(target, "utf8"), VICTIM, "the fleet plan was written through the symlink");
  });

  /* Verifier round 2 (2026-11-13): the check covered the file and its last
   * directory only. A committed `.stwin -> <operator dir>` one level up, and
   * mkdirSync({recursive}) following it, wrote the plan outside the repo. */
  it("a symlink ABOVE the plan's directory (.stwin -> elsewhere) is not written through", () => {
    const repo = join(root, "repo-fleet-ancestor");
    mkdirSync(repo, { recursive: true });
    const elsewhere = join(root, "operator-dir");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(repo, ".stwin"));
    assert.throws(() => writeClaimedStreams(repo, "m1", plan), /symlink/);
    assert.deepEqual(readdirSync(elsewhere), [], "the fleet plan (or its directory) was created outside the repository");
  });

  it("CONTROL — a plain repository still gets its plan, 0600", () => {
    const repo = join(root, "repo-fleet-plain");
    mkdirSync(repo, { recursive: true });
    const path = writeClaimedStreams(repo, "m1", plan);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).parent.goal, "g");
    assert.equal(statSync(path).mode & 0o777, 0o600);
  });
});

describe("SEC-30 — the credential file store follows no symlink and trusts no foreign directory", () => {
  const dir = () => process.env.MORNING_HOME;
  before(() => mkdirSync(dir(), { recursive: true, mode: 0o700 }));

  it("a symlink at cli.token.<ws> is not written through, and the store says why", () => {
    const target = victim("victim-token");
    symlinkSync(target, fileSecretPath("ws-link"));
    // A refused store throws, as any failed file write here always has.
    let r = null;
    assert.throws(() => { r = storeCliToken("ws-link", "stwin_NEW"); }, /symlink|regular file/,
      () => `the store did not refuse: ${JSON.stringify(r)}`);
    assert.equal(readFileSync(target, "utf8"), VICTIM, "the token was written through the symlink");
  });

  it("a token is never READ through a symlink (someone else's token is not theirs)", () => {
    const planted = join(root, "planted-token");
    writeFileSync(planted, "stwin_ATTACKER\n");
    symlinkSync(planted, fileSecretPath("ws-read"));
    assert.throws(() => loadCliToken("ws-read"), /credential store refused/);
  });

  it("a group- or world-writable store directory is refused by name", () => {
    chmodSync(dir(), 0o777);
    try {
      const r = storeCliToken("ws-loose", "stwin_X");
      // fileSet chmods the directory it owns back to 0700 before the check, so
      // a loose mode it can repair is repaired, not refused…
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(statSync(dir()).mode & 0o777, 0o700, "the store directory was left writable by others");
      // …and a read under a loose directory is refused rather than trusted.
      chmodSync(dir(), 0o777);
      assert.throws(() => loadCliToken("ws-loose"), /writable by other accounts/);
    } finally {
      chmodSync(dir(), 0o700);
    }
  });

  it("a store directory that is a symlink is refused", () => {
    const real = join(root, "real-store");
    mkdirSync(real, { mode: 0o700 });
    const saved = process.env.MORNING_HOME;
    process.env.MORNING_HOME = join(root, "linked-store");
    symlinkSync(real, process.env.MORNING_HOME);
    try {
      assert.throws(() => storeCliToken("ws-dirlink", "stwin_Y"), /is a symlink/);
      assert.deepEqual(readdirSync(real), [], "the token was written into the directory the link points at");
    } finally {
      process.env.MORNING_HOME = saved;
    }
  });

  /* Verifier round 2 (2026-11-13): the trust check made loadCliToken throw
   * under a group-writable MORNING_HOME, revokeLocalCredential swallowed that
   * as "no token", quarantined nothing and cleared the active slot — the
   * token destroyed. On base it was quarantined. The observable: where the
   * token's bytes are after the revocation (somewhere, or nowhere). */
  it("a revocation under a store it refuses to read destroys nothing, and says why", async () => {
    const { saveCloudConfig, revokeLocalCredential } = await import("../lib/cloud.js");
    const TOKEN = `stwin_${"E".repeat(32)}`;
    saveCloudConfig({ token: TOKEN, workspace_id: "ws-rev", api_base: "https://example.invalid" });
    assert.equal(readFileSync(fileSecretPath("ws-rev"), "utf8").trim(), TOKEN, "harness failure — the token was not stored");
    chmodSync(dir(), 0o770);
    try {
      revokeLocalCredential("revoked");
    } finally {
      chmodSync(dir(), 0o700);
    }
    const holders = readdirSync(dir())
      .filter((n) => n.startsWith("cli.token."))
      .filter((n) => readFileSync(join(dir(), n), "utf8").trim() === TOKEN);
    assert.ok(holders.length > 0, "the revocation destroyed the token: no slot holds it any more");
    const meta = JSON.parse(readFileSync(join(dir(), "cloud.json"), "utf8"));
    assert.ok(meta.revoked_at, "harness failure — the revocation did not happen");
    if (!meta.revoked_token_account) {
      // Not quarantined: then the refusal is on record, not swallowed.
      assert.equal(meta.quarantine_failed, true, `cloud.json hides that the quarantine failed: ${JSON.stringify(meta)}`);
      assert.match(String(meta.quarantine_error || ""), /writable by other accounts/);
    }
  });

  it("CONTROL — a plain store writes 0600 and reads back, with no temp file left", () => {
    const r = storeCliToken("ws-plain", "stwin_PLAIN");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(loadCliToken("ws-plain"), "stwin_PLAIN");
    assert.equal(statSync(fileSecretPath("ws-plain")).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(dir()).filter((n) => n.endsWith(".tmp")), [], "a temp file was left behind");
  });
});
