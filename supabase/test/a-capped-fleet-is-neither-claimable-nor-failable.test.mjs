/**
 * A FLEET THAT WAS CLAIMED THREE TIMES STOPPED EXISTING, WITHOUT DYING.
 *
 * Two layers disagreed about whether a fleet is bounded, and the gap between
 * them had no exit.
 *
 * `claim_mission_first` (20260821170000_bounded_claims.sql) caps machine_queue
 * and deliberately exempts fleets:
 *
 *     and kind in ('machine_queue', 'fleet_queue')
 *     and (kind <> 'machine_queue' or claim_count < 3)
 *
 * and the migration says why in prose: "The cap names machine_queue
 * deliberately and leaves fleet_queue alone: the fleet claimability answer lives
 * in _shared/fleet-streams.ts and bounding it is that seam's decision to make,
 * not a default inherited from this one." `bounded-claims.test.mjs` pins the
 * same rule from the other side: a capped fleet is NOT failure-eligible.
 *
 * The Edge inherited the cap anyway, by accident of reuse.
 * `isClaimableFleetMission` substitutes `kind: MACHINE_QUEUE_KIND` and delegates
 * to `isClaimableByMachine` — whose docstring lists what it is delegating as
 * "source, status, lease freshness" and does not mention the cap, and which has
 * contained `if (claimCapExhausted(mission)) return false` since 2026-08-21.
 *
 * So at `claim_count >= 3` a fleet was:
 *   · dropped from the worker's pending queue and refused by id (the Edge's cap)
 *   · still grantable by the SQL, which nothing now calls
 *   · and NOT failure-eligible (`claimCapFailureEligible` returns false for a
 *     kind that is not machine_queue), so nothing could make it terminal.
 *
 * It sits `running` on their board for ever, offered to nobody and never failed.
 * A machine_queue mission in the identical state is transitioned to `failed`
 * with the cap named in its summary. The user is never told the fleet is dead, and
 * the run it consumed is never accounted for.
 *
 * THE FIX IS TO STOP INHERITING, not to start capping. The SQL is deployed, the
 * migration states the exemption as a decision, and a test already pins it. The
 * Edge disagreeing with both is the accident. Bounding fleets remains OPEN and
 * is named as such in fleet-streams.ts — a fleet's claims are counted, nothing
 * spends them, and until that seam decides, a fleet retries as it always did.
 *
 * The lease rules stay shared: one function answers source / kind / status /
 * lease freshness, and the machine_queue cap is applied by the machine_queue
 * predicate on top of it. Two callers, one set of lease rules, and the cap where
 * its own migration put it.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { latestFunctionDefinition } from "./lib/latest-migration-definition.mjs";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const claim = await import(pathToFileURL(join(SUPA, "functions/_shared/claim.ts")).href);
const fleet = await import(pathToFileURL(join(SUPA, "functions/_shared/fleet-streams.ts")).href);

const NOW = Date.parse("2026-08-24T12:00:00.000Z");

const row = (over = {}) => ({
  id: "m1",
  source: "cli",
  kind: "fleet_queue",
  status: "running",
  repo: "acme/billing",
  claim_count: 0,
  lease_holder: null,
  leased_at: null,
  ...over,
});

describe("PREMISE — the SQL and its own test say a fleet is not capped", () => {
  it("claim_mission_first exempts the fleet kind", () => {
    /* 20260821170000_bounded_claims.sql introduced the exemption; it does not
     * own it forever. 20260829180000 (which added scan_queue as a third
     * claimable kind) redefines claim_mission_first again and rewrites both
     * lines below — a hardcoded read of the introducing migration would keep
     * matching its frozen text even after a later migration changed the
     * exemption, so this reads whichever migration defines the function LAST. */
    const latest = latestFunctionDefinition(SUPA, "claim_mission_first");
    assert.ok(latest, "no migration currently defines public.claim_mission_first");
    const sql = latest.body;
    assert.match(sql, /and kind in \('machine_queue', 'fleet_queue', 'scan_queue'\)/);
    assert.match(sql, /and \(kind = 'fleet_queue' or claim_count < 3\)/);
  });

  it("and a capped fleet is not failure-eligible, so nothing can make it terminal", () => {
    assert.equal(
      claim.claimCapFailureEligible(row({ claim_count: 3 }), NOW),
      false,
      "if this ever becomes true, the deadlock has been closed the other way and this file must be re-read",
    );
  });
});

describe("THE DEFECT — a capped fleet was claimable by nobody and failable by nothing", () => {
  it("a fleet at the cap is claimable again", () => {
    assert.equal(
      fleet.isClaimableFleetMission(row({ claim_count: 3 }), NOW),
      true,
      "the Edge still inherits the machine_queue cap, so this fleet can never be claimed or failed",
    );
    assert.equal(fleet.isClaimableFleetMission(row({ claim_count: 99 }), NOW), true);
  });

  it("and a machine_queue mission at the cap is still refused — the cap is untouched", () => {
    const mq = row({ kind: "machine_queue", claim_count: 3 });
    assert.equal(claim.isClaimableByMachine(mq, NOW), false);
    assert.equal(claim.isClaimableByMachine({ ...mq, claim_count: 2 }, NOW), true);
    assert.equal(claim.claimCapFailureEligible(mq, NOW), true, "and it can still be made terminal");
  });
});

describe("every other lease rule is still shared, not forked", () => {
  const cases = [
    ["a live lease is held by its holder", { lease_holder: "claimdig:x", leased_at: new Date(NOW - 60_000).toISOString() }, false],
    ["an expired lease is reclaimable", { lease_holder: "claimdig:x", leased_at: new Date(NOW - 20 * 60_000).toISOString() }, true],
    ["a terminal fleet is not claimable", { status: "completed" }, false],
    ["a failed fleet is not claimable", { status: "failed" }, false],
    ["a non-cli fleet is not claimable", { source: "web" }, false],
  ];
  for (const [name, over, expected] of cases) {
    it(name, () => {
      assert.equal(fleet.isClaimableFleetMission(row(over), NOW), expected);
    });
  }

  it("a machine_queue row is never answered by the fleet predicate", () => {
    assert.equal(fleet.isClaimableFleetMission(row({ kind: "machine_queue" }), NOW), false);
  });

  it("the two predicates read ONE lease rule, so they cannot drift apart", () => {
    const src = read("functions/_shared/claim.ts");
    assert.match(src, /export function leaseRulesAllowClaim/);
    const mq = src.slice(src.indexOf("export function isClaimableByMachine"));
    assert.match(
      mq.slice(0, 500),
      /leaseRulesAllowClaim\(/,
      "isClaimableByMachine has forked its own copy of the lease rules",
    );
    const fs = read("functions/_shared/fleet-streams.ts");
    assert.match(fs, /leaseRulesAllowClaim\(/);
    assert.doesNotMatch(
      fs.slice(fs.indexOf("export function isClaimableFleetMission")),
      /isClaimableByMachine\(/,
      "the fleet predicate is inheriting the machine_queue cap again",
    );
  });

  it("and fleets being unbounded is stated where the reader is, not left to be discovered", () => {
    const fs = read("functions/_shared/fleet-streams.ts");
    const block = fs.slice(fs.indexOf("Claimability for a fleet mission"), fs.indexOf("export function isClaimableFleetMission"));
    assert.match(block, /unbounded|not bounded|no cap/i, "the open decision is not named at the seam that owns it");
  });
});
