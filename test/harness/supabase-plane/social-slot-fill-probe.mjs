/**
 * A POST AN EMPLOYEE PUT INTO THEIR HOUR — driven through the REAL
 * `workspace/index.ts` (`Deno.serve` intercepted, the way every probe beside
 * this one works): a machine carrying `social:fill_slot` fills the next fixed
 * hour, the hour arrives, and the clock (`social_publish_due`) decides.
 *
 * Audit F46: a service token has no user, so the post was written with
 * `created_by: null` and `decidePublish` blocked it for ever as "not scheduled
 * by a person". CTO decision: a slot the founder created is their standing
 * instruction, so the post is attributed to whoever created that slot; a slot
 * with no human creator behind it leaves the post blocked.
 *
 *   · founder_slot — slots created by the founder (`created_by` set)
 *   · no_person    — the same slots with no creator on record
 *
 * Prints one JSON object and exits 0 when every call completed; a throw is a
 * HARNESS failure (exit 1), which the calling suite treats as NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/social-slot-fill-probe.mjs
 */
import { dump, resetSupabaseFake, seedAgent, seedTenantRow, seedWorkspace } from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { SOCIAL_DEPARTMENT_ID } from "../../../supabase/functions/_shared/social-lead-edge.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const publishes = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.includes("ayrshare")) throw new Error(`social-slot-fill-probe: unexpected real fetch — ${u}`);
  publishes.push(u);
  return new Response(
    JSON.stringify({ postIds: [{ id: `x-${publishes.length}`, postUrl: `https://example.test/x-${publishes.length}` }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=social-slot-fill-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SOCIAL_ACCOUNT_SECRET", "probe-only-secret");
Deno.env.set("AYRSHARE_API_KEY", "OPERATOR-DEPLOYMENT-KEY");

const OWNER = "founder@example.com";
const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed || {} };
};

async function fillAndTick(slotCreatedBy, tag) {
  resetSupabaseFake();
  publishes.length = 0;
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedAgent(ws.id, {
    display_name: "Sol", status: "active", hire_phase: "ready",
    outcome_owner: true, leads_department_id: SOCIAL_DEPARTMENT_ID,
  });
  seedTenantRow("social_account", ws.id, {
    network: "linkedin", status: "connected", token_ciphertext: "sealed", adapter: "ayrshare",
  });
  for (let weekday = 0; weekday < 7; weekday += 1) {
    seedTenantRow("social_slot", ws.id, {
      weekday, hour: 9, minute: 0, timezone: "UTC", networks: ["linkedin"], active: true,
      created_by: slotCreatedBy,
    });
  }
  const filler = `stsa_slot_fill_probe_${tag}`;
  seedTenantRow("service_tokens", ws.id, {
    token_hash: await hashServiceToken(filler), scopes: ["social:fill_slot"], expires_at: null,
  });
  const created = await call({
    action: "social_post_create", workspace_id: ws.id, use_next_slot: true,
    body: "written by the Social employee", networks: ["linkedin"], timezone: "UTC",
  }, filler);
  const row = dump("social_post")[0] || null;
  if (row) {
    // The hour arrives.
    seedTenantRow("social_post", ws.id, { ...row, scheduled_at: new Date(Date.now() - 60_000).toISOString() });
  }
  const clock = `stsa_slot_fill_clock_${tag}`;
  seedTenantRow("service_tokens", ws.id, {
    token_hash: await hashServiceToken(clock), scopes: ["integration:use"], expires_at: null,
  });
  const tick = await call({ action: "social_publish_due", workspace_id: ws.id }, clock);
  const post = dump("social_post")[0] || {};
  return {
    create_status: created.status,
    create_error: created.body.error ?? null,
    created_by: row ? (row.created_by ?? null) : "no-row",
    tick_status: tick.status,
    tick_results: tick.body.results ?? null,
    post_status: post.status ?? null,
    publishes: publishes.filter((u) => u.endsWith("/api/post")).length,
  };
}

const out = {
  founder_slot: await fillAndTick(`u-${OWNER}`, "a"),
  no_person: await fillAndTick(null, "b"),
};
console.log(JSON.stringify(out));
