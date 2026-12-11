/**
 * CAN AN OWNER PULL SOMEBODY ELSE'S TEAMMATE INTO THEIR OWN COMPANY?
 *
 * Drives the REAL `workspace/index.ts` handler (Deno.serve intercepted, the way
 * `owner-gate-probe.mjs` beside it does) through `invite` against an address
 * that already belongs to a different company.
 *
 * Why it matters: a browser session lands on `workspacesForEmail(email)[0]` —
 * owned first, then membered by `created_at` ascending — and any other
 * `body.workspace_id` is 403. So writing a person into an OLDER company's
 * `member_emails` moves their session there, with no consent asked and no door
 * to leave by.
 *
 * Prints one JSON object and exits 0 when every call completed; a throw is a
 * HARNESS failure (exit 1), which the calling suite treats as NOT_MEASURED,
 * never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/invite-another-companys-person-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`invite-another-companys-person-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=invite-another-companys-person-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SITE_URL", "https://sessiontwin.example/login");

resetSupabaseFake();

const OWNER = "founder@example.com";
const TEAMMATE = "teammate@example.com";
const ATTACKER = "stranger@example.net";
const OTHER_OWNER = "other-owner@example.org";
const FRESH = "new-hire@example.org";

const probeCo = seedWorkspace({ name: "Probe Co", owner_email: OWNER, member_emails: [OWNER, TEAMMATE], plan: "founder" });
/* OLDER than Probe Co — the ordering that lets a membership win the landing. */
const strangerCo = seedWorkspace({
  name: "Stranger Co",
  owner_email: ATTACKER,
  member_emails: [ATTACKER],
  plan: "free",
  created_at: "2025-01-01T00:00:00.000Z",
});
seedWorkspace({
  name: "Other Co",
  owner_email: OTHER_OWNER,
  member_emails: [OTHER_OWNER],
  plan: "free",
  created_at: "2025-02-01T00:00:00.000Z",
});

/* The fake's getUser treats a bare-email bearer as that person's user_jwt. */
const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
};
const membersOf = (id) =>
  (dump("workspaces").find((w) => w.id === id)?.member_emails || []).map((e) => String(e).toLowerCase());

const before = await call({ action: "get" }, TEAMMATE);
const captureTry = await call({ action: "invite", email: TEAMMATE }, ATTACKER);
const after = await call({ action: "get" }, TEAMMATE);
const realCompany = await call({ action: "get", workspace_id: probeCo.id }, TEAMMATE);
const ownerTry = await call({ action: "invite", email: OTHER_OWNER }, ATTACKER);
/* CONTROLS — without them a handler that refused every invite would pass. */
const fresh = await call({ action: "invite", email: FRESH }, ATTACKER);
const reinvite = await call({ action: "invite", email: TEAMMATE }, OWNER);
globalThis.fetch = realFetch;

const pick = (r) => ({
  status: r.status,
  error: r.body?.error ?? null,
  reason: r.body?.reason ?? null,
  already_member: r.body?.already_member ?? null,
});

console.log(JSON.stringify({
  teammateBefore: before.body?.workspace?.name ?? null,
  captureTry: pick(captureTry),
  teammateAfter: after.body?.workspace?.name ?? null,
  teammateReadsHerRealCompany: pick(realCompany),
  strangerCoHoldsTeammate: membersOf(strangerCo.id).includes(TEAMMATE),
  ownerTry: pick(ownerTry),
  strangerCoHoldsOtherOwner: membersOf(strangerCo.id).includes(OTHER_OWNER),
  fresh: pick(fresh),
  strangerCoHoldsFresh: membersOf(strangerCo.id).includes(FRESH),
  reinvite: pick(reinvite),
  probeCoMembers: membersOf(probeCo.id),
}));
