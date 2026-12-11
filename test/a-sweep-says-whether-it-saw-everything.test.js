/**
 * `complete: null`, FOREVER — a bound that was honest and permanently useless.
 *
 * `sweepRepoWebhooks` already answers the question a caller most needs: did
 * this run reach everything? Three values, and `null` means "nothing was left
 * unreached in what I was GIVEN, and nobody told me whether that was
 * everything." It is `null` rather than `true` on purpose — a sweep that probed
 * two of forty repositories must never read as a clean bill of health.
 *
 * The estate-wide cron in `sweepDueRepoWebhooks` says. It reads `scanCap + 1`
 * rows, notices the extra one, and passes `scanTruncated`, so its answer is
 * `true` or `false` and means something.
 *
 * The per-workspace action in `workspace/entry.js` did not. It read
 * `Repository.filter(…, 100)` and never observed whether a 101st row existed,
 * so it could not pass `scanTruncated`, so the parameter defaulted to `null`,
 * so `complete` came back `null` on every sweep that action has ever run —
 * including the overwhelmingly common case of a founder with four repositories,
 * where the true answer is `true` and the product had it in hand.
 *
 * That is the third costume of today's defect: the cap was real, the code was
 * honest about not knowing, and the not-knowing was manufactured by the read
 * one line above. One extra row is the entire cost of the answer.
 *
 * THE HANDLER IS DENO-ONLY, so this file proves the two halves separately:
 * the shape of the read, out of the source; and the consequence of saying or
 * not saying, by running the real `sweepRepoWebhooks`.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { sweepRepoWebhooks, WEBHOOK_SWEEP_SCAN_CAP } from "../base44/shared/github-webhook.js";

const ENTRY_SRC = readFileSync(new URL("../base44/functions/workspace/entry.js", import.meta.url), "utf8");
const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const ENTRY = code(ENTRY_SRC);

/** Just the body of the `sweep_repo_webhooks` action, so a Repository read in
 *  some other action cannot answer for this one. */
const SWEEP_ACTION = ENTRY.slice(
  ENTRY.indexOf('if (action === "sweep_repo_webhooks")'),
  ENTRY.indexOf('if (action === "list_repos")'),
);

describe("the per-workspace sweep reads one row more than it sweeps", () => {
  it("the action exists and this test is pointed at it", () => {
    assert.ok(SWEEP_ACTION.length > 200, "the sweep action moved — re-point this scan before trusting it");
  });

  it("it reads the cap PLUS ONE, sweeps the cap, and says which happened", () => {
    assert.match(SWEEP_ACTION, /scanCap \+ 1,/, "the read must ask for one row beyond the cap");
    assert.match(SWEEP_ACTION, /scanned\.length > scanCap/, "nothing observes the extra row");
    assert.match(SWEEP_ACTION, /scanned\.slice\(0, scanCap\)/, "the extra row must not be swept");
    assert.match(SWEEP_ACTION, /^\s*scanTruncated,$/m, "the answer must reach sweepRepoWebhooks");
  });

  it("NEGATIVE CONTROL — the scan rejects the read that shipped", () => {
    /* Otherwise every assertion above would also hold of a regex that matches
     * nothing in a file this size. */
    const shipped = `
      const repos = await sr.entities.Repository.filter(
        { workspace_id: ws.id, status: "active" },
        "-created_date",
        100,
      );
      const sweep = await sweepRepoWebhooks(sr, { repositories: repos });
    `;
    assert.equal(/scanCap \+ 1,/.test(shipped), false);
    assert.equal(/^\s*scanTruncated,$/m.test(shipped), false);
  });

  it("its cap is its own — a founder's estate is not every workspace on the clock", () => {
    /* `WEBHOOK_SWEEP_SCAN_CAP` is 200 and bounds the cron's scan across all
     * workspaces. Borrowing it here would tie one founder's own request to a
     * number that moves for reasons about the fleet. Named so the next reader
     * does not "fix" the divergence. */
    assert.equal(WEBHOOK_SWEEP_SCAN_CAP, 200);
    assert.match(SWEEP_ACTION, /const scanCap = 100;/);
    assert.equal(
      SWEEP_ACTION.includes("WEBHOOK_SWEEP_SCAN_CAP"), false,
      "the per-workspace sweep must not borrow the estate-wide scan cap",
    );
  });
});

/* ── and what saying it is worth ───────────────────────────────────────────── */

describe("what the sweep can conclude, once somebody tells it what it was handed", () => {
  /* A repository with a recorded hook, stale enough to be re-measured, on a
   * credential that resolves — i.e. eligible, and answerable. */
  const repo = (id) => ({
    id,
    workspace_id: "ws-1",
    full_name: `acme/${id}`,
    status: "active",
    webhook_hook_id: 1234,
    hook_present_on_github: "unknown",
    hook_presence_checked_at: null,
    connection_id: "conn-1",
  });

  const sr = {
    entities: {
      Repository: { update: async () => null },
      GitConnection: { update: async () => null },
    },
  };

  /** GitHub answers "the hook is there" for every repo, so nothing is unreached. */
  const fetchImpl = async () => new Response(JSON.stringify({ id: 1234, active: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

  const sweep = (opts) => sweepRepoWebhooks(sr, {
    repositories: [repo("a"), repo("b")],
    resolveConnection: async () => ({ connection: { id: "conn-1", workspace_id: "ws-1" }, token: "t" }),
    budget: 10,
    refreshScopes: false,
    fetchImpl,
    ...opts,
  });

  it("told the list was whole, a sweep that reached everything says COMPLETE", async () => {
    const out = await sweep({ scanTruncated: false });
    assert.equal(out.unreached, 0);
    assert.equal(out.scan_truncated, false);
    assert.equal(out.complete, true, "the answer the founder's estate was entitled to and never got");
  });

  it("told the list was cut short, the same sweep says NOT complete", async () => {
    const out = await sweep({ scanTruncated: true });
    assert.equal(out.unreached, 0, "the truncation must be the only reason it is incomplete");
    assert.equal(out.complete, false);
  });

  it("CONTROL — told nothing, it says UNKNOWN, which is what shipped for every run", async () => {
    const out = await sweep({});
    assert.equal(out.unreached, 0);
    assert.equal(out.scan_truncated, null);
    assert.equal(
      out.complete, null,
      "if this were not null the fix above would have been unnecessary",
    );
  });

  it("and `null` is never quietly upgraded — an unreached repo outranks the claim", async () => {
    /* The one direction that must not depend on the caller's honesty: a sweep
     * that ran out of budget is incomplete even when told the list was whole. */
    const out = await sweep({ scanTruncated: false, budget: 1 });
    assert.ok(out.unreached > 0, "the budget control did not leave anything unreached");
    assert.equal(out.complete, false);
  });
});
