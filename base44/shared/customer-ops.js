/**
 * Customer Operations — case intelligence, routing, and OS rollups.
 * Deterministic (no LLM). Every analysis is reproducible and auditable.
 */

import { enqueueMachineMission, resolveManagedRepo } from "./enqueue-machine-mission.js";
import { isHireReadyForTeam } from "./hire-agent.js";

export const CUSTOMER_OPS_ROLES = {
  support_manager: {
    id: "support_manager",
    name: "Support Manager",
    role: "Triage & ownership",
    department: "Customer Operations",
  },
  technical_support: {
    id: "technical_support",
    name: "Technical Support Engineer",
    role: "Bugs & integrations",
    department: "Customer Operations",
  },
  billing_specialist: {
    id: "billing_specialist",
    name: "Billing Specialist",
    role: "Invoices & refunds",
    department: "Customer Operations",
  },
  customer_success: {
    id: "customer_success",
    name: "Customer Success Manager",
    role: "Retention & onboarding",
    department: "Customer Operations",
  },
  product_specialist: {
    id: "product_specialist",
    name: "Product Specialist",
    role: "Features & how-to",
    department: "Customer Operations",
  },
  escalation_manager: {
    id: "escalation_manager",
    name: "Escalation Manager",
    role: "Human handoff",
    department: "Customer Operations",
  },
  knowledge_manager: {
    id: "knowledge_manager",
    name: "Knowledge Manager",
    role: "Policies & docs",
    department: "Customer Operations",
  },
};

export const CHANNEL_LABELS = {
  email: "Email",
  chat: "Website chat",
  slack: "Slack Connect",
  discord: "Discord",
  whatsapp: "WhatsApp",
  sms: "SMS",
  twitter: "X (Twitter)",
  linkedin: "LinkedIn",
  form: "Contact form",
  internal: "Internal",
};

/** Mandatory human escalation phrases — never ignore. */
const HUMAN_ESCALATION_PATTERNS = [
  /\bspeak with a human\b/i,
  /\bspeak to (an? )?(human|person|someone|somebody|agent)\b/i,
  /* "a"/"an" optional — "talk to someone" is the same ask as "talk to a person". */
  /\btalk to (an? )?(real )?(person|human|someone|somebody|agent)\b/i,
  /\btalk with (an? )?(real )?(person|human|someone|somebody|agent)\b/i,
  /\bi want (an? )?(real )?(human|person)\b/i,
  /\bi need (an? )?(real )?(human|person)\b/i,
  /\bi want to (speak|talk) (to|with) (an? )?(real )?(human|person|someone|agent)\b/i,
  /\b(need|want) (an? )?(live )?(human|real person|live agent)\b/i,
  /\blive (agent|support|person|human)\b/i,
  /\bhuman please\b/i,
  /\bget me (an? )?(human|person|agent)\b/i,
  /\bconnect me (to|with) (an? )?(human|person|agent)\b/i,
  /\breal person\b/i,
  /\bthis isn'?t helping\b/i,
  /\bnot helping\b/i,
  /\btransfer me\b/i,
  /\bcan someone call me\b/i,
  /\bcall me\b/i,
  /* THE-COMPANY.md §11 — "Can someone from your team help me?" */
  /\bcan someone (from (your|the) team )?help\b/i,
  /\bsomeone from (your|the) team\b/i,
  /\bi don'?t want ai\b/i,
  /\bno ai\b/i,
  /\bhuman agent\b/i,
  /\bescalate\b/i,
  /\bmanager please\b/i,
  /* Hebrew: JS `\b` is ASCII-word only, so bare substring match. */
  /דבר עם בן אדם/i,
  /נציג אנושי/i,
];

/**
 * D3.2 / THE-COMPANY §11 corpus — every phrase here must escalate to Judgment.
 * Session X pins this list in tests so a pattern edit cannot silently drop a path.
 */
export const HUMAN_REQUEST_PHRASE_CORPUS = Object.freeze([
  /* THE-COMPANY.md §11 — required examples */
  "I want a human",
  "I want to speak to someone",
  "This isn't helping",
  "Can someone from your team help me?",
  /* Detector coverage — English */
  "I want to speak with a human",
  "speak to someone",
  "talk to someone",
  "talk to a person",
  "I need a real person",
  "I need a live agent",
  "get me an agent",
  "connect me with an agent",
  "connect me to a human",
  "human please",
  "real person",
  "live agent",
  "Please transfer me",
  "Can someone call me?",
  "call me",
  "I don't want AI",
  "no AI",
  "manager please",
  "escalate this",
  "not helping",
  "this isnt helping",
  "Can someone from the team help",
  /* Hebrew */
  "נציג אנושי",
  "דבר עם בן אדם",
]);

const URGENT_PATTERNS = [
  /\burgent\b/i,
  /\basap\b/i,
  /\bimmediately\b/i,
  /\boutage\b/i,
  /\bdown\b/i,
  /\bbroken\b/i,
  /\bnot working\b/i,
  /\bcritical\b/i,
  /\bחירום\b/i,
];

const BILLING_PATTERNS = [
  /\brefund\b/i,
  /\binvoice\b/i,
  /\bbilling\b/i,
  /\bcharge\b/i,
  /\bsubscription\b/i,
  /\bcancel\b/i,
  /\bpayment\b/i,
  /\bחשבונית\b/i,
  /\bהחזר\b/i,
];

const ENGINEERING_PATTERNS = [
  /\bbug\b/i,
  /\berror\b/i,
  /\bcrash\b/i,
  /\bapi\b/i,
  /\bintegration\b/i,
  /\bdeploy\b/i,
  /\b500\b/i,
  /\btimeout\b/i,
];

const LEGAL_PATTERNS = [
  /\blegal\b/i,
  /\blawyer\b/i,
  /\bgdpr\b/i,
  /\bprivacy\b/i,
  /\bdata deletion\b/i,
  /\bsubpoena\b/i,
];

const FOUNDER_PATTERNS = [
  /\bceo\b/i,
  /\bfounder\b/i,
  /\bexecutive\b/i,
  /\bvip\b/i,
  /\benterprise\b/i,
  /\bchurn\b/i,
  /\bcancel.*account\b/i,
];

const NEGATIVE_PATTERNS = [
  /\bfrustrated\b/i,
  /\bangry\b/i,
  /\bterrible\b/i,
  /\bworst\b/i,
  /\bunacceptable\b/i,
  /\bdisappointed\b/i,
  /\bstill waiting\b/i,
];

function matchesAny(text, patterns) {
  return patterns.some((p) => p.test(text));
}

/** @param {string} text */
export function detectHumanEscalation(text) {
  return matchesAny(String(text || ""), HUMAN_ESCALATION_PATTERNS);
}

/** @param {string} text @param {object} [ctx] */
export function analyzeConversation(text, ctx = {}) {
  const body = String(text || "").trim();
  const lower = body.toLowerCase();
  const humanRequired = detectHumanEscalation(body);

  let category = "general";
  let intent = "question";
  let assigned_role = "support_manager";
  let needs_billing = false;
  let needs_engineering = false;
  let needs_legal = false;
  let needs_founder = false;
  let priority = "normal";
  let sentiment = "neutral";
  let risk_level = "low";

  if (matchesAny(body, BILLING_PATTERNS)) {
    category = "billing";
    intent = lower.includes("refund") ? "refund_request" : "billing_inquiry";
    assigned_role = "billing_specialist";
    needs_billing = true;
  }
  if (matchesAny(body, ENGINEERING_PATTERNS)) {
    category = "technical";
    intent = lower.includes("bug") ? "bug_report" : "technical_issue";
    assigned_role = "technical_support";
    needs_engineering = true;
  }
  if (matchesAny(body, LEGAL_PATTERNS)) {
    category = "legal";
    intent = "legal_request";
    assigned_role = "escalation_manager";
    needs_legal = true;
    priority = "high";
    risk_level = "high";
  }
  if (matchesAny(body, FOUNDER_PATTERNS)) {
    needs_founder = true;
    priority = priority === "normal" ? "high" : priority;
    risk_level = risk_level === "low" ? "medium" : risk_level;
  }
  if (lower.includes("how do") || lower.includes("how to") || lower.includes("feature")) {
    if (category === "general") {
      category = "product";
      intent = "how_to";
      assigned_role = "product_specialist";
    }
  }
  if (lower.includes("onboard") || lower.includes("getting started")) {
    category = "success";
    intent = "onboarding";
    assigned_role = "customer_success";
  }
  if (matchesAny(body, URGENT_PATTERNS)) {
    priority = "high";
    risk_level = risk_level === "low" ? "medium" : "high";
  }
  if (matchesAny(body, NEGATIVE_PATTERNS) || humanRequired) {
    sentiment = humanRequired ? "frustrated" : "negative";
    if (humanRequired) {
      assigned_role = "escalation_manager";
      priority = "critical";
      risk_level = "high";
    }
  }
  if (lower.includes("thank")) sentiment = "positive";

  return {
    intent,
    urgency: priority,
    sentiment,
    category,
    assigned_role,
    human_required: humanRequired,
    needs_founder,
    needs_engineering,
    needs_billing,
    needs_legal,
    risk_level,
    department: "Customer Operations",
  };
}

/** @param {object} analysis @param {object} customerCase @param {object[]} priorMessages */
export function buildSuggestedResponse(analysis, customerCase, priorMessages = []) {
  const name = customerCase.customer_name || "there";
  const role = CUSTOMER_OPS_ROLES[analysis.assigned_role] || CUSTOMER_OPS_ROLES.support_manager;
  const priorCount = priorMessages.filter((m) => m.kind === "inbound").length;

  if (analysis.human_required) {
    return [
      `Hi ${name},`,
      "",
      "I've escalated your case to our team — a human specialist will take over shortly.",
      "You won't need to repeat yourself; your full conversation history is on this case.",
      "",
      `${role.name}`,
      "Customer Operations",
    ].join("\n");
  }

  const contextLine = priorCount > 1
    ? `I can see your earlier messages on case ${customerCase.case_number} — thanks for your patience.`
    : `Thank you for reaching out about ${customerCase.subject || "your request"}.`;

  let action = "We're reviewing your message and will follow up with next steps.";
  if (analysis.category === "billing") {
    action = "Our Billing Specialist is reviewing your account and will respond with options shortly.";
  } else if (analysis.category === "technical") {
    action = "Our Technical Support Engineer is investigating and will update you once we have findings.";
  } else if (analysis.category === "product") {
    action = "Our Product Specialist will share the steps that match your setup.";
  }

  return [
    `Hi ${name},`,
    "",
    contextLine,
    action,
    "",
    "— Draft reply · review before sending",
    `${role.name} (AI)`,
  ].join("\n");
}

/**
 * A case that reached `closed` because it was merged into another one was never
 * resolved — nobody answered that customer, and counting it as a resolution is a
 * fabricated number (§38). `closed_reason` is what distinguishes the two, and
 * this predicate is the single place that reading happens.
 *
 * @param {object} c a CustomerCase row
 */
export function isRealClosure(c) {
  if (!c) return false;
  if (!["resolved", "closed"].includes(c.status)) return false;
  return c.closed_reason !== MERGED_DUPLICATE;
}

/** The one non-resolution reason a case may carry `closed`. */
export const MERGED_DUPLICATE = "merged_duplicate";

/** A case a person closed by answering the customer. */
export const ANSWERED_BY_HUMAN = "answered_by_human";

/**
 * The channel's own conversation id, namespaced by channel.
 *
 * Gmail returns `threadId` on every message and it was thrown away, so two
 * unrelated threads from one address landed on one case and the newer subject
 * overwrote the older one — the customer's first problem silently became the
 * title of their second. This is the key that keeps them apart.
 */
export function threadKeyFor(channel, threadId) {
  const id = String(threadId || "").trim();
  if (!id) return null;
  return `${channel || "email"}:${id}`;
}

/* Severity, ordered. One table per field, so "which of these is worse" is
 * answered in exactly one place in this file. */
export const PRIORITY_RANK = Object.freeze({ low: 0, normal: 1, high: 2, critical: 3 });
export const RISK_RANK = Object.freeze({ low: 0, medium: 1, high: 2 });

/**
 * The most severe of the given values, by `ranks`.
 *
 * A value the rank table does not know is skipped rather than allowed to win —
 * an unrecognised string must never outrank a real assessment.
 *
 * @param {Record<string, number>} ranks
 * @param {...(string|null|undefined)} values
 * @returns {string|null} the highest-ranked known value, or null if there is none
 */
export function highestByRank(ranks, ...values) {
  let best = null;
  let bestRank = -1;
  for (const v of values) {
    const r = ranks[v];
    if (r === undefined) continue;
    if (r > bestRank) {
      bestRank = r;
      best = v;
    }
  }
  return best;
}

/**
 * A case's severity, after one more message arrived on it.
 *
 * Classification reads ONE message at a time. So a polite follow-up — "thanks,
 * any update?" — is scored on its own: "thank" reads as positive, no urgency
 * pattern matches, and the analysis comes back `normal`/`low`. Written straight
 * onto the case, that ERASES the assessment the angry first message earned.
 * `isFounderVisibleCase` keys on `priority === "critical"` and
 * `risk_level === "high"`, so the case drops out of the founder's queue because
 * the customer was courteous, and nothing anywhere says it happened. That is
 * §26 broken in the quietest way available.
 *
 * So severity only ratchets UP while a case is alive. This is the grain the
 * file already follows everywhere else that matters: `status` keeps
 * `human_required` once earned, and every `needs_*` flag ORs with what the case
 * already carried. These two fields were the exception, and the leak.
 *
 * `sentiment` deliberately does NOT ratchet. It reports how the customer sounds
 * NOW, which is worth knowing accurately, and it cannot silently cost the
 * founder a case: `frustrated` is only ever set together with `human_required`
 * (see `analyzeConversation`), and that status is already sticky.
 *
 * Severity can still come DOWN — by closing or re-grading the case deliberately.
 * It just may no longer fall out of the next sentence a customer happens to type.
 *
 * @param {object} analysis fresh `analyzeConversation` output for THIS message
 * @param {object|null} priorCase the case as stored before this message, if any
 * @returns {{priority: string, risk_level: string}}
 */
export function severityAfterMessage(analysis, priorCase = null) {
  return {
    priority: highestByRank(PRIORITY_RANK, analysis?.urgency, priorCase?.priority)
      ?? analysis?.urgency ?? "normal",
    risk_level: highestByRank(RISK_RANK, analysis?.risk_level, priorCase?.risk_level)
      ?? analysis?.risk_level ?? "low",
  };
}

/** @param {string} email */
export function mintCaseNumber(email) {
  const hash = String(email || "").split("").reduce((a, c) => a + c.charCodeAt(0), 0);
  const seq = Date.now().toString(36).toUpperCase().slice(-4);
  return `CS-${(hash % 9999).toString().padStart(4, "0")}${seq}`;
}

/**
 * How many timeline rows one merge will carry.
 *
 * A duplicate born of a concurrent ingest holds a handful of messages, so this
 * bound sits far above the real case. It exists to be FINITE: a merge that
 * would rewrite an unbounded number of rows is refused instead, and the
 * duplicate stays open where someone can see it.
 */
export const MERGE_HISTORY_CAP = 200;

/**
 * Move a duplicate case's timeline onto the case being kept.
 *
 * Closing the loser without carrying its `CaseMessage` rows leaves them
 * pointing at a closed case nobody opens. The customer wrote those messages;
 * after the merge they are absent from the only conversation the founder reads.
 * Nothing reports it, because from the outside the merge looks like tidying.
 *
 * So this carries the WHOLE timeline or says it could not, and the caller
 * refuses the merge rather than completing a lossy one.
 *
 * @param {object} sr service role
 * @param {string} fromCaseId the duplicate being merged away
 * @param {string} toCaseId the keeper
 * @returns {Promise<{ok: boolean, moved: number, reason: string|null}>}
 */
async function carryCaseHistory(sr, fromCaseId, toCaseId) {
  const api = sr?.entities?.CaseMessage;
  if (typeof api?.filter !== "function") return { ok: false, moved: 0, reason: "history_unreadable" };

  const rows = await api.filter({ case_id: fromCaseId }, "-created_date", MERGE_HISTORY_CAP).catch(() => null);
  if (!Array.isArray(rows)) return { ok: false, moved: 0, reason: "history_unreadable" };
  // Nothing to carry — the usual case for a duplicate created moments ago.
  if (rows.length === 0) return { ok: true, moved: 0, reason: null };
  if (typeof api.update !== "function") return { ok: false, moved: 0, reason: "history_immovable" };
  // A full page back means there may be more rows than we can see, and a merge
  // that carries only what fits is exactly the silent truncation being fixed.
  if (rows.length >= MERGE_HISTORY_CAP) return { ok: false, moved: 0, reason: "history_too_long" };

  let moved = 0;
  for (const m of rows) {
    const res = await api.update(m.id, { case_id: toCaseId }).catch(() => null);
    // Stop on the first failure and report how far we got. The caller leaves
    // the duplicate OPEN, so a split timeline is still a visible one.
    if (!res) return { ok: false, moved, reason: "history_move_failed" };
    moved += 1;
  }
  return { ok: true, moved, reason: null };
}

/**
 * Ingest inbound message — create or update case.
 * @param {object} sr service role
 * @param {object} opts
 */
export async function ingestCaseMessage(sr, {
  workspace,
  ownerEmail,
  members,
  customerEmail,
  customerName,
  customerCompany,
  channel,
  subject,
  body,
  authorName,
  authorEmail,
  kind = "inbound",
  existingCaseId = null,
  externalId = null,
  threadKey = null,
  bodySource = null,
  messageIdHeader = null,
}) {
  const analysis = analyzeConversation(`${subject || ""}\n${body}`);
  const now = new Date().toISOString();
  const thread = threadKey ? String(threadKey) : null;

  if (externalId && sr.entities.CaseMessage?.filter) {
    const dup = await sr.entities.CaseMessage.filter(
      { workspace_id: workspace.id, external_id: externalId },
      "-created_date",
      1,
    ).catch(() => []);
    if (dup[0]) {
      const existingCase = await sr.entities.CustomerCase.get(dup[0].case_id).catch(() => null);
      return {
        case: existingCase,
        message: dup[0],
        analysis,
        escalated: analysis.human_required,
        skipped: true,
      };
    }
  }

  let customerCase = null;
  if (existingCaseId) {
    customerCase = await sr.entities.CustomerCase.get(existingCaseId).catch(() => null);
    // Fail closed: never attach to another workspace's case via forged case_id.
    if (customerCase && customerCase.workspace_id !== workspace.id) {
      customerCase = null;
    }
  }
  /* Thread identity outranks the address, and is not a hint that falls back.
   *
   * When the channel gave us a thread id, the ONLY case this message may join is
   * the case holding that same thread. Falling back to "any open case from this
   * address" is precisely how a customer's second, unrelated thread was appended
   * to their first — one timeline, two problems, and the older subject
   * overwritten. A thread nobody has seen before is a NEW case, even from an
   * address that already has one open. */
  if (!customerCase && thread) {
    const rows = await sr.entities.CustomerCase.filter(
      { workspace_id: workspace.id, channel_thread_id: thread },
      "-last_message_at",
      10,
    ).catch(() => []);
    customerCase = rows.find(
      (c) => c.channel_thread_id === thread && !["resolved", "closed"].includes(c.status),
    ) || null;
  }
  if (!customerCase && !thread && customerEmail) {
    const rows = await sr.entities.CustomerCase.filter(
      { workspace_id: workspace.id, customer_email: customerEmail },
      "-last_message_at",
      10,
    ).catch(() => []);
    const open = rows.filter((c) => !["resolved", "closed"].includes(c.status));
    // A message with no thread of its own joins the threadless case first; only
    // if there is none does it join a threaded one, which is the behaviour a
    // founder pasting a note onto an existing conversation expects.
    customerCase = open.find((c) => !c.channel_thread_id) || open[0] || null;
  }

  const status = analysis.human_required
    ? "human_required"
    : (customerCase?.status === "human_required" ? "human_required" : "open");

  // Severity is a fact about the CASE, not about its most recent sentence.
  const severity = severityAfterMessage(analysis, customerCase);

  const casePatch = {
    subject: subject || customerCase?.subject || body.slice(0, 120),
    status,
    priority: severity.priority,
    sentiment: analysis.sentiment,
    intent: analysis.intent,
    category: analysis.category,
    assigned_role: analysis.assigned_role,
    needs_founder: analysis.needs_founder || customerCase?.needs_founder || false,
    needs_engineering: analysis.needs_engineering || customerCase?.needs_engineering || false,
    needs_billing: analysis.needs_billing || customerCase?.needs_billing || false,
    needs_legal: analysis.needs_legal || customerCase?.needs_legal || false,
    risk_level: severity.risk_level,
    last_message_at: now,
    customer_name: customerName || customerCase?.customer_name || null,
    customer_company: customerCompany || customerCase?.customer_company || null,
  };

  if (!customerCase) {
    customerCase = await sr.entities.CustomerCase.create({
      workspace_id: workspace.id,
      owner_email: ownerEmail,
      member_emails: members,
      case_number: mintCaseNumber(customerEmail),
      customer_email: customerEmail,
      channel: channel || "email",
      channel_thread_id: thread,
      open_issues: analysis.category !== "general" ? [analysis.intent] : [],
      resolved_issues: [],
      products_used: [],
      policy_refs: analysis.needs_legal ? ["privacy-policy"] : [],
      linked_mission_ids: [],
      ...casePatch,
    });
    // Concurrent ingest of the same customer can create duplicate open cases —
    // keep the oldest, close the rest, and continue on the keeper.
    if (customerEmail) {
      const peers = await sr.entities.CustomerCase.filter(
        { workspace_id: workspace.id, customer_email: customerEmail },
        "created_date",
        20,
      ).catch(() => []);
      /* Only peers on the SAME thread are duplicates of each other. Two live
       * threads from one address are two conversations; merging them would
       * throw one of the customer's problems away and call it deduplication. */
      const openPeers = peers.filter(
        (c) => !["resolved", "closed"].includes(c.status)
          && (c.channel_thread_id || null) === thread,
      );
      if (openPeers.length > 1) {
        const keeper = openPeers[0];
        // Preserve the strongest escalation status among peers on the keeper.
        const rank = (s) => (s === "human_required" ? 3 : s === "waiting_customer" ? 2 : s === "open" ? 1 : 0);
        let bestStatus = keeper.status;
        let bestSubject = keeper.subject;
        /* Severity survives a merge for the same reason it survives a follow-up:
         * it is a fact about the customer's problem, and the problem did not get
         * milder because two rows were folded into one. Taken across ALL peers,
         * off the one rank table, not just from whichever peer held the loudest
         * status. */
        let bestPriority = keeper.priority;
        let bestRisk = keeper.risk_level;
        for (const peer of openPeers) {
          bestPriority = highestByRank(PRIORITY_RANK, bestPriority, peer.priority) ?? bestPriority;
          bestRisk = highestByRank(RISK_RANK, bestRisk, peer.risk_level) ?? bestRisk;
          if (rank(peer.status) > rank(bestStatus)) {
            bestStatus = peer.status;
            bestSubject = peer.subject || bestSubject;
          }
        }
        /* A merge carries the customer's history or it does not happen. */
        const refusedMerges = [];
        for (const dup of openPeers.slice(1)) {
          if (dup.id === keeper.id) continue;
          const carried = await carryCaseHistory(sr, dup.id, keeper.id);
          if (!carried.ok) {
            /* Refuse: leave the duplicate OPEN. Two open cases is untidy and a
             * person can fix it; a closed case holding messages nobody will
             * read again is the loss §26 forbids. */
            refusedMerges.push({ case_id: dup.id, reason: carried.reason, moved: carried.moved });
            continue;
          }
          await sr.entities.CustomerCase.update(dup.id, {
            status: "closed",
            // Why it is closed, so the Resolved tile cannot count it. A merged
            // duplicate is bookkeeping; nobody answered this customer.
            closed_reason: MERGED_DUPLICATE,
            subject: `${dup.subject || "Case"} [merged duplicate]`,
          }).catch(() => null);
        }
        // A refusal is a state the founder is told about, not one the user infers
        // from a duplicate that quietly failed to disappear.
        if (refusedMerges.length && typeof sr.entities.CaseMessage?.create === "function") {
          await sr.entities.CaseMessage.create({
            case_id: keeper.id,
            workspace_id: workspace.id,
            owner_email: ownerEmail,
            member_emails: members,
            kind: "system",
            channel: "internal",
            author_name: "System",
            body: `Duplicate merge refused for ${refusedMerges.length} case(s) — their history could not be carried, `
              + `so they stay OPEN rather than closed with the customer's messages stranded: `
              + `${refusedMerges.map((r) => `${r.case_id} (${r.reason})`).join(", ")}.`,
            intelligence: { merge_refused: refusedMerges },
          }).catch(() => null);
        }
        const mergedPatch = {
          status: bestStatus,
          subject: bestSubject,
          priority: bestPriority,
          risk_level: bestRisk,
        };
        if (bestStatus !== keeper.status || bestSubject !== keeper.subject
          || bestPriority !== keeper.priority || bestRisk !== keeper.risk_level) {
          await sr.entities.CustomerCase.update(keeper.id, mergedPatch).catch(() => null);
          customerCase = { ...keeper, ...mergedPatch };
        } else {
          customerCase = keeper;
        }
      }
    }
  } else {
    const openIssues = new Set(customerCase.open_issues || []);
    if (analysis.intent) openIssues.add(analysis.intent);
    await sr.entities.CustomerCase.update(customerCase.id, {
      ...casePatch,
      open_issues: [...openIssues],
    });
    customerCase = { ...customerCase, ...casePatch, open_issues: [...openIssues] };
  }

  const priorMessages = await sr.entities.CaseMessage.filter(
    { case_id: customerCase.id },
    "-created_date",
    50,
  ).catch(() => []);

  const message = await sr.entities.CaseMessage.create({
    case_id: customerCase.id,
    workspace_id: workspace.id,
    owner_email: ownerEmail,
    member_emails: members,
    kind: analysis.human_required && kind === "inbound" ? "escalation" : kind,
    channel: channel || "email",
    author_name: authorName || customerName || customerEmail,
    author_email: authorEmail || customerEmail,
    body,
    external_id: externalId || undefined,
    intelligence: {
      ...analysis,
      source_channel: channel || "email",
      external_id: externalId || null,
      thread_key: thread,
      // "full" means the customer's message; "snippet" means a ~200-character
      // preview of it. A worker reading this needs to know which it has.
      body_source: bodySource || null,
      /* The customer's own RFC 5322 `Message-ID`, kept because a reply needs it.
       *
       * Not reconstructable from the Gmail message id: that is a different
       * identifier, and a header built out of it would thread nothing while
       * looking like it should. Null means the message carried none. */
      message_id_header: messageIdHeader || null,
    },
  });

  const suggested = buildSuggestedResponse(analysis, customerCase, priorMessages);
  await sr.entities.CustomerCase.update(customerCase.id, { suggested_response: suggested });

  if (analysis.human_required) {
    await sr.entities.CaseMessage.create({
      case_id: customerCase.id,
      workspace_id: workspace.id,
      owner_email: ownerEmail,
      member_emails: members,
      kind: "system",
      channel: "internal",
      author_name: "System",
      body: "Human escalation detected — case assigned Human Required status. AI will not argue or delay handoff.",
      intelligence: { escalation: true, triggers: HUMAN_ESCALATION_PATTERNS.length },
    });
  }

  return {
    case: { ...customerCase, suggested_response: suggested },
    message,
    analysis,
    escalated: analysis.human_required,
  };
}

/**
 * One case, as the founder reads it.
 *
 * @param {object} c
 * @param {object[]} [messages]
 * @param {Map<string, object>} [staffByRole] real hired employees, keyed by the
 *   role id they hold. A case is assigned to a PERSON only when this map has
 *   one; otherwise `assigned_name` is null and the case is unassigned.
 */
function caseCard(c, messages = [], staffByRole = new Map()) {
  // `analyzeConversation` gives every ingested case a role. A row that somehow
  // has none was routed nowhere, and saying "Support Manager" anyway would
  // invent the routing decision that never happened (§38).
  const roleId = CUSTOMER_OPS_ROLES[c.assigned_role] ? c.assigned_role : null;
  const role = roleId ? CUSTOMER_OPS_ROLES[roleId] : null;
  const holder = roleId ? staffByRole.get(roleId) || null : null;
  const timeline = messages
    .filter((m) => m.case_id === c.id)
    .sort((a, b) => Date.parse(a.created_date) - Date.parse(b.created_date))
    .slice(-8)
    .map((m) => ({
      id: m.id,
      kind: m.kind,
      channel: m.channel,
      author: m.author_name || m.author_email || "Unknown",
      body: String(m.body || "").slice(0, 280),
      at: m.created_date,
      intelligence: m.intelligence || null,
    }));

  return {
    id: c.id,
    case_number: c.case_number,
    customer_email: c.customer_email,
    customer_name: c.customer_name || c.customer_email,
    customer_company: c.customer_company,
    channel: c.channel,
    channel_label: CHANNEL_LABELS[c.channel] || c.channel,
    subject: c.subject,
    status: c.status,
    priority: c.priority,
    sentiment: c.sentiment,
    intent: c.intent,
    category: c.category,
    /* §38 (headcount): a job title is not a person.
     *
     * `assigned_name` used to be `role.name` — so every case in an empty
     * workspace read as owned by "Billing Specialist", a colleague who does not
     * exist. The routing bucket is now labelled as one, and a NAME appears only
     * when a real hired Agent row holds that role. */
    assigned_role: roleId,
    assigned_role_label: role?.name || null,
    assigned_name: holder?.name || null,
    assigned_agent_id: holder?.agent_id || null,
    assigned_title: role?.role || null,
    needs_founder: Boolean(c.needs_founder),
    needs_engineering: Boolean(c.needs_engineering),
    needs_billing: Boolean(c.needs_billing),
    needs_legal: Boolean(c.needs_legal),
    risk_level: c.risk_level,
    human_required: c.status === "human_required" || c.status === "escalated",
    suggested_response: c.suggested_response || null,
    open_issues: c.open_issues || [],
    resolved_issues: c.resolved_issues || [],
    subscription_tier: c.subscription_tier || null,
    products_used: c.products_used || [],
    linked_mission_ids: c.linked_mission_ids || [],
    last_message_at: c.last_message_at,
    timeline,
    citations: [{ type: "case", id: c.id }],
  };
}

/** Founder sees only critical queue items. */
export function isFounderVisibleCase(c) {
  return Boolean(
    c.needs_founder
    || c.status === "human_required"
    || c.status === "escalated"
    || c.priority === "critical"
    || c.risk_level === "high"
    || c.sentiment === "frustrated",
  );
}

/** The department id Customer Operations occupies in the registry. */
export const CUSTOMER_OPS_DEPARTMENT_ID = "cs";

/**
 * Real employees in Customer Operations — Agent ROWS, never role titles.
 *
 * `isHireReadyForTeam` is imported rather than restated: a second copy of "who
 * counts as staff" is a second answer to it, and the copy nobody edits is the
 * one that starts lying (§40, no parallel versions).
 *
 * @param {object[]} agents
 * @returns {object[]} one card per hired employee
 */
export function customerOpsStaff(agents = []) {
  return (agents || [])
    .filter((a) => a && a.department_id === CUSTOMER_OPS_DEPARTMENT_ID && isHireReadyForTeam(a))
    .map((a) => ({
      agent_id: a.id,
      name: a.display_name || null,
      role: a.role_title || null,
      role_id: matchRoleId(a),
      department_id: CUSTOMER_OPS_DEPARTMENT_ID,
      hired: true,
      executor_uri: a.executor_uri || null,
      hired_at: a.hired_at || a.created_date || null,
      citations: [{ type: "agent", id: a.id }],
    }));
}

/** Which catalogue role, if any, a hire's `role_title` claims. */
function matchRoleId(agent) {
  const title = String(agent?.role_title || "").trim().toLowerCase();
  if (!title) return null;
  const hit = Object.values(CUSTOMER_OPS_ROLES).find(
    (r) => r.name.toLowerCase() === title || r.role.toLowerCase() === title || r.id === title,
  );
  return hit ? hit.id : null;
}

/**
 * Customer Operations OS view.
 *
 * §38 (headcount). `team` used to be `CUSTOMER_OPS_ROLES` — seven job titles
 * with `status: "active"` stamped on any that had a case routed to it. A
 * workspace where nobody had ever been hired therefore rendered a staffed
 * seven-person department. The constant is now emitted as what it is, a
 * `role_catalogue` of routing buckets carrying REAL open-case counts and no
 * status of its own, and `team` is derived from Agent rows: no hires, no team.
 *
 * @param {object[]} cases
 * @param {object[]} messages
 * @param {object[]} [agents] real Agent rows for this workspace
 */
export function buildCustomerOpsView(cases = [], messages = [], agents = []) {
  const open = cases.filter((c) => !["resolved", "closed"].includes(c.status));
  const humanRequired = cases.filter((c) => c.status === "human_required" || c.status === "escalated");
  const founderQueue = cases.filter(isFounderVisibleCase).filter((c) => !["resolved", "closed"].includes(c.status));

  const byRole = {};
  for (const roleId of Object.keys(CUSTOMER_OPS_ROLES)) {
    byRole[roleId] = open.filter((c) => c.assigned_role === roleId).length;
  }

  const channels = {};
  for (const c of open) {
    channels[c.channel] = (channels[c.channel] || 0) + 1;
  }

  const team = customerOpsStaff(agents);
  const staffByRole = new Map();
  for (const employee of team) {
    if (employee.role_id && !staffByRole.has(employee.role_id)) {
      staffByRole.set(employee.role_id, employee);
    }
  }

  const cards = open
    .sort((a, b) => {
      // Most severe first, off the one rank table — see PRIORITY_RANK.
      const pa = PRIORITY_RANK[a.priority] ?? PRIORITY_RANK.normal;
      const pb = PRIORITY_RANK[b.priority] ?? PRIORITY_RANK.normal;
      if (pa !== pb) return pb - pa;
      return Date.parse(b.last_message_at || 0) - Date.parse(a.last_message_at || 0);
    })
    .map((c) => caseCard(c, messages, staffByRole));

  /* The catalogue. Not people: `open_cases` is a real count of where a case
   * WOULD go, and `staffed_by` is null until somebody actually holds the role.
   * There is deliberately no `status` field — a bucket has no state to be in. */
  const roleCatalogue = Object.values(CUSTOMER_OPS_ROLES).map((role) => ({
    ...role,
    open_cases: byRole[role.id] || 0,
    staffed_by: staffByRole.get(role.id)
      ? { agent_id: staffByRole.get(role.id).agent_id, name: staffByRole.get(role.id).name }
      : null,
    citations: [{ type: "role", id: role.id }],
  }));

  return {
    stats: {
      open: open.length,
      human_required: humanRequired.length,
      /* UNKNOWN, said as null, because nothing writes this status.
       *
       * `escalated` is a legal value in the CustomerCase schema and NO code path
       * in this repository ever sets it — the escalation state this system
       * actually writes is `human_required`, which is counted directly above and
       * which every reader here already pairs with `escalated`. Counting rows
       * that cannot exist produced a hard 0, and a 0 on an escalations tile
       * reads as "nothing is escalated" — the most flattering possible reading
       * of a number that was never measured (§38).
       *
       * Null forces the question. Anyone wanting the real count wants
       * `human_required`; anyone wanting THIS count must first make something
       * write the status. */
      escalated: null,
      critical: open.filter((c) => c.priority === "critical").length,
      founder_queue: founderQueue.length,
      /* REAL closures only. `closed` is also written by the duplicate merge,
       * and a merged row is not a customer who was answered — counting it here
       * is the Resolved tile inventing a resolution nobody performed (§38). */
      resolved: cases.filter(isRealClosure).length,
      merged_duplicates: cases.filter((c) => c.closed_reason === MERGED_DUPLICATE).length,
    },
    channels,
    // Real hired employees only. Empty means NOT STAFFED, and says so by
    // being empty rather than by naming seven people who were never hired.
    team,
    staffed: team.length > 0,
    headcount: team.length,
    role_catalogue: roleCatalogue,
    cases: cards,
    founder_queue: founderQueue.map((c) => caseCard(c, messages, staffByRole)),
    citations: {
      case_count: cases.length,
      message_count: messages.length,
      hired_agent_count: team.length,
    },
  };
}

/** @param {object} customerOpsView */
export function customerOpsBriefLines(customerOpsView) {
  if (!customerOpsView?.stats?.open) return [];
  const lines = [];
  if (customerOpsView.stats.human_required) {
    lines.push(`${customerOpsView.stats.human_required} customer case(s) need a human — escalated automatically.`);
  }
  if (customerOpsView.stats.founder_queue) {
    lines.push(`${customerOpsView.stats.founder_queue} in founder queue (VIP, churn risk, or critical).`);
  }
  return lines;
}

function groupCount(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!key) continue;
    const row = map.get(key) || { key, count: 0, cases: [] };
    row.count += 1;
    row.cases.push(item.id);
    map.set(key, row);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

/**
 * Customer Intelligence — fold cases into organizational learning.
 * Deterministic rollup feeding other departments.
 * @param {object[]} cases
 * @param {object[]} messages
 */
export function buildCustomerIntelligence(cases = [], messages = []) {
  const all = cases;
  const open = cases.filter((c) => !["resolved", "closed"].includes(c.status));
  const resolved = cases.filter(isRealClosure);
  const escalated = cases.filter((c) => c.status === "human_required" || c.status === "escalated");

  const recurring_issues = groupCount(all, (c) => `${c.category}:${c.intent}`)
    .filter((g) => g.count >= 2)
    .slice(0, 8)
    .map((g) => ({
      pattern: g.key,
      count: g.count,
      case_ids: g.cases,
      severity: g.count >= 3 ? "high" : "medium",
    }));

  const feature_requests = all
    .filter((c) => c.category === "product" || String(c.intent || "").includes("feature")
      || String(c.subject || "").toLowerCase().includes("feature"))
    .slice(0, 10)
    .map((c) => ({
      case_id: c.id,
      case_number: c.case_number,
      subject: c.subject,
      customer: c.customer_name || c.customer_email,
      sentiment: c.sentiment,
    }));

  const pain_points = groupCount(
    all.filter((c) => c.sentiment === "negative" || c.sentiment === "frustrated"),
    (c) => c.category,
  ).slice(0, 6).map((g) => ({
    category: g.key,
    mentions: g.count,
    case_ids: g.cases,
  }));

  const churn_signals = open
    .filter((c) => c.needs_founder || c.risk_level === "high"
      || c.sentiment === "frustrated"
      || String(c.subject || "").toLowerCase().includes("cancel"))
    .map((c) => ({
      case_id: c.id,
      case_number: c.case_number,
      customer: c.customer_name || c.customer_email,
      risk_level: c.risk_level,
      reasons: [
        c.needs_founder ? "VIP/founder flag" : null,
        c.sentiment === "frustrated" ? "frustrated sentiment" : null,
        c.status === "human_required" ? "human escalation" : null,
        String(c.subject || "").toLowerCase().includes("cancel") ? "cancellation language" : null,
      ].filter(Boolean),
    }))
    .slice(0, 8);

  const byCustomer = new Map();
  for (const c of all) {
    const email = c.customer_email;
    if (!email) continue;
    const row = byCustomer.get(email) || {
      customer_email: email,
      customer_name: c.customer_name,
      sentiments: [],
      cases: 0,
    };
    row.cases += 1;
    if (c.sentiment) row.sentiments.push(c.sentiment);
    byCustomer.set(email, row);
  }
  const sentiment_evolution = [...byCustomer.values()]
    .filter((r) => r.cases >= 2)
    .map((r) => ({
      customer: r.customer_name || r.customer_email,
      case_count: r.cases,
      trend: r.sentiments.includes("frustrated") ? "declining"
        : r.sentiments.includes("positive") ? "positive" : "stable",
      latest_sentiment: r.sentiments[r.sentiments.length - 1] || "neutral",
    }))
    .slice(0, 8);

  const escalation_patterns = {
    total_escalations: escalated.length,
    escalation_rate: all.length ? Math.round((escalated.length / all.length) * 100) : 0,
    by_category: groupCount(escalated, (c) => c.category).slice(0, 5),
  };

  const resolution_quality = {
    resolved_count: resolved.length,
    open_count: open.length,
    human_required_open: open.filter((c) => c.status === "human_required").length,
  };

  const knowledge_gaps = groupCount(escalated, (c) => c.category)
    .filter((g) => g.count >= 1)
    .map((g) => ({
      topic: g.key,
      escalations: g.count,
      suggestion: `Review docs and macros for ${g.key} — ${g.count} escalation(s).`,
    }))
    .slice(0, 6);

  const engineering_feed = open
    .filter((c) => c.needs_engineering || c.category === "technical")
    .map((c) => ({
      case_id: c.id,
      case_number: c.case_number,
      subject: c.subject,
      priority: c.priority,
      linked_missions: c.linked_mission_ids || [],
    }))
    .slice(0, 10);

  const product_feed = feature_requests.slice(0, 8);

  const marketing_feed = pain_points
    .filter((p) => p.category === "product" || p.category === "success")
    .map((p) => ({
      theme: p.category,
      customer_interest: p.mentions,
      angle: "Address in positioning or onboarding content",
    }))
    .slice(0, 5);

  const documentation_feed = knowledge_gaps.map((g) => ({
    topic: g.topic,
    priority: g.escalations >= 2 ? "high" : "normal",
    action: g.suggestion,
  }));

  const billing_feed = open
    .filter((c) => c.needs_billing || c.category === "billing")
    .map((c) => ({
      case_id: c.id,
      case_number: c.case_number,
      subject: c.subject,
      intent: c.intent,
    }))
    .slice(0, 8);

  const legal_feed = open
    .filter((c) => c.needs_legal || c.category === "legal")
    .map((c) => ({
      case_id: c.id,
      case_number: c.case_number,
      subject: c.subject,
    }))
    .slice(0, 5);

  const recommendations = [];
  if (churn_signals.length) {
    recommendations.push({
      for: "founder",
      priority: "critical",
      text: `${churn_signals.length} customer(s) show churn or VIP risk — review founder queue.`,
    });
  }
  if (recurring_issues.length) {
    recommendations.push({
      for: "chief_of_staff",
      priority: "high",
      text: `${recurring_issues.length} recurring issue pattern(s) — coordinate Engineering and Product.`,
    });
  }
  if (engineering_feed.length) {
    recommendations.push({
      for: "engineering",
      priority: "high",
      text: `${engineering_feed.length} open case(s) need engineering — spawn missions via bridge when ready.`,
    });
  }
  if (documentation_feed.length) {
    recommendations.push({
      for: "documentation",
      priority: "normal",
      text: `${documentation_feed.length} knowledge gap(s) detected from escalations.`,
    });
  }

  return {
    recurring_issues,
    feature_requests,
    pain_points,
    churn_signals,
    sentiment_evolution,
    escalation_patterns,
    resolution_quality,
    knowledge_gaps,
    dept_feeds: {
      engineering: engineering_feed,
      product: product_feed,
      marketing: marketing_feed,
      documentation: documentation_feed,
      billing: billing_feed,
      legal: legal_feed,
    },
    recommendations,
    citations: { cases_analyzed: all.length, messages_analyzed: messages.length },
  };
}

/**
 * Full Customer Operations department snapshot for Company OS.
 * @param {object[]} cases
 * @param {object[]} messages
 * @param {object[]} [agents] real Agent rows — the only source of headcount
 */
export function buildCustomerOpsDepartment(cases = [], messages = [], agents = []) {
  const view = buildCustomerOpsView(cases, messages, agents);
  const intelligence = buildCustomerIntelligence(cases, messages);
  return {
    id: "customer_operations",
    name: "Customer Operations",
    tagline: "Every conversation makes the company smarter.",
    ...view,
    intelligence,
  };
}

/** Parse "Name <email@x.com>" or bare email. */
export function parseFromHeader(from) {
  const raw = String(from || "").trim();
  const angle = raw.match(/^(.*?)\s*<([^>]+)>$/);
  if (angle) {
    return {
      name: angle[1].replace(/^["']|["']$/g, "").trim() || null,
      email: angle[2].trim().toLowerCase(),
    };
  }
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
    return { name: null, email: raw.toLowerCase() };
  }
  return { name: raw || null, email: null };
}

/**
 * Bridge: Gmail (or any channel) messages → Customer Cases.
 * Does not modify Mission Runtime — Cases are the truth.
 * @param {object} sr
 * @param {object} opts
 */
export async function syncChannelMessagesToCases(sr, {
  workspace,
  ownerEmail,
  members,
  messages = [],
  channel = "email",
}) {
  const results = [];
  for (const msg of messages) {
    const from = parseFromHeader(msg.from);
    const customerEmail = from.email;
    if (!customerEmail) {
      results.push({ skipped: true, reason: "no_from_email", message_id: msg.id });
      continue;
    }
    /* The customer's actual words. `body_text` is the decoded message; the
     * snippet is Gmail's preview of it and is only a fallback. Preferring the
     * snippet — which is what this line used to do — is why the engineer sent to
     * fix the bug read 200 characters of a bug report. */
    const text = String(msg.body_text || "").trim() || String(msg.body || "").trim();
    const preview = String(msg.snippet || "").trim();
    const bodySource = text ? (msg.body_source || "full") : (preview ? "snippet" : "empty");
    const body = [msg.subject, text || preview].filter(Boolean).join("\n");
    const result = await ingestCaseMessage(sr, {
      workspace,
      ownerEmail,
      members,
      customerEmail,
      customerName: from.name,
      channel,
      subject: msg.subject || "(no subject)",
      body,
      authorName: from.name,
      authorEmail: customerEmail,
      kind: "inbound",
      externalId: msg.id ? `${channel}:${msg.id}` : null,
      threadKey: threadKeyFor(channel, msg.threadId),
      bodySource,
      // Read by `gmailListMessages` and, until now, dropped on the floor here.
      messageIdHeader: msg.message_id_header || null,
    });
    results.push({
      skipped: Boolean(result.skipped),
      case_id: result.case?.id,
      case_number: result.case?.case_number,
      escalated: result.escalated,
      needs_engineering: result.analysis?.needs_engineering,
      message_id: msg.id,
      thread_key: threadKeyFor(channel, msg.threadId),
      body_source: bodySource,
    });
  }
  return {
    synced: results.filter((r) => !r.skipped).length,
    skipped: results.filter((r) => r.skipped).length,
    results,
  };
}

/** A mission in one of these states is finished and does not hold the case. */
export const TERMINAL_MISSION_STATUSES = Object.freeze(["completed", "refused", "failed", "inconclusive"]);

/**
 * The one Objective state that does NOT keep owning the customer's case.
 *
 * `failed` means recovery was exhausted — the customer's bug is still there.
 * Every other end state genuinely settles the case: `achieved` fixed it, and
 * `cancelled` was the founder deciding to stop. Only this one leaves the
 * customer holding the original problem, so only this one is retriable.
 */
export const RETRIABLE_OBJECTIVE_STATUS = "failed";

/**
 * How many failed engineering attempts a case gets before it stops being the
 * machine's problem.
 *
 * The old rule was that ANY objective, in any state, owned the case forever.
 * That made a single failed attempt permanent: the fix never ran again, and the
 * customer was never told — the §26 loss, with a `failed` row as the only trace.
 * Retrying without a bound trades that for the loop the original comment feared,
 * an objective opened every time one dies.
 *
 * So: bounded, and the bound is named here rather than buried in a condition.
 * On the last one the case goes to a human, loudly.
 */
export const MAX_ENGINEERING_DISPATCH_ATTEMPTS = 3;

/** How far back to look when counting a case's failed attempts. */
const DISPATCH_HISTORY_CAP = 10;

/**
 * THE ONE DEDUPE KEY for engineering work on a customer case.
 *
 * Two paths could start that work and they used to answer different questions.
 * `spawnEngineeringMissionFromCase` (the founder's "Open Engineering mission"
 * button) asked "does `linked_mission_ids` hold a live Mission?". The Customer
 * Operations tick asked "does an Objective exist for this case?". A founder who
 * pressed the button got mission m1 and no Objective; five minutes later the
 * tick saw no Objective, made one, and delegated m2 — two real Claude Code
 * sessions billed against one customer bug.
 *
 * So both questions are asked here, once, and BOTH callers refuse on either
 * answer. The key is not "a mission exists" and not "an objective exists"; it is
 * *this case already has engineering work dispatched*, and it is true when
 * either is so.
 *
 * A settled objective still counts, with ONE exception. `achieved` fixed the
 * bug and `cancelled` was the founder stopping the work, so neither reopens.
 * `failed` is different: recovery was exhausted and the customer still has the
 * problem. Treating that as ownership meant one dead attempt buried the case
 * permanently, which is why `RETRIABLE_OBJECTIVE_STATUS` exists — and why the
 * retry is bounded by `MAX_ENGINEERING_DISPATCH_ATTEMPTS` rather than free.
 *
 * The result is always returned to the caller, so a refusal names what already
 * owns the work instead of being a silent no-op.
 *
 * @param {object} sr service-role client
 * @param {object} customerCase a real CustomerCase row
 * @param {{workspaceId?:string|null, heal?:boolean}} [opts]
 * @returns {Promise<{dispatched:boolean, via:"mission"|"objective"|null,
 *                    mission:object|null, objective:object|null,
 *                    failed_attempts?:number, attempts_exhausted?:boolean}>}
 */
export async function engineeringDispatchForCase(sr, customerCase, { workspaceId = null, heal = true } = {}) {
  const c = customerCase || {};
  const out = { dispatched: false, via: null, mission: null, objective: null };
  if (!c.id) return out;
  const ws = workspaceId || c.workspace_id || null;

  if (typeof sr?.entities?.Mission?.get === "function") {
    for (const missionId of c.linked_mission_ids || []) {
      if (!missionId) continue;
      const mission = await sr.entities.Mission.get(missionId).catch(() => null);
      if (!mission || TERMINAL_MISSION_STATUSES.includes(mission.status)) continue;
      // Tenancy re-checked rather than trusted from the pointer.
      if (ws && mission.workspace_id && mission.workspace_id !== ws) continue;
      return { dispatched: true, via: "mission", mission, objective: null };
    }
  }

  const { owner, failed_attempts } = await objectivesOwningCase(sr, c, ws, heal);
  if (owner) {
    return { dispatched: true, via: "objective", mission: null, objective: owner, failed_attempts };
  }
  /* Nothing live owns the case. Whether it may be dispatched AGAIN depends on
   * how many attempts already died on it — and past the bound the answer is a
   * person, not another mission. `dispatched` stays false because that is the
   * truth; `attempts_exhausted` is what callers must refuse on. */
  return {
    ...out,
    failed_attempts,
    attempts_exhausted: failed_attempts >= MAX_ENGINEERING_DISPATCH_ATTEMPTS,
  };
}

/**
 * The machine has stopped trying, so a person is told — once.
 *
 * This is the whole point of bounding the retry. An exhausted case that simply
 * stops being dispatched is the original defect wearing a counter: the customer
 * still has the bug and nobody knows. So exhaustion is written onto the case as
 * a state a human reads (`human_required`, `needs_founder`) and onto the
 * timeline as a message that says how many attempts died and why it stopped.
 *
 * Idempotent on `external_id`: the tick runs repeatedly and the founder must be
 * told once, not once per tick.
 *
 * @returns {Promise<{escalated: boolean, already: boolean}>}
 */
export async function escalateExhaustedEngineering(sr, {
  workspace,
  ownerEmail,
  members,
  customerCase,
  failedAttempts,
}) {
  const externalId = `case:${customerCase.id}:engineering_exhausted`;

  if (typeof sr?.entities?.CaseMessage?.filter === "function") {
    const seen = await sr.entities.CaseMessage
      .filter({ case_id: customerCase.id, external_id: externalId }, "-created_date", 1)
      .catch(() => []);
    if ((seen || []).length) return { escalated: false, already: true };
  }

  if (typeof sr?.entities?.CustomerCase?.update === "function") {
    await sr.entities.CustomerCase.update(customerCase.id, {
      status: "human_required",
      needs_founder: true,
    }).catch(() => null);
  }

  if (typeof sr?.entities?.CaseMessage?.create === "function") {
    await sr.entities.CaseMessage.create({
      case_id: customerCase.id,
      workspace_id: workspace?.id || customerCase.workspace_id,
      owner_email: ownerEmail || customerCase.owner_email,
      member_emails: members || customerCase.member_emails || [],
      kind: "escalation",
      channel: "internal",
      author_name: "Customer Operations",
      body: `Engineering gave up on this case after ${failedAttempts} failed attempt(s) `
        + `(the bound is ${MAX_ENGINEERING_DISPATCH_ATTEMPTS}). No further mission will be dispatched `
        + "automatically. The customer's problem is unresolved and this case now needs a person.",
      external_id: externalId,
      intelligence: {
        engineering_attempts_exhausted: true,
        failed_attempts: failedAttempts,
        max_attempts: MAX_ENGINEERING_DISPATCH_ATTEMPTS,
      },
    }).catch(() => null);
  }

  return { escalated: true, already: false };
}

/**
 * The Objective that owns this case, by the link OR by the store.
 *
 * Two lookups because they fail differently: the link is missing when a tick
 * died between `Objective.create` and the link write, and the query is
 * unavailable when the entity is not deployed. Either one finding an objective
 * is enough to refuse to create a second.
 */
async function objectivesOwningCase(sr, customerCase, workspaceId, heal) {
  const isRetriable = (o) => o?.status === RETRIABLE_OBJECTIVE_STATUS;
  let linkedFailed = false;

  if (customerCase.linked_objective_id && typeof sr?.entities?.Objective?.get === "function") {
    const byLink = await sr.entities.Objective.get(customerCase.linked_objective_id).catch(() => null);
    if (byLink && (!workspaceId || byLink.workspace_id === workspaceId)) {
      // Still the fast path for the case that matters: a live objective owns
      // this case and nothing else needs reading.
      if (!isRetriable(byLink)) return { owner: byLink, failed_attempts: 0 };
      // A failed link is not an owner. Fall through and count the attempts.
      linkedFailed = true;
    }
  }

  if (typeof sr?.entities?.Objective?.filter !== "function") {
    return { owner: null, failed_attempts: linkedFailed ? 1 : 0 };
  }
  const rows = await sr.entities.Objective
    .filter({ workspace_id: workspaceId, customer_case_id: customerCase.id }, "-created_date", DISPATCH_HISTORY_CAP)
    .catch(() => []);
  const mine = (rows || []).filter((o) => o?.id
    && (!workspaceId || o.workspace_id === workspaceId)
    && o.customer_case_id === customerCase.id);

  const owner = mine.find((o) => !isRetriable(o)) || null;
  const failedRows = mine.filter(isRetriable);
  // If the link pointed at a failed objective the scan could not see, it still
  // happened — a count that forgets an attempt is a bound that never bites.
  const failed_attempts = failedRows.length
    || (linkedFailed ? 1 : 0);

  if (owner && !customerCase.linked_objective_id && heal
    && typeof sr?.entities?.CustomerCase?.update === "function") {
    // Heal the half-written saga so the next lookup takes the fast path.
    await sr.entities.CustomerCase.update(customerCase.id, { linked_objective_id: owner.id }).catch(() => null);
  }
  return { owner, failed_attempts };
}

/**
 * Close a case, because a PERSON says the customer was answered.
 *
 * Until this existed the only writer of a closed status was the duplicate merge,
 * so `stats.resolved` was structurally pinned at zero and the "Resolved" tile
 * was a tile that could never move. THIS function sends nothing, and that is
 * the whole of what it claims: "answered" is a fact the founder asserts about a
 * reply the user sent themselves, never one this function makes on their behalf.
 *
 * It used to add that no `messages/send` path existed anywhere in the
 * repository. Sending is now a real, separately gated path, so that sentence is
 * gone — a comment here was never in a position to vouch for a repository-wide
 * property, and one that keeps asserting it after it stops being true is worse
 * than no comment at all.
 *
 * `closed_by` records WHO, so a resolution can never be attributed to a machine.
 * The caller supplies it and must have proved it; this function refuses without.
 *
 * @param {object} sr
 * @param {object} opts
 * @returns {Promise<{ok:true, case:object, message:object|null}|{ok:false, error:string}>}
 */
export async function closeCase(sr, {
  workspace,
  customerCase,
  closedBy,
  ownerEmail,
  members,
  note = "",
  status = "resolved",
  now = Date.now(),
} = {}) {
  if (!customerCase?.id) return { ok: false, error: "customer case is required" };
  if (!workspace?.id || customerCase.workspace_id !== workspace.id) {
    return { ok: false, error: "case not found" };
  }
  const by = String(closedBy || "").trim().toLowerCase();
  // §38: a status nobody earned is a fabricated status. A close with no closer
  // is exactly that, so it is refused rather than attributed to "the system".
  if (!by) return { ok: false, error: "a human closer is required to resolve a case" };
  if (!["resolved", "closed"].includes(status)) {
    return { ok: false, error: `status must be resolved or closed, not ${status}` };
  }
  if (["resolved", "closed"].includes(customerCase.status)) {
    return { ok: false, error: `case is already ${customerCase.status}` };
  }

  const at = new Date(now).toISOString();
  const openIssues = customerCase.open_issues || [];
  const patch = {
    status,
    closed_reason: ANSWERED_BY_HUMAN,
    closed_by: by,
    owner_human: by,
    resolved_at: at,
    open_issues: [],
    resolved_issues: [...new Set([...(customerCase.resolved_issues || []), ...openIssues])],
  };
  const updated = await sr.entities.CustomerCase.update(customerCase.id, patch).catch(() => null);
  if (!updated) return { ok: false, error: "case update failed" };

  let message = null;
  if (sr.entities.CaseMessage?.create) {
    message = await sr.entities.CaseMessage.create({
      case_id: customerCase.id,
      workspace_id: workspace.id,
      owner_email: ownerEmail || workspace.owner_email || by,
      member_emails: members || workspace.member_emails || [by],
      kind: "note",
      channel: "internal",
      author_name: by,
      author_email: by,
      body: [
        `${by} closed this case as ${status}.`,
        note ? `Note: ${String(note).slice(0, 4000)}` : null,
        "Nothing was sent from this system — this records that a person answered the customer.",
      ].filter(Boolean).join("\n"),
      external_id: `case:${customerCase.id}:closed`,
      intelligence: { closed_by: by, closed_reason: ANSWERED_BY_HUMAN, sent_by_system: false },
    }).catch(() => null);
  }

  return { ok: true, case: { ...customerCase, ...patch }, message };
}

/**
 * Bridge: Customer Case (needs_engineering) → claimable machine_queue Mission.
 * CustomerCase remains the customer truth; Mission is linked, not merged.
 * Uses enqueueMachineMission so morning watch can claim (Contract + kind).
 */
export async function spawnEngineeringMissionFromCase(sr, {
  workspace,
  ownerEmail,
  members,
  customerCase,
  appendStepFn = null,
  identity = null,
  repo = null,
  doneWhen = null,
  agentId = null,
  environmentId = null,
}) {
  if (!customerCase?.id) throw new Error("customer case is required");
  if (!customerCase.needs_engineering && customerCase.category !== "technical") {
    throw new Error("case is not flagged for engineering");
  }

  const linked = customerCase.linked_mission_ids || [];

  /* THE ONE DEDUPE KEY, asked before anything is spent.
   *
   * Not just `linked_mission_ids` any more: an Objective the Customer Operations
   * Super Agent already opened for this case owns the work too, and enqueueing
   * here on top of it is the second dispatcher — two real sessions, one bug. */
  const dispatch = await engineeringDispatchForCase(sr, customerCase, { workspaceId: workspace?.id });
  if (dispatch.dispatched && dispatch.via === "mission") {
    return { mission: dispatch.mission, case: customerCase, already_linked: true, dispatched_via: "mission" };
  }
  if (dispatch.dispatched && dispatch.via === "objective") {
    // The manager owns it. Say so and create nothing — a refusal that names the
    // owner is not a failure, it is the dedupe working.
    return {
      mission: null,
      case: customerCase,
      already_linked: true,
      dispatched_via: "objective",
      objective_id: dispatch.objective.id,
      objective_status: dispatch.objective.status,
      reason: `Objective ${dispatch.objective.id} already owns this case (${dispatch.objective.status}). `
        + "Customer Operations delegates it through the one mission funnel; a second mission here "
        + "would be a second Claude Code session on the same customer bug.",
    };
  }
  if (dispatch.attempts_exhausted) {
    /* The bound bit. Refuse, and make sure the case is sitting in a human's
     * queue rather than quietly not being worked. */
    await escalateExhaustedEngineering(sr, {
      workspace,
      ownerEmail,
      members,
      customerCase,
      failedAttempts: dispatch.failed_attempts,
    });
    return {
      mission: null,
      case: customerCase,
      already_linked: false,
      attempts_exhausted: true,
      failed_attempts: dispatch.failed_attempts,
      reason: `Engineering already failed this case ${dispatch.failed_attempts} time(s), which is the `
        + `bound (${MAX_ENGINEERING_DISPATCH_ATTEMPTS}). The case has been escalated to a person `
        + "instead of dispatched again.",
    };
  }

  if (typeof appendStepFn !== "function") {
    throw new Error("appendStepFn required to enqueue an engineering mission from a case");
  }

  const goal = `[${customerCase.case_number}] ${customerCase.subject || "Customer engineering issue"}`;
  // Soft dedupe: another concurrent spawn may have enqueued before linked_mission_ids updated.
  if (workspace?.id && customerCase.case_number && typeof sr.entities.Mission.filter === "function") {
    const prefix = `[${customerCase.case_number}]`;
    const running = await sr.entities.Mission.filter(
      { workspace_id: workspace.id, status: "running" },
      "-created_date",
      40,
    ).catch(() => []);
    const openTwin = (running || []).find(
      (m) => String(m.goal || "").startsWith(prefix) && !TERMINAL_MISSION_STATUSES.includes(m.status),
    );
    if (openTwin) {
      return { mission: openTwin, case: customerCase, already_linked: true };
    }
  }
  const enq = await enqueueMachineMission(sr, {
    workspace,
    ownerEmail,
    members,
    goal,
    title: goal.slice(0, 120),
    agentId: agentId || null,
    environmentId: environmentId || null,
    /* Where a dispatched defect gets fixed. The case may name a repository; a
     * founder pressing the button may pass one; otherwise this is managed work
     * like any other and binds the same way a Super Agent's delegation does —
     * one shared resolver, so the two dispatchers cannot drift into two
     * different ideas of a default. */
    repo: repo || customerCase.repo || await resolveManagedRepo(sr, {
      workspaceId: workspace?.id,
      agentRow: agentId && sr?.entities?.Agent?.get
        ? await sr.entities.Agent.get(agentId).catch(() => null)
        : null,
    }),
    doneWhen: doneWhen || null,
    appendStep: appendStepFn,
    identity,
  });
  if (!enq.ok) {
    throw new Error(enq.error || "failed to enqueue engineering mission from case");
  }

  const mission = enq.mission;
  // Re-read case before link write — concurrent spawn may have won the link race.
  const freshCase = await sr.entities.CustomerCase.get(customerCase.id).catch(() => customerCase);
  const freshLinked = freshCase?.linked_mission_ids || linked;
  for (const mid of freshLinked) {
    if (mid === mission.id) continue;
    const existing = await sr.entities.Mission.get(mid).catch(() => null);
    if (existing && !TERMINAL_MISSION_STATUSES.includes(existing.status)) {
      // Close the orphan we just enqueued so it is not claimable ghost work.
      await sr.entities.Mission.update(mission.id, {
        status: "failed",
        summary: "Superseded — concurrent case→mission link race",
        lease_holder: null,
        leased_at: null,
        closed_at: new Date().toISOString(),
      }).catch(() => {});
      return {
        mission: existing,
        case: freshCase || customerCase,
        already_linked: true,
        orphan_mission_id: mission.id,
        orphan_closed: true,
      };
    }
  }
  const nextLinked = [...freshLinked, mission.id];
  await sr.entities.CustomerCase.update(customerCase.id, {
    linked_mission_ids: nextLinked,
  });

  await sr.entities.CaseMessage.create({
    case_id: customerCase.id,
    workspace_id: workspace.id,
    owner_email: ownerEmail,
    member_emails: members,
    kind: "engineering_update",
    channel: "internal",
    author_name: "Customer Operations",
    body: `Engineering mission queued for linked machine: ${mission.id} (${mission.kind || "machine_queue"}). Case linked — Engineering will work this; Customer Ops keeps the customer timeline.`,
    intelligence: {
      bridge: "case_to_mission",
      mission_id: mission.id,
      machine_queue: true,
      executor: mission.executor || null,
    },
  });

  return {
    mission,
    case: { ...customerCase, linked_mission_ids: nextLinked },
    already_linked: false,
    contract_id: enq.contract_id || enq.contract?.id || null,
    ui: enq.ui || { state: "ready", label: "Ready" },
  };
}
