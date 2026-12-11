/**
 * A TEAMMATE CAN BE REMOVED — by the owner, from their own company, and the
 * removal actually takes the company away. The real `workspace/index.ts`
 * `remove_member` action, after a real `invite`.
 *
 * Two companies. A has an owner and two teammates, one of whom was added
 * through `invite` (so an open signup invite exists for them, granted by A's
 * owner). B has an owner and a teammate of its own.
 *
 * A PROBE: prints one JSON object and exits 0 when every call completed; a
 * throw is a harness failure (exit 1), which the calling test reads as
 * NOT_MEASURED.
 *
 *   deno run -A test/harness/supabase-plane/remove-member-probe.mjs
 *
 * Caller: supabase/test/a-teammate-can-be-removed-by-the-owner-and-only-from-their-company.test.mjs
 */
import { createClient, dump, resetSupabaseFake, seedTenantRow, seedWorkspace } from "./supabase-fake.js";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const handler = await loadWorkspaceHandler("remove-member-probe");
Deno.env.set("SITE_URL", "https://sessiontwin.example");
Deno.env.delete("INVITE_ONLY");
Deno.env.delete("SIGNUP_ADMIN_EMAILS");
const call = workspaceCaller(handler);
const { setFaults } = faultableClient();

resetSupabaseFake();

const OWNER_A = "founder-a@example.com";
const KEPT_A = "stays-a@example.com";
const LEAVER_A = "leaves-a@example.com";
const OWNER_B = "founder-b@example.org";
const MEMBER_B = "teammate-b@example.org";

const wsA = seedWorkspace({ name: "A Co", owner_email: OWNER_A, member_emails: [OWNER_A, KEPT_A], plan: "free", runs_limit: 3, acl_epoch: 4 });
const wsB = seedWorkspace({ name: "B Co", owner_email: OWNER_B, member_emails: [OWNER_B, MEMBER_B], plan: "free", runs_limit: 3, acl_epoch: 0 });

const RAW_SVC_A = "stsa_remove_member_probe_a_0001";
const RAW_CLI_A = "stwin_remove_member_probe_a_0001";
seedTenantRow("service_tokens", wsA.id, { token_prefix: "stsa_remove_…", token_hash: await hashServiceToken(RAW_SVC_A), scopes: ["workspace:read", "mission:read", "mission:enqueue"], expires_at: null });
await createClient().from("workspaces").update({ cli_token_hash: await hashCliToken(RAW_CLI_A) }).eq("id", wsA.id);

const ws = (id) => dump("workspaces").find((w) => w.id === id) || {};
const team = (id) => (ws(id).member_emails || []).map(String).sort();
const pick = (r) => ({
  status: r.status,
  ok: r.body?.ok ?? null,
  reason: r.body?.reason ?? null,
  error: r.body?.error ?? null,
  removed: r.body?.removed ?? null,
  members: r.body?.members ?? null,
  invites_revoked: r.body?.invites_revoked ?? null,
  note: r.body?.note ?? null,
});
const lands = async (who) => {
  const r = await call({ action: "get" }, who);
  return { status: r.status, workspace_id: r.body?.workspace?.id ?? null, invite_required: r.body?.invite_required ?? null };
};

const out = { wsA: wsA.id, wsB: wsB.id };

/* The leaver joins A through the real door. */
out.invite = pick(await call({ action: "invite", email: LEAVER_A }, OWNER_A));
out.leaverBefore = await lands(LEAVER_A);
out.epochBefore = ws(wsA.id).acl_epoch;

/* Everyone who must be refused, before anything is removed. */
out.memberRemovesMember = pick(await call({ action: "remove_member", email: LEAVER_A }, KEPT_A));
out.memberRemovesOwner = pick(await call({ action: "remove_member", email: OWNER_A }, KEPT_A));
out.serviceToken = pick(await call({ action: "remove_member", email: LEAVER_A }, RAW_SVC_A));
out.cliToken = pick(await call({ action: "remove_member", email: LEAVER_A }, RAW_CLI_A));
out.lastOwner = pick(await call({ action: "remove_member", email: OWNER_A }, OWNER_A));
out.lastOwnerCaseFolded = pick(await call({ action: "remove_member", email: "  Founder-A@Example.com " }, OWNER_A));
out.crossWorkspaceByAddress = pick(await call({ action: "remove_member", email: MEMBER_B }, OWNER_A));
out.crossWorkspaceById = pick(await call({ action: "remove_member", email: MEMBER_B, workspace_id: wsB.id }, OWNER_A));
out.otherOwnerNamingA = pick(await call({ action: "remove_member", email: LEAVER_A, workspace_id: wsA.id }, OWNER_B));
out.noEmail = pick(await call({ action: "remove_member" }, OWNER_A));
out.teamAAfterRefusals = team(wsA.id);
out.teamBAfterRefusals = team(wsB.id);
out.epochAfterRefusals = ws(wsA.id).acl_epoch;

/* The removal. */
out.removal = pick(await call({ action: "remove_member", email: " Leaves-A@Example.com " }, OWNER_A));
out.teamAAfter = team(wsA.id);
out.teamBAfter = team(wsB.id);
out.epochAfter = ws(wsA.id).acl_epoch;
out.leaverInvites = dump("signup_invites").filter((r) => r.email === LEAVER_A)
  .map((r) => ({ created_by: r.created_by, revoked: Boolean(r.revoked_at), consumed: Boolean(r.consumed_at) }));

/* What the leaver can reach now — and that the user was not handed a company. */
const workspacesBefore = dump("workspaces").length;
out.leaverAfter = await lands(LEAVER_A);
out.leaverEnsure = await (async () => {
  const r = await call({ action: "ensure" }, LEAVER_A);
  return { status: r.status, workspace_id: r.body?.workspace?.id ?? null, invite_required: r.body?.invite_required ?? null };
})();
out.workspacesCreatedForLeaver = dump("workspaces").length - workspacesBefore;
out.leaverDirectRead = pick(await call({ action: "worker_pulse", workspace_id: wsA.id }, LEAVER_A));

/* The ones who stay still land where they did. */
out.keptLands = await lands(KEPT_A);
out.ownerLands = await lands(OWNER_A);
out.memberBLands = await lands(MEMBER_B);

/* Removing their twice is "not on this team", not a second write. */
out.removeAgain = pick(await call({ action: "remove_member", email: LEAVER_A }, OWNER_A));
out.epochAfterAgain = ws(wsA.id).acl_epoch;

/* B's owner removes B's teammate — the door works for every company. */
out.ownerBRemovesHers = pick(await call({ action: "remove_member", email: MEMBER_B }, OWNER_B));
out.teamBFinal = team(wsB.id);
out.teamAFinal = team(wsA.id);

/* The invite ledger unreadable at the moment of removal: the user is still
 * removed, and the revoke is reported as not measured — never as 0. */
setFaults([{ table: "signup_invites", op: "select", times: 1 }]);
const faulted = await call({ action: "remove_member", email: KEPT_A }, OWNER_A);
setFaults([]);
out.removeWithInviteReadFault = {
  ...pick(faulted),
  invites_revoked_absent_because: faulted.body?.invites_revoked_absent_because ?? null,
  team: team(wsA.id),
};

console.log(JSON.stringify(out));
