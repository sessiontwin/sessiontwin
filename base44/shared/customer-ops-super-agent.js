/**
 * The FIRST Super Agent — Customer Operations (THE-COMPANY.md §11).
 *
 * A normal AI Employee owns work. A Super Agent owns an OUTCOME, and the outcome
 * this one owns is: *a customer who wrote in stops being stuck*. The loop, in the
 * words of §11 and nothing more:
 *
 *   the connected inbox is POLLED on the cron — not on a founder pressing a
 *   button — and every message becomes a CustomerCase
 *     → route it: does this need a human, money, engineering, or a reply?
 *     → for engineering: state the outcome as an OBJECTIVE the manager owns
 *     → the existing Super Agent tick selects a real employee and delegates ONE
 *       mission through the ONE funnel
 *     → observe the real outcome: a Verdict, never the agent's own claim
 *     → record it back on the customer's case, with the verdict id
 *     → anything a human must decide goes to the ONE judgment queue
 *
 * WHAT THIS FILE DOES NOT CONTAIN, and why each absence is deliberate:
 *
 *   · No mission creation. `enqueueMachineMission` is the only funnel and it is
 *     reached through `super-agent-tick.js`. Adding a second call here would be
 *     a second dispatcher for the same work.
 *   · No queue. A case a human must handle is *already* in `buildJudgmentQueue`
 *     through the `customer_case` feed. This file's job on that branch is to
 *     make the case founder-visible by the rules that feed already uses — and
 *     then to do nothing else. A "customer ops needs you" count would be the
 *     parallel count §40 forbids.
 *   · No sending. It never emails a customer. `suggested_response` is a DRAFT,
 *     labelled as one at the point it is written, and a reply leaving the
 *     company is the founder's action.
 *   · No refunds, no payment decisions. Money is irreversible, so a billing case
 *     is routed to a human and the manager stops.
 *   · No re-analysis of the customer's prose. `analyzeConversation` already ran
 *     at ingest and its conclusions are ON THE CASE ROW. Routing reads those
 *     fields and cites them. A second opinion computed here would be a second
 *     truth about the same customer.
 *
 * THE ONE THING IT WRITES THAT IS NOT A LINK: an Objective whose `source` is
 * `customer_case`. That is the only non-founder origin the schema permits, and
 * it is permitted because the direction still came from outside the company —
 * the customer asked. `created_by` records the customer's own address, not the
 * manager's, so nothing here can be read as the Super Agent wanting work for
 * itself. It cannot invent an objective without a real CustomerCase row in the
 * same workspace: `objectiveFromCase` refuses, and `openEngineeringCases` only
 * ever yields rows it read from the store.
 */
import { superAgentUri } from "./super-agent.js";
import {
  engineeringDispatchForCase,
  escalateExhaustedEngineering,
  syncChannelMessagesToCases,
} from "./customer-ops.js";
import { gmailAccessTokenFromRefresh, gmailListAllMessages } from "./gmail.js";
import { decryptAndUpgradeGitToken, mailConnectionTokenContext } from "./git-token.js";

/** Registry ids, not prose. `departments.js:69` and `:59`. */
export const CUSTOMER_OPS_DEPARTMENT = "cs";
export const ENGINEERING_DEPARTMENT = "engineering";

/** The manager's identity. One Customer Operations Super Agent per workspace. */
export const CUSTOMER_OPS_SUPER_AGENT = superAgentUri(CUSTOMER_OPS_DEPARTMENT);

/**
 * Every move this manager is allowed to make. There is no sixth.
 *
 * `human` and `money` both end in the founder's existing queue and create no
 * work; `engineering` is the only branch that produces an Objective; `reply`
 * produces a draft nobody sends; `none` is a case that is already finished.
 */
export const CASE_ROUTES = Object.freeze(["human", "money", "engineering", "reply", "none"]);

/** Case statuses that mean nobody is waiting. */
const CLOSED_STATUSES = Object.freeze(["resolved", "closed"]);

/** How many cases one tick will route. Shares its five minutes with everything else. */
export const MAX_CASES_PER_TICK = 4;

/** How many CustomerCase rows the scan reads. */
export const CASE_SCAN_CAP = 120;

/** How many mailboxes one tick polls. Round-robined across tenants. */
export const MAX_MAILBOXES_PER_TICK = 4;

/**
 * The window the cron re-reads every tick.
 *
 * It is a WINDOW rather than a cursor because the ingest is idempotent on
 * `external_id` — re-reading a message that is already a CaseMessage costs one
 * skipped row and changes nothing. That is what makes a missed tick harmless.
 */
export const MAILBOX_WINDOW_QUERY = "newer_than:14d";

/** Bounds on one mailbox drain. Both are REPORTED when they bite. */
export const MAILBOX_PAGE_CAP = 20;
export const MAILBOX_MESSAGE_CAP = 500;

/**
 * Route one case, from the fields the ingest already derived.
 *
 * Precedence is fixed and stated here rather than discovered by reading
 * branches: a request for a human outranks everything (a customer who asked for
 * a person and got a mission has been ignored), money outranks engineering
 * (a refund is irreversible and is not an engineering problem), engineering
 * outranks a reply.
 *
 * `why` names the FIELDS that decided it. Not a confidence, not a score — those
 * are the fabricated numbers §38 forbids, and a founder who disagrees with a
 * route needs to know which flag to change, not how sure a model was.
 *
 * @param {object} customerCase a real CustomerCase row
 * @returns {{route:string, why:string, evidence:string[], department_id:string|null,
 *            creates_work:boolean, queue:string|null}}
 */
export function routeCase(customerCase) {
  const c = customerCase || {};
  const flags = [];
  const flag = (name, on) => { if (on) flags.push(name); return Boolean(on); };

  if (!c.id) {
    return {
      route: "none",
      why: "No case row to route.",
      evidence: [],
      department_id: null,
      creates_work: false,
      queue: null,
    };
  }

  if (CLOSED_STATUSES.includes(String(c.status || ""))) {
    return {
      route: "none",
      why: `The case is ${c.status}. Nobody is waiting on it.`,
      evidence: [`status=${c.status}`],
      department_id: CUSTOMER_OPS_DEPARTMENT,
      creates_work: false,
      queue: null,
    };
  }

  const wantsHuman =
    flag("status=human_required", c.status === "human_required")
    | flag("status=escalated", c.status === "escalated")
    | flag("needs_founder", Boolean(c.needs_founder))
    | flag("needs_legal", Boolean(c.needs_legal));

  if (wantsHuman) {
    return {
      route: "human",
      // Said plainly. A customer who asks for a person and is answered by a
      // machine is the failure this whole department exists to avoid.
      why: c.needs_legal
        ? "Legal exposure — a person decides this, not a manager and not an employee."
        : "A human was asked for. No AI Employee is assigned and no mission is created.",
      evidence: flags,
      department_id: CUSTOMER_OPS_DEPARTMENT,
      creates_work: false,
      queue: "judgment",
    };
  }

  const isEngineering =
    flag("needs_engineering", Boolean(c.needs_engineering))
    | flag("category=technical", c.category === "technical");

  /* Money, and what counts as money.
   *
   * `needs_billing` fires on the WORDS invoice, charge, subscription — so a
   * defect report that happens to be about invoices carries it too. Routing
   * every such case to the founder would send them a bug report labelled as a
   * refund, which is a false escalation and exactly the toil this layer removes.
   *
   * So money means an actual ASK for money: a refund request outranks
   * everything below a human, and a billing case with no engineering signal is
   * a billing case. A defect that is ALSO about billing is a defect — fixing it
   * moves no money, and nothing irreversible happens. */
  const wantsRefund = flag("intent=refund_request", c.intent === "refund_request");
  const billingOnly = flag("needs_billing", Boolean(c.needs_billing)) && !isEngineering;

  if (wantsRefund || billingOnly) {
    return {
      route: "money",
      why: wantsRefund
        ? "A refund was asked for. Money is irreversible and is the founder's decision — "
          + "the manager routes it and stops."
        : "A billing question with no defect behind it. The manager does not decide money.",
      evidence: flags,
      department_id: CUSTOMER_OPS_DEPARTMENT,
      creates_work: false,
      queue: "judgment",
    };
  }

  if (isEngineering) {
    return {
      route: "engineering",
      why: "A defect the customer reported. Owned as an outcome and delegated to a real "
        + "AI Employee in Engineering through the one mission funnel.",
      evidence: flags,
      department_id: ENGINEERING_DEPARTMENT,
      creates_work: true,
      queue: null,
    };
  }

  return {
    route: "reply",
    why: "An ordinary request. The draft reply written at ingest stands; sending it is the "
      + "founder's action, so the manager creates nothing.",
    evidence: [`category=${c.category || "general"}`, `intent=${c.intent || "unknown"}`],
    department_id: CUSTOMER_OPS_DEPARTMENT,
    creates_work: false,
    queue: null,
  };
}

/**
 * The Objective a routed engineering case becomes.
 *
 * THE TARGET IS THE INTERESTING PART. The Super Agent does not know what "fixed"
 * means for this customer and must not guess — §38, and `decideNext` blocks an
 * objective with no target for exactly that reason. So the target is not a
 * description of the fix; it is the only definition of done this system can
 * actually MEASURE: a mission for this case that closes on an independent
 * verdict. That is a fact the verifier produces, not a claim the manager makes,
 * and if the founder wants a different bar the user edits the objective.
 *
 * `done_when` is left null on purpose. The step's verifier is chosen by the
 * machine that claims the mission, from its own locally-authored vocabulary —
 * a case subject is customer-supplied text and must never become a command.
 *
 * @param {object} customerCase
 * @param {{latestMessage?:string}} [opts] the customer's own words, if read
 * @returns {{ok:true, objective:object, step:object}|{ok:false, error:string}}
 */
export function objectiveFromCase(customerCase, { latestMessage = null } = {}) {
  const c = customerCase || {};
  if (!c.id || !c.workspace_id) return { ok: false, error: "a real CustomerCase row is required" };
  const route = routeCase(c);
  if (route.route !== "engineering") {
    return { ok: false, error: `case routes to ${route.route}, which creates no work` };
  }

  const number = String(c.case_number || "").trim() || `case ${String(c.id).slice(0, 8)}`;
  const subject = String(c.subject || "").trim() || "(no subject)";
  // Same goal shape the existing case→mission bridge uses, so a mission created
  // from a case looks the same however it was created.
  const title = `[${number}] ${subject}`.slice(0, 120);
  const goal = [
    `[${number}] ${subject}`,
    latestMessage ? `\nWhat the customer reported:\n${String(latestMessage).slice(0, 1200)}` : null,
    `\nCustomer case ${c.id}. Reproduce it, fix it, and prove the fix with a test.`,
  ].filter(Boolean).join("\n").slice(0, 4000);

  return {
    ok: true,
    objective: {
      department_id: ENGINEERING_DEPARTMENT,
      statement: `Resolve ${number}: ${subject}`.slice(0, 2000),
      target: `A mission for ${number} closes on an INDEPENDENT verdict. `
        + "A mission that merely reports itself completed does not count.",
      horizon: null,
      source: "customer_case",
      customer_case_id: c.id,
      created_by: c.customer_email || null,
      owner_super_agent: CUSTOMER_OPS_SUPER_AGENT,
      status: "planning",
    },
    step: {
      order: 1,
      title,
      goal,
      department_id: ENGINEERING_DEPARTMENT,
      done_when: null,
      status: "pending",
      mission_id: null,
      agent_id: null,
      environment_id: null,
      attempts: 0,
      reassignments: 0,
      dedupe_key: null,
      last_error: null,
    },
  };
}

/**
 * How a case that needs a person becomes visible WITHOUT a new queue.
 *
 * `buildJudgmentQueue`'s `customer_case` feed reads `customerOps.founder_queue`,
 * which is `isFounderVisibleCase` — and that predicate already accepts
 * `status: "human_required"`. So the entire mechanism is: set the status the
 * predicate already reads. Nothing is counted twice, nothing new is stored, and
 * the founder's one list grows by one row.
 *
 * Returns null when the case is already visible, so a tick that runs every five
 * minutes writes nothing five minutes later.
 *
 * @returns {object|null} the patch to apply, or null for "already correct"
 */
export function founderVisibilityPatch(customerCase, route) {
  if (!route || (route.route !== "human" && route.route !== "money")) return null;
  const c = customerCase || {};
  if (c.status === "human_required" || c.status === "escalated") return null;
  return {
    status: "human_required",
    // The reason is the route's own sentence, so what the founder reads is what
    // the manager decided — not a second rendering of it.
    assigned_role: "escalation_manager",
  };
}

/* ── the mailbox ───────────────────────────────────────────────────────────── */

/**
 * Poll every connected inbox. This is the step that made the company real.
 *
 * Before it existed, `advance` ran `tickCustomerOps` every five minutes and
 * never once looked at Gmail: the ONLY thing that turned a customer's email into
 * a CustomerCase was the founder pressing "Sync Gmail → Cases" in the browser.
 * Until the user pressed it the message did not exist to the company — which is the
 * exact opposite of the promise that the work continues after the user closes the
 * laptop.
 *
 * What it does NOT do, deliberately:
 *   · It never sends. This poller only reads. Replying to a customer is a
 *     separate, gated path, and nothing on this route can reach it — which is
 *     a narrower claim than the one that used to stand here, that no send path
 *     existed at all. One exists now; it is simply not this one.
 *   · It never invents a case. Every row it writes comes from a message the
 *     Gmail API returned, through `syncChannelMessagesToCases`, which is
 *     idempotent on the Gmail message id.
 *   · It never crosses a tenant. The connection names its workspace, the
 *     Workspace row is re-read, and a connection whose workspace is gone is
 *     reported rather than skipped.
 *
 * @param {object} sr service-role client
 * @param {{workspaceId?:string|null, cap?:number, query?:string}} [opts]
 */
export async function syncMailboxes(sr, {
  workspaceId = null,
  cap = MAX_MAILBOXES_PER_TICK,
  query = MAILBOX_WINDOW_QUERY,
} = {}) {
  if (!sr?.entities?.MailConnection?.filter || !sr?.entities?.CustomerCase?.create) {
    // Not deployed. Degrade to "no mailbox", never to a 500 that takes the tick
    // — and the mission loop — down with it.
    return { available: false, mailboxes: [] };
  }
  const rows = await sr.entities.MailConnection.filter(
    workspaceId ? { workspace_id: workspaceId, status: "active" } : { status: "active" },
    "-created_date",
    50,
  ).catch(() => []);
  const live = (rows || []).filter((r) => r?.id && r.workspace_id);
  const picked = diversifyByWorkspace(live, cap);

  const mailboxes = [];
  for (const conn of picked) {
    mailboxes.push(
      await syncOneMailbox(sr, conn, query).catch((e) => ({
        connection: conn.id,
        workspace: conn.workspace_id,
        error: e?.message ?? String(e),
      })),
    );
  }
  return { available: true, mailboxes, connections_seen: live.length };
}

async function syncOneMailbox(sr, conn, query) {
  const ws = await sr.entities.Workspace.get(conn.workspace_id).catch(() => null);
  if (!ws) return { connection: conn.id, workspace: conn.workspace_id, error: "workspace_missing" };

  const { token } = await decryptAndUpgradeGitToken(
    sr.entities.MailConnection,
    conn,
    mailConnectionTokenContext(conn),
  );
  const access = await gmailAccessTokenFromRefresh(token);
  const inbox = await gmailListAllMessages(access, {
    q: query,
    maxPages: MAILBOX_PAGE_CAP,
    maxMessages: MAILBOX_MESSAGE_CAP,
  });
  const sync = await syncChannelMessagesToCases(sr, {
    workspace: ws,
    ownerEmail: ws.owner_email,
    members: memberEmails(ws),
    messages: inbox.messages,
    channel: "email",
  });

  return {
    connection: conn.id,
    workspace: ws.id,
    gmail_address: conn.gmail_address || null,
    query: inbox.query,
    pages: inbox.pages,
    fetched: inbox.messages.length,
    synced: sync.synced,
    skipped: sync.skipped,
    // True only when Gmail still had more and the bound stopped the drain. A
    // bound nobody can see is indistinguishable from silent data loss.
    truncated: Boolean(inbox.truncated),
    next_page_token: inbox.truncated ? inbox.next_page_token : null,
  };
}

/* ── the tick ──────────────────────────────────────────────────────────────── */

/**
 * Cases this manager still owns: open, and in a workspace.
 *
 * TWO WINDOWS, not one, and this is the whole fix for stale-case starvation.
 *
 * The scan used to be `filter({}, "-last_message_at", 120)` — newest first,
 * across every tenant, one page. Past 120 open cases system-wide the oldest fell
 * off the end and could never come back: nothing ever touches an unrouted case,
 * so its `last_message_at` never moves, so it sinks further every time a newer
 * one arrives. A customer at position 121 waits forever, and nothing anywhere
 * says so.
 *
 * Reading the oldest end as well costs one more query and makes that impossible:
 * whatever the backlog, the oldest open case in the system is in the second
 * window by construction. `diversifyByWorkspace` then round-robins the union, so
 * one loud tenant still cannot take the tick.
 *
 * TENANCY. The `{}` filter is deliberate and is the cron's cross-tenant sweep
 * under the service role — the same shape the mission scheduler uses. It is safe
 * only because every row is re-checked downstream: rows with no `workspace_id`
 * are dropped here, and `routeOneCase` re-reads the Workspace and fails closed
 * when it is gone. Nothing below this line trusts a row to name its own tenant.
 *
 * @param {object} sr service-role client
 */
export async function openCases(sr, { cap = CASE_SCAN_CAP } = {}) {
  if (!sr?.entities?.CustomerCase?.filter) return [];
  const half = Math.max(1, Math.floor(cap / 2));
  const [newest, oldest] = await Promise.all([
    sr.entities.CustomerCase.filter({}, "-last_message_at", half).catch(() => []),
    sr.entities.CustomerCase.filter({}, "last_message_at", half).catch(() => []),
  ]);
  const byId = new Map();
  // Oldest first into the map: the starving end of the queue gets its turn
  // ahead of the newest arrivals rather than behind them.
  for (const c of [...(oldest || []), ...(newest || [])]) {
    if (!c?.id || !c.workspace_id) continue;
    if (CLOSED_STATUSES.includes(c.status)) continue;
    if (!byId.has(c.id)) byId.set(c.id, c);
  }
  return [...byId.values()];
}

/**
 * One tick of Customer Operations management.
 *
 * It runs BEFORE `tickSuperAgents` in `functions/advance`, because the objective
 * it creates should be planned by the manager in the same five minutes rather
 * than sit for another cron. It creates no missions itself: the objective it
 * writes is picked up by the objective tick, which owns the funnel.
 *
 * @param {object} sr
 * @param {object} [opts]
 * @param {string} [opts.caseId] route exactly one (tests, and a founder-triggered rerun)
 * @param {object|null} [opts.identity]
 * @param {number} [opts.now]
 */
export async function tickCustomerOps(sr, {
  caseId = null,
  identity = null,
  now = Date.now(),
  mailQuery = MAILBOX_WINDOW_QUERY,
} = {}) {
  if (!sr?.entities?.CustomerCase?.get) {
    // The entity is not deployed. Degrade to "no customer operations", never to
    // a 500 that takes the whole cron tick — and the mission loop — down.
    return { available: false, routed: [] };
  }

  /* The mailbox is read FIRST, so an email that arrived in the last five minutes
   * becomes a case and is routed inside this same tick rather than the next one.
   * Wrapped: a Gmail outage must not stop the cases already in the store from
   * being managed. Skipped on the targeted `caseId` rerun — that is a founder
   * re-running one case, not a poll. */
  const mail = caseId
    ? null
    : await syncMailboxes(sr, { query: mailQuery })
      .catch((e) => ({ available: true, error: e?.message ?? String(e), mailboxes: [] }));

  let candidates;
  if (caseId) {
    const one = await sr.entities.CustomerCase.get(caseId).catch(() => null);
    candidates = one?.id && !CLOSED_STATUSES.includes(one.status) ? [one] : [];
  } else {
    candidates = diversifyByWorkspace(await openCases(sr), MAX_CASES_PER_TICK);
  }

  const routed = [];
  for (const customerCase of candidates) {
    routed.push(
      await routeOneCase(sr, customerCase, { identity, now })
        .catch((e) => ({ case: customerCase.id, error: e?.message ?? String(e) })),
    );
  }
  return { available: true, routed, mail };
}

/**
 * Record the outcome of objectives that reached a terminal state IN THIS TICK.
 *
 * Why this exists as a second, targeted pass rather than being folded into
 * `tickCustomerOps`: the routing pass runs BEFORE the objective loop, so that a
 * customer who writes in has work moving in the same five minutes. But that
 * means when the objective loop then closes an objective, the routing pass has
 * already been and gone, and the customer's timeline would lag a whole tick
 * behind the verdict. This closes that gap without a second full scan — it is
 * given the objective ids the tick just finished, and reads nothing else.
 *
 * @param {object} sr
 * @param {object[]} managed the `managed` array from `tickSuperAgents`
 */
export async function recordOutcomesForManaged(sr, managed = [], { identity = null, now = Date.now() } = {}) {
  const recorded = [];
  for (const m of managed || []) {
    if (!m?.objective || !["achieved", "failed", "cancelled"].includes(m.status)) continue;
    const objective = await sr.entities.Objective?.get(m.objective).catch(() => null);
    if (objective?.source !== "customer_case" || !objective.customer_case_id) continue;
    const [ws, customerCase] = await Promise.all([
      sr.entities.Workspace.get(objective.workspace_id).catch(() => null),
      sr.entities.CustomerCase?.get(objective.customer_case_id).catch(() => null),
    ]);
    // Tenancy, re-checked rather than trusted from the pointer: a case in
    // another workspace is not this objective's case.
    if (!ws || !customerCase || customerCase.workspace_id !== objective.workspace_id) continue;
    const out = await recordCaseOutcome(sr, { ws, customerCase, identity, now }).catch(() => null);
    if (out?.recorded) recorded.push({ case: customerCase.id, objective: objective.id, state: out.state });
  }
  return recorded;
}

/** Round-robin across workspaces so one busy tenant cannot eat the budget. */
export function diversifyByWorkspace(rows, cap) {
  const byWorkspace = new Map();
  for (const r of rows) {
    const key = r.workspace_id || "__none__";
    if (!byWorkspace.has(key)) byWorkspace.set(key, []);
    byWorkspace.get(key).push(r);
  }
  const queues = [...byWorkspace.values()];
  const out = [];
  let i = 0;
  while (out.length < cap && queues.some((q) => q.length)) {
    const q = queues[i % queues.length];
    if (q.length) out.push(q.shift());
    i++;
  }
  return out;
}

/**
 * Route one case: decide, act on exactly one branch, record the outcome of any
 * objective this case already owns.
 */
export async function routeOneCase(sr, customerCase, { identity = null, now = Date.now() } = {}) {
  const ws = await sr.entities.Workspace.get(customerCase.workspace_id).catch(() => null);
  if (!ws) {
    // Fail closed and say which case. A case with no tenant is a case nobody
    // can be shown, and silently skipping it would hide a real customer.
    return { case: customerCase.id, error: "workspace_missing", route: null };
  }

  const route = routeCase(customerCase);
  const result = {
    case: customerCase.id,
    case_number: customerCase.case_number || null,
    workspace: ws.id,
    route: route.route,
    why: route.why,
    evidence: route.evidence,
    objective_id: customerCase.linked_objective_id || null,
    created_objective: false,
    outcome_recorded: false,
  };

  /* An objective this case already owns is observed first — its result belongs
   * on the customer's timeline whatever the route now says. */
  if (customerCase.linked_objective_id) {
    const recorded = await recordCaseOutcome(sr, { ws, customerCase, identity, now });
    result.outcome_recorded = Boolean(recorded?.recorded);
    if (recorded?.state) result.objective_state = recorded.state;
  }

  if (route.route === "human" || route.route === "money") {
    const patch = founderVisibilityPatch(customerCase, route);
    if (patch) {
      await sr.entities.CustomerCase.update(customerCase.id, patch).catch(() => null);
      result.made_founder_visible = true;
    }
    return result;
  }

  if (route.route !== "engineering") return result;

  /* ONE objective per case, ever — including after that objective has closed.
   *
   * The link on the case is the fast path. It is not sufficient on its own: a
   * tick that died between `Objective.create` and the link write would leave an
   * unlinked objective and create a second one on the next run, which means two
   * managers, two missions and two real Claude Code sessions on the same bug.
   * So the store is asked directly as well.
   *
   * A follow-up on a case whose objective ACHIEVED or was CANCELLED does not
   * open a second one: the first settled the matter. A `failed` objective is the
   * exception — recovery was exhausted and the customer still has the bug, so
   * blocking there was not caution, it was the case disappearing. It retries,
   * bounded by `MAX_ENGINEERING_DISPATCH_ATTEMPTS`, and the end of the retries
   * escalates rather than going quiet. The result says `already_owned` so every
   * refusal is a visible no-op, not a silent one. */
  /* ONE dedupe key, shared with the founder's button.
   *
   * `engineeringDispatchForCase` answers both halves of the question in one
   * place: is there a live Mission on this case, and is there an Objective that
   * owns it? The button used to ask only the first and this tick only the
   * second, so a founder press produced m1 with no Objective, and five minutes
   * later this branch found no Objective, made one, and delegated m2. */
  const dispatch = await engineeringDispatchForCase(sr, customerCase, { workspaceId: ws.id });
  if (dispatch.via === "objective") {
    result.objective_id = dispatch.objective.id;
    result.objective_state = dispatch.objective.status;
    result.already_owned = true;
    return result;
  }
  if (dispatch.via === "mission") {
    // The founder already started this work by hand. Opening an objective now
    // would delegate a SECOND mission for the same bug. Visible, not silent.
    result.already_dispatched = true;
    result.dispatched_via = "mission";
    result.mission_id = dispatch.mission.id;
    return result;
  }
  if (dispatch.attempts_exhausted) {
    /* Retries are bounded, and the end of them is an event. Escalating here is
     * what stops an exhausted case from becoming a case nobody works and nobody
     * mentions — the tick would otherwise just keep declining to dispatch. */
    await escalateExhaustedEngineering(sr, {
      workspace: ws,
      ownerEmail: ws.owner_email,
      members: memberEmails(ws),
      customerCase,
      failedAttempts: dispatch.failed_attempts,
    });
    result.attempts_exhausted = true;
    result.failed_attempts = dispatch.failed_attempts;
    result.escalated_to_human = true;
    return result;
  }

  const created = await createObjectiveForCase(sr, { ws, customerCase, identity, now });
  if (created.error) {
    result.error = created.error;
    // A half-made objective is still an objective. Naming it here is how the
    // `plan_missing` block that follows is traceable to the tick that caused it.
    if (created.objective_id) result.objective_id = created.objective_id;
    return result;
  }
  result.objective_id = created.objective_id;
  result.plan_id = created.plan_id;
  result.created_objective = true;
  return result;
}

/**
 * The Objective + Plan a case becomes, written under the service role.
 *
 * Deliberately NOT reachable from `workspace` as an action: `create_objective`
 * stays founder-only, and this path stays reachable only from a CustomerCase
 * row the store already holds. Those are the two origins the schema allows, and
 * there is no third door.
 */
async function createObjectiveForCase(sr, { ws, customerCase, identity, now }) {
  if (!sr?.entities?.Objective?.create || !sr?.entities?.Plan?.create) {
    return { error: "Objective/Plan entity is not deployed yet" };
  }

  // The customer's own most recent words, if the store has them. Never
  // paraphrased: the worker reads what the customer wrote.
  const messages = sr.entities.CaseMessage?.filter
    ? await sr.entities.CaseMessage.filter({ case_id: customerCase.id }, "-created_date", 5).catch(() => [])
    : [];
  const latestInbound = (messages || []).find((m) => m?.kind === "inbound")?.body || null;

  const built = objectiveFromCase(customerCase, { latestMessage: latestInbound });
  if (!built.ok) return { error: built.error };

  const members = memberEmails(ws);
  const objective = await sr.entities.Objective.create({
    ...built.objective,
    workspace_id: ws.id,
    owner_email: ws.owner_email,
    workspace_member_emails: members,
    acl_epoch: Number(ws.acl_epoch) || 0,
    evidence: [],
    tick_count: 0,
  }).catch(() => null);
  if (!objective?.id) return { error: "objective create failed" };

  const plan = await sr.entities.Plan.create({
    workspace_id: ws.id,
    objective_id: objective.id,
    owner_email: ws.owner_email,
    workspace_member_emails: members,
    acl_epoch: Number(ws.acl_epoch) || 0,
    owner_super_agent: CUSTOMER_OPS_SUPER_AGENT,
    steps: [built.step],
    revision: 0,
    revisions: [{
      revision: 0,
      at: new Date(now).toISOString(),
      reason: "added",
      detail: `Written by ${CUSTOMER_OPS_SUPER_AGENT} from customer case ${customerCase.case_number || customerCase.id}`,
    }],
    mission_ids: [],
  }).catch(() => null);
  if (!plan?.id) {
    // The objective will block with `plan_missing` on the next tick and appear
    // in the ONE judgment queue. Better a visible block than a silent no-op.
    return { objective_id: objective.id, plan_id: null, error: "plan create failed" };
  }

  await sr.entities.Objective.update(objective.id, { plan_id: plan.id }).catch(() => null);
  await sr.entities.CustomerCase.update(customerCase.id, {
    linked_objective_id: objective.id,
  }).catch(() => null);

  await note(sr, {
    ws,
    customerCase,
    identity,
    externalId: `objective:${objective.id}:opened`,
    kind: "engineering_update",
    body: [
      `${CUSTOMER_OPS_SUPER_AGENT} opened objective ${objective.id} for this case.`,
      `Outcome owned: ${built.objective.statement}`,
      `Done when: ${built.objective.target}`,
      "No mission exists yet. The Super Agent selects an employee and delegates on the next tick.",
    ].join("\n"),
  });

  return { objective_id: objective.id, plan_id: plan.id };
}

/**
 * Put the objective's REAL result on the customer's timeline — once.
 *
 * The word "resolved" is never written here. A verified fix is not a resolved
 * case: the customer has not been told anything, and no reply has been sent. So
 * a verified outcome produces a note, a mission link, and a DRAFT reply the
 * founder can send — and the case stays open until a person closes it (§38: a
 * status nobody earned is a fabricated status).
 */
export async function recordCaseOutcome(sr, { ws, customerCase, identity = null, now = Date.now() } = {}) {
  const objectiveId = customerCase?.linked_objective_id;
  if (!objectiveId || !sr?.entities?.Objective?.get) return { recorded: false };
  const objective = await sr.entities.Objective.get(objectiveId).catch(() => null);
  if (!objective || objective.workspace_id !== ws.id) return { recorded: false };
  if (!["achieved", "failed", "cancelled"].includes(objective.status)) {
    return { recorded: false, state: objective.status };
  }

  const externalId = `objective:${objective.id}:${objective.status}`;
  if (await alreadyNoted(sr, customerCase.id, externalId)) {
    return { recorded: false, state: objective.status, deduped: true };
  }

  const plan = objective.plan_id && sr.entities.Plan?.get
    ? await sr.entities.Plan.get(objective.plan_id).catch(() => null)
    : null;
  const missionIds = plan?.mission_ids || [];
  const verdicts = (objective.evidence || []).filter((e) => e?.type === "verdict");

  const patch = {};
  const linked = new Set(customerCase.linked_mission_ids || []);
  for (const id of missionIds) linked.add(id);
  if (linked.size !== (customerCase.linked_mission_ids || []).length) {
    patch.linked_mission_ids = [...linked];
  }

  let body;
  if (objective.status === "achieved") {
    patch.needs_engineering = false;
    patch.suggested_response = [
      `Hi ${customerCase.customer_name || "there"},`,
      "",
      `The issue you reported on ${customerCase.case_number || "your case"} has been fixed, and the fix `
        + "was checked independently before we told you.",
      "",
      "— Draft reply · review before sending",
      "Customer Operations (AI)",
    ].join("\n").slice(0, 8000);
    body = [
      `Objective ${objective.id} is ACHIEVED.`,
      verdicts.length
        /* Not "an independent verdict": the objective cites Verdicts by id, and
         * this plane does not record whether the worker's machine wrote one
         * (audit v2 F4). The ids are what the founder can open. */
        ? `Closed on Verdict(s): ${verdicts.map((v) => v.id).join(", ")}.`
        // Should not happen — `achieved` is only reachable through a verdict —
        // but if it ever does, say UNKNOWN rather than imply proof.
        : "No verdict citation was recorded — treat this as UNVERIFIED and check the mission.",
      missionIds.length ? `Missions: ${missionIds.join(", ")}.` : "No mission was recorded.",
      "The customer has NOT been told. A draft reply is on the case; sending it is yours.",
    ].join("\n");
  } else {
    body = [
      `Objective ${objective.id} ended ${objective.status}.`,
      objective.outcome_summary || objective.blocked_reason
        ? `Reason: ${objective.outcome_summary || objective.blocked_reason}`
        : "No reason was recorded.",
      missionIds.length ? `Missions: ${missionIds.join(", ")}.` : "No mission was recorded.",
      "The case stays open. Nothing was sent to the customer.",
    ].join("\n");
  }

  if (Object.keys(patch).length) {
    await sr.entities.CustomerCase.update(customerCase.id, patch).catch(() => null);
  }
  await note(sr, { ws, customerCase, identity, externalId, kind: "engineering_update", body, now });
  return { recorded: true, state: objective.status, missions: missionIds, verdicts: verdicts.map((v) => v.id) };
}

/* ── helpers ───────────────────────────────────────────────────────────────── */

async function alreadyNoted(sr, caseId, externalId) {
  if (!sr?.entities?.CaseMessage?.filter) return false;
  const rows = await sr.entities.CaseMessage
    .filter({ case_id: caseId, external_id: externalId }, "-created_date", 1)
    .catch(() => []);
  return Boolean((rows || []).length);
}

/**
 * One internal note on the case timeline, idempotent on `external_id` — the same
 * mechanism the Gmail ingest uses, so a re-run of the cron cannot double-post.
 */
async function note(sr, { ws, customerCase, externalId, kind, body }) {
  if (!sr?.entities?.CaseMessage?.create) return null;
  if (await alreadyNoted(sr, customerCase.id, externalId)) return null;
  return sr.entities.CaseMessage.create({
    case_id: customerCase.id,
    workspace_id: ws.id,
    owner_email: ws.owner_email,
    member_emails: memberEmails(ws),
    kind,
    channel: "internal",
    author_name: "Customer Operations Super Agent",
    author_email: CUSTOMER_OPS_SUPER_AGENT,
    body: String(body).slice(0, 16000),
    external_id: externalId,
  }).catch(() => null);
}

function memberEmails(ws) {
  const set = new Set(ws?.member_emails || []);
  if (ws?.owner_email) set.add(ws.owner_email);
  return [...set];
}
