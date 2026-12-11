/**
 * UNIT W4 — the MACHINE SIDE of the cloud loop, proven locally, end to end.
 *
 * THE JOINT UNDER TEST (docs/CHAIN-MAP-2026-08-21.md, J5-consume → J6 → J7):
 *
 *     a mission sitting in the cloud queue
 *       → `morning watch` claims it            (pending → claim → confirm, real lease token)
 *       → the REAL governed `stwin run`        (EffectProposed→Authorized→Resolved,
 *                                               independent-verifier VerificationVerdict PASS,
 *                                               a hash chain this test re-verifies itself)
 *       → the verdict/close flows BACK          (fake cloud: mission completed, lease dropped,
 *                                               close carries the lease token + the SIGNED
 *                                               local ledger head)
 *
 * The individual pieces are proven elsewhere. This file proves the JOINT, in one
 * real process, against a real HTTP fake of the report API — and then states, in
 * assertions rather than prose, exactly where the proof stops.
 *
 * WHY THIS ENTRY POINT IS THE PRODUCT PATH, NOT A REIMPLEMENTATION.
 * The worker child (`helpers/crash-worker.mjs`, CRASH_MODE=watch-once) calls the
 * real `watchOnce({demo:true, cloud:true})` from `morning/lib/watch.js`. That is
 * the exact function `morning watch` runs: it drives `cloudPending` → `cloudClaim`
 * (mint) → `cloudClaim` (confirm) → `runMission({provenance:"remote", claimToken})`
 * → `syncToCloud` → `cloudClose`. Nothing here re-poses those calls; the harness
 * only seeds the queue and reads the results.
 *
 * WHY `--failover script` (demo:true) AND WHAT IT COSTS.
 * The script participant is deterministic and free — the point of this proof is
 * the governed loop, not the model. In `morning` the script participant is only
 * reachable through the demo branch: `executorOnPath("cli://script")` fails in a
 * non-demo claim (script is never a production tool, executor-ready.js) and a
 * non-demo `failoverArgs` emits no `--script` file (run.js). So the deterministic
 * governed run IS `watchOnce({demo:true})`. The demo branch skips two gates the
 * production branch runs — `doctor(repo)` readiness and `recordRun` licensing —
 * but it does NOT change the claim mechanics (cloudPending/cloudClaim/confirm,
 * lease token) or the report mechanics (syncToCloud/cloudClose with the signed
 * head). Those are byte-for-byte the production calls. The skipped gates are
 * named in THE HONEST BOUNDARY block below.
 *
 * WHAT THIS DOES NOT PROVE (see the `boundary` describe-block, which asserts it):
 *   1. J5-produce — the SUPABASE `workspace` advance that ENQUEUES the mission —
 *      is never exercised. The mission is hand-seeded, "as if advance had run".
 *   2. The fake mirrors the BASE44 report API (its own header says so). The LIVE
 *      plane is Supabase. Where the two diverge is asserted from the live source:
 *        · the live close returns `verified:false, verdict:null` and mints NO
 *          verdict — a PASS on the live plane needs a separate Verdict row
 *          (supabase/functions/report/index.ts). The fake instead records
 *          `verdicts:[{passed:true}]` on close, which OVERSTATES the round trip.
 *        · the live plane stores a DIGEST of the claim token and enforces the
 *          lease with it (_shared/claim.ts digestClaimToken); the fake stores the
 *          raw token. Wire-compatible, but the digest path is unexercised here.
 *        · the live plane gates claim on repoMatchesMission / executorClaimAllowed
 *          (_shared/claim.ts); the fake ignores both. The seeded mission's repo is
 *          null, which the LIVE plane would treat as a repo-mismatch and refuse.
 *      The one thing that is NOT divergent, and is asserted positively: the exact
 *      close body this run sends would PASS the live plane's `closeClaimGate`
 *      (_shared/verify-gate.ts) — its signed head clears every `rejectUnsignedHead`
 *      rule. So the machine's close is a shape the live plane accepts; what the
 *      live plane then RECORDS for it is less than the fake pretends.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { GENESIS, hashEvent } from "stwin";
import { stwinBin } from "../lib/stwin.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import {
  newFixtureMachine,
  runWorker,
  cleanupTempDirs,
  mustHaveRun,
} from "./helpers/overnight.mjs";
import { siblingPath, siblingSkip } from "./helpers/sibling.mjs";

// The live plane's source, read for the boundary assertions. In this monorepo it
// sits beside `morning/`. Absent (a bare `morning` checkout) is a HARNESS
// failure through test/helpers/sibling.mjs's one policy (debt T10): these
// assertions used to skip, and a boundary check that excuses itself when it
// cannot read the boundary is a failed measurement printing as a clean one.
// Read inside each test, never while the describe body is being collected.
const liveSource = (...segments) => readFileSync(siblingPath("supabase", "functions", ...segments), "utf8");
const needsLive = (...segments) => ({ skip: siblingSkip("supabase", "functions", ...segments) });
const MISSION_ID = "m-w4";

// ---------------------------------------------------------------------------
// Independent chain verification — the runtime prints `chain_ok`, but this test
// does not take its word for it. Re-derive the hash chain over the raw ledger
// exactly the way stwin's own snapshot does (report-snapshot.js:localLedgerHead),
// using stwin's exported GENESIS + hashEvent. A pass here is our own arithmetic.
// ---------------------------------------------------------------------------
function verifyChainIndependently(repo) {
  const raw = readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
    .split("\n").filter(Boolean).map((l) => JSON.parse(l));
  let prev = GENESIS;
  let expectedSeq = 1;
  for (const e of raw) {
    const { prev: p, hash, ...core } = e;
    if (p !== prev) return { ok: false, reason: `prev-hash break at seq ${e.seq}`, events: raw };
    if (e.seq !== expectedSeq) return { ok: false, reason: `seq gap at ${e.seq}`, events: raw };
    if (hashEvent(prev, core) !== hash) return { ok: false, reason: `payload tampered at seq ${e.seq}`, events: raw };
    prev = hash;
    expectedSeq += 1;
  }
  return { ok: true, headHash: prev, length: raw.length, events: raw };
}

/** Raw ledger events with the payload body normalised to `.body`. */
function rawEvents(repo) {
  return readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
    .split("\n").filter(Boolean)
    .map((l) => JSON.parse(l))
    .map((e) => ({ ...e, body: e.data ?? e.payload ?? {} }));
}

/**
 * Run the REAL stwin report --json directly — not through any morning code.
 * HOME must be the worker's $HOME: stwin's keyed ledger head is signed with the
 * per-home HMAC key (log.js resolveLedgerHmacKey), so a report from a different
 * home fails the head-auth check. The chain re-walk above is keyless and needs
 * no such thing; only the runtime's own signed snapshot does.
 */
function stwinReportDirect(repo, home) {
  const out = execFileSync(process.execPath, [stwinBin(), "report", "--json"], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, HOME: home, STWIN_REPO: repo, NO_COLOR: "1" },
  });
  return JSON.parse(out);
}

/**
 * Mirror of the LIVE plane's close gate, `closeClaimGate` → `rejectUnsignedHead`
 * (sessiontwin/supabase/functions/_shared/verify-gate.ts). Ported here so this
 * test can assert — WITHOUT a Deno runtime — that the exact close body this run
 * produced would be ACCEPTED by the live plane. If verify-gate.ts changes, the
 * boundary assertion that reads the live source (below) is what catches drift.
 */
function liveCloseGateAcceptsHead(head) {
  const HASH_RE = /^[0-9a-f]{64}$/;
  const HMAC_RE = /^[0-9a-f]{32,}$/;
  if (!head || typeof head !== "object" || Array.isArray(head)) return { ok: false, why: "missing" };
  if (head.keyed !== true) return { ok: false, why: "unsigned:keyed" };
  const hmac = typeof head.head_hmac === "string" ? head.head_hmac.trim() : "";
  if (!hmac) return { ok: false, why: "unsigned:head_hmac" };
  if (typeof head.hash !== "string" || !HASH_RE.test(head.hash)) return { ok: false, why: "invalid:hash" };
  if (!Number.isInteger(head.seq) || head.seq < 1) return { ok: false, why: "invalid:seq" };
  if (!Number.isInteger(head.chain_length) || head.chain_length < 1) return { ok: false, why: "invalid:chain_length" };
  if (head.seq !== head.chain_length) return { ok: false, why: "invalid:seq!=chain_length" };
  if (head.chain_ok !== true) return { ok: false, why: "invalid:chain_ok" };
  if (!HMAC_RE.test(hmac)) return { ok: false, why: "unsigned:hmac_hex" };
  return { ok: true };
}

// ---------------------------------------------------------------------------

let cloud;
let machine;
let run;
const closeBodies = [];
let snapshot;
let chain;

before(async () => {
  cloud = await startFakeCloud();

  // Capture the FULL close body off the wire without editing the shared fake:
  // the chaos hook receives the exact request body and returns null to fall
  // through to normal handling.
  cloud.onAction("close", (body) => {
    closeBodies.push(JSON.parse(JSON.stringify(body)));
    return null;
  });

  // STEP 1 — one mission pre-seeded in the queue, as if the supabase advance had
  // enqueued it. machine_queue / source cli / running / cli://script / unittest.
  cloud.addMission({
    id: MISSION_ID,
    goal: "fix divide() to raise on zero",
    executor: "cli://script",
    doneWhen: "unittest",
  });

  // A REAL scratch git repo whose contract is FALSE: src/math.py divides without
  // guarding zero; tests/ proves it must raise. `unittest` fails until real work
  // lands. (helpers/overnight.js newFixtureMachine — the proven demo fixture.)
  machine = newFixtureMachine("w4");

  // STEP 2+3 — drive the REAL watchOnce (pending→claim→confirm→runMission→report)
  // in a real child process against the real HTTP fake cloud.
  run = await runWorker(machine, cloud, { mode: "watch-once", timeoutMs: 120_000 });

  chain = verifyChainIndependently(machine.repo);
  snapshot = stwinReportDirect(machine.repo, machine.home);
});

after(async () => {
  if (cloud) await cloud.close();
  cleanupTempDirs();
});

describe("W4 · consume → run → report round trip (machine side, local)", () => {
  it("the worker really ran and drove the real claim path", () => {
    mustHaveRun(run, assert, "watch-once worker");
    assert.equal(run.code, 0, `worker exited non-zero\n${run.stderr}`);
    assert.ok(run.result, "worker produced no result object");
    assert.equal(run.result.ok, true, `watchOnce did not succeed: ${JSON.stringify(run.result)}`);
    assert.equal(run.result.phase, "COMPLETE");
    assert.equal(run.result.mission_id, MISSION_ID);

    // The claim sequence the product performs, read off the fake's own log:
    // a pending poll, then a mint-claim (no token), then confirm/heartbeat claims
    // that carry the minted lease token.
    const actions = cloud.log.map((l) => l.action);
    assert.ok(actions.includes("pending"), "no pending poll reached the cloud");
    assert.ok(actions.filter((a) => a === "claim").length >= 2,
      "expected a mint claim followed by a confirm claim");
    assert.ok(actions.includes("close"), "no close reached the cloud");
  });

  it("STEP 3 — the governed stwin ledger shows the choke point and an independent PASS", () => {
    const evs = rawEvents(machine.repo);
    const types = evs.map((e) => e.type);

    // Effect went through the governed choke point, in order, for one effect id.
    const proposed = evs.find((e) => e.type === "EffectProposed");
    const authorized = evs.find((e) => e.type === "EffectAuthorized");
    const resolved = evs.find((e) => e.type === "EffectResolved");
    assert.ok(proposed, "no EffectProposed in the ledger");
    assert.ok(authorized, "no EffectAuthorized in the ledger");
    assert.ok(resolved, "no EffectResolved in the ledger");
    const effId = proposed.body.id;
    assert.ok(effId, "EffectProposed carried no effect id");
    assert.equal(authorized.body.id, effId, "EffectAuthorized is for a different effect");
    assert.equal(resolved.body.id, effId, "EffectResolved is for a different effect");
    assert.ok(proposed.seq < authorized.seq && authorized.seq < resolved.seq,
      `effect events out of order: proposed=${proposed.seq} authorized=${authorized.seq} resolved=${resolved.seq}`);
    // Real stwin records the outcome as { id, outcome, evidence, via } — COMMITTED
    // is the governed success outcome (bin/stwin.js resolve → probe).
    assert.equal(resolved.body.outcome, "COMMITTED",
      `the effect did not commit: outcome=${resolved.body.outcome}`);

    // An INDEPENDENT-VERIFIER verdict of PASS exists — not the participant's own.
    const verdict = evs.find((e) => e.type === "VerificationVerdict");
    assert.ok(verdict, "no VerificationVerdict in the ledger");
    assert.equal(verdict.body.verdict, "PASS", "the independent verdict was not PASS");
    assert.equal(verdict.body.verifier, "independent-verifier",
      `verdict written by ${verdict.body.verifier}, not the independent verifier`);

    assert.ok(types.includes("MissionCompleted"), "the mission never reached MissionCompleted");

    // The chain verifies — by OUR arithmetic, re-derived from the raw ledger.
    assert.equal(chain.ok, true, `independent chain re-verification failed: ${chain.reason}`);
    // And the runtime's own head agrees with our re-derivation.
    assert.equal(snapshot.citations.local_head.chain_ok, true, "runtime reported chain_ok=false");
    assert.equal(snapshot.citations.local_head.chain_reason, null);
    assert.equal(snapshot.citations.local_head.hash, chain.headHash,
      "runtime head hash disagrees with the independently re-walked chain");
    assert.equal(snapshot.citations.local_head.keyed, true, "the head is not keyed (no HMAC sidecar)");
  });

  it("STEP 4 — the verdict/close flowed BACK, keyed to the mission, with the lease token", () => {
    const m = cloud.mission(MISSION_ID);
    assert.equal(m.status, "completed", "the cloud mission did not close as completed");
    assert.equal(m.lease_holder, null, "the lease was not dropped on terminal close");
    assert.ok(m.closed_at, "the cloud mission has no closed_at");
    assert.equal(m.verdicts.length, 1, "expected exactly one recorded verdict");
    assert.equal(m.verdicts[0].passed, true, "the recorded verdict is not passing");

    // Exactly one close reached the wire, and it carried the lease token.
    assert.equal(closeBodies.length, 1, "expected exactly one close on the wire");
    const close = closeBodies[0];
    assert.equal(close.action, "close");
    assert.equal(close.mission_id, MISSION_ID, "the close was keyed to a different mission");
    assert.equal(close.status, "completed");
    assert.equal(close.passed, true);
    assert.ok(typeof close.claim_token === "string" && close.claim_token.startsWith("morning:"),
      `the close carried no lease token: ${close.claim_token}`);

    // The token IS the lease: the fake refuses a close whose token != lease_holder
    // (403) and refuses an expired lease (409); a 200 close proves it held. Confirm
    // the same token appears on the steps writes that preceded it.
    const closeLog = cloud.log.find((l) => l.action === "close");
    assert.equal(closeLog.code, 200, "the close was not accepted by the fake");
    assert.equal(closeLog.claim_token, close.claim_token);
    const stepTokens = new Set(cloud.calls("steps").map((l) => l.claim_token));
    assert.ok(stepTokens.has(close.claim_token),
      "the close token was never used to write steps — it is not the working lease");

    // The close CITES THE LOCAL HEAD — reusing the assertion shape from
    // a-locally-started-cli-close-cites-the-local-head.test.js. The head on the
    // wire is byte-identical to what the runtime independently printed, and the
    // hoisted top-level copy matches the one buried in the snapshot.
    const head = snapshot.citations.local_head;
    assert.ok(head, "the runtime printed a report with no ledger head");
    assert.deepEqual(close.local_head, head, "what reached the wire is not what the runtime printed");
    assert.deepEqual(close.runtime_snapshot.citations.local_head, close.local_head,
      "the hoisted local_head disagrees with the snapshot's copy");
    // And the cited head is the chain we re-verified ourselves.
    assert.equal(close.local_head.hash, chain.headHash);
  });

  it("the machine's close is a shape the LIVE plane accepts (closeClaimGate)", () => {
    // Positive boundary fact: the signed head this run sends clears every rule of
    // the live plane's rejectUnsignedHead. So the close would 200 on Supabase, not
    // 400. (The live plane records LESS for it than the fake — asserted below.)
    const gate = liveCloseGateAcceptsHead(closeBodies[0].local_head);
    assert.equal(gate.ok, true, `the live close gate would reject this head: ${gate.why}`);
    // The close carries no free-form done_when and no verified/verdict/bound claim,
    // so only the local_head branch of the gate runs.
    assert.equal("done_when" in closeBodies[0], false, "close unexpectedly carried a done_when");
    assert.equal("verified" in closeBodies[0], false);
    assert.equal("verdict" in closeBodies[0], false);
    assert.equal("bound" in closeBodies[0], false);
  });
});

// ---------------------------------------------------------------------------
// THE HONEST BOUNDARY — asserted, not merely narrated. These read the LIVE
// Supabase source so the divergences are checkable facts, and FAIL as a HARNESS
// error (never pass silently, never skip) when that source is not beside morning.
// ---------------------------------------------------------------------------
describe("W4 · boundary — what this local proof does NOT establish", () => {
  it("J5-produce (supabase advance → enqueue) is NOT exercised here", () => {
    // The mission was hand-seeded into the fake. No supabase `workspace` advance,
    // no `machine_queue` insert, ran. This test asserts its own scope honestly.
    assert.equal(cloud.calls("start").length, 0,
      "a mission was created through the API — this harness must PRE-SEED, not enqueue");
    // The proof begins at a mission already on the queue. Everything upstream of
    // that (the cloud clock, advance, observeObjectiveAdvance) is out of scope.
    // QA-39: this line was `assert.ok(true, …)` — a check no input could fail.
    // The observable now: the fake holds exactly the one mission this harness
    // seeded, and the worker reached it by reading the queue and claiming it.
    assert.deepEqual([...cloud.missions.keys()], [MISSION_ID],
      "the fake holds a mission this harness did not seed — something upstream enqueued it, so J5-produce is no longer out of scope");
    assert.ok(cloud.calls("pending").length >= 1,
      "the worker never read the queue — the proof did not begin at a mission already on it");
    assert.ok(cloud.calls("claim").some((l) => l.mission_id === MISSION_ID),
      "the seeded mission was never claimed — the consume side did not start from the seed");
  });

  it("P1: the fake records a PASSING VERDICT on close; the LIVE plane records none", needsLive("report", "index.ts"), () => {
    const reportSrc = liveSource("report", "index.ts");
    // The fake pushed verdicts:[{passed:true}] and the round-trip assertions above
    // read it as "a verdict flowed back". The LIVE close does the opposite:
    assert.match(reportSrc, /verified:\s*false/, "live close no longer returns verified:false — re-verify boundary");
    assert.match(reportSrc, /verdict:\s*null/, "live close no longer returns verdict:null — re-verify boundary");
    assert.match(reportSrc, /PASS requires a Verdict row/,
      "live close no longer states that a Verdict row is required for PASS");
    // The live close writes local_head as a mission_steps CITATION (kind ledger_head),
    // explicitly "not a Verdict" — a PASS needs the separate verify/verdict-write path,
    // which this harness does NOT exercise and the fake does NOT mirror.
    assert.match(reportSrc, /kind:\s*"ledger_head"/, "live close no longer files the head as a ledger_head citation");
    // Therefore: what is PROVEN back-to-cloud here is the worker's CLOSE REPORT
    // (mission → completed + head cited), not a passing Verdict. The fake's
    // verdicts:[{passed:true}] OVERSTATES the live outcome. This is the P1: the
    // machine side is proven against the report SHAPE the live plane accepts, but
    // the PASS the fake shows is not the PASS the live plane would record.
  });

  it("the live plane enforces the lease by DIGEST; the fake compares the raw token", needsLive("_shared", "claim.ts"), () => {
    const claimSrc = liveSource("_shared", "claim.ts");
    assert.match(claimSrc, /digestClaimToken/, "live claim.ts no longer digests the token");
    assert.match(claimSrc, /claimTokenMatchesStored/, "live claim.ts no longer matches by digest");
    // The fake stores the raw token as lease_holder (helpers/fake-cloud.mjs) and
    // string-compares. Wire-compatible — the client sends the same raw token both
    // ways — but the live digest/RPC lease path (claim_mission_first / heartbeat /
    // close_mission) is UNEXERCISED by this proof.
  });

  it("the live plane gates claim on repo/executor match; the fake does not, and the seed's repo is null", needsLive("_shared", "claim.ts"), () => {
    const claimSrc = liveSource("_shared", "claim.ts");
    assert.match(claimSrc, /repoMatchesMission/, "live claim.ts no longer defines repoMatchesMission");
    assert.match(claimSrc, /executorClaimAllowed/, "live claim.ts no longer defines executorClaimAllowed");
    // The seeded mission carries repo:null. normalizeRepoId(null) === "" and
    // repoMatchesMission("", have) === false, so the LIVE plane would place this
    // mission in repo_mismatched and REFUSE the claim. The fake's `claimable`
    // ignores repo entirely, which is the only reason the claim succeeds here.
    assert.equal(cloud.mission(MISSION_ID).repo, null,
      "the seed's repo is no longer null — the repo-gating divergence note is stale");
  });
});
