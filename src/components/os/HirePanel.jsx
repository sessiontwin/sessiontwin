import { useState, useEffect, useRef } from "react";
import {
  isSocialDepartment,
  socialAuthorityCopy,
  socialFirstWorkCopy,
  socialRuntimeCopy,
  SOCIAL_HIRE_PROMISE,
  SOCIAL_ROLE_TITLE,
} from "../../lib/social-presentation.js";

/** Edge hire_agent 400s these — never offer as a live runtime. */
const BLOCKED_LIVE_EXECUTORS = new Set(["cli://cursor", "cli://codex", "cli://gemini"]);

function blockedExecutorHonesty(uri) {
  const id = String(uri || "").trim();
  if (!BLOCKED_LIVE_EXECUTORS.has(id)) return null;
  /* The refusal the edge returns is named in the library's register
   * (LIVE_PROVEN / UNGOVERNED, mirrored server-side and checked for drift).
   * What the founder reads is the same fact in their words — the translation
   * lives here, at the surface, never in the constant. */
  if (id === "cli://cursor") {
    return "Cursor is Blocked until it is proven live — not available yet.";
  }
  if (id === "cli://codex") {
    return "Codex is not governed by the company yet — not available.";
  }
  return "Gemini is not governed by the company yet — not available.";
}

const BLOCKED_RUNTIME_LINE =
  "Cursor is Blocked until it is proven live — not available yet. Codex and Gemini are not governed by the company yet — not available. None of the three can be hired to do work.";

/* The three seats `executorForDept` puts on Claude Code. Only these hires are
 * spoken to about repositories, CI and the coding tools the company refuses.
 * A General Counsel or a Growth Strategist was shown the Cursor/Codex/Gemini
 * refusal, an "ownership bootstrap (JSON check)" and a CI bar as the offer —
 * none of it their work, and the offer is the one place the founder reads
 * what the user is hiring (§38). */
const CODE_DEPARTMENTS = new Set(["engineering", "product", "security"]);

function isCodeDepartment(departmentId) {
  return CODE_DEPARTMENTS.has(String(departmentId || "").trim());
}

function liveSuggestedIntegrations(department) {
  return (department?.suggested_integrations || []).filter((name) => {
    const n = String(name).trim().toLowerCase();
    return n !== "cursor" && n !== "codex" && n !== "gemini";
  });
}

function firstWorkOfferCopy({ cliLinked, repo, executorUri, departmentId }) {
  // Social never waits on a linked Mac — it waits on a connected account.
  if (isSocialDepartment(departmentId)) return socialFirstWorkCopy();
  /* Outside the code seats the panel sends no repository and no executor, so
   * nothing here may promise a CI bar or a bootstrap. What is true: the work
   * waits on a linked Mac that is online, and nothing is queued at hire. */
  if (!isCodeDepartment(departmentId)) {
    return cliLinked
      ? "After hire, first work can start on your connected machine — only once this machine is online. Nothing is queued yet."
      : "After hire, first work waits until you connect a machine and bring it online — nothing is queued yet.";
  }
  const repoTrim = String(repo || "").trim();
  const blocked = blockedExecutorHonesty(executorUri);
  if (!cliLinked) {
    return repoTrim
      ? `Repo CI gate on ${repoTrim} for the primary mission after hire — only after you connect a machine and it is online. Nothing is queued yet.`
      : "After hire, first work waits until you connect a machine and bring it online — nothing is queued yet.";
  }
  if (blocked) {
    return `${blocked} Nothing is queued yet.`;
  }
  if (repoTrim) {
    return `Repo CI gate on ${repoTrim} for the primary mission after hire. Nothing is queued yet.`;
  }
  if (executorUri === "cli://claude-code") {
    return "After hire, first work can queue for Claude Code on your connected machine — only once this machine is online. Nothing is queued yet.";
  }
  return "Ownership bootstrap (confirm + echo goal) — not the primary deliverable. Add a repository to use CI. Nothing is queued yet.";
}

function runtimeOfferCopy({ executorUri, department }) {
  if (isSocialDepartment(department?.id)) return socialRuntimeCopy();
  const blocked = blockedExecutorHonesty(executorUri);
  if (blocked) {
    return ` ${blocked} Not offered as a live runtime.`;
  }
  if (executorUri === "cli://claude-code") {
    return " Would run on your machine via Claude Code (your own key) once this machine is online — not running yet. Keep the company online.";
  }
  const tools = liveSuggestedIntegrations(department).slice(0, 4).join(", ") || "none yet";
  // The coding-tool refusal is an engineering fact; a Legal hire was never
  // going to be offered Cursor, so it is not told Cursor is unavailable.
  if (!isCodeDepartment(department?.id)) return ` Suggested tools: ${tools}.`;
  return ` Suggested tools: ${tools}. ${BLOCKED_RUNTIME_LINE}`;
}

export default function HirePanel({
  open,
  deptId,
  departments,
  onClose,
  onHired,
  busy,
  cliLinked = false,
  error = "",
  outcomeUnknown = false,
  onBlocked,
}) {
  const list = departments?.departments || [];
  const [step, setStep] = useState(0);
  const [pickedDept, setPickedDept] = useState(null);
  const [role, setRole] = useState(null);
  const [name, setName] = useState("");
  const [mission, setMission] = useState("");
  const [repo, setRepo] = useState("");
  const [asLead, setAsLead] = useState(false);
  const sheetRef = useRef(null);
  const previouslyFocused = useRef(null);

  useEffect(() => {
    if (!open) return;
    if (deptId) {
      setPickedDept(deptId);
      // Opened from the Social department card: same one action, same skip.
      setStep(isSocialDepartment(deptId) ? 2 : 1);
    } else {
      setPickedDept(null);
      setStep(0);
    }
    const openingSocial = isSocialDepartment(deptId);
    setRole(openingSocial ? SOCIAL_ROLE_TITLE : null);
    setName("");
    setMission("");
    setRepo("");
    setAsLead(openingSocial);
  }, [open, deptId]);

  useEffect(() => {
    if (!open) return undefined;
    previouslyFocused.current = typeof document !== "undefined" ? document.activeElement : null;
    const sheet = sheetRef.current;
    const focusables = () => {
      if (!sheet) return [];
      return [...sheet.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter((el) => !el.hasAttribute("disabled"));
    };
    const first = focusables()[0];
    first?.focus?.();

    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose?.();
        return;
      }
      if (e.key !== "Tab") return;
      const nodes = focusables();
      if (nodes.length === 0) return;
      const firstEl = nodes[0];
      const lastEl = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const prev = previouslyFocused.current;
      if (prev && typeof prev.focus === "function") prev.focus();
    };
  }, [open, onClose, step]);

  const dept = list.find((d) => d.id === pickedDept) || null;

  /** Prefer Claude Code on the founder's machine for code departments when CLI is linked.
   * Never default Cursor/Codex/Gemini here — Cursor stays Blocked until LIVE-PROVEN;
   * Codex/Gemini are ungoverned and not hireable. Edge hire_agent already 400s them. */
  function executorForDept(departmentId) {
    if (cliLinked && isCodeDepartment(departmentId)) {
      return "cli://claude-code";
    }
    /* No executor sent, so the SERVER decides — and not the way this comment
     * used to say. It named the browser's executor table as what the server
     * consults. That is false on this plane, and checkable in one command:
     * `grep -rn DEFAULT_EXECUTOR_BY_DEPT supabase/` returns nothing. The table
     * lives in `base44/shared/hire-agent.js` and is read only by the two
     * formation modules, in the browser.
     *
     * What actually happens: `workspace/index.ts:1072` calls
     * `defaultExecutorForDepartment` (`_shared/social-lead-edge.ts:40`), which
     * special-cases ONLY social and returns `cli://claude-code` for the other
     * seventeen. So omitting the key here writes `cli://claude-code` into a
     * Legal row, a CEO row, a Finance row.
     *
     * The consequence is a live divergence: /formation DOES send an executor,
     * taken from that browser table, so the SAME department hired through the
     * two doors gets `cli://claude-code` from here and `agent://worker` from
     * there — and `shouldQueueClaudeWork` refuses one and not the other.
     * Measured 2026-09-04 by an audit that had to disprove this comment first.
     *
     * "no fake Cursor" was and remains true: nothing here ever names Cursor. */
    return undefined;
  }

  const executorUri = dept ? executorForDept(dept.id) : undefined;
  const blockedLive = blockedExecutorHonesty(executorUri);
  // Social is one action, not a role menu: the person the founder is hiring IS
  // the Social Super Agent (§2). There is no second Social role to choose.
  const social = isSocialDepartment(dept?.id);

  /** Picking a department. Social skips the role step by having only one role. */
  function pickDepartment(id) {
    setPickedDept(id);
    if (isSocialDepartment(id)) {
      setRole(SOCIAL_ROLE_TITLE);
      setAsLead(true);
      setRepo("");
      setStep(2);
      return;
    }
    // A repository typed for an engineer does not follow the founder into a
    // department that has no repository field to show it or take it back.
    if (!isCodeDepartment(id)) setRepo("");
    setStep(1);
  }

  if (!open) return null;

  return (
    <div
      className="hire-panel open"
      role="dialog"
      aria-modal="true"
      aria-label="Hire"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="hire-sheet" ref={sheetRef}>
        <button type="button" className="hire-close" onClick={onClose} aria-label="Close">×</button>
        <div className="hire-head">
          <h2>Hire a team member</h2>
          <p>Adds a new member to your team. What they do shows up here once they start on a mission.</p>
        </div>
        <div className="hire-steps" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className={`hire-step-dot${i <= step ? " on" : ""}`} />
          ))}
        </div>
        <div className="hire-body">
          {step === 0 && (
            <>
              <p style={{ fontSize: 13, color: "var(--text-soft)", marginBottom: 16 }}>Which department are you building?</p>
              <div className="hire-grid">
                {list.map((d) => (
                  <button
                    type="button"
                    className="hire-opt"
                    key={d.id}
                    onClick={() => pickDepartment(d.id)}
                  >
                    <h4>{d.name}</h4>
                    <p>{isSocialDepartment(d.id) ? SOCIAL_HIRE_PROMISE : d.culture}</p>
                  </button>
                ))}
              </div>
            </>
          )}
          {step === 1 && dept && (
            <>
              <p style={{ fontSize: 13, color: "var(--text-soft)", marginBottom: 16 }}>Choose a role in {dept.name}</p>
              <div className="hire-grid">
                {(dept.suggested_roles || []).map((r) => (
                  <button
                    type="button"
                    key={r}
                    className={`hire-opt${role === r ? " selected" : ""}`}
                    onClick={() => setRole(r)}
                  >
                    <h4>{r}</h4>
                    <p>Mission ownership · department tools via integrations</p>
                  </button>
                ))}
              </div>
              <div className="hire-actions">
                <button type="button" className="btn" onClick={() => setStep(0)}>Back</button>
                <button type="button" className="btn btn-gold" disabled={!role} onClick={() => setStep(2)}>Continue</button>
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <div className="hire-field">
                <label htmlFor="hire-name">Name</label>
                <input id="hire-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Jordan" />
              </div>
              <div className="hire-field">
                <label htmlFor="hire-mission">Primary mission</label>
                <textarea id="hire-mission" rows={3} value={mission} onChange={(e) => setMission(e.target.value)} placeholder="What should they own?" />
              </div>
              {/* An "Autonomy level" select stood here — Guided / Balanced /
                * High — and choosing in it changed nothing anywhere. Measured
                * 2026-08-30 (docs/PLAN-EMPLOYEES.md §1): this panel sent the
                * field, `hire_agent` never read it, the `agents` table has no
                * such column, and morning's knowledge pack kept a branch
                * waiting for what could therefore never arrive. A producer, a
                * waiting consumer, and no middle. A control that offers the
                * founder three degrees of authority over their employee and
                * delivers none of them is the §38 shape exactly: a surface
                * claiming a capability that does not run. It is not kept as a
                * disabled placeholder, because nothing is planned to fill it —
                * that same plan strikes model and effort fields for the same
                * reason. The authority this panel really does confer is the
                * Lead checkbox below, which the edge enforces. The deleted
                * field's name is left out of this comment on purpose, so a
                * future grep for a live producer does not find prose. */}
              {!social && isCodeDepartment(dept?.id) && (
              <div className="hire-field">
                  <label htmlFor="hire-repo">Repository (optional)</label>
                  <input
                    id="hire-repo"
                    value={repo}
                    onChange={(e) => setRepo(e.target.value)}
                    placeholder="owner/name — enables real CI first work"
                  />
                  <p className="hire-hint" style={{ marginTop: 6, opacity: 0.75, fontSize: 13 }}>
                    Without a repo, first work is an ownership bootstrap (JSON check), not the primary deliverable.
                    With a repo, the repository&apos;s own CI is the bar.
                  </p>
                </div>
              )}
              {social ? (
                <div className="hire-field">
                  <strong>{SOCIAL_ROLE_TITLE}</strong>
                  <p style={{ opacity: 0.75, fontSize: 13, marginTop: 4 }}>
                    {socialAuthorityCopy()}
                  </p>
                </div>
              ) : (
                <div className="hire-field">
                  <label style={{ display: "flex", alignItems: "flex-start", gap: 10, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={asLead}
                      onChange={(e) => setAsLead(e.target.checked)}
                      style={{ marginTop: 3 }}
                    />
                    <span>
                      <strong>Lead — owns department outcomes</strong>
                      <br />
                      <span style={{ opacity: 0.75, fontSize: 13 }}>
                        Plans and follows through on this department&apos;s objectives.
                        Not every hire is a lead. One lead per department.
                      </span>
                    </span>
                  </label>
                </div>
              )}
              <div className="hire-actions">
                <button type="button" className="btn" onClick={() => setStep(social ? 0 : 1)}>Back</button>
                <button type="button" className="btn btn-gold" onClick={() => setStep(3)}>Review offer</button>
              </div>
            </>
          )}
          {step === 3 && dept && (
            <>
              <div className="dept-mission" style={{ marginBottom: 20 }}>
                <strong>{name.trim() || "New hire"}</strong>
                {" "}joins {dept.name} as {role}.
                <br /><br />
                <strong>How they work:</strong>
                {runtimeOfferCopy({ executorUri, department: dept })}
                <br /><br />
                <strong>First work:</strong>{" "}
                {firstWorkOfferCopy({ cliLinked, repo, executorUri, departmentId: dept.id })}
                <br /><br />
                <strong>Authority:</strong>{" "}
                {social
                  ? socialAuthorityCopy()
                  : asLead
                    ? `Lead of ${dept.name} — owns department outcomes.`
                    : "Specialist — owns assigned work; not the department outcome owner."}
              </div>
              {/* A failed hire used to leave this dialog open saying nothing.
                * `handleHire`'s catch set a toast and never closed the panel,
                * and `finally` re-enabled the button — so the founder clicked
                * the one button that mattered, watched nothing happen, and had
                * no way to learn why. The failure belongs where the action was
                * taken. */}
              {/* A timeout is not a refusal: the plane may have written the
                * employee before the request was stopped. "Not hired" there
                * invited a second click and a second person. */}
              {error && (
                <p className="hire-error" role="alert">
                  <strong>{outcomeUnknown ? "Not known whether hired" : "Not hired"}</strong>
                  {" — "}
                  {error}
                  {outcomeUnknown
                    ? " Close this and look in Employees before hiring again — a second Hire could add a second person."
                    : null}
                </p>
              )}
              <div className="hire-actions">
                <button type="button" className="btn" onClick={() => setStep(2)} disabled={busy}>Back</button>
                <button
                  type="button"
                  className="btn btn-gold"
                  disabled={busy || Boolean(blockedLive) || outcomeUnknown}
                  onClick={() => {
                    const goal = mission.trim() || `Own ${dept.name} mission`;
                    // Social carries no repository — §2 does not gate the hire
                    // on one, and sending an empty string would fail the
                    // owner/name check for nothing.
                    const repoTrim = social ? "" : repo.trim();
                    const rawExecutor = executorForDept(dept.id);
                    if (BLOCKED_LIVE_EXECUTORS.has(rawExecutor)) {
                      // Was a bare `return`: the button did nothing, said
                      // nothing, and stayed enabled. A refusal the founder
                      // cannot see is indistinguishable from a broken button.
                      onBlocked?.(blockedExecutorHonesty(rawExecutor)
                        || "That tool is not available as a live runtime yet.");
                      return;
                    }
                    const executor_uri = rawExecutor;
                    onHired({
                      display_name: name.trim() || "New hire",
                      role_title: role,
                      department_id: dept.id,
                      primary_mission_goal: goal,
                      // Social is the lead by construction; the edge enforces
                      // the same rule, so a stale client cannot make a Social
                      // department with no outcome owner.
                      outcome_owner: social ? true : asLead,
                      ...(executor_uri ? { executor_uri } : {}),
                      ...(repoTrim ? { repo: repoTrim } : {}),
                      code_context: {
                        digest: "hire-client",
                        lines: [
                          `- Primary mission — ${goal.slice(0, 200)}`,
                          `- Role — ${name.trim() || "New hire"} · ${role}`,
                          `- Department — ${dept.id}`,
                          ...(asLead ? [`- Lead — owns ${dept.id} outcomes`] : []),
                          ...(executor_uri ? [`- Executor — ${executor_uri}`] : []),
                          ...(repoTrim ? [`- Repository — ${repoTrim}`] : []),
                        ],
                        shown: (repoTrim ? 1 : 0) + (executor_uri ? 1 : 0) + (asLead ? 1 : 0) + 3,
                        node_count: (repoTrim ? 1 : 0) + (executor_uri ? 1 : 0) + (asLead ? 1 : 0) + 3,
                      },
                    });
                  }}
                >
                  {busy
                    ? "Hiring…"
                    : social
                      ? `Hire ${SOCIAL_ROLE_TITLE} →`
                      : "Hire"}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
