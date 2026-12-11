/**
 * DOES `delete_workspace` REFUSE THE RIGHT PEOPLE, AND DELETE THE RIGHT
 * COMPANY? — driven through the REAL `workspace/index.ts` with `Deno.serve`
 * intercepted, the way every probe beside this one works.
 *
 * Two companies, each with one row in EVERY tenant table (TENANT_TABLES from
 * isolation-assert.ts — the list the tenant suite derives from the
 * migrations, so a table added tomorrow is seeded tomorrow). The founder of
 * the first deletes theirs; the second must not lose a row.
 *
 * WHAT THE FAKE PROVES AND WHAT IT DOES NOT. `supabase-fake.js` copies the
 * one cascade every tenant table declares (`on delete cascade` from
 * workspaces), so "every table is empty afterwards" here proves the HANDLER
 * counted, deleted the root, and measured — it does not prove PostgreSQL
 * cascades. That half is `supabase/test/db-matrices/workspace-deletion.sql`
 * against a real cluster. The gates, the confirm, the running-mission
 * refusal, the audit row and the other company's rows are proved here.
 *
 * Prints one JSON object; a throw is a HARNESS failure (exit 1), which the
 * calling suite must treat as NOT_MEASURED rather than as a pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-deletion-probe.mjs
 */
import {
  resetSupabaseFake, seedWorkspace, seedMission, seedTenantRow, dump, createClient,
  seedObject, dumpObjects,
} from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { TENANT_TABLES } from "../../../supabase/functions/_shared/isolation-assert.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`workspace-deletion-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=workspace-deletion-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
/* The plane's default (signup-gate.ts: unset reads as "1"). Set explicitly so
 * the second-call measurement below is the invite-only answer and not
 * whatever the machine running this happens to export. */
Deno.env.set("INVITE_ONLY", "1");

resetSupabaseFake();

const OWNER = "founder@example.com";
const MEMBER = "teammate@example.com";
const OTHER_OWNER = "other-founder@example.com";
const NAME = "Acme Robotics";
const RAW_CLI_TOKEN = "stwin_workspace_deletion_probe_0001";
const RAW_SERVICE_TOKEN = "stsa_workspace_deletion_probe_0001";

const sr = createClient();

const ws = seedWorkspace({
  name: NAME, owner_email: OWNER, member_emails: [OWNER, MEMBER], plan: "founder",
  cli_token_hash: await hashCliToken(RAW_CLI_TOKEN),
});
const other = seedWorkspace({ name: "Other Co", owner_email: OTHER_OWNER, member_emails: [OTHER_OWNER], plan: "founder" });
await sr.from("service_tokens").insert({
  workspace_id: ws.id, token_hash: await hashServiceToken(RAW_SERVICE_TOKEN), scopes: ["mission:enqueue"], expires_at: null,
});

/* One row per tenant table, per company. `service_tokens` already has one
 * for ws (above); every other table gets a minimal row. `missions` for ws is
 * the RUNNING one the 409 is measured on. */
for (const table of TENANT_TABLES) {
  if (table === "missions") {
    seedMission(ws.id, { status: "running", title: "still running" });
    seedMission(other.id, { status: "running", title: "other's work" });
    continue;
  }
  if (table === "service_tokens") {
    seedTenantRow(table, other.id, { token_hash: "x".repeat(64), scopes: [] });
    continue;
  }
  seedTenantRow(table, ws.id);
  seedTenantRow(table, other.id);
}

/* One uploaded file per company in the media bucket, keyed the way
 * storagePath() keys it — the deletion must take this company's and only it. */
seedObject("social-media", `${ws.id}/m-ws.jpg`);
seedObject("social-media", `${other.id}/m-other.jpg`);
const objectsFor = (id) => dumpObjects("social-media").filter((k) => k.startsWith(`${id}/`)).length;

const countFor = (id) => {
  const out = {};
  for (const table of TENANT_TABLES) {
    out[table] = dump(table).filter((r) => String(r.workspace_id) === String(id)).length;
  }
  return out;
};
const workspaceRows = () => dump("workspaces").length;

const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed || {} };
};

const results = { tables: [...TENANT_TABLES], seeded: { ws: countFor(ws.id), other: countFor(other.id) } };

/* Every refusal carries the CORRECT confirm, so the only thing being refused
 * is the principal or the state — never a typo. */
results.member = await call({ action: "delete_workspace", workspace_id: ws.id, confirm: NAME }, MEMBER);
results.serviceToken = await call({ action: "delete_workspace", workspace_id: ws.id, confirm: NAME }, RAW_SERVICE_TOKEN);
results.cliToken = await call({ action: "delete_workspace", workspace_id: ws.id, confirm: NAME }, RAW_CLI_TOKEN);
results.wrongConfirm = await call({ action: "delete_workspace", workspace_id: ws.id, confirm: "acme robotics" }, OWNER);
results.noConfirm = await call({ action: "delete_workspace", workspace_id: ws.id }, OWNER);
results.runningMission = await call({ action: "delete_workspace", workspace_id: ws.id, confirm: NAME }, OWNER);
results.afterRefusals = { ws: countFor(ws.id), other: countFor(other.id), workspaces: workspaceRows(), audits: dump("workspace_deletions").length, files: { ws: objectsFor(ws.id), other: objectsFor(other.id) } };

/* The other founder naming THIS company: the pre-dispatch tenant check. */
results.crossTenant = await call({ action: "delete_workspace", workspace_id: ws.id, confirm: NAME }, OTHER_OWNER);

/* Let the work finish, then delete. */
await sr.from("missions").update({ status: "completed", lease_holder: null, leased_at: null })
  .eq("workspace_id", ws.id);
results.success = await call({ action: "delete_workspace", workspace_id: ws.id, confirm: NAME }, OWNER);
results.afterSuccess = {
  ws: countFor(ws.id),
  other: countFor(other.id),
  workspaces: workspaceRows(),
  wsRowGone: !dump("workspaces").some((w) => w.id === ws.id),
  audits: dump("workspace_deletions").map((a) => ({ ...a })),
  files: { ws: objectsFor(ws.id), other: objectsFor(other.id) },
};

/* A second call from the same founder. The plane's rule for a session with
 * no workspace runs BEFORE dispatch: invite-only refuses them. Recorded as
 * measured, not as the 404 a reader might expect. */
results.secondCall = await call({ action: "delete_workspace", workspace_id: ws.id, confirm: NAME }, OWNER);
results.secondCallNoId = await call({ action: "delete_workspace", confirm: NAME }, OWNER);
results.afterSecondCall = { workspaces: workspaceRows(), audits: dump("workspace_deletions").length };

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));
