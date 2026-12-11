/**
 * A SELF-STARTED CLI MISSION HAS NO LEASE — ONLY A CLAIMED ONE DOES.
 *
 * Measured live, 2026-09-02, first real run of the day: a `morning run` with
 * a bespoke `--done-when` created mission `d8d6e0cd-71e7-43ac-8af2-81ff3291f509`
 * on the plane via `cloudStart` (commit f98c95d, the fix one lane over), then
 * died 80 seconds later —
 *
 *     ☁ Mission Control ← d8d6e0cd-71e7-43ac-8af2-81ff3291f509
 *     ☁ claim lease lost mid-run — stopped: mission is not a machine_queue
 *       job — local worker owns non-queue CLI missions
 *     ✗ stopped at lease-lost
 *
 * `syncDelta()` (lib/run.js, inside `runMission`) renewed the lease on every
 * quiet interval via `cloudClaim` whenever `activeClaimToken && missionId` —
 * true for EVERY cloud-linked mission, claimed or self-started. But a
 * self-started mission (the `cloudStart` branch: `kind` null, `source: cli`)
 * has no `machine_queue` lease to renew — the cloud's own
 * `report/index.ts` claim-by-id branch refuses that renewal by name (409,
 * exactly the text above), `isDefinitiveClaimLoss` correctly reads a 409 as
 * definitive, and the run aborted on a lease that was never real. The fix:
 * `leaseHeld` is true only on the path that actually holds a machine_queue
 * lease (freshly `claimedMissionId`, or a resume of a mission `prior.claimed`
 * recorded as such) — never on the `cloudStart` path or a resume of it.
 * `activeClaimToken` still authorises `pushCloudDelta`/`cloudSteps`/
 * `cloudVerify` on every path; only the periodic renew-by-claim is gated.
 *
 * Neither `isDefinitiveClaimLoss` nor the cloud's wording changed — a REAL
 * lease loss on a genuinely claimed mission must still abort exactly as
 * before, and the second test here pins that.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { runMission } from "../lib/run.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

// The exact live wording — report/index.ts:382-384, 409.
const NON_QUEUE_REFUSAL = "mission is not a machine_queue job — local worker owns non-queue CLI missions";

let cloud;
let prevHome;

before(async () => {
  applyParticipantEnv();
  cloud = await startFakeCloud();
});

after(async () => {
  if (cloud) await cloud.close();
  cleanupTempDirs();
});

describe("a self-started CLI mission has no lease — the renew-by-claim must never run for it", () => {
  it("a claim refusal from a fake cloud must NOT abort a self-started run, and steps still push", { timeout: 60_000 }, async () => {
    const machine = newFixtureMachine("self-started-no-lease");
    prevHome = process.env.HOME;
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-self-started", api_base: cloud.apiBase, token: cloud.token });

    // The fake's default `start` handler (fake-cloud.mjs:308-310) does not
    // mint a claim_token — the LIVE cloud does (report/index.ts:806-807,
    // `mintClaimToken("local-start")`, `kind: null`), and a self-started
    // mission's `activeClaimToken` is exactly that token. Without it this
    // test could not fail on the reintroduced bug either — see the wire-check
    // in this file's own commit message. Mirror the live shape: mint a
    // claim_token and set the lease_holder so steps/close/verify still
    // authenticate on it, `kind: null` so the fake's own `claimable()` also
    // agrees this is not a machine_queue job.
    cloud.onAction("start", (body) => {
      const created = cloud.addMission({ goal: body.goal, executor: body.executor, repo: body.repo, kind: null });
      const mintedToken = `morning:local-start:${created.id}`;
      created.lease_holder = mintedToken;
      created.leased_at = new Date().toISOString();
      return { code: 200, json: { ok: true, mission_id: created.id, claim_token: mintedToken } };
    });

    const claimCalls = [];
    // Every real machine_queue mission this fake creates is claimable and
    // would normally renew cleanly — forcing the SAME 409 the live cloud
    // sent proves the fix does not depend on the fake's default shape, only
    // on `leaseHeld` never letting the call happen for a self-started mission.
    cloud.onAction("claim", (body) => {
      claimCalls.push(body);
      return { code: 409, json: { error: NON_QUEUE_REFUSAL } };
    });

    const ac = new AbortController();
    ac.abort(); // stwinAsync never spawns a real participant — see the bespoke-done-when file's header for why this is safe

    const out = await runMission({
      repo: machine.repo,
      goal: "prove self-started missions hold no lease",
      doneWhen: "npm test",
      demo: false,
      cloud: true,
      executorUri: "cli://claude-code",
      signal: ac.signal,
    });

    process.env.HOME = prevHome;

    // Harness check (rule 5): the run must really have reached cloudStart —
    // otherwise zero claim calls and zero steps would trivially "pass" for a
    // reason that has nothing to do with the fix.
    const startCalls = cloud.calls("start");
    assert.equal(startCalls.length, 1, "harness — cloudStart must really have been called");

    assert.equal(claimCalls.length, 0,
      `a self-started mission must never call the renew-by-claim endpoint at all — got ${claimCalls.length} call(s)`);
    assert.notEqual(out.phase, "lease-lost",
      `a self-started run must not abort on a lease it never held: ${out.error}`);
    assert.equal(out.phase, "abort", `must reach the post-sync abort point, not fail earlier: ${out.error}`);

    const stepsCalls = cloud.calls("steps");
    assert.ok(stepsCalls.length >= 1, "steps must still have been pushed for the self-started mission");
  });
});

describe("a CLAIMED mission still loses its lease on a real refusal — unchanged", () => {
  it("a claim refusal on a genuinely claimed mission still aborts with lease-lost", { timeout: 60_000 }, async () => {
    const machine = newFixtureMachine("claimed-lease-lost");
    prevHome = process.env.HOME;
    process.env.HOME = machine.home;
    saveCloudConfig({ workspace_id: "ws-claimed-lost", api_base: cloud.apiBase, token: cloud.token });

    const m = cloud.addMission({ id: "m-claimed-lost", goal: "claimed mission", executor: "cli://claude-code", doneWhen: "npm test" });
    const claimToken = "morning:claimed-lost:1";
    m.lease_holder = claimToken;
    m.leased_at = new Date().toISOString();

    const claimCalls = [];
    cloud.onAction("claim", (body) => {
      claimCalls.push(body);
      return { code: 409, json: { error: "mission already claimed by another machine", claimed: true } };
    });

    // Deliberately NO pre-aborted signal here, unlike the test above: `runMission`
    // reads `leaseLost && !signal?.aborted` (lib/run.js:~1826) to tell "the cloud
    // caused this abort" from "the operator did" — an external signal already
    // aborted before the lease-loss branch even runs would make the code treat
    // this as an OPERATOR abort and swallow the lease-lost report, which is
    // exactly the failure mode this test exists to catch, not reproduce. No real
    // participant is spawned regardless: `runMission`'s OWN internal AbortController
    // (`runAbort`) is aborted by `syncDelta`'s lease-loss branch itself, BEFORE
    // `stwinAsync` is ever called — `stwinAsync` (lib/stwin.js:56-59) checks
    // `signal.aborted` before spawning, same as the pre-aborted-signal trick, just
    // triggered by the code under test instead of by this harness.
    const out = await runMission({
      repo: machine.repo,
      goal: "claimed mission",
      doneWhen: "npm test",
      demo: false,
      cloud: true,
      executorUri: "cli://claude-code",
      claimedMissionId: m.id,
      claimToken,
    });

    process.env.HOME = prevHome;

    assert.ok(claimCalls.length >= 1, "harness — a claimed mission must really attempt the renew");
    assert.equal(out.phase, "lease-lost", `a genuinely claimed mission must still abort on a real refusal: ${out.error}`);
    assert.match(out.error, /already claimed/);
  });
});
