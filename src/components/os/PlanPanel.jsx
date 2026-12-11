import {
  NOT_STARTED,
  objectivePlanSteps,
  objectiveStaff,
  objectiveStanding,
  reconstructedPlanProgress,
} from "../../lib/objective-presentation.js";
import { missionHonestyLine, missionHonestyWords, missionIdOf } from "../../lib/os-presentation.js";
import { realText, UNKNOWN } from "../../lib/honest-display.js";

/**
 * THE PLAN — how one outcome intends to be reached.
 *
 * `Plan` is its own entity for one stated reason (Plan.json): a plan that lives
 * inside its objective is destroyed every time the manager changes its mind,
 * and *"the Super Agent replanned, and here is why"* is precisely what the
 * founder must be able to see for themselves. So this panel shows three things and
 * refuses to guess at any of them:
 *
 *   1. THE ORDERED STEPS, and who each one names. A step reads "Verified" only
 *      because an independent Verdict said so; every other closed state reads
 *      as what it is — and `done_when` says what that verdict measured, so
 *      "Verified" is a claim the founder can check rather than one the user takes.
 *   2. THE MISSIONS IT ACTUALLY CREATED. A plan that was written is not a plan
 *      that ran, and `mission_ids` is the difference between the two. It also
 *      keeps missions no current step carries, so the founder can reach work
 *      that was superseded.
 *   3. WHAT CHANGED, AND WHY. `revision` counts the changes; `revisions` is the
 *      append-only record of them.
 *
 * WHAT THE SNAPSHOT CARRIES, AND WHAT IT ADMITS IT DOES NOT
 *
 * `publicObjective` (base44/shared/public-sanitize.js:46) embeds the plan's
 * STEPS, its `revision` NUMBER and its `plan_revisions` RECORD, so a revised
 * plan can say what changed rather than only how often. Every one of those
 * fields is `null` — never `[]`, never `0` — when the Plan row was not read,
 * and this panel renders that null as UNKNOWN rather than as absence. That
 * distinction is the whole point: `revision: 3` must not read as "revised three
 * times, for reasons shown" when the reasons were never loaded, and an empty
 * mission list must not read as "created nothing" when nobody looked.
 */
/**
 * A step's provenance: what proves it, where it came from, what it waited on.
 *
 * Rendered only when the step actually carries one of the three. A step that
 * carries none says nothing rather than saying "none" three times — the absence
 * is already visible, and §15 is a product requirement.
 *
 * `doneWhen` is a verifier NAME the funnel already gated (Plan.json: never
 * free-form command text), so it is the founder's answer to "measured against
 * what?" — the question "Verified" begs and this panel could not answer.
 */
function StepProvenance({ step }) {
  const waited = step.dependsOn.length > 0;
  if (!step.doneWhen && !step.backlogId && !waited) return null;
  return (
    <div className="hint">
      {step.doneWhen
        ? `Proved when ${step.doneWhen} passes`
        : "No verifier named — the machine that takes this step picks one from its own list."}
      {step.backlogId ? ` · Your backlog item ${step.backlogId}` : ""}
      {waited ? ` · Waited on ${step.dependsOn.join(", ")}` : ""}
    </div>
  );
}

function RevisionLine({ revision, revisions }) {
  if (revision == null) {
    return (
      <p className="brief-hint" style={{ margin: 0 }}>
        {UNKNOWN} — this objective&apos;s plan was not part of the snapshot, so how
        many times it changed is not known.
      </p>
    );
  }
  if (Array.isArray(revisions) && revisions.length > 0) {
    // Neutral history, not completions: these are the reasons a plan changed,
    // and a row whose text is the UNKNOWN string was wearing a green ✓.
    return (
      <ul className="plain-list" style={{ margin: 0, maxWidth: "none" }}>
        {revisions.map((r, i) => (
          <li key={`${r?.revision ?? i}-${r?.at || i}`}>
            <span>
              {realText(r?.reason) || UNKNOWN}
              {realText(r?.detail) ? ` — ${r.detail}` : ""}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  if (revision === 0) {
    return (
      <p className="brief-hint" style={{ margin: 0 }}>
        Never revised. This is the plan as it was first written.
      </p>
    );
  }
  // The plan counts changes it kept no record of. The count is the fact; the
  // reasons are missing, and an empty record is not a reason.
  return (
    <p className="brief-hint" style={{ margin: 0 }}>
      Changed since it was written, but this plan kept no record of what changed
      — so why it changed is not in this snapshot, and none is invented here.
    </p>
  );
}

/* ── the live plane: a step's standing is RECONSTRUCTED, never stated ──────────
 *
 * Everything above reads the base44 payload, whose steps state their own
 * `status` and `mission_id` and whose objective carries `plan_revision` and
 * `mission_ids` (null when unread). The Supabase plane carries none of them:
 * its `objectives.plan` steps are `{ goal, title, done_when }`, and there is no
 * revision or mission-id column at all — the keys are ABSENT, not null. Read
 * through the base44 lens, every live step said "Unverified" under a page that
 * said "1 of 2 verified", the revision said Unknown, and an objective with no
 * stored plan said its plan "was not part of the snapshot".
 *
 * So on that plane each step is placed by `objectiveStanding` — the same
 * reconstruction the page's progress line and waiting sentence read, by the
 * server's own rule: a step is verified only when its mission is `completed`
 * AND a PASS verdict names it. One derivation, so the plan and the progress
 * line cannot disagree.
 */

/** A step its PASS moved past, where no credential separate from the worker's vouched. */
const PASSED_WORKER_ATTESTED = "Passed · worker-attested";

/** Does this payload come from the base44 producer, which always sends these keys? */
function hasStatedPlanFields(objective) {
  if (!objective || typeof objective !== "object") return false;
  return "plan_revision" in objective || "mission_ids" in objective;
}

/** A mission row, with the card that grades it laid over it when one was loaded. */
function gradedMission(mission, missionEvidence) {
  const cards = Array.isArray(missionEvidence?.missionCards)
    ? missionEvidence.missionCards
    : (Array.isArray(missionEvidence?.mission_cards) ? missionEvidence.mission_cards : []);
  const id = missionIdOf(mission);
  const card = id ? cards.find((c) => missionIdOf(c) === id) : null;
  return card ? { ...mission, ...card } : mission;
}

/**
 * Which step each mission belongs to, by the reconstruction's own rule: the
 * step the pointer stood on when the mission was created. Computed by running
 * the exported rule over each prefix of the missions, so no second walk of the
 * rule exists here to drift from it. A mission created after every step was
 * verified belongs to no step (`steps.length`).
 */
function missionStepIndexes(planSteps, standing) {
  return standing.missions.map(
    (_m, k) => reconstructedPlanProgress(planSteps, standing.missions.slice(0, k), standing.labels).nextStep,
  );
}

/**
 * Each live step's standing, in the shape the step list renders. With no
 * standing — the missions or their verdicts were not in this snapshot, or the
 * window was cut — every step is UNKNOWN: "Unverified" would claim the work
 * closed without a verdict, and nobody looked.
 */
function liveStepStandings(planSteps, standing, missionEvidence) {
  if (!standing) {
    return planSteps.map(() => ({
      status: "", statusLabel: UNKNOWN, verified: false, current: false, missionId: null,
    }));
  }
  const owners = missionStepIndexes(planSteps, standing);
  return planSteps.map((_step, i) => {
    const mine = standing.missions.filter((_m, k) => owners[k] === i);
    const last = mine.length ? mine[mine.length - 1] : null;
    const missionId = last ? missionIdOf(last) : null;
    if (i < standing.nextStep) {
      // The pointer moved past this step on its last mission's PASS verdict.
      /* "Verified" only when that PASS's card says so (audit v2 F4): a PASS
       * the worker's own credential wrote moved the pointer, as the server's
       * close does, and is named for what it is — never drawn as done. */
      if (missionHonestyWords(gradedMission(last, missionEvidence)).verified !== true) {
        return {
          status: "passed", statusLabel: PASSED_WORKER_ATTESTED, verified: false, current: false, missionId,
        };
      }
      return { status: "verified", statusLabel: "Verified", verified: true, current: false, missionId };
    }
    if (i > standing.nextStep) {
      return { status: "pending", statusLabel: NOT_STARTED, verified: false, current: false, missionId: null };
    }
    return {
      status: "",
      statusLabel: last
        ? `Now — ${missionHonestyLine(gradedMission(last, missionEvidence))}`
        : `Next — ${NOT_STARTED.toLowerCase()}`,
      verified: false,
      current: true,
      missionId,
    };
  });
}

/** One line of "Work it created" on the live plane, from the mission and its grade. */
function liveWorkRow(mission, stepIndex, planSteps, missionEvidence) {
  const graded = gradedMission(mission, missionEvidence);
  const words = missionHonestyWords(graded);
  const passed = String(mission?.status || "") === "completed" && words.verified_label === "PASS";
  /* A worker-attested PASS is neither "verified" nor "failed" (audit v2 F4):
   * its line already says which PASS it is. */
  const state = passed
    ? (words.verified === true ? "verified" : "")
    : (words.verified === false ? "failed" : "");
  let where = "";
  if (planSteps) {
    where = stepIndex < planSteps.length
      ? ` · Step ${stepIndex + 1} of ${planSteps.length}`
      : " · After the last step";
  }
  return {
    id: missionIdOf(mission),
    label: `${realText(mission?.title, mission?.goal) || "Untitled work"}${where} — ${missionHonestyLine(graded)}`,
    state,
  };
}

export default function PlanPanel({ objective, team, missionEvidence, onOpenMission }) {
  const staffRows = objectiveStaff(objective, team);
  /* The live plane: no stated plan fields on the objective and no stated status
   * on any step. Anything else keeps reading the producer's own answer. */
  const live = !hasStatedPlanFields(objective) && !staffRows.some((s) => s.status.trim());
  const rawPlan = objective?.plan;
  const planSteps = live ? objectivePlanSteps(objective) : null;
  const standing = live ? objectiveStanding(objective, missionEvidence) : null;
  /* On the live plane `plan: null` is a column that was read and holds nothing,
   * and a stored plan the manager cannot follow step by step is read back as no
   * plan at all — either way the whole objective runs as one unit. Only an
   * absent key is an unread plan. */
  const oneUnit = live && (rawPlan === null || (Array.isArray(rawPlan) && !planSteps));

  // Base44: `plan: null` means the Plan row was never read. That is UNKNOWN,
  // and it is a different fact from a plan with no steps — which is a manager
  // that has not written one yet.
  const planKnown = Array.isArray(rawPlan) || oneUnit;
  const showRevision = hasStatedPlanFields(objective);

  let steps = staffRows.map((s) => ({ ...s, current: Boolean(s.missionId && !s.verified) }));
  if (live && planSteps) {
    const standings = liveStepStandings(planSteps, standing, missionEvidence);
    steps = staffRows.map((s, i) => ({ ...s, ...standings[i] }));
  }
  if (oneUnit) steps = [];

  const revision = planKnown && Number.isFinite(objective?.plan_revision)
    ? objective.plan_revision
    : null;

  /* `mission_ids` is an array when the plan row was read and `null` when it was
   * not, so the array itself now carries the distinction — no cross-check
   * against the steps is needed to know whether `[]` means "created nothing". */
  const created = Array.isArray(objective?.mission_ids) ? objective.mission_ids : null;
  const carried = new Map(
    steps.filter((s) => s.missionId).map((s) => [s.missionId, s]),
  );
  const orphans = (created || []).filter((id) => !carried.has(id));

  /* The live plane's created work is the Mission rows this snapshot carries for
   * the objective, oldest first — null when they were not read. */
  let liveWork = null;
  if (live && standing) {
    const owners = planSteps ? missionStepIndexes(planSteps, standing) : [];
    liveWork = standing.missions.map((m, k) => liveWorkRow(m, owners[k], planSteps, missionEvidence));
  }

  return (
    <div className="section">
      <div className="section-head">
        <h2 className="section-title">The plan</h2>
        {planKnown && showRevision && (
          <span className="section-count">
            {revision == null ? UNKNOWN : `revision ${revision}`}
          </span>
        )}
      </div>

      <div className="panel panel-pad">
        {!planKnown ? (
          <p style={{ margin: 0, color: "var(--muted)", fontSize: 13.5 }}>
            {UNKNOWN} — this objective&apos;s plan was not part of the snapshot.
          </p>
        ) : oneUnit ? (
          <p style={{ margin: 0, color: "var(--muted)", fontSize: 13.5 }}>
            No plan written — the whole objective runs as one unit.
          </p>
        ) : steps.length === 0 ? (
          <p style={{ margin: 0, color: "var(--muted)", fontSize: 13.5 }}>
            No steps yet. A plan that has not been written is not progress.
          </p>
        ) : (
          <div className="progress">
            {steps.map((s) => (
              <div
                key={`${s.order}-${s.title || "step"}`}
                className={`prog-step${s.verified ? " done" : ""}${s.current ? " current" : ""}`}
              >
                <div className="prog-dot" />
                <div>
                  <div className="label">{s.title || "Untitled step"}</div>
                  <div className="hint">
                    {s.statusLabel}
                    {" · "}
                    {s.personLabel}
                    {s.staffed ? ` · ${s.stateLabel}` : ""}
                    {s.missionId && onOpenMission ? " · " : ""}
                    {s.missionId && onOpenMission && (
                      <button
                        type="button"
                        className="section-link"
                        onClick={() => onOpenMission(s.missionId)}
                      >
                        Open the work →
                      </button>
                    )}
                  </div>
                  <StepProvenance step={s} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <details style={{ marginTop: 12 }}>
        <summary className="section-link" style={{ cursor: "pointer" }}>
          {showRevision
            ? "What this plan produced, and how it changed"
            : (oneUnit ? "What this objective produced" : "What this plan produced")}
        </summary>

        <div className="panel panel-pad" style={{ marginTop: 12 }}>
          <h3 className="section-title" style={{ marginTop: 0 }}>Work it created</h3>
          {live ? (
            liveWork == null ? (
              <p className="brief-hint" style={{ margin: 0 }}>
                {UNKNOWN} — the missions this objective created were not in this
                snapshot, so what it created cannot be read.
              </p>
            ) : liveWork.length === 0 ? (
              <p className="brief-hint" style={{ margin: 0 }}>
                {oneUnit
                  ? "Nothing yet. No work has been created for this objective."
                  : "Nothing yet. No work has been created from this plan — a written plan is not work."}
              </p>
            ) : (
              /* The marker follows the verdict: a check only for completed work a
               * PASS verdict names, a cross only for a verdict that said no. */
              <ul className="state-list" style={{ margin: 0, maxWidth: "none" }}>
                {liveWork.map((w, k) => (
                  <li key={w.id || `work-${k}`} data-state={w.state}>
                    <span>
                      {w.label}
                      {w.id && onOpenMission ? " " : ""}
                      {w.id && onOpenMission && (
                        <button
                          type="button"
                          className="section-link"
                          onClick={() => onOpenMission(w.id)}
                        >
                          Open the work →
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )
          ) : created == null ? (
            <p className="brief-hint" style={{ margin: 0 }}>
              {UNKNOWN} — without the plan, what it created cannot be read.
            </p>
          ) : created.length === 0 ? (
            <p className="brief-hint" style={{ margin: 0 }}>
              Nothing yet. No work has been created from this plan — a written plan
              is not work.
            </p>
          ) : (
            /* The marker follows the step. `statusLabel` was already honest
             * ("Failed", "Abandoned", "Needs you") while the CSS stamped a
             * green check in front of every one of them. */
            <ul className="state-list" style={{ margin: 0, maxWidth: "none" }}>
              {created.map((id) => {
                const step = carried.get(id);
                return (
                  <li key={id} data-state={step ? String(step.status || "") : ""}>
                    <span>
                      {step
                        ? `${step.title || "Untitled step"} — ${step.statusLabel}`
                        : "No current step carries this work."}
                      {onOpenMission ? " " : ""}
                      {onOpenMission && (
                        <button
                          type="button"
                          className="section-link"
                          onClick={() => onOpenMission(id)}
                        >
                          Open the work →
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {orphans.length > 0 && (
            <p className="brief-hint" style={{ margin: "10px 0 0" }}>
              Work no current step carries is still reachable. The plan was
              changed after it was created; the work itself belongs to the
              Runtime and is not erased by a change of mind.
            </p>
          )}

          {showRevision && (
            <>
              <h3 className="section-title" style={{ marginBottom: 8, marginTop: 20 }}>
                How it changed
              </h3>
              <RevisionLine revision={revision} revisions={objective?.plan_revisions} />
            </>
          )}
        </div>
      </details>
    </div>
  );
}
