/**
 * Bounded claims — an abandoned mission becomes honestly terminal.
 *
 * OBSERVED LIVE 2026-08-21: mission 6dbda619 was claimed 3 consecutive times by
 * the on-shift worker and abandoned on launch-cap each time. Nothing counted
 * the claims and nothing expired the mission, so every 15-minute lease expiry
 * re-offered it as fresh work — claimable forever, burning real model spend on
 * a mission that could not finish. That unbounded churn is why the worker had
 * to be parked.
 *
 * These tests hold the four ways the fix could quietly stop being a fix:
 *
 *   1. the counter stops riding the lease grant — a separate write reopens the
 *      read-modify-write race between two machines;
 *   2. the cap stops refusing — in claim.ts, in the SQL WHERE, or the two
 *      numbers drift apart;
 *   3. the terminal transition stops being exactly-once, or fires while a
 *      lease is still live (stealing the mission from its current holder);
 *   4. the failure loses its reason — a status flip with no stored sentence is
 *      exactly the "beautiful lie" shape, inverted.
 *
 * Nothing here touches the network. The pure helpers are exercised for real;
 * the Edge handler and the migration are asserted on their statements, in the
 * style of the tests beside this one.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { latestFunctionDefinition } from "./lib/latest-migration-definition.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, ".."); // sessiontwin/supabase
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/**
 * `claim_mission_first`'s LIVE body — the migration that most recently
 * redefined it, never assumed to be `_bounded_claims.sql` (the migration
 * that introduced the counter). 20260829180000 (the map-derivation build,
 * which added `scan_queue` as a third claimable kind) redefines the whole
 * function again; a check pinned to the introducing migration's frozen text
 * would go on matching that file forever and never notice. Same technique as
 * `a-hand-copy-does-not-quietly-outlive-its-migration.test.mjs`, shared via
 * `test/lib/latest-migration-definition.mjs` rather than a second copy.
 */
function liveClaimMissionFirst() {
  const found = latestFunctionDefinition(ROOT, "claim_mission_first");
  assert.ok(found, "no migration currently defines public.claim_mission_first");
  return found;
}

const claim = await import(pathToFileURL(join(ROOT, "functions/_shared/claim.ts")).href);
const {
  MACHINE_CLAIM_CAP,
  MACHINE_CLAIM_TTL_MS,
  MACHINE_QUEUE_KIND,
  claimCapExhausted,
  claimCapFailureEligible,
  claimCapFailureSummary,
  isClaimableByMachine,
} = claim;

const REPORT_SRC = read("functions/report/index.ts");

const MIGRATION = readdirSync(join(ROOT, "migrations"))
  .filter((f) => /_bounded_claims\.sql$/.test(f))
  .sort()
  .pop();

/** Comments may cite a rule; only code can break one. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const REPORT_CODE = stripComments(REPORT_SRC);
/* The terminal transition moved to ONE shared body on 2026-09-17 so the
 * governor (workspace `advance`) could run it too — a dead worker never
 * polls the door that used to hold it. The WHERE is graded where it lives. */
const CAP_TERMINAL_CODE = stripComments(read("functions/_shared/claim-cap-terminal.ts"));

/** A migration's prose is not its schema — only the statements are evidence. */
function sql() {
  return read(`migrations/${MIGRATION}`).replace(/^\s*--.*$/gm, "");
}

const PENDING_BLOCK = (() => {
  const at = REPORT_CODE.indexOf('action === "pending"');
  const next = REPORT_CODE.indexOf('action === "claim"', at);
  assert.ok(at > 0 && next > at);
  return REPORT_CODE.slice(at, next);
})();

const CLAIM_BLOCK = (() => {
  const at = REPORT_CODE.indexOf('action === "claim"');
  const next = REPORT_CODE.indexOf('action === "start"', at);
  assert.ok(at > 0 && next > at);
  return REPORT_CODE.slice(at, next);
})();

const now = Date.now();
/** A machine_queue mission whose lease is long expired — claimable but for the cap. */
const queued = (over = {}) => ({
  id: "m-1",
  source: "cli",
  kind: MACHINE_QUEUE_KIND,
  status: "running",
  lease_holder: "claimdig:x",
  leased_at: new Date(now - MACHINE_CLAIM_TTL_MS - 60_000).toISOString(),
  ...over,
});

/* ───────────────── 1. the cap is a named number, enforced twice ───────────────── */

describe("MACHINE_CLAIM_CAP bounds machine claims", () => {
  it("the cap is 3 — the observed churn on 6dbda619", () => {
    assert.equal(MACHINE_CLAIM_CAP, 3);
  });

  it("under the cap a lease-expired mission is claimable; at/over it is not", () => {
    assert.equal(isClaimableByMachine(queued({ claim_count: 0 }), now), true);
    assert.equal(isClaimableByMachine(queued({ claim_count: 2 }), now), true,
      "the 3rd claim (count 2 so far) must still be allowed");
    assert.equal(isClaimableByMachine(queued({ claim_count: 3 }), now), false,
      "the 4th claim (count 3 so far) must be refused");
    assert.equal(isClaimableByMachine(queued({ claim_count: 7 }), now), false);
  });

  it("a row from before the counter existed is uncapped — absent counts as 0", () => {
    /* Every pre-migration row starts at 0. UNKNOWN history reads as "give it
     * its three chances", never as a retroactive failure. */
    assert.equal(isClaimableByMachine(queued(), now), true);
    assert.equal(claimCapExhausted({}), false);
    assert.equal(claimCapExhausted({ claim_count: null }), false);
    assert.equal(claimCapExhausted({ claim_count: 2 }), false);
    assert.equal(claimCapExhausted({ claim_count: 3 }), true);
  });

  it("the SQL cap is the same number, in the same WHERE as the lease grant — read from the LIVE definition", () => {
    /* _bounded_claims.sql introduced the exemption as
     * `kind <> 'machine_queue' or claim_count < 3`. 20260829180000 (which
     * added scan_queue as a third claimable kind) redefines
     * claim_mission_first again and rewrites it as
     * `kind = 'fleet_queue' or claim_count < 3` — NOT logically equivalent:
     * scan_queue is now capped too, and only fleet_queue is exempt. Reading
     * this from `liveClaimMissionFirst()` rather than the introducing
     * migration's frozen text means the day a further migration changes the
     * exemption again, this goes red instead of matching a file nothing runs. */
    const { body } = liveClaimMissionFirst();
    assert.match(
      body,
      new RegExp(`kind = 'fleet_queue' or claim_count < ${MACHINE_CLAIM_CAP}`),
      "the live claim_mission_first no longer refuses the 4th lease to a capped kind — " +
        "two racing machines could take it between Edge checks",
    );
  });
});

/* ───────────────── 2. the counter rides the lease grant itself ───────────────── */

describe("claim_count increments atomically with the lease", () => {
  it("the migration adds the counter, non-null, defaulting to 0", () => {
    const s = sql();
    assert.match(
      s,
      /alter table public\.missions\s+add column if not exists claim_count integer not null default 0/,
    );
  });

  it("the increment is inside claim_mission_first's single UPDATE — no second write", () => {
    /* Read from the LIVE body (liveClaimMissionFirst), not the introducing
     * migration's frozen text — a later redefinition that split the counter
     * into a second write would be invisible to a check still reading
     * _bounded_claims.sql. */
    const { body } = liveClaimMissionFirst();
    const upAt = body.indexOf("update public.missions");
    const retAt = body.indexOf("returning * into m", upAt);
    assert.ok(upAt > 0 && retAt > upAt, "claim_mission_first no longer updates missions");
    const update = body.slice(upAt, retAt);
    assert.match(update, /lease_holder = p_lease_digest/,
      "the statement that counts must be the statement that grants");
    assert.match(update, /claim_count = claim_count \+ 1/,
      "the lease grant no longer counts itself — abandonments become invisible again");
    /* Exactly one UPDATE in the function body: a separate counter write would
     * be the read-modify-write race between two machines. */
    assert.equal((body.match(/update public\.missions/g) || []).length, 1);
  });

  it("the empty-composite guard survives the redefinition", () => {
    /* 20260817040000 proved a lease that was never taken must answer NULL.
     * Every migration that redefines claim_mission_first since — not just
     * the one right after it — must not resurrect the row-of-nulls, so this
     * reads whichever migration defines the function LAST. */
    const { body } = liveClaimMissionFirst();
    assert.match(body, /if m\.id is null then\s+return null;/);
    assert.match(body, /security definer/);
    assert.match(body, /set search_path = public/);
  });

  it("the migration sorts after the function it redefines", () => {
    const all = readdirSync(join(ROOT, "migrations")).filter((f) => f.endsWith(".sql")).sort();
    const prior = all.find((n) => n.includes("claim_knows_the_fleet_kind"));
    assert.ok(prior, "the fleet-kind claim migration must exist — this one redefines its function");
    assert.ok(MIGRATION > prior, `${MIGRATION} must sort after ${prior}`);
  });
});

/* ───────────────── 3. capped + expired becomes failed, exactly once ───────────────── */

describe("a capped, lease-expired mission becomes honestly terminal", () => {
  it("eligible only when capped AND running AND machine_queue AND lease-expired", () => {
    assert.equal(claimCapFailureEligible(queued({ claim_count: 3 }), now), true);
    /* A released lease (leased_at null) is expired too — release_mission_lease
     * nulls both columns, and a released capped mission must not be immortal. */
    assert.equal(
      claimCapFailureEligible(queued({ claim_count: 3, lease_holder: null, leased_at: null }), now),
      true,
    );
    assert.equal(claimCapFailureEligible(queued({ claim_count: 2 }), now), false, "under the cap");
    assert.equal(
      claimCapFailureEligible(queued({ claim_count: 3, leased_at: new Date(now - 60_000).toISOString() }), now),
      false,
      "a live lease means the current holder finishes — nothing may fail it out from under them",
    );
    assert.equal(
      claimCapFailureEligible(queued({ claim_count: 3, kind: "fleet_queue" }), now),
      false,
      "the cap names machine_queue; bounding fleets is fleet-streams.ts's decision",
    );
    assert.equal(
      claimCapFailureEligible(queued({ claim_count: 3, status: "failed" }), now),
      false,
      "already terminal — the second call must be a no-op",
    );
  });

  it("the transition is a conditional UPDATE that re-checks everything it believed", () => {
    /* Two workers can both see the row as eligible; the WHERE decides. */
    const at = CAP_TERMINAL_CODE.indexOf("export async function failClaimCapExhausted");
    assert.ok(at > 0, "claim-cap-terminal.ts has no failClaimCapExhausted");
    const fn = CAP_TERMINAL_CODE.slice(at, at + 1600);
    assert.match(REPORT_CODE, /import \{ failClaimCapExhausted \} from "\.\.\/_shared\/claim-cap-terminal\.ts"/,
      "report no longer runs the shared transition");
    assert.match(fn, /status: "failed"/);
    for (const guard of [
      '.eq("status", "running")',
      '.gte("claim_count", MACHINE_CLAIM_CAP)',
      '.in("kind", CLAIM_CAP_KINDS)',
      '.eq("workspace_id", workspaceId)',
    ]) {
      assert.ok(fn.includes(guard), `the terminal UPDATE no longer re-checks ${guard}`);
    }
    assert.match(fn, /leased_at\.is\.null,leased_at\.lt\./,
      "expired must include a released (null) lease");
    /* Closed, not deleted — the g0 rule: a failed row is still on the record. */
    assert.doesNotMatch(fn, /\.delete\(\)/);
  });

  it("both queue scans sweep passed-over capped missions through the transition", () => {
    for (const [name, block] of [["pending", PENDING_BLOCK], ["claim", CLAIM_BLOCK]]) {
      assert.match(block, /claimCapFailureEligible\(m, nowMs\)/,
        `${name} no longer notices the missions it passes over`);
      assert.match(block, /failClaimCapExhausted\(sr, workspaceId, m, nowMs\)/,
        `${name} notices but never transitions`);
    }
  });

  it("the eligibility answer and the stored reason travel together", () => {
    /* The handler must decide with the shared helper and store the shared
     * sentence — a second local copy of either is where drift starts. */
    assert.match(CAP_TERMINAL_CODE, /summary: claimCapFailureSummary\(mission\.claim_count\)/);
  });
});

/* ───────────────── 4. the reason is stored, and the refusal says the cap ───────────────── */

describe("the failure carries its reason; the refusal names the cap", () => {
  it("the reason names the counts and refuses the pretty version", () => {
    const text = claimCapFailureSummary(3);
    assert.match(text, /claim cap/i);
    assert.match(text, /3/);
    assert.match(text, /abandoned/);
    /* summary is where mission failure reasons live — close_mission writes it.
     * close_mission was introduced by 20260812193000_harden_cas.sql but is
     * redefined again by 20260824090000_a_row_of_nulls_is_not_a_yes.sql;
     * reading the introducing migration by hardcoded filename would keep
     * matching that frozen text even if a later redefinition dropped the
     * coalesce, so this reads whichever migration defines it LAST. */
    const closeMission = latestFunctionDefinition(ROOT, "close_mission");
    assert.ok(closeMission, "no migration currently defines public.close_mission");
    assert.match(closeMission.body, /summary = coalesce\(p_summary, summary, p_status\)/,
      "close_mission no longer stores reasons in summary — move the cap reason with it");
    /* A count below the cap in a stored reason would be self-contradictory. */
    assert.match(claimCapFailureSummary(undefined), new RegExp(`${MACHINE_CLAIM_CAP}`));
  });

  it("claiming a capped mission by id is refused 409, by name, not as an empty queue", () => {
    const at = CLAIM_BLOCK.indexOf("claim_cap_exhausted");
    assert.ok(at > 0, "the claim handler has no cap refusal");
    const refusal = CLAIM_BLOCK.slice(Math.max(0, at - 600), at + 400);
    assert.match(refusal, /claim cap reached/);
    assert.match(refusal, /claim_cap: MACHINE_CLAIM_CAP/);
    assert.match(refusal, /409/);
    assert.doesNotMatch(refusal, /"empty":\s*true|empty: true/);
    /* A live lease answers "already claimed" BEFORE the cap speaks — the cap
     * refusal must never claim a mission is failed while its holder works. */
    const liveAt = CLAIM_BLOCK.indexOf("mission already claimed by another machine");
    assert.ok(liveAt > 0 && liveAt < at, "the live-lease answer must come before the cap refusal");
  });

  it("pending stops offering capped missions — the shared answer refuses them", () => {
    /* The pending queue is filtered by isClaimableByMachine, which is capped
     * (part 1). This pins that pending still uses the shared answer rather
     * than a local uncapped copy. */
    assert.match(PENDING_BLOCK, /isClaimableByMachine\(m, nowMs\)/);
    assert.equal(isClaimableByMachine(queued({ claim_count: 3 }), now), false);
  });

  it("nothing on the cap path mints a verdict or a PASS", () => {
    for (const block of [PENDING_BLOCK, CLAIM_BLOCK]) {
      assert.doesNotMatch(block, /verified:\s*true/);
      assert.doesNotMatch(block, /passed:\s*true/);
      assert.doesNotMatch(block, /from\("verdicts"\)/);
    }
  });
});
