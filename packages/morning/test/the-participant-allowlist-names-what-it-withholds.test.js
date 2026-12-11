/**
 * THE PARTICIPANT ALLOWLIST KEEPS WHAT NO NAME REVEALS, PASSES WHAT THE
 * EXECUTOR NEEDS, AND SAYS WHAT IT WITHHELD.
 *
 * Audit v2 (2026-10-20), roadmap item 8, "switch the participant environment
 * from a denylist to an allowlist". The allowlist landed name-based inside
 * prefix families, and the verifier's second rejection found three faults in
 * it:
 *
 *   1. credentials whose NAME says nothing passed a family whole:
 *      MORNING_LICENSE (morning's own morn_ key), GIT_CONFIG_PARAMETERS /
 *      GIT_CONFIG_VALUE_n carrying `http.extraheader=Authorization: Bearer …`,
 *      and the per-launch authority stwin hands ITS participant
 *      (STWIN_PARTICIPANT_CHANNEL[_TOKEN], STWIN_FENCING_TOKEN) — which, in
 *      morning's own environment, belong to whatever launched morning;
 *   2. what Claude Code on Bedrock or Vertex routes by (AWS_REGION,
 *      AWS_PROFILE, CLOUD_ML_REGION, GOOGLE_APPLICATION_CREDENTIALS) and
 *      GOROOT were dropped;
 *   3. every drop was SILENT. MORNING_PASS_ENV, the only remedy, appeared in no
 *      log line, no doctor row and no README (stwin CLAUDE.md rule 7).
 *
 * Observables: the names and values in what a stwin child is handed; what git
 * itself reads from that environment; the stderr of a real process that
 * launches a (probe) mission; and the doctor row. Broken: the credential is in
 * the child, the routing name is not, and stderr says nothing. Healthy: the
 * reverse, with names only — a value never printed. Controls: the operator's
 * own `safe.directory` pair still reaches git, stwin's own switches still
 * pass, and a non-launch stwin call stays quiet.
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stwinChildEnv } from "../lib/stwin.js";

const STWIN_JS = fileURLToPath(new URL("../lib/stwin.js", import.meta.url));
const DOCTOR_JS = fileURLToPath(new URL("../lib/doctor.js", import.meta.url));

const HIDDEN = {
  MORNING_LICENSE: "morn_live_PLANTEDLICENSE0123456789",
  GIT_CONFIG_PARAMETERS: "'http.extraheader=Authorization: Bearer ghp_PLANTEDPARAMS0123456789abcdefABCDEF'",
  STWIN_PARTICIPANT_CHANNEL: "/planted/outer-supervisor.sock",
  STWIN_PARTICIPANT_CHANNEL_TOKEN: "PLANTEDCHANNELTOKEN0123456789abcdefABCDEF",
  STWIN_FENCING_TOKEN: "424242",
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
  GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic UExBTlRFREdJVFBBSVI=",
  GIT_CONFIG_KEY_1: "safe.directory",
  GIT_CONFIG_VALUE_1: "/work",
};
const HIDDEN_VALUES = ["PLANTEDLICENSE", "PLANTEDPARAMS", "outer-supervisor", "PLANTEDCHANNELTOKEN", "424242", "UExBTlRFREdJVFBBSVI="];
const ROUTING = {
  CLAUDE_CODE_USE_BEDROCK: "1",
  AWS_REGION: "eu-west-1",
  AWS_DEFAULT_REGION: "eu-west-1",
  AWS_PROFILE: "bedrock-fixture",
  CLAUDE_CODE_USE_VERTEX: "1",
  CLOUD_ML_REGION: "us-east5",
  GOOGLE_CLOUD_PROJECT: "fixture-project",
  GOOGLE_APPLICATION_CREDENTIALS: "/fixture/adc.json",
  VERTEX_REGION_CLAUDE_3_7_SONNET: "europe-west1",
  GOROOT: "/usr/local/go",
};
const STILL_WITHHELD = {
  AWS_ACCESS_KEY_ID: "AK" + "IAPLANTEDFIXTURE00",
  AWS_SESSION_TOKEN: "PLANTEDSESSIONTOKEN",
  DOCKER_HOST: "unix:///planted/docker.sock",
  DATABASE_URL: "postgres://app:PLANTEDDBPW@db.internal/app",
};
/* MORNING_HOME is a real directory this suite owns, made in before(). It was
 * the literal "/fixture/morning-home", and `doctor()` hardens MORNING_HOME
 * (mkdir + chmod 0700, stwin's hardenRuntimeSecretDirs) — so under root the
 * suite quietly created /fixture/morning-home/claims on the machine (stwin
 * CLAUDE.md rule 8: the harness may never reach outside its own tree), and as
 * any other user the doctor test died on EACCES before reaching the row it
 * measures. A home the harness made is the only home it may hand out. */
let CONTROL;
let ALL;
let saved;
let repo;
let homeBox;

function plant(extra = {}) {
  assert.ok(ALL && CONTROL.MORNING_HOME.startsWith(homeBox + sep),
    `HARNESS: MORNING_HOME is not inside this suite's own directory: ${CONTROL && CONTROL.MORNING_HOME}`);
  const keys = [...Object.keys(ALL), ...Object.keys(extra), "MORNING_PASS_ENV"];
  saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  delete process.env.MORNING_PASS_ENV;
  Object.assign(process.env, ALL, extra);
}

describe("the participant allowlist names what it withholds", () => {
  before(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "morning-env-withheld-")));
    execFileSync("git", ["init", "-q"], { cwd: repo });
    homeBox = realpathSync(mkdtempSync(join(tmpdir(), "morning-env-home-")));
    CONTROL = { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", MORNING_HOME: join(homeBox, "morning-home") };
    ALL = { ...HIDDEN, ...ROUTING, ...STILL_WITHHELD, ...CONTROL };
  });
  after(() => {
    rmSync(repo, { recursive: true, force: true });
    if (homeBox) rmSync(homeBox, { recursive: true, force: true });
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved || {})) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    saved = null;
  });

  it("a credential no name reveals never reaches a stwin child — and git still reads the operator's safe.directory", () => {
    plant();
    assert.equal(process.env.MORNING_LICENSE, HIDDEN.MORNING_LICENSE, "harness: the plant did not take");
    const child = stwinChildEnv(repo);
    const wire = JSON.stringify(child);
    const leaked = HIDDEN_VALUES.filter((v) => wire.includes(v));
    assert.deepEqual(leaked, [], `values a stwin child was handed that no name revealed: ${leaked.join(", ")}`);
    for (const k of ["MORNING_LICENSE", "GIT_CONFIG_PARAMETERS", "STWIN_PARTICIPANT_CHANNEL", "STWIN_PARTICIPANT_CHANNEL_TOKEN", "STWIN_FENCING_TOKEN"]) {
      assert.equal(k in child, false, `${k} reached the stwin child`);
    }
    // What git itself reads out of that environment — the observable that matters.
    const git = spawnSync("git", ["config", "--list", "--show-origin"], { cwd: repo, env: child, encoding: "utf8" });
    assert.equal(git.status, 0, `harness: git config did not run under the child env: ${git.stderr}`);
    assert.doesNotMatch(git.stdout, /extraheader/i, `git in the child still sends an extra header:\n${git.stdout}`);
    assert.match(git.stdout, /^command line:\s+safe\.directory=\/work$/m, `CONTROL: the operator's safe.directory no longer reaches git:\n${git.stdout}`);
    for (const [k, v] of Object.entries(CONTROL)) assert.equal(child[k], v, `CONTROL: ${k} must still pass`);
  });

  it("what the executor routes by reaches the agent; the credentials beside it do not", () => {
    plant();
    const child = stwinChildEnv(repo);
    const missing = Object.keys(ROUTING).filter((k) => child[k] !== ROUTING[k]);
    assert.deepEqual(missing, [], `names Claude Code (Bedrock/Vertex) or a toolchain needs that never arrived: ${missing.join(", ")}`);
    const passed = Object.keys(STILL_WITHHELD).filter((k) => k in child);
    assert.deepEqual(passed, [], `names that should still need MORNING_PASS_ENV: ${passed.join(", ")}`);
  });

  it("a launch names, on stderr, every name it withheld — never a value — and a founder-listed name is not among them", () => {
    plant();
    const probe = join(repo, "probe-stwin.mjs");
    writeFileSync(probe, `process.stdout.write("probe-ran");\n`);
    const driver = join(repo, "driver.mjs");
    writeFileSync(driver, [
      `import { stwinAsync } from ${JSON.stringify(pathToFileURL(STWIN_JS).href)};`,
      `const quiet = await stwinAsync(["status"], { repo: ${JSON.stringify(repo)}, inherit: false, bin: ${JSON.stringify(probe)} });`,
      `process.stderr.write("--after-status--\\n");`,
      `const run = await stwinAsync(["run"], { repo: ${JSON.stringify(repo)}, inherit: false, bin: ${JSON.stringify(probe)} });`,
      `process.stdout.write(JSON.stringify({ quiet: quiet.stdout, run: run.stdout }));`,
    ].join("\n"));
    const drive = (env) => spawnSync(process.execPath, [driver], { cwd: repo, env, encoding: "utf8" });

    const r = drive({ ...process.env });
    assert.equal(r.error, undefined, `HARNESS: the driver never ran: ${r.error}`);
    assert.equal(r.status, 0, `HARNESS: the driver exited ${r.status}: ${r.stderr}`);
    assert.deepEqual(JSON.parse(r.stdout), { quiet: "probe-ran", run: "probe-ran" }, "HARNESS: the probe stwin did not run for both calls");
    const [beforeRun, afterStatus] = r.stderr.split("--after-status--");
    assert.equal(afterStatus === undefined, false, `HARNESS: the driver's marker is missing: ${r.stderr}`);
    assert.doesNotMatch(beforeRun, /MORNING_PASS_ENV/, "CONTROL: a call that launches no agent announced the agent's environment");
    for (const k of Object.keys(STILL_WITHHELD)) assert.match(afterStatus, new RegExp(`\\b${k}\\b`), `the launch withheld ${k} and never said so:\n${r.stderr}`);
    assert.match(afterStatus, /MORNING_PASS_ENV/, `the launch did not name the remedy:\n${r.stderr}`);
    assert.match(afterStatus, /http\.https:\/\/github\.com\/\.extraheader/, `the launch dropped a git config pair and never said so:\n${r.stderr}`);
    for (const v of ["PLANTEDDBPW", "planted/docker.sock", "PLANTEDSESSIONTOKEN", "UExBTlRFREdJVFBBSVI="]) {
      assert.ok(!r.stderr.includes(v), `a withheld VALUE was printed: ${v}`);
    }

    const listed = drive({ ...process.env, MORNING_PASS_ENV: "DATABASE_URL" });
    assert.equal(listed.status, 0, `HARNESS: the driver exited ${listed.status}: ${listed.stderr}`);
    assert.doesNotMatch(listed.stderr, /\bDATABASE_URL\b/, "a name the founder listed was reported as withheld");
    assert.match(listed.stderr, /\bDOCKER_HOST\b/, "listing one name silenced the others");
  });

  it("the synchronous launch (`morning run` without a cloud mission) says it too", () => {
    plant();
    const driver = join(repo, "driver-sync.mjs");
    writeFileSync(driver, [
      `import { stwin } from ${JSON.stringify(pathToFileURL(STWIN_JS).href)};`,
      `const r = stwin(["run"], { repo: ${JSON.stringify(repo)}, inherit: false });`,
      `process.stdout.write(JSON.stringify({ ran: true, status: r.status }));`,
    ].join("\n"));
    const r = spawnSync(process.execPath, [driver], { cwd: repo, env: { ...process.env }, encoding: "utf8" });
    assert.equal(r.error, undefined, `HARNESS: the driver never ran: ${r.error}`);
    assert.equal(JSON.parse(r.stdout || "{}").ran, true, `HARNESS: the driver did not reach the launch: ${r.stdout} ${r.stderr}`);
    assert.match(r.stderr, /\bDOCKER_HOST\b/, `the synchronous launch withheld DOCKER_HOST and never said so:\n${r.stderr}`);
    assert.match(r.stderr, /MORNING_PASS_ENV/);
  });

  it("morning doctor shows the agent's environment as a warning row naming what is withheld", async () => {
    plant();
    const { doctor, checkState } = await import(pathToFileURL(DOCTOR_JS).href);
    const d = doctor(repo, { buildGraph: false, probeVersions: false, checkDisk: false });
    assert.equal(existsSync(join(CONTROL.MORNING_HOME, "claims")), true,
      "HARNESS: doctor did not harden the MORNING_HOME this suite handed it — it ran against some other home");
    const row = d.checks.find((c) => /agent environment/i.test(c.name));
    assert.ok(row, `no doctor row names the agent's environment: ${d.checks.map((c) => c.name).join(", ")}`);
    assert.equal(checkState(row), "warn", `withheld names are a warning, not ${checkState(row)}`);
    assert.equal(row.required, false, "a withheld name must not fail doctor");
    assert.match(row.detail, /\bDOCKER_HOST\b/);
    assert.match(row.detail, /MORNING_PASS_ENV/);
    assert.ok(!row.detail.includes("PLANTEDDBPW"), "the doctor row printed a value");
  });
});
