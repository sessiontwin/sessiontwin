/**
 * DELETE MY ACCOUNT — the screen's half of `delete_account`
 * (supabase/functions/workspace/index.ts, decisions in
 * supabase/functions/_shared/deletion.ts).
 *
 * The door landed with no caller: nothing in src/, web/ or mcp/ sent
 * `delete_account`, while the data map told counsel it was "the door"
 * (audit F123). Settings deleted a company, signed them out, and left the
 * sign-in account standing — the same scar Settings.jsx records for
 * `delete_workspace`. A capability described as a door has to be one.
 *
 * Nothing is decided here. The user types their sign-in address back, the plane
 * compares it; while the user owns a company the plane answers 409
 * `owns_workspaces` with `next`, and the screen asks for that company's name
 * typed back — one company per call, oldest first, exactly as the plane asks.
 * Every sentence shown is the plane's own; a success is only
 * `account_deleted: true`.
 *
 * `invokeFn` is `invoke` from lib/api.js: a non-2xx answer throws with the
 * plane's body on `ex.data`.
 *
 * @returns {Promise<{ deleted: boolean, next: {workspace_id: string, name: string}|null, message: string }>}
 */
export async function deleteAccountStep(invokeFn, client, { confirmAccount, next = null, confirmCompany = "" }) {
  const body = { action: "delete_account", confirm_account: String(confirmAccount || "").trim() };
  if (next) {
    body.workspace_id = next.workspace_id;
    body.confirm = confirmCompany;
  }
  let res;
  try {
    res = await invokeFn(client, "workspace", body);
  } catch (ex) {
    return readRefusal(ex?.data, ex?.message, next);
  }
  if (res?.error) return readRefusal(res, res.error, next);
  if (res?.account_deleted === true) {
    return { deleted: true, next: null, message: String(res.note || "") };
  }
  return { deleted: false, next, message: "the account was not deleted, and the plane did not say why" };
}

function readRefusal(data, fallback, sentNext) {
  const said = data?.error
    ? (data.do ? `${data.error} — ${data.do}` : String(data.error))
    : String(fallback || "the account was not deleted, and the plane did not say why");
  if (data?.reason === "owns_workspaces" && data?.next?.workspace_id) {
    return { deleted: false, next: { workspace_id: String(data.next.workspace_id), name: String(data.next.name ?? "") }, message: String(data.error || said) };
  }
  /* A company named under `workspaces` WAS deleted by this call even though
   * the account was not, so the one the user was asked for is gone. */
  const removed = Array.isArray(data?.workspaces) && data.workspaces.length > 0;
  return { deleted: false, next: removed ? null : sentNext, message: said };
}
