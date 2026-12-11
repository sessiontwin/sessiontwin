/**
 * THE COMPANY IN ONE SHAPE — the pure half of the `company_state` read.
 *
 * Company OS stage 3 (docs/loop/COMPANY-OS-PLAN.md): one workspace action that
 * answers "how is my company" in one object — objectives, people and AI
 * employees, decisions waiting, money, machines, and what changed since them
 * previous read — so the Daily Brief and Needs You stop stitching ten calls.
 *
 * This file builds that object from bodies that were ALREADY READ by the
 * handlers that own them. It reads nothing itself: no client, no Deno.env, no
 * clock (`nowMs` is handed in), no Stripe. So every rule below is executed by
 * supabase/test/company-state-composes-one-shape.test.mjs under Node, without
 * a database, before any handler depends on it.
 *
 *   workspace   the full `workspaces` row
 *   os          the verbatim body of the `os` action (workspace/index.ts);
 *               `os.sales` feeds `revenue` (see "revenue" below)
 *   health      the verbatim body of `connection_health`, or null if it failed
 *   seatArming  employeeSeatArming(readStripeEnv()) — the caller reads the env
 *
 * ── ONE DERIVATION PER QUESTION, IMPORTED, NEVER COPIED ─────────────────────
 *   · the run allowance is `runsAllowance` (plan-limits.ts) plus
 *     `verification_consulted: false` — exactly billing's `usage` object;
 *   · the heartbeat is `workerPulse` (worker-pulse.ts) — exactly how
 *     `worker_pulse` derives it;
 *   · "online" is `ENV_ONLINE_MS` (connection-health-edge.ts);
 *   · live employees are `liveEmployeeCount` and seats are
 *     `seatsBeyondIncluded` — exactly what billing's `seatStatus` counts.
 *
 * ── §38: UNKNOWN IS A VALUE, ZERO IS A MEASUREMENT ──────────────────────────
 * A section whose source was not read is `{state: "unknown", reason}`. A field
 * whose source was not read is the string "unknown". Never 0, never [] — an
 * empty list here means the read happened and found nothing.
 *
 * ── WHAT "CHANGED" CAN AND CANNOT SAY ───────────────────────────────────────
 * `changes` lists the ids whose newest timestamp is strictly later than the
 * caller's cursor. A row that carries no timestamp cannot be placed on either
 * side of the cursor; it is listed under `undated`, never silently "unchanged",
 * and it makes the answer inexact. Today the `os` body's Needs You items carry
 * no `created_at` (judgment.ts builds them without one), so on the live shape
 * every open decision lands in `needs_you.undated` until the `os` handler
 * hands the approval's timestamp through. That is reported, not papered over.
 */
import { ENV_ONLINE_MS } from "./connection-health-edge.ts";
import { liveEmployeeCount, seatBilledWorkspace } from "./employee-seats.ts";
import { runsAllowance } from "./plan-limits.ts";
import { type EmployeeSeatArming, seatsBeyondIncluded } from "./stripe-checkout.ts";
import { workerPulse } from "./worker-pulse.ts";

export const COMPANY_STATE_SCHEMA = "company_state.v1";
export const COMPANY_STATE_UNKNOWN = "unknown";

type Row = Record<string, unknown>;
type Unknown = typeof COMPANY_STATE_UNKNOWN;
type UnknownSection = { state: Unknown; reason: string };

const unknownSection = (reason: string): UnknownSection => ({ state: COMPANY_STATE_UNKNOWN, reason });

/** Mission statuses that mean an employee is on it right now. */
export const WORKING_MISSION_STATUSES = Object.freeze(["running", "claimed", "verifying"]);

export type CompanyStateCursor =
  | { ok: true; since: string | null }
  | { ok: false; error: string; reason: "company_state_cursor_invalid" };

/**
 * The cursor the user sends back: the `cursor` of their previous read. Absent or null
 * is a first read. Anything else must be a string `Date.parse` can read — a
 * number, a boolean or an object is refused rather than coerced, because
 * `Date.parse(String(1))` is a real date in 2001 and a refused cursor is
 * better than a silently wrong "since".
 */
export function parseCompanyStateCursor(value: unknown): CompanyStateCursor {
  if (value === undefined || value === null) return { ok: true, since: null };
  if (typeof value === "string") {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return { ok: true, since: new Date(t).toISOString() };
  }
  return {
    ok: false,
    error: "since must be the cursor of a previous company_state read (an ISO timestamp), or absent",
    reason: "company_state_cursor_invalid",
  };
}

function asRows(v: unknown): Row[] | null {
  return Array.isArray(v) ? (v as Row[]) : null;
}

function parseMs(v: unknown): number | null {
  if (v == null || v === "") return null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

/** The newest of a row's named timestamps, or null when it carries none. */
function newestOf(row: Row | null | undefined, fields: readonly string[]): number | null {
  let best: number | null = null;
  for (const f of fields) {
    const t = parseMs(row?.[f]);
    if (t != null && (best == null || t > best)) best = t;
  }
  return best;
}

/** The five lists `changes` and `cursor` are computed over, and their clocks. */
const CHANGE_LISTS = Object.freeze([
  { key: "objectives", fields: ["updated_at", "created_at"], unread: "objectives_read_failed" },
  { key: "missions", fields: ["updated_at", "created_at"], unread: "missions_read_failed" },
  { key: "needs_you", fields: ["created_at"], unread: "judgment_unreadable" },
  { key: "employees", fields: ["updated_at", "created_at"], unread: "agents_read_failed" },
  { key: "machines", fields: ["last_seen_at"], unread: "environments_read_failed" },
] as const);

type ChangeKey = typeof CHANGE_LISTS[number]["key"];

function judgmentItems(os: Row): Row[] | null {
  const j = os?.judgment as Row | undefined;
  if (!j || typeof j !== "object" || j.omitted) return null;
  return asRows(j.items);
}

function changeSources(os: Row): Record<ChangeKey, Row[] | null> {
  return {
    objectives: asRows(os?.objectives),
    missions: asRows(os?.missions),
    needs_you: judgmentItems(os),
    employees: asRows(os?.agents),
    machines: asRows(os?.environments),
  };
}

function composeObjectives(os: Row) {
  const items = asRows(os?.objectives);
  if (!items) return unknownSection("objectives_read_failed");
  const management = (os?.management ?? null) as Row | null;
  const live = management?.live_objectives;
  const dl = (os?.data_limits ?? null) as Row | null;
  return {
    items,
    count: items.length,
    live: typeof live === "number" ? live : COMPANY_STATE_UNKNOWN,
    truncated: dl?.objectives_truncated === true,
  };
}

function employeeState(
  card: Row,
  missions: Row[] | null,
  waitingMissionIds: Set<string> | null,
): string {
  if (!missions) return COMPANY_STATE_UNKNOWN;
  const missionId = card?.mission_id == null ? "" : String(card.mission_id);
  if (missionId) {
    const m = missions.find((r) => String(r?.id) === missionId);
    if (m && (WORKING_MISSION_STATUSES as readonly string[]).includes(String(m.status))) return "working";
    /* Needs You unread: whether a decision waits on this mission is not known. */
    if (!waitingMissionIds) return COMPANY_STATE_UNKNOWN;
    if (waitingMissionIds.has(missionId)) return "waiting_on_you";
  }
  if (card?.hired !== true) return "not_hired";
  return "idle";
}

function composePeople(workspace: Row, os: Row) {
  const team = asRows(os?.team);
  const missions = asRows(os?.missions);
  const items = judgmentItems(os);
  const waiting = items
    ? new Set(items.map((i) => (i?.mission_id == null ? "" : String(i.mission_id))).filter(Boolean))
    : null;
  const hasSource = os?.headcount_source != null && os.headcount_source !== "";
  return {
    owner_email: workspace?.owner_email ? String(workspace.owner_email) : COMPANY_STATE_UNKNOWN,
    members: Array.isArray(workspace?.member_emails)
      ? (workspace.member_emails as unknown[]).map(String)
      : COMPANY_STATE_UNKNOWN,
    employees: team
      ? team.map((card) => ({ ...card, state: employeeState(card, missions, waiting) }))
      : unknownSection("agents_read_failed"),
    headcount: hasSource && typeof os.headcount === "number" ? os.headcount : COMPANY_STATE_UNKNOWN,
    headcount_source: hasSource ? String(os.headcount_source) : COMPANY_STATE_UNKNOWN,
  };
}

function composeNeedsYou(os: Row) {
  const j = os?.judgment as Row | undefined;
  if (!j || typeof j !== "object") return unknownSection("judgment_absent");
  if (j.omitted) return unknownSection(String(j.reason || "judgment_unreadable"));
  const items = asRows(j.items);
  if (!items) return unknownSection("judgment_unreadable");
  return { items, count: items.length, at_least: j.truncated === true };
}

function composeSeats(workspace: Row, os: Row, seatArming: EmployeeSeatArming | null | undefined) {
  if (!seatArming || typeof seatArming !== "object") return unknownSection("seat_arming_not_read");
  if (!seatArming.armed || !seatBilledWorkspace(workspace)) return { per_employee_billing: false };
  const agents = asRows(os?.agents);
  const dl = (os?.data_limits ?? null) as Row | null;
  const active: number | Unknown = agents && dl?.agents_truncated !== true
    ? liveEmployeeCount(agents)
    : COMPANY_STATE_UNKNOWN;
  return {
    per_employee_billing: true,
    included: seatArming.included,
    active,
    seats: active === COMPANY_STATE_UNKNOWN ? COMPANY_STATE_UNKNOWN : seatsBeyondIncluded(active, seatArming.included),
    /* Stripe's quantity is billing's to read (`seatStatus`); this read never calls Stripe. */
    billed_quantity: COMPANY_STATE_UNKNOWN,
    billed_quantity_absent_because: "company_state_does_not_call_stripe",
  };
}

function composeMoney(workspace: Row, os: Row, nowMs: number, seatArming: EmployeeSeatArming | null | undefined) {
  /* Exactly billing's `usage`: the same function, the same flag. */
  const runs = { ...runsAllowance(workspace, new Date(nowMs)), verification_consulted: false };
  return {
    plan: runs.plan,
    runs,
    runs_left: runs.unlimited ? "unlimited" : runs.remaining,
    seats: composeSeats(workspace, os, seatArming),
  };
}

function composeMachines(os: Row, health: Row | null | undefined, nowMs: number) {
  if (!health || typeof health !== "object" || health.error != null || health.ok === false) {
    return unknownSection("connection_health_unreadable");
  }
  const hw = (health.workspace ?? null) as Row | null;
  const cliLinked = typeof hw?.cli_linked === "boolean" ? hw.cli_linked : null;
  const envs = asRows(os?.environments);
  const environments = envs
    ? envs.map((e) => {
      const t = parseMs(e?.last_seen_at);
      return { ...e, online: t == null ? COMPANY_STATE_UNKNOWN : nowMs - t <= ENV_ONLINE_MS };
    })
    : unknownSection("environments_read_failed");
  /* The heartbeat is worker_pulse's derivation over the same rows. */
  const pulse = envs
    ? workerPulse({ environments: envs, serviceTokens: [], cliLinked: Boolean(cliLinked), nowMs })
    : null;
  return {
    connection_health: health,
    cli_linked: cliLinked ?? COMPANY_STATE_UNKNOWN,
    environments,
    last_heartbeat_at: pulse?.last_heartbeat_at ?? COMPANY_STATE_UNKNOWN,
    last_heartbeat_age_s: pulse?.last_heartbeat_age_s ?? COMPANY_STATE_UNKNOWN,
    last_heartbeat_absent_because: pulse
      ? (pulse.last_heartbeat_absent_because ?? null)
      : "environments_read_failed",
  };
}

/* ── revenue: what each employee brought in, from os.sales ─────────────────
 *
 * `os.sales` is the Brief's view of the sales tables (`salesSummaryForOs`,
 * _shared/sales-edge.ts): `{state: "known", objective, employees: [{agent_id,
 * display_name, contacted, replied, won, revenue: [{currency, amount_cents}]}],
 * ...}`, or `{state: "unknown", reason}` when a read failed.
 *
 * The section is `{per_employee, objective_progress, truncated, source}`, or
 * `{state: "unknown", reason: "sales_unreadable"}` when os.sales is absent,
 * unknown, not an object, or carries a row this composer cannot trust — never
 * zeros and never []. Rows are checked, not believed: a count must be a whole
 * number, a lead cannot be won or reply without having been contacted, and an
 * amount is whole cents in a three-letter currency. Currencies are never
 * added together.
 *
 * `objective_progress` is `null` only when the body says there is no sales
 * objective. The objective's `won` is counted from the rows given (its owner's
 * row, or every row when it has no owner — as the edge counts it); a body
 * whose own `won` disagrees with those rows is `unknown`, so a claimed number
 * can never outrun the rows that would prove it. */

type Money = { currency: string; amount_cents: number };
type SalesCounts = { contacted: number; replied: number; won: number; revenue: Money[] };
type SalesRow = SalesCounts & { agent_id: string; display_name: string };

const SALES_UNREADABLE = "sales_unreadable";
const CURRENCY_CODE = /^[A-Z]{3}$/;

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** One currency, one entry; sorted by code. null when any entry is not money. */
function readMoney(v: unknown): Money[] | null {
  if (!Array.isArray(v)) return null;
  const by = new Map<string, number>();
  for (const m of v as Row[]) {
    if (!m || typeof m !== "object") return null;
    const currency = m.currency;
    const cents = m.amount_cents;
    if (typeof currency !== "string" || !CURRENCY_CODE.test(currency) || !isCount(cents)) return null;
    const sum = (by.get(currency) ?? 0) + cents;
    if (!Number.isSafeInteger(sum)) return null;
    by.set(currency, sum);
  }
  return [...by.keys()].sort().map((currency) => ({ currency, amount_cents: by.get(currency)! }));
}

function readSalesRow(r: unknown): SalesRow | null {
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const row = r as Row;
  if (typeof row.agent_id !== "string" || row.agent_id === "") return null;
  const { contacted, replied, won } = row;
  if (!isCount(contacted) || !isCount(replied) || !isCount(won)) return null;
  /* One win per lead, credited to whoever sent its first email: a lead nobody
   * contacted cannot be won or reply for this employee. */
  if (won > contacted || replied > contacted) return null;
  const revenue = readMoney(row.revenue);
  if (!revenue) return null;
  return {
    agent_id: row.agent_id,
    display_name: typeof row.display_name === "string" && row.display_name !== ""
      ? row.display_name
      : COMPANY_STATE_UNKNOWN,
    contacted,
    replied,
    won,
    revenue,
  };
}

function objectiveProgress(objective: unknown, rows: SalesRow[], truncated: boolean) {
  if (objective === null) return null;
  if (!objective || typeof objective !== "object" || Array.isArray(objective)) {
    return unknownSection("sales_objective_unreadable");
  }
  const o = objective as Row;
  if (o.id == null || o.id === "") return unknownSection("sales_objective_unreadable");
  const target = o.target_count;
  if (typeof target !== "number" || !Number.isSafeInteger(target) || target <= 0) {
    return unknownSection("sales_objective_has_no_target");
  }
  if (truncated) return unknownSection("sales_truncated");
  const owner = o.owner_agent_id == null || o.owner_agent_id === "" ? null : String(o.owner_agent_id);
  const won = rows.filter((r) => owner == null || r.agent_id === owner).reduce((n, r) => n + r.won, 0);
  if (o.won !== undefined && o.won !== won) return unknownSection("sales_objective_won_disagrees_with_rows");
  return {
    objective_id: String(o.id),
    statement: typeof o.statement === "string" ? o.statement : COMPANY_STATE_UNKNOWN,
    target_count: target,
    won,
    remaining: Math.max(0, target - won),
  };
}

function composeRevenue(os: Row) {
  const s = os?.sales;
  if (!s || typeof s !== "object" || Array.isArray(s)) return unknownSection(SALES_UNREADABLE);
  const sales = s as Row;
  if (sales.state !== undefined && sales.state !== "known") return unknownSection(SALES_UNREADABLE);
  if (!Array.isArray(sales.employees)) return unknownSection(SALES_UNREADABLE);
  const rows: SalesRow[] = [];
  const seen = new Set<string>();
  for (const r of sales.employees as unknown[]) {
    const row = readSalesRow(r);
    if (!row || seen.has(row.agent_id)) return unknownSection(SALES_UNREADABLE);
    seen.add(row.agent_id);
    rows.push(row);
  }
  const dl = (os?.data_limits ?? null) as Row | null;
  const truncated = sales.truncated === true || dl?.sales_truncated === true;
  return {
    per_employee: rows,
    objective_progress: "objective" in sales
      ? objectiveProgress(sales.objective, rows, truncated)
      : unknownSection("sales_objective_not_read"),
    truncated,
    source: "sales" as const,
  };
}

type Revenue = ReturnType<typeof composeRevenue>;

/**
 * Each card's own sales counts, beside it, matched by agent_id. Only when the
 * revenue was read: an unread os.sales leaves the cards exactly as `os` sent
 * them, and `revenue` carries the unknown. A card with no row in a complete
 * read did nothing in sales — that is measured, and it is 0. In a cut read it
 * is unknown.
 */
function withSalesCounts(employees: unknown, revenue: Revenue) {
  if (!Array.isArray(employees) || !("per_employee" in revenue)) return employees;
  const by = new Map(revenue.per_employee.map((r) => [r.agent_id, r]));
  return (employees as Row[]).map((card) => {
    const row = by.get(card?.id == null ? "" : String(card.id));
    const sales: SalesCounts | UnknownSection = row
      ? { contacted: row.contacted, replied: row.replied, won: row.won, revenue: row.revenue }
      : revenue.truncated
      ? unknownSection("sales_truncated")
      : { contacted: 0, replied: 0, won: 0, revenue: [] };
    return { ...card, sales };
  });
}

function composeCursor(sources: Record<ChangeKey, Row[] | null>): string | null {
  let best: number | null = null;
  for (const list of CHANGE_LISTS) {
    for (const row of sources[list.key] || []) {
      const t = newestOf(row, list.fields);
      if (t != null && (best == null || t > best)) best = t;
    }
  }
  return best == null ? null : new Date(best).toISOString();
}

function anyTruncated(dl: unknown): boolean {
  if (!dl || typeof dl !== "object") return false;
  return Object.entries(dl as Row).some(([k, v]) => /_truncated$/.test(k) && v === true);
}

function composeChanges(os: Row, sources: Record<ChangeKey, Row[] | null>, since: string | null) {
  if (since == null) return { since: null, state: COMPANY_STATE_UNKNOWN, reason: "no_previous_read" };
  const sinceMs = Date.parse(since);
  const out: Record<string, unknown> = { since };
  let allRead = true;
  let anyUndated = false;
  for (const list of CHANGE_LISTS) {
    const rows = sources[list.key];
    if (!rows) {
      allRead = false;
      out[list.key] = unknownSection(list.unread);
      continue;
    }
    const changed: string[] = [];
    const undated: string[] = [];
    for (const row of rows) {
      const t = newestOf(row, list.fields);
      const id = String(row?.id ?? "");
      if (t == null) undated.push(id);
      else if (t > sinceMs) changed.push(id);
    }
    if (undated.length) anyUndated = true;
    out[list.key] = { changed, undated };
  }
  const windowSince = parseMs((os?.window as Row | undefined)?.since);
  /* A window that started after `since` could have hidden a change: inexact.
   * A data_limits that is not an object proves nothing about truncation. */
  const dlKnown = Boolean(os?.data_limits) && typeof os.data_limits === "object";
  out.exact = dlKnown && !anyTruncated(os.data_limits)
    && (windowSince == null || sinceMs >= windowSince)
    && allRead && !anyUndated;
  return out;
}

export function composeCompanyState(input: {
  workspace: Row;
  os: Row;
  health: Row | null;
  nowMs: number;
  since: string | null;
  seatArming: EmployeeSeatArming | null | undefined;
}) {
  const { workspace, os, health, nowMs, since, seatArming } = input;
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) {
    throw new RangeError(`composeCompanyState: nowMs must be a finite number, got ${String(nowMs)}`);
  }
  if (since != null && !Number.isFinite(Date.parse(since))) {
    throw new RangeError("composeCompanyState: since must come from parseCompanyStateCursor");
  }
  const body = (os && typeof os === "object" ? os : {}) as Row;
  const ws = (workspace && typeof workspace === "object" ? workspace : {}) as Row;
  const sources = changeSources(body);
  const revenue = composeRevenue(body);
  const people = composePeople(ws, body);
  return {
    schema: COMPANY_STATE_SCHEMA,
    workspace_id: ws.id == null ? COMPANY_STATE_UNKNOWN : String(ws.id),
    read_at: new Date(nowMs).toISOString(),
    objectives: composeObjectives(body),
    people: { ...people, employees: withSalesCounts(people.employees, revenue) },
    needs_you: composeNeedsYou(body),
    money: composeMoney(ws, body, nowMs, seatArming),
    machines: composeMachines(body, health, nowMs),
    revenue,
    cursor: composeCursor(sources),
    changes: composeChanges(body, sources, since),
  };
}
