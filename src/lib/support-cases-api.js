/**
 * Support cases — the client half of the `workspace` case actions.
 *
 * A customer writes, a case opens, the support employee drafts a reply, a
 * check reads the draft against the honest rules, the founder approves it in
 * Needs You, the connector sends it, and the case closes with a verdict. The
 * server half is the `workspace` edge function; every call here goes through
 * `invoke(client, "workspace", { action, workspace_id, ... })` and the shapes
 * below are the contract with it — do not change them from this side.
 *
 *   case_list          { case_id? }                 → { ok, cases, truncated }
 *   case_intake        { source: "connector" } or
 *                      { customer_email, customer_name, subject, body, channel }
 *                                                   → { ok, opened, already_open }
 *   case_draft         { case_id, body? }           → { ok, draft, check, approval_id, next }
 *                                                     or 422 { reason: "draft_refused_by_check", draft, check }
 *   case_send_approved { case_id, draft_id }        → { ok, sent, already_sent?, connector }
 *                                                     or a refusal reason
 *   case_close         { case_id, note? }           → { ok, case }
 *
 * `invoke` throws on a refusal. Each wrapper catches it and returns
 * `{ error, reason, status }` (plus `draft` / `check` when the refusal carried
 * them), so a page never has to tell a thrown refusal from a failed read.
 *
 * §38: a list that could not be read is UNKNOWN, never an empty inbox —
 * `supportCasesState` is the one place that decides which.
 * Held by test/support-cases-section-says-what-it-knows.test.js.
 */
import { invoke } from "./api.js";

/** The reasons case_send_approved refuses with — named by the contract. */
export const SEND_REFUSAL_REASONS = Object.freeze([
  "approval_pending",
  "approval_denied",
  "approval_not_human",
  "body_changed",
  "connector_not_configured",
  "send_failed",
]);

/** Every value replyStageFor can return. */
export const REPLY_STAGES = Object.freeze([
  "refused-by-check",
  "waiting-for-you-in-needs-you",
  "approved-ready-to-send",
  "denied",
  "sending-outcome-unknown",
  "sent",
  "send-failed",
  "none",
]);

/** A thrown invoke error → `{ error, reason, status }`, keeping draft/check. */
export function supportRefusal(err) {
  const data = err && typeof err.data === "object" && err.data !== null ? err.data : null;
  const rawStatus = err?.cause?.response?.status ?? err?.response?.status ?? err?.status ?? null;
  const status = Number.isInteger(rawStatus) ? rawStatus : null;
  const out = {
    error: String(data?.error || data?.message || err?.message || err || "the request failed"),
    reason: typeof data?.reason === "string" ? data.reason : null,
    status,
  };
  if (data && "draft" in data) out.draft = data.draft;
  if (data && "check" in data) out.check = data.check;
  return out;
}

async function caseAction(client, workspaceId, action, fields = {}) {
  const body = { action, ...fields };
  if (workspaceId) body.workspace_id = workspaceId;
  try {
    return await invoke(client, "workspace", body);
  } catch (err) {
    return supportRefusal(err);
  }
}

/** case_list — every case, or one when `caseId` is given. */
export function listSupportCases(client, workspaceId, { caseId } = {}) {
  return caseAction(client, workspaceId, "case_list", caseId ? { case_id: caseId } : {});
}

/**
 * case_intake — `{ source: "connector" }` reads new mail through the
 * connector; otherwise the named fields open one case by hand.
 */
export function intakeSupportCase(client, workspaceId, input = {}) {
  if (input?.source === "connector") {
    return caseAction(client, workspaceId, "case_intake", { source: "connector" });
  }
  const { customer_email, customer_name, subject, body, channel } = input || {};
  return caseAction(client, workspaceId, "case_intake", {
    customer_email, customer_name, subject, body, channel,
  });
}

/** case_draft — the support employee drafts, or `body` is their own text. */
export function draftSupportReply(client, workspaceId, { caseId, body } = {}) {
  const fields = { case_id: caseId };
  if (typeof body === "string" && body.trim()) fields.body = body;
  return caseAction(client, workspaceId, "case_draft", fields);
}

/** case_send_approved — the server refuses unless a human approved this exact draft. */
export function sendApprovedSupportReply(client, workspaceId, { caseId, draftId } = {}) {
  return caseAction(client, workspaceId, "case_send_approved", { case_id: caseId, draft_id: draftId });
}

/** case_close — the verdict is decided by the server from the record. */
export function closeSupportCase(client, workspaceId, { caseId, note } = {}) {
  const fields = { case_id: caseId };
  if (typeof note === "string" && note.trim()) fields.note = note;
  return caseAction(client, workspaceId, "case_close", fields);
}

/**
 * The case list as exactly one of three states.
 *
 *   { state: "unknown", why }        an error, no reply, no `cases` key, or a
 *                                    `cases` that is not a list. Never empty.
 *   { state: "empty" }               the server answered `cases: []`.
 *   { state: "loaded", cases, truncated }
 */
export function supportCasesState(result) {
  if (!result || typeof result !== "object") {
    return { state: "unknown", why: "The server sent no reply." };
  }
  if (result.error) {
    const bits = [String(result.error)];
    if (result.reason && !bits[0].includes(result.reason)) bits.push(`reason: ${result.reason}`);
    if (Number.isInteger(result.status)) bits.push(`status ${result.status}`);
    return { state: "unknown", why: bits.join(" · ") };
  }
  if (result.ok === false) {
    return { state: "unknown", why: "The server answered ok: false and named no error." };
  }
  if (!("cases" in result)) {
    return { state: "unknown", why: "The reply carried no cases field." };
  }
  if (!Array.isArray(result.cases)) {
    return { state: "unknown", why: "The reply's cases field is not a list." };
  }
  if (result.cases.length === 0) return { state: "empty" };
  return { state: "loaded", cases: result.cases, truncated: result.truncated === true };
}

const lower = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");

/**
 * Where a case's latest draft stands, in one word the panel can act on.
 *
 * Order matters. What the server recorded about the send wins over the
 * approval; a check that did not pass wins over any approval; and only an
 * approved draft whose check verdict is PASS is `approved-ready-to-send` —
 * the one stage the panel offers a Send button for. A draft whose approval
 * is pending, unread ("unknown") or never asked for is
 * `waiting-for-you-in-needs-you`, and the panel says which of the three.
 */
export function replyStageFor(draft) {
  if (!draft || typeof draft !== "object") return "none";
  const status = lower(draft.status);
  if (status === "sent") return "sent";
  if (status === "send_failed" || status === "failed") return "send-failed";
  if (status === "sending" || status === "send_unknown") return "sending-outcome-unknown";
  const check = typeof draft.check_verdict === "string" ? draft.check_verdict.trim().toUpperCase() : null;
  if (status === "refused_by_check" || status === "refused" || (check && check !== "PASS")) {
    return "refused-by-check";
  }
  const approval = lower(draft.approval_state);
  if (approval === "denied" || status === "denied") return "denied";
  if (approval === "approved" && check === "PASS") return "approved-ready-to-send";
  return "waiting-for-you-in-needs-you";
}
