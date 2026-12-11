/**
 * DOES A FOLLOW-UP THE USER APPROVED STILL GET ADMITTED AFTER THE USER HAS DECLINED
 * TWIN_ADMIT_CAP EARLIER ONES?
 *
 * The Twin's ADMIT step reads answered `twin-subscription` cards whose
 * `objective_id` is still null, oldest answer first, `.limit(TWIN_ADMIT_CAP)`.
 * A card the user answered "deny" (or one a machine credential answered,
 * `answered_by` null) is refused by `admissionFor` and nothing ever links it
 * to an objective — so if the READ lets it in, it stays in that window on
 * every tick for ever, and once TWIN_ADMIT_CAP of them exist every card the user
 * approves afterwards is never read, never becomes an objective, never runs,
 * while `advance` answers 200.
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted,
 * the same way `workspace-handler-advance-approvals-probe.mjs` beside it is.
 * No network, no database — `deno.json` in this directory remaps the
 * supabase-js specifier onto `supabase-fake.js`.
 *
 * Three scenarios, each three advance ticks, each with ONE approved card
 * answered AFTER the noise:
 *
 *   control — TWIN_ADMIT_CAP - 1 declined cards. The approved one fits in the
 *     window on any version of the read; proves the fixture can admit at all.
 *   denied  — TWIN_ADMIT_CAP declined cards (answer "deny", answered_by human).
 *   machine — TWIN_ADMIT_CAP machine-answered cards (answer "approve",
 *     answered_by null — what answer/index.ts writes for a service token).
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-admit-past-declined-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedAgent, seedApproval, seedRepository, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`admit-past-declined-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=admit-past-declined-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/** Bound to the handler's own constant, so moving the cap moves the fixture. */
const SRC = await Deno.readTextFile(new URL("functions/workspace/index.ts", ROOT));
const CAP = Number(SRC.match(/const TWIN_ADMIT_CAP = (\d+);/)?.[1] ?? NaN);
if (!Number.isFinite(CAP) || CAP < 1) throw new Error(`could not read TWIN_ADMIT_CAP (got ${CAP})`);

const OWNER = "founder@example.com";
const DAY = 24 * 60 * 60 * 1000;

const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
};

const proposal = (subject, title, goal) => ({
  kind: "department_subscription",
  department_id: "content",
  on_delta: "product_changed",
  subject_id: subject,
  title,
  goal,
});

async function scenario(noiseCount, noise) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedAgent(ws.id, { display_name: "Writer", department_id: "content" });
  seedRepository(ws.id, "acme/app");
  const t0 = Date.now() - 30 * DAY;
  for (let i = 0; i < noiseCount; i++) {
    seedApproval(ws.id, {
      pattern: `twin-subscription:product_changed:content:old-${i}`,
      raised_by: "twin-subscription",
      kind: "judgment",
      options: ["approve", "deny"],
      answered: true,
      answered_at: new Date(t0 + i * 60_000).toISOString(),
      proposal: proposal(`old-${i}`, "old", "old"),
      ...noise,
    });
  }
  const approved = seedApproval(ws.id, {
    pattern: "twin-subscription:product_changed:content:new",
    raised_by: "twin-subscription",
    kind: "judgment",
    options: ["approve", "deny"],
    answered: true,
    answer: "approve",
    answered_by: "human",
    answered_at: new Date().toISOString(),
    proposal: proposal("new", "Write up the new release", "Document the new release"),
  });
  const ticks = [];
  for (let i = 0; i < 3; i++) {
    const t = await call({ action: "advance", workspace_id: ws.id });
    ticks.push({
      status: t.status,
      admitted: (t.body?.twin?.admitted || []).map((a) => a.approval_id),
      refused: (t.body?.twin?.admit_refused || []).map((r) => r.reason),
      admit_error: t.body?.twin?.admit_error ?? null,
    });
  }
  const approvals = dump("approvals");
  return {
    noise: noiseCount,
    ticks,
    approved_id: approved.id,
    approved_objective_id: approvals.find((a) => a.id === approved.id)?.objective_id ?? null,
    noise_linked: approvals.filter((a) => a.id !== approved.id && a.objective_id).length,
    objectives: dump("objectives").length,
  };
}

const out = {
  cap: CAP,
  control: await scenario(CAP - 1, { answer: "deny", answered_by: "human" }),
  denied: await scenario(CAP, { answer: "deny", answered_by: "human" }),
  machine: await scenario(CAP, { answer: "approve", answered_by: null }),
};
console.log(JSON.stringify(out));
