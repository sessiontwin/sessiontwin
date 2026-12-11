import { MANAGEMENT_STALE_AFTER_MS } from "../../../../base44/shared/os-brief.js";
import {
  objectiveDepartment,
  objectiveState,
  objectiveStatusLabel,
  objectiveWaitingOn,
} from "../../../lib/objective-presentation.js";
import { realText, UNKNOWN } from "../../../lib/honest-display.js";
import { managementLine, recordsManager } from "../../../lib/super-agent-presentation.js";
import CompanyBrainPanel from "../CompanyBrainPanel.jsx";
import { OBJECTIVES, countSurface } from "./collection-wholeness.js";
import { lookPortraitSrc } from "../../../lib/look-portrait.js";

/**
 * Dead tick ≠ patient manager.
 *
 * `managementLine` already speaks for a well-formed `state`. This view also
 * reads `last_tick_at` itself: a missing stamp, or one older than the
 * documented budget (`stale_after_ms` on the snapshot, else
 * MANAGEMENT_STALE_AFTER_MS — 30 minutes / six missed five-minute ticks),
 * is "Management has not run" / stale. A `state` of anything else, including
 * activity words, cannot override a missing or stale last_tick_at.
 *
 * `no_objectives` is the one silence that is not a fault: nothing was asked.
 */
export function managementTickLine(management) {
  const m = management && typeof management === "object" ? management : null;
  if (m?.state === "no_objectives") return managementLine(m);

  const lastTickAt = m?.last_tick_at;
  const parsed = lastTickAt ? Date.parse(String(lastTickAt)) : NaN;
  const budget = Number.isFinite(m?.stale_after_ms)
    ? m.stale_after_ms
    : MANAGEMENT_STALE_AFTER_MS;
  const ageMs = Number.isFinite(m?.age_ms)
    ? Math.max(0, m.age_ms)
    : (Number.isFinite(parsed) ? Math.max(0, Date.now() - parsed) : null);
  const missing = !Number.isFinite(parsed);
  const stale = !missing && ageMs != null && ageMs > budget;

  if (missing || stale) {
    return {
      tone: "warn",
      label: missing ? "Management has not run" : "Management is stale",
      detail: missing
        ? "No tick has been recorded. The management layer has not run."
        : "The last tick is older than the documented budget. A dead Super Agent, not a patient one.",
      blocked_on_ops: true,
      missing,
      stale,
    };
  }

  return { ...managementLine(m), missing: false, stale: false };
}

/**
 * WAS THIS COLLECTION READ AT ALL — a question `collectionWholeness` cannot ask.
 *
 * Wholeness answers "was the list cut", and its three answers are truncated /
 * whole / unknown. None of them is "the read FAILED", and that gap is the
 * defect this function closes: on a failed objectives read the Edge omits
 * `objectives` from `snapRows` entirely, `data_limits` then carries no
 * `objectives_*` key, wholeness says "unknown" — and "unknown" is deliberately
 * SILENT, so the empty state below printed "Not staffed. No Super Agent is
 * managing anything in this company." as a settled fact about a read that never
 * happened.
 *
 * `${key}_read` (added to `os-brief-edge.ts` alongside this) is the positive
 * statement, so absence never has to be inferred:
 *
 *   "read"     the SELECT returned rows — zero is a fact about the company
 *   "failed"   the SELECT errored; every count from it is Unknown
 *   "unknown"  nobody said (`dev-client.js` sends `data_limits: null`, and an
 *              older plane sent no flag) — which stays SILENT, exactly as the
 *              wholeness module argues: a banner on every payload from an older
 *              plane trains them to ignore the banner that matters.
 *
 * `${key}_loaded` is the fallback for a plane that predates the flag: a load
 * count exists only for a read that happened.
 *
 * WHERE THIS WOULD LIVE IN A WORLD WITHOUT FENCES: `collection-wholeness.js`,
 * beside the three-answer function it extends. It is here because this file is
 * territory that may be written today and that one is not.
 *
 * @param {object|null|undefined} dataLimits snapshot `data_limits`
 * @param {string} key collection name — `objectives`, `agents`, …
 * @returns {"read"|"failed"|"unknown"}
 */
export function collectionReadState(dataLimits, key) {
  const limits = dataLimits && typeof dataLimits === "object" ? dataLimits : null;
  if (!limits || typeof key !== "string" || !key) return "unknown";
  const said = limits[`${key}_read`];
  if (said === true) return "read";
  if (said === false) return "failed";
  return Number.isFinite(limits[`${key}_loaded`]) ? "read" : "unknown";
}

/**
 * THE MANAGEMENT LAYER — THE-COMPANY.md §9, §14.
 *
 * §14 says the founder should see their company: Departments, AI Team, SUPER
 * AGENTS, Missions, Customer Operations, Memory, Decisions. Everything on that
 * list had a surface except the management layer, so the one thing the founder
 * could not see was who was managing their outcomes.
 *
 * §9's distinction is the point of this page and the page says it in the first
 * sentence: an employee owns WORK, a manager owns an OUTCOME. That is why a
 * card here carries objectives and not missions, why the side statistics count
 * outcomes and verified work rather than activity, and why nobody appears here
 * for having been hired.
 *
 * §15 — the card answers three questions and stops: which outcomes does this
 * manager own, in which department, and what is it doing right now. The plan,
 * the steps, the people and the evidence are all one click away.
 *
 * §38 — a manager is listed because a real Objective row names it. A department
 * with no objective produces no card, and the empty state says NOT STAFFED in
 * words rather than rendering a pane that merely looks unpopulated.
 */
export default function SuperAgentsView({
  superAgents,
  unmanaged,
  missionEvidence,
  brain,
  management,
  dataLimits,
  onOpenSuperAgent,
  onOpenObjective,
  onOpenObjectives,
  onChatEmployee,
}) {
  const cards = Array.isArray(superAgents) ? superAgents : [];
  /* "Nothing is managing these" is a claim about a RECORDED absence. A plane
   * row has no owner_super_agent column to record one in, so it never reaches
   * that sentence — whoever handed it here. */
  const orphans = (Array.isArray(unmanaged) ? unmanaged : []).filter(recordsManager);
  const alive = managementTickLine(management);
  /* A MANAGER IS ON THIS PAGE BECAUSE AN OBJECTIVE ROW NAMED IT — so this list
   * is exactly as complete as the objectives read was, and that read is capped
   * at 40 (`OS_BRIEF_CAPS.objectives`). `buildSuperAgents({ objectives, … })` in
   * `OS.runtime.jsx` derives every card from `snapshot.objectives`, so a cut
   * objectives read means managers exist that this page has never heard of.
   * "N on record" then describes the payload while reading as a fact about the
   * management layer, and the empty state — "No Super Agent is managing
   * anything in this company" — becomes a claim the payload cannot support. */
  const managerCount = countSurface({
    dataLimits,
    key: OBJECTIVES,
    shown: cards.length,
    noun: "manager",
    nounPlural: "managers",
    source: "objectives",
    note: "every manager on this page is named by an objective row",
    question: "How many managers own an outcome in this company",
    unknownWord: UNKNOWN,
  });
  /* THE READ ITSELF, ASKED BEFORE ANYTHING IS CLAIMED ABOUT ITS RESULT.
   * `managerCount` can only qualify a list that ARRIVED. A list that never
   * arrived is a different sentence, and it is the one below. */
  const objectivesFailed = collectionReadState(dataLimits, OBJECTIVES) === "failed";

  return (
    <div className="superagents-page">
      <p className="page-kicker">People · Super Agents</p>
      <h1 className="page-title">Leads.</h1>
      <p className="page-sub">
        Employees are Super Agents. An employee owns <strong>work</strong>. A lead owns an{" "}
        <strong>outcome</strong>. The Social hire is the lead. Management sits under People, not above it.
      </p>

      {/* IS THIS LAYER RUNNING — asked before anything it produced is shown.
          Every card below is a claim about work someone is managing; if the
          tick has stopped, all of them are describing a company that is
          standing still, and the founder had no way to know. The scheduler is
          pg_cron inside the production database, ticking advance every 5
          minutes; a clock can still stop, and this section is how the founder
          finds out. `aria-live` because a founder who reads this with a
          screen reader is the founder most likely to be trusting it. */}
      <div
        className={`section management-liveness tone-${alive.tone}`}
        data-last-tick={alive.missing ? "missing" : alive.stale ? "stale" : (management?.state || "unknown")}
        data-stale={alive.missing || alive.stale ? "true" : "false"}
        data-blocked-on-ops={alive.blocked_on_ops ? "true" : "false"}
      >
        <div className="panel panel-pad" role="status" aria-live="polite">
          <p className="brief-empty" style={{ margin: 0 }}>{alive.label}</p>
          <p className="brief-hint" style={{ margin: "8px 0 0" }}>{alive.detail}</p>
        </div>
      </div>

      {/* Above the managers, because it is above them: the Brain decides what
          the company should spend a tick on, and each manager then decides the
          next step of one outcome. It renders nothing when the snapshot carries
          no Brain section, so an older deployment looks exactly as it did. */}
      <CompanyBrainPanel brain={brain} />

      {cards.length === 0 && objectivesFailed ? (
        /* NOT "Not staffed" — THE READ FAILED.
         *
         * Every card on this page is derived from an objective row, so a failed
         * objectives read produces exactly the same empty `cards` array as a
         * company that has never stated an objective. One of those is a
         * measurement of their company; the other is a measurement of a SELECT.
         * The truncation qualifier below cannot cover this case — it is gated on
         * `.cut`, and a read that never happened is not a read that was cut. */
        <div className="section">
          <div className="panel panel-pad" data-objectives-read="failed">
            <p className="brief-empty">
              {`Managers ${UNKNOWN} — the objectives read did not come back.`}
            </p>
            <p className="brief-hint" style={{ margin: "10px 0 0" }}>
              Every manager on this page is named by an objective row, and that read
              failed. This is not a company with no managers; it is a company whose
              manager list could not be read. Nothing was changed, and nothing here is
              a claim about who owns what.
            </p>
            {onOpenObjectives && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ marginTop: 14 }}
                onClick={onOpenObjectives}
              >
                Open Objectives
              </button>
            )}
          </div>
        </div>
      ) : cards.length === 0 ? (
        <div className="section">
          <div className="panel panel-pad">
            <p className="brief-empty">
              Not staffed. No Super Agent is managing anything in this company.
            </p>
            {/* The sentence above is NOT STAFFED, which is a measurement — and
              * it is only a measurement when the objectives read was whole. Cut,
              * it is a guess about a company that may have managers past the
              * cap. The sentence stays verbatim (`test/super-agents-stale-tick.
              * test.js` pins it, and it is the right words for the ordinary
              * case); the qualification rides beneath it. */}
            {managerCount.cut && (
              <p
                className="brief-hint"
                data-managers-truncated="true"
                style={{ margin: "10px 0 0", color: "var(--warn)", fontWeight: 550 }}
              >
                {`Truncated — the objectives read was cut${managerCount.cutByText ? ` by ${managerCount.cutByText}` : ""},`
                  + " and every manager on this page comes from an objective."
                  + ` So this is not proof that nobody is managing anything: how many managers own an outcome in this company is ${UNKNOWN}.`}
              </p>
            )}
            <p className="brief-hint" style={{ margin: "10px 0 0" }}>
              A manager appears here because a real outcome names it as its owner —
              never because a department exists. State an objective and the manager
              for that department takes ownership of it.
            </p>
            {onOpenObjectives && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ marginTop: 14 }}
                onClick={onOpenObjectives}
              >
                State an objective
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="section">
          <div className="section-head">
            <h2 className="section-title">Who owns which outcome</h2>
            {/* "on record" was the word doing the damage — it names a registry,
              * and there is no registry: there is one capped read. "shown" names
              * the payload, which is what the number counts. */}
            <span
              className="section-count"
              data-wholeness={objectivesFailed ? "unknown" : managerCount.wholeness}
            >
              {managerCount.cut || objectivesFailed
                ? `${cards.length} shown`
                : `${cards.length} on record`}
            </span>
            {/* NO PILL HERE, unlike the mission page and the glance. `.section-head`
              * is `space-between` with two children by design; a third would push
              * the count into the middle of the row on a cut payload and move a
              * founder-locked layout. The warn sentence below opens with the same
              * word the pill carries, so nothing is lost but the box. */}
          </div>
          {objectivesFailed && (
            /* Cards can exist with a failed objectives read — a hired lead gets a
             * card owning nothing. What cannot exist is a TOTAL: the read that
             * names every other manager did not come back. */
            <p
              data-objectives-read="failed"
              style={{ margin: "0 0 10px", color: "var(--warn)", fontSize: 13.5, fontWeight: 550 }}
            >
              {`The objectives read did not come back, and every manager here is named by an`
                + ` objective row. Read ${cards.length} as a floor and never as a total:`
                + ` how many managers own an outcome in this company is ${UNKNOWN}.`}
            </p>
          )}
          {!objectivesFailed && managerCount.cut && (
            <p
              data-managers-truncated="true"
              style={{ margin: "0 0 10px", color: "var(--warn)", fontSize: 13.5, fontWeight: 550 }}
            >
              {managerCount.sentence}
            </p>
          )}
          <div className="panel mission-list">
            {cards.map((a) => {
              const lead = a.leadStaffed && a.lead?.agent_id ? a.lead : null;
              return (
              <div
                className="mission-row"
                key={a.uri}
                role="button"
                tabIndex={0}
                style={{ cursor: "pointer" }}
                onClick={() => onOpenSuperAgent?.(a.uri)}
                onKeyDown={(e) => {
                  /* Only a key aimed at the card itself. Enter on the nested
                   * "Chat with" button bubbles here too, and preventDefault on
                   * it cancels the click a browser makes from Enter on a
                   * <button> — the chat was unreachable from a keyboard. */
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpenSuperAgent?.(a.uri);
                  }
                }}
              >
                {/* A portrait only for a real, staffed lead — never a
                  * fabricated face for a manager nobody hired (§38). */}
                {lead && <img src={lookPortraitSrc(lead)} alt="" />}
                <div className="mission-main">
                  <div className="mission-top">
                    <h3>{a.name}</h3>
                    <div className="decision-pills">
                      {a.needsYou > 0 && <span className="pill danger">Needs you</span>}
                      {/* Over a failed objectives read the card was built from
                        * zero objectives, so its state word and its counts are
                        * about a read that did not come back (audit F20). */}
                      <span className={`st ${objectivesFailed ? "unknown" : a.state}`}><i />{objectivesFailed ? UNKNOWN : a.stateLabel}</span>
                    </div>
                  </div>
                  <div className="owner">
                    {a.leadStaffed
                      ? `${a.departmentLabel} · ${a.lead?.role_title || "Lead"} · owns outcomes`
                      : `${a.departmentLabel} · no hired lead yet · system manager`}
                  </div>
                  <p className="blurb">
                    {objectivesFailed
                      ? `The objectives read did not come back, so what this lead owns and is doing is ${UNKNOWN}.`
                      : a.doing}
                  </p>
                  {lead && onChatEmployee && (
                    <div className="people-row-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onChatEmployee(lead, {
                            draft: `About ${a.departmentLabel} outcomes: what do you need from me?`,
                            from: "Super Agents",
                          });
                        }}
                      >
                        Chat with {lead.display_name?.split(" ")[0] || "lead"}
                      </button>
                    </div>
                  )}
                </div>
                <div className="mission-side">
                  <div>
                    <span>Outcomes</span>
                    <strong>{objectivesFailed ? UNKNOWN : `${a.open} open of ${a.owned}`}</strong>
                  </div>
                  <div>
                    <span>Verified work</span>
                    <strong className={a.progress.started ? "" : "unmeasured"}>
                      {a.progress.text}
                    </strong>
                  </div>
                </div>
              </div>
              );
            })}
          </div>
        </div>
      )}

      {orphans.length > 0 && (
        <div className="section">
          <div className="section-head">
            <h2 className="section-title">Outcomes with no manager on record</h2>
          </div>
          <div className="panel mission-list">
            <div className="panel-pad">
              <p className="brief-hint" style={{ margin: 0 }}>
                Nothing is managing these. They are shown rather than hidden — an
                outcome that lost its owner is a management failure, and filtering
                it off this page would make the company look better than it is.
              </p>
            </div>
            {orphans.map((o) => (
              <button
                type="button"
                className="mission-row"
                key={o.id}
                onClick={() => onOpenObjective?.(o.id)}
              >
                <div className="mission-main">
                  <div className="mission-top">
                    <h3>{realText(o.statement) || "Untitled objective"}</h3>
                    <span className={`st ${objectiveState(o, missionEvidence)}`}>
                      <i />{objectiveStatusLabel(o)}
                    </span>
                  </div>
                  <div className="owner">{objectiveDepartment(o)}</div>
                  <p className="blurb">{objectiveWaitingOn(o, missionEvidence)}</p>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
