/**
 * THE HOSTED BEARER NEVER REACHES A PARTICIPANT.
 *
 * SESSIONTWIN_WORKER_TOKEN is a hosted worker's own bearer for /report
 * (pending, claim, steps, close). `bin/morning.js` calls holdHostedToken()
 * before any command runs: the value moves into lib/hosted.js's memory and the
 * key is deleted from process.env, so no child can report on its own mission.
 *
 * Audit `morning-control-hosted-token-refill`: `morning watch` then calls
 * applyMorningServiceEnv() (lib/watch.js), which fills every UNSET key from
 * MORNING_HOME/sessiontwin-service.env — including the one holdHostedToken
 * just deleted. stwin's childEnv stripped only SESSIONTWIN_SERVICE_TOKEN, so
 * when that file also held the bearer, every mission's participant (and every
 * repo test command run through stwinChildEnv) inherited it.
 *
 * Two layers, two guards (CLAUDE.md rule 6):
 *   1  the refill — after holdHostedToken, applyMorningServiceEnv leaves
 *      SESSIONTWIN_WORKER_TOKEN out of process.env, while still filling the
 *      file's other keys (control: the filler ran).
 *   2  the child env — stwinChildEnv drops the bearer even when the caller's
 *      process.env or an explicit `env` carries it.
 *   3  a real spawn through stwinAsync (injected bin): after the hosted start
 *      sequence (holdHostedToken, then applyMorningServiceEnv), the spawned
 *      child process reports the bearer absent from its own environment.
 *   4  control — morning's own process still has the bearer through
 *      hostedToken(process.env), so the fix is not "lose the credential".
 *
 * MONOREPO ADAPTATION (hand-port of morning f33daf4, 2026-11-20). Here audit v2
 * M8 already makes a HOSTED process fill nothing from that file, so the
 * hosted-start refill of arm 1 is closed on this tree by M8 and its control is
 * M8's own `skipped: "hosted"`, not "the file's other keys were filled". What
 * M8 does not cover is a process that is NOT hosted when the file is read:
 * arm 1b — the file's copy of the bearer is never filled into process.env,
 * while its other keys are (control: the filler ran). Arms 2-4 as upstream.
 *
 * Isolation: HOME and MORNING_HOME are temp dirs, MORNING_CREDENTIAL_STORE=file,
 * and process.env is restored key-for-key after every arm. No network.
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stwinChildEnv, stwinAsync } from "../lib/stwin.js";
import { applyMorningServiceEnv } from "../lib/watch.js";
import { holdHostedToken, hostedToken, HOSTED_TOKEN_ENV } from "../lib/hosted.js";

const BEARER = "stsa_HOSTEDBEARER_0123456789abcdef0123456789";
const KEYS = ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "MORNING_HOSTED",
  HOSTED_TOKEN_ENV, "SESSIONTWIN_SERVICE_TOKEN", "SESSIONTWIN_WORKSPACE_ID", "SESSIONTWIN_API_BASE"];

const made = [];
const temp = (prefix) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(d);
  return d;
};

let saved;
let home;
let mhome;
let repo;

before(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  home = temp("morning-bearer-home-");
  mhome = temp("morning-bearer-mhome-");
  repo = temp("morning-bearer-repo-");
  writeFileSync(join(mhome, "sessiontwin-service.env"), [
    "# planted by the-hosted-bearer-never-reaches-a-participant.test.js",
    `export ${HOSTED_TOKEN_ENV}=${BEARER}`,
    "SESSIONTWIN_WORKSPACE_ID=ws-bearer-planted",
    "",
  ].join("\n"));
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

after(() => {
  holdHostedToken({ MORNING_HOSTED: "1", [HOSTED_TOKEN_ENV]: "" }); // clear the held copy
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The hosted start sequence: bearer in the env, held, then watch's service-env fill. */
function hostedStart() {
  process.env.HOME = home;
  process.env.MORNING_HOME = mhome;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  process.env.MORNING_HOSTED = "1";
  delete process.env.SESSIONTWIN_WORKSPACE_ID;
  process.env[HOSTED_TOKEN_ENV] = BEARER;
  assert.equal(holdHostedToken(process.env), true, "HARNESS — hosted mode was not on");
  assert.equal(process.env[HOSTED_TOKEN_ENV], undefined,
    "HARNESS — holdHostedToken did not take the bearer out of process.env");
  const r = applyMorningServiceEnv(process.env, { home });
  assert.equal(r.path, join(mhome, "sessiontwin-service.env"),
    "HARNESS — applyMorningServiceEnv read a file other than the temp MORNING_HOME's");
  // M8: a hosted process fills nothing from this file. Said, so a green below
  // is a green about the hosted start sequence and not about a filler that
  // never looked.
  assert.equal(r.skipped, "hosted", `HARNESS — the hosted fill did not take M8's path: ${JSON.stringify(r)}`);
  return r;
}

function leaks(env) {
  return Object.entries(env).filter(([, v]) => String(v ?? "").includes(BEARER)).map(([k]) => k);
}

describe("the hosted /report bearer never reaches a stwin child", () => {
  it("arm 1 — applyMorningServiceEnv does not refill the bearer holdHostedToken removed", () => {
    hostedStart();
    assert.equal(process.env[HOSTED_TOKEN_ENV], undefined,
      "applyMorningServiceEnv put SESSIONTWIN_WORKER_TOKEN back into process.env after holdHostedToken removed it");
  });

  it("arm 1b — not hosted: the file's copy of the bearer is not filled, its other keys are", () => {
    process.env.HOME = home;
    process.env.MORNING_HOME = mhome;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    delete process.env.MORNING_HOSTED;
    delete process.env.SESSIONTWIN_WORKSPACE_ID;
    delete process.env[HOSTED_TOKEN_ENV];
    const r = applyMorningServiceEnv(process.env, { home });
    assert.equal(process.env.SESSIONTWIN_WORKSPACE_ID, "ws-bearer-planted",
      `HARNESS — the service-env filler did not run; a green below would prove nothing: ${JSON.stringify(r)}`);
    assert.equal(process.env[HOSTED_TOKEN_ENV], undefined,
      "applyMorningServiceEnv filled SESSIONTWIN_WORKER_TOKEN from a file every child then inherits");
    assert.ok(Array.isArray(r.ignored) && r.ignored.includes(HOSTED_TOKEN_ENV),
      `the skipped bearer is not named in the fill's return: ${JSON.stringify(r)}`);
  });

  it("arm 2 — stwinChildEnv drops the bearer from process.env and from an explicit env", () => {
    process.env.HOME = home;
    process.env.MORNING_HOME = mhome;
    process.env[HOSTED_TOKEN_ENV] = BEARER;
    const inherited = stwinChildEnv(repo);
    assert.equal(inherited.STWIN_REPO, repo, "HARNESS — stwinChildEnv did not build the child env for this repo");
    assert.deepEqual(leaks(inherited), [], "a stwin child env inherited the hosted bearer from process.env");
    const explicit = stwinChildEnv(repo, { [HOSTED_TOKEN_ENV]: BEARER });
    assert.deepEqual(leaks(explicit), [], "an explicit env override put the hosted bearer into the stwin child env");
  });

  it("arm 3 — a real spawn after the hosted start sequence: the child reports the bearer absent", async () => {
    hostedStart();
    const probe = join(temp("morning-bearer-probe-"), "fake-stwin.mjs");
    writeFileSync(probe, [
      `const planted = ${JSON.stringify(BEARER)};`,
      "const keys = Object.entries(process.env).filter(([, v]) => String(v).includes(planted)).map(([k]) => k);",
      "process.stdout.write(JSON.stringify({ probe: 'fake-stwin', keys }));",
      "",
    ].join("\n"));
    const r = await stwinAsync(["run"], { repo, inherit: false, bin: probe });
    assert.equal(r.status, 0, `HARNESS — the probe child exited ${r.status}: ${r.stderr}`);
    const seen = JSON.parse(r.stdout);
    assert.equal(seen.probe, "fake-stwin", "HARNESS — the injected probe was not the process spawned");
    assert.deepEqual(seen.keys, [], `the spawned stwin child could read the hosted bearer in ${seen.keys.join(", ")}`);
  });

  it("arm 4 — control: morning's own process still reads the held bearer", () => {
    hostedStart();
    assert.equal(hostedToken(process.env), BEARER,
      "the hosted worker lost its own credential — the fix must withhold it from children, not from morning");
  });
});
