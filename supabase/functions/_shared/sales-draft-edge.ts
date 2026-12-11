/**
 * THE PLANE HALF OF THE SALES DRAFTER: WORK OUT, DRAFTS IN, NOTHING SENT.
 *
 * The worker half is on morning main (7b4544d). On an idle minute it asks
 * this plane for `sales_draft_work`, drafts one short first email per lead it
 * is handed with their own Claude (or, under --demo, morning's scripted
 * drafter), and answers with `sales_draft_submit` (morning
 * lib/sales-draft-tick.js:147, :181). Until these two functions every one of
 * those calls was HTTP 400 `unknown action` (SESSIONTWIN_AUDIT-v2-2026-10-20).
 *
 * THE WIRE CONTRACT — morning lib/sales-draft.js, "THE WIRE CONTRACT":
 *
 *   → { workspace_id, action: "sales_draft_work" }
 *   ← { ok: true, work: null, reason, why }      nothing to draft; `why` is
 *                                                shown to them as is
 *   ← { ok: true, work: { objective_id, step: "first",
 *         offer:  { title, description, price_cents, currency, payment_url },
 *         sender: { name, company }, unsubscribe_line,
 *         leads:  [{ lead_id, name, company, why }] } }
 *
 *   → { workspace_id, action: "sales_draft_submit", objective_id, step,
 *       drafter: "claude" | "script", work_id?, drafts: [{ lead_id, subject, body }] }
 *   ← { ok: true, approval_id, batch_id, step, accepted: [{ lead_id, draft_id }], refused: [] }
 *   ← { ok: false, error, reason, refused? }     a refusal; morning reports
 *                                                `error` as the plane's sentence,
 *                                                and its --demo fallback reads
 *                                                422 `draft_refused_by_check`
 *
 * No lead's email address is ever in the work. `work_id` is not issued and
 * is ignored when echoed.
 *
 * ONE LEAD, ONE CARD, THE WHOLE EMAIL ON IT. The user approves what the user can read —
 * all of it (audit F61, the same rule `propose_plan` keeps). Needs You shows
 * an approval's question and nothing else, the column holds 1000 characters,
 * and one first email is up to 120 + 700 of them. So a batch is one draft,
 * and its card carries the subject and the body whole, exactly as
 * `case_draft` puts a support reply on its card. morning's batch of 1 is a
 * batch: its MAX_LEADS_PER_BATCH is a ceiling, not a floor.
 *
 * A CHECK THAT IS NOT THE DRAFTER (`checkSalesDraft`, sales-draft-check.ts)
 * grades each draft before it is stored. A refused draft is named in the
 * reply and kept nowhere.
 *
 * NOTHING IS SENT. Nothing in this file, or anything it calls, can send an
 * email: there is no transport, no Gmail and no send record on this plane.
 * Them yes keeps the draft `approved`, and the card says in its own words that
 * nothing is sent whatever the user answers.
 *
 * THEIR ANSWER, AND ONLY THEIRS. A batch waits (`awaiting_approval`) until its
 * card is answered. Answered `approve` by them (`answered_by = 'human'`, which
 * only their browser session can write — answer/index.ts) it is `approved`, and
 * that lead is not drafted again. Answered `deny` by them it is `denied`, and
 * that lead waits SALES_DENIED_WAIT_MS before it is drafted again. Answered
 * by anything else (the Twin, a policy, a machine credential), or gone, it is
 * `withdrawn`: nothing on it stands and the lead may be drafted again. The
 * batch is settled when the next `sales_draft_work` or `sales_draft_submit`
 * reads it, by a conditional update that only an `awaiting_approval` row takes.
 *
 * ONE CARD AT A TIME. While a batch waits there is no work
 * (`batch_awaiting_approval`) and a submit is 409; two submits that race past
 * that read are stopped by `sales_batches_one_awaiting_per_workspace`, and the
 * loser takes its own card back.
 *
 * ONE COMPANY. Every chain carries `.eq("workspace_id", workspaceId)` or
 * writes `workspace_id: workspaceId` inline; another company's objective or
 * lead reads as absent. The service role bypasses row level security, so
 * these filters are the boundary on this path.
 *
 * WHO MAY ASK is decided in workspace/index.ts before either function runs:
 * a machine credential (the linked Mac's `stwin_` token or a hosted worker's
 * `stsa_` token), with `mission:enqueue` for the submit — what the
 * neighbouring `propose_plan` asks for — and `workspace:read` AND
 * `mission:enqueue` for the work, because the work door is not only a read:
 * `settleWaiting` writes the batch their answer decided, the submit's write.
 *
 * NOT ON THIS PLANE, AND NOT CLAIMED: a door that writes `sales_offers` or
 * `sales_leads` (until one exists, every company is answered `no_offer` or
 * `no_leads_to_draft`), follow-ups, sending, replies, wins.
 */

import { charLength, overCharLimit, sliceChars, unstorableText } from "./char-length.ts";
import { normalizeReplyBody } from "./case-reply-honesty.ts";
import { readRefusal, readRows, type ReadFault } from "./read-or-refuse.ts";
import { isLiveAgent } from "./agent-retire.ts";
import { checkSalesDraft, DEFAULT_UNSUBSCRIBE_LINE, SALES_BODY_MAX, SALES_SUBJECT_MAX, type SalesFinding } from "./sales-draft-check.ts";

// deno-lint-ignore no-explicit-any
export type SalesDraftClient = { from: (table: string) => any };

export type SalesDraftCtx = {
  workspaceId: string;
  ownerEmail: string | null;
  memberEmails: string[];
  aclEpoch: number;
  /** workspace/index.ts OPEN_OBJECTIVE_STATUSES, passed in rather than copied. */
  openObjectiveStatuses: readonly string[];
  /** Tests only: a fixed clock, and a smaller lead window. */
  nowMs?: number;
  leadsPageSize?: number;
  leadsMaxPages?: number;
};

export type SalesDraftResult = { status: number; body: Record<string, unknown> };

export const SALES_DEPARTMENT = "sales";
export const SALES_BATCH_PATTERN_PREFIX = "sales_batch:";
export const SALES_BATCH_RAISED_BY = "sales_worker";
/** One draft per card, so the card can carry the whole email (header). */
export const SALES_LEADS_PER_BATCH = 1;
/** A lead the user said no to is not drafted again for a week. */
export const SALES_DENIED_WAIT_MS = 7 * 24 * 3600 * 1000;
export const SALES_LEADS_PAGE = 200;
export const SALES_LEADS_MAX_PAGES = 50;
export const SALES_STEPS = Object.freeze(["first"] as const);
export const SALES_DRAFTERS = Object.freeze(["claude", "script"] as const);
export const SALES_BATCH_STATUSES = Object.freeze(["awaiting_approval", "approved", "denied", "withdrawn"] as const);
/** Every `reason` a `work: null` answer carries. */
export const SALES_NO_WORK_REASONS = Object.freeze([
  "no_open_sales_objective",
  "no_offer",
  "no_sales_employee",
  "sales_employee_ambiguous",
  "batch_awaiting_approval",
  "no_leads_to_draft",
  "leads_not_all_read",
] as const);

const QUESTION_MAX = 1000;
const CARD_FOOT = "Nothing is sent, whatever you answer: approve keeps it as approved; deny and this lead waits a week.";

type Row = Record<string, unknown>;

/* ── small helpers ──────────────────────────────────────────────────────── */

/** A refusal. Written as `reason: "…"` at every call site, so the plane's
 * refusal ratchet (every-refusal-this-plane-can-emit-is-named-somewhere) sees
 * each one. */
function refuse(status: number, r: { reason: string; error: string } & Row): SalesDraftResult {
  const { reason, error, ...extra } = r;
  return { status, body: { ok: false, error, reason, ...extra } };
}

/** `work: null`, with the plane's reason and the sentence the user is shown. */
function none(r: { reason: string; why: string }): SalesDraftResult {
  return { status: 200, body: { ok: true, work: null, reason: r.reason, why: r.why } };
}

/** PostgREST / Postgres saying the relation is not there (migration not applied). */
function isMissingRelation(error: unknown): boolean {
  const e = (error || {}) as { code?: unknown; message?: unknown };
  const code = String(e.code || "");
  return code === "42P01" || code === "PGRST205"
    || /could not find the table|relation .* does not exist/i.test(String(e.message || ""));
}

/** A read or write that failed: 500, the fault logged and never shown — or
 * 503 when the sales relations are not on this plane at all. */
function failed(kind: "read" | "write", fault: unknown, sentence: string): SalesDraftResult {
  if (isMissingRelation(fault)) {
    return refuse(503, {
      reason: "sales_not_deployed",
      error: "The sales tables are not on this plane yet, so nothing was read, stored or sent.",
    });
  }
  const r = kind === "read"
    ? readRefusal({ reason: "sales_read_failed", fault: (fault || null) as ReadFault | null, sentence })
    : readRefusal({ reason: "sales_write_failed", fault: (fault || null) as ReadFault | null, sentence });
  return { status: 500, body: { ok: false, ...r } };
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function nowOf(ctx: SalesDraftCtx): number {
  return typeof ctx.nowMs === "number" && Number.isFinite(ctx.nowMs) ? ctx.nowMs : Date.now();
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ── what both doors read: the objective, the offer, the employee ───────── */

type Ground =
  | { kind: "result"; result: SalesDraftResult }
  | { kind: "none"; result: SalesDraftResult }
  | { kind: "ok"; objective: Row; offer: Row; agent: Row };

/**
 * The open sales objective (the oldest, or the one `objectiveId` names), the
 * offer, and the live Sales employee who owns it. `none` is a fact about the
 * company, answered as `work: null` by the work door and as a refusal by the
 * submit door; `result` is a failed read.
 */
async function readGround(sr: SalesDraftClient, ctx: SalesDraftCtx, objectiveId?: string): Promise<Ground> {
  const { workspaceId } = ctx;
  let q = sr.from("objectives").select("id, statement, owner_agent_id, created_at")
    .eq("workspace_id", workspaceId).eq("department_id", SALES_DEPARTMENT).in("status", [...ctx.openObjectiveStatuses]);
  if (objectiveId !== undefined) q = q.eq("id", objectiveId);
  const objectives = await readRows<Row>(q.order("created_at", { ascending: true }).order("id", { ascending: true }).limit(1));
  if (objectives.error) return { kind: "result", result: failed("read", objectives.error, "The sales objective could not be read. No work was handed out and nothing was stored.") };
  const objective = objectives.rows[0] || null;
  if (!objective) {
    return objectiveId !== undefined
      ? { kind: "result", result: refuse(404, { reason: "objective_not_found", error: "There is no open sales objective with that id in this company. Nothing was stored." }) }
      : { kind: "none", result: none({ reason: "no_open_sales_objective", why: "There is no open objective in Sales." }) };
  }

  const offers = await readRows<Row>(sr.from("sales_offers").select("*").eq("workspace_id", workspaceId).limit(1));
  if (offers.error) return { kind: "result", result: failed("read", offers.error, "The offer could not be read. No work was handed out and nothing was stored.") };
  const offer = offers.rows[0] || null;
  if (!offer) {
    return objectiveId !== undefined
      ? { kind: "result", result: refuse(409, { reason: "no_offer", error: "The founder has not written their offer, so no email can be put to them. Nothing was stored." }) }
      : { kind: "none", result: none({ reason: "no_offer", why: "The founder has not written their offer yet." }) };
  }

  const agents = await readRows<Row>(sr.from("agents").select("id, display_name, status, hire_phase, department_id")
    .eq("workspace_id", workspaceId).eq("department_id", SALES_DEPARTMENT));
  if (agents.error) return { kind: "result", result: failed("read", agents.error, "The Sales employee could not be looked up. No work was handed out and nothing was stored.") };
  const live = agents.rows.filter((a) => isLiveAgent(a as never));
  const owner = objective.owner_agent_id ? String(objective.owner_agent_id) : null;
  const agent = owner ? live.find((a) => String(a.id) === owner) || null : live.length === 1 ? live[0] : null;
  if (!agent) {
    const ambiguous = !owner && live.length > 1;
    const why = ambiguous
      ? "More than one Sales employee could own this objective; the founder assigns it."
      : owner ? "The objective's owner is not a live Sales employee." : "Nobody works in Sales yet.";
    if (objectiveId !== undefined) {
      return {
        kind: "result",
        result: ambiguous
          ? refuse(409, { reason: "sales_employee_ambiguous", error: `${why} Nothing was stored.` })
          : refuse(409, { reason: "no_sales_employee", error: `${why} Nothing was stored.` }),
      };
    }
    return {
      kind: "none",
      result: ambiguous ? none({ reason: "sales_employee_ambiguous", why }) : none({ reason: "no_sales_employee", why }),
    };
  }
  return { kind: "ok", objective, offer, agent };
}

/* ── the batch waiting for them, settled by their answer ───────────────────── */

type BatchDecision = "awaiting_approval" | "approved" | "denied" | "withdrawn";

/** What their card's state means for its batch. Only THEIR answer decides. */
export function batchDecision(approval: Row | null): BatchDecision {
  if (!approval) return "withdrawn";
  if (approval.answered !== true) return "awaiting_approval";
  if (approval.answered_by !== "human") return "withdrawn";
  if (approval.answer === "approve") return "approved";
  if (approval.answer === "deny") return "denied";
  return "withdrawn";
}

/**
 * Settle the batch waiting in this company, if its card was answered.
 * `waiting: true` when one still waits for them.
 */
async function settleWaiting(sr: SalesDraftClient, ctx: SalesDraftCtx): Promise<{ ok: true; waiting: boolean } | { ok: false; result: SalesDraftResult }> {
  const { workspaceId } = ctx;
  const waiting = await readRows<Row>(sr.from("sales_batches").select("id, approval_id, status")
    .eq("workspace_id", workspaceId).eq("status", "awaiting_approval").limit(5));
  if (waiting.error) return { ok: false, result: failed("read", waiting.error, "The batch waiting for the founder could not be read. No work was handed out and nothing was stored.") };
  let still = false;
  for (const batch of waiting.rows) {
    let approval: Row | null = null;
    if (batch.approval_id) {
      const cards = await readRows<Row>(sr.from("approvals").select("id, answered, answer, answered_by")
        .eq("workspace_id", workspaceId).eq("id", String(batch.approval_id)).limit(1));
      if (cards.error) return { ok: false, result: failed("read", cards.error, "The founder's answer could not be read. No work was handed out and nothing was stored.") };
      approval = cards.rows[0] || null;
    }
    const decision = batchDecision(approval);
    if (decision === "awaiting_approval") {
      still = true;
      continue;
    }
    const at = iso(nowOf(ctx));
    const moved = await readRows<Row>(sr.from("sales_batches")
      .update({ status: decision, decided_at: at, updated_at: at })
      .eq("workspace_id", workspaceId).eq("id", String(batch.id)).eq("status", "awaiting_approval")
      .select("id"));
    if (moved.error) return { ok: false, result: failed("write", moved.error, "The founder's answer could not be recorded on its batch. No work was handed out and nothing was stored.") };
    /* An empty move is another reader settling it first: the same answer. */
  }
  return { ok: true, waiting: still };
}

/* ── who may be drafted to ──────────────────────────────────────────────── */

/**
 * A lead may be drafted to unless one of its drafts sits in a batch that is
 * waiting for them, that the user approved, or that the user denied less than
 * SALES_DENIED_WAIT_MS ago. A withdrawn batch holds nothing.
 */
async function blockedLeads(
  sr: SalesDraftClient,
  ctx: SalesDraftCtx,
  leadIds: string[],
): Promise<{ ok: true; blocked: Set<string> } | { ok: false; result: SalesDraftResult }> {
  const { workspaceId } = ctx;
  const blocked = new Set<string>();
  if (!leadIds.length) return { ok: true, blocked };
  const drafts = await readRows<Row>(sr.from("sales_drafts").select("lead_id, batch_id")
    .eq("workspace_id", workspaceId).in("lead_id", leadIds));
  if (drafts.error) return { ok: false, result: failed("read", drafts.error, "The drafts already made could not be read. No work was handed out and nothing was stored.") };
  const batchIds = [...new Set(drafts.rows.map((d) => String(d.batch_id)))];
  if (!batchIds.length) return { ok: true, blocked };
  const batches = await readRows<Row>(sr.from("sales_batches").select("id, status, decided_at")
    .eq("workspace_id", workspaceId).in("id", batchIds));
  if (batches.error) return { ok: false, result: failed("read", batches.error, "The batches already made could not be read. No work was handed out and nothing was stored.") };
  const now = nowOf(ctx);
  const holding = new Set(batches.rows.filter((b) => {
    if (b.status === "awaiting_approval" || b.status === "approved") return true;
    if (b.status !== "denied") return false;
    const decided = Date.parse(String(b.decided_at ?? ""));
    /* A denial with no readable time holds: "a week" cannot be measured from nothing. */
    return !Number.isFinite(decided) || now - decided < SALES_DENIED_WAIT_MS;
  }).map((b) => String(b.id)));
  for (const d of drafts.rows) if (holding.has(String(d.batch_id))) blocked.add(String(d.lead_id));
  return { ok: true, blocked };
}

type LeadPick =
  | { ok: true; lead: Row | null; readAll: boolean }
  | { ok: false; result: SalesDraftResult };

/** The oldest lead that may be drafted to, read a page at a time. */
async function firstDraftableLead(sr: SalesDraftClient, ctx: SalesDraftCtx): Promise<LeadPick> {
  const size = ctx.leadsPageSize ?? SALES_LEADS_PAGE;
  const pages = ctx.leadsMaxPages ?? SALES_LEADS_MAX_PAGES;
  for (let page = 0; page < pages; page++) {
    const leads = await readRows<Row>(sr.from("sales_leads").select("id, name, company, why, created_at")
      .eq("workspace_id", ctx.workspaceId)
      .order("created_at", { ascending: true }).order("id", { ascending: true })
      .range(page * size, (page + 1) * size - 1));
    if (leads.error) return { ok: false, result: failed("read", leads.error, "The leads could not be read. No work was handed out and nothing was stored.") };
    const held = await blockedLeads(sr, ctx, leads.rows.map((l) => String(l.id)));
    if (!held.ok) return held;
    const lead = leads.rows.find((l) => !held.blocked.has(String(l.id))) || null;
    if (lead) return { ok: true, lead, readAll: false };
    if (leads.rows.length < size) return { ok: true, lead: null, readAll: true };
  }
  return { ok: true, lead: null, readAll: false };
}

/* ── sales_draft_work (the worker asks) ─────────────────────────────────── */

export async function salesDraftWork(sr: SalesDraftClient, ctx: SalesDraftCtx): Promise<SalesDraftResult> {
  const ground = await readGround(sr, ctx);
  if (ground.kind !== "ok") return ground.result;
  const settled = await settleWaiting(sr, ctx);
  if (!settled.ok) return settled.result;
  if (settled.waiting) {
    return none({ reason: "batch_awaiting_approval", why: "A sales email is waiting for the founder's answer in Needs You." });
  }
  const pick = await firstDraftableLead(sr, ctx);
  if (!pick.ok) return pick.result;
  if (!pick.lead) {
    const pages = ctx.leadsMaxPages ?? SALES_LEADS_MAX_PAGES;
    const size = ctx.leadsPageSize ?? SALES_LEADS_PAGE;
    return pick.readAll
      ? none({ reason: "no_leads_to_draft", why: "No lead is waiting for a first email." })
      : none({ reason: "leads_not_all_read", why: `None of the first ${pages * size} leads is waiting for a first email, and the leads after them were not read.` });
  }
  const { objective, offer } = ground;
  return {
    status: 200,
    body: {
      ok: true,
      work: {
        objective_id: String(objective.id),
        step: "first",
        offer: {
          title: offer.title ?? null,
          description: offer.description ?? null,
          price_cents: offer.price_cents ?? null,
          currency: offer.currency ?? null,
          payment_url: offer.payment_url ?? null,
        },
        sender: { name: offer.sender_name ?? null, company: offer.sender_company ?? null },
        unsubscribe_line: DEFAULT_UNSUBSCRIBE_LINE,
        leads: [pick.lead].slice(0, SALES_LEADS_PER_BATCH).map((l) => ({
          lead_id: String(l.id),
          name: l.name ?? null,
          company: l.company ?? null,
          why: l.why ?? null,
        })),
      },
    },
  };
}

/* ── sales_draft_submit (the worker answers) ────────────────────────────── */

/** The card: who, the subject, the whole body, and that nothing is sent. */
export function salesCardQuestion(lead: Row, agent: Row, drafter: string, subject: string, body: string): string {
  const who = [text(lead.name), text(lead.company) ? `at ${text(lead.company)}` : ""].filter(Boolean).join(" ");
  const by = drafter === "script"
    ? "the scripted drafter (no model)"
    : `${text(agent.display_name) || "your Sales employee"}, with your Claude`;
  const rest = `\n\nSubject: ${subject}\n\n${body}\n\n${CARD_FOOT}`;
  const room = Math.max(0, QUESTION_MAX - charLength(rest));
  return `${sliceChars(`First email to ${who}, drafted by ${by}:`, room)}${rest}`;
}

export async function salesDraftSubmit(sr: SalesDraftClient, ctx: SalesDraftCtx, args: Row): Promise<SalesDraftResult> {
  const { workspaceId } = ctx;
  const step = text(args.step);
  if (!(SALES_STEPS as readonly string[]).includes(step)) {
    return refuse(400, {
      reason: "invalid_step",
      error: "This plane takes first emails only: a follow-up needs a sent first email, and nothing here sends one. Nothing was stored.",
    });
  }
  const drafter = text(args.drafter);
  if (!(SALES_DRAFTERS as readonly string[]).includes(drafter)) {
    return refuse(400, { reason: "invalid_drafter", error: `drafter is one of ${SALES_DRAFTERS.join(", ")}. Nothing was stored.` });
  }
  if (!Array.isArray(args.drafts) || args.drafts.length === 0) {
    return refuse(400, { reason: "invalid_drafts", error: "drafts is a list of { lead_id, subject, body }. Nothing was stored." });
  }
  if (args.drafts.length > SALES_LEADS_PER_BATCH) {
    return refuse(400, {
      reason: "too_many_drafts",
      error: `One card carries ${SALES_LEADS_PER_BATCH} email, whole, so the founder reads every word the user approves. Nothing was stored.`,
    });
  }
  const objectiveId = text(args.objective_id);
  if (!UUID.test(objectiveId)) {
    return refuse(404, { reason: "objective_not_found", error: "There is no open sales objective with that id in this company. Nothing was stored." });
  }
  const ground = await readGround(sr, ctx, objectiveId);
  if (ground.kind !== "ok") return ground.result;
  const settled = await settleWaiting(sr, ctx);
  if (!settled.ok) return settled.result;
  if (settled.waiting) {
    return refuse(409, { reason: "batch_awaiting_approval", error: "A sales email is already waiting for the founder's answer in Needs You. Nothing was stored." });
  }

  const raw = (args.drafts[0] && typeof args.drafts[0] === "object" ? args.drafts[0] : {}) as Row;
  const leadId = text(raw.lead_id);
  const refusedOne = (r: Row & { reason: string }, sentence: string): SalesDraftResult =>
    refuse(422, { reason: r.reason, error: `${sentence} Nothing was stored, nothing went to Needs You, and nothing was sent.`, refused: [{ lead_id: leadId, ...r }] });
  if (typeof raw.subject !== "string" || typeof raw.body !== "string") {
    return refusedOne({ reason: "invalid_draft" }, "The draft is not a subject and a body that can be stored.");
  }
  /* PAST THE BOUNDS, REFUSED BEFORE ANYTHING READS IT. Several of the check's
   * patterns (and normalizeReplyBody's trailing-space pass) cost the square of
   * their input: unbounded, a 100k subject held this function for 81 s and a
   * 2 MB body never finished (verifier, 2026-10-20). morning never sends past
   * these bounds — lib/sales-draft.js parseDrafts drops such a row — and they
   * are measured as it measures them: the subject trimmed, the body with CRLF
   * as one line break and trimmed. Each step here is linear, and every step
   * after it reads the TRIMMED strings, never what came in: whitespace the
   * trim removes is outside the bound, and normalizeReplyBody over 80k
   * leading spaces took 17 s (verifier, 2026-10-20). Trimming first changes
   * nothing it returns — the trim removes only what its own final trim would. */
  const subject = raw.subject.trim();
  const trimmedBody = raw.body.trim();
  if (overCharLimit(subject, SALES_SUBJECT_MAX)
      || overCharLimit(trimmedBody.replace(/\r\n?/g, "\n"), SALES_BODY_MAX)) {
    return refusedOne(
      { reason: "draft_too_long" },
      `A subject is at most ${SALES_SUBJECT_MAX} characters and a body at most ${SALES_BODY_MAX} characters; this draft is longer, so it was not graded.`,
    );
  }
  if (unstorableText(subject) || unstorableText(trimmedBody)) {
    return refusedOne({ reason: "invalid_draft" }, "The draft is not a subject and a body that can be stored.");
  }
  let lead: Row | null = null;
  if (UUID.test(leadId)) {
    const leads = await readRows<Row>(sr.from("sales_leads").select("id, name, company, why")
      .eq("workspace_id", workspaceId).eq("id", leadId).limit(1));
    if (leads.error) return failed("read", leads.error, "The lead could not be read. Nothing was stored.");
    lead = leads.rows[0] || null;
  }
  if (!lead) return refusedOne({ reason: "lead_not_found" }, "There is no such lead in this company.");
  const held = await blockedLeads(sr, ctx, [leadId]);
  if (!held.ok) return held.result;
  if (held.blocked.has(leadId)) {
    return refusedOne({ reason: "lead_not_eligible" }, "This lead already has an email waiting, approved, or declined in the last week.");
  }

  const body = normalizeReplyBody(trimmedBody);
  const { offer, agent, objective } = ground;
  const check = checkSalesDraft({
    subject,
    body,
    facts: {
      offer: {
        title: offer.title as string, description: offer.description as string,
        price_cents: offer.price_cents as number, currency: offer.currency as string, payment_url: offer.payment_url as string,
      },
      sender: { name: offer.sender_name as string, company: offer.sender_company as string },
      lead: { name: lead.name as string, company: lead.company as string, why: lead.why as string },
      unsubscribeLine: DEFAULT_UNSUBSCRIBE_LINE,
    },
  });
  if (check.verdict !== "PASS") {
    return refusedOne(
      { reason: "draft_refused_by_check", verdict: check.verdict, findings: check.findings as SalesFinding[] },
      "The check refused the draft.",
    );
  }

  const batchId = crypto.randomUUID();
  const draftId = crypto.randomUUID();
  /* The card first, then the batch, then the draft: a batch never waits on a
   * question that does not exist. Each later failure takes back what came
   * before it, newest first. */
  const card = await readRows<Row>(sr.from("approvals").insert({
    workspace_id: workspaceId,
    mission_id: null,
    /* Not the objective's id: an approvals row that names an objective is
     * read by the advance tick as that objective's question. The batch row
     * carries the objective. */
    objective_id: null,
    question: salesCardQuestion(lead, agent, drafter, subject, body),
    options: ["approve", "deny"],
    kind: "judgment",
    /* Neither answer sends anything. */
    risk: "low",
    /* Unique per card, so the Twin never folds one card's answer into the next. */
    pattern: `${SALES_BATCH_PATTERN_PREFIX}${batchId}`,
    raised_by: SALES_BATCH_RAISED_BY,
    answered: false,
    proposal: { kind: "sales_batch", batch_id: batchId, step, drafts: [{ draft_id: draftId, lead_id: leadId }] },
    owner_email: ctx.ownerEmail,
    workspace_member_emails: ctx.memberEmails,
    acl_epoch: Number(ctx.aclEpoch) || 0,
  }).select("id"));
  if (card.error || !card.rows[0]?.id) {
    return failed("write", card.error, "The draft passed the check but could not be put in Needs You. Nothing was stored or sent; try again.");
  }
  const approvalId = String(card.rows[0].id);
  const takeBack = async (): Promise<string | null> => {
    const back = await readRows<Row>(sr.from("approvals").delete().eq("workspace_id", workspaceId).eq("id", approvalId).select("id"));
    return back.error ? "The card could not be taken out of Needs You; answering it changes nothing." : null;
  };

  const at = iso(nowOf(ctx));
  const batch = await readRows<Row>(sr.from("sales_batches").insert({
    id: batchId,
    workspace_id: workspaceId,
    objective_id: String(objective.id),
    agent_id: String(agent.id),
    approval_id: approvalId,
    step,
    drafter,
    status: "awaiting_approval",
    decided_at: null,
    created_at: at,
    updated_at: at,
  }).select("id"));
  if (batch.error) {
    const backError = await takeBack();
    if (String((batch.error as { code?: unknown }).code || "") === "23505") {
      return refuse(409, {
        reason: "batch_awaiting_approval",
        error: "Another sales email went to Needs You at the same moment; this one was taken back. Nothing was stored.",
        ...(backError ? { rollback_error: backError } : {}),
      });
    }
    const out = failed("write", batch.error, "The batch could not be stored, so its card was taken out of Needs You. Nothing was sent; try again.");
    if (backError) out.body.rollback_error = backError;
    return out;
  }
  const draft = await readRows<Row>(sr.from("sales_drafts").insert({
    id: draftId,
    workspace_id: workspaceId,
    batch_id: batchId,
    lead_id: leadId,
    subject,
    body,
    created_at: at,
  }).select("id"));
  if (draft.error) {
    const gone = await readRows<Row>(sr.from("sales_batches").delete().eq("workspace_id", workspaceId).eq("id", batchId).select("id"));
    const backError = await takeBack();
    const out = failed("write", draft.error, "The draft could not be stored, so its card was taken out of Needs You. Nothing was sent; try again.");
    if (gone.error || backError) out.body.rollback_error = backError || "The empty batch could not be removed.";
    return out;
  }
  return {
    status: 200,
    body: {
      ok: true,
      batch_id: batchId,
      approval_id: approvalId,
      step,
      accepted: [{ lead_id: leadId, draft_id: draftId }],
      refused: [],
      next: "The email is in Needs You. Nothing is sent, whatever the founder answers.",
    },
  };
}
