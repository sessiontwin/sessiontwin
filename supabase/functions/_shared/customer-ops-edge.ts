/**
 * Customer Ops on Edge — THE-COMPANY.md §19 §21 §26 §38.
 *
 * Thin port of `base44/shared/customer-ops.js` law. Not Gmail-as-live.
 * Not five business days. Not a live inbox.
 *
 *   Case ≠ mission. A case id is never a mission id.
 *   Send-mail is refused unless Judgment approved *this case*.
 *   Missing Gmail table / OAuth → omit or 503. Never `[]` that looks like
 *   an empty inbox.
 *
 * Pure: already-known rows in → refuse / omit / link out. No I/O. No tokens.
 */

export const KIND_CASE = "customer_case";
export const KIND_MISSION = "mission";
export const KIND_CASE_REPLY = "case_reply";

export const CASE_NOT_MISSION = "a case is not a mission";
export const SEND_REQUIRES_JUDGMENT = "send-mail is refused unless Judgment approved";
export const MISSION_JUDGMENT_IS_NOT_SEND = "a mission Judgment is not a case send approval";

export const JUDGMENT_APPROVE = "approve";

function missingRelation(
  err: { message?: string; code?: string } | null | undefined,
  tableHint: string,
): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  if (code === "42P01" || code === "PGRST205") return true;
  if (msg.includes("schema cache") || msg.includes("could not find the table")) return true;
  return msg.includes(tableHint) && msg.includes("does not exist");
}

/** PostgREST / Postgres absence of Gmail connection or message tables. */
export function isMissingGmailRelation(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  if (missingRelation(err, "gmail")) return true;
  const msg = String(err.message || "").toLowerCase();
  return (
    (msg.includes("gmail") || msg.includes("mail_connection") || msg.includes("google_oauth"))
    && (msg.includes("schema cache") || msg.includes("does not exist") || msg.includes("could not find"))
  );
}

/** PostgREST / Postgres absence of customer_cases. */
export function isMissingCustomerCasesRelation(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  if (missingRelation(err, "customer_cases")) return true;
  const msg = String(err.message || "").toLowerCase();
  return (
    (msg.includes("customer_cases") || msg.includes("customer_case"))
    && (msg.includes("schema cache") || msg.includes("does not exist") || msg.includes("could not find"))
  );
}

export type IdRow = { id?: unknown };

function asId(value: unknown): string {
  return String(value ?? "").trim();
}

export type MissionLookupOk = { ok: true; mission: IdRow };
export type MissionLookupRefuse = {
  ok: false;
  error: string;
  status: number;
  kind: typeof KIND_CASE | typeof KIND_MISSION;
  case_id?: string;
};

/**
 * Resolve a mission id. A case id is refused by name — never treated as a
 * mission, never linked as one, never sent as one.
 */
export function asMissionId(
  id: unknown,
  world: { cases?: IdRow[] | null; missions?: IdRow[] | null } = {},
): MissionLookupOk | MissionLookupRefuse {
  const sid = asId(id);
  if (!sid) {
    return { ok: false, error: "mission id is required", status: 400, kind: KIND_MISSION };
  }
  const hitCase = (world.cases || []).find((c) => asId(c?.id) === sid);
  if (hitCase) {
    return {
      ok: false,
      error: CASE_NOT_MISSION,
      status: 400,
      kind: KIND_CASE,
      case_id: sid,
    };
  }
  const mission = (world.missions || []).find((m) => asId(m?.id) === sid);
  if (!mission) {
    return { ok: false, error: "mission not found", status: 404, kind: KIND_MISSION };
  }
  return { ok: true, mission };
}

export type LinkOk = {
  ok: true;
  case_id: string;
  mission_id: string;
  linked_mission_ids: string[];
};
export type LinkRefuse = { ok: false; error: string; status: number };

/**
 * Link a case TO a mission. Identities stay distinct. The case id is never
 * written into `linked_mission_ids`.
 */
export function linkCaseToMission(
  customerCase: { id?: unknown; linked_mission_ids?: unknown } | null | undefined,
  mission: { id?: unknown } | null | undefined,
): LinkOk | LinkRefuse {
  const caseId = asId(customerCase?.id);
  const missionId = asId(mission?.id);
  if (!caseId) return { ok: false, error: "customer case is required", status: 400 };
  if (!missionId) return { ok: false, error: "mission is required", status: 400 };
  if (caseId === missionId) {
    return { ok: false, error: CASE_NOT_MISSION, status: 400 };
  }
  const prior = Array.isArray(customerCase?.linked_mission_ids)
    ? customerCase.linked_mission_ids.map(asId).filter(Boolean)
    : [];
  const linked = [...new Set([...prior, missionId])].filter((id) => id !== caseId);
  return {
    ok: true,
    case_id: caseId,
    mission_id: missionId,
    linked_mission_ids: linked,
  };
}

export type JudgmentRow = {
  id?: unknown;
  answered?: unknown;
  answer?: unknown;
  case_id?: unknown;
  mission_id?: unknown;
  kind?: unknown;
};

export type SendGateOk = {
  ok: true;
  case_id: string;
  judgment_id: string | null;
};
export type SendGateRefuse = {
  ok: false;
  error: string;
  status: number;
  reason:
    | "case_required"
    | "judgment_required"
    | "case_is_not_mission"
    | "mission_approval_is_not_send"
    | "judgment_other_case";
};

/**
 * Send-mail gate. Judgment must have approved THIS case.
 *
 * A mission Approval is not a send approval (§19 / §21). No token is minted
 * here — this layer only refuses. Transport stays unwired until Gmail OAuth
 * is actually on Edge.
 */
export function gateSendMail(input: {
  caseId?: unknown;
  judgment?: JudgmentRow | null;
} = {}): SendGateOk | SendGateRefuse {
  const caseId = asId(input.caseId);
  if (!caseId) {
    return { ok: false, status: 400, reason: "case_required", error: "customer case is required" };
  }

  const judgment = input.judgment;
  const approved = Boolean(
    judgment
    && judgment.answered === true
    && String(judgment.answer || "") === JUDGMENT_APPROVE,
  );
  if (!approved) {
    return {
      ok: false,
      status: 403,
      reason: "judgment_required",
      error: SEND_REQUIRES_JUDGMENT,
    };
  }

  const judgmentMissionId = asId(judgment?.mission_id);
  if (judgmentMissionId && judgmentMissionId === caseId) {
    return {
      ok: false,
      status: 400,
      reason: "case_is_not_mission",
      error: CASE_NOT_MISSION,
    };
  }

  const judgmentCaseId = asId(judgment?.case_id);
  if (!judgmentCaseId) {
    return {
      ok: false,
      status: 403,
      reason: "mission_approval_is_not_send",
      error: MISSION_JUDGMENT_IS_NOT_SEND,
    };
  }
  if (judgmentCaseId !== caseId) {
    return {
      ok: false,
      status: 403,
      reason: "judgment_other_case",
      error: "approval belongs to another case",
    };
  }
  if (String(judgment?.kind || "") === KIND_MISSION) {
    return {
      ok: false,
      status: 403,
      reason: "mission_approval_is_not_send",
      error: MISSION_JUDGMENT_IS_NOT_SEND,
    };
  }

  return {
    ok: true,
    case_id: caseId,
    judgment_id: asId(judgment?.id) || null,
  };
}

export type GmailInboxOmitted = {
  omitted: true;
  reason: "not_on_tip" | "not_configured";
  status: 503;
  error: string;
};
export type GmailInboxLoaded = {
  omitted: false;
  messages: unknown[];
};
export type GmailInboxResult = GmailInboxOmitted | GmailInboxLoaded;

/**
 * Inbox scan. Missing table or OAuth is omit/503.
 *
 * Callers that default a failed read to `[]` still must not leak that array:
 * this function ignores `messages` unless Gmail is on tip AND configured.
 */
export function gmailInboxScan(input: {
  error?: { message?: string; code?: string } | null;
  onTip?: boolean;
  oauthConfigured?: boolean;
  messages?: unknown[] | null;
} = {}): GmailInboxResult {
  if (input.error && isMissingGmailRelation(input.error)) {
    return {
      omitted: true,
      reason: "not_on_tip",
      status: 503,
      error: "Gmail is not on tip",
    };
  }
  if (input.onTip !== true) {
    return {
      omitted: true,
      reason: "not_on_tip",
      status: 503,
      error: "Gmail OAuth is not on Edge",
    };
  }
  if (input.oauthConfigured !== true) {
    return {
      omitted: true,
      reason: "not_configured",
      status: 503,
      error: "Gmail OAuth is not configured",
    };
  }
  if (!Array.isArray(input.messages)) {
    return {
      omitted: true,
      reason: "not_configured",
      status: 503,
      error: "Gmail inbox could not be read",
    };
  }
  return { omitted: false, messages: input.messages };
}

export type CustomerOpsOmitted = {
  omitted: true;
  reason: "not_on_tip" | "cases_omitted";
};
export type CustomerOpsLoaded = {
  omitted: false;
  customer_ops: { cases: unknown[] };
};
export type CustomerOpsPayload = CustomerOpsOmitted | CustomerOpsLoaded;

/**
 * OS payload. If cases were not loaded (missing table, or the key omitted),
 * do not emit `customer_ops.cases: []` — that reads as an empty inbox.
 */
export function customerOpsForOs(input: {
  cases?: unknown[] | null;
  casesError?: { message?: string; code?: string } | null;
} = {}): CustomerOpsPayload {
  if (input.casesError && isMissingCustomerCasesRelation(input.casesError)) {
    return { omitted: true, reason: "not_on_tip" };
  }
  if (!Array.isArray(input.cases)) {
    return { omitted: true, reason: "cases_omitted" };
  }
  return { omitted: false, customer_ops: { cases: input.cases } };
}
