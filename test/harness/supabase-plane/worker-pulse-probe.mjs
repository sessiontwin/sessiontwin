/**
 * THE WORKER PULSE IS THE FOUNDER'S, AND ONLY FOR THEIR OWN COMPANY — the real
 * `workspace/index.ts` `worker_pulse` action, driven through every principal
 * that could ask for it.
 *
 * Two companies with machines and credentials of their own, one empty one,
 * and every caller: each owner, a member, the company's service token, its
 * linked Mac's CLI token, a signed-in stranger, no bearer at all, and one
 * owner naming the other company's id. Plus one read fault, so an unread
 * table is seen to refuse rather than answer zero.
 *
 * A PROBE: prints one JSON object and exits 0 when every call completed; a
 * throw is a harness failure (exit 1), which the calling test reads as
 * NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/worker-pulse-probe.mjs
 *
 * Caller: supabase/test/the-worker-pulse-is-the-founders-and-only-for-their-company.test.mjs
 */
import { createClient, dump, resetSupabaseFake, seedTenantRow, seedWorkspace } from "./supabase-fake.js";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const handler = await loadWorkspaceHandler("worker-pulse-probe");
const call = workspaceCaller(handler);
const { setFaults } = faultableClient();

resetSupabaseFake();

const NOW = Date.now();
const ago = (s) => new Date(NOW - s * 1000).toISOString();
const ahead = (s) => new Date(NOW + s * 1000).toISOString();
const DAY = 24 * 3600;

const OWNER_A = "founder-a@example.com";
const MEMBER_A = "teammate-a@example.com";
const OWNER_B = "founder-b@example.org";
const OWNER_C = "founder-c@example.net";
const STRANGER = "nobody@example.io";

const wsA = seedWorkspace({ name: "A Co", owner_email: OWNER_A, member_emails: [OWNER_A, MEMBER_A], plan: "free", runs_limit: 3 });
const wsB = seedWorkspace({ name: "B Co", owner_email: OWNER_B, member_emails: [OWNER_B], plan: "free", runs_limit: 3 });
const wsC = seedWorkspace({ name: "C Co", owner_email: OWNER_C, member_emails: [OWNER_C], plan: "free", runs_limit: 3 });

/* A: two live machines (30 s, 90 s), one stale (10 min), one archived but
 * fresh — which must not count. */
seedTenantRow("environments", wsA.id, { machine_fingerprint: "mac-a:acme/app", label: "Mac A1", last_seen_at: ago(30), archived_at: null });
seedTenantRow("environments", wsA.id, { machine_fingerprint: "mac-a:acme/site", label: "Mac A2", last_seen_at: ago(90), archived_at: null });
seedTenantRow("environments", wsA.id, { machine_fingerprint: "mac-old:acme/app", label: "Old Mac", last_seen_at: ago(600), archived_at: null });
seedTenantRow("environments", wsA.id, { machine_fingerprint: "mac-gone:acme/app", label: "Archived", last_seen_at: ago(10), archived_at: ago(3600) });
/* B: three live machines, all fresher than any of A's. */
for (const [i, s] of [[1, 5], [2, 6], [3, 7]]) {
  seedTenantRow("environments", wsB.id, { machine_fingerprint: `mac-b${i}:b/repo`, label: `Mac B${i}`, last_seen_at: ago(s), archived_at: null });
}

/* Credentials. */
const RAW_SVC_A = "stsa_worker_pulse_probe_a_0001";
const RAW_CLI_A = "stwin_worker_pulse_probe_a_0001";
seedTenantRow("service_tokens", wsA.id, { token_prefix: "stsa_worker_p…", token_hash: await hashServiceToken(RAW_SVC_A), scopes: ["workspace:read", "mission:read", "mission:enqueue"], expires_at: ahead(200 * DAY), created_at: ago(10 * DAY) });
seedTenantRow("service_tokens", wsA.id, { token_prefix: "stsa_expired_…", token_hash: "x".repeat(64), scopes: [], expires_at: ago(DAY), created_at: ago(400 * DAY) });
seedTenantRow("service_tokens", wsA.id, { token_prefix: "stsa_clock_", token_hash: "y".repeat(64), scopes: ["workspace:read", "mission:read", "mission:enqueue"], expires_at: ahead(300), created_at: ago(300) });
seedTenantRow("service_tokens", wsB.id, { token_prefix: "stsa_b_token…", token_hash: "z".repeat(64), scopes: ["workspace:read"], expires_at: ahead(2 * DAY), created_at: ago(DAY) });
// `dump` returns copies; the live row is written through the client the handlers use.
await createClient().from("workspaces").update({ cli_token_hash: await hashCliToken(RAW_CLI_A), cli_token_prefix: "stwin_worker_" }).eq("id", wsA.id);

const pick = (r) => ({
  status: r.status,
  reason: r.body?.reason ?? null,
  error: r.body?.error ?? null,
  workspace_id: r.body?.workspace_id ?? null,
  last_heartbeat_age_s: r.body?.last_heartbeat_age_s ?? null,
  last_heartbeat_absent_because: r.body?.last_heartbeat_absent_because ?? null,
  live_workers: r.body?.live_workers ?? null,
  live_workers_is_floor: r.body?.live_workers_is_floor ?? null,
  live_window_s: r.body?.live_window_s ?? null,
  machines_read: r.body?.machines_read ?? null,
  credentials: r.body?.credentials ?? null,
  keys: r.body ? Object.keys(r.body).sort() : [],
});

const out = { wsA: wsA.id, wsB: wsB.id, wsC: wsC.id };
out.ownerA = pick(await call({ action: "worker_pulse" }, OWNER_A));
out.ownerB = pick(await call({ action: "worker_pulse" }, OWNER_B));
out.ownerC = pick(await call({ action: "worker_pulse" }, OWNER_C));
out.ownerBNamingA = pick(await call({ action: "worker_pulse", workspace_id: wsA.id }, OWNER_B));
out.memberA = pick(await call({ action: "worker_pulse" }, MEMBER_A));
out.serviceTokenA = pick(await call({ action: "worker_pulse" }, RAW_SVC_A));
out.cliTokenA = pick(await call({ action: "worker_pulse" }, RAW_CLI_A));
out.stranger = pick(await call({ action: "worker_pulse" }, STRANGER));
out.strangerNamingA = pick(await call({ action: "worker_pulse", workspace_id: wsA.id }, STRANGER));
// "Bearer " with nothing after it: no credential at all.
out.noBearer = pick(await call({ action: "worker_pulse" }, ""));
setFaults([{ table: "environments", op: "select", times: 1 }]);
out.envReadFails = pick(await call({ action: "worker_pulse" }, OWNER_A));
setFaults([{ table: "service_tokens", op: "select", times: 1 }]);
out.tokenReadFails = pick(await call({ action: "worker_pulse" }, OWNER_A));
setFaults([]);
out.workspacesAfter = dump("workspaces").length;

console.log(JSON.stringify(out));
