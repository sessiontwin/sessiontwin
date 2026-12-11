/**
 * A TEAMMATE DOES NOT DECIDE FOR THE FOUNDER, AND APPROVING THE MONEY CARD
 * DOES ONE HONEST THING.
 *
 * docs/open/DECISIONS-2026-09-06.md #8, measured on the real handlers before
 * the fix (2026-09-17):
 *
 *   · `answer/index.ts` admitted every `member_emails` entry and every
 *     machine mode — `grep -n requireOwner answer/index.ts` returned nothing.
 *     A member's answer was written `answered_by: "human"` and
 *     `twin-edge.ts:precedent` folded it into the pattern the Twin offers to
 *     auto-answer from. Raising a question was owner-only; answering it was
 *     not.
 *   · The runs-exhausted payment card (`advance`, pattern
 *     BILLING_EXHAUSTED_PATTERN): `answer` acted only on
 *     `kind === "operational" && mission_id`, so Approve flipped
 *     `answered = true` and changed nothing, and `advance`'s dedupe read
 *     (`.eq("answered", false)`) then wrote a fresh identical card on the next
 *     tick — one every five minutes for as long as the plan stayed free. The
 *     only button on the money refusal could not succeed, and pressing it
 *     started the flood.
 *
 * WHAT IS ASSERTED, AND ON WHAT. Every assertion below is on the STATUS AND
 * BODY the deployed handlers returned and the ROWS they left, driven through
 * `test/harness/supabase-plane/answer-probe.mjs`. No assertion here reads
 * handler source to decide whether a gate works.
 *
 * TWO MUTATIONS, both executed 2026-09-17, both red here and green everywhere
 * else:
 *   · delete the `isWorkspaceOwner` refusal in answer/index.ts — the member
 *     answers 200 and the row reads `answered_by: "human"`;
 *   · restore `.eq("answered", false)` on advance's billing dedupe read — two
 *     ticks after one Approve there are two cards.
 *
 * DIRECTION: nothing here widens anything. A principal is denied, a grant is
 * held, or a write that used to repeat is shown to happen once.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { answerProbeResults } from "./lib/answer-probe.mjs";

const { denoAvailable, results } = answerProbeResults();

describe("the probe ran", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(
      denoAvailable,
      "deno is not installed — every assertion below is NOT_MEASURED, not passing. "
      + "CI installs it via denoland/setup-deno in the supabase-unit job.",
    );
  });
});

describe("answer — the founder's door, by principal", () => {
  const p = () => results.principals;

  it("a member's browser session is refused 403 owner_only, and the row stays unanswered", () => {
    assert.equal(p().member.status, 403);
    assert.equal(p().member.body.reason, "owner_only");
    assert.match(p().member.body.error, /owner only — members cannot answer/);
    assert.equal(p().member.rowAfter.answered, false, "the member's answer was written anyway");
  });

  it("and is refused before the body is read — no approval_id is still 403, never 400", () => {
    assert.equal(p().memberNoBody.status, 403, "a 400 means the member was already inside the handler");
    assert.equal(p().memberNoBody.body.reason, "owner_only");
    // Control: the owner with the same empty body reaches validation.
    assert.equal(p().ownerNoBody.status, 400);
  });

  it("the workspace CLI token is refused by name — a worker reads answers, never gives them", () => {
    assert.equal(p().cliToken.status, 403);
    assert.equal(p().cliToken.body.reason, "cli_token_cannot_answer");
    assert.match(p().cliToken.body.do, /mission:answer/, "the refusal names the way a machine may answer");
    assert.equal(p().cliToken.rowAfter.answered, false);
  });

  it("a service token without mission:answer is refused scope_not_granted", () => {
    assert.equal(p().serviceTokenWithoutScope.status, 403);
    assert.equal(p().serviceTokenWithoutScope.body.reason, "scope_not_granted");
    assert.equal(p().serviceTokenWithoutScope.rowAfter.answered, false);
  });

  it("a service token WITH mission:answer answers, and the row does not call it their judgement", () => {
    const r = p().serviceTokenWithScope;
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.rowAfter.answered, true);
    assert.equal(r.rowAfter.answered_by, null, "a machine answer must not read as human — twin-edge folds only 'human'");
    assert.equal(r.rowAfter.answered_by_email, null);
  });

  it("CONTROL — the owner answers, and only their row reads answered_by: human", () => {
    const r = p().owner;
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.rowAfter.answered_by, "human");
    assert.equal(r.rowAfter.answered_by_email, "founder@example.com");
    assert.equal(r.body.answered_by, "human", "the response reports what the ledger holds");
  });
});

describe("the runs-exhausted payment card — Approve records, raises nothing, names the door", () => {
  const pay = () => results.payment;

  it("Approve is recorded as theirs", () => {
    assert.equal(pay().approve.status, 200, JSON.stringify(pay().approve.body));
    assert.equal(pay().approve.rowAfter.answered, true);
    assert.equal(pay().approve.rowAfter.answered_by, "human");
  });

  it("and says in the same breath that no limit moved — measured off the workspace row", () => {
    const b = pay().approve.body.billing;
    assert.ok(b, "the payment card's answer carries no `billing` block");
    assert.equal(b.limit_raised, false);
    assert.equal(pay().approve.planAfter, "free", "the plan changed from an approval row — that is a Stripe decision, not this door's");
    assert.equal(pay().approve.runsLimitAfter, 3);
  });

  it("and names the one door that does raise it: billing create_checkout, Settings → Plan", () => {
    const next = pay().approve.body.billing.next;
    assert.equal(next.function, "billing");
    assert.equal(next.action, "create_checkout");
    assert.match(next.do, /Settings → Plan/);
    assert.match(next.do, /Nothing here raises/);
  });

  it("Deny says the company stays stopped and will not be asked again this period", () => {
    assert.equal(pay().deny.status, 200);
    assert.equal(pay().deny.body.billing.limit_raised, false);
    assert.match(pay().deny.body.billing.next.do, /Left stopped/);
    assert.match(pay().deny.body.billing.next.do, /not ask this again this period/);
  });

  it("CONTROL — an ordinary judgment card carries no billing block", () => {
    assert.equal(pay().control.status, 200);
    assert.equal(pay().control.body.billing, undefined);
  });

  it("the Twin never learns a payment answer as precedent (unchanged, now proved on the real door)", () => {
    assert.equal(pay().approve.body.twin.will_answer_next_time, false);
    assert.match(pay().approve.body.twin.reason, /payment is irreversible/);
  });
});

describe("the flood — one Approve, three ticks, one card", () => {
  const f = () => results.flood.oneAnswer;

  it("HARNESS — the first tick actually hit the wall and raised the card", () => {
    assert.equal(f().tick1.status, 200);
    assert.ok(Array.isArray(f().tick1.escalated) && f().tick1.escalated.some((e) => e.reason === "runs_exhausted"),
      "advance did not escalate runs_exhausted — the fixture never ran out, so nothing below is measured");
    assert.equal(f().cardsAfterTick1, 1);
    assert.equal(f().answered.status, 200, `the owner's Approve was refused: ${f().answered.reason}`);
  });

  it("after Approve, two more ticks write NO new card", () => {
    assert.equal(f().tick2.status, 200);
    assert.equal(f().tick3.status, 200);
    assert.equal(f().cardsAfterThreeTicks, 1,
      "a fresh identical card was written after the user answered — the flood decision #8 measured");
    assert.equal(f().answeredCards, 1);
    assert.equal(f().unansweredCards, 0);
  });

  it("a card answered LAST period is not this period's answer — the company that ran out again is told once", () => {
    const n = results.flood.newPeriod;
    assert.equal(n.status, 200);
    assert.equal(n.cards, 2, "the old answered card plus exactly one new one");
    assert.equal(n.unanswered, 1);
  });

  it("an UNANSWERED card from any time still holds the tick back (unchanged)", () => {
    assert.equal(results.flood.openCardHolds.cards, 1);
  });
});
