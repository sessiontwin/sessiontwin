/**
 * The SECOND Super Agent — Engineering, and the company it manages is our own.
 *
 * THE-COMPANY.md §9: an AI Employee owns work, a Super Agent owns an OUTCOME.
 * The outcome this one owns is the founder's self-build sentence:
 *
 *     the backlog is empty and the suite is green
 *
 * and the backlog it owns is the SAME DOCUMENT the machine already runs. On the
 * founder's laptop `stwin backlog run` reads `.stwin/build-backlog.yaml` and
 * executes exactly ONE eligible item per invocation; something outside it has to
 * keep calling it, decide what is next, and give up to a human when it is stuck.
 * That something is a manager, not a cron — a cron runs an item, a Super Agent
 * owns the outcome — and in this system the manager already exists:
 * `tickSuperAgents` observes an Objective every five minutes, delegates one
 * step through the ONE funnel, reads the Verdict, retries, reassigns and
 * escalates. It has no self-build mechanism only because nothing ever handed it
 * a backlog.
 *
 * SO THIS FILE IS A MAPPING, NOT A RUNNER. It carries the backlog document into
 * the two rows the management layer already understands:
 *
 *     build-backlog.yaml            →   one Objective  (the outcome)
 *       items[] {id, goal,          →   one Plan       (the ordered steps)
 *                done_when, depends}    step.backlog_id / step.depends_on
 *     .stwin/backlog-state.json     →   NOTHING. Item status is READ BACK from
 *                                       the plan step, which only ever reaches
 *                                       `verified` on an independent Verdict.
 *
 * The state file has no cloud counterpart on purpose. A second place that
 * records whether an item passed is a second truth about whether it passed, and
 * the only authority for that in this system is a Verdict (§19). So PASS here is
 * derived, never stored.
 *
 * WHAT THIS FILE DOES NOT CONTAIN, and why each absence is deliberate:
 *
 *   · No mission creation, of any kind. Not `Mission.create`, not a second
 *     `enqueueMachineMission` call. The Objective it produces is delegated by
 *     `super-agent-tick.js`, which owns the one funnel. §40: no duplicate
 *     mission systems.
 *   · No escalation channel. A blocked internal objective is already in
 *     `buildJudgmentQueue` through the `objective` feed. A "self-build needs
 *     you" count would be the parallel count §40 forbids, and the internal
 *     company gets no exemption from that.
 *   · No writes at all in the tick. `tickEngineering` OBSERVES. Every row the
 *     internal company owns is written either by the founder's own
 *     `submit_backlog` action or by the existing objective tick. A manager that
 *     wrote rows on a timer would be the "loop writing rows" that looks like a
 *     company building itself and is not.
 *   · No test execution and no test counting. The cloud runs nothing. "The
 *     suite is green" reaches it only as a Verdict on a mission, so
 *     `selfBuildStatus` reports the verdict ids it can cite and says UNKNOWN
 *     otherwise — never a green tick nobody earned (§38).
 *   · No invented department. An item may name a department, and it must be a
 *     real registry id. QA, Security and Release are ROLES on hired Agents
 *     (`role_title`) inside real departments; inventing `qa` as a department so
 *     an org chart would look fuller is fabricated headcount.
 *
 * WHY THE RULE IS DUPLICATED AND NOT IMPORTED. `stwin/src/backlog.js` reads the
 * filesystem and lives in a sibling npm package on the founder's disk; Base44
 * functions run in Deno from a flat copied `shared/` directory and may not
 * import node builtins (bin/verify.js enforces it). This is the same constraint
 * that forced `done-when-vocabulary.js` to hold morning's table twice, and it
 * gets the same remedy: `test/engineering-super-agent.test.js` loads stwin's
 * REAL module and fails if the two stop agreeing about what a backlog is and
 * which item is eligible. A rule duplicated for a good reason is still a rule
 * that drifts; the test is what makes "same rule" mean something.
 */
import { superAgentUri } from "./super-agent.js";
import { resolveDoneWhen, DONE_WHEN_VERIFIER_NAMES } from "./done-when-vocabulary.js";
import { DEPARTMENT_REGISTRY } from "./departments.js";

/** Registry id — `departments.js`. Engineering is a real department with real hires. */
export const ENGINEERING_DEPARTMENT = "engineering";

/** The manager's identity. One Engineering Super Agent per workspace. */
export const ENGINEERING_SUPER_AGENT = superAgentUri(ENGINEERING_DEPARTMENT);

/**
 * The outcome, stated once so every objective this file writes states it the
 * same way. It is deliberately a fact a verifier can produce rather than a
 * feeling: every item closed on an INDEPENDENT verdict. "Green" claimed by the
 * agent that wrote the code is not green.
 */
export const SELF_BUILD_TARGET =
  "Every backlog item closes on an INDEPENDENT verdict, and the last item's verdict is "
  + "the suite. An item that merely reports itself completed does not count.";

/**
 * How many items one backlog may carry.
 *
 * Not a performance limit — v1 runs one mission in flight, so a longer backlog
 * costs nothing but time. It is a supervision limit: a plan the founder cannot
 * read in one screen is a plan the user cannot supervise, and the judgment queue
 * shows them the objective, not the whole list.
 */
export const MAX_BACKLOG_ITEMS = 24;

/** Plan step statuses, in the backlog's own vocabulary. */
const STEP_TO_ITEM_STATUS = Object.freeze({
  verified: "PASS",
  failed: "FAIL",
  escalated: "FAIL",
  abandoned: "SKIP",
  delegated: "running",
  pending: "pending",
});

/* ── the document ──────────────────────────────────────────────────────────── */

/**
 * Parse the backlog document — the same shape `.stwin/build-backlog.yaml` has.
 *
 * JSON object, JSON text, or the minimal YAML subset stwin accepts. The subset
 * is ported line for line from `stwin/src/backlog.js:parseMinimalYaml` rather
 * than reimplemented, because a parser that is *nearly* the same is a parser
 * that reads the founder's own file differently from the tool that wrote it.
 *
 * @param {string|object} raw
 * @returns {{ok:true, doc:object}|{ok:false, error:string}}
 */
export function parseBacklogDocument(raw) {
  if (raw && typeof raw === "object") return { ok: true, doc: raw };
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { ok: false, error: "backlog file is empty" };
  if (text.startsWith("{")) {
    try {
      return { ok: true, doc: JSON.parse(text) };
    } catch (err) {
      return { ok: false, error: `invalid JSON: ${err.message}` };
    }
  }
  return { ok: true, doc: parseMinimalYaml(text) };
}

/**
 * Validate and normalise a backlog document.
 *
 * Every refusal stwin makes, plus ONE stwin does not make: a dependency CYCLE.
 * `nextEligibleItem` answers "nothing is eligible" for a cycle, which on the
 * machine looks like a finished run and in the cloud would be an objective that
 * sits in the founder's queue reporting `stalled` with no cause the user can see.
 * Unknown means UNKNOWN, so the cycle is named at the door instead.
 *
 * `depends` is stwin's field name; `depends_on` is accepted as a spelling of it
 * so a founder who writes either gets the same backlog.
 *
 * @param {object} doc
 * @returns {{ok:true, backlog:{repo:string|null, parent_goal:string|null, items:object[]}}
 *          |{ok:false, error:string, cycle?:string[]}}
 */
export function validateBacklogDocument(doc) {
  if (!doc || typeof doc !== "object") return { ok: false, error: "backlog must be an object" };
  const items = doc.items;
  if (!Array.isArray(items) || !items.length) {
    return { ok: false, error: "backlog must define a non-empty items array" };
  }
  if (items.length > MAX_BACKLOG_ITEMS) {
    return { ok: false, error: `backlog has ${items.length} items; the cap is ${MAX_BACKLOG_ITEMS}` };
  }

  const byId = new Map();
  const normalized = [];
  for (const [i, item] of items.entries()) {
    const id = item?.id;
    if (!id || typeof id !== "string") return { ok: false, error: `items[${i}] missing id` };
    if (byId.has(id)) return { ok: false, error: `duplicate item id: ${id}` };
    if (!item.goal) return { ok: false, error: `item ${id} missing goal` };
    if (!item.done_when) return { ok: false, error: `item ${id} missing done_when` };
    const rawDepends = Array.isArray(item.depends)
      ? item.depends
      : (Array.isArray(item.depends_on) ? item.depends_on : []);
    const norm = {
      id,
      goal: String(item.goal),
      done_when: String(item.done_when),
      depends: rawDepends.map(String),
      department: item.department ? String(item.department) : null,
    };
    byId.set(id, norm);
    normalized.push(norm);
  }

  for (const item of normalized) {
    for (const dep of item.depends) {
      if (!byId.has(dep)) return { ok: false, error: `item ${item.id} depends on unknown id: ${dep}` };
      if (dep === item.id) return { ok: false, error: `item ${item.id} depends on itself`, cycle: [item.id] };
    }
  }

  const cycle = findCycle(normalized);
  if (cycle) {
    return {
      ok: false,
      error: `backlog dependencies form a cycle: ${cycle.join(" → ")}. No item in it can ever become eligible.`,
      cycle,
    };
  }

  return {
    ok: true,
    backlog: {
      repo: doc.repo ? String(doc.repo) : null,
      parent_goal: doc.parent_goal ? String(doc.parent_goal) : null,
      items: normalized,
    },
  };
}

/**
 * The items in an order the engine can walk.
 *
 * `decideNext` walks plan steps by `order` and delegates the first one that is
 * not verified — it knows nothing about `depends_on`, and it must not have to:
 * a second dependency resolver inside the generic manager would be a second
 * answer to a question this file already answers. Instead the ORDER carries the
 * dependencies. A step is only reached after every earlier step is verified, so
 * a topological order makes "walk in order" strictly stronger than "respect
 * depends_on" and it can never violate it.
 *
 * The sort is the same one stwin's runner performs by repetition: at each point
 * take the EARLIEST-IN-FILE item whose dependencies are already satisfied. Run
 * `nextEligibleItem` in a loop marking each result PASS and you get this exact
 * sequence — which is what the drift test asserts.
 *
 * @param {object[]} items validated items
 * @returns {object[]}
 */
export function orderBacklog(items) {
  const remaining = [...(items || [])];
  const done = new Set();
  const out = [];
  while (remaining.length) {
    const i = remaining.findIndex((item) => dependsOf(item).every((d) => done.has(d)));
    // Unreachable for a validated backlog — the cycle check above already
    // refused the only input that could produce it. Fail loudly rather than
    // silently dropping items if that ever stops being true.
    if (i === -1) break;
    const [item] = remaining.splice(i, 1);
    done.add(item.id);
    out.push(item);
  }
  return out;
}

/* ── item state, derived from the plan and nothing else ────────────────────── */

/**
 * Item id → status, read back from the real plan steps.
 *
 * There is no `backlog-state.json` here and there must not be. A stored PASS is
 * a claim; a plan step reaches `verified` only through `missionOutcome`, which
 * requires an independent Verdict or a runtime snapshot that reports verified.
 * So the backlog's state IS the plan's state, and the plan's state is a
 * verifier's opinion.
 *
 * @param {object[]} steps plan steps
 * @returns {Record<string,string>}
 */
export function backlogState(steps = []) {
  const state = {};
  for (const s of steps || []) {
    const id = s?.backlog_id;
    if (!id) continue;
    state[id] = STEP_TO_ITEM_STATUS[s.status] || "pending";
  }
  return state;
}

/** @returns {string} PASS | FAIL | SKIP | running | pending */
export function itemStatus(state, id) {
  return state[id] || "pending";
}

/**
 * What an item waits for.
 *
 * Read through one accessor rather than a field name, because the same list is
 * spelled three ways by the time it has been round-tripped: `depends` in the
 * founder's YAML (stwin's name), `depends_on` on a stored Plan step, and absent
 * on an item with no dependencies. A reader that picked one name would silently
 * treat the other as "no dependencies" — a check that stops being a check
 * rather than failing.
 */
function dependsOf(item) {
  if (Array.isArray(item?.depends)) return item.depends;
  if (Array.isArray(item?.depends_on)) return item.depends_on;
  return [];
}

/** Every dependency has an independent verdict behind it. Nothing weaker counts. */
export function dependenciesMet(item, state) {
  return dependsOf(item).every((dep) => itemStatus(state, dep) === "PASS");
}

/**
 * The next item that could run — the same rule as `stwin backlog`.
 *
 * PASS and SKIP are finished. `running` is already in flight and FAIL needs a
 * human, so neither is eligible; in the cloud a FAIL has additionally already
 * blocked the objective and entered the ONE judgment queue, which is the
 * difference between the two runners and is stated rather than hidden: the
 * machine skips a failed item and carries on overnight, the cloud stops and
 * asks. Stopping is the safe direction for a manager whose failures cost real
 * effects on a real repository.
 *
 * @returns {object|null} the item, or null for "nothing is eligible"
 */
export function nextEligibleItem(items = [], state = {}) {
  for (const item of items) {
    const st = itemStatus(state, item.id);
    if (st === "PASS" || st === "SKIP") continue;
    if (st === "running" || st === "FAIL") continue;
    if (dependenciesMet(item, state)) return item;
  }
  return null;
}

/**
 * What the backlog looks like right now, in counts nobody invented.
 *
 * @returns {{rows:object[], done:number, total:number, complete:boolean}}
 */
export function backlogSummary(items = [], state = {}) {
  const rows = items.map((item) => ({
    id: item.id,
    status: itemStatus(state, item.id),
    blocked: !dependenciesMet(item, state) && itemStatus(state, item.id) === "pending",
    blocked_by: dependsOf(item).filter((d) => itemStatus(state, d) !== "PASS"),
    goal: item.goal,
  }));
  const done = rows.filter((r) => r.status === "PASS").length;
  return { rows, done, total: rows.length, complete: rows.length > 0 && done === rows.length };
}

/* ── the mapping ───────────────────────────────────────────────────────────── */

/**
 * The Objective + Plan steps a backlog document becomes.
 *
 * THE TWO REFUSALS THAT MATTER:
 *
 * 1. `done_when` must name a verifier from the vocabulary. The machine's own
 *    backlog file carries COMMANDS — `node --test test/backlog.test.js` — and a
 *    command is exactly what must never be stored in the cloud and handed to a
 *    worker's shell (`done-when-vocabulary.js`, G-4). So the real
 *    `.stwin/build-backlog.yaml` does NOT submit as written, and this refuses it
 *    by name with the accepted set attached rather than storing it and failing
 *    at 3am on a headless machine.
 * 2. A named department must exist in the registry. Inventing one so the org
 *    chart looks fuller is fabricated headcount (§38).
 *
 * `source` stays `founder`. The founder wrote the backlog; the manager did not
 * want this work for itself, and `created_by` is their address. There is no third
 * objective source and this file does not need one.
 *
 * @param {object} doc raw or parsed document
 * @param {{createdBy?:string, departmentDefault?:string}} [opts]
 * @returns {{ok:true, backlog:object, objective:object, steps:object[]}
 *          |{ok:false, error:string, accepted?:string[], cycle?:string[]}}
 */
export function backlogToPlan(doc, { createdBy = null, departmentDefault = ENGINEERING_DEPARTMENT } = {}) {
  const parsed = parseBacklogDocument(doc);
  if (!parsed.ok) return parsed;
  const validated = validateBacklogDocument(parsed.doc);
  if (!validated.ok) return validated;

  const backlog = validated.backlog;
  const known = new Set(DEPARTMENT_REGISTRY.map((d) => d.id));
  if (!known.has(departmentDefault)) {
    return { ok: false, error: `unknown department: ${departmentDefault}` };
  }

  const ordered = orderBacklog(backlog.items);
  if (ordered.length !== backlog.items.length) {
    // Defensive: the cycle check should already have caught this.
    return { ok: false, error: "backlog could not be ordered — unresolved dependencies" };
  }

  const steps = [];
  for (const [i, item] of ordered.entries()) {
    const resolved = resolveDoneWhen(item.done_when);
    if (!resolved.ok) {
      return {
        ok: false,
        error: `item ${item.id}: ${resolved.error}`,
        accepted: DONE_WHEN_VERIFIER_NAMES,
      };
    }
    const department = item.department || departmentDefault;
    if (!known.has(department)) {
      return {
        ok: false,
        error: `item ${item.id} names an unknown department: ${department}`,
        accepted: DEPARTMENT_REGISTRY.map((d) => d.id),
      };
    }
    steps.push({
      order: i + 1,
      title: `[${item.id}] ${item.goal}`.slice(0, 120),
      goal: [
        `[${item.id}] ${item.goal}`,
        backlog.parent_goal ? `\nParent goal: ${backlog.parent_goal}` : null,
        item.depends.length ? `\nDepends on: ${item.depends.join(", ")} — each already closed on an independent verdict.` : null,
        "\nProve it. The verdict is produced by a verifier that did not write the code.",
      ].filter(Boolean).join("\n").slice(0, 4000),
      department_id: department,
      done_when: resolved.verifier || null,
      backlog_id: item.id,
      depends_on: item.depends,
      /* The document's own first line. `orderBacklog` already reads it for the
       * objective's title; carrying it onto the step is what makes it reach the
       * machine that checks the repository out. */
      repo: backlog.repo || null,
      status: "pending",
      mission_id: null,
      agent_id: null,
      environment_id: null,
      attempts: 0,
      reassignments: 0,
      dedupe_key: null,
      last_error: null,
    });
  }

  const scope = backlog.repo ? ` in ${backlog.repo}` : "";
  return {
    ok: true,
    backlog,
    objective: {
      department_id: departmentDefault,
      statement: (backlog.parent_goal
        ? `${backlog.parent_goal} — ${backlog.items.length} backlog item(s)${scope}`
        : `Clear the self-build backlog: ${backlog.items.length} item(s)${scope}`).slice(0, 2000),
      target: SELF_BUILD_TARGET.slice(0, 1000),
      horizon: null,
      source: "founder",
      created_by: createdBy || null,
      owner_super_agent: ENGINEERING_SUPER_AGENT,
      status: "planning",
    },
    steps,
  };
}

/* ── the honest report ─────────────────────────────────────────────────────── */

/**
 * What the internal company is actually doing — with UNKNOWN said out loud.
 *
 * `0 of 0` is not a progress figure. A plan that was not read is `null`, not
 * zero; a backlog with nothing eligible is NOTHING TO DO, not success; and
 * `complete` is true only when every item carries a verified step. The verdict
 * ids are copied from the objective's own evidence array, so "the suite is
 * green" is only ever said with a citation attached.
 *
 * @param {object} objective
 * @param {object|null} planRow the Plan row, or null when it was not read
 * @returns {object}
 */
export function selfBuildStatus(objective, planRow = null) {
  const known = Boolean(planRow) && Array.isArray(planRow.steps);
  const steps = known ? planRow.steps : [];
  const items = steps
    .filter((s) => s?.backlog_id)
    .map((s) => ({ id: s.backlog_id, depends_on: s.depends_on || [], goal: s.goal }));
  const state = backlogState(steps);
  const summary = backlogSummary(items, state);
  const next = nextEligibleItem(items, state);
  const verdicts = (objective?.evidence || [])
    .filter((e) => e?.type === "verdict")
    .map((e) => e.id)
    .filter(Boolean);

  let stateLabel;
  if (!known) stateLabel = "UNKNOWN";
  else if (!items.length) stateLabel = "NOTHING TO DO";
  else if (summary.complete) stateLabel = "COMPLETE";
  else if (objective?.status === "blocked") stateLabel = "BLOCKED";
  else if (next) stateLabel = "RUNNING";
  else if (summary.rows.some((r) => r.status === "running")) stateLabel = "RUNNING";
  else stateLabel = "NOTHING TO DO";

  return {
    objective_id: objective?.id || null,
    workspace_id: objective?.workspace_id || null,
    owner_super_agent: objective?.owner_super_agent || null,
    objective_status: objective?.status || null,
    blocked_reason: objective?.blocked_reason || null,
    /* NOT STAFFED is a fact the manager already recorded on the row; anything
     * else is genuinely unknown from here, and a guess would be fabrication. */
    staffing: objective?.blocked_reason === "not_staffed" ? "NOT STAFFED" : null,
    state: stateLabel,
    total: known ? summary.total : null,
    passed: known ? summary.done : null,
    items: known ? summary.rows : null,
    next: next ? { id: next.id, goal: next.goal } : null,
    complete: known ? summary.complete : false,
    /* The cloud runs no tests. A green suite reaches it only as a Verdict on a
     * mission, so this cites what it has and claims nothing else. */
    suite: verdicts.length
      ? { observed: true, verdicts }
      : { observed: false, why: "No verdict has been recorded for this backlog yet." },
    note: !known
      ? "The plan row was not read — item counts are UNKNOWN, not zero."
      : (!items.length ? "This objective carries no backlog items. Nothing to do." : null),
  };
}

/* ── the tick ──────────────────────────────────────────────────────────────── */

/** How many self-build objectives one tick reports on. */
export const MAX_SELF_BUILD_PER_TICK = 4;

/** How many Objective rows the scan reads. */
export const SELF_BUILD_SCAN_CAP = 120;

/**
 * One tick of internal-company observation. IT WRITES NOTHING.
 *
 * It runs AFTER `tickSuperAgents` in `functions/advance`, and that order is the
 * whole design: the objective tick has just delegated, observed a verdict,
 * retried or escalated, and this reports what actually happened. Running before
 * it would report the previous five minutes and call it now.
 *
 * There is no branch in here that creates a mission, answers an approval, marks
 * a step, or raises an escalation. The internal company is not exempt from
 * governance: its missions are created by the same funnel, governed by the same
 * Runtime, judged by the same verifier, and when they stick they enter the same
 * `buildJudgmentQueue` as customer work.
 *
 * @param {object} sr service-role client
 * @param {object} [opts]
 * @param {string} [opts.objectiveId] report on exactly one
 * @param {string} [opts.workspaceId] scope to one tenant
 */
export async function tickEngineering(sr, {
  objectiveId = null,
  workspaceId = null,
  cap = MAX_SELF_BUILD_PER_TICK,
} = {}) {
  if (!sr?.entities?.Objective?.get) {
    // The entity is not deployed. Degrade to "no internal company", never to a
    // 500 that takes the whole cron tick — and the mission loop — down.
    return { available: false, self_build: [] };
  }

  let candidates;
  if (objectiveId) {
    const one = await sr.entities.Objective.get(objectiveId).catch(() => null);
    candidates = one?.id ? [one] : [];
  } else {
    candidates = await selfBuildObjectives(sr, { cap: SELF_BUILD_SCAN_CAP });
  }
  if (workspaceId) candidates = candidates.filter((o) => o.workspace_id === workspaceId);

  const reports = [];
  for (const objective of candidates.slice(0, cap)) {
    const planRow = await loadOwnPlan(sr, objective);
    reports.push(selfBuildStatus(objective, planRow));
  }
  return { available: true, self_build: reports };
}

/**
 * Objectives this manager owns — by the manager's own uri, not by department.
 *
 * `department_id: "engineering"` is also true of every customer defect the
 * Customer Operations Super Agent routed here, and those belong to that manager.
 * One manager per objective (Objective.owner_super_agent), so the ownership
 * field is what is read.
 */
export async function selfBuildObjectives(sr, { cap = SELF_BUILD_SCAN_CAP } = {}) {
  if (!sr?.entities?.Objective?.filter) return [];
  const rows = await sr.entities.Objective.filter({}, "-created_date", cap).catch(() => []);
  return (rows || []).filter((o) => o?.id
    && o.workspace_id
    && o.owner_super_agent === ENGINEERING_SUPER_AGENT
    && o.source === "founder"
    && !o.customer_case_id);
}

/**
 * The one Plan row an objective owns, tenancy re-checked.
 *
 * Deliberately the same three checks `super-agent-tick.js:loadPlan` makes, for
 * the same reason: `plan_id` is a stored string, and a plan belonging to another
 * workspace must read as NO plan — never as an empty one, which would let the
 * internal company report `0 of 0` for work it cannot see.
 */
async function loadOwnPlan(sr, objective) {
  if (!objective?.plan_id || !sr?.entities?.Plan?.get) return null;
  const plan = await sr.entities.Plan.get(objective.plan_id).catch(() => null);
  if (!plan) return null;
  if (plan.workspace_id !== objective.workspace_id) return null;
  if (plan.objective_id !== objective.id) return null;
  return plan;
}

/* ── helpers ───────────────────────────────────────────────────────────────── */

/**
 * A dependency cycle, named, or null.
 *
 * Iterative depth-first search with an explicit stack: `shared/` runs in a Deno
 * function under a wall clock, and a recursive walk over a caller-supplied
 * graph is a stack the caller controls.
 */
function findCycle(items) {
  const deps = new Map(items.map((i) => [i.id, i.depends]));
  const state = new Map(); // id → 1 visiting, 2 done
  for (const root of deps.keys()) {
    if (state.get(root)) continue;
    const stack = [{ id: root, i: 0 }];
    const path = [];
    state.set(root, 1);
    path.push(root);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const children = deps.get(top.id) || [];
      if (top.i >= children.length) {
        state.set(top.id, 2);
        stack.pop();
        path.pop();
        continue;
      }
      const child = children[top.i++];
      if (state.get(child) === 1) return [...path.slice(path.indexOf(child)), child];
      if (state.get(child) === 2) continue;
      state.set(child, 1);
      path.push(child);
      stack.push({ id: child, i: 0 });
    }
  }
  return null;
}

/**
 * The minimal YAML subset, ported line for line from
 * `stwin/src/backlog.js:parseMinimalYaml`. Kept identical on purpose — see the
 * file header. `test/engineering-super-agent.test.js` runs stwin's real parser
 * and this one over the same text and fails if they disagree.
 */
function parseMinimalYaml(text) {
  const lines = text.split("\n");
  const root = {};
  let listKey = null;
  let currentItem = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const itemStart = line.match(/^(\s*)-\s+(\w+):\s*(.*)$/);
    if (itemStart && listKey === "items") {
      currentItem = {};
      currentItem[itemStart[2]] = unquote(itemStart[3]);
      root.items.push(currentItem);
      continue;
    }

    const kv = line.match(/^(\s*)(\w+):\s*(.*)$/);
    if (!kv) continue;

    const indent = kv[1].length;
    const key = kv[2];
    const val = kv[3].trim();

    if (indent === 0) {
      listKey = null;
      if (val === "" && key === "items") {
        root.items = [];
        listKey = "items";
      } else if (val === "") {
        root[key] = {};
      } else {
        root[key] = unquote(val);
      }
      continue;
    }

    if (listKey === "items" && currentItem && indent >= 4) {
      if (key === "depends") {
        currentItem.depends = parseInlineList(val);
      } else {
        currentItem[key] = unquote(val);
      }
    }
  }

  return root;
}

function parseInlineList(val) {
  const m = val.match(/^\[(.*)\]$/);
  if (!m) return val ? [unquote(val)] : [];
  if (!m[1].trim()) return [];
  return m[1].split(",").map((s) => unquote(s.trim())).filter(Boolean);
}

function unquote(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}
