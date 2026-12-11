/**
 * What should the founder do next — grounded in Company OS state only.
 *
 * This is the substrate for a supportive chat: suggestions come from the
 * Company Brain, the judgment queue, and connector health — never from model
 * invention. A later LLM may *phrase* these; it must not *invent* them.
 *
 * §38: quiet healthy company → empty list (no fake urgency). Missing direction
 * or staffing is a real next step, not invention.
 */

import { companyIsStaffed } from "./founder-home.js";
import { companyMacState } from "./company-mac-state.js";
import { BOTTLENECK_LABEL, DECISION_LABEL } from "./company-brain-presentation.js";
import { isTerminalObjective } from "./objective-presentation.js";

const MAX = 5;

/** The rail cuts a chip at 42 characters (`railChipText` below: slice(0, 40) + "…"). */
export const CHIP_BUDGET = 42;

/**
 * The words a chip shows on Elena's rail (`ChatRail.jsx` renders exactly this).
 * Needs You chips carry their own distinguishing label (judgmentChipLabel);
 * the cut stays as a floor. One function, so a test grades the cut the user sees.
 */
export function railChipText(c) {
  const shown = c.chipLabel || c.label;
  return shown.length > CHIP_BUDGET ? `${shown.slice(0, CHIP_BUDGET - 2)}…` : shown;
}

function fitChip(text, budget = CHIP_BUDGET) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return t.length > budget ? `${t.slice(0, budget - 1).trimEnd()}…` : t;
}

/* A lower bound, never a rounded-up one: 8445 minutes is 5.86 days, and
 * "6 days" would claim a silence that had not happened yet. Whole units
 * below the measured span, marked "+" whenever the unit dropped a remainder. */
function spanWords(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m < 0) return null;
  if (m < 90) return `${Math.floor(m)} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}${m % 60 ? "+" : ""} h`;
  const d = Math.floor(m / 1440);
  return `${d}${m % 1440 ? "+" : ""} days`;
}

/** "2026-09-22T08:15:00.000Z" → "22 Sep", read off the question, not a clock. */
function dayWords(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  return `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]}`;
}

/**
 * The visible words of a Needs You chip, leading with what tells it apart.
 *
 * Three chips read "A mission has bee…" with one shared tooltip ("An approval
 * is waiting on you."), because every escalation producer opens its question
 * with the same clause and the rail cuts at 42 characters. The part that
 * differs — the silence the question itself states, the failure count, the
 * mission's goal — sat past the cut. So the known question shapes lead with
 * their distinguishing words; anything else keeps its own title. Every number
 * here comes from the question the producer wrote: a span is floored to a
 * whole unit and marked "+" (never rounded up), and a date is the one the
 * question names.
 *
 * Stall questions come in three shapes, all recognised because approvals keep
 * the text they were raised with: the oldest froze a present-tense duration
 * ("has been running for N minutes"); a short-lived one named ISO instants
 * ("has not checked in from your machine since <ISO>"); the current one is
 * past tense and timeless ("went silent on your machine: it had not checked in
 * for N minutes when this was raised") so the Twin's precedent key stays one
 * class.
 *
 * @param {object} item a judgment queue item
 * @returns {string}
 */
export function judgmentChipLabel(item) {
  const title = String(item?.title || "").replace(/\s+/g, " ").trim();
  const goal = String(item?.summary || "").replace(/\s+/g, " ").trim();
  const withGoal = (head) => fitChip(goal && goal !== title ? `${head} · ${goal}` : head);

  const stalled = title.match(/^A mission has been running for (\d+) minutes without a single check-in/i)
    || title.match(/^A mission went silent on your machine: it had not checked in for (\d+) minutes when this was raised/i);
  if (stalled) {
    const span = spanWords(stalled[1]);
    return withGoal(span ? `Stop? silent ${span}` : "Stop a silent mission?");
  }
  const since = title.match(/^A mission has not checked in from your machine since (\S+?)\s+—/i);
  if (since) {
    const day = dayWords(since[1]);
    return withGoal(day ? `Stop? silent since ${day}` : "Stop a silent mission?");
  }
  const failed = title.match(/^This objective failed (\d+) times/i);
  if (failed) return withGoal(`Retry? failed ${failed[1]}×`);
  if (/^The worker could not start/i.test(title)) return withGoal("Worker could not start");
  return fitChip(title || goal || "Needs your judgment");
}

/**
 * Did the plane say it cannot offer this integration at all? Either marker is
 * enough: `deferred` lists the key, or the integration's own status is
 * `not_configured`. Absent markers (the legacy plane) are not a deferral.
 * @param {object|null|undefined} health connection_health reply
 * @param {"github"|"gmail"} key
 */
function integrationDeferred(health, key) {
  if (Array.isArray(health?.deferred) && health.deferred.includes(key)) return true;
  return health?.[key]?.status === "not_configured";
}

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   why: string,
 *   source: "judgment"|"brain"|"connectors"|"direction"|"staffing",
 *   cite: string,
 *   action: { type: "section"|"prompt"|"send"|"open_hire", section?: string, text?: string, department_id?: string }
 * }} FounderNextSuggestion
 */

/**
 * @param {object|null|undefined} snapshot OS snapshot
 * @param {object|null|undefined} connectionHealth workspace connection_health
 * @returns {FounderNextSuggestion[]}
 */
export function buildFounderNextSuggestions(snapshot, connectionHealth = null) {
  if (snapshot == null) return [];

  /** @type {FounderNextSuggestion[]} */
  const out = [];
  const push = (s) => {
    if (out.length >= MAX) return;
    if (out.some((x) => x.id === s.id)) return;
    out.push(s);
  };

  const judgment = snapshot?.judgment || snapshot?.brief?.judgment || null;
  const items = Array.isArray(judgment?.items) ? judgment.items : [];
  const chipSeen = new Set();
  for (const item of items.slice(0, 3)) {
    if (!item?.id) continue;
    const title = String(item.title || item.summary || "Needs your judgment").slice(0, 72);
    /* Two items can still share every visible word (two missions of one
     * objective, silent the same span): the approval's own id tells them
     * apart rather than one chip hiding behind the other. */
    let chipLabel = judgmentChipLabel(item);
    if (chipSeen.has(chipLabel)) {
      const tag = ` #${String(item.approval_id || item.id).replace(/^approval:/, "").slice(0, 4)}`;
      chipLabel = `${fitChip(chipLabel.replace(/…$/, ""), CHIP_BUDGET - tag.length)}${tag}`;
    }
    chipSeen.add(chipLabel);
    push({
      id: `judgment:${item.id}`,
      label: title,
      chipLabel,
      // The chip's tooltip is the whole question — its own words, not a line
      // every approval chip shares.
      title: String(item.title || item.summary || "Needs your judgment"),
      why: item.kind === "approval"
        ? "An approval is waiting on you."
        : (item.summary || "In Needs You."),
      source: "judgment",
      cite: item.kind === "approval"
        ? `judgment · approval ${String(item.approval_id || item.id).slice(0, 8)}`
        : `judgment · ${item.kind || "item"}`,
      action: item.kind === "approval" && (item.approval_id || item.id)
        ? { type: "prompt", text: `Approve: ${item.approval_id || item.id}` }
        : { type: "section", section: "decisions" },
    });
  }

  const brain = snapshot?.brain;
  const bottleneck = brain?.bottleneck;
  if (bottleneck?.known === true && bottleneck.bottleneck) {
    const key = bottleneck.bottleneck;
    const label = BOTTLENECK_LABEL[key] || key;
    const section = key === "no_execution_capacity" || key === "not_staffed"
      ? "connections"
      : key === "no_direction"
        ? "objectives"
        : key === "founder_attention"
          ? "decisions"
          : "brief";
    push({
      id: `brain:bottleneck:${key}`,
      label,
      why: bottleneck.why || "The Company Brain named this as what is limiting the company.",
      source: "brain",
      cite: "brain · bottleneck",
      action: { type: "section", section },
    });
  }

  const decisions = Array.isArray(brain?.decisions) ? brain.decisions : [];
  const needsJudgment = decisions.find((d) => d?.decision === "founder_judgment_required");
  if (needsJudgment) {
    push({
      id: `brain:decision:${needsJudgment.objective_id || "x"}`,
      label: DECISION_LABEL.founder_judgment_required || "Needs your judgment",
      why: needsJudgment.why || "The Brain will not spend a tick guessing.",
      source: "brain",
      cite: "brain · founder_judgment_required",
      action: { type: "section", section: "objectives" },
    });
  }

  const objectives = snapshot?.objectives || [];
  const live = objectives.filter((o) => o && !isTerminalObjective(o));
  if (live.length === 0) {
    push({
      id: "direction:none",
      label: "State an objective…",
      why: "No live outcome is stated — the company has nothing to manage.",
      source: "direction",
      cite: "objectives · empty",
      action: { type: "prompt", text: "Objective: " },
    });
  }

  const agents = snapshot?.agents || snapshot?.team?.agents || [];
  if (!companyIsStaffed(agents)) {
    push({
      id: "staffing:none",
      label: "Hire someone…",
      why: "No hire-ready employee — Super Agents have nobody to delegate to.",
      source: "staffing",
      cite: "team · empty",
      action: { type: "open_hire", department_id: "engineering" },
    });
  }

  const w = connectionHealth?.workspace || null;
  const mac = companyMacState(connectionHealth);
  if (w) {
    if (!w.cli_linked) {
      push({
        id: "conn:cli",
        label: "Link your machine",
        why: "No CLI token — cloud work cannot reach Claude or Cursor.",
        source: "connectors",
        cite: "connections · cli",
        action: { type: "section", section: "connections" },
      });
    } else if (!w.worker_online || mac.id === "paused") {
      push({
        id: "conn:watch",
        label: "Put a worker on shift",
        why: "Token is linked but no Execution Worker has checked in recently.",
        source: "connectors",
        cite: "connections · worker offline",
        action: { type: "section", section: "connections" },
      });
    } else if (mac.id === "degraded") {
      push({
        id: "conn:watch-repo",
        label: "This machine cannot start work",
        why: mac.detail,
        source: "connectors",
        cite: "connections · watch repo",
        action: { type: "section", section: "connections" },
      });
    }
    /* A plane that cannot offer an integration says so: the Supabase reply
     * lists it in `deferred` and marks it `not_configured`, and answers
     * `github_connected`/`gmail_connected` false for every company. Those
     * falses are not a missing step the user can take — "Connect GitHub" there is
     * a nudge nobody can clear. The legacy plane sends neither marker, so its
     * behaviour is unchanged. */
    const githubDeferred = integrationDeferred(connectionHealth, "github");
    const gmailDeferred = integrationDeferred(connectionHealth, "gmail");
    if (!w.github_connected && !githubDeferred) {
      push({
        id: "conn:github",
        label: "Connect GitHub",
        why: "Engineering missions need a connected repository.",
        source: "connectors",
        cite: "connections · github",
        action: { type: "section", section: "connections" },
      });
    } else if (!(w.repos_registered > 0)) {
      push({
        id: "conn:repo",
        label: "Register a repository",
        why: w.github_connected
          ? "GitHub is connected but no repo is registered for work."
          : "No repository is registered, so engineering missions have nowhere to run.",
        source: "connectors",
        cite: "connections · repos",
        action: { type: "section", section: "connections" },
      });
    }
    if (!w.gmail_connected && !gmailDeferred) {
      push({
        id: "conn:gmail",
        label: "Connect Gmail",
        why: "Customer Operations cannot see the inbox until mail is connected.",
        source: "connectors",
        cite: "connections · gmail",
        action: { type: "section", section: "connections" },
      });
    }
  }

  return out.slice(0, MAX);
}

/**
 * One honest opener for chat — leads with the top suggestion when there is one.
 * @param {object|null|undefined} brief
 * @param {FounderNextSuggestion[]} suggestions
 */
export function founderChatOpener(brief, suggestions = []) {
  const top = suggestions[0];
  if (top) {
    return `I'd start here: ${top.label}. ${top.why}`;
  }
  if (!brief?.stats) {
    return "Ask about the company, state an objective, or connect a tool — I'll stay with what the Company OS actually knows.";
  }
  const { stats, headline } = brief;
  const bits = [];
  if (stats.completed) bits.push(`${stats.completed} completed`);
  if (stats.stopped_safely) bits.push(`${stats.stopped_safely} stopped safely`);
  if (stats.awaiting_you) bits.push(`${stats.awaiting_you} awaiting you`);
  const activity = bits.length ? bits.join(", ") : "no activity in this window";
  const lead = headline?.secondary || headline?.primary || "Company OS is quiet";
  return `${lead} (${activity}). Nothing is queued for your judgment right now.`;
}
