/**
 * SUPPORT CASES — THE SERVER HALF OF STAGE 1 (docs/loop/COMPANY-OS-PLAN.md).
 *
 * A customer writes and a case opens. The support employee drafts a reply. A
 * check that is not the drafter reads the draft (the installed `ReplyCheck`). The
 * founder approves it in Needs You. The reply leaves through the one connector
 * door (`support-connector.ts`), exactly once, and the case closes with a
 * verdict the rows decide. The five workspace actions below are the whole
 * loop, and their shapes are the contract `src/lib/support-cases-api.js`
 * states:
 *
 *   case_intake        → { ok, opened, already_open }
 *   case_list          → { ok, cases, truncated }
 *   case_draft         → { ok, draft, check, approval_id, next }
 *                        or 422 { reason: "draft_refused_by_check", draft, check }
 *                        or 503 "reply_check_not_installed" / 500 "reply_check_failed"
 *   case_send_approved → { ok, sent, already_sent?, connector } or a refusal
 *   case_close         → { ok, case }
 *
 * Every function takes `(sr, ctx, args)` and returns `{ status, body }`. The
 * handler in `workspace/index.ts` gates the principal before it calls one;
 * nothing here decides who may ask.
 *
 * THE WORDS ARE THE PANEL'S. A draft's status is one of `refused`,
 * `awaiting_approval`, `denied`, `sending`, `sent`, `send_failed` — the six
 * `replyStageFor` (src/lib/support-cases-api.js) already reads — and a case's
 * verdict is PASS, FAIL or UNVERIFIED. No other word is written.
 *
 * ONE COMPANY. Every chain carries `.eq("workspace_id", workspaceId)` or writes
 * `workspace_id: workspaceId` inline, and another company's case or draft id
 * reads as absent: 404 "no such case". The service role bypasses row level
 * security, so these filters are the boundary on this path.
 *
 * THE SEND DOOR OPENS ONCE, AND ONLY ON THEM YES. `caseSendApproved` refuses
 * unless the draft's own approvals row was answered `approve` by a human
 * (`answered_by = 'human'`, which only their browser session can write), the
 * body still hashes to what the user approved, and a conditional update moved the
 * draft from `awaiting_approval` (or `send_failed`) to `sending`. Two sends
 * racing for one draft: one claim wins and the other reads `sent` or
 * `sending`, never a second send.
 *
 * WHAT A PASS ON A CASE MEANS. The connector acknowledged the send and the
 * outbound message is on the timeline. Whether the reply reached the
 * customer's inbox is NOT_MEASURED, and the verdict reason says so in words.
 *
 * WHAT A FAILED SEND MEANS, IN TWO SHAPES. A connector that returns
 * `{ ok: false }` said it sent nothing: the draft becomes `send_failed`, the
 * answer is 502 `send_failed`, and a retry is allowed. A connector that THROWS
 * may or may not have sent: the draft stays `sending` with the unknown outcome
 * written in `send_error`, the answer is 502 `send_outcome_unknown`, and it is
 * never retried, because a retry could send the reply twice. The case can
 * close, and its verdict is UNVERIFIED. A `sending` row with no outcome
 * written whose last write is older than `SEND_IN_FLIGHT_MS` is read the same
 * way: no Edge request lives that long, so nothing is in flight.
 *
 * THEM NO IS A STATUS. A draft whose question the user answered `deny` in their own
 * session moves `awaiting_approval → denied` (a conditional update) the next
 * time a draft, close, send or list reads it, and the case can take a new
 * draft. A question answered by anything other than them, or a question that is
 * gone, moves nothing: the draft stays `awaiting_approval`, the list reports
 * its approval as `unknown`, a send is refused (403 `approval_not_human`, 409
 * `approval_missing`), and the case may close with FAIL.
 *
 * A CLOSE WAITS ONLY FOR WHAT IS STILL MOVING: a question the user has not answered,
 * or a send in flight. Every other state closes, with the verdict
 * `caseVerdictFromRows` reads. An approved reply that was never sent stays as
 * it is on the closed case, and a send on a closed case is 409 `case_closed`.
 *
 * CLOSE AND SEND DO NOT PASS EACH OTHER. A send writes `sending` and then
 * reads the case; a close writes `closed` and then reads the drafts. Whichever
 * reads second sees the other's write and undoes its own (the send puts its
 * claim back, the close re-opens the case), so a reply does not leave a case
 * whose verdict was decided without it. Both can back off at once; neither
 * proceeds blind. Measured by staging each crossing on the supabase-fake
 * (support-cases-probe.mjs); two real concurrent requests on Postgres are
 * NOT_MEASURED.
 */

import {
  CONNECTOR_NOT_CONFIGURED_ERROR,
  resolveSupportConnector,
  type SupportInboundMessage,
} from "./support-connector.ts";
import { charLength, sliceChars, unstorableText } from "./char-length.ts";
import { readRefusal, type ReadFault } from "./read-or-refuse.ts";

// deno-lint-ignore no-explicit-any
export type SupportClient = { from: (table: string) => any };

export type SupportCtx = {
  workspaceId: string;
  email: string;
  /** The approvals row carries these, as every other approvals insert does. */
  ownerEmail?: string | null;
  memberEmails?: string[];
  aclEpoch?: number;
  /** The company's name, for the template's signature line. */
  companyName?: string | null;
};

export type SupportResult = { status: number; body: Record<string, unknown> };

/* ── the check a draft must pass, installed, never imported ──────────────────
 *
 * The reply honesty check is its own module (`case-reply-honesty.ts`, BACKLOG
 * #137/#145). This module does not import it; the function that serves the
 * case actions installs it, through one door, the way the connector is
 * (`support-connector.ts`):
 *
 *   · Installed: `workspace/index.ts`, the only function that serves the
 *     `case_*` actions, makes the one top-level installReplyCheck call with
 *     the name "case-reply-honesty" and that module's draftReplyFromTemplate
 *     and checkReplyDraft. No other file under `supabase/functions` installs a
 *     check (supabase/test/the-reply-check-is-installed-where-case-drafts-are-served.test.mjs
 *     counts the calls, and its probe drafts through the real handler).
 *   · Nothing installed (a function that never makes that call, or a test
 *     that uninstalls it): `case_draft` answers 503
 *     `reply_check_not_installed`. No draft row, no Needs You question,
 *     nothing sent.
 *   · A check that throws, or answers in a shape this module cannot read, is
 *     500 `reply_check_failed`, with nothing stored and nothing asked.
 *
 * The body's normal form, its fingerprint and the length the table holds are
 * this module's, because the send re-hashes what the draft stored.
 * `case-reply-honesty.ts` keeps its own copies (normalizeReplyBody,
 * bodyFingerprint, REPLY_BODY_MAX), so that it imports nothing but
 * `char-length.ts`; a row in
 * supabase/test/a-support-reply-may-not-promise-or-invent.test.mjs proves the
 * two give identical outputs on a fixed set of bodies.
 */

/** The longest reply body a draft row is written with. */
export const REPLY_BODY_MAX = 700;

/** CRLF to LF, trailing spaces and tabs removed per line, trimmed. */
export function normalizeReplyBody(body: unknown): string {
  return String(body ?? "").replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim();
}

/** SHA-256 hex of the normalized body. */
export async function bodyFingerprint(body: unknown): Promise<string> {
  const data = new TextEncoder().encode(normalizeReplyBody(body));
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type ReplyCheckVerdict = "PASS" | "FAIL" | "UNVERIFIED";
export type ReplyCheckFinding = { rule: string; excerpt?: string; why?: string };
export type ReplyCheckAnswer = { verdict: ReplyCheckVerdict; findings: ReplyCheckFinding[] };
export type ReplyTemplateFacts = {
  customerName?: string | null;
  subject?: string | null;
  caseNumber?: string | number | null;
  agentName?: string | null;
  companyName?: string | null;
};
export type ReplyCheck = {
  /** Who checks, for the logs and the probe. */
  name: string;
  /** The support employee's draft when the user gives no text of their own. */
  draftReplyFromTemplate: (facts: ReplyTemplateFacts) => string;
  /** Grade one draft against what the customer wrote and what the case records. */
  checkReplyDraft: (input: {
    body: string;
    inbound: string[];
    caseFacts: Record<string, string | null>;
  }) => { verdict: string; findings: unknown };
};

export const REPLY_CHECK_NOT_INSTALLED_ERROR =
  "No check is installed to read a reply before it is put to you, so no draft was made, nothing went to Needs You, and nothing was sent.";

const REPLY_VERDICTS: readonly string[] = ["PASS", "FAIL", "UNVERIFIED"];
let installedCheck: ReplyCheck | null = null;

/** The installed check, or null. */
export function resolveReplyCheck(): ReplyCheck | null {
  return installedCheck;
}

/**
 * Install the check every draft must pass. A value without a name and both
 * functions throws a TypeError and leaves whatever was installed before.
 */
export function installReplyCheck(c: ReplyCheck): ReplyCheck {
  if (
    !c || typeof c !== "object" || typeof c.name !== "string" || !c.name.trim() ||
    typeof c.draftReplyFromTemplate !== "function" || typeof c.checkReplyDraft !== "function"
  ) {
    throw new TypeError("installReplyCheck: a check needs a name, draftReplyFromTemplate and checkReplyDraft");
  }
  installedCheck = c;
  return c;
}

export function uninstallReplyCheck(): void {
  installedCheck = null;
}

/** The check's answer when it is one this module can read, else null. */
function readCheckAnswer(raw: unknown): ReplyCheckAnswer | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { verdict?: unknown; findings?: unknown };
  if (typeof r.verdict !== "string" || !REPLY_VERDICTS.includes(r.verdict)) return null;
  if (!Array.isArray(r.findings)) return null;
  const findings: ReplyCheckFinding[] = [];
  for (const f of r.findings) {
    if (!f || typeof f !== "object" || typeof (f as { rule?: unknown }).rule !== "string") return null;
    const x = f as { rule: string; excerpt?: unknown; why?: unknown };
    findings.push({
      rule: sliceChars(x.rule, 40),
      ...(x.excerpt === undefined ? {} : { excerpt: sliceChars(String(x.excerpt), 300) }),
      ...(x.why === undefined ? {} : { why: sliceChars(String(x.why), 300) }),
    });
  }
  /* A PASS that names a finding is two answers at once: not a PASS. */
  if (r.verdict === "PASS" && findings.length > 0) return null;
  return { verdict: r.verdict as ReplyCheckVerdict, findings };
}

/** The approvals row's `raised_by`, and the pattern prefix that makes it unique. */
export const CASE_DRAFT_RAISED_BY = "support:case_draft";
export const CASE_REPLY_PATTERN_PREFIX = "case_reply:";

/** Every status a draft row is written with. `replyStageFor` reads each one. */
export const DRAFT_STATUSES = Object.freeze([
  "refused",
  "awaiting_approval",
  "denied",
  "sending",
  "sent",
  "send_failed",
] as const);

/** Every verdict a closed case is written with. */
export const CASE_VERDICTS = Object.freeze(["PASS", "FAIL", "UNVERIFIED"] as const);
export type CaseVerdict = typeof CASE_VERDICTS[number];

/** case_list reads one more than it shows, so `truncated` is measured. */
export const CASE_LIST_CAP = 50;
export const MESSAGES_CAP = 2000;
export const DRAFTS_CAP = 1000;
const INBOUND_FOR_CHECK_CAP = 200;
const QUESTION_MAX = 1000;
const CHANNELS = ["email", "form", "internal"] as const;
const LIVE_DRAFT = ["awaiting_approval", "sending"];

/**
 * A `sending` draft whose last write is older than this is not in flight:
 * an Edge request is stopped by the platform's wall-clock limit well before
 * ten minutes (the hosted plan's exact limit is UNVERIFIED from this checkout).
 * Its outcome is unknown, never "not sent".
 */
export const SEND_IN_FLIGHT_MS = 10 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Refusal = { reason: string; error: string } & Record<string, unknown>;

/** A refusal. The reason is written as `reason: "…"` at every call site, so the
 * plane's refusal ratchet (every-refusal-this-plane-can-emit-is-named-somewhere)
 * sees each one. */
function refuse(status: number, r: Refusal): SupportResult {
  const { reason, error, ...extra } = r;
  return { status, body: { ok: false, error, reason, ...extra } };
}

/** A read or write that failed: 500 by default, and the fault is logged, never shown. */
function readFailed(r: {
  reason: string;
  fault: unknown;
  sentence: string;
  status?: number;
  extra?: Record<string, unknown>;
}): SupportResult {
  return {
    status: r.status ?? 500,
    body: {
      ok: false,
      ...readRefusal({ reason: r.reason, fault: (r.fault || null) as ReadFault | null, sentence: r.sentence }),
      ...(r.extra || {}),
    },
  };
}

function noSuchCase(extra: Record<string, unknown> = {}): SupportResult {
  return refuse(404, { reason: "case_not_found", error: "no such case", ...extra });
}

function notDeployed(error: string, extra: Record<string, unknown> = {}): SupportResult {
  return refuse(503, { reason: "cases_not_deployed", error, ...extra });
}

/** PostgREST / Postgres saying the relation is not there (migration not applied). */
function isMissingRelation(error: unknown): boolean {
  const e = (error || {}) as { code?: unknown; message?: unknown };
  const code = String(e.code || "");
  return code === "42P01" || code === "PGRST205"
    || /could not find the table|relation .* does not exist/i.test(String(e.message || ""));
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The short case number a person reads and the template quotes: the id's first eight characters. */
export function caseNumberOf(caseId: unknown): string {
  return sliceChars(String(caseId || ""), 8);
}

function isEmailShaped(s: string): boolean {
  return /^[^@\s]+@[^@\s]+$/.test(s) && charLength(s) >= 3 && charLength(s) <= 320;
}

/* ── case_intake ─────────────────────────────────────────────────────────── */

type IntakeArgs = {
  source?: unknown;
  customer_email?: unknown;
  customer_name?: unknown;
  subject?: unknown;
  body?: unknown;
  channel?: unknown;
};

type CaseFields = {
  channel: string;
  external_id: string | null;
  customer_email: string;
  customer_name: string | null;
  subject: string;
  body: string;
};

/** The fields a case is opened with, or the sentence saying which is wrong. */
function shapeCase(input: {
  channel: unknown;
  external_id: unknown;
  customer_email: unknown;
  customer_name: unknown;
  subject: unknown;
  body: unknown;
}): { ok: true; fields: CaseFields } | { ok: false; error: string } {
  const customerEmail = text(input.customer_email);
  if (!isEmailShaped(customerEmail)) {
    return { ok: false, error: "customer_email must be one email address (3 to 320 characters)" };
  }
  const nameRaw = text(input.customer_name);
  if (charLength(nameRaw) > 200) return { ok: false, error: "customer_name is longer than 200 characters" };
  const subject = text(input.subject);
  if (!subject || charLength(subject) > 300) {
    return { ok: false, error: "subject is required, at most 300 characters" };
  }
  const body = typeof input.body === "string" ? input.body.replace(/\r\n/g, "\n").trim() : "";
  if (!body || charLength(body) > 8000) {
    return { ok: false, error: "body is required, at most 8000 characters" };
  }
  const channelRaw = text(input.channel) || "email";
  if (!(CHANNELS as readonly string[]).includes(channelRaw)) {
    return { ok: false, error: `channel must be one of ${CHANNELS.join(", ")}` };
  }
  const externalRaw = input.external_id == null ? "" : text(input.external_id);
  if (charLength(externalRaw) > 300) return { ok: false, error: "external_id is longer than 300 characters" };
  for (const [field, value] of [["customer_email", customerEmail], ["customer_name", nameRaw], ["subject", subject], ["body", body], ["external_id", externalRaw]] as const) {
    if (unstorableText(value)) return { ok: false, error: `${field} holds a character the database cannot store` };
  }
  return {
    ok: true,
    fields: {
      channel: channelRaw,
      external_id: externalRaw || null,
      customer_email: customerEmail,
      customer_name: nameRaw || null,
      subject,
      body,
    },
  };
}

/** One case plus its inbound message. The case is removed again if the message cannot be written. */
async function openCase(
  sr: SupportClient,
  workspaceId: string,
  f: CaseFields,
): Promise<{ ok: true; row: Record<string, unknown> } | { ok: false; duplicate: boolean; fault: unknown }> {
  const { data: row, error: caseErr } = await sr
    .from("customer_cases")
    .insert({
      workspace_id: workspaceId,
      channel: f.channel,
      external_id: f.external_id,
      customer_email: f.customer_email,
      customer_name: f.customer_name,
      subject: f.subject,
      status: "open",
    })
    .select("*")
    .maybeSingle();
  if (caseErr || !row) {
    return { ok: false, duplicate: String(caseErr?.code || "") === "23505", fault: caseErr };
  }
  const { error: msgErr } = await sr
    .from("case_messages")
    .insert({
      workspace_id: workspaceId,
      case_id: row.id,
      direction: "inbound",
      author: f.customer_email,
      body: f.body,
      external_id: f.external_id,
      draft_id: null,
    });
  if (msgErr) {
    /* A case with no message is a case nobody can answer honestly (the check
     * has nothing to ground the reply in), so it does not stay behind. */
    await sr.from("customer_cases").delete().eq("id", row.id).eq("workspace_id", workspaceId);
    return { ok: false, duplicate: false, fault: msgErr };
  }
  return { ok: true, row: row as Record<string, unknown> };
}

function caseSummary(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    case_number: caseNumberOf(row.id),
    channel: row.channel ?? null,
    external_id: row.external_id ?? null,
    customer_email: row.customer_email ?? null,
    customer_name: row.customer_name ?? null,
    subject: row.subject ?? null,
    status: row.status ?? null,
    created_at: row.created_at ?? null,
  };
}

export async function caseIntake(sr: SupportClient, ctx: SupportCtx, args: IntakeArgs): Promise<SupportResult> {
  const { workspaceId } = ctx;
  const source = text(args.source);

  if (source && source !== "connector" && source !== "manual") {
    return refuse(400, { reason: "unknown_source", error: 'source must be "connector", or absent for a case typed by hand', opened: [] });
  }

  if (source !== "connector") {
    const shaped = shapeCase({
      channel: args.channel,
      external_id: null,
      customer_email: args.customer_email,
      customer_name: args.customer_name,
      subject: args.subject,
      body: args.body,
    });
    if (!shaped.ok) return refuse(400, { reason: "invalid_case", error: shaped.error, opened: [] });
    const opened = await openCase(sr, workspaceId, shaped.fields);
    if (!opened.ok) {
      if (isMissingRelation(opened.fault)) {
        return notDeployed("The support case tables are not on this plane yet. No case was opened.", { opened: [] });
      }
      return readFailed({
        reason: "case_open_failed",
        fault: opened.fault,
        sentence: "The case could not be opened. Nothing was stored; try again.",
        extra: { opened: [] },
      });
    }
    return { status: 200, body: { ok: true, opened: [caseSummary(opened.row)], already_open: [] } };
  }

  const door = resolveSupportConnector();
  if (!door.configured) {
    return refuse(503, {
      reason: "connector_not_configured",
      error: "No support connector is on this plane — Gmail OAuth is not on Edge. No mail was read and no case was opened.",
      opened: [],
    });
  }
  const connector = door.connector;

  let inbox: Awaited<ReturnType<typeof connector.listInbound>>;
  try {
    inbox = await connector.listInbound();
  } catch (e) {
    return refuse(502, {
      reason: "connector_read_failed",
      error: `The connector could not read the inbox: ${sliceChars(String((e as Error)?.message || e), 300)}. No case was opened.`,
      opened: [],
      connector: connector.name,
    });
  }
  if (!inbox.ok) {
    return refuse(502, {
      reason: "connector_read_failed",
      error: `The connector could not read the inbox: ${sliceChars(String(inbox.error || "no reason given"), 300)}. No case was opened.`,
      opened: [],
      connector: connector.name,
    });
  }

  const skipped: Array<{ external_id: string | null; why: string }> = [];
  const candidates: Array<CaseFields> = [];
  const seen = new Set<string>();
  for (const m of (Array.isArray(inbox.messages) ? inbox.messages : []) as SupportInboundMessage[]) {
    const ext = text(m?.external_id);
    if (!ext) {
      skipped.push({ external_id: null, why: "the message carries no external_id, so a re-pull could open it twice" });
      continue;
    }
    if (seen.has(ext)) continue;
    seen.add(ext);
    const shaped = shapeCase({
      channel: "email",
      external_id: ext,
      customer_email: m.from_email,
      customer_name: m.from_name ?? null,
      subject: m.subject,
      body: m.body,
    });
    if (!shaped.ok) {
      skipped.push({ external_id: ext, why: shaped.error });
      continue;
    }
    candidates.push(shaped.fields);
  }

  const alreadyOpen: Array<{ external_id: string; case_id: string | null }> = [];
  let fresh = candidates;
  if (candidates.length) {
    const { data: known, error: knownErr } = await sr
      .from("customer_cases")
      .select("id, external_id")
      .eq("workspace_id", workspaceId)
      .in("external_id", candidates.map((c) => c.external_id));
    if (knownErr) {
      if (isMissingRelation(knownErr)) {
        return notDeployed("The support case tables are not on this plane yet. No case was opened.", { opened: [] });
      }
      return readFailed({
        reason: "cases_read_failed",
        fault: knownErr,
        sentence: "The open cases could not be read, so no case was opened (a re-pull could have opened one twice).",
        extra: { opened: [] },
      });
    }
    const byExt = new Map<string, string>();
    for (const k of (known || []) as Array<Record<string, unknown>>) byExt.set(String(k.external_id), String(k.id));
    fresh = [];
    for (const c of candidates) {
      const existing = byExt.get(String(c.external_id));
      if (existing) alreadyOpen.push({ external_id: String(c.external_id), case_id: existing });
      else fresh.push(c);
    }
  }

  const opened: Array<Record<string, unknown>> = [];
  for (const c of fresh) {
    const out = await openCase(sr, workspaceId, c);
    if (out.ok) {
      opened.push(caseSummary(out.row));
      continue;
    }
    if (out.duplicate) {
      /* Another pull opened it between the read and this insert:
       * `customer_cases_workspace_external_uidx` refused the second row. */
      alreadyOpen.push({ external_id: String(c.external_id), case_id: null });
      continue;
    }
    return readFailed({
      reason: "case_open_failed",
      fault: out.fault,
      sentence: `Opening a case failed after ${opened.length} of ${fresh.length} were opened. The ones listed in opened are real; pull again for the rest.`,
      extra: { opened, already_open: alreadyOpen, skipped, connector: connector.name },
    });
  }

  return {
    status: 200,
    body: { ok: true, connector: connector.name, opened, already_open: alreadyOpen, skipped },
  };
}

/* ── reading a case ──────────────────────────────────────────────────────── */

async function readCase(
  sr: SupportClient,
  workspaceId: string,
  caseId: string,
): Promise<{ row: Record<string, unknown> } | { result: SupportResult }> {
  if (!UUID.test(caseId)) return { result: noSuchCase() };
  const { data, error } = await sr
    .from("customer_cases")
    .select("*")
    .eq("id", caseId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) {
    if (isMissingRelation(error)) {
      return { result: notDeployed("The support case tables are not on this plane yet.") };
    }
    return {
      result: readFailed({ reason: "case_read_failed", fault: error, sentence: "The case could not be read. Nothing was changed; try again." }),
    };
  }
  if (!data) return { result: noSuchCase() };
  return { row: data as Record<string, unknown> };
}

/**
 * Where their decision on a draft stands, read from its approvals row.
 *
 *   pending    the question is in Needs You, unanswered
 *   approved   answered `approve`, by them (`answered_by = 'human'`)
 *   denied     answered `deny`, by them
 *   unknown    the row could not be read, is gone, or was answered by
 *              anything other than them — a machine's answer is not theirs, in
 *              either direction
 */
export function approvalStateOf(
  approval: Record<string, unknown> | null | undefined,
  readable: boolean,
): "pending" | "approved" | "denied" | "unknown" {
  if (!readable || !approval) return "unknown";
  if (approval.answered !== true) return "pending";
  if (approval.answered_by !== "human") return "unknown";
  if (approval.answer === "approve") return "approved";
  if (approval.answer === "deny") return "denied";
  return "unknown";
}

function draftOut(
  d: Record<string, unknown>,
  approvalState: string,
  agentName: string | null,
): Record<string, unknown> {
  return {
    id: d.id,
    case_id: d.case_id,
    status: d.status,
    body: d.body,
    body_sha256: d.body_sha256,
    check_verdict: d.check_verdict,
    check_findings: Array.isArray(d.check_findings) ? d.check_findings : [],
    draft_source: d.draft_source,
    drafted_by: d.drafted_by_agent_id ? { agent_id: d.drafted_by_agent_id, name: agentName } : null,
    approval_id: d.approval_id ?? null,
    approval_state: approvalState,
    external_id: d.external_id ?? null,
    sent_at: d.sent_at ?? null,
    send_error: d.send_error ?? null,
    created_at: d.created_at ?? null,
  };
}

function caseOut(
  row: Record<string, unknown>,
  timeline: Array<Record<string, unknown>>,
  latestDraft: Record<string, unknown> | null,
): Record<string, unknown> {
  return {
    ...caseSummary(row),
    verdict: row.verdict ?? null,
    verdict_reason: row.verdict_reason ?? null,
    close_note: row.close_note ?? null,
    closed_by_email: row.closed_by_email ?? null,
    closed_at: row.closed_at ?? null,
    updated_at: row.updated_at ?? null,
    timeline: timeline.map((m) => ({
      id: m.id,
      direction: m.direction,
      author: m.author,
      body: m.body,
      external_id: m.external_id ?? null,
      draft_id: m.draft_id ?? null,
      created_at: m.created_at ?? null,
    })),
    latest_draft: latestDraft,
  };
}

/**
 * `awaiting_approval → denied`, only if it is still `awaiting_approval`.
 * Zero rows moved is read again: `denied` already (another request moved it)
 * is the same outcome; anything else means the draft moved under this request.
 */
async function markDenied(
  sr: SupportClient,
  workspaceId: string,
  caseId: string,
  draftId: string,
): Promise<{ ok: true } | { ok: false; moved: boolean; fault: unknown }> {
  const { data, error } = await sr
    .from("case_drafts")
    .update({ status: "denied", updated_at: new Date().toISOString() })
    .eq("id", draftId)
    .eq("case_id", caseId)
    .eq("workspace_id", workspaceId)
    .eq("status", "awaiting_approval")
    .select("id");
  if (error) return { ok: false, moved: false, fault: error };
  if (Array.isArray(data) && data.length === 1) return { ok: true };
  const { data: now, error: nowErr } = await sr
    .from("case_drafts")
    .select("id, status")
    .eq("id", draftId)
    .eq("case_id", caseId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (nowErr) return { ok: false, moved: false, fault: nowErr };
  if (now && now.status === "denied") return { ok: true };
  return { ok: false, moved: true, fault: null };
}

/* ── case_list ───────────────────────────────────────────────────────────── */

export async function caseList(sr: SupportClient, ctx: SupportCtx, args: { case_id?: unknown }): Promise<SupportResult> {
  const { workspaceId } = ctx;
  const oneId = text(args.case_id);

  let rows: Array<Record<string, unknown>>;
  let truncated = false;
  if (oneId) {
    const one = await readCase(sr, workspaceId, oneId);
    if ("result" in one) return one.result;
    rows = [one.row];
  } else {
    const { data, error } = await sr
      .from("customer_cases")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false })
      .limit(CASE_LIST_CAP + 1);
    if (error) {
      if (isMissingRelation(error)) {
        return notDeployed("The support case tables are not on this plane yet, so the cases are unknown — not empty.");
      }
      return readFailed({
        reason: "cases_read_failed",
        fault: error,
        sentence: "The cases could not be read. This is unknown, not an empty inbox; try again.",
      });
    }
    const all = (data || []) as Array<Record<string, unknown>>;
    truncated = all.length > CASE_LIST_CAP;
    rows = all.slice(0, CASE_LIST_CAP) as Array<Record<string, unknown>>;
  }
  if (!rows.length) return { status: 200, body: { ok: true, cases: [], truncated: false } };

  const caseIds = rows.map((r) => String(r.id));

  const { data: msgRows, error: msgErr } = await sr
    .from("case_messages")
    .select("*")
    .eq("workspace_id", workspaceId)
    .in("case_id", caseIds)
    .order("created_at", { ascending: true })
    .limit(MESSAGES_CAP + 1);
  if (msgErr) {
    return readFailed({
      reason: "case_messages_read_failed",
      fault: msgErr,
      sentence: "The case timelines could not be read, so the cases are not shown half-empty; try again.",
    });
  }
  const messages = (msgRows || []) as Array<Record<string, unknown>>;
  if (messages.length > MESSAGES_CAP) {
    return refuse(500, {
      reason: "case_messages_over_cap",
      error: `These cases hold more than ${MESSAGES_CAP} messages, so a timeline would be shown cut. Open one case by its case_id.`,
    });
  }

  const { data: draftRows, error: draftErr } = await sr
    .from("case_drafts")
    .select("*")
    .eq("workspace_id", workspaceId)
    .in("case_id", caseIds)
    .order("created_at", { ascending: false })
    .limit(DRAFTS_CAP + 1);
  if (draftErr) {
    return readFailed({
      reason: "case_drafts_read_failed",
      fault: draftErr,
      sentence: "The reply drafts could not be read, so the cases are not shown without them; try again.",
    });
  }
  const drafts = (draftRows || []) as Array<Record<string, unknown>>;
  if (drafts.length > DRAFTS_CAP) {
    return refuse(500, {
      reason: "case_drafts_over_cap",
      error: `These cases hold more than ${DRAFTS_CAP} drafts, so a latest draft could be missed. Open one case by its case_id.`,
    });
  }
  const latestByCase = new Map<string, Record<string, unknown>>();
  for (const d of drafts) {
    const key = String(d.case_id);
    if (!latestByCase.has(key)) latestByCase.set(key, d);
  }
  const latest = [...latestByCase.values()];

  const approvalIds = latest.map((d) => d.approval_id).filter((v) => v != null).map(String);
  const approvals = new Map<string, Record<string, unknown>>();
  let approvalsReadable = true;
  if (approvalIds.length) {
    const { data: apRows, error: apErr } = await sr
      .from("approvals")
      .select("id, answered, answer, answered_by, answered_at")
      .eq("workspace_id", workspaceId)
      .in("id", approvalIds);
    if (apErr) approvalsReadable = false;
    for (const a of (apRows || []) as Array<Record<string, unknown>>) approvals.set(String(a.id), a);
  }

  /* Them no, read here, is written here: the panel shows `denied`, never a
   * question that is no longer waiting. A move that fails leaves the row as
   * it was, and the list still says `denied` for the approval — what the
   * approvals row records. */
  for (const d of latest) {
    if (d.status !== "awaiting_approval" || d.approval_id == null) continue;
    const state = approvalStateOf(approvals.get(String(d.approval_id)), approvalsReadable);
    if (state !== "denied") continue;
    const moved = await markDenied(sr, workspaceId, String(d.case_id), String(d.id));
    if (moved.ok) d.status = "denied";
  }

  const agentIds = [...new Set(latest.map((d) => d.drafted_by_agent_id).filter((v) => v != null).map(String))];
  const agentNames = new Map<string, string | null>();
  if (agentIds.length) {
    const { data: agRows, error: agErr } = await sr
      .from("agents")
      .select("id, display_name")
      .eq("workspace_id", workspaceId)
      .in("id", agentIds);
    if (!agErr) {
      for (const a of (agRows || []) as Array<Record<string, unknown>>) {
        agentNames.set(String(a.id), a.display_name == null ? null : String(a.display_name));
      }
    }
  }

  const cases = rows.map((row) => {
    const id = String(row.id);
    const d = latestByCase.get(id) || null;
    let latestDraft: Record<string, unknown> | null = null;
    if (d) {
      const state = d.approval_id == null
        ? (d.status === "refused" ? "none" : "unknown")
        : approvalStateOf(approvals.get(String(d.approval_id)), approvalsReadable);
      latestDraft = draftOut(d, state, d.drafted_by_agent_id ? agentNames.get(String(d.drafted_by_agent_id)) ?? null : null);
    }
    return caseOut(row, messages.filter((m) => String(m.case_id) === id), latestDraft);
  });

  return { status: 200, body: { ok: true, cases, truncated } };
}

/* ── the live draft of a case ────────────────────────────────────────────── */

/**
 * Where the one live draft of a case (`awaiting_approval` or `sending`) stands.
 *
 *   none              nothing live
 *   awaiting_answer   their question is unanswered — holds a new draft and a close
 *   approved_unsent   them yes is on record, not sent — holds a new draft
 *   denied            the user said no; moved to `denied` by whoever reads it next
 *   not_human         answered by something other than them — never sent; holds
 *                     a new draft, does not hold a close
 *   approval_missing  its question is gone — never sent; holds a new draft,
 *                     does not hold a close
 *   in_flight         a send is running now — holds both
 *   outcome_unknown   a send started and its outcome was never written — holds
 *                     a new draft (it may have gone out); the case may close
 *   fault             a read failed — holds both, because "unread" is not "none"
 */
type LiveDraftState =
  | { kind: "none" }
  | {
    kind:
      | "awaiting_answer"
      | "approved_unsent"
      | "denied"
      | "not_human"
      | "approval_missing"
      | "in_flight"
      | "outcome_unknown";
    row: Record<string, unknown>;
  }
  | { kind: "fault"; reason: string; fault: unknown };

/** A `sending` draft whose outcome is unknown: written, or past the in-flight window. */
export function sendingOutcomeUnknown(row: Record<string, unknown>, nowMs = Date.now()): boolean {
  if (row.send_error != null && String(row.send_error) !== "") return true;
  const at = Date.parse(String(row.updated_at || ""));
  /* An unreadable timestamp is read as in flight: holding the case is the
   * side that cannot let a close pass a running send. */
  if (!Number.isFinite(at)) return false;
  return nowMs - at > SEND_IN_FLIGHT_MS;
}

async function liveDraftState(
  sr: SupportClient,
  workspaceId: string,
  caseId: string,
): Promise<LiveDraftState> {
  const { data, error } = await sr
    .from("case_drafts")
    .select("id, status, approval_id, send_error, updated_at")
    .eq("workspace_id", workspaceId)
    .eq("case_id", caseId)
    .in("status", LIVE_DRAFT)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) return { kind: "fault", reason: "case_drafts_read_failed", fault: error };
  const row = ((data || []) as Array<Record<string, unknown>>)[0] || null;
  if (!row) return { kind: "none" };
  if (row.status === "sending") {
    return { kind: sendingOutcomeUnknown(row) ? "outcome_unknown" : "in_flight", row };
  }
  if (row.approval_id == null) return { kind: "approval_missing", row };
  const { data: approval, error: apErr } = await sr
    .from("approvals")
    .select("id, answered, answer, answered_by")
    .eq("id", String(row.approval_id))
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (apErr) return { kind: "fault", reason: "approval_read_failed", fault: apErr };
  if (!approval) return { kind: "approval_missing", row };
  const a = approval as Record<string, unknown>;
  if (a.answered !== true) return { kind: "awaiting_answer", row };
  if (a.answered_by !== "human") return { kind: "not_human", row };
  if (a.answer === "approve") return { kind: "approved_unsent", row };
  if (a.answer === "deny") return { kind: "denied", row };
  return { kind: "not_human", row };
}

/** Write them no as `denied`, or the refusal that says why it could not be. */
async function settleDenied(
  sr: SupportClient,
  workspaceId: string,
  caseId: string,
  draftId: string,
  doing: string,
): Promise<SupportResult | null> {
  const out = await markDenied(sr, workspaceId, caseId, draftId);
  if (out.ok) return null;
  if (out.moved) {
    return refuse(409, {
      reason: "draft_pending",
      error: `The last reply on this case changed while it was read, so ${doing} did not go ahead. Read the case and try again.`,
      draft_id: draftId,
    });
  }
  return readFailed({
    reason: "case_draft_write_failed",
    fault: out.fault,
    sentence: `You said no to the last reply on this case, and writing that down failed, so ${doing} did not go ahead; try again.`,
  });
}

/* ── case_draft ──────────────────────────────────────────────────────────── */

export async function caseDraft(
  sr: SupportClient,
  ctx: SupportCtx,
  args: { case_id?: unknown; body?: unknown },
): Promise<SupportResult> {
  const { workspaceId } = ctx;
  const found = await readCase(sr, workspaceId, text(args.case_id));
  if ("result" in found) return found.result;
  const theCase = found.row;
  const caseId = String(theCase.id);
  if (theCase.status !== "open") {
    return refuse(409, { reason: "case_closed", error: "This case is closed. A closed case takes no new reply." });
  }

  const live = await liveDraftState(sr, workspaceId, caseId);
  if (live.kind === "fault") {
    return readFailed({
      reason: live.reason,
      fault: live.fault,
      sentence: "The case's last reply could not be read, so no new draft was made; try again.",
    });
  }
  if (live.kind === "awaiting_answer") {
    return refuse(409, {
      reason: "draft_pending",
      error: "A reply on this case is waiting for your answer in Needs You. Answer that one first; if you say no, you can draft a new one.",
      draft_id: live.row.id,
      draft_status: live.row.status,
    });
  }
  if (live.kind === "approved_unsent") {
    return refuse(409, {
      reason: "draft_pending",
      error: "You approved a reply on this case and it has not been sent. Send it, or close the case; no second reply is drafted on top of it.",
      draft_id: live.row.id,
      draft_status: live.row.status,
    });
  }
  if (live.kind === "in_flight") {
    return refuse(409, {
      reason: "draft_pending",
      error: "A reply on this case is being sent right now. Wait for its outcome.",
      draft_id: live.row.id,
      draft_status: live.row.status,
    });
  }
  if (live.kind === "outcome_unknown") {
    return refuse(409, {
      reason: "send_outcome_unknown",
      error: "A send of the last reply on this case started and its outcome was never recorded, so it may have reached the customer. No new reply is drafted on top of it. You can close the case; its verdict will read UNVERIFIED.",
      draft_id: live.row.id,
      draft_status: live.row.status,
    });
  }
  if (live.kind === "not_human") {
    return refuse(409, {
      reason: "approval_not_human",
      error: "The question for the last reply on this case was answered by something other than you, so that reply will never be sent, and no second reply is drafted on top of it. Close the case; its verdict will read FAIL.",
      draft_id: live.row.id,
      draft_status: live.row.status,
    });
  }
  if (live.kind === "approval_missing") {
    return refuse(409, {
      reason: "approval_missing",
      error: "The question for the last reply on this case is no longer in Needs You, so that reply will never be sent, and no second reply is drafted on top of it. Close the case; its verdict will read FAIL.",
      draft_id: live.row.id,
      draft_status: live.row.status,
    });
  }
  if (live.kind === "denied") {
    const blocked = await settleDenied(sr, workspaceId, caseId, String(live.row.id), "the new draft");
    if (blocked) return blocked;
  }

  if (args.body !== undefined && args.body !== null && typeof args.body !== "string") {
    return refuse(400, { reason: "invalid_body", error: "body must be text, or absent to let the support employee draft" });
  }

  const replyCheck = resolveReplyCheck();
  if (!replyCheck) {
    return refuse(503, { reason: "reply_check_not_installed", error: REPLY_CHECK_NOT_INSTALLED_ERROR, draft: null, check: null });
  }

  const { data: agentRows, error: agentErr } = await sr
    .from("agents")
    .select("id, display_name, created_at")
    .eq("workspace_id", workspaceId)
    .eq("department_id", "cs")
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .limit(1);
  if (agentErr) {
    return readFailed({
      reason: "agents_read_failed",
      fault: agentErr,
      sentence: "The support employee could not be looked up, so no draft was made; try again.",
    });
  }
  const agent = ((agentRows || []) as Array<Record<string, unknown>>)[0] || null;
  if (!agent) {
    return refuse(409, {
      reason: "no_support_employee",
      error: "Nobody works in Customer Operations yet. Hire a support employee first; no draft was made.",
    });
  }

  const { data: inboundRows, error: inboundErr } = await sr
    .from("case_messages")
    .select("body, created_at")
    .eq("workspace_id", workspaceId)
    .eq("case_id", caseId)
    .eq("direction", "inbound")
    .order("created_at", { ascending: true })
    .limit(INBOUND_FOR_CHECK_CAP);
  if (inboundErr) {
    return readFailed({
      reason: "case_messages_read_failed",
      fault: inboundErr,
      sentence: "The customer's messages could not be read, so the draft could not be checked; nothing was made.",
    });
  }
  const inbound = ((inboundRows || []) as Array<Record<string, unknown>>).map((m) => String(m.body ?? ""));

  const caseNumber = caseNumberOf(caseId);
  const fromFounder = typeof args.body === "string" && text(args.body) !== "";
  /* The installed check drafts (when the user gave no text) and grades. A throw,
   * or an answer this module cannot read, refuses the draft: nothing is
   * stored, nothing is asked, nothing is sent. */
  const checkName = replyCheck.name;
  const checkFailed = (why: string) => {
    console.error(`[support] reply check ${checkName} failed: ${why}`);
    return refuse(500, {
      reason: "reply_check_failed",
      error: "The check that reads a reply before it is put to you did not give an answer, so no draft was made, nothing went to Needs You, and nothing was sent; try again.",
      draft: null,
      check: null,
    });
  };
  let raw: string;
  if (fromFounder) {
    raw = String(args.body);
  } else {
    let drafted: unknown;
    try {
      drafted = replyCheck.draftReplyFromTemplate({
        customerName: theCase.customer_name == null ? null : String(theCase.customer_name),
        subject: theCase.subject == null ? null : String(theCase.subject),
        caseNumber,
        agentName: agent.display_name == null ? null : String(agent.display_name),
        companyName: ctx.companyName ?? null,
      });
    } catch (e) {
      return checkFailed(`the template threw (${sliceChars(String((e as Error)?.message || e), 200)})`);
    }
    if (typeof drafted !== "string") return checkFailed("the template answered with something other than text");
    raw = drafted;
  }
  if (unstorableText(raw)) return refuse(400, { reason: "invalid_body", error: "body holds a character the database cannot store" });
  const body = normalizeReplyBody(raw);

  let checkRaw: unknown;
  try {
    checkRaw = replyCheck.checkReplyDraft({
      body,
      inbound,
      caseFacts: {
        customer_email: theCase.customer_email == null ? null : String(theCase.customer_email),
        customer_name: theCase.customer_name == null ? null : String(theCase.customer_name),
        subject: theCase.subject == null ? null : String(theCase.subject),
        case_number: caseNumber,
      },
    });
  } catch (e) {
    return checkFailed(`the check threw (${sliceChars(String((e as Error)?.message || e), 200)})`);
  }
  const check = readCheckAnswer(checkRaw);
  if (!check) return checkFailed("the check answered in a shape this module cannot read");
  const sha = await bodyFingerprint(body);
  const draftSource = fromFounder ? "founder" : "template";
  const draftedBy = fromFounder ? null : agent.id;
  const agentName = agent.display_name == null ? null : String(agent.display_name);

  if (check.verdict !== "PASS") {
    /* A body the table cannot hold (empty, or past REPLY_BODY_MAX) is refused
     * without a row: the check's findings are the whole answer. */
    if (!body || charLength(body) > REPLY_BODY_MAX) {
      return refuse(422, {
        reason: "draft_refused_by_check",
        error: "The check refused this reply. It did not go to Needs You, nothing was stored, and nothing was sent.",
        draft: null,
        check,
      });
    }
    const { data: refusedRow, error: refusedErr } = await sr
      .from("case_drafts")
      .insert({
        workspace_id: workspaceId,
        case_id: caseId,
        drafted_by_agent_id: draftedBy,
        draft_source: draftSource,
        body,
        body_sha256: sha,
        check_verdict: check.verdict,
        check_findings: check.findings,
        status: "refused",
      })
      .select("*")
      .maybeSingle();
    if (refusedErr || !refusedRow) {
      return readFailed({
        reason: "case_draft_write_failed",
        fault: refusedErr,
        sentence: "The check refused this reply, and recording the refusal failed. Nothing went to Needs You and nothing was sent.",
        extra: { check },
      });
    }
    return refuse(422, {
      reason: "draft_refused_by_check",
      error: "The check refused this reply. It did not go to Needs You and nothing was sent.",
      draft: draftOut(refusedRow as Record<string, unknown>, "none", fromFounder ? null : agentName),
      check,
    });
  }

  const to = String(theCase.customer_email || "");
  const question = `Send this reply to ${to} (case ${caseNumber})?\n\n${body}`;
  if (charLength(question) > QUESTION_MAX) {
    return refuse(422, {
      reason: "reply_too_long_to_ask",
      error: `This reply and the customer's address together pass the ${QUESTION_MAX}-character limit of a Needs You question, so it could not be put to you whole. Shorten the reply; nothing was stored or sent.`,
      draft: null,
      check,
    });
  }

  /* The approval first, the draft second, so a draft is never awaiting an
   * approval that does not exist. The draft's id is chosen here so the
   * approval can name it: `case_reply:<draft_id>` is unique per draft, so the
   * Twin never folds one reply's yes into a precedent for the next. */
  const draftId = crypto.randomUUID();
  const { data: card, error: cardErr } = await sr
    .from("approvals")
    .insert({
      workspace_id: workspaceId,
      mission_id: null,
      objective_id: null,
      question,
      options: ["approve", "deny"],
      kind: "judgment",
      risk: "high",
      pattern: `${CASE_REPLY_PATTERN_PREFIX}${draftId}`,
      raised_by: CASE_DRAFT_RAISED_BY,
      answered: false,
      proposal: { kind: "case_reply", case_id: caseId, draft_id: draftId, body_sha256: sha },
      owner_email: ctx.ownerEmail || ctx.email,
      workspace_member_emails: ctx.memberEmails || [],
      acl_epoch: Number(ctx.aclEpoch) || 0,
    })
    .select("id")
    .maybeSingle();
  if (cardErr || !card?.id) {
    return readFailed({
      reason: "approval_create_failed",
      fault: cardErr,
      sentence: "The reply passed the check, but it could not be put in Needs You. Nothing was stored or sent; try again.",
      extra: { check },
    });
  }
  const approvalId = String(card.id);

  const { data: draftRow, error: draftErr } = await sr
    .from("case_drafts")
    .insert({
      id: draftId,
      workspace_id: workspaceId,
      case_id: caseId,
      drafted_by_agent_id: draftedBy,
      draft_source: draftSource,
      body,
      body_sha256: sha,
      check_verdict: "PASS",
      check_findings: check.findings,
      status: "awaiting_approval",
      approval_id: approvalId,
    })
    .select("*")
    .maybeSingle();
  if (draftErr || !draftRow) {
    /* The question names a draft that was not stored, so it leaves Needs You. */
    const { error: undoErr } = await sr.from("approvals").delete().eq("id", approvalId).eq("workspace_id", workspaceId);
    const extra = undoErr ? { orphan_approval_id: approvalId } : {};
    if (String(draftErr?.code || "") === "23505") {
      return refuse(409, {
        reason: "draft_pending",
        error: "Another reply on this case reached Needs You first. Answer that one.",
        ...extra,
      });
    }
    return readFailed({
      reason: "case_draft_write_failed",
      fault: draftErr,
      sentence: "The reply passed the check but could not be stored, so it was taken out of Needs You. Nothing was sent; try again.",
      extra,
    });
  }

  return {
    status: 200,
    body: {
      ok: true,
      draft: draftOut(draftRow as Record<string, unknown>, "pending", fromFounder ? null : agentName),
      check,
      approval_id: approvalId,
      next: "The reply is in Needs You. Nothing is sent until you approve it there.",
    },
  };
}

/* ── case_send_approved ──────────────────────────────────────────────────── */

async function readDraft(
  sr: SupportClient,
  workspaceId: string,
  caseId: string,
  draftId: string,
): Promise<{ row: Record<string, unknown> | null } | { fault: unknown }> {
  const { data, error } = await sr
    .from("case_drafts")
    .select("*")
    .eq("id", draftId)
    .eq("case_id", caseId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) return { fault: error };
  return { row: (data || null) as Record<string, unknown> | null };
}

function alreadySent(connectorName: string | null, d: Record<string, unknown>): SupportResult {
  return {
    status: 200,
    body: {
      ok: true,
      sent: false,
      already_sent: true,
      connector: connectorName,
      external_id: d.external_id ?? null,
      sent_at: d.sent_at ?? null,
      next: "This reply was already sent once. It was not sent again.",
    },
  };
}

function sendingRefusal(d: Record<string, unknown>, extra: Record<string, unknown> = {}): SupportResult {
  return refuse(409, {
    reason: "send_outcome_unknown",
    error: sendingOutcomeUnknown(d)
      ? "A send of this reply started and its outcome was never recorded. It is not sent again, because it may already have gone out."
      : "A send of this reply is running now. It is not sent a second time; read the case for its outcome.",
    sent: false,
    ...extra,
  });
}

export async function caseSendApproved(
  sr: SupportClient,
  ctx: SupportCtx,
  args: { case_id?: unknown; draft_id?: unknown },
): Promise<SupportResult> {
  const { workspaceId } = ctx;
  const found = await readCase(sr, workspaceId, text(args.case_id));
  if ("result" in found) return { status: found.result.status, body: { ...found.result.body, sent: false } };
  const theCase = found.row;
  const caseId = String(theCase.id);

  const draftId = text(args.draft_id);
  if (!UUID.test(draftId)) return refuse(404, { reason: "draft_not_found", error: "no such draft on this case", sent: false });
  const first = await readDraft(sr, workspaceId, caseId, draftId);
  if ("fault" in first) {
    return readFailed({
      reason: "case_draft_read_failed",
      fault: first.fault,
      sentence: "The draft could not be read. Nothing was sent; try again.",
      extra: { sent: false },
    });
  }
  const draft = first.row;
  if (!draft) return refuse(404, { reason: "draft_not_found", error: "no such draft on this case", sent: false });

  if (theCase.status !== "open") {
    return refuse(409, {
      reason: "case_closed",
      error: draft.status === "sent"
        ? "This case is closed. Its reply was sent once before it closed, and it was not sent again."
        : "This case is closed, and its verdict was decided without this reply. Nothing was sent.",
      sent: false,
    });
  }
  if (draft.status === "sent") return alreadySent(null, draft);
  if (draft.status === "sending") return sendingRefusal(draft);
  if (draft.status === "refused") {
    return refuse(409, { reason: "draft_refused_by_check", error: "The check refused this draft. It cannot be sent.", sent: false });
  }
  if (draft.status === "denied") {
    return refuse(403, { reason: "approval_denied", error: "You did not approve this reply. Nothing was sent; you can draft a new one.", sent: false });
  }
  if (draft.status !== "awaiting_approval" && draft.status !== "send_failed") {
    return refuse(409, {
      reason: "draft_not_sendable",
      error: `This draft's status is ${sliceChars(String(draft.status ?? "unknown"), 40)}, which no send starts from. Nothing was sent.`,
      sent: false,
    });
  }

  if (draft.approval_id == null) {
    return refuse(409, {
      reason: "approval_missing",
      error: "This reply was never put to you in Needs You, so it is not sent. Nothing was sent.",
      sent: false,
    });
  }
  const { data: approval, error: apErr } = await sr
    .from("approvals")
    .select("*")
    .eq("id", String(draft.approval_id))
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (apErr) {
    return readFailed({
      reason: "approval_read_failed",
      fault: apErr,
      sentence: "Your answer on this reply could not be read, so nothing was sent; try again.",
      extra: { sent: false },
    });
  }
  if (!approval) {
    return refuse(409, {
      reason: "approval_missing",
      error: "The question for this reply is no longer in Needs You, so your answer cannot be read. Nothing was sent.",
      sent: false,
    });
  }
  if (approval.answered !== true) {
    return refuse(409, { reason: "approval_pending", error: "This reply is waiting for your answer in Needs You. Nothing was sent.", sent: false });
  }
  if (approval.answered_by !== "human") {
    return refuse(403, {
      reason: "approval_not_human",
      error: "This reply's question was answered by something other than you. Only your own yes sends a reply; nothing was sent.",
      sent: false,
    });
  }
  if (approval.answer !== "approve") {
    /* Them no is written down now, so the case can take a new draft. Best
     * effort: the refusal stands either way, and the next read tries again. */
    if (draft.status === "awaiting_approval") await markDenied(sr, workspaceId, caseId, draftId);
    return refuse(403, { reason: "approval_denied", error: "You did not approve this reply. Nothing was sent; you can draft a new one.", sent: false });
  }

  const proposal = (approval.proposal && typeof approval.proposal === "object" ? approval.proposal : {}) as Record<string, unknown>;
  if (proposal.kind !== "case_reply" || String(proposal.draft_id || "") !== draftId || String(proposal.case_id || "") !== caseId) {
    return refuse(409, { reason: "body_changed", error: "The answer on record is not for this draft. Nothing was sent.", sent: false });
  }
  const sha = await bodyFingerprint(draft.body);
  if (sha !== String(draft.body_sha256 || "") || sha !== String(proposal.body_sha256 || "")) {
    return refuse(409, { reason: "body_changed", error: "The reply's text is not the text you approved. Nothing was sent.", sent: false });
  }

  const door = resolveSupportConnector();
  if (!door.configured) {
    return refuse(503, { reason: "connector_not_configured", error: CONNECTOR_NOT_CONFIGURED_ERROR, sent: false, connector: null });
  }
  const connector = door.connector;

  const now = new Date().toISOString();
  const { data: claimed, error: claimErr } = await sr
    .from("case_drafts")
    .update({ status: "sending", send_error: null, updated_at: now })
    .eq("id", draftId)
    .eq("case_id", caseId)
    .eq("workspace_id", workspaceId)
    .in("status", ["awaiting_approval", "send_failed"])
    .select();
  if (claimErr) {
    return readFailed({
      reason: "case_draft_claim_failed",
      fault: claimErr,
      sentence: "The reply could not be claimed for sending. Nothing was sent; try again.",
      extra: { sent: false },
    });
  }
  if (!Array.isArray(claimed) || claimed.length === 0) {
    const again = await readDraft(sr, workspaceId, caseId, draftId);
    if ("fault" in again) {
      return readFailed({
        reason: "case_draft_read_failed",
        fault: again.fault,
        sentence: "Another send of this reply moved first, and its outcome could not be read. Nothing was sent from here.",
        extra: { sent: false },
      });
    }
    if (again.row?.status === "sent") return alreadySent(connector.name, again.row);
    if (again.row?.status === "sending") return sendingRefusal(again.row);
    return refuse(409, {
      reason: "draft_not_sendable",
      error: `This reply moved to ${sliceChars(String(again.row?.status ?? "nothing"), 40)} while it was being sent from here. Nothing was sent from here; read the case.`,
      sent: false,
    });
  }

  /* The claim is written; now the case is read again. A close writes `closed`
   * and then reads the drafts, so if it got there first this read sees it,
   * and if it gets there second it sees this claim and re-opens the case. */
  const unclaim = () => sr
    .from("case_drafts")
    .update({ status: draft.status === "send_failed" ? "send_failed" : "awaiting_approval", updated_at: new Date().toISOString() })
    .eq("id", draftId)
    .eq("workspace_id", workspaceId)
    .eq("status", "sending");
  const { data: caseNow, error: caseNowErr } = await sr
    .from("customer_cases")
    .select("id, status")
    .eq("id", caseId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (caseNowErr || !caseNow) {
    await unclaim();
    return readFailed({
      reason: "case_read_failed",
      fault: caseNowErr,
      sentence: "The case could not be read again before sending, so nothing was sent; try again.",
      extra: { sent: false },
    });
  }
  if (caseNow.status !== "open") {
    await unclaim();
    return refuse(409, {
      reason: "case_closed",
      error: "The case was closed while this reply was being sent, and its verdict was decided without it. Nothing was sent.",
      sent: false,
    });
  }

  /* Stays `sending`: the connector neither confirmed nor refused, so the
   * reply may have gone out, and a retry could send it twice. The unknown
   * outcome is written on the draft, so a close reads it as UNVERIFIED
   * rather than waiting on a send that is no longer running. */
  const outcomeUnknown = async (why: string): Promise<SupportResult> => {
    await sr
      .from("case_drafts")
      .update({ send_error: sliceChars(`send outcome unknown: ${why}`, 500), updated_at: new Date().toISOString() })
      .eq("id", draftId)
      .eq("workspace_id", workspaceId)
      .eq("status", "sending");
    return refuse(502, {
      reason: "send_outcome_unknown",
      error: `The connector did not say whether the reply went out (${why}). It is not retried, and no new reply is drafted on top of it; you can close the case, and its verdict will read UNVERIFIED.`,
      sent: false,
      connector: connector.name,
    });
  };

  let result: Awaited<ReturnType<typeof connector.send>>;
  try {
    result = await connector.send({
      to: String(theCase.customer_email || ""),
      subject: sliceChars(`Re: ${String(theCase.subject || "")}`, 300),
      body: String(draft.body),
      case_id: caseId,
      draft_id: draftId,
    });
  } catch (e) {
    return await outcomeUnknown(`the connector stopped without an answer (${sliceChars(String((e as Error)?.message || e), 200)})`);
  }

  /* Only an explicit `{ ok: false }` says nothing went out. Any other answer
   * that is not `{ ok: true }` (null, undefined, a missing or odd `ok`) says
   * neither, so it is read like a throw: the reply may have gone out, and it
   * is never retried. */
  const said = (result && typeof result === "object") ? (result as { ok?: unknown }).ok : undefined;
  if (said !== true && said !== false) {
    return await outcomeUnknown("the connector answered in a shape that does not say whether it sent");
  }

  if (said === false) {
    const why = sliceChars(String((result as { error?: unknown } | null)?.error || "the connector gave no reason"), 500);
    await sr
      .from("case_drafts")
      .update({ status: "send_failed", send_error: why, updated_at: new Date().toISOString() })
      .eq("id", draftId)
      .eq("workspace_id", workspaceId)
      .eq("status", "sending");
    return refuse(502, {
      reason: "send_failed",
      error: `The connector did not send the reply: ${why}. Nothing went out; you may send it again.`,
      sent: false,
      connector: connector.name,
    });
  }

  const externalId = sliceChars(String((result as { external_id?: unknown }).external_id || ""), 300);
  const sentAt = new Date().toISOString();
  const { error: msgErr } = await sr
    .from("case_messages")
    .insert({
      workspace_id: workspaceId,
      case_id: caseId,
      direction: "outbound",
      author: sliceChars(`support, sent through ${connector.name}`, 320),
      body: String(draft.body),
      external_id: externalId || null,
      draft_id: draftId,
    });
  const { data: sentRows, error: sentErr } = await sr
    .from("case_drafts")
    .update({ status: "sent", external_id: externalId || null, sent_at: sentAt, updated_at: sentAt })
    .eq("id", draftId)
    .eq("workspace_id", workspaceId)
    .eq("status", "sending")
    .select();
  const recorded = !msgErr && !sentErr && Array.isArray(sentRows) && sentRows.length === 1;

  return {
    status: 200,
    body: {
      ok: true,
      sent: true,
      connector: connector.name,
      external_id: externalId || null,
      sent_at: sentAt,
      recorded,
      ...(recorded ? {} : {
        record_error: "The connector accepted the reply, and writing that down failed. It is not sent again; the case reads UNVERIFIED until the record agrees.",
      }),
      next: "The connector accepted the reply. Whether it reached the customer's inbox is NOT_MEASURED.",
    },
  };
}

/* ── case_close ──────────────────────────────────────────────────────────── */

/**
 * Why the latest draft of a case was never sent, when the rows alone cannot
 * say: the draft is `awaiting_approval` and its approvals row decides.
 */
export type UnsentWhy = "approved_unsent" | "not_human" | "approval_missing" | "awaiting_answer" | null;

/**
 * The verdict, from the rows alone — never from what a caller says happened.
 *
 *   UNVERIFIED  the rows disagree (a draft `sent` with no outbound message on
 *               the case, or an outbound message whose draft is not `sent`), or
 *               a draft is `sending` (its outcome unknown, or still running).
 *               Checked first: one acknowledged reply does not settle a case
 *               where another may also have gone out.
 *   PASS        a draft is `sent` and its outbound message is on the case.
 *   FAIL        everything else, and the reason names which: nothing drafted,
 *               the check refused it, the user said no, the user approved it and it was
 *               never sent, the connector refused it, or its question was
 *               answered by a machine or is gone.
 */
export function caseVerdictFromRows(
  drafts: Array<Record<string, unknown>>,
  outbound: Array<Record<string, unknown>>,
  opts: { latestUnsentWhy?: UnsentWhy; nowMs?: number } = {},
): { verdict: CaseVerdict; reason: string } {
  const sentIds = new Set<string>();
  for (const d of drafts) if (d.status === "sent") sentIds.add(String(d.id));
  const outboundIds = new Set<string>();
  for (const m of outbound) if (m.draft_id != null) outboundIds.add(String(m.draft_id));

  const sentWithout = [...sentIds].find((id) => !outboundIds.has(id));
  if (sentWithout) {
    return {
      verdict: "UNVERIFIED",
      reason: "A draft is marked sent, and no outbound message on this case records it. Whether a reply went out is UNVERIFIED.",
    };
  }
  const outboundWithout = [...outboundIds].find((id) => !sentIds.has(id));
  if (outboundWithout) {
    return {
      verdict: "UNVERIFIED",
      reason: "An outbound message is recorded for a draft that is not marked sent. Whether the send finished is UNVERIFIED.",
    };
  }
  const sending = drafts.find((d) => d.status === "sending");
  if (sending) {
    const unknown = sendingOutcomeUnknown(sending, opts.nowMs ?? Date.now());
    return {
      verdict: "UNVERIFIED",
      reason: unknown
        ? `A send of a reply started and its outcome was never recorded${sending.send_error ? ` (${sliceChars(String(sending.send_error), 200)})` : ""}. Whether a reply reached the customer is UNVERIFIED.`
        : "A send of a reply was still running when the case closed. Whether a reply reached the customer is UNVERIFIED.",
    };
  }

  const delivered = outbound.find((m) => m.draft_id != null && sentIds.has(String(m.draft_id)));
  if (delivered) {
    const ext = delivered.external_id ? ` (connector id ${sliceChars(String(delivered.external_id), 100)})` : "";
    return {
      verdict: "PASS",
      reason: `The connector acknowledged the reply${ext}, and it is on the case's timeline. Delivery to the customer's inbox is NOT_MEASURED.`,
    };
  }

  const latest = [...drafts].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))[0];
  if (!latest) return { verdict: "FAIL", reason: "No reply was drafted on this case, so nothing was sent." };
  if (latest.status === "refused") {
    return { verdict: "FAIL", reason: "The check refused the last reply on this case, so it never reached Needs You and nothing was sent." };
  }
  if (latest.status === "denied") {
    return { verdict: "FAIL", reason: "You said no to the last reply on this case, and nothing was sent." };
  }
  if (latest.status === "send_failed") {
    return {
      verdict: "FAIL",
      reason: `You approved the last reply, and the connector refused to send it (${sliceChars(String(latest.send_error || "no reason recorded"), 300)}). Nothing was sent.`,
    };
  }
  const why = opts.latestUnsentWhy ?? null;
  if (why === "approved_unsent") {
    return { verdict: "FAIL", reason: "You approved the last reply on this case, and it was never sent. Nothing was sent." };
  }
  if (why === "not_human") {
    return {
      verdict: "FAIL",
      reason: "The question for the last reply was answered by something other than you, so it was never sent. Nothing was sent.",
    };
  }
  if (why === "approval_missing") {
    return { verdict: "FAIL", reason: "The question for the last reply is gone from Needs You, so it was never sent. Nothing was sent." };
  }
  return { verdict: "FAIL", reason: "The last reply on this case was never approved by you, and nothing was sent." };
}

export async function caseClose(
  sr: SupportClient,
  ctx: SupportCtx,
  args: { case_id?: unknown; note?: unknown },
): Promise<SupportResult> {
  const { workspaceId, email } = ctx;
  const found = await readCase(sr, workspaceId, text(args.case_id));
  if ("result" in found) return found.result;
  const theCase = found.row;
  const caseId = String(theCase.id);
  if (theCase.status !== "open") {
    return refuse(409, { reason: "already_closed", error: "This case is already closed. Its verdict stands.", verdict: theCase.verdict ?? null });
  }

  if (args.note !== undefined && args.note !== null && typeof args.note !== "string") {
    return refuse(400, { reason: "invalid_note", error: "note must be text" });
  }
  const note = text(args.note);
  if (charLength(note) > 2000) return refuse(400, { reason: "invalid_note", error: "note is longer than 2000 characters" });
  if (note && unstorableText(note)) return refuse(400, { reason: "invalid_note", error: "note holds a character the database cannot store" });

  const live = await liveDraftState(sr, workspaceId, caseId);
  if (live.kind === "fault") {
    return readFailed({
      reason: live.reason,
      fault: live.fault,
      sentence: "The case's last reply could not be read, so it was not closed; try again.",
    });
  }
  if (live.kind === "awaiting_answer") {
    return refuse(409, {
      reason: "draft_pending",
      error: "A reply on this case is waiting for your answer in Needs You. Answer it there before closing: approve and send it, or say no.",
      draft_id: live.row.id,
      draft_status: live.row.status,
    });
  }
  if (live.kind === "in_flight") {
    return refuse(409, {
      reason: "draft_pending",
      error: "A reply on this case is being sent right now. Close the case once its outcome is recorded.",
      draft_id: live.row.id,
      draft_status: live.row.status,
    });
  }
  if (live.kind === "denied") {
    const blocked = await settleDenied(sr, workspaceId, caseId, String(live.row.id), "the close");
    if (blocked) return blocked;
  }
  /* A draft already `sending` now (its outcome unknown, so not in flight).
   * Any other draft found `sending` after the close was claimed by a send that
   * raced this close, and the close backs off. */
  const sendingBefore = new Set<string>(live.kind === "outcome_unknown" ? [String(live.row.id)] : []);
  const unsentWhy: UnsentWhy = live.kind === "approved_unsent" || live.kind === "not_human" || live.kind === "approval_missing"
    ? live.kind
    : null;

  const { data: draftRows, error: draftErr } = await sr
    .from("case_drafts")
    .select("id, status, send_error, updated_at, created_at")
    .eq("workspace_id", workspaceId)
    .eq("case_id", caseId)
    .order("created_at", { ascending: false })
    .limit(DRAFTS_CAP + 1);
  if (draftErr) {
    return readFailed({
      reason: "case_drafts_read_failed",
      fault: draftErr,
      sentence: "The case's drafts could not be read, so no verdict was decided and it was not closed; try again.",
    });
  }
  if ((draftRows || []).length > DRAFTS_CAP) {
    return refuse(500, {
      reason: "case_drafts_over_cap",
      error: `This case holds more than ${DRAFTS_CAP} drafts, so its verdict could be decided on a cut record. It was not closed.`,
    });
  }
  const { data: outRows, error: outErr } = await sr
    .from("case_messages")
    .select("id, draft_id, external_id")
    .eq("workspace_id", workspaceId)
    .eq("case_id", caseId)
    .eq("direction", "outbound")
    .limit(MESSAGES_CAP + 1);
  if (outErr) {
    return readFailed({
      reason: "case_messages_read_failed",
      fault: outErr,
      sentence: "The case's sent messages could not be read, so no verdict was decided and it was not closed; try again.",
    });
  }
  if ((outRows || []).length > MESSAGES_CAP) {
    return refuse(500, {
      reason: "case_messages_over_cap",
      error: `This case holds more than ${MESSAGES_CAP} sent messages, so its verdict could be decided on a cut record. It was not closed.`,
    });
  }

  const { verdict, reason } = caseVerdictFromRows(
    (draftRows || []) as Array<Record<string, unknown>>,
    (outRows || []) as Array<Record<string, unknown>>,
    { latestUnsentWhy: unsentWhy },
  );
  const closedAt = new Date().toISOString();
  const { data: closedRows, error: closeErr } = await sr
    .from("customer_cases")
    .update({
      status: "closed",
      verdict,
      verdict_reason: sliceChars(reason, 500),
      close_note: note || null,
      closed_by_email: sliceChars(String(email || ""), 320) || null,
      closed_at: closedAt,
      updated_at: closedAt,
    })
    .eq("id", caseId)
    .eq("workspace_id", workspaceId)
    .eq("status", "open")
    .select("*");
  if (closeErr) {
    return readFailed({ reason: "case_close_failed", fault: closeErr, sentence: "The case could not be closed. It is still open; try again." });
  }
  const closed = ((closedRows || []) as Array<Record<string, unknown>>)[0];
  if (!closed) {
    return refuse(409, { reason: "already_closed", error: "This case was closed by another request a moment ago. Its verdict stands." });
  }

  /* The close is written; now the drafts are read again. A send writes
   * `sending` and then reads the case, so a send that claimed before this
   * write is seen here, and the case is put back the way it was. */
  const reopen = () => sr
    .from("customer_cases")
    .update({
      status: "open",
      verdict: null,
      verdict_reason: null,
      close_note: null,
      closed_by_email: null,
      closed_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", caseId)
    .eq("workspace_id", workspaceId)
    .eq("status", "closed")
    .eq("closed_at", closedAt);
  const { data: sendingNow, error: sendingErr } = await sr
    .from("case_drafts")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("case_id", caseId)
    .eq("status", "sending");
  if (sendingErr) {
    const { error: reopenErr } = await reopen();
    return readFailed({
      reason: "case_drafts_read_failed",
      fault: sendingErr,
      sentence: reopenErr
        ? "The case was closed, and whether a send started at the same moment could not be read; re-opening it failed too. Read the case before acting on its verdict."
        : "Whether a send started while the case was closing could not be read, so the case was left open; try again.",
    });
  }
  const raced = ((sendingNow || []) as Array<Record<string, unknown>>).find((d) => !sendingBefore.has(String(d.id)));
  if (raced) {
    const { error: reopenErr } = await reopen();
    return refuse(409, {
      reason: "draft_pending",
      error: reopenErr
        ? "A send of a reply on this case started while it was closing, and re-opening the case failed. Read the case before acting on its verdict."
        : "A send of a reply on this case started while it was closing, so the case was left open. Close it once the send's outcome is recorded.",
      draft_id: raced.id,
      draft_status: "sending",
    });
  }

  return { status: 200, body: { ok: true, case: caseSummaryClosed(closed) } };
}

function caseSummaryClosed(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...caseSummary(row),
    verdict: row.verdict ?? null,
    verdict_reason: row.verdict_reason ?? null,
    close_note: row.close_note ?? null,
    closed_by_email: row.closed_by_email ?? null,
    closed_at: row.closed_at ?? null,
  };
}
