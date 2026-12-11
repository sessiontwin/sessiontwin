import { useState } from "react";
import {
  buildPlan,
  emptyStep,
  planPromise,
  verifierCommand,
  PLAN_VERIFIERS,
  MAX_PLAN_STEPS,
} from "../../../lib/objective-plan.js";
import { DEPARTMENT_REGISTRY } from "../../../lib/departments.js";
import { POLICY_KINDS } from "../../../../base44/shared/policy.js";
import {
  objectiveDepartment,
  objectiveProgress,
  objectiveState,
  objectiveStatusLabel,
  objectiveWaitingOn,
  needsYouObjectiveIds,
  sortObjectives,
  OBJECTIVE_TERMINAL_STATUSES,
} from "../../../lib/objective-presentation.js";
import { realText, UNKNOWN } from "../../../lib/honest-display.js";
import { OBJECTIVES, APPROVALS, countSurface } from "./collection-wholeness.js";

/**
 * The front door.
 *
 * §7 — the founder provides objectives; §9 — a Super Agent owns the outcome
 * from here. Nothing on this surface is a task, a prompt or a command: the user
 * states what the user wants and the company takes it from there.
 *
 * What is deliberately NOT here (§15, §36): plan steps, mission rows, workers,
 * anything a founder would have to read to know whether to worry. Each card
 * answers three questions — what did I ask for, how far did it actually get,
 * what is it waiting on — and the machinery is one click away.
 */
function Composer({ onCreate, busy }) {
  const [statement, setStatement] = useState("");
  const [target, setTarget] = useState("");
  const [horizon, setHorizon] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  /* THEIR PLAN, IF THE USER WANTS ONE. Empty by default and collapsed behind a
   * summary: §15 makes cognitive load a product requirement, and the common
   * case is one sentence. But `planObjective` reads founder-authored steps and
   * nothing in the product could write them, so the honest half of §7 — "the
   * founder provides the plan" — was unreachable. Progressive disclosure, not
   * a new default. */
  const [steps, setSteps] = useState([]);
  const [planError, setPlanError] = useState("");

  const stated = statement.trim();
  const built = buildPlan(steps, { statement: stated });
  const planLength = built.ok ? built.plan.length : 0;

  const setStep = (i, patch) => setSteps((rows) => rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const addStep = () => setSteps((rows) => [...rows, emptyStep()]);
  const dropStep = (i) => setSteps((rows) => rows.filter((_, n) => n !== i));

  const submit = async (e) => {
    e.preventDefault();
    if (!stated || busy) return;
    /* Their steps are validated HERE, against the same rules the handler
     * enforces, so a mistake is a sentence in the form rather than a 400 after
     * the objective row exists. */
    if (!built.ok) {
      setPlanError(built.error);
      return;
    }
    setPlanError("");
    const ok = await onCreate({
      statement: stated,
      target: target.trim(),
      horizon: horizon.trim(),
      department_id: departmentId,
      plan: built.plan,
    });
    if (ok) {
      setStatement("");
      setTarget("");
      setHorizon("");
      setDepartmentId("");
      setSteps([]);
      setPlanError("");
    }
  };

  return (
    <form className="panel panel-pad section" onSubmit={submit}>
      <div className="field">
        <label htmlFor="objective-statement">What do you want the company to achieve?</label>
        <textarea
          id="objective-statement"
          rows={3}
          value={statement}
          placeholder="Handle the customer backlog this week."
          onChange={(e) => setStatement(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="objective-target">What does success mean?</label>
        <input
          id="objective-target"
          type="text"
          value={target}
          placeholder="Every open case answered and closed."
          onChange={(e) => setTarget(e.target.value)}
        />
        {/* WHAT THE PLANE DOES, not what it was hoped to do. `advance` starts a
          * target-less objective; the only thing that holds it and asks them is
          * their own `require_target` rule (policy-edge.ts). The title is read
          * from the policy module so the name the user is told is the name the user
          * will find on the Policies page. */}
        <p className="brief-hint" style={{ margin: "6px 0 0" }}>
          {"Leave this blank and work can start without a definition of success. "
            + `To be asked first, add the rule “${POLICY_KINDS.require_target.label}” under Setup · Policies.`}
        </p>
      </div>
      <details>
        <summary className="section-link" style={{ cursor: "pointer", marginBottom: 12 }}>
          When, and who owns it
        </summary>
        <div style={{ marginTop: 12 }}>
          <div className="field">
            <label htmlFor="objective-horizon">By when</label>
            <input
              id="objective-horizon"
              type="text"
              value={horizon}
              placeholder="this week"
              onChange={(e) => setHorizon(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="objective-department">Department</label>
            <select
              id="objective-department"
              value={departmentId}
              onChange={(e) => setDepartmentId(e.target.value)}
            >
              <option value="">Let the company decide</option>
              {DEPARTMENT_REGISTRY.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </div>
        </div>
      </details>
      <details className="objective-plan">
        <summary className="section-link" style={{ cursor: "pointer", marginBottom: 12 }}>
          Break it into steps (optional)
        </summary>
        <div style={{ marginTop: 12 }}>
          <p className="brief-hint" style={{ margin: "0 0 12px" }}>{planPromise(planLength)}</p>

          {steps.map((row, i) => (
            <div className="field" key={i}>
              <label htmlFor={`plan-step-${i}`}>Step {i + 1}</label>
              <input
                id={`plan-step-${i}`}
                type="text"
                value={row.goal}
                placeholder="Answer every case older than three days."
                onChange={(e) => setStep(i, { goal: e.target.value })}
              />
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
                <select
                  aria-label={`How step ${i + 1} is checked`}
                  value={row.done_when}
                  onChange={(e) => setStep(i, { done_when: e.target.value })}
                >
                  <option value="">No automatic check</option>
                  {PLAN_VERIFIERS.map((name) => (
                    <option key={name} value={name}>{name} — {verifierCommand(name)}</option>
                  ))}
                </select>
                <button type="button" className="btn btn-sm" onClick={() => dropStep(i)}>
                  Remove
                </button>
              </div>
            </div>
          ))}

          {/* The choice is a list, never a text box: the server refuses
              free-form command text on this field (a plan that carries a
              command hands one to a shell), so offering one would be offering
              what the product exists to refuse. */}
          <button
            type="button"
            className="btn btn-sm"
            onClick={addStep}
            disabled={steps.length >= MAX_PLAN_STEPS}
          >
            {steps.length ? "Add another step" : "Add a step"}
          </button>
          {steps.length >= MAX_PLAN_STEPS && (
            <p className="brief-hint" style={{ margin: "8px 0 0" }}>
              {MAX_PLAN_STEPS} steps is the most one objective carries. State the rest as a second objective.
            </p>
          )}
          {planError && (
            <p className="brief-hint" role="alert" style={{ margin: "10px 0 0" }}>{planError}</p>
          )}
        </div>
      </details>

      <button type="submit" className="btn btn-primary" disabled={!stated || busy}>
        {busy ? "Stating…" : "Give the company this objective"}
      </button>
    </form>
  );
}

export default function ObjectivesView({
  objectives,
  judgment,
  missionEvidence,
  dataLimits,
  onOpenObjective,
  onCreateObjective,
  creating,
}) {
  // Chat CTA skipped on this dense list — owner Chat is on ObjectiveDetailView only.
  /* A FAILED READ IS NOT AN EMPTY COMPANY. The producer omits `objectives`
   * when the SELECT failed, and this view had no branch for that — it fell
   * through to "No objective has been stated in this company yet", which is a
   * claim about the company made from a payload that never arrived. Missions
   * and People have said this properly for months; Objectives did not. */
  if (!Array.isArray(objectives)) {
    return (
      <div className="objectives-page">
        <p className="page-kicker">Work · Objectives</p>
        <h1 className="page-title">Outcomes.</h1>
        <p className="page-sub">
          Objectives could not be read just now, so this is not a list of your outcomes.
          Nothing was changed.
        </p>
      </div>
    );
  }
  const list = objectives;
  // The ONE queue decides what needs them. This surface reads it and never
  // recounts — see buildJudgmentQueue's docstring, which forbids a second count.
  const needsYou = needsYouObjectiveIds(judgment);
  const sorted = sortObjectives(list, judgment);
  const open = list.filter((o) => !OBJECTIVE_TERMINAL_STATUSES.includes(String(o?.status || "")));
  /* "N STILL OPEN" IS A COUNT OF A CAPPED LIST WEARING THE WORD "still". The
   * objectives read is capped at 40 (`OS_BRIEF_CAPS.objectives`), `open` is a
   * filter of what came back, and "still open" reads as the company's whole
   * outstanding load — the sentence a founder uses to decide the user is done for the
   * day. On a cut read it is a floor, and the objectives past the cap are open
   * too. The count stays; the claim around it does not. */
  const objectivesCount = countSurface({
    dataLimits,
    key: OBJECTIVES,
    shown: open.length,
    noun: "open objective",
    nounPlural: "open objectives",
    source: "objectives",
    note: "this number is the ones still open inside it",
    question: "How many objectives this company has open",
    unknownWord: UNKNOWN,
  });
  const decisionsCount = countSurface({
    dataLimits,
    key: APPROVALS,
    shown: needsYou.size,
    noun: "outcome",
    nounPlural: "outcomes",
    source: "approvals",
    note: "which outcomes need you is decided by the judgment queue built from those rows",
    question: "How many outcomes need a decision from you",
    unknownWord: UNKNOWN,
  });

  return (
    <div className="objectives-page">
      <p className="page-kicker">Work · Objectives</p>
      <h1 className="page-title">Outcomes.</h1>
      <p className="page-sub">
        {list.length
          ? `What the company is trying to finish. Chat can start one: Objective: … ${
            objectivesCount.cut ? `at least ${open.length} still open` : `${open.length} still open`
          }.`
          : "What the company is trying to finish. Chat can start one: Objective: …"}
      </p>
      {/* The subtitle carries the two words that make the number honest; the
        * sentence below carries the reason, once, before the list. Neither
        * renders on a whole read or on a payload that said nothing. */}
      {objectivesCount.cut && (
        <p
          data-objectives-truncated="true"
          data-wholeness={objectivesCount.wholeness}
          style={{ margin: "0 0 12px", color: "var(--warn)", fontSize: 13.5, fontWeight: 550 }}
        >
          {objectivesCount.sentence}
        </p>
      )}

      <Composer onCreate={onCreateObjective} busy={creating} />

      <div className="section">
        <div className="section-head">
          <h2 className="section-title">Outcomes you own</h2>
          {/* THE SECOND COUNT ON THIS PAGE, AND IT IS CUT BY A DIFFERENT SCISSORS.
            * "Still open" above rides the objectives read; this one rides the
            * APPROVALS read, because `needsYouObjectiveIds` reads the one judgment
            * queue and `workspace/index.ts:5014` builds that queue from
            * `approvalRowsRaw` — the same rows `approvals_*` describes, capped at
            * 40. Two numbers on one screen, two caps, and leaving this one
            * unqualified beside a corrected twin reads as an oversight rather
            * than as the different fact it is. */}
          {needsYou.size > 0 && (
            <span className="section-count" data-wholeness={decisionsCount.wholeness}>
              {decisionsCount.cut ? `at least ${needsYou.size} need you` : `${needsYou.size} need you`}
            </span>
          )}
        </div>
        <div className="panel mission-list">
          {sorted.length === 0 ? (
            <div className="panel-pad">
              <p className="brief-empty">No objective has been stated in this company yet.</p>
            </div>
          ) : sorted.map((o) => {
            const st = objectiveState(o, missionEvidence);
            const progress = objectiveProgress(o, missionEvidence);
            // The queue goes in with the evidence: "Waiting on you" needs a card.
            const waiting = objectiveWaitingOn(o, missionEvidence, judgment);
            return (
              <button
                type="button"
                className="mission-row"
                key={o.id}
                onClick={() => onOpenObjective?.(o.id)}
              >
                <div className="mission-main">
                  <div className="mission-top">
                    <h3>{realText(o.statement) || "Untitled objective"}</h3>
                    <div className="decision-pills">
                      {needsYou.has(o.id) && <span className="pill danger">Needs you</span>}
                      <span className={`st ${st}`}><i />{objectiveStatusLabel(o)}</span>
                    </div>
                  </div>
                  <div className="owner">
                    {objectiveDepartment(o)}
                    {o.horizon ? ` · ${o.horizon}` : ""}
                  </div>
                  <p className="blurb">{waiting}</p>
                </div>
                <div className="mission-side">
                  <div>
                    {/* Not "Verified": the value names its worker-attested
                      * PASSes (audit v2 F4). */}
                    <span>Progress</span>
                    <strong className={progress.started ? "" : "unmeasured"}>
                      {progress.text}
                    </strong>
                  </div>
                  <div>
                    <span>Success</span>
                    <strong className={o.target ? "" : "unmeasured"}>
                      {realText(o.target) ? "Defined" : "Not defined"}
                    </strong>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
