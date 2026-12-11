/**
 * A HIDDEN CARD DOES NOT SILENCE A SOCIAL WARNING.
 *
 * Audit F235 (wave 2, 2026-09-29). The two Social cards — "Reconnect
 * <network> — its access expired and posts cannot go out." and
 * "Social: <error>" — are deduped by `hasOpenApproval` on the QUESTION text,
 * and the read had no kind filter. `create_approval` lets a machine token
 * write any question with `kind: "operational"`, and Needs You filters
 * operational cards out as not founder-blocking. So one hidden card with the
 * deterministic reconnect text answered "already asked" on every tick, and
 * the founder was never told their LinkedIn token had died.
 *
 * A question-keyed dedupe now counts only a card the user can see — the kinds
 * `isFounderBlockingApproval` puts in Needs You. `kind` is NOT NULL with a
 * CHECK (20260813020000_approvals.sql), so the list is the whole visible set.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const mod = await import(pathToFileURL(join(SUPA, "functions/_shared/open-approval.ts")).href);
const judgment = await import(pathToFileURL(join(SUPA, "functions/_shared/judgment.ts")).href);

/** `.eq`, `.in`, `.limit` — the read `hasOpenApproval` makes, applied. */
function fakeSr(rows) {
  return {
    from() {
      const filters = [];
      const self = {
        select: () => self,
        eq: (col, val) => { filters.push((r) => String(r[col] ?? "") === String(val ?? "")); return self; },
        in: (col, arr) => { filters.push((r) => arr.map(String).includes(String(r[col] ?? ""))); return self; },
        limit: (n) => Promise.resolve({ data: rows.filter((r) => filters.every((f) => f(r))).slice(0, n), error: null }),
      };
      return self;
    },
  };
}

const RECONNECT = "Reconnect linkedin — its access expired and posts cannot go out.";
const card = (kind) => ({ id: `a-${kind}`, workspace_id: "w1", question: RECONNECT, answered: false, kind });

describe("the Social question-keyed dedupe", () => {
  it("control: an open card the user can see is 'already asked'", async () => {
    const a = await mod.hasOpenApproval(fakeSr([card("judgment")]), "w1", { question: RECONNECT });
    assert.deepEqual(a, { open: true, measured: true });
  });

  it("a hidden operational card with the same text does not satisfy it", async () => {
    const hidden = card("operational");
    assert.equal(judgment.isFounderBlockingApproval(hidden), false, "HARNESS: the card must be one Needs You hides");
    const a = await mod.hasOpenApproval(fakeSr([hidden]), "w1", { question: RECONNECT });
    assert.equal(a.open, false, "a card Needs You never shows cannot stand in for their warning");
    assert.equal(a.measured, true);
  });
});
