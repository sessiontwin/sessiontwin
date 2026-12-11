/**
 * DOES THE MODEL'S PROSE REACH MISSION DETAIL STILL MARKED AS THE MODEL'S?
 *
 * morning/lib/session-learnings.js transcriptProseSteps posts the model's own
 * sentences as steps of `kind: "assistant"`, and the SPA
 * (MissionProgressRow.jsx stepNarrative) labels a step as the model's words
 * only by that kind. The plane's closed vocabulary (`_shared/step-kind.ts`)
 * did not list it, so report stored `note`, and the payload's
 * `source: "transcript"` is overwritten with `source: "cli"` — nothing stored
 * said the row was model prose, and "All tests pass" read as a timeline fact.
 *
 * Runs the REAL report (claim, steps) and workspace (mission_detail) handlers.
 * Prints one JSON object and exits 0. A throw is a HARNESS failure.
 *
 *   deno run -A test/harness/supabase-plane/model-prose-step-kind-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedRepository, seedMission, dump } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...a) => { throw new Error(`model-prose-step-kind-probe: unexpected fetch ${a[0]}`); };

const H = new Map();
const realServe = Deno.serve;
for (const name of ["report", "workspace"]) {
  let captured = null;
  Deno.serve = (h) => { captured = h; return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=model-prose-step-kind-probe");
  if (!captured) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured);
}
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const call = async (fn, body, bearer) => {
  const r = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  }));
  return { status: r.status, body: await r.json().catch(() => null) };
};

resetSupabaseFake();
const OWNER = "founder@example.com";
const CLI = "stwin_model_prose_step_kind_probe";
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
seedRepository(ws.id, "acme/billing");
const m = seedMission(ws.id, {});
const claim = await call("report", { action: "claim", mission_id: m.id, machine_id: "mac", repo: "acme/billing", tools: ["cli://claude-code"] }, CLI);
/* The row shape transcriptProseSteps emits, beside an ordinary note. */
const steps = await call("report", {
  action: "steps",
  mission_id: m.id,
  claim_token: claim.body?.claim_token,
  steps: [
    { kind: "assistant", title: "All tests pass", detail: "All tests pass. I ran the suite twice.", payload: { source: "transcript", index: 0 } },
    { kind: "note", title: "ran npm test", detail: "" },
  ],
}, CLI);
const detail = await call("workspace", { action: "mission_detail", mission_id: m.id }, OWNER);

console.log(JSON.stringify({
  claimStatus: claim.status,
  stepsStatus: steps.status,
  stored: dump("mission_steps").filter((r) => r.mission_id === m.id).map((r) => ({ kind: r.kind, title: r.title })),
  detailStatus: detail.status,
  detailSteps: (detail.body?.steps || []).map((r) => ({ kind: r.kind, title: r.title })),
}));
