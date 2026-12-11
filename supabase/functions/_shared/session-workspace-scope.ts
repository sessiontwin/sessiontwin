/**
 * A USER SESSION NAMES ONLY ITS OWN WORKSPACE (maintainer decision 2026-11-08).
 *
 * A Supabase user JWT is resolved by `resolveAuth` (`_shared/auth.ts`) to the
 * first workspace their email is a member of (`workspacesForEmail`): owned
 * first, then `member_emails`. That row is the only one a session reaches.
 *
 * `workspace/index.ts` refuses a body `workspace_id` that is not that row
 * ("workspace_id does not match token", for every credential — the SPA maps
 * that sentence, so it is kept there). `report/index.ts` did not look at the
 * body's `workspace_id` at all: a session that named another company was
 * answered with its own company's status as though it were the one asked for.
 * The OAuth connector now sends signed-in users' sessions to `report status`,
 * so a session naming a workspace that is not its own is refused here, in them
 * words, before any action.
 *
 * Machine credentials (cli_token, service_token) are not changed by THIS
 * function: they are bound to one workspace by their own row. They are held
 * by `refuseCredentialOutsideItsWorkspace` below instead (2026-11-15).
 *
 * No remote import, so Node runs it (supabase/test).
 */
import { rejectCrossWorkspaceBody } from "./isolation-assert.ts";

export type SessionScopeRefusal = { status: 403; error: string; reason: "not_a_workspace_member" };

export const NOT_A_WORKSPACE_MEMBER = "Not a member of that workspace.";

export function refuseSessionOutsideItsWorkspace(
  mode: unknown,
  tokenWorkspaceId: unknown,
  bodyWorkspaceId: unknown,
): SessionScopeRefusal | null {
  if (mode !== "user_jwt") return null;
  const asked = bodyWorkspaceId == null ? "" : String(bodyWorkspaceId).trim();
  if (!asked) return null;
  const gate = rejectCrossWorkspaceBody(tokenWorkspaceId, asked);
  /* A session with no workspace yet (the `_pending_ensure` placeholder, id
   * null) that names one is not a member of it — `requireWorkspaceId` fails
   * closed on the empty token id, and that is a refusal here too, never a pass. */
  if (gate.ok) return null;
  return { status: 403, error: NOT_A_WORKSPACE_MEMBER, reason: "not_a_workspace_member" };
}

/**
 * EVERY CREDENTIAL NAMES ONLY ITS OWN WORKSPACE IN `report` (2026-11-15).
 *
 * The session rule above returned null for machine credentials, so a
 * cli_token or service_token naming another company's workspace_id was
 * answered with its OWN company's data as though it were the one asked for
 * (200 for pending/status) — no company-A data crossed, but a worker or an
 * MCP tool that named the wrong company was told it had acted on that one.
 * `workspace/index.ts` already refuses this for every credential ("workspace_id
 * does not match token", 403); this is the same answer, through the same
 * `rejectCrossWorkspaceBody` the rest of the plane uses.
 *
 * Every caller that sends `workspace_id` to report sends its own credential's
 * workspace (measured 2026-11-15): morning `cloudPost` (refuses a mismatch
 * client-side first) and `doctor` (`cfg.workspace_id` beside `cfg.token`),
 * the hosted bootstrap (sends none), and the MCP client (its linked
 * workspace unless a tool caller names another — which is now refused, as
 * the workspace function already refuses it).
 *
 * user_jwt is left to the session rule above, so their refusal keeps their words.
 */
export type CredentialScopeRefusal = { status: 403; error: string; reason: "cross_workspace" };

export function refuseCredentialOutsideItsWorkspace(
  mode: unknown,
  tokenWorkspaceId: unknown,
  bodyWorkspaceId: unknown,
): CredentialScopeRefusal | null {
  if (mode === "user_jwt") return null;
  const asked = bodyWorkspaceId == null ? "" : String(bodyWorkspaceId).trim();
  if (!asked) return null;
  const gate = rejectCrossWorkspaceBody(tokenWorkspaceId, asked);
  if (gate.ok) return null;
  return { status: 403, error: "workspace_id does not match token", reason: "cross_workspace" };
}
