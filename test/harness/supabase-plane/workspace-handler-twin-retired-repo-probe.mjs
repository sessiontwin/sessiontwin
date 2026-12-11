/**
 * DOES A RETIRED REPOSITORY STAY IN THE TWIN'S PRODUCT LIST?
 *
 * `retire_repo` answers "retired … unrouted" and `list_repos` stops showing
 * the row, but the Twin's FOLD read `repositories` with no status filter and
 * no order. So the snapshot's `product.repositories` — what TwinView renders
 * under "Product · N repositories" and what every worker brief's context pack
 * carries — still named the retired repository, and past the fold's 40-row
 * cap an unordered read let retired rows crowd live ones out (audit F154).
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted,
 * the same way `workspace-handler-admit-past-declined-probe.mjs` beside it is.
 *
 * Two scenarios:
 *
 *   retired — acme/app and smoke-live/old registered; smoke-live/old retired
 *     through the real `retire_repo`; one advance tick.
 *   crowded — TWIN_FOLD_CAPS.repositories retired rows registered BEFORE one
 *     active repository; one advance tick.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-twin-retired-repo-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedRepository, dump } from "./supabase-fake.js";
import { TWIN_FOLD_CAPS } from "../../../supabase/functions/_shared/twin-fold.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`twin-retired-repo-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=twin-retired-repo-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";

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

const twinRepos = (wsId) => {
  const snaps = dump("twin_snapshots").filter((s) => s.workspace_id === wsId);
  const last = snaps[snaps.length - 1];
  return (last?.state?.product?.repositories || []).map((r) => r.full_name);
};

const out = { cap: TWIN_FOLD_CAPS.repositories };

{
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER] });
  seedRepository(ws.id, "acme/app");
  seedRepository(ws.id, "smoke-live/old");
  const retired = await call({ action: "retire_repo", workspace_id: ws.id, full_name: "smoke-live/old" });
  const adv = await call({ action: "advance", workspace_id: ws.id });
  const listed = await call({ action: "list_repos", workspace_id: ws.id });
  out.retired = {
    retire_status: retired.status,
    retired: retired.body?.retired ?? null,
    advance_status: adv.status,
    twin_error: adv.body?.twin?.error ?? null,
    active_list: (listed.body?.repositories || []).map((r) => r.full_name).sort(),
    twin_product_repositories: twinRepos(ws.id).sort(),
  };
}

{
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER] });
  const t0 = Date.now() - 24 * 60 * 60 * 1000;
  for (let i = 0; i < TWIN_FOLD_CAPS.repositories; i++) {
    const at = new Date(t0 + i * 60_000).toISOString();
    seedRepository(ws.id, `old/r-${i}`, { status: "retired", created_at: at, updated_at: at });
  }
  seedRepository(ws.id, "acme/live");
  const adv = await call({ action: "advance", workspace_id: ws.id });
  out.crowded = {
    advance_status: adv.status,
    twin_error: adv.body?.twin?.error ?? null,
    twin_product_repositories: twinRepos(ws.id).sort(),
  };
}

console.log(JSON.stringify(out));
