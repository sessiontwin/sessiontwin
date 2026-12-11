/**
 * EVERY MISSION SYNCS ITS OWN EVIDENCE.
 *
 * Found 2026-08-16 while proving that mission two does not inherit mission
 * one's verdict. It does not — but it closed having pushed NOTHING:
 *
 *   after mission one: ledger=27  before_count=0   m-1 steps=20
 *   after mission two: ledger=27  before_count=27  m-2 steps=0
 *   steps HTTP calls: [ …mission one only… ]   ← none was ever made for m-2
 *
 * `runMission` snapshotted `beforeCount = readLocalEvents(repo).length` BEFORE
 * calling `ensureStarted`, and `ensureStarted` → `archiveTerminalLedger` moves
 * a terminal `.stwin` aside and starts a fresh one at zero. The cursor kept
 * mission one's count (27) while mission two's ledger restarted at 0, so the
 * sync loop had nothing above the cursor and skipped the whole delta.
 *
 * Not a §21 verdict-inheritance bug — mission two's PASS is its own and earned.
 * But §21's verifier "checks evidence", and for every second-and-later mission
 * on a repo there was none in the cloud to check. A Brief folding those rows
 * shows a mission that passed and did nothing.
 *
 * The invariant, stated so it cannot regress: a sync cursor is an index INTO a
 * ledger. It can never legitimately exceed that ledger's length. When it does,
 * the ledger restarted and every event now present belongs to this mission.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUN_SRC = readFileSync(join(ROOT, "lib/run.js"), "utf8");

/**
 * The rule as the code applies it. Kept in step with lib/run.js by the source
 * assertions below, so this cannot drift into testing a private restatement.
 */
function baselineAfterStart(beforeCount, afterStartCount) {
  return afterStartCount < beforeCount ? 0 : beforeCount;
}

describe("a sync cursor never outlives the ledger it points into", () => {
  it("THE DEFECT: an archived ledger resets the baseline to zero", () => {
    // Mission one left 27 events; ensureStarted archived them; the new ledger
    // is empty. Before the fix the baseline stayed 27 and 0 events synced.
    assert.equal(baselineAfterStart(27, 0), 0);
  });

  it("and the baseline is zero, not the new length — the opening event counts too", () => {
    // `stwin start` writes its own MissionCreated into the fresh ledger. Using
    // the post-start length as the baseline would skip exactly that event.
    assert.equal(baselineAfterStart(27, 1), 0, "MissionCreated would have been skipped");
  });

  it("CONTROL: an ordinary continuing ledger keeps its baseline", () => {
    // No archive: the ledger only grew. The cursor must NOT be reset, or every
    // earlier mission's events would be re-pushed onto this mission.
    assert.equal(baselineAfterStart(27, 27), 27);
    assert.equal(baselineAfterStart(27, 40), 27);
    assert.equal(baselineAfterStart(0, 0), 0);
  });

  it("a first-ever mission is unaffected", () => {
    assert.equal(baselineAfterStart(0, 1), 0);
  });

  it("the rule is applied AFTER ensureStarted, which is the whole point", () => {
    // Ordering is the defect. Asserting the guard exists is not enough: placed
    // before ensureStarted it would read the pre-archive ledger and do nothing.
    const startAt = RUN_SRC.indexOf("const start = ensureStarted(repo, goal,");
    const guardAt = RUN_SRC.indexOf("const ledgerRestarted = afterStartCount < beforeCount;");
    assert.ok(startAt > 0, "HARNESS: ensureStarted call not found");
    assert.ok(guardAt > 0, "the cursor guard is gone");
    assert.ok(guardAt > startAt, "the guard runs before the archive — it cannot see the reset");
  });

  it("THE HALF THAT WAS STILL BROKEN: the SYNC CURSOR gets the same reset", () => {
    /* Measured 2026-08-22 by test/a-plan-step-does-not-advance-without-a-verdict
     * .test.js, running two governed missions on one repo against a plane whose
     * /verify is the real `_shared/verdict-write.ts`:
     *
     *   ##DBG before=27 after=5 isResume=true
     *   prior={... before_count:27, last_synced_index:27, local_mission_for:"m-2"}
     *   mission two: ZERO `steps` requests on the wire
     *
     * The guard above reset `beforeCount`. It did NOT reset `lastSynced`, which
     * the resume branch takes from `syncStartIndex(prior)` — and a claimed
     * second mission IS a resume by this function's test, because watch writes
     * the new mission_id into the claim state before calling runMission while
     * `persistCloudProgress` merges `...prior` and carries mission one's
     * `last_synced_index` forward. So `pushCloudDelta` compared the fresh
     * ledger's 27 events against a cursor of 27 and sent nothing at all.
     *
     * Why it mattered more than tidiness: the live `verify` reads the
     * independent VerificationVerdict out of STORED steps, so mission two got
     * `no_independent_evidence`, no Verdict row existed, and the multi-step plan
     * loop waited forever for a Verdict that could never arrive. */
    assert.match(
      RUN_SRC,
      /let lastSynced = isResume && !ledgerRestarted \? syncStartIndex\(prior\) : beforeCount;/,
      "the sync cursor no longer honours the ledger restart — mission two will push nothing",
    );
    // The flag is derived once, before beforeCount is zeroed, so both halves
    // read the same fact.
    const flagAt = RUN_SRC.indexOf("const ledgerRestarted = afterStartCount < beforeCount;");
    const zeroAt = RUN_SRC.indexOf("if (ledgerRestarted) beforeCount = 0;");
    const cursorAt = RUN_SRC.indexOf("let lastSynced = isResume && !ledgerRestarted");
    assert.ok(flagAt > 0 && zeroAt > flagAt, "the flag must be computed before beforeCount is zeroed");
    assert.ok(cursorAt > zeroAt, "the cursor decision must come after the reset");
  });

  it("the baseline is still snapshotted before start, so resume keeps its own", () => {
    // The fix must not turn every resume into a full re-push.
    assert.match(RUN_SRC, /let beforeCount = readLocalEvents\(repo\)\.length;/);
    assert.match(RUN_SRC, /if \(isResume && typeof prior\.before_count === "number"\)/);
  });
});
