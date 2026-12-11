/**
 * HAS THIS SESSION AGREED TO THE CURRENT TERMS? — asked at the app's door, not
 * only at /login (legal audit 2026-11-13, L-03 follow-up).
 *
 * `termsGate` in src/pages/Login.jsx asks the plane on every sign-in path. A
 * browser that already held a session and went straight to /os never passed
 * through /login, so it was never asked. `requireAuth` (src/lib/session.js) —
 * where /os, /settings and the other app pages admit an existing session — now
 * asks the same question, with the same action (`workspace` `terms_acceptance`,
 * op "status"), and sends a "not yet" to /login, whose boot runs `termsSettled`
 * and shows the Terms panel. This module only answers; the redirect is there.
 *
 * THE SAME FAIL-OPEN AS /login, NAMED. When the plane cannot answer at all (a
 * plane deployed before the action, the terms_acceptances migration not yet
 * pushed — it is written, not applied — a network fault, a shape that is not
 * an answer), the session is let through and `why` says so; the caller logs it.
 * Only a definite `{ ok: true, accepted: false }` asks. Refusing on an unknown
 * would lock every customer out over a table that does not exist yet.
 *
 * @param {{ client: any, invoke: (client: any, fn: string, body: object) => Promise<any> }} deps
 * @returns {Promise<{ ask: true } | { go: true, why?: string }>}
 */
export async function termsAtEntry({ client, invoke }) {
  if (client?.platform !== "supabase") {
    return { go: true, why: "this plane has no terms_acceptance action" };
  }
  let st = null;
  try {
    st = await invoke(client, "workspace", { action: "terms_acceptance", op: "status" });
  } catch (ex) {
    return { go: true, why: `the plane could not say whether the Terms were agreed (${ex?.message || ex})` };
  }
  if (st?.ok === true && st.accepted === true) return { go: true };
  if (st?.ok === true && st.accepted === false) return { ask: true };
  return { go: true, why: "the plane answered the Terms question without an answer" };
}
