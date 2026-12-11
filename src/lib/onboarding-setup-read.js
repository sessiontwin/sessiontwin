/**
 * WHOSE COMPANY IS THIS — the read /onboarding/setup starts from.
 *
 * It used to live inline in the page's load effect, behind a bare
 * `catch { /* redirect *\/ }`. Since C4 a failed workspace lookup answers 503
 * instead of guessing, so `invoke` throws — the catch swallowed it,
 * `requireAuth` had long since returned (nothing was redirecting), and
 * `isOwner` stayed at its default of false. The OWNER then read "Ask the
 * workspace owner to create the link token." and every owner action was
 * hidden, with no error and no Retry (audit F124). The same happened on a
 * stale saved id answering 403, or a `list` that failed.
 *
 * `isOwner` is three-valued here, as the page now holds it:
 *   true  — the read answered and names them as owner
 *   false — the read answered and names someone else
 *   null  — nobody knows: the read failed, or named no owner. §38 — an
 *           Unknown is never shown as "you are not the owner".
 *
 * @returns {Promise<
 *   | { status: "no_company" }
 *   | { status: "read", workspaceId: string, name: string, isOwner: boolean|null, workspace: object }
 *   | { status: "failed", workspaceId: string|null, isOwner: null, error: string }
 * >}
 */
export async function readSetupCompany(invokeFn, client, { savedWorkspaceId, meEmail }) {
  let wsId = savedWorkspaceId || null;
  try {
    if (!wsId) {
      const list = await invokeFn(client, "workspace", { action: "list" });
      wsId = list?.workspaces?.[0]?.id || null;
      if (!wsId) return { status: "no_company" };
    }
    const wsRes = await invokeFn(client, "workspace", { action: "get", workspace_id: wsId });
    if (!wsRes?.workspace) throw new Error(wsRes?.error || "the plane answered with no company");
    const owner = String(wsRes.workspace.owner_email || "").trim().toLowerCase();
    const me = String(meEmail || "").trim().toLowerCase();
    return {
      status: "read",
      workspaceId: wsId,
      name: wsRes.workspace.name || "",
      isOwner: owner && me ? owner === me : null,
      workspace: wsRes.workspace,
    };
  } catch (ex) {
    return {
      status: "failed",
      workspaceId: wsId,
      isOwner: null,
      error: `Your company could not be read just now — ${ex?.message || "no answer"}`,
    };
  }
}
