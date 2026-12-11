import { useEffect, useState } from "react";
import {
  fetchSkills,
  rewriteSkill,
  rulingSubject,
  skillRewriteBlocker,
  skillRewriteProblem,
} from "../../lib/os-api.js";
import { UNKNOWN } from "../../lib/honest-display.js";
import FounderRulingPanel from "./FounderRulingPanel.jsx";

/**
 * THE COMPANY'S SKILLS, WHERE THE FOUNDER CAN READ ONE AND RULE ON IT.
 *
 * docs/ACCEPTANCE-23.md criterion 22 wants a founder ruling on a skill. The
 * plane has taken one since `founder-ruling-edge.ts` landed — `subject_kind:
 * "skill"`, the skill's id, and the version the user read — but no screen in this
 * product listed the company's skills, so there was nothing to rule from. This
 * is that list: one read of the `skills` workspace action, each skill's own
 * text, and a button that opens `FounderRulingPanel` on THAT skill at THAT
 * version.
 *
 * WHY THE TEXT IS SHOWN AND NOT ONLY THE TITLE. A skill ruling cites a version,
 * and the migration says why: without it "a ruling on version 3 silently reads
 * as a ruling on version 4 after the next upsert — a ruling pointing at bytes it
 * never saw". The version this panel cites is the one this read returned, so
 * the bytes beside the button are the bytes the ruling is about.
 *
 * WHAT IT WILL NOT SAY. Not "no skills" when the read failed or never ran — a
 * failed read is not an empty company (§38). Not that a ruling changes the
 * skill: it does not; it records their judgement and nothing here measured any
 * effect of it. And no carrier counts: the grants beside each skill are capped
 * separately, and a number that might be cut is not drawn here as a fact.
 *
 * THE REWRITE DOOR (criterion 22, L3). A ruling records their judgement; a
 * rewrite is what changes the employee. "Rewrite this skill" opens the bytes
 * as read, sends `skill_create` only when they differ (`skillRewriteProblem`),
 * and on a reported rise re-reads the list — so the version drawn here, and the
 * version the ruling button cites, are the plane's new one and not a number
 * this screen added 1 to. An unchanged, unverified or failed save says exactly
 * that, claims no rise, and is re-read too: a request stopped before its answer
 * may have landed, and a read may be older than the plane, so the version such
 * a sentence names is the one the re-read found — never the one read before.
 */
const OUTCOME_CLASS = Object.freeze({ rewritten: "ok-msg", unchanged: "brief-hint" });

export default function CompanySkillsPanel({ client, workspaceId }) {
  const canRead = Boolean(client && workspaceId);
  const [read, setRead] = useState(canRead ? { status: "loading" } : { status: "unread" });
  const [openId, setOpenId] = useState("");
  const [editId, setEditId] = useState("");
  const [draft, setDraft] = useState({ title: "", trigger: "", body: "" });
  const [refusal, setRefusal] = useState("");
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState(null);

  useEffect(() => {
    if (!client || !workspaceId) return undefined;
    let alive = true;
    fetchSkills(client, workspaceId).then((res) => { if (alive) setRead(res); });
    return () => { alive = false; };
  }, [client, workspaceId]);

  const skills = read.status === "loaded" ? read.skills : null;

  function openEditor(skill, id) {
    if (editId === id) {
      setEditId("");
      setRefusal("");
      return;
    }
    setEditId(id);
    setDraft({
      title: String(skill?.title ?? ""),
      trigger: String(skill?.trigger ?? ""),
      body: String(skill?.body ?? ""),
    });
    setRefusal("");
    setOutcome(null);
  }

  async function saveRewrite(skill, id) {
    const problem = skillRewriteProblem({ skill, draft });
    if (problem) {
      setRefusal(problem);
      return;
    }
    setRefusal("");
    setSaving(true);
    const res = await rewriteSkill(client, workspaceId, { skill, draft });
    setSaving(false);
    const title = String(skill?.title || skill?.slug || "This skill");
    if (res.status === "refused") {
      setRefusal(res.error);
      return;
    }
    /* Each sentence says only what this answer measured. None of them reads a
     * version off the skill as THIS SCREEN read it: a save that timed out may
     * have landed, and a read can be older than the plane, so "still N" from
     * the read would be a number nobody measured. */
    let text;
    if (res.status === "rewritten") {
      text = `Version ${res.previousVersion} → ${res.version}. "${title}" was rewritten.`;
      setEditId("");
    } else if (res.status === "unchanged") {
      text = Number.isInteger(res.version)
        ? (res.version === skill?.version
          ? `Nothing was written: the plane holds this text at version ${res.version}. ${res.next}`
          : `Nothing was written: the plane already holds this text at version ${res.version}, not the version ${skill?.version} you read. ${res.next}`)
        : `Nothing was written. ${res.next}`;
    } else if (res.status === "unverified") {
      text = res.outcomeUnknown
        ? `Whether the rewrite was saved is not known. ${res.error}`
        : `No new version is on record. ${res.error}`;
    } else {
      text = res.answered
        ? `The plane refused the rewrite: ${res.error}`
        : `The rewrite could not be completed: ${res.error}`;
    }
    setOpenId("");
    /* Every answer is followed by a re-read — a rise, an unchanged answer, a
     * refusal, or a request stopped without an answer — so what is drawn
     * (bytes, version, and the version a ruling cites) is the plane's, and the
     * sentence ends with what that read found rather than what was assumed. */
    const again = await fetchSkills(client, workspaceId);
    setRead(again);
    if (res.status !== "rewritten") {
      const after = again.status === "loaded"
        ? (again.skills || []).find((s) => s?.id === id)
        : null;
      if (again.status !== "loaded") {
        text += ` The skills could not be read again, so the version the plane holds now is ${UNKNOWN.toLowerCase()}.`;
      } else if (after?.version_tracked === true && Number.isInteger(after.version)) {
        text += ` Read again: the plane now holds version ${after.version}.`;
      } else {
        text += " Read again: this skill's version is not on record.";
      }
    }
    setOutcome({ id, status: res.status, text });
  }

  return (
    <div className="section" id="company-skills">
      <div className="section-head">
        <h2 className="section-title">Skills</h2>
      </div>
      <p className="brief-hint" style={{ margin: "0 0 10px" }}>
        The written instructions your employees carry. Read one, and rule on the
        version you read.
      </p>

      <div className="panel">
        {read.status === "unread" && (
          <div className="panel-pad">
            <p style={{ margin: 0, color: "var(--muted)" }}>
              {UNKNOWN}. The skills were not loaded on this screen, which is not
              the same as the company having none.
            </p>
          </div>
        )}
        {read.status === "loading" && (
          <div className="panel-pad">
            <p style={{ margin: 0, color: "var(--muted)" }}>Reading the skills…</p>
          </div>
        )}
        {read.status === "failed" && (
          <div className="panel-pad">
            <p className="err" role="alert" style={{ margin: 0 }}>
              The skills could not be read: {read.error} Which skills exist is{" "}
              {UNKNOWN.toLowerCase()}, so none is offered for a ruling.
            </p>
          </div>
        )}
        {skills && skills.length === 0 && (
          <div className="panel-pad">
            <p style={{ margin: 0, color: "var(--muted)" }}>
              No skills on record for this company.
            </p>
          </div>
        )}
        {skills && skills.map((skill, i) => {
          const id = typeof skill?.id === "string" ? skill.id : "";
          const version = skill?.version_tracked === true ? skill.version : null;
          const citable = Boolean(rulingSubject({ skillId: id, skillVersion: version }));
          const open = citable && openId === id;
          const title = String(skill?.title || skill?.slug || "Untitled skill");
          const rewritable = Boolean(id) && !skillRewriteBlocker(skill);
          const editing = rewritable && editId === id;
          return (
            <div className="mem-row" key={id || `skill-${i}`} data-skill-id={id || undefined}>
              <b className="ledger-key">
                {typeof version === "number" ? `v${version}` : `version ${UNKNOWN.toLowerCase()}`}
              </b>
              <div>
                <h3>{title}</h3>
                <p className="mem-prov">
                  {skill?.slug ? <code>{skill.slug}</code> : null}
                  {skill?.status ? ` · ${skill.status}` : ""}
                </p>
                {typeof skill?.body === "string" && skill.body.trim() ? (
                  <pre style={{ whiteSpace: "pre-wrap", margin: "8px 0 0", fontSize: 13 }}>
                    {skill.body}
                  </pre>
                ) : (
                  <p style={{ margin: "8px 0 0", color: "var(--muted)" }}>
                    This skill's text was not returned, so it is {UNKNOWN.toLowerCase()} here.
                  </p>
                )}
                {citable ? (
                  <div className="people-row-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      data-rule-skill={id}
                      aria-expanded={open}
                      onClick={() => setOpenId(open ? "" : id)}
                    >
                      {open ? "Close the ruling" : `Rule on version ${version}`}
                    </button>
                  </div>
                ) : (
                  <p className="brief-hint" style={{ margin: "8px 0 0" }}>
                    No ruling is offered: a ruling must cite the version you read,
                    and this skill's version is not on record.
                  </p>
                )}
                {rewritable && (
                  <div className="people-row-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      data-rewrite-skill={id}
                      aria-expanded={editing}
                      onClick={() => openEditor(skill, id)}
                    >
                      {editing ? "Close the rewrite" : "Rewrite this skill"}
                    </button>
                  </div>
                )}
                {editing && (
                  <div className="panel-pad" data-rewrite-editor={id}>
                    <p className="brief-hint" style={{ margin: "8px 0" }}>
                      You are rewriting version {version}. Saving changed text asks the
                      plane for a new version; identical text is not sent.
                    </p>
                    <div className="field">
                      <label htmlFor={`skill-rewrite-title-${id}`}>Title</label>
                      <input
                        id={`skill-rewrite-title-${id}`}
                        data-rewrite-field="title"
                        value={draft.title}
                        onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`skill-rewrite-trigger-${id}`}>When to use it</label>
                      <textarea
                        id={`skill-rewrite-trigger-${id}`}
                        data-rewrite-field="trigger"
                        rows={2}
                        value={draft.trigger}
                        onChange={(e) => setDraft((d) => ({ ...d, trigger: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`skill-rewrite-body-${id}`}>Instruction</label>
                      <textarea
                        id={`skill-rewrite-body-${id}`}
                        data-rewrite-field="body"
                        rows={8}
                        value={draft.body}
                        onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
                      />
                    </div>
                    {refusal && (
                      <p className="err" role="alert" data-rewrite-refusal="true" style={{ marginTop: 8 }}>
                        {refusal}
                      </p>
                    )}
                    <div className="people-row-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        data-save-rewrite={id}
                        disabled={saving}
                        onClick={() => saveRewrite(skill, id)}
                      >
                        {saving ? "Saving…" : "Save the rewrite"}
                      </button>
                    </div>
                  </div>
                )}
                {outcome && outcome.id === id && (
                  <p
                    className={OUTCOME_CLASS[outcome.status] || "err"}
                    role={OUTCOME_CLASS[outcome.status] ? undefined : "alert"}
                    data-rewrite-outcome={outcome.status}
                    style={{ marginTop: 8 }}
                  >
                    {outcome.text}
                  </p>
                )}
                {open && (
                  <FounderRulingPanel
                    key={`${id}@${version}`}
                    client={client}
                    workspaceId={workspaceId}
                    skillId={id}
                    skillVersion={version}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      {outcome && !(skills || []).some((s) => s?.id === outcome.id) && (
        <p
          className={OUTCOME_CLASS[outcome.status] || "err"}
          data-rewrite-outcome={outcome.status}
          style={{ margin: "8px 0 0" }}
        >
          {outcome.text}
        </p>
      )}
      {skills && read.capped && (
        <p className="brief-hint" style={{ margin: "8px 0 0" }}>
          This list was cut at the read's limit — more may exist than are shown.
        </p>
      )}
    </div>
  );
}
