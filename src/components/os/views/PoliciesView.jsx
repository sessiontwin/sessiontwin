import { useState } from "react";
import { POLICY_KINDS, POLICY_KIND_NAMES } from "../../../../base44/shared/policy.js";
import { DEPARTMENT_REGISTRY } from "../../../lib/departments.js";
import { memoryFromSnapshot } from "./MemoryView.jsx";

/**
 * Founder-written Policy rows. Missing collection → Unknown, not an empty rulebook.
 * Loaded `[]` is a fact: the user has written no rules — unless the plane says the
 * list was cut (`truncated`), when no rule in it is not no rule at all (audit F243).
 */
export function writtenPolicies(policies, truncated = false) {
  if (!Array.isArray(policies)) {
    return {
      loaded: false,
      state: "unknown",
      rules: null,
      retired: null,
      emptyLine: "Unknown. The policy collection was not loaded — not an empty rulebook.",
    };
  }
  const rules = policies.filter((p) => p.status !== "retired");
  const retired = policies.filter((p) => p.status === "retired");
  if (truncated && rules.length === 0) {
    return {
      loaded: true,
      state: "unknown",
      rules,
      retired,
      emptyLine: "Unknown. The policy list was cut before every rule was read — not an empty rulebook.",
    };
  }
  return {
    loaded: true,
    state: rules.length === 0 ? "empty" : "ready",
    rules,
    retired,
    emptyLine: "No policies. You have written no rules — the company asks you about everything its own law already requires, and nothing more.",
  };
}

export function learnedPrecedents(memory) {
  if (!Array.isArray(memory)) {
    return {
      loaded: false,
      state: "unknown",
      rows: null,
      emptyLine: "Unknown. The memory collection was not loaded — not an empty library of precedents.",
    };
  }
  /* A memory row says what it is in `type`. The producers write precedents as
   * "Precedent" (Edge, os-brief-edge.ts `organizationMemory`, titled with the
   * question the user was asked) and "Policy learned" / "Precedent forming" (base44,
   * os-brief.js `buildOrganizationMemory`). A keyword regex over the title read
   * "Nothing yet" over three of those and badged an "Outcome verified" row
   * that happened to say "deploy". The "Organization" fold row is a count of
   * decisions, not a fourth precedent. Only a row with no type at all is read
   * by its words, and only by the words that name a precedent. */
  const PRECEDENT_TYPES = ["Precedent", "Precedent forming", "Policy learned"];
  const rows = memory.filter((m) => {
    if (!m || typeof m !== "object") return false;
    if (typeof m.type === "string" && m.type.trim()) return PRECEDENT_TYPES.includes(m.type);
    return /policy|precedent|auto-?approv/i.test(`${m.title} ${m.desc || m.description || ""}`);
  });
  return {
    loaded: true,
    state: rows.length === 0 ? "empty" : "ready",
    rows,
    emptyLine: "Nothing yet. As you approve and refuse work, precedents will appear here.",
  };
}

/**
 * POLICIES — §7's fourth item, and until now the one with no way in.
 *
 * What this screen used to be: a regex over `snapshot.memory` for the words
 * "policy" and "precedent", rendering the matches under the subtitle "Rules
 * learned from your decisions in Runtime. Nothing here is invented." The
 * sentence was true and the screen was not a policy surface — it showed the
 * same rows as Memory, and nothing on it bound anything.
 *
 * Now there are two sections and they are labelled as what they are:
 *
 *   YOUR RULES     — real Policy rows the founder wrote. The Super Agent reads
 *                    these before it delegates.
 *   WHAT THE COMPANY HAS LEARNED — the precedents from memory, kept because
 *                    they are real, and explicitly NOT rules. A precedent is
 *                    something the company noticed; a policy is something the user
 *                    decided.
 *
 * Every rule the user can write makes the company ask MORE (see shared/policy.js for
 * why a permission policy is deliberately absent). The form says so, above the
 * button, so nobody expects this screen to buy them autonomy.
 */
export default function PoliciesView({ policies, memory, snapshot, onCreatePolicy, onRetirePolicy, busy }) {
  const written = writtenPolicies(policies, snapshot?.data_limits?.policies_truncated === true);
  const rules = written.rules;
  const retired = written.retired;
  const collection = snapshot && memory === undefined
    ? memoryFromSnapshot(snapshot)
    : memory;
  const learned = learnedPrecedents(collection);

  const [kind, setKind] = useState("");
  const [params, setParams] = useState({});
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const spec = POLICY_KINDS[kind] || null;
  const setParam = (key, value) => setParams((p) => ({ ...p, [key]: value }));

  const submit = async (e) => {
    e.preventDefault();
    if (!kind || busy) return;
    setError("");
    const res = await onCreatePolicy({ kind, params, note: note.trim() });
    if (res?.error) { setError(res.error); return; }
    setKind("");
    setParams({});
    setNote("");
  };

  return (
    <div className="policies-page">
      <p className="page-kicker">Setup · Policies</p>
      <h1 className="page-title">What it may not.</h1>
      {/* Name the two scopes, because they are the only two. On the Edge
        * plane every door that inserts a mission asks their rules first
        * (supabase/functions/workspace/index.ts, `policyGateForStart`:
        * start_machine_mission, founder_instruct, start_fleet_mission, a
        * hire's first work, start_repo_scan, schedules_due) and a lead's
        * delegation asks them in `advance`. Until 2026-09-29 this comment
        * named the base44 call site and only `advance` read a rule on Edge —
        * supabase/test/a-policy-binds-every-start-of-work.test.mjs holds the
        * sentence below to the plane that ships.
        * Other chat actions, case replies and social posts never pass through it.
        * "Rules the office has to obey" claimed a governance this screen
        * cannot deliver — an overclaim is a fiction even when it flatters the
        * product (§38). */}
      <p className="page-sub">
        Rules you write bind every start of work and every delegation by a lead — a matching
        start is held, not Memory notes.
        Every rule here can make the company ask you more often. None can make it
        ask less. A rule that answers while you sleep manufactures consent.
      </p>

      <form className="panel panel-pad section" onSubmit={submit}>
        <div className="field">
          <label htmlFor="policy-kind">Write a rule</label>
          <select
            id="policy-kind"
            value={kind}
            onChange={(e) => { setKind(e.target.value); setParams({}); setError(""); }}
          >
            <option value="">Choose a rule…</option>
            {POLICY_KIND_NAMES.map((k) => (
              <option key={k} value={k}>{POLICY_KINDS[k].label}</option>
            ))}
          </select>
          {spec && <p className="brief-hint" style={{ margin: "6px 0 0" }}>{spec.why}</p>}
        </div>

        {spec?.needs.includes("department_id") && (
          <div className="field">
            <label htmlFor="policy-department">Which department</label>
            <select
              id="policy-department"
              value={params.department_id || ""}
              onChange={(e) => setParam("department_id", e.target.value)}
            >
              <option value="">Choose…</option>
              {DEPARTMENT_REGISTRY.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
        )}

        {spec?.needs.includes("repo") && (
          <div className="field">
            <label htmlFor="policy-repo">Which repository</label>
            <input
              id="policy-repo"
              type="text"
              value={params.repo || ""}
              placeholder="acme/api"
              onChange={(e) => setParam("repo", e.target.value)}
            />
          </div>
        )}

        {spec?.needs.includes("max_attempts") && (
          <div className="field">
            <label htmlFor="policy-attempts">After how many attempts</label>
            <input
              id="policy-attempts"
              type="number"
              min="1"
              max="20"
              value={params.max_attempts || ""}
              onChange={(e) => setParam("max_attempts", e.target.value)}
            />
          </div>
        )}

        {spec && (
          <div className="field">
            <label htmlFor="policy-note">Why (optional)</label>
            <input
              id="policy-note"
              type="text"
              value={note}
              placeholder="Production deploys have burned us twice."
              onChange={(e) => setNote(e.target.value)}
            />
            <p className="brief-hint" style={{ margin: "6px 0 0" }}>
              Shown to you when the rule fires — a token is not a reason.
            </p>
          </div>
        )}

        {error && <p className="brief-hint" role="alert" style={{ margin: "0 0 10px" }}>{error}</p>}

        <button type="submit" className="btn btn-primary" disabled={!kind || busy}>
          {busy ? "Writing…" : "Write this rule"}
        </button>
      </form>

      <p className="page-kicker">Your rules</p>
      <div className="panel section">
        {!written.loaded || !rules || rules.length === 0 ? (
          <div className="panel-pad">
            <p style={{ margin: 0, color: "var(--muted)" }} data-policies-state={written.state}>
              {written.emptyLine}
            </p>
          </div>
        ) : rules.map((p) => (
          <div className="mem-row" key={p.id}>
            <div>
              <h3>{p.description}</h3>
              <p>
                {p.note ? `${p.note} · ` : ""}
                {p.created_by ? `Written by ${p.created_by}` : "Written by you"}
                {p.created_date ? ` · ${new Date(p.created_date).toLocaleDateString()}` : ""}
              </p>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => onRetirePolicy(p.id)} disabled={busy}>
              Retire
            </button>
          </div>
        ))}
      </div>

      {written.loaded && retired && retired.length > 0 && (
        <>
          <p className="page-kicker">No longer enforced</p>
          <div className="panel section">
            {retired.map((p) => (
              <div className="mem-row" key={p.id}>
                <div>
                  <h3>{p.description}</h3>
                  <p>Retired{p.retired_at ? ` on ${new Date(p.retired_at).toLocaleDateString()}` : ""}</p>
                </div>
                <span className="pill">Retired</span>
              </div>
            ))}
          </div>
        </>
      )}

      {/* Kept, and kept SEPARATE. These are real, and they are not rules: a
          precedent is something the company noticed, a policy is something the user
          decided. Rendering them under one heading was what made this screen a
          copy of Memory. */}
      <p className="page-kicker">What the company has learned</p>
      <p className="page-sub" style={{ marginTop: 0 }} data-memory-state={learned.state}>
        Precedents from your decisions. Not rules — the company does not act on these
        by itself, and it will still ask.
      </p>
      <div className="panel">
        {!learned.loaded || !learned.rows || learned.rows.length === 0 ? (
          <div className="panel-pad">
            <p style={{ margin: 0, color: "var(--muted)" }} data-memory-state={learned.state}>
              {learned.emptyLine}
            </p>
          </div>
        ) : learned.rows.map((m, i) => (
          <div className="mem-row" key={i}>
            <div>
              <h3>{m.title}</h3>
              <p>{m.desc || m.description || ""}</p>
            </div>
            <span className="pill">From memory</span>
          </div>
        ))}
      </div>
    </div>
  );
}
