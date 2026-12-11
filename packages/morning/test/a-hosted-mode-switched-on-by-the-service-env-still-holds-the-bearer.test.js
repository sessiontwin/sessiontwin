/**
 * A HOSTED MODE THE SERVICE-ENV FILE SWITCHED ON STILL HOLDS THE BEARER —
 * AND A BEARER THAT FILE WAS NOT ALLOWED TO GIVE IS NAMED, NOT DROPPED.
 *
 * Residual of audit `morning-control-hosted-token-refill` (fixed in f33daf4,
 * which made applyMorningServiceEnv skip SESSIONTWIN_WORKER_TOKEN and stwin's
 * child env drop it). Two holes that commit left beside its fix:
 *
 *   H  `bin/morning.js` calls holdHostedToken() at start, and it acts only in
 *      hosted mode. A worker whose MORNING_HOSTED=1 comes from
 *      MORNING_HOME/sessiontwin-service.env (no `--hosted` on the command line)
 *      is NOT in hosted mode at that moment, so the hold did nothing; the fill
 *      in `watchLoop` then switched hosted mode on with the host-exported bearer
 *      still in process.env, where every child that spreads process.env — git
 *      and the repository's own git hooks, not only stwin and `claude -p` —
 *      inherited it.
 *   S  applyMorningServiceEnv returns `skipped: ["SESSIONTWIN_WORKER_TOKEN"]`
 *      when the file carries the bearer, and its only production caller threw
 *      the return away. A worker whose bearer sits only in that file was
 *      refused "hosted mode has no plane credential — set SESSIONTWIN_WORKER_
 *      TOKEN" while the operator could see it set, in the file.
 *
 *   arm 1  H: after the start sequence a real child process spawned with the
 *          inherited environment reports the bearer absent; process.env lacks it.
 *   arm 2  control: morning's own process still reads it (hostedToken), and the
 *          file's other keys were filled (the filler ran).
 *   arm 3  control: when hosted mode was already on before the fill, the fill
 *          holds nothing (`held: false`) — bin/morning.js's hold did the job.
 *   arm 4  S, at the layer it lives in: watchLoop over a file that carries the
 *          bearer prints that the copy was ignored and why, and still refuses
 *          (the file copy is not a credential — f33daf4's rule stands).
 *
 * MONOREPO ADAPTATION (hand-port of morning 9b3a1ca, 2026-11-20). Audit v2 M8
 * here makes a process that is ALREADY hosted fill nothing from that file, so
 * in arm 4 the bearer copy is not applied for that reason; what was missing is
 * the sentence. `applyMorningServiceEnv` names the ignored bearer in `ignored`
 * (an array — `skipped` is M8's word "hosted" on this tree), and watchLoop
 * prints it. Arms 1-3 as upstream: the fill that SWITCHES hosted mode on is
 * made while the process is not hosted, so M8 does not reach it.
 *
 * Isolation: HOME and MORNING_HOME are temp dirs, MORNING_CREDENTIAL_STORE=file,
 * process.env is restored key-for-key and the held copy cleared after every
 * arm. No network: arm 4 refuses before any plane call.
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyMorningServiceEnv, watchLoop, releaseWatchLock } from "../lib/watch.js";
import { holdHostedToken, hostedToken, hostedMode, HOSTED_TOKEN_ENV } from "../lib/hosted.js";

const BEARER = "stsa_LATEHOSTEDBEARER_0123456789abcdef01234567";
const KEYS = ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "MORNING_HOSTED",
  HOSTED_TOKEN_ENV, "SESSIONTWIN_SERVICE_TOKEN", "SESSIONTWIN_WORKSPACE_ID", "SESSIONTWIN_API_BASE"];

const made = [];
const temp = (prefix) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(d);
  return d;
};
const clearHeld = () => holdHostedToken({ MORNING_HOSTED: "1", [HOSTED_TOKEN_ENV]: "" });

let saved;
before(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  clearHeld();
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  clearHeld();
});

after(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fresh HOME + MORNING_HOME whose service-env file holds `lines`. */
function machine(lines) {
  const home = temp("morning-latehosted-home-");
  const mhome = temp("morning-latehosted-mhome-");
  writeFileSync(join(mhome, "sessiontwin-service.env"),
    ["# planted by a-hosted-mode-switched-on-by-the-service-env-still-holds-the-bearer.test.js", ...lines, ""].join("\n"));
  process.env.HOME = home;
  process.env.MORNING_HOME = mhome;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  delete process.env.SESSIONTWIN_WORKSPACE_ID;
  delete process.env.SESSIONTWIN_SERVICE_TOKEN;
  return { home, mhome };
}

/** What a child spawned the way git is (inherited env, no override) can read. */
function childSees() {
  const r = spawnSync(process.execPath, ["-e", [
    `const planted = ${JSON.stringify(BEARER)};`,
    "const keys = Object.entries(process.env).filter(([, v]) => String(v).includes(planted)).map(([k]) => k);",
    "process.stdout.write(JSON.stringify({ probe: 'inherited-env', keys }));",
  ].join("\n")], { encoding: "utf8" });
  assert.equal(r.status, 0, `HARNESS — the probe child exited ${r.status}: ${r.stderr}`);
  const seen = JSON.parse(r.stdout);
  assert.equal(seen.probe, "inherited-env", "HARNESS — the probe was not the process spawned");
  return seen.keys;
}

describe("hosted mode switched on by sessiontwin-service.env", () => {
  it("arm 1 — the host-exported bearer is held: no child spawned afterwards inherits it", () => {
    const { home } = machine(["MORNING_HOSTED=1", "SESSIONTWIN_WORKSPACE_ID=ws-latehosted"]);
    delete process.env.MORNING_HOSTED;
    process.env[HOSTED_TOKEN_ENV] = BEARER;
    // bin/morning.js's start: not hosted yet, so the hold must do nothing.
    assert.equal(holdHostedToken(process.env), false, "HARNESS — hosted mode was already on at start");
    assert.equal(process.env[HOSTED_TOKEN_ENV], BEARER, "HARNESS — the start hold acted outside hosted mode");
    const r = applyMorningServiceEnv(process.env, { home });
    assert.equal(hostedMode(process.env), true, "HARNESS — the file did not switch hosted mode on");
    assert.deepEqual(childSees(), [], "a child spawned after the fill inherited the hosted bearer");
    assert.equal(process.env[HOSTED_TOKEN_ENV], undefined,
      "the bearer stayed in process.env after the service-env file switched hosted mode on");
    assert.equal(r.held, true, "the bearer was held, but the fill's return does not say so");
  });

  it("arm 2 — control: morning still reads its own bearer, and the file's other keys were filled", () => {
    const { home } = machine(["MORNING_HOSTED=1", "SESSIONTWIN_WORKSPACE_ID=ws-latehosted"]);
    delete process.env.MORNING_HOSTED;
    process.env[HOSTED_TOKEN_ENV] = BEARER;
    holdHostedToken(process.env);
    applyMorningServiceEnv(process.env, { home });
    assert.equal(process.env.SESSIONTWIN_WORKSPACE_ID, "ws-latehosted",
      "HARNESS — the service-env filler did not run; a green above would prove nothing");
    assert.equal(hostedToken(process.env), BEARER,
      "the worker lost its own credential — the hold must withhold it from children, not from morning");
  });

  it("arm 3 — control: hosted mode already on before the fill → nothing is held there", () => {
    const { home } = machine(["SESSIONTWIN_WORKSPACE_ID=ws-latehosted"]);
    process.env.MORNING_HOSTED = "1";
    process.env[HOSTED_TOKEN_ENV] = BEARER;
    assert.equal(holdHostedToken(process.env), true, "HARNESS — hosted mode was not on at start");
    const r = applyMorningServiceEnv(process.env, { home });
    assert.notEqual(r.held, true, "the fill claimed a hold that bin/morning.js's start had already made");
    assert.equal(hostedToken(process.env), BEARER, "the start hold's copy was lost");
  });
});

describe("a bearer the service-env file carries is named, not silently dropped", () => {
  it("arm 4 — watchLoop says the file copy was ignored, and still refuses", async () => {
    const { mhome } = machine([`export ${HOSTED_TOKEN_ENV}=${BEARER}`]);
    process.env.MORNING_HOSTED = "1";
    delete process.env[HOSTED_TOKEN_ENV];
    holdHostedToken(process.env);
    const repo = temp("morning-latehosted-repo-");
    const lines = [];
    const origError = console.error;
    const origLog = console.log;
    console.error = (...a) => lines.push(a.join(" "));
    console.log = (...a) => lines.push(a.join(" "));
    let r;
    try {
      r = await watchLoop({ repo, demo: false, cloud: true, once: true, rotateLog: () => {} });
    } finally {
      console.error = origError;
      console.log = origLog;
      releaseWatchLock(repo);
    }
    assert.equal(r?.ok, false, `HARNESS — watchLoop was expected to refuse an unbootstrapped hosted worker: ${JSON.stringify(r)}`);
    assert.equal(process.env[HOSTED_TOKEN_ENV], undefined, "the file copy of the bearer was applied to process.env");
    assert.equal(hostedToken(process.env), "", "the file copy of the bearer became the worker's credential");
    const said = lines.filter((l) => l.includes(HOSTED_TOKEN_ENV) && /ignored/.test(l));
    assert.equal(said.length, 1,
      `watchLoop refused with the bearer in ${join(mhome, "sessiontwin-service.env")} and never said that copy was ignored: ${JSON.stringify(lines)}`);
    assert.ok(said[0].includes(join(mhome, "sessiontwin-service.env")), `the line does not name the file: ${said[0]}`);
    assert.ok(!said[0].includes(BEARER), "the line printed the bearer's value");
  });
});
