import { useState } from "react";
import { employeeState, displayStateLabel, ownerOfWork } from "../../../lib/os-presentation.js";
import { FOUNDER_PRIORITY_LABELS } from "../../../lib/founder-priority-labels.js";
import { UNKNOWN, NOT_STAFFED, hiredEmployees } from "../../../lib/honest-display.js";
import { writtenDecisionOptions, optionLabel } from "../../../lib/os-ui.js";
import { draftFromDecision } from "../../../lib/employee-chat-context.js";
import WorkerShiftBanner from "../WorkerShiftBanner.jsx";
import { decisionHeadline } from "../../../lib/decision-presentation.js";
import { overnightItemsFromMissionCards } from "../../../lib/brief-overnight.js";
import { companyMacState } from "../../../lib/company-mac-state.js";
import { lookPortraitSrc } from "../../../lib/look-portrait.js";
import { queueUnknownReason } from "./DecisionsView.jsx";
import { composeBriefHeadline, needsYouFact, floorFact, macFact } from "../../../lib/brief-headline.js";

export { overnightItemsFromMissionCards };

/**
 * THE-COMPANY.md §16 §38 — one Needs You number, from the Judgment queue.
 * `stats.awaiting_you` and `judgment.count` are not a second opinion.
 * Missing items is UNKNOWN, never a fabricated empty inbox.
 */
export function judgmentItems(brief) {
  const items = brief?.judgment?.items;
  return Array.isArray(items) ? items : null;
}

export function needsYouFromBrief(brief) {
  const items = judgmentItems(brief);
  return items == null ? null : items.length;
}

/**
 * Persisted Brain record. Display only — never a Needs You count, never PASS.
 * Missing or empty is omitted (Unknown), not a fabricated "no decision".
 */
export function brainRecordFromBrief(brief) {
  const b = brief?.brain;
  if (!b || typeof b !== "object") return null;
  const decision = typeof b.decision === "string" ? b.decision.trim() : "";
  const why = typeof b.why === "string" ? b.why.trim() : "";
  if (!decision || !why) return null;
  if (decision === "PASS" || decision === "completed") return null;
  return {
    decision,
    why,
    recorded_at: typeof b.recorded_at === "string" ? b.recorded_at : null,
  };
}

function namedVerdictSource(item) {
  if (!item || typeof item !== "object") return null;
  if (typeof item.verdict_source === "string" && item.verdict_source.trim()) {
    return item.verdict_source.trim();
  }
  if (typeof item.verdict === "string" && item.verdict.trim()) {
    return item.verdict.trim();
  }
  if (item.verdict && typeof item.verdict === "object") {
    const src = item.verdict.source || item.verdict.verdict_source;
    if (typeof src === "string" && src.trim()) return src.trim();
  }
  return null;
}

/**
 * Worker `completed` is not a Verdict (§21). PASS only when a named grader
 * spoke — `verdict_source` / `verdict`. A source that is the status column
 * is the fabrication this screen used to print.
 */
export function verdictSourceAllowsPass(item) {
  const source = namedVerdictSource(item);
  if (!source) return false;
  const s = source.toLowerCase();
  if (
    s === "completed"
    || s === "worker"
    || s === "worker_completed"
    || s === "status"
    || s === "status:completed"
    || s === "mission_status:completed"
    || s.startsWith("mission_status:completed")
  ) {
    return false;
  }
  return true;
}

export function overnightGradeLabel(item) {
  const raw = typeof item?.label === "string" ? item.label : null;
  // The server's word for an open mission nobody holds is "NO WORKER"
  // (os-brief.js NO_WORKER, §38 register). The founder's word for the same
  // fact is the Mac (AUDIT.md §8) — same highlight, their vocabulary.
  if (raw === "NO WORKER") return "No machine online";
  if (item?.verified === false && raw === "PASS") {
    const line = typeof item.verified_line === "string" ? item.verified_line : "";
    return line && line !== "PASS" ? line : "UNVERIFIED";
  }
  if (raw !== "PASS") return raw;
  return verdictSourceAllowsPass(item) ? "PASS" : "UNVERIFIED";
}

const TIER_LABEL = {
  critical: "Critical",
  needs_founder: "Needs you",
  important: "Important",
  handled: "Handled in the last 24h",
  verified_earlier: "Verified earlier",
  informational: "Still running",
};

function priorityLabel(key) {
  return FOUNDER_PRIORITY_LABELS[key] || String(key).replace(/_/g, " ");
}

function groupOvernight(items) {
  // Judgment queue has its own section — don't repeat those rows here.
  const order = ["important", "handled", "verified_earlier", "informational"];
  return order
    .map((tier) => ({ tier, items: items.filter((i) => i.tier === tier) }))
    .filter((g) => g.items.length);
}

function resolveDecisionOwner(item, team) {
  return ownerOfWork(team, {
    agentId: item?.agent_id, judgmentItemId: item?.id, missionId: item?.mission_id,
  });
}

/**
 * §38 — the biggest sentence on the founder's home reads its own evidence.
 *
 * "The floor is moving." was a literal in the JSX. It printed with nobody
 * hired, with this Mac offline, and — worst — directly above the paragraph
 * "Unknown — employees could not be read", so the largest type on the screen
 * asserted activity while the line under it admitted the roster had never been
 * read. §38 lists agent activity first among the things that must never be
 * fabricated, and the desks below were honest the whole time: `floorStatus`
 * has always derived from `employeeState` / `displayStateLabel`. The heading
 * was the only untrue thing on the screen.
 *
 * Movement means here what `floorStatus` means by it — a hired employee whose
 * own state is working or reviewing. An absent `team` is an unread roster, not
 * an empty company (os-brief-edge writes `snap.team` only when the read
 * succeeded), so that case is Unknown and must never degrade to "not staffed".
 *
 * AND MOVEMENT IS ONLY A CLAIM WHEN THE CARD REPORTED ITS STATE. `stateReported`
 * is the guard this function shipped without. `employeeState` derives from two
 * fields a producer may or may not send — `run_state` and `activity` — and when
 * neither is present it does not fail, it FALLS BACK: `const act = card.activity
 * || "idle"` → `card.hired && !card.mission_id ? "offline" : "waiting"`
 * (os-presentation.js:169-180). On the deployed plane that fallback is the only
 * path: `teamFromAgents` (supabase/functions/_shared/os-snapshot.ts:16-49) builds
 * a card with no `activity` and no `run_state`, and `byAgent` sets `mission_id`
 * from the most recent mission with no status filter — so one mission finished
 * last month makes every hired card read "waiting", and the largest type on the
 * founder's home said "The floor is waiting on you." one line above `page-sub`
 * saying "Nothing needs you." Nothing on the screen resolved the contradiction
 * because there was nothing to resolve: "waiting" there is not a measurement of
 * the floor, it is the absence of one. §38 — an UNKNOWN may not be promoted into
 * an instruction. Base44 cards carry both fields (`base44/shared/hire-agent.js:691,758`),
 * so this narrows nothing that was ever measured.
 *
 * Exported pure, in the shape `OverviewView.activityHeadline` established, so
 * a claim about the machine can be executed by a test instead of read out of
 * JSX. NOT_MEASURED: no suite grades this heading today — it was found by
 * reading the shipped screen, not by a red test.
 *
 * Since TRUTH-CHECK 2026-10-12 row 8 this sentence is one fact among three,
 * not the h1 by right: `composeBriefHeadline` (lib/brief-headline.js) opens on
 * the first KNOWN fact, and an unknown floor follows the knowns with its reason
 * (test/the-brief-leads-with-what-is-known.test.js).
 */
export function floorHeadline({ rosterRead, hiredCount, workingCount, waitingCount, stateReported }) {
  if (!rosterRead) return `The floor is ${UNKNOWN.toLowerCase()}.`;
  if (!hiredCount) return `The floor is ${NOT_STAFFED.toLowerCase()}.`;
  if (!stateReported) return `The floor is ${UNKNOWN.toLowerCase()}.`;
  if (workingCount > 0) return "The floor is moving.";
  if (waitingCount > 0) return "The floor is waiting on you.";
  return "The floor is quiet.";
}

/**
 * §38 — graded hours print only with the source that produced them.
 *
 * `verifiedHoursWithSource` (os-brief.js) returns `hours` and `hours_source`
 * as a pair — both null when `measured === 0` — and carries
 * `hours_withheld_ungraded`, the count it REFUSED to add, so that "nothing was
 * measured" and "hours were reported and no grader passed any of them" are
 * different sentences. On this screen they became the same sentence: the whole
 * line was deleted, so the founder's home stopped reporting graded hours while
 * the server went on computing all three fields. A check that cannot fail is
 * not a check.
 *
 * A degraded payload has no `stats` object at all. That is Unknown, never a
 * zero — `?? 0` here is the defect this file has already had once. On the
 * deployed plane that case is reachable: `workspace/index.ts:4237` spreads
 * `stats` into the brief only `if (!missionsErr)`, so a failed missions read
 * omits the key entirely.
 *
 * NEITHER SENTENCE MAY NAME A WINDOW. Both used to. `stats.completed` is
 * windowed on base44 (`missionsInWindow(missions, 24)`, os-brief.js:1651-1652)
 * and NOT on Supabase, where `briefStatsFromMissions` counts every row the
 * capped, all-time select returned (`workspace/index.ts:4027-4034`). One line
 * renders both planes, so it may not claim a time filter that only one of them
 * applies. The count prints; the window does not.
 *
 * AND THE FALL-THROUGH MAY NOT REPORT A MEASUREMENT. It said "No hours reported
 * in this window" — which asserts that hours were looked for. On the deployed
 * plane nothing looks: `verified_hours`, `verified_hours_source` and
 * `verified_hours_withheld_ungraded` are hardcoded `null, null, 0`
 * (`supabase/functions/_shared/os-snapshot.ts:64-73`), so the two branches above
 * are unreachable and this is the ONLY line a founder on Supabase can read. A
 * founder whose graded missions each reported hours would read that their hours
 * were not reported, and conclude the grader is broken. That is the third
 * sentence this docstring exists to forbid — it says neither "nothing was
 * measured" nor "hours were reported and no grader passed any of them", while
 * sounding like the second. Unknown until `briefStatsFromMissions` computes
 * them; a lib change in `supabase/functions/_shared/` is `edge-hand`'s.
 */
export function verifiedHoursLine(stats) {
  if (!stats || typeof stats !== "object") return `${UNKNOWN} — completed work and verified hours were not reported.`;
  const completed = stats.completed ?? UNKNOWN;
  if (stats.verified_hours != null && stats.verified_hours_source) {
    return `${completed} completed. ${stats.verified_hours}h verified.`;
  }
  if (stats.verified_hours_withheld_ungraded) {
    return `${completed} completed. No hours verified — ${stats.verified_hours_withheld_ungraded} `
      + "completed mission(s) reported hours, nothing graded.";
  }
  return `${completed} completed. ${UNKNOWN} — verified hours are not computed on this plane.`;
}

/** The look HTML's floor: four desks. A yearbook is People, not Brief. */
export const LOOK_FLOOR = 4;

/**
 * A card reported its own state. `employeeState` FALLS BACK to "waiting"
 * when neither `run_state` nor `activity` is present — counting that
 * fallback is the F30 lie, now also on the desk word.
 * `needs_founder` is a report: something asked for them.
 */
export function cardReportedState(card) {
  return Boolean(card && (card.run_state || card.activity || card.needs_founder));
}

/**
 * Prefer people who reported a state; fill from the rest so a staffed
 * company still has faces. Never silently drop the remainder — `hidden`
 * is the count the "more in People" line must name.
 */
export function lookFloor(hired) {
  const list = Array.isArray(hired) ? hired : [];
  const reported = list.filter(cardReportedState);
  const unreported = list.filter((e) => !cardReportedState(e));
  const ordered = reported.concat(unreported);
  return {
    desks: ordered.slice(0, LOOK_FLOOR),
    hidden: Math.max(0, list.length - LOOK_FLOOR),
  };
}

export function remainderLine(hidden, dest) {
  if (!hidden) return null;
  if (hidden === 1) return `One more in ${dest}`;
  return `${hidden} more in ${dest}`;
}

/**
 * Same guard as floorHeadline. An unreported card is Unknown, never
 * "Waiting on you" from the idle→waiting fallback.
 */
export function deskStatus(card, macOn) {
  if (!cardReportedState(card)) {
    return { cls: "", text: UNKNOWN };
  }
  const st = employeeState(card);
  if (st === "waiting" || st === "blocked") {
    return { cls: "wait", text: "Waiting on you" };
  }
  if ((st === "working" || st === "reviewing") && macOn) {
    return { cls: "mac", text: "On this machine" };
  }
  return { cls: "", text: displayStateLabel(card) };
}

function DecisionCard({
  item,
  team,
  approving,
  onApprove,
  onOpenHref,
  onAskElena,
  onChatEmployee,
  compact,
}) {
  if (!item) return null;
  const owner = resolveDecisionOwner(item, team);
  // A runtime gate arrives as one welded sentence — see decision-presentation.
  // Split, the founder reads the command first and the machine clauses last.
  const head = decisionHeadline(item);
  const first = owner?.name?.split(" ")[0];
  return (
    <article className={`card decision${compact ? " decision-compact" : ""}`}>
      <img src={lookPortraitSrc(owner)} alt="" />
      <div>
      <div className="decision-top">
        <div>
          {head.structured ? (
            <>
              <h3 className="decision-ask">{first ? `${first} is waiting.` : head.action}</h3>
              <p className={`decision-target${head.mono ? " mono" : ""}`}>{head.target}</p>
            </>
          ) : (
            <h3>{first ? `${first} is waiting.` : item.title}</h3>
          )}
          <div className="meta">
            {item.kind === "customer_case" ? "Customer Ops" : "The company asks"}
            {item.department ? ` · ${item.department}` : ""}
            {head.ref ? ` · ${head.ref}` : ""}
          </div>
        </div>
        <span className={`pill ${item.tier === "critical" ? "danger" : "warn"}`}>
          {TIER_LABEL[item.tier] || "Needs you"}
        </span>
      </div>
      {!compact && (item.decision?.why || head.why) && (
        <p className="why">
          {item.decision?.why || head.why}
        </p>
      )}
      {!compact && item.decision?.recommend && (
        <div className="facts">
          <span>
            <strong>OS recommends</strong> {item.decision.recommend}
          </span>
        </div>
      )}
      {!compact && (item.decision?.if_nothing || head.fallback) && (
        <div className="facts">
          <span>
            {/* The clause is the ledger's own "if nobody answers: <default> at
              * <deadline>", lifted out of the title. "If nothing" before it read
              * as a broken sentence; this is the same clause, said plainly. */}
            <strong>If you don&apos;t answer:</strong> {item.decision?.if_nothing || head.fallback}
          </span>
        </div>
      )}
      <div className="acts decision-actions">
        {item.kind === "approval" && item.approval_id && writtenDecisionOptions(item).map((opt) => (
          <button
            key={opt}
            type="button"
            className={opt === "approve" ? "btn btn-primary" : "btn btn-secondary"}
            disabled={approving === item.approval_id}
            onClick={() => onApprove(item.approval_id, opt)}
          >
            {approving === item.approval_id ? "…" : optionLabel(opt)}
          </button>
        ))}
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => onOpenHref(item.href || { section: "decisions" }, item)}
        >
          Review
        </button>
        {!compact && owner && onChatEmployee && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onChatEmployee(owner, {
              draft: draftFromDecision(item),
              from: "Daily Brief",
            })}
          >
            Talk to {owner.name?.split(" ")[0] || "them"}
          </button>
        )}
        {!compact && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => onAskElena?.(`Help me decide: ${item.title}`)}
          >
            Ask Elena
          </button>
        )}
      </div>
      </div>
    </article>
  );
}

/**
 * Daily Brief — first-class Company OS home.
 * Look floor + waiting card + Now. No glance row.
 * Attention minutes never print without minutes_source — and this look
 * does not print them at all.
 *
 * "No glance numbers" is a look decision, and it was allowed to delete an
 * honesty statement along with the row that carried it. Verified hours are
 * back, as one sentence at the foot of Now rather than a figure: the server
 * has never stopped computing `verified_hours` / `verified_hours_source` /
 * `verified_hours_withheld_ungraded`, and a home screen that shows none of
 * them is not a quieter screen, it is a silent one.
 */
export default function DailyBriefView({
  brief,
  founderName,
  health,
  onOpenConnections,
  onConnectMac,
  approving,
  onApprove,
  onOpenHref,
  onOpenDecisions,
  onOpenOverview,
  onOpenObjectives,
  onAskElena,
  onChatEmployee,
  team,
  priorities = [],
  priorityOptions = [],
  onSavePriorities,
  savingPriorities,
}) {
  // Success and failure must look different; see the Copy button below.
  const [copyState, setCopyState] = useState("");
  const spine = (brief?.items && brief.items.length)
    ? brief.items
    : overnightItemsFromMissionCards(brief?.mission_cards);
  const overnight = groupOvernight(spine);
  const queueItems = judgmentItems(brief);
  const needsYou = needsYouFromBrief(brief);
  const primary = queueItems == null
    ? null
    : (brief?.judgment?.primary || queueItems[0] || null);
  const restJudgment = (queueItems || []).filter((j) => j.id !== primary?.id);
  const message = brief?.message?.text || "";
  const brain = brainRecordFromBrief(brief);
  const hired = Array.isArray(team) ? hiredEmployees(team) : [];
  const floor = lookFloor(hired);
  const macOn = companyMacState(health).id === "operational";
  const onMac = hired.filter((e) => {
    const st = employeeState(e);
    return macOn && cardReportedState(e) && (st === "working" || st === "reviewing");
  }).length;

  /* The floor sentence reads the same states the desks below read — not the
   * Mac, so it can never contradict a desk that says "Working". Which Mac they
   * are on is its own sentence. */
  const floorInputs = {
    rosterRead: Array.isArray(team),
    hiredCount: hired.length,
    /* The two fields `employeeState` derives a state FROM. Without one of them
     * every card returns the same fallback, and counting fallbacks is not
     * counting the floor — see floorHeadline. */
    stateReported: hired.some((e) => e.run_state || e.activity),
    workingCount: hired.filter((e) => ["working", "reviewing"].includes(employeeState(e))).length,
    waitingCount: hired.filter((e) => ["waiting", "blocked"].includes(employeeState(e))).length,
  };
  /* TRUTH-CHECK 2026-10-12 row 8: what is known opens the headline — who needs
   * them, then the floor, then the Mac — and each unknown follows with its
   * reason (brief-headline.js). The mac sentence keeps audit F122's guard: a
   * zero taken from cards that never reported a state is not a count. A cut
   * queue read (`judgment.truncated`) is a floor, printed "At least". */
  const head = composeBriefHeadline([
    needsYouFact(needsYou, { atLeast: brief?.judgment?.truncated === true }),
    floorFact({ text: floorHeadline(floorInputs), ...floorInputs }),
    macFact({
      rosterRead: Array.isArray(team),
      hiredCount: hired.length,
      anyReported: hired.some(cardReportedState),
      onMac,
    }),
  ]);
  const verifiedLine = verifiedHoursLine(brief?.stats);

  return (
    <div className="brief-page">
      <WorkerShiftBanner health={health} onOpenConnections={onOpenConnections} onConnectMac={onConnectMac} />
      <p className="page-kicker">Brief</p>
      <h1 className="page-title">{head.title}</h1>
      <p className="page-sub">{head.sub}</p>

      {Array.isArray(team) && hired.length > 0 && (
        <>
          <div className="floor">
            {floor.desks.map((e) => {
              const st = deskStatus(e, macOn);
              return (
                <article className="desk" key={e.agent_id || e.executor_id || e.name}>
                  <img src={lookPortraitSrc(e)} alt="" />
                  <b>{e.name?.split(" ")[0] || e.name}</b>
                  <small><i className={`dot ${st.cls}`} />{st.text}</small>
                </article>
              );
            })}
          </div>
          {floor.hidden > 0 && (
            <button
              type="button"
              className="section-link"
              onClick={() => onOpenHref?.({ section: "employees" })}
            >
              {remainderLine(floor.hidden, "People")}
            </button>
          )}
        </>
      )}
      {!Array.isArray(team) && (
        <p className="note">{UNKNOWN} — employees could not be read.</p>
      )}

      <section className="section brief-decide">
          {needsYou == null ? (
            <>
              <p className="brief-empty">{needsYou ?? UNKNOWN}</p>
              <p className="note">{queueUnknownReason(brief?.judgment, brief?.judgment_source).text}</p>
            </>
          ) : !primary ? (
            <p className="brief-empty">Inbox clear. The company is handling the rest.</p>
          ) : (
            <>
              <DecisionCard
                item={primary}
                team={team}
                approving={approving}
                onApprove={onApprove}
                onOpenHref={onOpenHref}
                onAskElena={onAskElena}
                onChatEmployee={onChatEmployee}
              />
              {restJudgment.length > 0 && (
                onOpenDecisions ? (
                  <button
                    type="button"
                    className="section-link"
                    onClick={onOpenDecisions}
                  >
                    {remainderLine(restJudgment.length, "Needs You")}
                  </button>
                ) : (
                  <p className="note">{remainderLine(restJudgment.length, "Needs You")}</p>
                )
              )}
            </>
          )}
      </section>

      <div className="now">
        <h2>Now</h2>
        {overnight.flatMap(({ items }) => items).slice(0, 4).map((item) => {
          const owner = resolveDecisionOwner(item, team);
          return (
            <button
              type="button"
              className="row"
              key={item.id}
              onClick={() => onOpenHref(item.href, item)}
            >
              <img src={lookPortraitSrc(owner)} alt="" />
              <div>
                <p className="who">{item.title}</p>
                <p className="what">
                  {item.evidence_ok
                    ? (item.body || item.department || "Open")
                    : "Unknown — insufficient evidence."}
                </p>
              </div>
              <span className="st">{overnightGradeLabel(item) || "Open"}</span>
            </button>
          );
        })}
        {brain && (
          <div className="section brief-brain">
            <div className="row">
              <img src={lookPortraitSrc({ id: "elena", name: "Elena" })} alt="" />
              <div>
                <p className="who">Elena</p>
                <p className="what">{brain.why}</p>
              </div>
              <span className="st">{brain.decision}</span>
            </div>
          </div>
        )}
        {!overnight.length && !brain && (
          <p className="brief-empty">Nothing moving in this window.</p>
        )}
        {/* The one number on this screen the founder could show a customer, and
          * the only one that must name its source. See verifiedHoursLine. */}
        <p className="note">{verifiedLine}</p>
      </div>

      {onSavePriorities && priorityOptions.length > 0 && (
        <details className="section brief-priorities">
          <summary className="section-title" style={{ cursor: "pointer", listStyle: "none" }}>
            What matters most
          </summary>
          <div className="panel panel-pad" style={{ marginTop: 10 }}>
            <p className="brief-hint">
              Ranks founder attention for this company only.
            </p>
            <div className="brief-priority-chips">
              {priorityOptions.map((key) => {
                const on = priorities.includes(key);
                return (
                  <button
                    key={key}
                    type="button"
                    className={`brief-chip${on ? " on" : ""}`}
                    disabled={savingPriorities}
                    onClick={() => {
                      const next = on
                        ? priorities.filter((p) => p !== key)
                        : [...priorities, key].slice(0, 6);
                      onSavePriorities(next);
                    }}
                  >
                    {priorityLabel(key)}
                  </button>
                );
              })}
            </div>
          </div>
        </details>
      )}

      <div className="brief-foot">
        {message && (
          /* Was a fire-and-forget `try { navigator.clipboard?.writeText(...) }
           * catch {}`. Three ways to fail silently: `writeText` returns a
           * promise, so a rejected write (denied permission, insecure context)
           * escaped that catch entirely as an unhandled rejection; the
           * optional chain no-oped when the API was absent and the catch never
           * ran; and nothing in the component changed on success either — so
           * a working copy and a total failure were pixel-identical. The user
           * pastes, and gets whatever was on the clipboard before. */
          <button
            type="button"
            className="section-link"
            onClick={async () => {
              if (!navigator?.clipboard?.writeText) {
                setCopyState("failed");
                return;
              }
              try {
                await navigator.clipboard.writeText(message);
                setCopyState("copied");
              } catch {
                setCopyState("failed");
              }
            }}
          >
            {copyState === "copied"
              ? "Copied ✓"
              : copyState === "failed"
                ? "Could not copy — select and copy manually"
                : "Copy brief text →"}
          </button>
        )}
        {/* Objectives and Overview used to live here as footer doors. Both
          * already have a bar chip. A second door on the home was the
          * "two doors, one template" complaint kept alive. */}
      </div>
    </div>
  );
}
