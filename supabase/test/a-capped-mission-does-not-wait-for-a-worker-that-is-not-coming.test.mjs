/**
 * A CAPPED MISSION DOES NOT WAIT FOR A WORKER THAT IS NOT COMING.
 *
 * TO-100-LOOP M1-2 ("stale mission janitor — no unbounded re-claim"), asked
 * of HEAD 87cecb2 by reading the code rather than the documents:
 *
 *   · The re-claim IS bounded. `claim_mission_first` (SQL) and
 *     `isClaimableByMachine` (claim.ts) both stop at MACHINE_CLAIM_CAP = 3,
 *     and `bounded-claims.test.mjs` pins the two numbers together.
 *   · After the cap the mission DOES reach a terminal state with an honest
 *     reason — `failClaimCapExhausted`: status failed, the cap's sentence in
 *     summary, lease cleared, ABANDONED outcome row — but ONLY from the
 *     worker doors (`report` pending / claim). The objective's next tick then
 *     retries once and escalates RECOVERY_EXHAUSTED: the Needs You card
 *     arrives, bounded, the ordinary way.
 *   · A never-claimed mission IS judged by the reap path: `inflightDecision`
 *     counts from created_at when leased_at is null
 *     (a-mission-that-went-silent-does-not-park-forever.test.mjs pins it).
 *
 * THE GAP, measured in the `advance` tick: it selected no claim_count and no
 * lease_holder, so a mission the database had already refused a fourth lease
 * to was, to the governor, a running row that had gone quiet. A lease expires
 * because the worker that held it DIED, and a dead worker never polls the
 * door that would have failed the mission. So the tick waited out
 * MISSION_STALLED_MS and asked the founder whether their machine might still
 * be working on it — a question whose premise the rows had already refuted —
 * and the objective sat on that card until the user answered.
 *
 * The fix is the smallest one: the tick runs the SAME conditional UPDATE the
 * worker door runs (now one shared body, `_shared/claim-cap-terminal.ts`)
 * before it judges the row as in flight. No new status word, no new queue,
 * no new card: the retry/escalate machinery that already exists takes it
 * from there. The stall path is untouched for a row that is merely quiet —
 * silence is still UNKNOWN and still theirs to rule on.
 *
 * Executed, not read: `test/harness/supabase-plane/stale-mission-probe.mjs`
 * drives the real handler under Deno with four seeded histories and reads
 * the rows back. The source is scanned only for the one thing execution
 * cannot show — that the body is shared, not copied.
 *
 * MUTATION PROOF (done while writing this): with the `cappedInflight` sweep
 * removed from advance, "the tick fails it at the cap — status failed, the
 * cap's own sentence, lease cleared" goes red on the probe's read-back (the
 * row stays running with its dead lease) and "asks nothing about a stall"
 * still passes only because the lease is 20 minutes old — at 75 it would
 * have raised the false card; restored, green.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const claim = await import(pathToFileURL(join(ROOT, "functions/_shared/claim.ts")).href);

const probe = planeProbeResults("stale-mission");
const R = probe.results;

describe("deno is present, or the executed half of this file proves nothing and says so", () => {
  it("the probe ran", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real workspace/index.ts advance tick was never run. "
      + "This is not a pass — install deno or run this where the edge runtime lives.",
    );
  });
});

describe("a mission at the claim cap whose lease expired — the worker died and will not poll", () => {
  it("the tick fails it at the cap — status failed, the cap's own sentence, lease cleared", () => {
    if (!probe.denoAvailable) return;
    const row = R.capped.row;
    assert.equal(row.status, "failed", JSON.stringify(row));
    assert.equal(row.summary, claim.claimCapFailureSummary(3), "the reason is the shared sentence, verbatim");
    assert.equal(row.lease_holder, null);
    assert.equal(row.leased_at, null);
    assert.equal(row.claim_count, claim.MACHINE_CLAIM_CAP, "the count is evidence and stays on the row");
  });

  it("exactly one ABANDONED outcome row, every cost NULL — and no verdict was invented", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.capped.outcomes.length, 1);
    const o = R.capped.outcomes[0];
    assert.equal(o.verdict, "ABANDONED");
    for (const col of ["cost_usd", "tokens", "session_seconds", "wall_clock_seconds", "regressions"]) {
      assert.equal(o[col], null, `${col} must be NULL, not a number nobody measured`);
    }
    /* `human_touches` IS measured — a count over `approvals` for this mission
     * (20260906123000 keeps it NOT NULL for that reason), and no card was
     * raised for a capped row, so 0 is the count and not a default. */
    assert.equal(o.human_touches, 0);
  });

  it("asks nothing about a stall — the rows already answered, so no card is raised", () => {
    if (!probe.denoAvailable) return;
    assert.deepEqual(R.capped.approvals, []);
    assert.deepEqual(R.capped.escalated, []);
    assert.equal(R.capped.skipped.length, 1, JSON.stringify(R.capped.skipped));
    assert.match(R.capped.skipped[0].why, /claim cap/);
    assert.match(R.capped.skipped[0].why, /claim_count 3/);
    assert.match(R.capped.skipped[0].why, /next tick retries or escalates/);
  });

  it("the tick after treats it as an ordinary failure: one retry, still no founder question", () => {
    if (!probe.denoAvailable) return;
    const next = R.cappedNextTick;
    assert.equal(next.missions, 2, "the failed mission plus one retry");
    assert.equal(next.retry.length, 1);
    assert.equal(next.retry[0].status, "running");
    assert.match(next.retry[0].dedupe_key, /^obj-retry:.*:2$/, "the loop's own key — no second dispatcher");
    assert.equal(next.advanced.length, 1);
    assert.deepEqual(next.approvals, [], "one automatic retry before the user is asked — the documented budget");
    assert.equal(next.outcomes.length, 1, "the outcome row is written once");
  });
});

describe("what the sweep must NOT touch", () => {
  it("a capped mission whose lease is LIVE keeps its holder — the holder always gets to finish", () => {
    if (!probe.denoAvailable) return;
    const row = R.held.row;
    assert.equal(row.status, "running");
    assert.ok(row.lease_holder, "lease stolen");
    assert.deepEqual(R.held.outcomes, []);
    assert.deepEqual(R.held.approvals, []);
    assert.match(R.held.skipped[0]?.why || "", /active machine_queue mission/);
  });

  it("a mission under the cap with an expired lease is a handover in progress, not a failure", () => {
    if (!probe.denoAvailable) return;
    const row = R.quiet.row;
    assert.equal(row.status, "running");
    assert.equal(row.claim_count, 1);
    assert.deepEqual(R.quiet.outcomes, []);
    assert.deepEqual(R.quiet.approvals, []);
  });
});

describe("the reap path still answers the question the task asked", () => {
  it("a mission nobody ever claimed, 90 minutes old, is a stall card — not a failure, not forgotten", () => {
    if (!probe.denoAvailable) return;
    const u = R.unclaimed;
    assert.equal(u.row.status, "running", "silence is UNKNOWN — advance may not fail it on its own");
    assert.equal(u.row.claim_count, 0);
    assert.equal(u.approvals.length, 1, JSON.stringify(u.approvals));
    assert.equal(u.approvals[0].kind, "judgment");
    assert.match(u.approvals[0].pattern, /mission_stalled/);
    assert.equal(u.approvals[0].mission_id, u.row.id, "per-mission pattern, per-mission card");
    assert.equal(u.escalated[0]?.reason, "mission_stalled");
  });

  it("and it is asked once — the next tick finds the open card and skips", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.unclaimedNextTick.approvals.length, 1);
    assert.match(R.unclaimedNextTick.skipped[0]?.why || "", /open escalation already exists for mission_stalled/);
  });
});

describe("one body, two doors", () => {
  it("the worker door sweeps the same way — parity, executed", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.reportSweep.status, 200);
    assert.equal(R.reportSweep.offered, 0, "a capped row is never offered");
    assert.equal(R.reportSweep.row.status, "failed");
    assert.equal(R.reportSweep.row.summary, claim.claimCapFailureSummary(3));
    assert.equal(R.reportSweep.outcomes.length, 1);
  });

  it("neither handler carries its own copy of the WHERE", () => {
    for (const rel of ["functions/workspace/index.ts", "functions/report/index.ts"]) {
      const src = read(rel);
      assert.doesNotMatch(src, /async function failClaimCapExhausted/, `${rel} hand-copies the transition`);
      assert.match(src, /import \{ failClaimCapExhausted \} from "\.\.\/_shared\/claim-cap-terminal\.ts"/);
    }
  });

  it("advance reads the columns the eligibility question asks, and asks it through the shared predicate", () => {
    const src = read("functions/workspace/index.ts");
    const advance = src.slice(src.indexOf('if (action === "advance")'));
    /* The column list is named once (TECH-DEBT E5 reads `founder_stopped_at`
     * beside it, and re-reads without it on a plane that lacks the column). */
    assert.match(advance, /LINKED_MISSION_COLUMNS = "id, status, done_when, goal, summary, leased_at, created_at, kind, source, claim_count, lease_holder"/);
    assert.match(advance, /\.select\(withMarker \? `\$\{LINKED_MISSION_COLUMNS\}, \$\{FOUNDER_STOP_COLUMN\}` : LINKED_MISSION_COLUMNS\)/);
    assert.match(advance, /claimCapFailureEligible\(m as Record<string, unknown>, nowMs\)/);
    assert.match(advance, /failClaimCapExhausted\(\s*sr,\s*workspaceId,\s*cappedInflight as Record<string, unknown>,\s*nowMs,?\s*\)/);
  });

  it("no real network call was made", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.fetchCalls, 0);
  });
});
