/**
 * The human gate in front of `messages/send`.
 *
 * The shape is fixed and the order is the product:
 *
 *     the system drafts · the founder approves · the system sends · the system
 *     records that it sent
 *
 * `buildSuggestedResponse` in customer-ops.js is the drafting half. This file is
 * the other three, and the reason it exists as a separate module is that the
 * drafter must never be able to reach the sender. There is no autonomous path
 * here — not behind a flag, not for tests, not as a default a later edit could
 * flip. `sendApprovedCaseReply` takes an approval token as a REQUIRED argument
 * and cannot be persuaded to mint one for itself.
 *
 * WHY A TOKEN AND NOT A BOOLEAN. §21 says the system never manufactures a PASS,
 * and DIRECTION-2026-08-10 records what happens when a decision is recorded as
 * a flag: approve and deny produced byte-identical behaviour, because a flag
 * carries no evidence of WHAT was decided. An approval that says only "the user said
 * yes" is an approval that survives the text being rewritten underneath it. So
 * the token commits to the exact bytes: it carries a SHA-256 of the normalized
 * body, and the send re-computes that hash from the body it was actually handed.
 * One character different and the signature still verifies but the fingerprint
 * does not — and the send is refused by name.
 *
 * This is also what makes "approve the case" or "approve the draft" or "approve
 * the policy" insufficient. None of those produce a token of type
 * `stwin-case-reply-approval-v1`, and nothing else in the system does either.
 * An Approval row is not a send approval; a closed case is not a send approval.
 */

import { encryptionSecret } from "./git-token.js";
import { gmailSendMessage, buildReplyMime } from "./gmail.js";
import { sendCapabilityOf, sendCapabilityReason, SEND_CAPABILITY } from "./gmail-oauth.js";

/** Nothing else in the system mints this type. That is the point. */
const APPROVAL_TYP = "stwin-case-reply-approval-v1";

/**
 * Fifteen minutes. An approval is a statement about a body a person just read;
 * an hour later the user has closed the tab and the customer's situation may have
 * moved. Long enough to be interrupted, short enough that a stale tab cannot
 * send tomorrow's reply.
 */
export const APPROVAL_TTL_SEC = 900;

/** How a failed or in-flight send is named on the timeline. */
export const SEND_STATE = Object.freeze({
  ATTEMPTING: "attempting",
  SENT: "sent",
  FAILED: "failed",
});

/* ── the fingerprint ───────────────────────────────────────────────────────── */

/**
 * The bytes the approval is ABOUT.
 *
 * Normalization is deliberately minimal — line endings and trailing whitespace
 * only. Anything cleverer (collapsing internal runs, case folding) would let two
 * genuinely different messages share a fingerprint, which is the one failure
 * this whole mechanism exists to prevent.
 */
export function normalizeReplyBody(body) {
  return String(body ?? "").replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim();
}

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** SHA-256 of the normalized body. */
export async function bodyFingerprint(body) {
  const data = new TextEncoder().encode(normalizeReplyBody(body));
  return hex(await crypto.subtle.digest("SHA-256", data));
}

/* ── the token ─────────────────────────────────────────────────────────────── */

function b64url(bytesOrStr) {
  const bytes = typeof bytesOrStr === "string" ? new TextEncoder().encode(bytesOrStr) : bytesOrStr;
  let b64;
  if (typeof Buffer !== "undefined") b64 = Buffer.from(bytes).toString("base64");
  else {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    b64 = btoa(s);
  }
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDec(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = String(str).replace(/-/g, "+").replace(/_/g, "/") + pad;
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey() {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(encryptionSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Mint an approval for ONE body, by ONE person, on ONE case.
 *
 * Every field in the payload is a thing the send re-checks. None of them are
 * decoration: drop any one and the token starts being reusable somewhere it was
 * never meant to apply.
 */
export async function signReplyApproval({ workspaceId, caseId, body, approvedBy }) {
  const who = normEmail(approvedBy);
  if (!who) throw new Error("an approval must name the person who gave it");
  if (!String(workspaceId || "").trim()) throw new Error("workspace_id is required");
  if (!String(caseId || "").trim()) throw new Error("case_id is required");
  if (!normalizeReplyBody(body)) throw new Error("cannot approve an empty reply");

  const payload = {
    typ: APPROVAL_TYP,
    ws: String(workspaceId),
    case: String(caseId),
    bh: await bodyFingerprint(body),
    by: who,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + APPROVAL_TTL_SEC,
    // The idempotency key travels WITH the approval, so a retry of the same
    // approved send is recognisable as the same act.
    nonce: randomHex(16),
  };
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const bodyPart = b64url(JSON.stringify(payload));
  const data = `${header}.${bodyPart}`;
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(), new TextEncoder().encode(data));
  return { token: `${data}.${b64url(new Uint8Array(sig))}`, payload };
}

/**
 * Verify an approval AGAINST THE BODY ABOUT TO BE SENT.
 *
 * The last check is the one that matters. A valid signature proves the founder
 * approved something; only the fingerprint proves the user approved THIS.
 */
export async function verifyReplyApproval(token, { workspaceId, caseId, body, email }) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("a reply cannot be sent without an approval");
  const [header, bodyPart, sig] = parts;
  const ok = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(),
    b64urlDec(sig),
    new TextEncoder().encode(`${header}.${bodyPart}`),
  );
  if (!ok) throw new Error("approval signature is invalid");

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(b64urlDec(bodyPart)));
  } catch {
    throw new Error("approval payload is unreadable");
  }

  // A token of another type is not a send approval, however well signed. This
  // is what stops an approval of a case, a draft, or a policy from being spent
  // here.
  if (payload?.typ !== APPROVAL_TYP) throw new Error("that approval does not authorise sending a reply");
  if (Number(payload.exp) < Math.floor(Date.now() / 1000)) {
    throw new Error("this approval has expired — review the reply and approve it again");
  }
  if (String(payload.ws) !== String(workspaceId)) throw new Error("approval belongs to another workspace");
  if (String(payload.case) !== String(caseId)) throw new Error("approval belongs to another case");
  if (normEmail(payload.by) !== normEmail(email)) {
    throw new Error("this approval was given by someone else");
  }

  const actual = await bodyFingerprint(body);
  if (actual !== payload.bh) {
    throw new Error(
      "the reply was edited after it was approved — approve the new text before sending",
    );
  }
  return payload;
}

/* ── the record ────────────────────────────────────────────────────────────── */

/**
 * One approval, one row, however many times the request arrives.
 *
 * Base44 is last-write-wins with no compare-and-set, so "create only if absent"
 * cannot be made atomic here. What CAN be made deterministic is the key: the
 * external id is derived from the approval's nonce, so a retry of the same
 * approved send looks up the same row instead of writing a second one.
 */
export function replyExternalId(approvalPayload) {
  return `reply:${approvalPayload.nonce}`;
}

/**
 * The contract for `intelligence` on an outbound CaseMessage this file writes.
 *
 * `sent_by_system` is TRUE here and false everywhere a human did the sending —
 * it answers "did this deployment put these words in the customer's inbox", and
 * it is the field that keeps an autonomous-looking timeline honest. Note that
 * `closeCase` in customer-ops.js hardcodes it to `false` on every row it writes;
 * that remains correct for a close (a person asserting the user replied themselves) and
 * is a different lane's line to keep correct.
 *
 * `send_state` is the attempt, and it is NOT the same question as capability.
 * No row at all means nothing was tried.
 */
function replyIntelligence({ state, approval, extra = {} }) {
  return {
    sent_by_system: state === SEND_STATE.SENT,
    send_state: state,
    approved_by: approval.by,
    approved_at: new Date(Number(approval.iat) * 1000).toISOString(),
    body_sha256: approval.bh,
    ...extra,
  };
}

async function findExistingReply(sr, { caseId, externalId }) {
  if (!sr.entities.CaseMessage?.filter) return null;
  const rows = await sr.entities.CaseMessage
    .filter({ case_id: caseId, external_id: externalId }, "-created_date", 5)
    .catch(() => []);
  return rows?.[0] || null;
}

/**
 * Approve → send → record, in that order, with the record surviving failure.
 *
 * The row is written BEFORE the transport is called, in `attempting`. That is
 * the §26 half of this: a send that throws, times out, or takes the process
 * down with it leaves a durable mark on the case, so a customer who went
 * unanswered because Gmail returned 403 is discoverable afterwards by reading
 * the case — not only by whoever happened to be watching the screen when a
 * toast appeared for four seconds.
 *
 * @param {object} sr service-role client
 * @param {object} opts
 * @param {string} opts.approval  the token from `signReplyApproval` — REQUIRED
 * @param {Function} [opts.sendFn]  transport seam; defaults to the real Gmail call
 */
export async function sendApprovedCaseReply(sr, {
  workspace,
  customerCase,
  connection,
  accessToken,
  body,
  approval,
  senderEmail,
  ownerEmail,
  members,
  inReplyToHeader,
  sendFn = gmailSendMessage,
}) {
  // 1. THE GATE. Before anything is looked up, sent, or written.
  const payload = await verifyReplyApproval(approval, {
    workspaceId: workspace?.id,
    caseId: customerCase?.id,
    body,
    email: senderEmail,
  });

  // 1b. A resolved/closed case is already answered — send would invent a
  //     second door after close. Session X: close and send stay one-way.
  if (["resolved", "closed"].includes(String(customerCase?.status || ""))) {
    return {
      ok: false,
      error: `case is already ${customerCase.status} — reopen before sending`,
      reason: "case_closed",
    };
  }

  // 2. May this connection send at all? A readonly grant says why, and says it
  //    before a message row exists — a refusal here is not an attempt.
  if (sendCapabilityOf(connection) !== SEND_CAPABILITY.GRANTED) {
    return {
      ok: false,
      error: sendCapabilityReason(connection),
      send_capability: sendCapabilityOf(connection),
      reason: "reconsent_required",
    };
  }

  const externalId = replyExternalId(payload);

  // 3. Has this exact approved send already happened?
  const existing = await findExistingReply(sr, { caseId: customerCase.id, externalId });
  if (existing) {
    const state = existing.intelligence?.send_state;
    if (state === SEND_STATE.SENT) {
      return { ok: true, already_sent: true, message: existing, reason: "duplicate_request" };
    }
    if (state === SEND_STATE.ATTEMPTING) {
      // We do not know whether Gmail accepted the first attempt. Sending again
      // risks a second copy in the customer's inbox; claiming success risks a
      // reply that never arrived. §38: the honest answer is that this is
      // unknown, and the row stays on the case saying so.
      return {
        ok: false,
        in_doubt: true,
        message: existing,
        error: "A send for this approval is already in flight and its outcome is unknown. "
          + "Check the mailbox before approving the same reply again.",
      };
    }
  }

  /* THREADING, and what is honestly available to thread with.
   *
   * Gmail's `threadId` threads OUR copy. The RFC `In-Reply-To` header is what
   * threads the message in the CUSTOMER's client, and it has to quote the
   * original's `Message-ID`. Ingest now keeps that header on the inbound
   * CaseMessage (`intelligence.message_id_header`). A caller may still pass
   * `inReplyToHeader` explicitly; when they do not, we read the stored one.
   * We never invent a header from Gmail's message id — that is a different
   * identifier, and a header built out of it would thread nothing while
   * looking like it should. */
  const inReplyTo = String(inReplyToHeader || "").trim()
    || await inboundRfcMessageId(sr, customerCase);
  const mime = buildReplyMime({
    to: customerCase.customer_email,
    from: connection?.gmail_address || null,
    subject: customerCase.subject,
    body,
    inReplyTo: inReplyTo || null,
    references: inReplyTo || null,
  });

  // 4. The durable trace, written before the risky part.
  const row = existing || await sr.entities.CaseMessage.create({
    case_id: customerCase.id,
    workspace_id: workspace.id,
    owner_email: ownerEmail || workspace.owner_email || payload.by,
    member_emails: members || workspace.member_emails || [payload.by],
    kind: "outbound",
    channel: customerCase.channel || "email",
    author_name: "SessionTwin",
    author_email: connection?.gmail_address || payload.by,
    body: normalizeReplyBody(body),
    external_id: externalId,
    intelligence: replyIntelligence({ state: SEND_STATE.ATTEMPTING, approval: payload }),
  });
  if (existing) {
    await sr.entities.CaseMessage.update(row.id, {
      intelligence: replyIntelligence({ state: SEND_STATE.ATTEMPTING, approval: payload }),
    }).catch(() => null);
  }

  // 5. The one call that reaches the customer.
  let sent;
  try {
    sent = await sendFn(accessToken, {
      raw: mime,
      threadId: gmailThreadIdOf(customerCase),
    });
  } catch (e) {
    const message = e?.message || String(e);
    const failed = await sr.entities.CaseMessage.update(row.id, {
      intelligence: replyIntelligence({
        state: SEND_STATE.FAILED,
        approval: payload,
        extra: { error: String(message).slice(0, 500), failed_at: new Date().toISOString() },
      }),
    }).catch(() => null);
    return {
      ok: false,
      send_failed: true,
      error: message,
      // The trace outlives the request. This is the field the case surface
      // reads to show an unanswered customer.
      message: failed || row,
    };
  }

  // 6. Record that it sent — and only now is `sent_by_system` true.
  const recorded = await sr.entities.CaseMessage.update(row.id, {
    intelligence: replyIntelligence({
      state: SEND_STATE.SENT,
      approval: payload,
      extra: {
        gmail_message_id: sent?.id || null,
        gmail_thread_id: sent?.threadId || null,
        sent_at: new Date().toISOString(),
      },
    }),
  }).catch(() => null);

  await sr.entities.CustomerCase.update(customerCase.id, {
    last_message_at: new Date().toISOString(),
  }).catch(() => null);

  return {
    ok: true,
    sent: true,
    message: recorded || row,
    gmail_message_id: sent?.id || null,
    gmail_thread_id: sent?.threadId || null,
  };
}

/**
 * The case's own Gmail thread, if it has one.
 *
 * `channel_thread_id` is namespaced (`email:18f0a…`) because a case can come
 * from any channel; Gmail wants the bare id.
 */
export function gmailThreadIdOf(customerCase) {
  const raw = String(customerCase?.channel_thread_id || "").trim();
  if (!raw) return null;
  return raw.startsWith("email:") ? raw.slice("email:".length) : raw;
}

/**
 * The RFC 5322 `Message-ID` of the inbound the customer actually sent.
 *
 * Newest inbound (or escalation — ingest stores a human-request as that kind)
 * that carried a header wins: a follow-up is what we are answering. Null when
 * no stored message has one — the reply then goes without `In-Reply-To`
 * rather than with a manufactured header that threads nothing.
 *
 * @param {object} sr
 * @param {object} customerCase
 * @returns {Promise<string|null>}
 */
export async function inboundRfcMessageId(sr, customerCase) {
  if (!customerCase?.id || typeof sr?.entities?.CaseMessage?.filter !== "function") return null;
  const rows = await sr.entities.CaseMessage
    .filter({ case_id: customerCase.id }, "-created_date", 50)
    .catch(() => []);
  const withHeader = (rows || []).filter((m) => {
    const kind = String(m.kind || "");
    if (kind !== "inbound" && kind !== "escalation") return false;
    return Boolean(String(m.intelligence?.message_id_header || "").trim());
  });
  if (!withHeader.length) return null;
  const dated = withHeader.filter((m) => m.created_date);
  const pool = dated.length ? dated : withHeader;
  pool.sort((a, b) => Date.parse(b.created_date || 0) - Date.parse(a.created_date || 0));
  return String(pool[0].intelligence.message_id_header).trim();
}
