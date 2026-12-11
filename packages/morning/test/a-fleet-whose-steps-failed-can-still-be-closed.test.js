// A fleet whose step push failed can still be closed — and a fleet refused
// before its streams run never opens a mission (audit F163).
//
// `runFleet` saved `{mission_id, closed:false}` right after `cloudStart`, with
// no executor, and every early return after that point left it that way: an
// ordinary 503 on one step push returned `phase: "cloud"` before the careful
// close record was written. From then on every `flushPendingCloud` answered
// "pending close missing executor — refuse silent Claude fallback", so the
// mission stayed open until the plane's stall sweep reaped it, and the CLI
// said "✗ stopped at cloud" for streams that had all passed. A transport error
// thrown by cloudSteps/cloudClose escaped the same way, and the participant-
// isolation refusal returned after `cloudStart` had already opened a mission
// it would never run.
//
// THE OBSERVABLE is the retry: `flushPendingCloud` must be able to close the
// mission from the state `runFleet` left, and a refused fleet must never have
// reached `start`.

import { test, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { runFleet } from "../lib/fleet.js";
import { cloudStatePath, flushPendingCloud } from "../lib/run.js";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

applyParticipantEnv();

/* stwin's two-stream fleet fixture, as morning's own copy: the suite runs it
 * with or without a stwin checkout beside morning. fleet-run.test.js holds the
 * copy byte-equal to stwin's whenever that checkout is there. */
const FLEET_FIXTURE = new URL("./fixtures/fleet/two-streams.json", import.meta.url);

let home;
let savedHome;
let server;
/** How many of the next `steps` calls the fake cloud answers 503. */
let failSteps = 0;
/** Throw-shaped failure: the next `steps` call gets its socket destroyed. */
let dropSteps = 0;
const seen = [];

before(async () => {
  home = mkdtempSync(join(tmpdir(), "morning-fleet-steps-home-"));
  savedHome = process.env.HOME;
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";

  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* ignore */ }
      seen.push(body);
      res.setHeader("Connection", "close");
      if (body.action === "steps" && dropSteps > 0) {
        dropSteps -= 1;
        req.socket.destroy();
        return;
      }
      let out = { code: 200, json: { ok: true } };
      if (body.action === "start") out = { code: 200, json: { ok: true, mission_id: "m-fleet" } };
      else if (body.action === "steps" && failSteps > 0) {
        failSteps -= 1;
        out = { code: 503, json: { error: "The mission's timeline could not be read just now — no steps were written; retry." } };
      } else if (body.action === "close") out = { code: 200, json: { ok: true, mission_id: "m-fleet", status: "completed" } };
      res.writeHead(out.code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
    workspace_id: "ws-fleet",
    api_base: `http://127.0.0.1:${port}/api/functions`,
    credential_store: "file",
  })}\n`, { mode: 0o600 });
  writeFileSync(join(home, ".morning", "cli.token.ws-fleet"), "stwin_fleet\n", { mode: 0o600 });
});

after(async () => {
  await new Promise((r) => server.close(r));
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  delete process.env.MORNING_CREDENTIAL_STORE;
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => { seen.length = 0; failSteps = 0; dropSteps = 0; });

const repos = [];
after(() => {
  for (const r of repos.splice(0)) rmSync(r, { recursive: true, force: true });
});

function scaffoldRepo() {
  const repo = mkdtempSync(join(tmpdir(), "morning-fleet-steps-"));
  repos.push(repo);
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

function claimState(repo) {
  const p = cloudStatePath(repo);
  assert.ok(existsSync(p), `harness failure — no claim state was written at ${p}`);
  return JSON.parse(readFileSync(p, "utf8"));
}

async function assertRetryCloses(repo, out) {
  const st = claimState(repo);
  assert.equal(st.closed, false, "a fleet whose evidence never landed was recorded as closed");
  assert.ok(st.executor, `no executor on the pending record — the retry is refused for good: ${JSON.stringify(st)}`);
  seen.length = 0;
  const flush = await flushPendingCloud(repo);
  assert.equal(flush.ok, true,
    `the retry path refuses this fleet: ${flush.error} · state=${JSON.stringify(st)}`
    + ` · runFleet returned phase=${out.phase} ok=${out.ok} (exit ${out.exit})`);
  assert.ok(seen.some((b) => b.action === "close"), "the retry never reached the cloud's close");
  assert.equal(claimState(repo).closed, true);
}

describe("a fleet whose steps failed can still be closed", () => {
  test("an ordinary 503 on a step push leaves a record the retry can close", { timeout: 180000 }, async () => {
    failSteps = 1;
    const { repo, streams } = scaffoldRepo();
    const out = await runFleet({ repo, streamsFile: streams, cloud: true });
    assert.ok(seen.some((b) => b.action === "steps"), "harness failure — no step push was attempted");
    assert.ok(claimState(repo).executor,
      `no executor on the pending record — flushPendingCloud refuses it for good: ${JSON.stringify(claimState(repo))}`);
    assert.equal(out.mission_id, "m-fleet");
    assert.equal(out.phase, "COMPLETE", `the streams passed; the cloud failure belongs in out.cloud, not the phase: ${JSON.stringify(out)}`);
    assert.equal(out.cloud?.ok, false, "the caller must be able to see the evidence did not land");
    assert.equal(claimState(repo).pending_phase, "steps");
    await assertRetryCloses(repo, out);
  });

  test("a dropped socket on a step push is the same pending record, never a throw", { timeout: 180000 }, async () => {
    dropSteps = 1;
    const { repo, streams } = scaffoldRepo();
    let out;
    let thrown = null;
    try { out = await runFleet({ repo, streamsFile: streams, cloud: true }); } catch (e) { thrown = e; }
    assert.equal(thrown, null, `runFleet threw "${thrown?.message}" after the streams ran`);
    assert.equal(out.cloud?.ok, false);
    await assertRetryCloses(repo, out);
  });

  test("a fleet refused before its streams run never opens a mission", { timeout: 60000 }, async () => {
    const { repo, streams } = scaffoldRepo();
    const out = await runFleet({
      repo,
      streamsFile: streams,
      cloud: true,
      canRead: () => ({ verdict: "unreadable", user: "stwin-agent", reason: "the participant runs as 'stwin-agent', which cannot read it" }),
    });
    assert.equal(out.phase, "participant-isolation");
    assert.equal(seen.filter((b) => b.action === "start").length, 0,
      "a mission was opened in Mission Control for a fleet that was refused before it ran — nothing ever closes it");
    assert.equal(existsSync(cloudStatePath(repo)), false, "a refused fleet left an open claim record");
  });
});
