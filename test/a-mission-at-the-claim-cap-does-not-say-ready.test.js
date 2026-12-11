/**
 * READY IS A PROMISE THAT A WORKER COULD ARRIVE. AT THE CLAIM CAP IT IS FALSE.
 *
 * Bounded claims landed on 2026-08-21 after mission 6dbda619 was claimed and
 * abandoned three times in a row: `claim_count` on the row, a cap of 3, and a
 * seam that refuses the fourth lease. Three independent places enforce it —
 * `claim_mission_first`'s WHERE, `isClaimableByMachine` in the Edge's claim.ts,
 * and the report handler, which answers a worker asking by id with *"claim cap
 * reached … it is failed, not offered again"*.
 *
 * The founder-facing derivation was told none of it. `missionClaimability` in
 * base44/shared/machine-claim.js — the one function every surface asks whether
 * anything can pick a row up — knows about terminal status and about a
 * machine_queue row with no repo, and has no idea the cap exists. So a mission
 * that every seam in the product has finished refusing rendered:
 *
 *     Ready · waiting for a worker
 *
 * This is the same defect as the repo-less row that `UNCLAIMABLE` was written
 * for, one field over: a row that is open, unheld, on the board, and invisible
 * to every worker that will ever poll. The claim seam already answers it
 * correctly and is left exactly as it is — the founder-facing word was what was
 * wrong, so the founder-facing derivation is what changes.
 *
 * WHY THE ROW SURVIVES AT ALL, since the report handler fails a capped mission
 * the moment any worker polls: because the cap is reached precisely when the
 * worker is not polling. 6dbda619's own history is the case — the worker had to
 * be parked, and while it is parked the row sits `running` at claim_count 3 and
 * this is the only thing the founder can read.
 *
 * THE OTHER HALF: a mission under the cap must still read Ready. Making every
 * unheld mission unclaimable because some of them are would be the same failure
 * with a different sentence.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  CLAIMABLE_BY,
  CLAIM_REASON,
  claimCapExhausted,
  MACHINE_CLAIM_CAP,
  machineMissionUiState,
  missionClaimability,
  missionIsRunning,
  missionRunState,
  RUN_STATE,
  RUN_STATE_LABEL,
} from "../base44/shared/machine-claim.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const edge = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/os-brief-edge.ts")).href
);

const NOW = Date.parse("2026-08-24T12:00:00.000Z");

/** The 6dbda619 shape: queued for a machine, claimed and abandoned to the cap. */
const CAPPED = Object.freeze({
  id: "m-capped",
  title: "Close the runCommand budget",
  goal: "Close the runCommand budget",
  status: "running",
  source: "cli",
  kind: "machine_queue",
  repo: "acme/billing",
  executor: "cli://claude-code",
  claim_count: 3,
  lease_holder: null,
  leased_at: null,
});

/** The same row one claim earlier — genuinely still waiting for a worker. */
const WAITING = Object.freeze({ ...CAPPED, id: "m-waiting", claim_count: 2 });

describe("the cap is one number, restated nowhere by hand", () => {
  it("PREMISE: the three enforcement points agree on 3", () => {
    assert.equal(MACHINE_CLAIM_CAP, 3);
    const claimTs = read("supabase/functions/_shared/claim.ts");
    assert.match(
      claimTs,
      new RegExp(`export const MACHINE_CLAIM_CAP = ${MACHINE_CLAIM_CAP};`),
      "the Edge claim seam and the founder-facing derivation disagree on the cap",
    );
    const sql = read("supabase/migrations/20260821170000_bounded_claims.sql");
    assert.match(
      sql,
      new RegExp(`kind <> 'machine_queue' or claim_count < ${MACHINE_CLAIM_CAP}`),
      "the SQL that grants the lease disagrees on the cap",
    );
  });

  it("absent claim_count is UNKNOWN, and UNKNOWN gets its three chances", () => {
    // The migration says so in as many words: history from before the counter
    // existed must not be read as the worst case.
    assert.equal(claimCapExhausted({}), false);
    assert.equal(claimCapExhausted({ claim_count: null }), false);
    assert.equal(claimCapExhausted({ claim_count: 2 }), false);
    assert.equal(claimCapExhausted({ claim_count: 3 }), true);
    assert.equal(claimCapExhausted({ claim_count: 9 }), true);
  });
});

describe("a mission at the claim cap does not say it is waiting for a worker", () => {
  it("THE DEFECT: nothing can take it, and the derivation says so", () => {
    const claim = missionClaimability(CAPPED);
    assert.equal(claim.claimable_by, CLAIMABLE_BY.NOBODY);
    assert.equal(claim.reason, CLAIM_REASON.CLAIM_CAP_EXHAUSTED);
    assert.equal(claim.claimable_source, `mission_claimability:${CAPPED.id}`);
  });

  it("the word on the card is not Ready", () => {
    const run = missionRunState(CAPPED, [], NOW);
    assert.equal(run, RUN_STATE.UNCLAIMABLE);
    assert.notEqual(RUN_STATE_LABEL[run], "Ready");
    assert.equal(RUN_STATE_LABEL[run], "No worker can take this");
  });

  it("machine_ui carries the reason, not just the refusal", () => {
    const ui = machineMissionUiState(CAPPED, NOW);
    assert.equal(ui.state, RUN_STATE.UNCLAIMABLE);
    assert.equal(ui.reason, CLAIM_REASON.CLAIM_CAP_EXHAUSTED);
    assert.equal(ui.claimable_by, CLAIMABLE_BY.NOBODY);
  });

  it("a capped mission is not running, either", () => {
    assert.equal(missionIsRunning(CAPPED, [], NOW), false);
  });

  it("the live lease still wins: the holder gets to finish", () => {
    // Same rule the claim seam applies — capped or not, an active lease is the
    // whole answer, and a worker mid-flight must not read as unclaimable.
    const held = {
      ...CAPPED,
      lease_holder: "claimdig:abc",
      leased_at: new Date(NOW - 60_000).toISOString(),
    };
    assert.equal(missionRunState(held, [], NOW), RUN_STATE.STARTING);
    assert.equal(missionRunState({ ...held, step_count: 4 }, [], NOW), RUN_STATE.WORKING);
  });
});

describe("a mission under the cap still reads Ready", () => {
  it("claim 3 of 3 is still a claim a worker can make", () => {
    assert.equal(missionClaimability(WAITING).claimable_by, CLAIMABLE_BY.MACHINE);
    assert.equal(missionClaimability(WAITING).reason, CLAIM_REASON.QUEUED_FOR_MACHINE);
    assert.equal(missionRunState(WAITING, [], NOW), RUN_STATE.READY);
    assert.equal(machineMissionUiState(WAITING, NOW).label, "Ready");
  });

  it("a freshly enqueued mission, counter never incremented, reads Ready", () => {
    const fresh = { ...WAITING, id: "m-fresh", claim_count: 0 };
    assert.equal(missionRunState(fresh, [], NOW), RUN_STATE.READY);
    delete fresh.claim_count;
    assert.equal(missionRunState(fresh, [], NOW), RUN_STATE.READY);
  });

  it("the repo-less refusal keeps its own reason — the two do not collapse", () => {
    const noRepo = { ...WAITING, id: "m-no-repo", repo: null };
    assert.equal(missionClaimability(noRepo).reason, CLAIM_REASON.QUEUE_WITHOUT_REPO);
  });
});

describe("the count reaches the derivation at all", () => {
  it("the os missions select carries claim_count", () => {
    const src = read("supabase/functions/workspace/index.ts");
    const at = src.indexOf("const { data: missionsForJudgment");
    assert.ok(at > 0, "HARNESS: the os missions select was not found");
    assert.match(
      src.slice(at, at + 800),
      /claim_count/,
      "the os select omits claim_count — the derivation cannot see the cap",
    );
  });

  it("the mission card carries claim_count", () => {
    const [card] = edge.buildOsBriefSnapshot({ missions: [CAPPED] }).mission_cards;
    assert.equal(card.claim_count, 3);
    assert.equal(missionRunState(card, [], NOW), RUN_STATE.UNCLAIMABLE);
  });

  it("a card whose row never loaded the counter is not accused of exhausting it", () => {
    const [card] = edge.buildOsBriefSnapshot({
      missions: [{ ...CAPPED, claim_count: undefined }],
    }).mission_cards;
    assert.equal(card.claim_count, null);
    assert.equal(missionRunState(card, [], NOW), RUN_STATE.READY);
  });
});
