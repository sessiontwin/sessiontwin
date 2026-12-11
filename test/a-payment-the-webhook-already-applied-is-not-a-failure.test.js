/**
 * A PAYMENT THE WEBHOOK ALREADY APPLIED IS NOT A FAILURE (audit F102).
 *
 * Stripe fires `checkout.session.completed` at the webhook while it redirects
 * the browser to /billing-success. The webhook usually wins: it writes the
 * redemption row and moves the plan to pro. The page then posts
 * `confirm_checkout` for the same session, the plane answers 409
 * `session_already_redeemed` (correctly — a session moves a plan once), and
 * the page told the customer who had just paid "Could not confirm yet" with
 * the raw error under it, over a workspace already on Pro.
 *
 * The server's 409 is not changed here: `a-payment-is-redeemed-once` pins it,
 * and a cancelled customer's bookmarked success page must stay refused. What
 * changes is the page's reading of it — on that one reason it re-reads the
 * plan, and only a plan that IS pro is reported as Pro.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A client whose `billing` answers the way supabase-os-client throws on a non-2xx. */
function stubClient({ confirm, plan }) {
  const calls = [];
  return {
    calls,
    functions: {
      async invoke(name, body) {
        calls.push({ name, action: body.action });
        if (body.action === "confirm_checkout") {
          if (confirm.status >= 400) {
            const err = new Error(confirm.body.error);
            err.response = { data: confirm.body, status: confirm.status };
            throw err;
          }
          return confirm.body;
        }
        if (body.action === "status") return { ok: true, plan };
        throw new Error(`unexpected ${name} ${body.action}`);
      },
    },
  };
}

const ALREADY = {
  status: 409,
  body: { ok: false, error: "session already redeemed", reason: "session_already_redeemed", plan_changed: false },
};

describe("/billing-success after the webhook applied the session", () => {
  it("reads the 409 session_already_redeemed over a pro plan as Pro, not a failure", async () => {
    const { confirmCheckout } = await import("../src/lib/os-api.js");
    assert.equal(typeof confirmCheckout, "function", "os-api.js exports no confirmCheckout");
    const client = stubClient({ confirm: ALREADY, plan: "pro" });
    const out = await confirmCheckout(client, "ws-1", "cs_1");
    assert.deepEqual(out, { alreadyRedeemed: true });
    assert.deepEqual(client.calls.map((c) => c.action), ["confirm_checkout", "status"]);
  });

  it("a redeemed session over a plan that is NOT pro stays a failure (the cancelled customer)", async () => {
    const { confirmCheckout } = await import("../src/lib/os-api.js");
    const client = stubClient({ confirm: ALREADY, plan: "free" });
    await assert.rejects(() => confirmCheckout(client, "ws-1", "cs_1"), /session already redeemed/);
  });

  it("any other refusal is still a failure and does not re-read the plan", async () => {
    const { confirmCheckout } = await import("../src/lib/os-api.js");
    const client = stubClient({
      confirm: { status: 402, body: { ok: false, error: "payment not completed yet" } },
      plan: "pro",
    });
    await assert.rejects(() => confirmCheckout(client, "ws-1", "cs_1"), /payment not completed yet/);
    assert.deepEqual(client.calls.map((c) => c.action), ["confirm_checkout"]);
  });

  it("a fresh confirm is Pro without a second read", async () => {
    const { confirmCheckout } = await import("../src/lib/os-api.js");
    const client = stubClient({ confirm: { status: 200, body: { ok: true, plan: "pro" } }, plan: "pro" });
    assert.deepEqual(await confirmCheckout(client, "ws-1", "cs_1"), { alreadyRedeemed: false });
  });

  it("the page confirms through confirmCheckout, not a bare invoke", () => {
    const src = blankComments(readFileSync(join(ROOT, "src/pages/BillingSuccess.jsx"), "utf8"));
    assert.match(src, /await confirmCheckout\(client, workspaceId, sessionId\)/);
    assert.doesNotMatch(src, /action:\s*"confirm_checkout"/,
      "BillingSuccess posts confirm_checkout itself again — a 409 after the webhook reads as a failure");
  });
});
