/**
 * The data layer, behind one interface with two implementations.
 *
 *   live() — talks to the Base44 backend: functions for writes, entity
 *            subscriptions for the stream.
 *   demo() — replays a recorded mission with real timing, entirely in the page.
 *
 * The UI cannot tell them apart, and that is deliberate rather than tidy. The
 * demo has to be the real interface or it stops being evidence: a walkthrough
 * built on a bespoke code path proves the walkthrough works, which is not the
 * claim anyone cares about.
 *
 * It also means the page is worth opening before the backend exists, which is
 * the difference between a repo someone tries and a repo someone bookmarks.
 */

/** @typedef {(patch: object) => void} Listener */

import { fnBody } from "./api.js";

function emitter() {
  const listeners = new Set();
  return {
    on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    emit: (patch) => { for (const fn of listeners) fn(patch); },
  };
}

/* ── live: the real backend ─────────────────────────────────────────────── */

export function liveStore(base44) {
  const bus = emitter();
  let state = { mode: "live", mission: null, steps: [], approval: null, verdict: null, twin: null };

  const push = (patch) => { state = { ...state, ...patch }; bus.emit(state); };

  // Held in a closure rather than on `this`: these methods are called as
  // `store.start()`, so `this` is the returned object — but `watchMission` was
  // an arrow, which ignores `.call(this)` and captured the module's `this`
  // (undefined), so `this._stop = …` threw. A closure has no such ambiguity.
  let stopWatch = null;
  // Every re-watch bumps this; a subscription fired for a mission the user has
  // navigated away from resolves against a stale token and is dropped.
  let watchToken = 0;

  const watchMission = (missionId) => {
    stopWatch?.();
    const token = ++watchToken;

    // A burst of writes fires the callback several times; the filter calls can
    // resolve out of order, so only the most recent one is allowed to paint.
    let stepReq = 0;
    const stopSteps = base44.entities.Step.subscribe(async () => {
      const mine = ++stepReq;
      const steps = await base44.entities.Step.filter({ mission_id: missionId }, "seq", 500);
      const fresh = await base44.entities.Mission.get(missionId);
      if (token !== watchToken || mine !== stepReq) return;
      push({ steps, mission: fresh });
    });

    let apprReq = 0;
    const stopApprovals = base44.entities.Approval.subscribe(async () => {
      const mine = ++apprReq;
      const [pending] = await base44.entities.Approval.filter(
        { mission_id: missionId, answered: false }, "-created_date", 1,
      );
      if (token !== watchToken || mine !== apprReq) return;
      push({ approval: pending ?? null });
    });

    stopWatch = () => { stopSteps(); stopApprovals(); };
  };

  return {
    state: () => state,
    on: bus.on,

    async start(goal, _preloaded, { workspace_id, repo, path } = {}) {
      push({ steps: [], approval: null, verdict: null });
      const payload = { goal, workspace_id };
      // Repo missions need both — otherwise chat falls back to output_matches puzzles.
      if (repo && path) {
        payload.repo = String(repo).trim();
        payload.path = String(path).trim();
      }
      const res = fnBody(await base44.functions.invoke("chat", payload));
      if (res?.error) {
        const err = new Error(res.error);
        if (res.upgrade) err.upgrade = true;
        if (res.usage) err.usage = res.usage;
        throw err;
      }

      const mission = await base44.entities.Mission.get(res.mission_id);
      push({ mission });
      watchMission(res.mission_id);
      base44.functions.invoke("advance", { mission_id: res.mission_id }).catch(() => {});
      return mission;
    },

    /** Re-open a mission from the dashboard — stream picks up where it left off. */
    async resume(missionId) {
      push({ steps: [], approval: null, verdict: null });
      const mission = await base44.entities.Mission.get(missionId);
      const steps = await base44.entities.Step.filter({ mission_id: missionId }, "seq", 500);
      const [pending] = await base44.entities.Approval.filter(
        { mission_id: missionId, answered: false }, "-created_date", 1,
      );
      push({ mission, steps, approval: pending ?? null });
      watchMission(missionId);
      if (mission.status === "running" || mission.status === "verifying") {
        base44.functions.invoke("advance", { mission_id: missionId }).catch(() => {});
      }
      return mission;
    },

    async answer(approvalId, choice) {
      const res = fnBody(await base44.functions.invoke("answer", { approval_id: approvalId, answer: choice }));
      push({ approval: null, twin: res?.twin ?? null });
      base44.functions.invoke("advance", { mission_id: state.mission?.id }).catch(() => {});
      return res;
    },

    async audit() {
      return fnBody(await base44.functions.invoke("audit", { mission_id: state.mission?.id }));
    },

    stop() { stopWatch?.(); },
  };
}

/* ── demo: a recorded mission, replayed ─────────────────────────────────── */

/**
 * Timing is part of the argument. Steps arrive one at a time, at a pace a
 * person can read, because the product's claim is about watching work happen —
 * a list that appears all at once demonstrates a database, not a runtime.
 */
export function demoStore(script, { speed = 1 } = {}) {
  const bus = emitter();
  let state = { mode: "demo", mission: null, steps: [], approval: null, verdict: null, twin: null };
  let timer = null, idx = 0, stopped = false;

  const push = (patch) => { state = { ...state, ...patch }; bus.emit(state); };
  const wait = (ms) => new Promise((r) => { timer = setTimeout(r, ms / speed); });

  return {
    state: () => state,
    on: bus.on,

    async start(goal) {
      stopped = false; idx = 0;
      push({
        mission: { id: "m-demo", goal, title: goal.slice(0, 120), status: "running", attempts: 0, started_at: Date.now() },
        steps: [], approval: null, verdict: null, twin: null,
      });

      for (const entry of script) {
        if (stopped) return;
        await wait(entry.after ?? 900);
        if (stopped) return;

        if (entry.approval) {
          push({ approval: entry.approval, mission: { ...state.mission, status: "awaiting_approval" } });
          return;   // genuinely blocked, exactly as the backend blocks
        }

        push({
          steps: [...state.steps, { ...entry.step, seq: idx++ }],
          mission: { ...state.mission, status: entry.status ?? state.mission.status },
        });
      }
    },

    async answer(_id, choice) {
      // The demo mirrors the live `answer` response, which now carries BOTH:
      // `pattern` is the Twin's matching key and `label` is what a person
      // reads. The Runtime screen renders the label — so the demo must supply
      // one, and must not fall back to the key, which is where the founder-
      // facing "<n>" came from in the first place. No label, no line.
      const pattern = state.approval?.pattern ?? null;
      const label = state.approval?.label ?? null;
      const priors = Number(state.approval?.priors ?? 0);
      push({
        approval: null,
        twin: {
          pattern,
          label,
          will_answer_next_time: priors + 1 >= 3,
          would_answer: choice,
          agreed: priors + 1,
          opposed: 0,
          reason: priors + 1 >= 3
            ? `you answered "${choice}" the last ${priors + 1} times this came up, and never otherwise`
            : `only ${priors + 1} of 3 prior answers — not enough yet`,
        },
        mission: { ...state.mission, status: "running" },
      });
      await this._resume(choice);
    },

    async _resume(choice) {
      const rest = script.slice(script.findIndex((e) => e.approval) + 1);
      for (const entry of rest) {
        if (stopped) return;
        await wait(entry.after ?? 900);
        if (stopped) return;
        const step = typeof entry.step === "function" ? entry.step(choice) : entry.step;
        push({
          steps: [...state.steps, { ...step, seq: idx++ }],
          mission: { ...state.mission, status: entry.status ?? state.mission.status },
        });
      }
    },

    async audit() { return { ok: true, size: state.steps.length, findings: [] }; },

    stop() { stopped = true; clearTimeout(timer); },
  };
}

/* ── exhibit: a real mission that really ran ────────────────────────────── */

/**
 * Replay a mission that actually happened, from its actual rows.
 *
 * This is not the scripted store above. Every step here was written by the
 * runtime, signed with a key the backend does not hold, and committed to a
 * Merkle tree the visitor can verify on the ledger page. The only thing added
 * is pacing: the rows arrive one at a time so a person can read them, because
 * a list that appears all at once demonstrates a database rather than a
 * runtime.
 *
 * The distinction matters more than it looks. A landing page that replays a
 * script is showing you something that happened to someone, once, and you can
 * check none of it. This one hands you a mission id and invites you to audit
 * it.
 */
export function exhibitStore(base44, { speed = 1 } = {}) {
  const bus = emitter();
  let state = { mode: "exhibit", mission: null, steps: [], approval: null, verdict: null, twin: null, real: true };
  let stopped = false, timer = null;

  const push = (patch) => { state = { ...state, ...patch }; bus.emit(state); };
  const wait = (ms) => new Promise((r) => { timer = setTimeout(r, ms / speed); });

  return {
    state: () => state,
    on: bus.on,

    /** Load the published mission. Returns null when there is not one. */
    async load() {
      const [mission] = await base44.entities.Mission.filter({ is_public: true }, "-created_date", 1);
      if (!mission) return null;
      const steps = await base44.entities.Step.filter({ mission_id: mission.id }, "seq", 200);
      return { mission, steps };
    },

    async start(_goal, preloaded) {
      stopped = false;
      const data = preloaded ?? (await this.load());
      if (!data) return null;

      push({ mission: { ...data.mission, status: "running" }, steps: [], approval: null, twin: null });

      for (let i = 0; i < data.steps.length; i++) {
        if (stopped) return;
        const s = data.steps[i];
        // Verification is where a reader wants to slow down; reads and thoughts
        // are where they want to skim.
        await wait(s.kind === "verify" ? 1500 : s.kind === "edit" ? 1200 : 800);
        if (stopped) return;
        push({
          steps: [...state.steps, { ...s, passed: /Verified/i.test(s.title), failed: /Rejected|Refused/i.test(s.title) }],
          mission: { ...state.mission, status: s.kind === "verify" ? "verifying" : "running" },
        });
      }

      await wait(600);
      if (!stopped) push({ mission: { ...state.mission, status: data.mission.status } });
    },

    async answer() { /* an exhibit is history; it has nothing left to decide */ },
    async audit() { return fnBody(await base44.functions.invoke("audit", { mission_id: state.mission?.id })); },
    stop() { stopped = true; clearTimeout(timer); },
  };
}
