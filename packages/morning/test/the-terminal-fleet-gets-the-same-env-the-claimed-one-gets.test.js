/**
 * THE TERMINAL FLEET PATH LOADS THE OPERATOR'S SERVICE ENV. THE CLAIMED ONE
 * ALREADY DID.
 *
 * MEASURED 2026-08-17. `morning watch` calls `applyMorningServiceEnv`
 * (lib/watch.js) before it runs a claimed fleet, so the keys the operator put
 * in `~/.morning/sessiontwin-service.env` are in the environment by the time
 * `runFleet` asks `participantCanReadRepo` who the participant is.
 * `morning fleet --streams-file` — the terminal path — never called it. Same
 * machine, same repo, same streams, two different answers: the claimed fleet
 * ran and the typed one refused, because the bare `process.env` auto-detected
 * the provisioned isolated user.
 *
 * WHY THE GUARD LOOKS LIKE THIS
 *
 * A test that greps bin/morning.js for the call would pass on a call placed
 * after `runFleet`, which is the defect with a different line number. So this
 * drives the real CLI and reads the environment through the only window the
 * fleet path opens onto it: `participantCanReadRepo` names the participant
 * user in its verdict. The marker user below exists ONLY in the service-env
 * file — nowhere in the child's environment, nowhere on this machine. If the
 * CLI names it, the file was read before the participant question was asked.
 * Nothing here asserts the run succeeds; the child is killed as soon as it has
 * answered, and a failing run would be a different test.
 *
 * The marker is `STWIN_PARTICIPANT_USER`, which NARROWS the participant to a
 * user that does not exist. This test cannot pass by widening anything.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING_BIN = join(HERE, "..", "bin", "morning.js");
/* stwin's two-stream fleet fixture, as morning's own copy: the suite runs it
 * with or without a stwin checkout beside morning. fleet-run.test.js holds the
 * copy byte-equal to stwin's whenever that checkout is there. */
const FLEET_FIXTURE = new URL("./fixtures/fleet/two-streams.json", import.meta.url);

/** A user that exists in the service-env file and nowhere else. */
const MARKER_USER = "morning-service-env-probe-does-not-exist";

function scaffoldRepo() {
  const repo = mkdtempSync(join(tmpdir(), "morning-fleet-serviceenv-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "morning");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "morning fleet\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  const streams = join(repo, "streams.json");
  writeFileSync(streams, readFileSync(FLEET_FIXTURE));
  return { repo, streams };
}

/** A HOME whose only content is the operator's service-env file. */
function scaffoldHome(lines) {
  const home = mkdtempSync(join(tmpdir(), "morning-serviceenv-home-"));
  mkdirSync(join(home, ".morning"), { recursive: true });
  writeFileSync(join(home, ".morning", "sessiontwin-service.env"), lines);
  return home;
}

/**
 * Run `morning fleet --streams-file …` until it says who the participant is,
 * then kill it. Returns everything it printed.
 */
function fleetUntilParticipantNamed({ repo, streams, home, extraEnv = {} }, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    const env = { ...process.env, HOME: home };
    // The keys under test must reach the child ONLY through the file — unless
    // the case under test puts one there on purpose (extraEnv, applied last).
    delete env.STWIN_PARTICIPANT_USER;
    delete env.STWIN_PARTICIPANT_SAME_UID;
    delete env.STWIN_ALLOW_SAME_UID_PARTICIPANT;
    Object.assign(env, extraEnv);
    const child = spawn(process.execPath, [
      MORNING_BIN, "fleet",
      "--streams-file", streams,
      "--repo", repo,
      "--demo",
      "--no-cloud",
    ], { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });

    let out = "";
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      resolve(out);
    };
    const timer = setTimeout(finish, timeoutMs);
    const onData = (d) => {
      out += String(d);
      // The participant question has been asked and answered — nothing after
      // this line is this test's business.
      if (/could not determine whether|fleet refused —/.test(out)) finish();
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("close", finish);
    child.on("error", finish);
  });
}

describe("the terminal fleet path loads the operator's service env", () => {
  it("names the participant user that exists only in sessiontwin-service.env", { timeout: 180_000 }, async () => {
    const { repo, streams } = scaffoldRepo();
    const home = scaffoldHome(`STWIN_PARTICIPANT_USER=${MARKER_USER}\n`);
    try {
      const out = await fleetUntilParticipantNamed({ repo, streams, home });
      assert.match(
        out,
        new RegExp(MARKER_USER),
        "morning fleet --streams-file never read ~/.morning/sessiontwin-service.env — "
        + `the participant question was answered without the operator's keys.\nSaw:\n${out}`,
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("does not overwrite a key the operator set explicitly", { timeout: 180_000 }, async () => {
    const { repo, streams } = scaffoldRepo();
    const home = scaffoldHome(`STWIN_PARTICIPANT_USER=${MARKER_USER}\n`);
    const explicit = "morning-explicit-env-wins-does-not-exist";
    try {
      const out = await fleetUntilParticipantNamed({
        repo, streams, home,
        extraEnv: { STWIN_PARTICIPANT_USER: explicit },
      });
      assert.match(out, new RegExp(explicit), `explicit env did not win.\nSaw:\n${out}`);
      assert.doesNotMatch(out, new RegExp(MARKER_USER), `the file overwrote the operator's own env.\nSaw:\n${out}`);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
