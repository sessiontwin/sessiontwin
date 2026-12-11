/**
 * THE MONEY PATH WALKS FROM AN INVITE TO A PAID FOURTH RUN.
 *
 * invite → their company → three free runs → the 402 → Checkout → a signed
 * `checkout.session.completed` → plan = pro → the same fourth run, allowed.
 *
 * Each step had a test of its own. None handed its output to the next one:
 * `billing-fails-closed-and-a-stripe-event-lands-once` delivers an event for a
 * seeded workspace, the run-cap probes seed the plan they cap, and nothing
 * proved that the checkout `billing` creates carries the workspace the webhook
 * will later resolve, or that the run refused before payment is the run
 * allowed after it. This file runs the whole chain once through the three
 * handlers that ship (`money-path-walk-probe.mjs`, Deno, unmodified handlers,
 * fake Stripe, no network) and asserts every step by name, so a break shows
 * up as the step that broke.
 *
 * MEASURED 2026-10-07 — the walk completes. Every step below held on the first
 * run. One sentence on the way was wrong: the 402 a FREE customer got on them
 * fourth run carried `blocked.do: "Founder plan should be unlimited — check
 * workspaces.plan"` — an operator's note about a database column, addressed to
 * a customer whose plan is correctly capped — and no machine `reason`. Fixed
 * the same day (`runCapRemedy`, `_shared/plan-limits.ts`) and now asserted in
 * section 2 below.
 *
 * What this does NOT prove: that Stripe has been pointed at the webhook on the
 * live plane, or that a real card moves. The Stripe here is a fake shaped like
 * the four reads and one write the handlers make.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "money-path-walk-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, never "the path is shut".
    throw err;
  }
}

describe("the walk ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(r && typeof r === "object", "the probe printed no result");
  });

  it("no request left the machine except to the fake Stripe and the 404ing GitHub", () => {
    assert.deepEqual(r.network.unexpected, []);
  });
});

describe("1. invite → their company", () => {
  it("before the invite the gate is shut and no company is opened", () => {
    assert.equal(r.before_invite.status, 403, JSON.stringify(r.before_invite));
    assert.equal(r.before_invite.invite_required, true);
    assert.equal(r.before_invite.workspaces_after, 2, "a company was opened for an address nobody invited");
  });

  it("the admin's invite writes one open invite for them", () => {
    assert.equal(r.invite.status, 200, JSON.stringify(r.invite));
    assert.equal(r.invite.created, true);
    assert.deepEqual(r.invite.invite_rows.map((x) => [x.email, x.created_by]),
      [["first-customer@example.org", "admin-founder@example.com"]]);
  });

  it("them first sign-in opens a company the user owns, on the free plan, with three started runs", () => {
    assert.equal(r.workspace.status, 200, JSON.stringify(r.workspace));
    assert.ok(r.workspace.id, "no workspace id came back");
    assert.notEqual(r.workspace.id, r.admin_workspace_id, "the user landed in the admin's company");
    assert.equal(r.workspace.owner_email, "first-customer@example.org");
    assert.equal(r.workspace.plan, "free");
    assert.equal(r.workspace.runs_limit, 3);
    assert.equal(r.workspace.invite_consumed, true, "the invite stayed open after it opened a company");
  });

  it("and the user can register the repository the runs go to", () => {
    assert.equal(r.register_repo.status, 200, JSON.stringify(r.register_repo));
  });
});

describe("2. three free runs, then the 402", () => {
  it("runs one to three are queued and the allowance counts down 2, 1, 0", () => {
    assert.equal(r.free_runs.length, 3);
    r.free_runs.forEach((run, i) => {
      assert.equal(run.status, 200, `run ${i + 1}: ${JSON.stringify(run)}`);
      assert.equal(run.queued, true);
      assert.equal(run.plan, "free");
      assert.equal(run.usage.used, i + 1);
      assert.equal(run.usage.limit, 3);
      assert.equal(run.usage.remaining, 2 - i);
    });
  });

  it("the fourth is refused with 402, names their plan, and offers the upgrade", () => {
    assert.equal(r.fourth_refused.status, 402, JSON.stringify(r.fourth_refused));
    assert.equal(r.fourth_refused.upgrade, true);
    assert.equal(r.fourth_refused.error, "Started-run limit reached on the free plan");
  });

  /* §38 on the money path. Until 2026-10-07 this 402 carried
   * `blocked.do: "Founder plan should be unlimited — check workspaces.plan"` —
   * an operator's note about a database column, addressed to a customer whose
   * plan is correctly capped. Their remedy is the upgrade (or the month turning),
   * and the founder-plan diagnostic belongs only on a founder-plan refusal
   * (`runCapRemedy` in `_shared/plan-limits.ts`). */
  it("the 402's remedy is theirs: upgrade in Settings → Plan, or wait for the month to turn", () => {
    const b = r.fourth_refused.blocked;
    assert.ok(b && typeof b.do === "string", JSON.stringify(r.fourth_refused));
    assert.doesNotMatch(b.do, /Founder plan|workspaces\.plan/,
      "a free customer at their cap was handed the founder-plan database diagnostic");
    assert.match(b.do, /Upgrade to Pro in Settings → Plan/);
    assert.match(b.do, /Pro has no started-run cap/);
    assert.match(b.do, /reset when the month turns \(UTC\)/);
    assert.equal(r.fourth_refused.reason, "run_cap_reached", "the 402 carries no machine reason");
  });

  it("and the refused run spent nothing and wrote nothing", () => {
    assert.equal(r.fourth_refused.missions_after, 3, "a mission was written for a refused run");
    assert.equal(r.fourth_refused.runs_used_after, 3, "the refused run was counted");
  });

  it("the bill agrees while the user is capped", () => {
    assert.equal(r.billing_before.status, 200, JSON.stringify(r.billing_before));
    assert.equal(r.billing_before.plan, "free");
    assert.equal(r.billing_before.usage.remaining, 0);
    assert.equal(r.billing_before.stripe_configured, true);
    assert.equal(r.billing_before.mode, "checkout_session");
  });
});

describe("3. checkout → signed webhook → pro", () => {
  it("Subscribe creates a Checkout session and hands back its URL", () => {
    assert.equal(r.checkout.status, 200, JSON.stringify(r.checkout));
    assert.equal(r.checkout.ok, true);
    assert.match(String(r.checkout.checkout_url), /^https:\/\/checkout\.stripe\.com\//);
    assert.equal(r.checkout.plan_after, "free", "creating a checkout moved the plan before anyone paid");
  });

  it("Stripe is told THEIR company, in every place the webhook will look, and the configured price", () => {
    const s = r.checkout.stripe_received;
    assert.ok(s, "Stripe never received the checkout");
    assert.equal(s.mode, "subscription");
    assert.deepEqual(s.price_ids, ["price_moneywalk0001"]);
    assert.equal(s.metadata_workspace_id, r.workspace.id);
    assert.equal(s.client_reference_id, r.workspace.id);
    assert.equal(s.subscription_metadata_workspace_id, r.workspace.id);
  });

  it("the signed checkout.session.completed is verified, re-read, and applied to their company", () => {
    const w = r.webhook;
    assert.ok(w, "no webhook was delivered");
    assert.equal(w.status, 200, JSON.stringify(w));
    assert.equal(w.verified, true);
    assert.equal(w.processed, true);
    assert.equal(w.reason, "checkout_paid");
    assert.equal(w.resolved_by, "session");
    assert.equal(w.previous_plan, "free");
    assert.equal(w.plan, "pro");
    assert.equal(w.plan_changed, true);
    assert.deepEqual(w.verified_purchase, { amount_total: 4900, currency: "usd", mode: "subscription", price_id: "price_moneywalk0001" });
    assert.ok(r.network.stripe.includes("GET /checkout/sessions/cs_test_moneywalk_1"),
      "the plan moved on the event's own word, without re-reading the session from Stripe");
  });

  it("their row is pro with the Stripe ids, one redemption and one applied event — and nobody else moved", () => {
    const a = r.after_webhook;
    assert.equal(a.plan, "pro");
    assert.equal(a.stripe_customer_id, "cus_moneywalk_1");
    assert.equal(a.stripe_subscription_id, "sub_moneywalk_1");
    assert.deepEqual(a.redemptions, [{ workspace_id: r.workspace.id, session_id: "cs_test_moneywalk_1", source: "stripe_webhook" }]);
    assert.deepEqual(a.stripe_events, [{ event_id: "evt_moneywalk_checkout_completed", workspace_id: r.workspace.id, resolution: "applied", plan: "pro" }]);
    assert.equal(a.bystander_plan, "free");
    assert.equal(a.admin_plan, "founder");
  });

  it("the bill says pro and unlimited", () => {
    assert.equal(r.billing_after.status, 200);
    assert.equal(r.billing_after.plan, "pro");
    assert.equal(r.billing_after.usage.unlimited, true);
    assert.equal(r.billing_after.usage.limit, null);
  });
});

describe("4. the run refused before payment is allowed after it", () => {
  it("the same start_machine_mission call now queues", () => {
    const f = r.fourth_after_upgrade;
    assert.equal(f.status, 200, JSON.stringify(f));
    assert.equal(f.queued, true);
    assert.equal(f.plan, "pro");
    assert.equal(f.usage.used, 4);
    assert.equal(f.usage.unlimited, true);
    assert.equal(f.missions_after, 4);
  });

  it("returning to /billing-success after the webhook, and Stripe's retry, move nothing twice", () => {
    const a = r.after_return;
    assert.equal(a.confirm.status, 409, JSON.stringify(a.confirm));
    assert.equal(a.confirm.reason, "session_already_redeemed");
    assert.equal(a.replay.status, 200, JSON.stringify(a.replay));
    assert.equal(a.replay.processed, false);
    assert.equal(a.replay.reason, "duplicate_event");
    assert.equal(a.redemptions_added, 0);
    assert.equal(a.stripe_events_added, 0);
    assert.equal(a.plan, "pro");
  });
});
