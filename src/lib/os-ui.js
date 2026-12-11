/** Pure OS UI helpers — testable without React. */

export function citeText(citations) {
  if (!citations || typeof citations !== "object") return "";
  const parts = [];
  if (citations.missions_in_window != null) parts.push(`${citations.missions_in_window} missions`);
  if (citations.precedent_count != null) parts.push(`${citations.precedent_count} precedents`);
  if (citations.pending_approvals != null) parts.push(`${citations.pending_approvals} pending`);
  if (citations.runtime_snapshots != null) parts.push(`${citations.runtime_snapshots} runtime snapshots`);
  /* NO CITATIONS IS NOT A CITATION.
   *
   * This returned the string "ledger-grounded" when `parts` was empty — that
   * is, it printed the evidence claim precisely in the case where there is no
   * evidence, and rendered it under the answer as its provenance footer. It is
   * manufactured provenance produced from the ABSENCE of provenance, which is
   * the §38 violation with the worst blast radius in the client: every other
   * fabrication here is a number, and this one is the sentence that tells the
   * founder the numbers can be trusted.
   *
   * Empty string, so the caller renders nothing. An answer with no citations is
   * an answer with no citations, and the honest surface for that is silence. */
  return parts.length ? parts.join(" · ") : "";
}

export function formatCitations(citations) {
  if (!citations) return "";
  if (typeof citations === "string") return citations;
  if (Array.isArray(citations)) {
    const parts = citations.map((c) => {
      if (typeof c === "string") return c;
      if (c.type === "mission") return `mission ${c.id?.slice(0, 8) || "?"}`;
      if (c.type === "approval") return `approval ${c.id?.slice(0, 8) || "?"}`;
      if (c.type === "runtime_snapshot") return "runtime snapshot";
      return c.type || "ledger";
    });
    /* NO CITATIONS IS NOT A CITATION.
   *
   * This returned the string "ledger-grounded" when `parts` was empty — that
   * is, it printed the evidence claim precisely in the case where there is no
   * evidence, and rendered it under the answer as its provenance footer. It is
   * manufactured provenance produced from the ABSENCE of provenance, which is
   * the §38 violation with the worst blast radius in the client: every other
   * fabrication here is a number, and this one is the sentence that tells the
   * founder the numbers can be trusted.
   *
   * Empty string, so the caller renders nothing. An answer with no citations is
   * an answer with no citations, and the honest surface for that is silence. */
  return parts.length ? parts.join(" · ") : "";
  }
  return citeText(citations);
}

/**
 * Has this LEDGER step settled? — i.e. did the effect it records finish.
 *
 * THE BUG THIS REPLACES, and it is worth stating because it looked like a
 * style choice. Two views counted progress with
 *
 *     detail.steps.filter((s) => s.closed_at || s.status === "done")
 *
 * and `Step.json` has NEITHER field. Its properties are `mission_id, seq, kind,
 * title, detail, state, resolves_seq, payload, signer, signature, leaf_hash, …`
 * — the settled flag is `state`, whose enum is `proposed | done | failed |
 * abandoned`. So both filters counted zero, always. The employee's progress rail
 * pinned itself to index 0 and read "In progress · Queued · Queued" for a
 * mission whose every step had finished hours ago, and the mission rail never
 * applied its `.done` class to anything. Nothing failed loudly: `undefined ||
 * undefined === "done"` is simply false, forever.
 *
 * `proposed` is deliberately NOT settled. `Step.json` says why: an effect is
 * written `proposed` before it happens and resolved by APPENDING a second row,
 * so a tick that died mid-flight leaves a `proposed` row with no resolution —
 * and that reads as an honest "we do not know what happened", which is the one
 * thing a progress rail must not round up to done.
 *
 * `failed` and `abandoned` ARE settled: they are finished, and a rail that
 * showed a failed step as still running would be waiting for something that is
 * never coming.
 */
export function ledgerStepIsSettled(step) {
  const state = String(step?.state || "");
  return state === "done" || state === "failed" || state === "abandoned";
}

/** How many of a mission's ledger steps have settled. */
export function settledStepCount(steps) {
  return (Array.isArray(steps) ? steps : []).filter(ledgerStepIsSettled).length;
}

/** True when at least one ledger row carries a `state` (the base44 Step.json shape). */
export function stepsReportState(steps) {
  return (Array.isArray(steps) ? steps : []).some(
    (s) => s && typeof s === "object" && s.state != null && String(s.state).trim() !== "",
  );
}

/** Said over a running mission's rail when the plane sends no per-step state. */
export const STEP_STATE_NOT_REPORTED =
  "This plane does not report each step's own state, so these rows are what was recorded, in order — not which one is running now.";

/**
 * THE ONE READING OF A PROGRESS RAIL, for the employee card and the mission page.
 *
 * `ledgerStepIsSettled` reads `state`, and the Supabase plane has no such
 * column: `mission_steps` is `id, seq, kind, title, detail, payload,
 * created_at` (migration 20260812194500) and `mission_detail` selects exactly
 * those. So on every row this plane sends, `settledStepCount` is 0, row 0 was
 * pinned "In progress" and every later row "Queued" — over a COMPLETED mission
 * whose verification step had run. "Queued" on a finished check says the check
 * has not happened, which is the opposite of the record.
 *
 * Three readings, decided by what the rows actually carry:
 *   · some row carries `state` (base44 Step.json): unchanged — settled rows are
 *     Complete, the next is In progress, the rest Queued; clamped to the last
 *     row on a whole list, unclamped on a cut one (see the views for why);
 *   · no row carries `state`, mission settled: it can write no more steps, so
 *     every row on record happened — all Complete, none current;
 *   · no row carries `state`, mission running: which row is "current" is not on
 *     record, so none is called current or queued. Each reads "Recorded" and
 *     `note` says per-step state is not reported, rather than guessing.
 *
 * `stepIdx` keeps the views' existing meaning: rows below it are done, the row
 * at it is current. -1 marks nothing.
 *
 * @param {object[]|null|undefined} steps ledger rows from `mission_detail`
 * @param {{ missionSettled?: boolean, cut?: boolean }} [opts]
 * @returns {{ stepIdx: number, note: string|null, hint: (i: number) => string|null }}
 */
export function stepRail(steps, { missionSettled = false, cut = false } = {}) {
  const rows = Array.isArray(steps) ? steps : [];
  if (!rows.length) return { stepIdx: -1, note: null, hint: () => null };
  if (stepsReportState(rows)) {
    const settled = settledStepCount(rows);
    const stepIdx = cut ? settled : Math.min(rows.length - 1, settled);
    return {
      stepIdx,
      note: null,
      hint: (i) => (i < stepIdx ? "Complete" : i === stepIdx ? "In progress" : "Queued"),
    };
  }
  if (missionSettled) return { stepIdx: rows.length, note: null, hint: () => "Complete" };
  return { stepIdx: -1, note: STEP_STATE_NOT_REPORTED, hint: () => "Recorded" };
}

export function decisionOptions(decision) {
  const opts = decision?.options;
  return Array.isArray(opts) && opts.length ? opts : ["approve", "deny"];
}

/** Options written on the item — empty if none. Never invent approve/deny (§17). */
export function writtenDecisionOptions(decision) {
  const opts = decision?.options;
  return Array.isArray(opts) ? opts.map(String).filter(Boolean) : [];
}

/**
 * The runs-exhausted card's pattern — `BILLING_EXHAUSTED_PATTERN` in
 * supabase/functions/_shared/judgment.ts, which the browser bundle cannot
 * import. test/the-runs-exhausted-card-opens-the-plan-page.test.js renders the
 * card from the plane's own constant, so a drift here turns that file red.
 */
export const RUNS_EXHAUSTED_PATTERN = "billing: runs_exhausted";

/** Where subscribing happens — Settings, Plan tab (Settings.jsx TABS). */
export const PLAN_PAGE_HREF = "/settings#plan";

/**
 * The link an approval option IS, instead of an answer — or null when the
 * option is an ordinary answer.
 *
 * One card today: when a company spends every run, `advance` writes a payment
 * card whose approve cannot raise anything (`answer` returns
 * `limit_raised: false` on every approve; supabase/functions/answer/index.ts).
 * Rendered as an answer button, the yes on the billing moment did nothing. Its
 * affirmative option is the Plan page, where subscribing restarts work. Deny
 * stays an answer: "leave it stopped" is a real decision the plane records.
 *
 * @param {object|null|undefined} decision — one judgment queue item
 * @param {string} opt — one of its written options
 * @returns {{ href: string, label: string } | null}
 */
export function approvalOptionLink(decision, opt) {
  if (String(decision?.pattern || "") !== RUNS_EXHAUSTED_PATTERN) return null;
  if (String(opt) !== "approve") return null;
  return { href: PLAN_PAGE_HREF, label: "Open the Plan page" };
}

export function optionLabel(opt) {
  const labels = { approve: "Approve", deny: "Deny", defer: "Defer" };
  return labels[opt] || String(opt).charAt(0).toUpperCase() + String(opt).slice(1);
}

/** Human-readable warning when API rolled up a truncated window. */
export function describeDataLimits(limits) {
  if (!limits || typeof limits !== "object") return null;
  const parts = [];
  /* `missions_truncated` is the CAP bit, measured on the all-time cap+1 read;
   * `missions_loaded` is the count AFTER the time window (os-brief-edge.ts
   * `dataLimitsFromLoaded`). Pairing them printed "Showing latest 0 missions
   * (cap 80)" for a 24h window with nothing in it — a cap that cut nothing
   * that is shown. Missions are read newest first, so the cap only drops rows
   * OLDER than every loaded row; when the window already dropped loaded rows,
   * everything inside the window was loaded and the cap cut nothing shown. */
  const missionsShown = Number(limits.missions_loaded);
  const windowDroppedLoaded = Number(limits.missions_window_dropped) > 0;
  if (limits.missions_truncated && missionsShown > 0 && !windowDroppedLoaded) {
    parts.push(`Showing latest ${limits.missions_loaded} missions (cap ${limits.missions_cap}) — not the full history`);
  }
  const stepCaps = limits.steps_truncated_missions?.length ?? 0;
  if (stepCaps > 0) {
    parts.push(`${stepCaps} mission${stepCaps === 1 ? "" : "s"} at ${limits.steps_per_mission_cap}-step cap`);
  }
  if (limits.cases_truncated) {
    parts.push(`Customer cases capped at ${limits.cases_cap} (loaded ${limits.cases_loaded}) — older cases may be hidden`);
  }
  if (limits.agents_truncated) {
    parts.push(`Hired agents capped at ${limits.agents_cap} (loaded ${limits.agents_loaded})`);
  }
  if (limits.payment_approvals_truncated) {
    parts.push(`Open payment gates capped at load limit — some may be hidden; refresh or contact support`);
  } else if (limits.payment_stub_missions > 0) {
    parts.push(`${limits.payment_stub_missions} payment gate${limits.payment_stub_missions === 1 ? "" : "s"} recovered outside the mission window`);
  }
  if (limits.acl_heal_truncated) {
    parts.push(`Membership ACL heal incomplete — refresh OS; authorization may still be catching up`);
  }
  return parts.length ? parts.join(" · ") : null;
}

/**
 * What an `answer` response says the answer did NOT set in motion, as
 * sentences, in the plane's own words where it gave them.
 * (supabase/functions/answer/index.ts)
 *
 *  - `billing.limit_raised === false` — the runs-exhausted payment card.
 *    Answering it raises nothing. `billing.next.do` names the one way to raise
 *    the limit (Settings → Plan), and the answer is repeated here. Without it
 *    the user reads "Recorded: Approve", the card leaves Needs You, advance does not
 *    ask again this period, and the company stays stopped.
 *  - `plan_adopted === false` on an APPROVE, or any `plan_adopt_error` — a
 *    plan from the Mac that was not adopted. A plan the user declined is also
 *    `plan_adopted: false`, but with no error. That is their own decision, not a
 *    failure, and nothing is said about it.
 *  - `lease_released === false` — an operational approval whose mission lease
 *    was not given back.
 *
 * `null` in those fields means NOT ATTEMPTED and adds nothing.
 */
export function answerDidNotDo(res) {
  if (!res || typeof res !== "object") return [];
  const out = [];
  const billing = res.billing;
  if (billing && typeof billing === "object" && billing.limit_raised === false) {
    const said = typeof billing.next?.do === "string" ? billing.next.do.trim() : "";
    out.push(said || "No run limit was raised.");
  }
  if (res.plan_adopt_error) {
    out.push(`The plan was not changed: ${String(res.plan_adopt_error).replace(/\.$/, "")}.`);
  } else if (res.plan_adopted === false && res.answer === "approve") {
    out.push("The proposed plan was not adopted.");
  }
  if (res.lease_released === false) {
    const why = res.lease_release_error ? String(res.lease_release_error).replace(/\.$/, "") : "the release failed";
    out.push(`The mission was not released: ${why}.`);
  }
  return out;
}

/** "Recorded: Approve", followed by whatever the response says the answer did not do. */
export function approvalToastMessage(answer, res) {
  const recorded = `Recorded: ${optionLabel(answer)}`;
  const notDone = answerDidNotDo(res);
  return notDone.length ? `${recorded}. ${notDone.join(" ")}` : recorded;
}

/** Short opener for Founder Chat — avoids dumping the full brief headline. */
export function briefChatIntro(brief) {
  if (!brief?.stats) return "Ask about the last 24 hours, missions, or what needs your attention.";
  const { stats, headline } = brief;
  const bits = [];
  if (stats.completed) bits.push(`${stats.completed} completed`);
  if (stats.stopped_safely) bits.push(`${stats.stopped_safely} stopped safely`);
  if (stats.awaiting_you) bits.push(`${stats.awaiting_you} awaiting you`);
  const activity = bits.length ? bits.join(", ") : "no activity in this window";
  const lead = headline?.secondary || headline?.primary || "Morning brief ready";
  return `${lead} (${activity}). Pick a prompt or ask below.`;
}

/** Honest label for heuristic graph token savings (never claim measured billing). */
export function formatTokenSavingsEstimate(snap) {
  const n = snap?.graph_token_savings_estimate;
  if (n == null || Number.isNaN(Number(n))) return null;
  const approx = Math.round(Number(n)).toLocaleString();
  return `~${approx} tokens saved (estimate)`;
}

export function formatCodeContextCite(snap) {
  const ctx = snap?.code_context;
  if (!ctx) return null;
  if (ctx.shown != null && ctx.node_count != null) {
    return `graph ${ctx.shown}/${ctx.node_count} nodes`;
  }
  if (ctx.digest) return `graph ${String(ctx.digest).slice(0, 12)}`;
  return null;
}
