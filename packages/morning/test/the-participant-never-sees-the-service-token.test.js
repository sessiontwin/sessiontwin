/**
 * THE PARTICIPANT NEVER SEES THE SERVICE TOKEN.
 *
 * `morning watch` calls `applyMorningServiceEnv()` (lib/watch.js), which copies
 * `~/.morning/sessiontwin-service.env` into process.env so launchd's bare
 * environment can still drive the company clock. That file holds
 * SESSIONTWIN_SERVICE_TOKEN — an `stsa_` token scoped workspace:read +
 * mission:enqueue. lib/stwin.js's childEnv then handed `...process.env` to every
 * stwin it spawned, and stwin's PARTICIPANT_FORBIDDEN_ENV does not name that
 * key, so each mission's agent could read the token and enqueue work for
 * itself. The token is morning's credential, not the participant's.
 *
 * The same env reaches the repo's own test commands: lib/repo-tests.js and
 * lib/scan-opportunities.js spawn through `stwinChildEnv`, and those commands
 * are code a previous mission's agent may have written.
 *
 * Arms:
 *   1  applyMorningServiceEnv() then stwinChildEnv(repo) — the planted value is
 *      in NO key of the child env (precondition: it IS in process.env, so the
 *      red is for the right reason, not an empty plant).
 *   2  a caller passing the token in `env` explicitly still does not reach the
 *      child — the scrub runs after the merge.
 *   3  a real spawn through stwinAsync (injected bin): the child process itself
 *      reports the token absent from its own environment.
 *   4  control — morning's OWN process keeps the token: process.env is not
 *      mutated and resolveMachineAdvanceToken still returns it, so the fix is
 *      not "delete the clock's credential".
 *
 * Isolation: HOME and MORNING_HOME are temp dirs, MORNING_CREDENTIAL_STORE=file,
 * and process.env is restored key-for-key after every arm. ~/.morning is never
 * read; no keychain, no launchd, no network.
 *
 * RED ON MAIN (6e7d8ab, darwin 25.2.0, node 22.22.0), measured 2026-10-08 with
 * this file at main's lib/stwin.js: arms 1, 2 and 3 RED — the child env and
 * the spawned child both held SESSIONTWIN_SERVICE_TOKEN=stsa_PLANTED…; arm 4
 * GREEN (the control).
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stwinChildEnv, stwinAsync } from "../lib/stwin.js";
import { applyMorningServiceEnv, resolveMachineAdvanceToken } from "../lib/watch.js";

const PLANTED = "stsa_PLANTED_0123456789abcdef0123456789abcdef";
const KEYS = ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "SESSIONTWIN_SERVICE_TOKEN",
  "SESSIONTWIN_WORKSPACE_ID", "SESSIONTWIN_API_BASE"];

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
  home = temp("morning-svc-home-");
  mhome = temp("morning-svc-mhome-");
  repo = temp("morning-svc-repo-");
  writeFileSync(join(mhome, "sessiontwin-service.env"), [
    "# planted by the-participant-never-sees-the-service-token.test.js",
    `SESSIONTWIN_SERVICE_TOKEN=${PLANTED}`,
    "SESSIONTWIN_WORKSPACE_ID=ws-planted",
    "SESSIONTWIN_API_BASE=http://127.0.0.1:9/functions/v1",
    "",
  ].join("\n"));
});

/** A fresh, isolated process.env for one arm: temp homes, file store, no service keys yet. */
function isolate() {
  process.env.HOME = home;
  process.env.MORNING_HOME = mhome;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  delete process.env.SESSIONTWIN_SERVICE_TOKEN;
  delete process.env.SESSIONTWIN_WORKSPACE_ID;
  delete process.env.SESSIONTWIN_API_BASE;
}

function plant() {
  isolate();
  const r = applyMorningServiceEnv(process.env, { home });
  assert.equal(r.path, join(mhome, "sessiontwin-service.env"),
    "HARNESS — applyMorningServiceEnv read a file other than the temp MORNING_HOME's");
  assert.equal(process.env.SESSIONTWIN_SERVICE_TOKEN, PLANTED,
    "HARNESS — the planted token never reached process.env; a green below would prove nothing");
}

/** Every key of `env` whose value carries the planted token. */
function leaks(env) {
  return Object.entries(env).filter(([, v]) => String(v ?? "").includes(PLANTED)).map(([k]) => k);
}

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

after(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("the service token morning loads for its clock never reaches a stwin child", () => {
  it("arm 1 — applyMorningServiceEnv() then stwinChildEnv(repo): the planted value is in no key", () => {
    plant();
    const env = stwinChildEnv(repo);
    assert.equal(env.STWIN_REPO, repo, "HARNESS — stwinChildEnv did not build the child env for this repo");
    assert.equal(env.SESSIONTWIN_SERVICE_TOKEN, undefined,
      "the stwin child env carries SESSIONTWIN_SERVICE_TOKEN — every mission's agent can enqueue its own work");
    assert.deepEqual(leaks(env), [], "the planted service token reached the stwin child env under another key");
  });

  it("arm 2 — a caller passing the token explicitly in `env` still does not reach the child", () => {
    isolate();
    const env = stwinChildEnv(repo, { SESSIONTWIN_SERVICE_TOKEN: PLANTED });
    assert.equal(env.SESSIONTWIN_SERVICE_TOKEN, undefined,
      "an explicit env override put the service token back into the stwin child env");
    assert.deepEqual(leaks(env), []);
  });

  it("arm 3 — a real spawn: the child process reports the token absent from its own environment", async () => {
    plant();
    const probe = join(temp("morning-svc-probe-"), "fake-stwin.mjs");
    writeFileSync(probe, [
      `const planted = ${JSON.stringify(PLANTED)};`,
      "const keys = Object.entries(process.env).filter(([, v]) => String(v).includes(planted)).map(([k]) => k);",
      "process.stdout.write(JSON.stringify({ probe: 'fake-stwin', keys }));",
      "",
    ].join("\n"));
    const r = await stwinAsync(["run"], { repo, inherit: false, bin: probe });
    assert.equal(r.status, 0, `HARNESS — the probe child exited ${r.status}: ${r.stderr}`);
    const seen = JSON.parse(r.stdout);
    assert.equal(seen.probe, "fake-stwin", "HARNESS — the injected probe was not the process spawned");
    assert.deepEqual(seen.keys, [], `the spawned stwin child could read the service token in ${seen.keys.join(", ")}`);
  });

  it("arm 4 — control: morning's own process keeps the token, so the clock still has its credential", () => {
    plant();
    stwinChildEnv(repo);
    assert.equal(process.env.SESSIONTWIN_SERVICE_TOKEN, PLANTED,
      "building the child env deleted the token from morning's own process — the company clock lost its credential");
    const cred = resolveMachineAdvanceToken({}, process.env);
    assert.equal(cred.token, PLANTED);
    assert.equal(cred.source, "SESSIONTWIN_SERVICE_TOKEN");
  });
});
