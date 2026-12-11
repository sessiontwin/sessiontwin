/**
 * A CLOUD CREDENTIAL IS NAMED BEFORE IT DIES — AND AFTER IT, THE WORKER SAYS SO.
 *
 * The CLI token in ~/.morning/cloud.json carries a local expiry
 * (`token_expires_at`, 30 days from link). When it passes, the worker turned
 * `isLinked()` false and said "not linked — run: morning link --token …" on a
 * machine linked a month ago — no date, no warning beforehand, and nothing in
 * the heartbeat. The only advance notice was a 72-hour amber row in a
 * `morning doctor` nobody runs on a night shift.
 *
 * Every clock here is INJECTED and every credential is a fixture in a scratch
 * HOME. The real ~/.morning is never read: HOME is replaced before the first
 * import of anything that resolves it.
 */
import { it, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const DAY = 24 * 60 * 60 * 1000;
/** The fixture's expiry — a fixed instant, so every "now" below is chosen, not read.
 * It sits 30 days after the real clock (at 09:00 UTC) because the claim path
 * reads the REAL clock when it loads the link: a fixed calendar date made this
 * file go red on the day that date passed (2026-10-29). */
const EXPIRES = (() => { const d = new Date(Date.now() + 30 * DAY); d.setUTCHours(9, 0, 0, 0); return d.getTime(); })();
const EXPIRES_ISO = new Date(EXPIRES).toISOString();
const EXPIRES_DAY = EXPIRES_ISO.slice(0, 10);

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

let home;
let prevHome;
let prevTtl;

/** Link the scratch HOME the way `morning link` would, with a fixed expiry. */
function link({ apiBase = "https://cloud.test/functions/v1", extra = {} } = {}) {
  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
    workspace_id: "ws-expiry",
    api_base: apiBase,
    credential_store: "file",
    linked_at: new Date(EXPIRES - 30 * DAY).toISOString(),
    token_expires_at: new Date(EXPIRES).toISOString(),
    last_success_at: new Date(EXPIRES - 10 * DAY).toISOString(),
    ...extra,
  }, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(home, ".morning", "cli.token.ws-expiry"), "stwin_crash_test\n", { mode: 0o600 });
}

before(() => {
  prevHome = process.env.HOME;
  prevTtl = process.env.MORNING_TOKEN_TTL_MS;
  delete process.env.MORNING_TOKEN_TTL_MS;
});
beforeEach(() => {
  home = tempDir("morning-cred-horizon-");
  process.env.HOME = home;
});
after(() => {
  process.env.HOME = prevHome;
  if (prevTtl === undefined) delete process.env.MORNING_TOKEN_TTL_MS;
  else process.env.MORNING_TOKEN_TTL_MS = prevTtl;
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("one reader says how long the credential has left", () => {
  it("seven days out it is EXPIRING, names the date, and names `morning connect`", async () => {
    link();
    const { cloudCredentialHorizon } = await import("../lib/cloud.js");
    const h = cloudCredentialHorizon({ nowMs: EXPIRES - 5 * DAY });
    assert.equal(h.state, "expiring");
    assert.equal(h.expires_at, EXPIRES_ISO);
    assert.ok(h.message.includes(EXPIRES_DAY), h.message);
    assert.match(h.message, /in 5d/);
    assert.match(h.message, /morning connect/);
  });

  it("CONTROL — ten days out it is valid and says nothing", async () => {
    link();
    const { cloudCredentialHorizon } = await import("../lib/cloud.js");
    const h = cloudCredentialHorizon({ nowMs: EXPIRES - 10 * DAY });
    assert.equal(h.state, "valid");
    assert.equal(h.message, null);
  });

  it("after the instant it is EXPIRED, and the sentence says the worker claims nothing", async () => {
    link();
    const { cloudCredentialHorizon } = await import("../lib/cloud.js");
    const h = cloudCredentialHorizon({ nowMs: EXPIRES + 2 * 60 * 60 * 1000 });
    assert.equal(h.state, "expired");
    assert.ok(h.message.includes(`expired ${EXPIRES_DAY}`), h.message);
    assert.match(h.message, /claims nothing/);
    assert.match(h.message, /morning connect/);
  });

  it("an unlinked machine is `absent`, not `expired`", async () => {
    const { cloudCredentialHorizon } = await import("../lib/cloud.js");
    assert.equal(cloudCredentialHorizon({ nowMs: EXPIRES }).state, "absent");
  });
});

describe("`morning doctor` warns a week ahead, not three days", () => {
  it("five days before expiry the Cloud credential row is a WARNING (it passed silently at 72h)", async () => {
    link();
    const { cloudChecks, checkState } = await import("../lib/doctor.js");
    const checks = await cloudChecks({
      nowMs: EXPIRES - 5 * DAY,
      env: { ...process.env, MORNING_DOCTOR_NO_NETWORK: "1" },
    });
    const c = checks.find((x) => x.name === "Cloud credential");
    assert.ok(c, `no Cloud credential row: ${checks.map((x) => x.name).join(", ")}`);
    assert.equal(checkState(c), "warn");
    assert.match(c.detail, /expires in 5d/);
    assert.match(c.fix, /morning connect/);
  });
});

function seedRepo() {
  const repo = tempDir("morning-cred-repo-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "test@morning.dev");
  git("config", "user.name", "morning test");
  writeFileSync(join(repo, "f.txt"), "x\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  return repo;
}

const stubs = {
  rotateLog: () => ({ rotated: false }),
  managementTick: async () => ({ state: "not_linked" }),
  sweepDecisions: async () => ({ ok: true, ran: false, settled: false }),
  planObjectives: async () => null,
  settleClosed: async () => ({ settled: 0 }),
  stayAwake: { hold() {}, release() {} },
};

async function quietly(fn) {
  const lines = [];
  const prev = console.error;
  const prevLog = console.log;
  console.error = (...a) => lines.push(a.join(" "));
  console.log = () => {};
  try {
    return { out: await fn(), lines };
  } finally {
    console.error = prev;
    console.log = prevLog;
  }
}

describe("the worker carries the horizon — heartbeat, log, and refusal", () => {
  it("a week out: the heartbeat names the expiry and the log warns, while the cycle still works", async () => {
    const cloud = await startFakeCloud();
    try {
      link({ apiBase: cloud.apiBase });
      const repo = seedRepo();
      const stamp = `warn-${Date.now()}`;
      const { watchLoop, readWatchHeartbeat } = await import(`../lib/watch.js?t=${stamp}`);
      // The REAL clock is 30 days before EXPIRES by construction; the loop's
      // clock is the injected one, three days before.
      const { out, lines } = await quietly(() => watchLoop({
        repo, demo: true, once: true, now: () => EXPIRES - 3 * DAY, ...stubs,
      }));
      assert.equal(out.empty, true, `harness: this must be an ordinary empty cycle (${out.phase}: ${out.error})`);
      const beat = readWatchHeartbeat(repo);
      assert.equal(beat.credential_state, "expiring");
      assert.equal(beat.credential_expires_at, EXPIRES_ISO);
      assert.match(beat.credential_warning, /morning connect/);
      assert.ok(lines.some((l) => l.includes(`expires ${EXPIRES_DAY}`) && /morning connect/.test(l)),
        `the log must say it: ${JSON.stringify(lines)}`);
    } finally {
      await cloud.close();
    }
  });

  it("after expiry: the loop refuses with the date and `morning connect`, and makes NO cloud call", async () => {
    const cloud = await startFakeCloud();
    try {
      link({ apiBase: cloud.apiBase });
      const repo = seedRepo();
      const stamp = `dead-${Date.now()}`;
      const { watchLoop } = await import(`../lib/watch.js?t=${stamp}`);
      const { out } = await quietly(() => watchLoop({
        repo, demo: true, once: true, now: () => EXPIRES + DAY, ...stubs,
      }));
      assert.equal(out.ok, false);
      assert.equal(out.phase, "link");
      assert.ok(out.error.includes(`expired ${EXPIRES_DAY}`), out.error);
      assert.match(out.error, /morning connect/);
      assert.doesNotMatch(out.error, /^not linked/, "a machine linked a month ago is not 'not linked'");
      assert.equal(cloud.log.length, 0, `a dead credential must not be spent on the wire: ${JSON.stringify(cloud.log)}`);
      const { readWatchFailure } = await import("../lib/companion.js");
      const rec = readWatchFailure(repo);
      assert.ok(rec, "the refusal is written where /health reads it");
      assert.match(rec.blocked.do, /morning connect/);
    } finally {
      await cloud.close();
    }
  });

  it("a single cycle (watchOnce) read against an expired clock refuses the same way", async () => {
    link();
    const stamp = `once-${Date.now()}`;
    const { watchOnce } = await import(`../lib/watch.js?t=${stamp}`);
    const repo = seedRepo();
    const out = await watchOnce({ repo, nowMs: EXPIRES + 1000 });
    assert.equal(out.phase, "link");
    assert.equal(out.credential.state, "expired");
    assert.match(out.blocked.do, /morning connect/);
  });
});

/*
 * THE BIN'S OWN GATE. `morning watch` and `morning watch install` check
 * `isLinked()` before the loop runs, so the dated refusal above was never
 * reached by a worker launchd restarts after the expiry: it printed
 * "not linked — run: morning connect" with no date. These drive the real CLI
 * with the REAL clock, so the fixture's expiry is put two days before now.
 */
describe("the CLI's own link gate names the expiry too", () => {
  // fileURLToPath, not .pathname: a URL pathname keeps a space as %20, and the CLI is then "not found".
  const BIN = fileURLToPath(new URL("../bin/morning.js", import.meta.url));
  const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, HOME: home, MORNING_CREDENTIAL_STORE: "file", NODE_TEST_CONTEXT: "" },
  });
  const expiredYesterdayish = () => new Date(Date.now() - 2 * DAY);

  it("`morning watch` after expiry: dated refusal, `morning connect`, never 'not linked', and recorded for /health", async () => {
    const when = expiredYesterdayish();
    link({ extra: { token_expires_at: when.toISOString() } });
    const repo = seedRepo();
    const r = cli("watch", "--once", "--repo", repo);
    assert.equal(r.status, 1, `exit ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`expired ${when.toISOString().slice(0, 10)}`), r.stderr);
    assert.match(r.stderr, /morning connect/);
    assert.doesNotMatch(r.stderr, /not linked/, `a machine linked a month ago is not 'not linked': ${r.stderr}`);
    const { readWatchFailure } = await import("../lib/companion.js");
    const rec = readWatchFailure(repo);
    assert.ok(rec, "the CLI gate writes the refusal where /health reads it, as the loop would have");
    assert.equal(rec.phase, "link");
    assert.match(rec.error, /expired/);
  });

  it("`morning watch install` after expiry: dated refusal naming `morning connect`, then the install", { skip: process.platform !== "darwin" && "launchd is macOS-only" }, () => {
    const when = expiredYesterdayish();
    link({ extra: { token_expires_at: when.toISOString() } });
    const repo = seedRepo();
    const r = cli("watch", "install", "--repo", repo);
    assert.equal(r.status, 1, `exit ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`expired ${when.toISOString().slice(0, 10)}`), r.stderr);
    assert.match(r.stderr, /morning connect.*then: morning watch install/s);
    assert.doesNotMatch(r.stderr, /not linked/);
  });

  it("CONTROL — a machine that was never linked keeps the original sentence, which is true for it", () => {
    const repo = seedRepo();
    const r = cli("watch", "--once", "--repo", repo);
    assert.equal(r.status, 1, `exit ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /not linked — run: morning connect/);
    assert.doesNotMatch(r.stderr, /expired/);
  });
});
