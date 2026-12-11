import { riskFromJudgment, isUrgentDecision, needsYouCount, ownerOfWork } from "../../../lib/os-presentation.js";
import { decisionHeadline } from "../../../lib/decision-presentation.js";
import { approvalOptionLink, optionLabel, writtenDecisionOptions } from "../../../lib/os-ui.js";
import { draftFromDecision } from "../../../lib/employee-chat-context.js";
import { UNKNOWN } from "../../../lib/honest-display.js";
import { lookPortraitSrc } from "../../../lib/look-portrait.js";

/** Options written on the judgment item — never invent approve/deny (§17). */
function optionsOnItem(d) {
  return writtenDecisionOptions(d);
}

function brainOptionsOnItem(d) {
  return Array.isArray(d?.brain_options) ? d.brain_options : [];
}

function itemsFromJudgment(judgment) {
  return Array.isArray(judgment?.items) ? judgment.items : [];
}

/**
 * "Missions spawned", as EVIDENCE — never a confident zero for a missing field.
 *
 * This row used to render `d.evidence?.missions_spawned ?? 0`, which printed a
 * flat "0" for a payload that never carried the field at all. That is the exact
 * shape DailyBriefView.jsx writes a comment condemning beside its own glance:
 * "a degraded payload is UNKNOWN, never an all-clear". An objective that spawned
 * nothing and an objective nobody counted are different facts, and only the
 * first one is a reason to worry about the objective.
 *
 * Same contract as honest-display.measuredPercent: a number renders only when
 * the payload actually carries one, and an absent measurement gets the word
 * UNKNOWN plus the `.unmeasured` class — the house's way of showing that a slot
 * is empty rather than dimming an invented number into it (os-cursor.css).
 *
 * @param {object|null|undefined} item — one judgment queue item
 * @returns {{ measured: boolean, text: string, value: number|null }}
 */
export function missionsSpawnedEvidence(item) {
  const value = item?.evidence?.missions_spawned;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { measured: false, text: UNKNOWN, value: null };
  }
  const n = Math.trunc(value);
  return { measured: true, text: String(n), value: n };
}

/**
 * WHY the Needs You queue is Unknown — the cause the plane already named, in them
 * words, with the one move that fixes it (§38).
 *
 * os/brief sends `judgment: { omitted: true, reason }` when it cannot read the
 * queue, and `judgment_source` beside it (supabase/functions/workspace/index.ts,
 * the `const judgment =` after `judgment_source`). The count stays UNKNOWN; this
 * is only the sentence under it. A code not in this table is NOT given a remedy:
 * it is "reason not recognised", because a guessed fix is fiction too.
 * `judgment_source: "approvals"` is the healthy read, never a reason.
 */
const QUEUE_UNKNOWN_REASONS = {
  approvals_table_missing:
    "The approvals table is not on this company's plane yet, so no decision can be listed. Applying the approvals migration is an operator step, not something this page can do.",
  approvals_query_failed:
    "Reading the approvals failed this time. Reload the page to try again.",
  objectives_query_failed:
    "The objectives waiting on you could not be read. Reload the page to try again.",
};

/**
 * @param {object|null|undefined} judgment — the brief's judgment payload
 * @param {unknown} [judgmentSource] — brief.judgment_source, a fallback only
 * @returns {{ code: string|null, known: boolean, text: string }}
 */
export function queueUnknownReason(judgment, judgmentSource) {
  const own = typeof judgment?.reason === "string" ? judgment.reason.trim() : "";
  const src = typeof judgmentSource === "string" ? judgmentSource.trim() : "";
  const code = own || (src && src !== "approvals" ? src : "");
  if (!code) return { code: null, known: false, text: "No reason came with it." };
  if (Object.prototype.hasOwnProperty.call(QUEUE_UNKNOWN_REASONS, code)) {
    return { code, known: true, text: QUEUE_UNKNOWN_REASONS[code] };
  }
  return { code, known: false, text: `Reason not recognised (${code.slice(0, 80)}).` };
}

export default function DecisionsView({
  judgment,
  team,
  approving,
  onApprove,
  onClarifyObjective,
  onReview,
  onAskElena,
  onChatEmployee,
  onOpenCustomers,
  onOpenConnections,
}) {
  // §17: Needs You is the Judgment queue. Missing queue is Unknown, not an all-clear (§38).
  const queueUnknown = needsYouCount(judgment) == null;
  const unknownWhy = queueUnknown ? queueUnknownReason(judgment) : null;
  const items = itemsFromJudgment(judgment);
  /* The item's own `agent_id` first (E2, 2026-10-29): matching only an
   * employee's latest mission left every older mission's card without a
   * "Talk to". See `ownerOfWork`. */
  const resolveOwner = (d) => ownerOfWork(team, {
    agentId: d?.agent_id, judgmentItemId: d?.id, missionId: d?.mission_id,
  });

  return (
    <div className="needs-you-page">
      <p className="page-kicker">Needs You</p>
      <h1 className="page-title">{items.length === 1 ? "One decision." : "Needs you."}</h1>
      <p className="page-sub">
        {queueUnknown
          ? UNKNOWN
          : items.length === 0
            ? "Nothing needs you. “yes” in chat is never consent."
            : `The badge is the queue. “yes” in chat is never consent.`}
      </p>

      {items.some((i) => i.kind === "customer_case") && (
        <p style={{ marginTop: -16, marginBottom: 20 }}>
          <button type="button" className="section-link" onClick={onOpenCustomers}>
            Open Customer Ops →
          </button>
        </p>
      )}

      <div className="panel">
        {queueUnknown ? (
          <div className="panel-pad">
            <p style={{ margin: 0, color: "var(--muted)" }}>{UNKNOWN}</p>
            <p className="note" style={{ margin: "8px 0 0" }}>{unknownWhy.text}</p>
          </div>
        ) : items.length === 0 ? (
          <div className="panel-pad">
            <p style={{ margin: 0, color: "var(--muted)" }}>Nothing needs you.</p>
          </div>
        ) : items.map((d) => {
          const risk = riskFromJudgment(d);
          const opts = d.kind === "approval" ? writtenDecisionOptions(d) : [];
          const brainOpts = brainOptionsOnItem(d);
          // Same split as the Brief's card — this page shows the same gates in
          // bulk, where an unsplit title repeats its shape four times over.
          const head = decisionHeadline(d);
          const owner = resolveOwner(d);
          return (
            <article className="card decision" key={d.id}>
              <img src={lookPortraitSrc(owner)} alt="" />
              <div>
              <div className="decision-top">
                <div>
                  {head.structured ? (
                    <>
                      <h3 className="decision-ask">{head.action}</h3>
                      <p className={`decision-target${head.mono ? " mono" : ""}`}>{head.target}</p>
                    </>
                  ) : (
                    <h3>{d.title}</h3>
                  )}
                  <div className="meta">
                    {d.kind === "customer_case"
                      ? "Customer Ops"
                      : d.kind === "stuck_worker"
                        ? "Worker"
                        : d.kind === "objective"
                          ? (brainOpts.length ? "Company Brain · Objective" : "Objective")
                          : "Approval"}
                  </div>
                </div>
                <div className="decision-pills">
                  {isUrgentDecision(d)
                    ? <span className="pill danger">Urgent</span>
                    : <span className="pill">Can wait</span>}
                  <span className={`pill ${risk === "Low" ? "ok" : risk === "High" ? "danger" : "warn"}`}>
                    Risk · {risk}
                  </span>
                </div>
              </div>
              {(() => {
                const raw = String(d.summary || d.decision?.why || head.why || "").trim();
                if (!raw || raw === d.title) return null;
                const first = raw.split(/(?<=\.)\s+/)[0] || raw;
                const why = first.length > 180 ? `${first.slice(0, 177)}…` : first;
                return (
                  <p className="why">
                    <strong style={{ color: "var(--ink)" }}>Why</strong>
                    {" — "}
                    {why}
                  </p>
                );
              })()}
              {d.decision?.recommend && (
                <div className="facts" style={{ marginTop: 0 }}>
                  <span><strong>OS recommends</strong> {d.decision.recommend}</span>
                </div>
              )}
              <div className="facts">
                {d.evidence?.step_count != null && (
                  <span><strong>Evidence</strong> {d.evidence.step_count} steps</span>
                )}
                {d.kind === "objective" && d.evidence?.blocked_reason && (
                  <span><strong>Blocked</strong> {d.evidence.blocked_reason.replace(/_/g, " ")}</span>
                )}
                {d.kind === "objective" && (() => {
                  const spawned = missionsSpawnedEvidence(d);
                  return (
                    <span>
                      <strong>Missions spawned</strong>
                      {" "}
                      <span className={spawned.measured ? "measured" : "unmeasured"}>
                        {spawned.text}
                      </span>
                    </span>
                  );
                })()}
              </div>
              {d.kind === "objective" && d.decision?.if_nothing && (
                <p className="why"><strong style={{ color: "var(--ink)" }}>If you don&apos;t answer:</strong>{" "}{d.decision.if_nothing}</p>
              )}
              {d.kind === "stuck_worker" && d.evidence?.stuck_reason === "tool_unavailable" && (
                <p className="why">
                  <strong style={{ color: "var(--ink)" }}>Do next</strong>
                  {" — "}
                  Install and advertise
                  {" "}
                  <code>{d.evidence?.executor || "the pinned tool"}</code>
                  {" "}
                  on an online machine (for Cursor that means
                  {" "}
                  <code>cursor-agent</code>
                  {" "}
                  installed and this machine connected), then reopen this mission.
                </p>
              )}
              <div className="acts decision-actions">
                {d.kind === "approval" && d.approval_id && opts.map((opt) => {
                  /* An option that is a door, not an answer (the runs-exhausted
                   * card's yes is the Plan page) — a plain link, so nothing is
                   * sent that could only come back limit_raised:false. */
                  const link = approvalOptionLink(d, opt);
                  if (link) {
                    return (
                      <a key={opt} className="btn btn-primary" href={link.href}>
                        {link.label}
                      </a>
                    );
                  }
                  return (
                    <button
                      key={opt}
                      type="button"
                      className={opt === "approve" ? "btn btn-primary" : "btn btn-secondary"}
                      disabled={approving === d.approval_id}
                      onClick={() => onApprove(d.approval_id, opt)}
                    >
                      {optionLabel(opt)}
                    </button>
                  );
                })}
                {d.kind === "objective" && brainOpts.map((opt, i) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={i === 0 ? "btn btn-primary" : "btn btn-secondary"}
                    disabled={approving === d.objective_id}
                    title={opt.why || opt.target}
                    onClick={() => onClarifyObjective?.(d.objective_id, opt.target)}
                  >
                    {approving === d.objective_id ? "…" : opt.label}
                  </button>
                ))}
                {d.kind === "customer_case" && (
                  <button type="button" className="btn btn-primary" onClick={() => onReview(d)}>
                    Review case
                  </button>
                )}
                {d.kind === "stuck_worker" && d.evidence?.stuck_reason === "tool_unavailable" && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => (onOpenConnections ? onOpenConnections(d) : onReview(d))}
                  >
                    Open Connections
                  </button>
                )}
                {d.kind === "stuck_worker" && (
                  <button
                    type="button"
                    className={d.evidence?.stuck_reason === "tool_unavailable" ? "btn btn-secondary" : "btn btn-primary"}
                    onClick={() => onReview(d)}
                  >
                    Open mission
                  </button>
                )}
                {d.kind === "objective" && (
                  <button
                    type="button"
                    className={brainOpts.length ? "btn btn-secondary" : "btn btn-primary"}
                    onClick={() => onReview(d)}
                  >
                    {brainOpts.length ? "Write my own target…" : "Open objective"}
                  </button>
                )}
                {d.kind === "approval" && (
                  <button type="button" className="btn btn-secondary" onClick={() => onReview(d)}>
                    Review
                  </button>
                )}
                {onChatEmployee && (() => {
                  const owner = resolveOwner(d);
                  if (!owner) return null;
                  const draft = draftFromDecision(d);
                  return (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => onChatEmployee(owner, { draft, from: "Needs You" })}
                    >
                      Talk to {owner.name?.split(" ")[0] || "them"}
                    </button>
                  );
                })()}
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => onAskElena?.(`Help me decide on ${d.title}`)}
                >
                  Ask Elena
                </button>
              </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
