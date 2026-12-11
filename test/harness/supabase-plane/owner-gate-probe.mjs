/**
 * DOES THE OWNER GATE ACTUALLY REFUSE? — driven through the REAL
 * `workspace/index.ts`, the same `Deno.serve` interception `run.js` and
 * `employee-binding-probe.mjs` use.
 *
 * WHY THIS EXISTS. On 2026-09-06 one line was changed in place:
 *
 *   -  if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
 *   +  if (!iam.ok) console.log({ error: iam.error, reason: iam.reason }, iam.status);
 *
 * …in `social_post_create`, an action that is owner-only precisely because it
 * is unrecallable — pg_cron later publishes the row under the company's own
 * connected accounts with no further human step. With the refusal gone, all
 * 406 suites stayed green, byte-identical to baseline: supabase 1729/1729,
 * SPA 3684/25.
 *
 * The two suites that name this gate assert on SOURCE TEXT — that
 * `requireOwnerMutation` appears, and appears before the write. Both see the
 * gate is WRITTEN. Neither sees whether it REFUSES.
 *
 * THE INVARIANT, and it needs no per-action fixtures: the gate runs before
 * body validation, so for EVERY owner-only action a non-owner member must
 * receive 403 — whatever the body. An action that answers 400 has already let
 * the member past the gate and into the handler.
 *
 * Prints one JSON object to stdout and exits 0 when every call completed; a
 * thrown error is a HARNESS failure (exit 1), which the calling Node suite
 * must treat as NOT_MEASURED rather than as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/owner-gate-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, dump } from "./supabase-fake.js";
import { createClient } from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import {
  OWNER_ONLY_WORKSPACE_ACTIONS,
  CLI_TOKEN_OWNER_ACTIONS,
} from "../../../supabase/functions/_shared/iam.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`owner-gate-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=owner-gate-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

resetSupabaseFake();

const OWNER = "founder@example.com";
const MEMBER = "teammate@example.com";
const ws = seedWorkspace({
  owner_email: OWNER,
  member_emails: [OWNER, MEMBER],
  plan: "founder",
});

/* A real service token row for this workspace carrying NO scopes — the
 * principal a machine gets. `requireOwnerMutation` must refuse it for an
 * owner-only action even though its workspace is correct. */
/*  is the CLI prefix; a service token is . The first draft used
 * stwin_svc_… and every service-token call came back 401 "unknown CLI token" —
 * the principal was never reached and the column would have been a row of
 * meaningless refusals that LOOKED like the gate working. */
const RAW_SERVICE_TOKEN = "stsa_owner_gate_probe_0001";
const sr = createClient();
await sr.from("service_tokens").insert({
  id: "tok-owner-gate-probe",
  workspace_id: ws.id,
  token_hash: await hashServiceToken(RAW_SERVICE_TOKEN),
  scopes: [],
  expires_at: null,
});

/* THE CLI TOKEN — the credential every linked Mac actually carries. Until
 * 2026-09-17 `requireOwner` waved this mode through every owner-only action
 * (measured: `{action:"invite"}` -> 200, a human member added). It is now a
 * fixed-power machine principal (iam.ts CLI_TOKEN_OWNER_ACTIONS) and this
 * probe drives it through every owner-only door the handler serves. */
const RAW_CLI_TOKEN = "stwin_owner_gate_probe_0001";
await sr.from("workspaces").update({ cli_token_hash: await hashCliToken(RAW_CLI_TOKEN) })
  .eq("id", ws.id);

const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, reason: parsed?.reason ?? null, error: parsed?.error ?? null };
};

/* Which owner-only actions does this handler actually dispatch? The list in
 * iam.ts is the authority on what SHOULD be gated; the handler source says
 * which of those are reachable here. Probing a name the handler does not
 * dispatch would prove nothing. */
const SRC = await Deno.readTextFile(new URL("functions/workspace/index.ts", ROOT));
const dispatched = new Set(
  [...SRC.matchAll(/action === "([a-z_]+)"/g)].map((m) => m[1]),
);
const actions = [...OWNER_ONLY_WORKSPACE_ACTIONS].filter((a) => dispatched.has(a)).sort();

const results = {
  probed: actions.length,
  member: {},
  serviceToken: {},
  cliToken: {},
  cliOwnerActions: [...CLI_TOKEN_OWNER_ACTIONS],
  cliAllowed: {},
  owner: {},
};

for (const action of actions) {
  results.member[action] = await call({ action, workspace_id: ws.id }, MEMBER);
  results.serviceToken[action] = await call({ action, workspace_id: ws.id }, RAW_SERVICE_TOKEN);
  results.cliToken[action] = await call({ action, workspace_id: ws.id }, RAW_CLI_TOKEN);
}

/* THE OTHER HALF OF THE CLI CHANGE — what the worker still needs. morning
 * reads `os`, mirrors decisions through `create_approval` / `list_approvals`,
 * and drives `advance` with the linked token when no stsa_ is set. A fix that
 * refused these would stop every Mac in the field and read green here, so
 * they are probed as controls: each must get PAST the gate (never 401/403). */
results.cliAllowed.os = await call({ action: "os", workspace_id: ws.id }, RAW_CLI_TOKEN);
results.cliAllowed.connection_health = await call({ action: "connection_health", workspace_id: ws.id }, RAW_CLI_TOKEN);
results.cliAllowed.list_approvals = await call({ action: "list_approvals", workspace_id: ws.id }, RAW_CLI_TOKEN);
results.cliAllowed.create_approval = await call(
  { action: "create_approval", workspace_id: ws.id, question: "owner-gate-probe: may the worker continue?" },
  RAW_CLI_TOKEN,
);
results.cliAllowed.advance = await call({ action: "advance", workspace_id: ws.id }, RAW_CLI_TOKEN);

/* THE READ SCOPES, EXECUTED (2026-09-28). The zero-scope service token above
 * read the whole company: `os`, `mission_detail`, `connection_health` and the
 * four plan/approval doors asked it for no scope at all. Each must now refuse
 * it with 403 scope_not_granted. A second token carrying exactly what this
 * plane mints (workspace:read, mission:read, mission:enqueue) is the control:
 * it must get PAST the read gate on `os`, or the probe is measuring a gate
 * that refuses everyone. */
const RAW_READ_TOKEN = "stsa_owner_gate_probe_read_0001";
await sr.from("service_tokens").insert({
  id: "tok-owner-gate-probe-read",
  workspace_id: ws.id,
  token_hash: await hashServiceToken(RAW_READ_TOKEN),
  scopes: ["workspace:read", "mission:read", "mission:enqueue"],
  expires_at: null,
});
results.serviceTokenReads = {};
for (const action of [
  "os", "get", "mission_detail", "connection_health", "list_connections",
  "list_approvals", "settle_approval", "objectives_to_plan", "propose_plan",
]) {
  results.serviceTokenReads[action] = await call({ action, workspace_id: ws.id }, RAW_SERVICE_TOKEN);
}
results.readScopedAllowed = {
  os: await call({ action: "os", workspace_id: ws.id }, RAW_READ_TOKEN),
  get: await call({ action: "get", workspace_id: ws.id }, RAW_READ_TOKEN),
  /* Holds workspace:read but NOT mission:answer: settling a question is an
   * answer, and must be refused to it by that scope's name. */
  settle_approval: await call(
    { action: "settle_approval", workspace_id: ws.id, approval_id: "a-1", mission_id: "m-1", choice: "approve" },
    RAW_READ_TOKEN,
  ),
};

/* One owner call, as a control: if the owner is ALSO refused for everything
 * then the probe is measuring a broken fixture, not a working gate. */
results.owner.ping = await call({ action: actions[0], workspace_id: ws.id }, OWNER);

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));
