import { useState } from "react";
import {
  RULING_LABELS,
  REASON_MAX,
  SKILL_RULING_MEANS,
  overrideAvailable,
  reasonRequired,
  rulingProblem,
  rulingSubject,
  rulingWordsFor,
  submitFounderRuling,
} from "../../lib/os-api.js";
import { UNKNOWN } from "../../lib/honest-display.js";

/**
 * THE ONE PLACE IN THIS PRODUCT WHERE THE FOUNDER'S JUDGEMENT BECOMES A ROW.
 *
 * `public.founder_rulings` shipped on 2026-08-30 and has never held a row,
 * because nothing could write one — no UI, no CLI. This panel is the missing
 * half. Everything it refuses, it refuses because the migration refuses it; see
 * `src/lib/os-api.js` for the constraint-by-constraint reading.
 *
 * TWO CLICKS AND NOT ONE, WHICH IS A DELIBERATE COST.
 *
 * `founder_rulings_guard` raises on every UPDATE — "a founder ruling records a
 * human act and is not editable". There is no correcting a misfile; the only
 * remedy is another row, and both stay in the journal. A four-button strip that
 * files on the first click would turn a slip of the mouse into a permanent
 * claim about an employee's work. So the first click chooses the word and the
 * panel then shows what that word means and what the row will cite; the second
 * click files it.
 *
 * WHAT THIS PANEL WILL NOT SAY AFTER A SUCCESSFUL WRITE.
 *
 * Not that the employee improved, not that a skill was bumped, not that the
 * next mission will go better. docs/ACCEPTANCE-23.md row 22 wants "founder
 * ruling → skill version bump → later pack_digest changes traceably", and this
 * panel is the FIRST arrow only. The other two are other people's code and
 * nothing here has measured them. It reports what it did — a row was recorded —
 * and stops (§38).
 *
 * A SKILL IS THE THIRD THING IT RULES ON. Opened from the company's skill list
 * (`CompanySkillsPanel.jsx`) with `skillId` + `skillVersion`, it cites that
 * skill AT THAT VERSION — the bytes the user just read — and nothing else. A skill
 * whose version is not on record gets no buttons: the edge requires the
 * version, and a ruling without it "would silently re-point at a later
 * rewrite". Override is never offered on a skill; only a verdict carries a
 * machine's judgement to reverse.
 *
 * AND WHAT IT WILL NOT SHOW: previous rulings. The migration adds one index and
 * says plainly that no handler reads this table yet. This screen has therefore
 * never seen a ruling on this subject, and drawing an empty "no rulings yet"
 * list would be a measurement nobody took. It says the read does not exist
 * instead.
 */
export default function FounderRulingPanel({
  client,
  workspaceId,
  missionId,
  verdictId = null,
  verdictReadable = true,
  skillId,
  skillVersion,
}) {
  const [chosen, setChosen] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");

  /* A skill page is told apart by the prop being PASSED, not by it being
   * valid: a skill whose version is missing is still a skill page, and must
   * say so in a skill's words rather than a mission's. */
  const onSkill = skillId !== undefined && skillId !== null;
  const subject = onSkill
    ? rulingSubject({ skillId, skillVersion })
    : rulingSubject({ missionId, verdictId, verdictReadable });
  const words = rulingWordsFor(subject);

  /* A page that could not read the verdicts table does not know whether this
   * mission has a verdict, so it does not know which row a ruling would cite.
   * Filing against the mission would attach their decision to the wrong subject,
   * permanently. The panel says so rather than offering four live buttons. */
  if (!subject && onSkill) {
    return (
      <div className="section" id="founder-ruling">
        <div className="section-head">
          <h2 className="section-title">Your ruling</h2>
        </div>
        <div className="panel panel-pad">
          <p className="brief-hint" style={{ margin: 0 }}>
            There is no version of this skill on record that a ruling could
            cite, so which text your decision would attach to is{" "}
            {UNKNOWN.toLowerCase()}. A ruling cannot be edited afterwards, and
            one that named no version would silently re-point at the next
            rewrite — so none is offered.
          </p>
        </div>
      </div>
    );
  }

  if (!subject) {
    return (
      <div className="section" id="founder-ruling">
        <div className="section-head">
          <h2 className="section-title">Your ruling</h2>
        </div>
        <div className="panel panel-pad">
          <p className="brief-hint" style={{ margin: 0 }}>
            There is nothing here a ruling could cite. Which row your decision
            would attach to is {UNKNOWN.toLowerCase()} — either this page has no
            mission on record, or the verdict read failed and a ruling filed
            against the mission instead would be pointing at the wrong subject.
            A ruling cannot be edited afterwards, so none is offered.
          </p>
        </div>
      </div>
    );
  }

  const chosenSpec = RULING_LABELS[chosen] || null;
  const chosenMeans = subject.subject_kind === "skill"
    ? SKILL_RULING_MEANS[chosen] || chosenSpec?.means
    : chosenSpec?.means;
  const needsReason = reasonRequired(chosen);
  const problem = chosen ? rulingProblem({ subject, ruling: chosen, reason }) : null;

  const file = async () => {
    if (busy || !chosen) return;
    setBusy(true);
    setErr("");
    setOk("");
    const res = await submitFounderRuling(client, {
      workspaceId,
      subject,
      ruling: chosen,
      reason,
    });
    setBusy(false);
    if (res?.error) { setErr(res.error); return; }
    /* The word, and what it is now attached to. Nothing about consequences. */
    setOk(
      `Recorded: ${chosen} on this ${subject.subject_kind}.`
      + " It is not editable — changing your mind means a new ruling, and the"
      + " latest one for a subject wins.",
    );
    setChosen("");
    setReason("");
  };

  return (
    <div className="section" id="founder-ruling">
      <div className="section-head">
        <h2 className="section-title">Your ruling</h2>
      </div>
      <div className="panel panel-pad">
        <p className="brief-hint" style={{ margin: "0 0 4px" }}>
          {subject.subject_kind === "skill"
            ? `This rules on version ${subject.subject_skill_version} of this skill`
              + " — the text above. A later rewrite of the skill is a new version"
              + " and does not inherit this ruling."
            : subject.subject_kind === "verdict"
            ? "This rules on the machine's verdict for this mission — the row above."
            : "This mission has no verdict on record, so a ruling here cites the"
              + " mission itself."}
        </p>
        <p className="brief-hint" style={{ margin: "0 0 12px" }}>
          Yours is the only judgement in this company that is not a model's. It
          is filed as a human act, kept, and never rewritten.
        </p>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          {words.map((word) => (
            <button
              key={word}
              type="button"
              data-ruling={word}
              aria-pressed={chosen === word}
              className={chosen === word ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
              disabled={busy}
              onClick={() => {
                setChosen(chosen === word ? "" : word);
                setErr("");
                setOk("");
              }}
            >
              {RULING_LABELS[word].label}
            </button>
          ))}
        </div>

        {/* THE MISSING BUTTON IS EXPLAINED WHERE IT WOULD HAVE BEEN.
          * `founder_rulings_override_is_a_verdict` will not let 'overridden'
          * cite a mission, and an absent control with no sentence reads as a
          * feature that is broken rather than a word that does not apply. */}
        {!overrideAvailable(subject) && subject.subject_kind === "skill" && (
          <p className="brief-hint" style={{ margin: "0 0 12px" }}>
            Override is not offered here: it reverses a machine's verdict, and a
            skill is an instruction, not a verdict. Reject is the word for
            turning this version down.
          </p>
        )}
        {!overrideAvailable(subject) && subject.subject_kind !== "skill" && (
          <p className="brief-hint" style={{ margin: "0 0 12px" }}>
            Override is not offered here: it reverses a machine's verdict, and
            this mission has none to reverse. Reject is the word for turning
            down the work.
          </p>
        )}

        {chosenSpec && (
          <>
            <p style={{ margin: "0 0 10px", fontSize: 13.5 }}>{chosenMeans}</p>

            <div className="field">
              <label htmlFor="founder-ruling-reason">
                {needsReason ? "Why (required)" : "Why (optional)"}
              </label>
              <textarea
                id="founder-ruling-reason"
                rows={3}
                maxLength={REASON_MAX}
                value={reason}
                disabled={busy}
                placeholder={subject.subject_kind === "skill"
                  ? "It tells the employee to skip the failing test, which we never do."
                  : "It cited the wrong file, and the test it added never fails."}
                onChange={(e) => { setReason(e.target.value); setErr(""); }}
              />
              <p className="brief-hint" style={{ margin: "6px 0 0" }}>
                {needsReason
                  ? "When you and the machine disagree there is no diff to read"
                    + " — your sentence is the whole signal, and a reasonless"
                    + " override teaches nothing."
                  : "One sentence, in your words. It is the only free text on the"
                    + " record and nothing reads it back as a belief."}
              </p>
            </div>

            {problem && (
              <p className="brief-hint" role="alert" style={{ margin: "0 0 10px" }}>
                {problem}
              </p>
            )}

            <button
              type="button"
              className="btn btn-primary"
              data-file-ruling="true"
              disabled={busy || Boolean(problem) || !client || !workspaceId}
              onClick={file}
            >
              {busy ? "Filing…" : `File this ruling: ${chosen}`}
            </button>
          </>
        )}

        {err && <p className="err" role="alert" style={{ marginTop: 8 }}>{err}</p>}
        {ok && <p className="ok-msg" style={{ marginTop: 8 }}>{ok}</p>}

        <p className="brief-hint" style={{ margin: "12px 0 0" }}>
          Rulings already on record for this subject are not listed: nothing on
          this control plane reads them back yet, so whether there are any is{" "}
          {UNKNOWN.toLowerCase()} rather than none.
        </p>
      </div>
    </div>
  );
}
