// The fleet path recorded a close it never got.
//
// `runFleet` ended with:
//
//     await cloudClose(missionId, {…});          // result discarded
//     saveCloudState(repo, { …, closed: true }); // written regardless
//
// and `flushPendingCloud` opens with
// `if (!prior?.mission_id || prior.closed) return {skipped: true, reason:
// "nothing pending"}` (run.js). So a 403, a 5xx, or the newly-bounded network
// timeout left the mission OPEN in Mission Control, recorded locally as CLOSED,
// with the one mechanism built to retry it switched off by the same write. The
// Founder's dashboard shows a fleet run stuck Working forever, and nothing on
// the machine will ever try again — `morning report` skips it as "nothing
// pending".
//
// This is the repository's stated defect class exactly. The retry mechanism is
// not broken: `runMission` has always driven it correctly, writing
// `pending_error` / `pending_phase` / `closed:false` on a failed sync. It is
// this call site that never presented it. Two entry points, one mechanism, one
// of them wired.
//
// It had never been observed because the fleet cloud path had no test at all —
// `fleet-run.test.js` is the only fleet run test and passes `cloud: false`.
//
// THE DISTINGUISHING OBSERVABLE (rule 4). `closed` in
// `~/.morning/claims/<hash>.json` after a close the cloud refused:
//
//     broken  closed === true    → flushPendingCloud says "nothing pending"
//     healthy closed === false   → and pending_error names why, and executor is
//                                  present so the retry is not then refused for
//                                  a second reason
//
// Asserting only that `runFleet` returned something would not distinguish them:
// the local run genuinely succeeded in both, and `ok` is the LOCAL verdict by
// design. The state file is where the lie was told, so the state file is what is
// read. The control is the same run against a cloud that accepts the close.
//
// The second half covers `decisions_pending`. `stwin fleet report` prints
// `Needs you: N` on every success, including zero (stwin/src/fleet/report.js:21),
// so a regex that fails to match means the measurement failed — and it was
// reported to Mission Control as `0`, the number that decides whether the
// Founder is woken up.

import { test, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { runFleet, decisionsPendingFrom } from "../lib/fleet.js";
import { cloudStatePath, flushPendingCloud } from "../lib/run.js";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

/* This suite is about what the CLOUD does with a close, so its streams have to
 * actually run. ALLOW alone stopped being enough on 2026-08-11, when the
 * operator provisioned `stwin-agent`: ALLOW permits a same-uid participant, it
 * does not choose one, and the auto-detect then sent every stream to uid 502 —
 * which cannot read a repo under a 0700 home. See test/helpers/participant-env.mjs. */
applyParticipantEnv();

/* stwin's two-stream fleet fixture, as morning's own copy: the suite runs it
 * with or without a stwin checkout beside morning. fleet-run.test.js holds the
 * copy byte-equal to stwin's whenever that checkout is there. */
const FLEET_FIXTURE = new URL("./fixtures/fleet/two-streams.json", import.meta.url);

let home;
let savedHome;
let server;
/** How the fake cloud should answer the next `close`. */
let closeAnswer = { code: 200, json: { ok: true, mission_id: "m-fleet", status: "completed" } };
const seen = [];

before(async () => {
  home = mkdtempSync(join(tmpdir(), "morning-fleet-close-home-"));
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
      let out;
      // Every answer closes its socket. undici pools keep-alive connections and
      // a fleet run leaves multi-second gaps between calls, so a socket this
      // server had already reaped on its 5s keepAliveTimeout was being handed
      // back to the next request as `TypeError: fetch failed`. That made the
      // guard fail for a reason that had nothing to do with what it guards —
      // rule 3, caught while mutation-proving it.
      res.setHeader("Connection", "close");
      if (body.action === "start") out = { code: 200, json: { ok: true, mission_id: "m-fleet" } };
      else if (body.action === "steps") out = { code: 200, json: { ok: true } };
      else if (body.action === "close") out = closeAnswer;
      else out = { code: 200, json: { ok: true } };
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

beforeEach(() => { seen.length = 0; });

const repos = [];
after(() => {
  for (const r of repos.splice(0)) rmSync(r, { recursive: true, force: true });
});

function scaffoldRepo() {
  const repo = mkdtempSync(join(tmpdir(), "morning-fleet-close-"));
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

describe("a fleet close nobody accepted is not a close", () => {
  test("a refused close is recorded as OPEN, with the reason and the executor", { timeout: 180000 }, async () => {
    closeAnswer = { code: 403, json: { error: "claim_token does not hold this lease" } };
    const { repo, streams } = scaffoldRepo();

    const out = await runFleet({ repo, streamsFile: streams, cloud: true });

    // Harness assertion (rule 5): "the cloud refused the close" and "runFleet
    // never reached the cloud" leave very different state, and only one of them
    // is what this test is about.
    assert.ok(seen.some((b) => b.action === "close"),
      "harness failure — runFleet never attempted a close, so nothing was tested");
    assert.equal(out.mission_id, "m-fleet");

    const st = claimState(repo);
    assert.equal(st.closed, false,
      "a close the cloud refused was recorded as closed — flushPendingCloud will skip it forever");
    assert.match(String(st.pending_error), /does not hold this lease/,
      "the refusal must be recorded, not discarded");
    assert.equal(st.pending_phase, "close");
    assert.ok(st.executor, "without an executor the retry is refused for a second reason");
    assert.equal(out.cloud?.ok, false, "the caller must be able to see the close failed");
  });

  test("…and the retry path is genuinely reachable from that state", { timeout: 180000 }, async () => {
    // The point of recording `closed:false` is that something acts on it. A
    // state nothing retries is the same lie in a different field, so the guard
    // asserts the consequence and not only the record.
    closeAnswer = { code: 403, json: { error: "claim_token does not hold this lease" } };
    const { repo, streams } = scaffoldRepo();
    await runFleet({ repo, streamsFile: streams, cloud: true });

    seen.length = 0;
    closeAnswer = { code: 200, json: { ok: true, mission_id: "m-fleet", status: "completed" } };
    const flush = await flushPendingCloud(repo);

    assert.notEqual(flush.reason, "nothing pending",
      "flushPendingCloud skipped the mission — this is exactly what `closed:true` caused");
    assert.equal(flush.ok, true, flush.error);
    assert.ok(seen.some((b) => b.action === "close"), "the retry never reached the cloud");
    assert.equal(claimState(repo).closed, true, "a close the cloud DID accept must be recorded");
  });

  test("an accepted close is still recorded as closed — the control", { timeout: 180000 }, async () => {
    // Without this, both assertions above hold for a `runFleet` mutated to write
    // `closed: false` unconditionally, which would make every fleet run retry a
    // close that already landed.
    closeAnswer = { code: 200, json: { ok: true, mission_id: "m-fleet", status: "completed" } };
    const { repo, streams } = scaffoldRepo();

    await runFleet({ repo, streamsFile: streams, cloud: true });

    const st = claimState(repo);
    assert.equal(st.closed, true, "a successful close must not be re-posted forever");
    assert.equal(st.pending_error, undefined);
    assert.equal((await flushPendingCloud(repo)).reason, "nothing pending");
  });

  test("a measured `decisions_pending` reaches the wire — the derivation is wired", { timeout: 180000 }, async () => {
    // The WIRING half (rule 6). `decisionsPendingFrom` being correct is worth
    // nothing if the close posts something else, so this asserts what the cloud
    // actually received, and asserts it against the SAME report `runFleet` read.
    closeAnswer = { code: 200, json: { ok: true, mission_id: "m-fleet", status: "completed" } };
    const { repo, streams } = scaffoldRepo();
    const out = await runFleet({ repo, streamsFile: streams, cloud: true });

    const close = seen.find((b) => b.action === "close");
    assert.ok(close, "harness failure — no close was posted");
    assert.match(out.report || "", /Needs you:\s*\d+/,
      "harness failure — this fleet report printed no count, so nothing was measured to compare against");

    const expected = decisionsPendingFrom({ ok: true, stdout: out.report });
    assert.equal(typeof expected, "number", "harness failure — the fixture's own count did not parse");
    assert.equal(close.runtime_snapshot?.decisions_pending, expected,
      "the number posted to Mission Control is not the number that was measured");
  });

  describe("the derivation itself — `decisionsPendingFrom`", () => {
    // Tested against the REAL function, not a re-derivation. Written the other
    // way first, and the fabricating expression was restored underneath it with
    // the whole suite green: a test that re-implements the logic passes against
    // any implementation, including the broken one it was written to catch.
    //
    // THE DISTINGUISHING OBSERVABLE: the return value for a report that did not
    // run. 0 (broken, and indistinguishable from "nobody needs you") vs null
    // (healthy, "we could not tell").
    test("a report that did not run is unknown, not zero", () => {
      assert.equal(decisionsPendingFrom({ ok: false, stdout: "" }), null,
        "a failed `stwin fleet report` must not read as 'nobody is waiting for you'");
      assert.equal(decisionsPendingFrom({ ok: false, stdout: "… · Needs you: 4" }), null,
        "output from a command that exited non-zero is not a measurement");
      assert.equal(decisionsPendingFrom(undefined), null);
      assert.equal(decisionsPendingFrom({ ok: true }), null, "no stdout is no measurement");
    });

    test("a report that ran but printed no count is unknown, not zero", () => {
      // The format is stwin's, not ours (rule 9 — prose is code). If it changes,
      // this must degrade to "unknown" rather than to a confident zero.
      assert.equal(decisionsPendingFrom({ ok: true, stdout: "FLEET fi_x — 2/2 streams verified" }), null);
    });

    test("a measured zero is a zero — and that is a different value from unknown", () => {
      // `needsYou ? Number(needsYou) : 0` reached 0 here too, by the fallback,
      // because the string "0" is falsy. Right answer, wrong route.
      assert.equal(decisionsPendingFrom({ ok: true, stdout: "… · Needs you: 0" }), 0);
      assert.equal(decisionsPendingFrom({ ok: true, stdout: "… · Needs you: 3" }), 3);
      assert.equal(decisionsPendingFrom({ ok: true, stdout: "… · Needs you: 12 more" }), 12);
    });
  });
});
