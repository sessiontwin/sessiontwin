import { Link, useNavigate } from "react-router-dom";
import { useCallback, useEffect, useMemo, useState } from "react";
import { bindSessionUser, getWorkspaceId, requireAuth } from "../lib/session.js";
import { invoke } from "../lib/api.js";
import { createObjective, createSchedule, fetchCompanyMap, hireAgent, startMachineMission } from "../lib/os-api.js";
import {
  recommendFormationOrg,
  approvedHires,
} from "../lib/formation-recommend.js";
import { AgentCharacter } from "../components/AgentCharacter.jsx";
import FixtureDisclosureBanner from "../components/FixtureDisclosureBanner.jsx";
import { NOT_STAFFED, UNKNOWN } from "../lib/honest-display.js";
import { hireFirstWorkStart, resolveHireFirstWork } from "../lib/brain-judgment.js";
import { companyMacState } from "../lib/company-mac-state.js";
import "../styles/shell.css";
import "../styles/app.css";
import "../styles/characters.css";
import "../styles/formation.css";
import "../styles/onboarding.css";

const STEPS = [
  ["direction", "Objective"],
  ["recommend", "Hire (optional)"],
  ["activate", "Activate"],
  ["done", "Company OS"],
];

/**
 * The five connection chips — three states, because there are three answers.
 *
 * They used to read raw Booleans straight off `health?.workspace || {}`, so an
 * ABSENT or FAILED health response rendered five confident grey "off" chips
 * telling the founder that CLI, GitHub and Gmail are not connected — when the
 * truth was that nobody had asked. §38: "not connected" is a MEASUREMENT, and
 * an unmeasured slot is UNKNOWN.
 *
 * `company-mac-state.js` already owns exactly this distinction: companyMacState()
 * returns `id: "unknown"` with the detail "This Mac has not been measured."
 * whenever there is no workspace payload to read. The strip routes through it
 * rather than growing a second vocabulary beside it.
 *
 * @param {object|null|undefined} health — the `connection_health` response
 * @returns {{ id: string, label: string, state: "on"|"off"|"unknown",
 *             ok: boolean|null, text: string, title: string|null }[]}
 */
export function healthStrip(health) {
  const mac = companyMacState(health);
  const unmeasured = mac.id === "unknown";
  const w = (health && typeof health.workspace === "object" && health.workspace)
    ? health.workspace
    : (health || {});
  const chip = (id, label, measured) => (unmeasured
    ? {
      id, label, state: "unknown", ok: null, text: `${label} · ${UNKNOWN}`, title: mac.detail,
    }
    : {
      id,
      label,
      state: measured ? "on" : "off",
      ok: Boolean(measured),
      text: label,
      title: null,
    });
  return [
    chip("cli", "CLI", w.cli_linked),
    chip("watch", "Machine online", w.worker_online),
    chip("github", "GitHub", w.github_connected),
    chip("repos", "Repos", Number(w.repos_registered || 0) > 0),
    chip("gmail", "Gmail", w.gmail_connected),
  ];
}

/**
 * §38: a `connection_health` call that FAILED is FAILED.
 *
 * `list_repos` and `os` each carried `.catch(() => null)`; `connection_health`
 * did not. One health failure therefore rejected the whole `Promise.all`, the
 * outer bare redirect-comment catch swallowed the rejection, `health` stayed
 * null, the proposal effect early-returned on `if (!health) return;`, and the
 * founder was left on a Formation page with no proposals AND no error — a screen
 * that says nothing is wrong while nothing works.
 *
 * The failure now becomes a WORD the founder reads. What it must NOT become is
 * `health = { workspace: {} }`: papering the failure over with a measurable-
 * looking empty payload is how five "not connected" chips get rendered for a
 * question nobody answered, which is the gap above, not the fix for this one.
 *
 * @param {PromiseSettledResult<any>|null|undefined} settled
 * @returns {{ health: object|null, error: string }}
 */
export function healthFromSettled(settled) {
  if (settled?.status === "fulfilled") {
    const value = settled.value;
    if (value && typeof value === "object" && value.error) {
      return { health: null, error: String(value.error) };
    }
    if (value == null) {
      return { health: null, error: "The connection check returned nothing" };
    }
    return { health: value, error: "" };
  }
  const reason = settled?.reason;
  return {
    health: null,
    error: reason?.message || String(reason || "The connection check failed"),
  };
}

/** Tolerant reads — repos and the OS snapshot were already allowed to be absent. */
export function settledValue(settled) {
  return settled?.status === "fulfilled" ? (settled.value ?? null) : null;
}

/**
 * The roster is NOT tolerant. A rejected `os` read, or an answer that carries
 * no `agents` (the plane omits the key when its agents read fails), used to
 * become `[]` — a company with nobody in it — and the recommender re-proposed
 * the engineer the user already has, approved by default. Unread is `null`, with a
 * sentence; a measured empty roster stays `[]`.
 *
 * @param {PromiseSettledResult<any>|null|undefined} settled
 * @returns {{ agents: object[]|null, error: string }}
 */
export function rosterFromSettled(settled) {
  if (settled?.status !== "fulfilled") {
    const reason = settled?.reason;
    return { agents: null, error: reason?.message || String(reason || "the team read failed") };
  }
  const value = settled.value;
  const team = Array.isArray(value?.agents)
    ? value.agents
    : (Array.isArray(value?.team?.agents) ? value.team.agents : null);
  if (!team) {
    return { agents: null, error: value?.error ? String(value.error) : "the answer carried no team" };
  }
  return { agents: team, error: "" };
}

/**
 * `requireAuth()` signals a redirect by THROWING ("redirecting to sign in").
 * That one throw may be swallowed; every other throw is a real failure the
 * founder has to see, which is why the outer catch is no longer bare.
 */
export function isRedirectSignal(ex) {
  return /^redirecting to /.test(String(ex?.message || ex || ""));
}

export default function Formation() {
  const navigate = useNavigate();
  const [client, setClient] = useState(null);
  const [workspaceId, setWsId] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState("");
  const [repos, setRepos] = useState([]);
  const [agents, setAgents] = useState([]);
  const [rosterError, setRosterError] = useState("");
  const [step, setStep] = useState("direction");
  const [proposals, setProposals] = useState([]);
  const [headline, setHeadline] = useState("");
  const [lead, setLead] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState([]);
  const [showEvidence, setShowEvidence] = useState(() => new Set());
  const [objectiveStatement, setObjectiveStatement] = useState("");
  const [objectiveTarget, setObjectiveTarget] = useState("");
  const [objectiveNote, setObjectiveNote] = useState("");
  const [objectiveRecorded, setObjectiveRecorded] = useState(false);

  const refresh = useCallback(async (c, wsId) => {
    // allSettled, not all: one failing call must not delete the other two, and
    // a failing connection_health must not vanish into the outer catch (§38).
    const [hRes, repoRes, osRes] = await Promise.allSettled([
      invoke(c, "workspace", { action: "connection_health", workspace_id: wsId }),
      invoke(c, "workspace", { action: "list_repos", workspace_id: wsId }),
      invoke(c, "workspace", { action: "os", workspace_id: wsId, window_hours: 24 }),
    ]);
    const { health: h, error: healthErr } = healthFromSettled(hRes);
    setHealth(h);
    setHealthError(healthErr);
    const repoData = settledValue(repoRes);
    const list = repoData?.repositories || repoData?.repos || [];
    setRepos(Array.isArray(list) ? list : []);
    const { agents: team, error: rosterErr } = rosterFromSettled(osRes);
    setAgents(team);
    setRosterError(rosterErr);
    return { health: h, healthError: healthErr, repos: list, agents: team };
  }, []);

  useEffect(() => {
    document.title = "Company formation — sessiontwin";
    let cancelled = false;
    (async () => {
      try {
        const auth = await requireAuth("/formation");
        if (cancelled) return;
        bindSessionUser(auth.me?.email);
        setClient(auth.client);
        let wsId = getWorkspaceId();
        if (!wsId) {
          const list = await invoke(auth.client, "workspace", { action: "list" });
          wsId = list?.workspaces?.[0]?.id;
        }
        if (!wsId) {
          navigate("/onboarding", { replace: true });
          return;
        }
        setWsId(wsId);
        const wsRes = await invoke(auth.client, "workspace", { action: "get", workspace_id: wsId });
        if (!cancelled) setWorkspaceName(wsRes?.workspace?.name || "your company");
        await refresh(auth.client, wsId);
      } catch (ex) {
        // Only requireAuth's redirect throw may be swallowed. Anything else is a
        // FAILURE the founder reads — a silent catch is how Formation rendered
        // with no proposals and no explanation (§38).
        if (cancelled || isRedirectSignal(ex)) return;
        setHealthError(ex?.message || String(ex || "Formation could not load"));
      }
    })();
    return () => { cancelled = true; };
  }, [navigate, refresh]);

  /* Stage 4: the stored scan map, when one exists. Its own effect because the
   * recompute below is synchronous. Best-effort — a missing or unreadable map
   * is null, and the recommendation falls back to the connector-keyed
   * proposals exactly as before. */
  const [companyMap, setCompanyMap] = useState(null);
  useEffect(() => {
    let cancelled = false;
    const repoName = repos[0]?.full_name || repos[0]?.name || null;
    if (!client || !workspaceId || !repoName) { setCompanyMap(null); return undefined; }
    (async () => {
      const mapRes = await fetchCompanyMap(client, workspaceId, repoName).catch(() => null);
      if (cancelled) return;
      setCompanyMap(mapRes?.map_loaded && mapRes.map ? mapRes.map : null);
    })();
    return () => { cancelled = true; };
  }, [client, workspaceId, repos]);

  useEffect(() => {
    if (!health) return;
    const defaultRepo = repos[0]?.full_name || repos[0]?.name || null;
    const first = repos[0] || null;
    // Unread roster: the proposals still show, but none is approved by default
    // — any one of them may be someone the user already has.
    const unread = agents === null;
    const rec = recommendFormationOrg(health, agents || [], {
      companyName: workspaceName,
      defaultRepo,
      companyMap,
      repoUnderstanding: first
        ? {
          language: first.language || null,
          framework: first.framework || null,
          package_manager: first.package_manager || null,
          has_tests: first.has_tests ?? null,
          code_context: first.understanding?.code_context || null,
          understanding: first.understanding || null,
        }
        : null,
    });
    setHeadline(rec.headline);
    setLead(rec.lead);
    const recProposals = unread ? rec.proposals.map((p) => ({ ...p, approved: false })) : rec.proposals;
    setProposals((prev) => {
      if (!prev.length) return recProposals;
      const byId = new Map(prev.map((p) => [p.id, p]));
      return recProposals.map((p) => {
        const old = byId.get(p.id);
        if (!old || p.already_hired) return p;
        /* Hired from this page a moment ago: a roster read that has not caught
         * up (or failed) must not turn them back into a proposal — that is the
         * state the retry re-sent their hire from (audit F170). */
        if (old.hired_here) return { ...p, already_hired: true, hired_here: true, approved: false };
        return {
          ...p,
          approved: unread ? false : old.approved,
          outcome_owner: typeof old.outcome_owner === "boolean" ? old.outcome_owner : p.outcome_owner,
        };
      });
    });
  }, [health, agents, repos, workspaceName, companyMap]);

  const phaseIndex = Math.max(0, STEPS.findIndex((s) => s[0] === step));
  const strip = healthStrip(health);

  function retryHealth() {
    if (!client || !workspaceId || busy) return;
    setHealthError("");
    refresh(client, workspaceId);
  }

  function toggleApprove(id) {
    setProposals((prev) => prev.map((p) => {
      if (p.id !== id || p.already_hired || p.product_blocked) return p;
      return { ...p, approved: !p.approved };
    }));
  }

  function toggleLead(id) {
    setProposals((prev) => prev.map((p) => {
      if (p.id !== id || p.already_hired || p.product_blocked) return p;
      return { ...p, outcome_owner: !p.outcome_owner };
    }));
  }

  function toggleEvidence(id) {
    setShowEvidence((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function runActivate() {
    if (!client || !workspaceId || busy) return;
    if (agents === null) {
      setErr("Your team could not be read, so nobody was hired — any of these may be someone you already have. Retry first.");
      return;
    }
    setBusy(true);
    setErr("");
    setStep("activate");
    const lines = [];
    const push = (t) => {
      lines.push(t);
      setLog([...lines]);
    };
    try {
      const hires = approvedHires(proposals);
      if (!hires.length) {
        push("No new hires — departments stay Not staffed.");
      }
      for (const hire of hires) {
        push(`Hiring ${hire.display_name} · ${hire.role_title}…`);
        const res = await hireAgent(client, workspaceId, hire);
        if (res?.error) throw new Error(res.error);
        const agent = res?.agent || res;
        /* HIRED THE MOMENT THE PLANE SAYS SO, not at the end of the loop
         * (audit F170). A later hire refused — the free plan's 402 is the
         * usual one — used to leave this one approved and "· proposal", and
         * the retry sent it again. */
        setProposals((prev) => prev.map((p) => (p.hire_request_id === hire.hire_request_id
          ? { ...p, already_hired: true, hired_here: true, approved: false }
          : p)));
        push(`Recorded ${hire.display_name} as a hire request — not working until a mission claims`);
        /* WHAT THE EMPLOYEE ARRIVED CARRYING, when the server said.
         *
         * `hire_agent` grants the department's bundle and reports it as
         * `skills_granted` / `skills_failed`. Until a founder can read those two
         * numbers, a hire that carried a whole legal standard and a hire that
         * carried nothing look identical on this screen — and the missing skills
         * are the ones the employee will be blamed for not using.
         *
         * NULL IS NOT ZERO and this branch is where that matters most: a hire
         * with no template in the catalogue reports `null`, meaning nobody
         * looked, and this says NOTHING rather than "0 skills" — which would be
         * a measurement nobody took (§38, honest-display: absent is not empty).
         * An older server that predates the field also sends nothing, and is
         * silent here for the same reason rather than being reported as empty. */
        if (typeof res?.skills_granted === "number") {
          push(`· Carrying ${res.skills_granted} skill${res.skills_granted === 1 ? "" : "s"} from the ${hire.department_id} template`);
        }
        /* NAMED, NEVER COUNTED. "2 skills failed" tells their something went wrong
         * and not which instruction is missing from the employee's disk. */
        for (const failed of (Array.isArray(res?.skills_failed) ? res.skills_failed : [])) {
          push(`· Not carried — ${failed}`);
        }
        if (hire.schedule && agent?.id) {
          /* Born with its first standing instruction (Stage 4 ↔ Stage 2).
           * Best-effort and said either way — a hire without its schedule is
           * a hire, not a failure. */
          const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
          const schedRes = await createSchedule(client, workspaceId, {
            ...hire.schedule,
            timezone,
            agent_id: agent.id,
            ...(hire.repo ? { repo: hire.repo } : {}),
          }).catch((ex) => ({ error: ex?.message || String(ex) }));
          if (schedRes?.error) push(`· Standing instruction not set: ${schedRes.error}`);
          else push(`· Standing instruction set — ${schedRes?.schedule?.label || "scheduled"}`);
        }
        /* hire_agent queues the first work itself when the Mac is online and
         * answers `first_work.mission_id`; starting it again here made a second
         * running mission and reserved a second run for the same hire. */
        const firstWork = resolveHireFirstWork({
          executorUri: hire.executor_uri,
          connectionHealth: health,
          serverFirstWork: res?.first_work,
        });
        if (
          String(hire.executor_uri || "").startsWith("cli://")
          && hire.primary_mission_goal
        ) {
          if (firstWork.action === "queued") {
            push("· First mission queued — this machine is online");
          } else if (firstWork.action === "enqueue") {
            try {
              const missionRes = await startMachineMission(client, workspaceId, hireFirstWorkStart({
                agentId: agent?.id,
                goal: hire.primary_mission_goal,
                repo: hire.repo || null,
                executorUri: hire.executor_uri,
              }));
              if (missionRes?.error) push(`· Mission not queued: ${missionRes.error}`);
              else push("· First mission queued — this machine is online");
            } catch (ex) {
              push(`· Mission not queued: ${ex.message}`);
            }
          } else {
            push(firstWork.reason === "worker_offline"
              ? "· This machine is offline — open Connections to bring it online before first work runs"
              : "· Machine not linked — open Connections before first work can run");
          }
        }
      }
      push("Hire requests recorded. Empty departments stay Not staffed.");
      await refresh(client, workspaceId);
      setStep(objectiveRecorded ? "done" : "direction");
    } catch (ex) {
      setErr(ex.message || String(ex));
      push(`Failed: ${ex.message || ex}`);
      /* Re-measure who is hired on the failure path too: a hire whose answer
       * was lost (a timeout after the row was written) is only learned from
       * the roster, and without this read the retry re-sent it (audit F170). */
      await refresh(client, workspaceId).catch(() => null);
    } finally {
      setBusy(false);
    }
  }

  async function submitDirection(e) {
    e.preventDefault();
    if (!client || !workspaceId || busy) return;
    const statement = objectiveStatement.trim();
    if (!statement) {
      setErr("State what the company should achieve.");
      return;
    }
    setBusy(true);
    setErr("");
    setObjectiveNote("");
    try {
      const res = await createObjective(client, workspaceId, {
        statement,
        target: objectiveTarget.trim() || undefined,
      });
      if (res?.error) throw new Error(res.error);
      setObjectiveRecorded(true);
      /* The plane's own `next` is the sentence. The Mac clause is added only
       * when the Mac was MEASURED offline — a failed connection_health is not
       * an offline Mac — and the objective waits; it is open, not blocked. */
      const next = res?.next || "Objective recorded. The company plans it next — nothing has run yet.";
      const macMeasured = companyMacState(health).id !== "unknown";
      setObjectiveNote(
        macMeasured && !health?.workspace?.worker_online
          ? `${next} This machine is not online — the objective waits for it; nothing is queued.`
          : next,
      );
      setStep("done");
    } catch (ex) {
      setErr(ex.message || String(ex));
    } finally {
      setBusy(false);
    }
  }

  function skipDirection() {
    setObjectiveNote("No objective stated yet — Skip is not Continue. Company OS will wait.");
    setStep("done");
  }

  const approvedCount = useMemo(
    () => proposals.filter((p) => p.approved && !p.already_hired && !p.product_blocked).length,
    [proposals],
  );

  return (
    <div className="formation">
      <FixtureDisclosureBanner surface="/formation" />
      <header className="formation-top">
        <div className="formation-brand-row">
          <Link className="brand" to="/os">sessiontwin</Link>
        </div>
        <div className="formation-phase">
          <span>{STEPS[phaseIndex]?.[1] || ""}</span>
          <div className="formation-bar">
            <i style={{ width: `${Math.max(8, (phaseIndex / (STEPS.length - 1)) * 100)}%` }} />
          </div>
        </div>
      </header>

      <main className="formation-main">
        {healthError && (
          <div className="formation-load-error" role="alert" data-health-failed="true">
            <strong>Connections could not be measured — FAILED</strong>
            <p className="detail">{healthError}</p>
            <p className="detail">
              Nothing on this page is a measurement of your machine. Every chip
              below reads {UNKNOWN}, and recommendations cannot be built until
              this call answers.
            </p>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={retryHealth}>
              Retry
            </button>
          </div>
        )}
        {rosterError && (
          <div className="formation-load-error" role="alert" data-roster-failed="true">
            <strong>Your team could not be read — {UNKNOWN}</strong>
            <p className="detail">{rosterError}</p>
            <p className="detail">
              A proposal below may be someone you already have, so none is
              approved and nobody can be hired until this read answers.
            </p>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={retryHealth}>
              Retry
            </button>
          </div>
        )}
        {step === "recommend" && (
          <section className="formation-view">
            <p className="kicker">Proposed hires</p>
            <h1>{headline || `Recommended roles for ${workspaceName || "your company"} — proposals, not a live org.`}</h1>
            <p className="lead">
              {lead || `${NOT_STAFFED} until you hire. Approve a role before it exists.`}
            </p>

            <div className="formation-strip" aria-label="Connection status">
              {strip.map((s) => (
                <span
                  key={s.id}
                  className={`formation-chip ${s.state}`}
                  data-state={s.state}
                  title={s.title || undefined}
                >
                  <i />{s.text}
                </span>
              ))}
              <Link className="formation-chip-link" to="/onboarding/setup">Setup</Link>
            </div>

            <div className="formation-legend">
              <span className="run"><i /> Can run today</span>
              <span className="block"><i /> Blocked in product</span>
              <span className="off"><i /> Not connected</span>
              {strip.some((s) => s.state === "unknown") && (
                <span className="unknown"><i /> {UNKNOWN} — nobody has measured this machine</span>
              )}
            </div>

            <div className="rec-list">
              {proposals.map((p) => (
                <article
                  key={p.id}
                  className={`rec-row ${p.approved ? "" : "off"}`}
                >
                  <div className="rec-face">
                    <AgentCharacter
                      agent={{
                        id: p.display_name.toLowerCase(),
                        name: p.display_name,
                        activity: "idle",
                        glow: "idle",
                      }}
                      size="md"
                      showLabel={false}
                    />
                  </div>
                  <div className="rec-body">
                    <div className="rec-top">
                      <div>
                        <div className="name">
                          {p.display_name}
                          {p.already_hired
                            ? <span className="hired-tag"> · hired</span>
                            : <span className="hired-tag"> · proposal</span>}
                        </div>
                        <div className="role">
                          {p.already_hired
                            ? `${p.role_title} · ${p.department_name}`
                            : `${p.role_title} · ${NOT_STAFFED}`}
                          {p.already_hired && p.outcome_owner ? " · Lead" : p.already_hired ? " · Specialist" : " · proposal"}
                        </div>
                      </div>
                      <span className={`tag ${p.run_status}`}>{p.run_label}</span>
                    </div>
                    <p className="mission">{p.primary_mission_goal}</p>
                    <div className="foot">
                      <span>Runs on · {p.env_label}</span>
                      <span>Using · {p.tool}</span>
                    </div>
                    <p className="why">{p.why}</p>
                    {showEvidence.has(p.id) && <p className="evidence">{p.evidence}</p>}
                    <div className="card-actions">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggleEvidence(p.id)}>
                        {showEvidence.has(p.id) ? "Hide evidence" : "Evidence"}
                      </button>
                      {!p.product_blocked && !p.already_hired && (
                        <>
                          <button
                            type="button"
                            className={`btn btn-sm ${p.outcome_owner ? "btn-line" : "btn-ghost"}`}
                            onClick={() => toggleLead(p.id)}
                          >
                            {p.outcome_owner ? "Lead" : "Make lead"}
                          </button>
                          <button
                            type="button"
                            className={`btn btn-sm ${p.approved ? "btn-line" : "btn-primary"}`}
                            onClick={() => toggleApprove(p.id)}
                          >
                            {p.approved ? "Remove" : "Approve"}
                          </button>
                        </>
                      )}
                      {p.product_blocked && <span className="hint">Unavailable in product</span>}
                    </div>
                  </div>
                </article>
              ))}
              {!proposals.length && (
                <div className="rec-empty">
                  {healthError
                    ? `Your connections could not be checked just now, so this list is ${UNKNOWN}, not empty. Retry above.`
                    : health
                      ? NOT_STAFFED
                      : "Loading recommendations…"}
                </div>
              )}
            </div>

            <div className="formation-actions">
              <Link className="btn" to="/os?view=objectives">First Objective</Link>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !health || agents === null}
                onClick={runActivate}
              >
                {approvedCount
                  ? `Hire ${approvedCount} · then Objective`
                  : "Skip hires — departments stay Not staffed"}
              </button>
            </div>
          </section>
        )}

        {step === "activate" && (
          <section className="formation-view">
            <p className="kicker">Activate</p>
            <h1>Hiring…</h1>
            <p className="lead">
              Persistent Agents only. Activity appears when missions run.
            </p>
            <div className="activate-log">
              {(log.length ? log : ["Starting…"]).map((line, i) => (
                <div key={`${i}-${line}`} className="activate-line">{line}</div>
              ))}
            </div>
            {err && <p className="err">{err}</p>}
            <div className="formation-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => setStep("recommend")}>
                Back
              </button>
            </div>
          </section>
        )}

        {step === "direction" && (
          <section className="formation-view">
            <p className="kicker">Objective</p>
            <h1>What should the company achieve?</h1>
            <p className="lead">
              You set one objective — not an org chart.
              {" "}Departments stay {NOT_STAFFED} until you hire someone into them.
              {" "}The company plans your objective next, or, if no machine is online, tells you it is waiting for one.
            </p>
            <form className="onboard-form" onSubmit={submitDirection}>
              <div className="field">
                <label htmlFor="formation-objective">Objective</label>
                <input
                  id="formation-objective"
                  required
                  autoFocus
                  value={objectiveStatement}
                  placeholder="Ship a trustworthy billing fix"
                  onChange={(ev) => setObjectiveStatement(ev.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="formation-target">Done looks like (optional)</label>
                <input
                  id="formation-target"
                  value={objectiveTarget}
                  placeholder="Tests pass on a clean checkout"
                  onChange={(ev) => setObjectiveTarget(ev.target.value)}
                />
              </div>
              {err && <p className="err">{err}</p>}
              <div className="formation-actions">
                <button type="button" className="btn" disabled={busy} onClick={skipDirection}>
                  Skip for now (nothing starts)
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !objectiveStatement.trim()}
                >
                  {busy ? "Recording…" : "Record objective"}
                </button>
              </div>
            </form>
            <div className="formation-actions">
              <button type="button" className="btn" onClick={() => setStep("recommend")}>
                Hire later (optional)
              </button>
            </div>
          </section>
        )}

        {step === "done" && (
          <section className="formation-view">
            <p className="kicker">Company OS</p>
            <h1>
              {objectiveRecorded ? "Objective recorded." : "No objective stated yet."}
            </h1>
            <p className="lead">
              {objectiveNote
                || "Next sentence is the Objective — departments stay Not staffed until hired."}
            </p>
            <div className="activate-log">
              {(log.length ? log : ["No hire log. Departments stay Not staffed."]).map((line, i) => (
                <div key={`${i}-${line}`} className="activate-line">{line}</div>
              ))}
            </div>
            <div className="formation-actions">
              <button
                type="button"
                className="btn"
                onClick={() => setStep("recommend")}
              >
                Hire later (optional)
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => navigate("/os?view=objectives")}
              >
                Open first Objective
              </button>
            </div>
          </section>
        )}
      </main>

      <footer className="formation-foot">
        Proposals from connections · {NOT_STAFFED} until hired · a person, the machine they work on and the tool they use are three different things
      </footer>
    </div>
  );
}
