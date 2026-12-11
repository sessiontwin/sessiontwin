/**
 * THE ONE METERED THING IN THIS PRODUCT, MADE MEASURABLE.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS EXISTS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `_shared/model-lane.ts` is the only place this plane calls an LLM. It is
 * ARMED on the live plane (`model_lane_status` returns `model_lane_configured:
 * true`; `bin/check-secrets.js` confirms `SESSIONTWIN_ANTHROPIC_KEY` is set).
 * And as of this morning NOTHING ANYWHERE RECORDED THAT A CALL HAPPENED — no
 * table, no counter, no log line. The founder asked whether to move to cheaper
 * open models and the only honest answer was that there is no number to
 * improve. The only measured per-call figure in the whole tree is one
 * `claude -p` run from 2026-08-10 quoted in `stwin/src/observe.js`; the
 * `$100/month` line in a strategy document is prose, not a measurement.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE FOUR RULES THIS MODULE IS SHAPED BY
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 1. IT RECORDS WHAT HAPPENED, NOT WHAT WAS INTENDED. A call that timed out,
 *    came back 429, returned an empty body, or produced text the decider threw
 *    away is a call that cost tokens. Every one of them writes a row, and
 *    `outcome` says which it was. A counter that only counts successes
 *    undercounts spend, and a number that undercounts spend is worse than none.
 *
 * 2. IT DISTINGUISHES THE THREE USES. LANGUAGE, NAMING and ROUTING have
 *    different ceilings (300 output tokens; 8 for routing) and different
 *    frequencies — routing fires on a chat message the regex ladder missed,
 *    naming fires once per company-map render. One aggregate cannot tell them
 *    which to worry about. `lane_use` is a CLOSED list here, unlike
 *    `mission_outcomes.workflow_kind` which deliberately refused a CHECK: that
 *    column had no measured vocabulary, this one does — the three uses are
 *    enumerated and ratcheted at exactly three call sites by
 *    `the-model-drafts-and-never-decides.test.mjs` ("exactly three call sites
 *    in workspace").
 *
 * 3. IT IS NOT A NEW FABRICATION SURFACE. Token counts are read off `usage` in
 *    the response body — the API returns them — and are `null`, never `0`,
 *    when the response did not carry them. There is NO dollar column: the
 *    response carries no price, this repository holds no price table, and
 *    tokens × a list price nobody looked up is the fiction §38 names and
 *    `mission_outcomes.cost_usd` already refused. `cost_usd` is NOT_MEASURED
 *    and this surface says so by name rather than by omission.
 *
 * 4. IT CANNOT SLOW OR BREAK THE LANE. See the next block — it is the hardest
 *    of the four and the one worth reading before trusting any of this.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * HOW "IT CANNOT BREAK THE LANE" IS GUARANTEED, MECHANISM BY MECHANISM
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   · IT CANNOT THROW. `recordModelLaneCall` has its entire body inside one
 *     try/catch and resolves to a status word on every path. `await`ing it
 *     therefore cannot throw either, so no handler needs a guard around it and
 *     no handler can forget one.
 *
 *   · THE SWALLOW IS NOT SILENT, which is the other half of that rule.
 *     `stwin/CLAUDE.md` rule 11 — a check that ceases to exist is worse than
 *     one that fails — applies to recorders too: a `catch {}` here would make
 *     the meter quietly stop metering and the founder would read a falling
 *     token count as a saving. So every failure returns a NAMED status, and the
 *     three handlers put it on the wire as `metered: false, meter_status: "…"`.
 *     A meter that stopped working is visible in the same response as the
 *     answer it failed to meter.
 *
 *   · IT CANNOT BREAK AN UNMIGRATED DEPLOYMENT. The migration is
 *     `20260906120000_the_meter_that_was_written_before_it_had_a_table.sql`,
 *     and it is applied only when the founder runs `supabase db push` — an
 *     agent never does. Until then the live table DOES NOT EXIST, and
 *     `isMissingModelLaneCallsRelation` turns that into
 *     `meter_relation_missing` while the founder's proposal, label or route is
 *     returned exactly as before. Same shape as `isMissingPoliciesRelation`
 *     and `isMissingFounderRulingsRelation`.
 *
 *     CORRECTED: this paragraph used to say "the migration is written and
 *     NOT applied" while `grep -l model_lane_calls supabase/migrations/`
 *     returned nothing — no migration had ever been written (measured
 *     2026-09-06, and again 2026-09-17 on a branch cut before that migration
 *     landed), so every call on every deployment resolved to
 *     `meter_relation_missing` and the meter had metered nothing since it
 *     shipped. `a-meter-that-writes-to-no-table-meters-nothing.test.mjs` now
 *     executes this writer against the columns parsed out of that migration,
 *     so the sentence above cannot go false again without a red test.
 *
 *   · IT CANNOT CHANGE THE ANSWER. The handler computes its response payload
 *     from the lane result and the validator BEFORE the meter is called; the
 *     meter contributes two diagnostic fields and nothing else. There is no
 *     branch anywhere in which a meter failure alters a proposal, a label or a
 *     route.
 *
 *   · LATENCY: one INSERT, awaited, against the same project the handler is
 *     already talking to, on a path whose own budget is a 10s model call. It is
 *     NOT free and this module does not claim it is. What it is NOT is
 *     unbounded: one row, no select, no RPC, no second round trip.
 *     `EdgeRuntime.waitUntil` would move it off the response path entirely and
 *     is deliberately NOT used — nothing in this repository executes a deployed
 *     function, so "the write still lands after the response returns" would be
 *     an unverifiable claim, and a meter that MIGHT drop rows is a meter that
 *     undercounts spend, which is rule 1. The actual added milliseconds on the
 *     deployed plane are NOT_MEASURED.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHERE THE CAGE MOVED, AND WHERE IT DID NOT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `model-lane.ts`'s header promises "nothing in this file touches the database"
 * and a test asserts it. That is still true and this module is why: the lane
 * returns a `LaneMeter` VALUE and this module — imported by the workspace
 * handler, never by the lane — is the only thing that stores one. The one table
 * name this module may ever write is `MODEL_LANE_CALLS_TABLE`, and that is an
 * assertable property, not a promise.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import {
  MODEL_LANE_OUTCOMES,
  MODEL_LANE_OUTCOMES_THAT_SPENT,
  type LaneMeter,
  type ModelLaneOutcome,
} from "./model-lane.ts";
import { sliceChars } from "./char-length.ts";

/** The only table this module may write. */
export const MODEL_LANE_CALLS_TABLE = "model_lane_calls";

/**
 * The three uses, closed. Each is one `callModelLane` site in
 * `workspace/index.ts`, and that count is itself ratcheted at 3.
 */
export const MODEL_LANE_USES = Object.freeze(
  ["language", "naming", "routing"] as const,
);

export type ModelLaneUse = typeof MODEL_LANE_USES[number];

/**
 * What the decider did with the text, which is a DIFFERENT question from
 * whether the call worked — and the pair is the whole point of this record.
 *
 *   · `accepted` — validated, and returned to the founder.
 *   · `declined` — the model answered NONE / none. Inside the grammar, and a
 *     legitimate "not one of these". Paid for, and correctly so.
 *   · `invalid`  — outside the closed grammar, schema or set. Refused whole,
 *     never repaired. Paid for and thrown away.
 *   · `null`     — the lane produced no text to decide on.
 *
 * `invalid` per use per model is the number that answers the question this
 * whole file was built for: a cheaper model that raises the invalid rate is not
 * cheaper, and until now nothing could have shown that either way.
 */
export const MODEL_LANE_DECISIONS = Object.freeze(
  ["accepted", "declined", "invalid"] as const,
);

export type ModelLaneDecision = typeof MODEL_LANE_DECISIONS[number];

/** Every status `recordModelLaneCall` can resolve to. `recorded` is the only success. */
/* Not exported (debt D5): read only for the type below. */
const MODEL_LANE_METER_STATUSES = Object.freeze([
  "recorded",
  "meter_no_client",
  "meter_no_workspace",
  "meter_bad_input",
  "meter_relation_missing",
  "meter_write_failed",
] as const);

export type ModelLaneMeterStatus = typeof MODEL_LANE_METER_STATUSES[number];

export type MeterOutcome = { metered: boolean; meter_status: ModelLaneMeterStatus };

/**
 * How many rows one `model_lane_usage` read may consider. See
 * `summarizeModelLaneCalls`. Never above PostgREST's `max_rows`
 * (`supabase/config.toml` [api], 1000 — Supabase's default): the server
 * answers at most that many rows whatever `.limit()` asks for, so a cap of
 * 5000 read a full 1000-row page as an uncapped window (F191).
 */
export const MODEL_LANE_USAGE_ROW_CAP = 1000;

/**
 * The table is not there. Same signals `isMissingPoliciesRelation` uses, and
 * the same reason: until `supabase db push` runs, this is the LIVE state.
 */
export function isMissingModelLaneCallsRelation(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  return (
    code === "42P01"
    || code === "PGRST205"
    || msg.includes("schema cache")
    || msg.includes("could not find the table")
    || (msg.includes(MODEL_LANE_CALLS_TABLE) && msg.includes("does not exist"))
  );
}

export type ModelLaneCallRow = {
  workspace_id: string;
  lane_use: ModelLaneUse;
  outcome: ModelLaneOutcome;
  decision: ModelLaneDecision | null;
  model_requested: string | null;
  model_served: string | null;
  max_tokens: number | null;
  http_status: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  stop_reason: string | null;
  wall_ms: number | null;
};

function count(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  return Math.trunc(v);
}

function short(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/[\n\r]+/g, " ");
  return s ? sliceChars(s, max) : null;
}

function isUse(v: unknown): v is ModelLaneUse {
  return (MODEL_LANE_USES as readonly string[]).includes(String(v));
}

function isOutcome(v: unknown): v is ModelLaneOutcome {
  return (MODEL_LANE_OUTCOMES as readonly string[]).includes(String(v));
}

function isDecision(v: unknown): v is ModelLaneDecision {
  return (MODEL_LANE_DECISIONS as readonly string[]).includes(String(v));
}

/** Did this outcome put a request on the wire — i.e. could it have cost money? */
export function outcomeSpent(outcome: unknown): boolean {
  return (MODEL_LANE_OUTCOMES_THAT_SPENT as readonly string[]).includes(String(outcome));
}

/**
 * The row, built from the meter and nothing else. PURE — no client, no clock,
 * no I/O — so a test can execute it and read exactly what would be stored.
 *
 * Returns `null` rather than a partial row when the identity of the call cannot
 * be established (no workspace, an unknown use, an unknown outcome). A meter
 * row that cannot say whose call it was or what kind it was is not a weaker
 * measurement, it is an uncountable one, and storing it would corrupt every
 * aggregate computed over the table afterwards.
 */
export function modelLaneCallRow(input: {
  workspaceId: unknown;
  use: unknown;
  meter: LaneMeter | null | undefined;
  decision?: unknown;
}): ModelLaneCallRow | null {
  const workspaceId = String(input.workspaceId || "").trim();
  if (!workspaceId) return null;
  if (!isUse(input.use)) return null;
  const meter = input.meter;
  if (!meter || typeof meter !== "object") return null;
  if (!isOutcome(meter.outcome)) return null;
  return {
    workspace_id: workspaceId,
    lane_use: input.use,
    outcome: meter.outcome,
    decision: isDecision(input.decision) ? input.decision : null,
    model_requested: short(meter.model_requested, 80),
    model_served: short(meter.model_served, 80),
    max_tokens: count(meter.max_tokens),
    http_status: count(meter.http_status),
    input_tokens: count(meter.input_tokens),
    output_tokens: count(meter.output_tokens),
    stop_reason: short(meter.stop_reason, 40),
    wall_ms: count(meter.wall_ms),
  };
}

/**
 * Store one row. NEVER THROWS, never rethrows, never returns a rejected
 * promise: every path — including a client that blew up mid-insert — resolves
 * to a named status. The caller uses the status for display only.
 */
export async function recordModelLaneCall(
  sr: SupabaseClient | null | undefined,
  input: { workspaceId: unknown; use: unknown; meter: LaneMeter | null | undefined; decision?: unknown },
): Promise<MeterOutcome> {
  try {
    if (!sr || typeof sr.from !== "function") {
      return { metered: false, meter_status: "meter_no_client" };
    }
    const row = modelLaneCallRow(input);
    if (!row) {
      return {
        metered: false,
        meter_status: String(input?.workspaceId || "").trim()
          ? "meter_bad_input"
          : "meter_no_workspace",
      };
    }
    const { error } = await sr.from(MODEL_LANE_CALLS_TABLE).insert(row);
    if (error) {
      return {
        metered: false,
        meter_status: isMissingModelLaneCallsRelation(error)
          ? "meter_relation_missing"
          : "meter_write_failed",
      };
    }
    return { metered: true, meter_status: "recorded" };
  } catch {
    /* Deliberate, and NOT a silent swallow: the status the caller receives is
     * `meter_write_failed`, it reaches the wire, and rule 11's real prohibition
     * is on a catch that leaves an OPTIMISTIC default. This one defaults to
     * "not metered", which is the pessimistic answer and the true one. */
    return { metered: false, meter_status: "meter_write_failed" };
  }
}

/* ── THE READER ──────────────────────────────────────────────────────────────
 *
 * A table nothing reads is dead weight — `mission_outcomes` says so about
 * itself in its own header ("NOTHING WRITES THIS TABLE … the correct move is a
 * later migration that drops it"). This is the other end of the pipe, shipping
 * in the same commit as the writer: the `model_lane_usage` action on
 * `workspace` calls `summarizeModelLaneCalls` over these rows.
 */

export type TokenTally = {
  /** Sum over `measured_calls` ONLY. Never a total that covers rows it did not see. */
  sum: number;
  /** Rows that carried a number. */
  measured_calls: number;
  /**
   * Rows that PUT A REQUEST ON THE WIRE and carried no number — spend that
   * exists and cannot be counted. This is the honesty number: a `sum` quoted
   * without it would read as complete.
   */
  unmeasured_calls: number;
};

export type UseTally = {
  calls: number;
  /** Calls in which a request left this plane; the rest provably cost nothing. */
  calls_that_spent: number;
  calls_that_sent_nothing: number;
  by_outcome: Record<string, number>;
  by_decision: Record<string, number>;
  /** Models the API said it SERVED, and how often. Only names actually seen. */
  models_served: Record<string, number>;
  input_tokens: TokenTally;
  output_tokens: TokenTally;
};

function emptyTokenTally(): TokenTally {
  return { sum: 0, measured_calls: 0, unmeasured_calls: 0 };
}

function emptyUseTally(): UseTally {
  const by_outcome: Record<string, number> = {};
  for (const o of MODEL_LANE_OUTCOMES) by_outcome[o] = 0;
  const by_decision: Record<string, number> = { undecided: 0 };
  for (const d of MODEL_LANE_DECISIONS) by_decision[d] = 0;
  return {
    calls: 0,
    calls_that_spent: 0,
    calls_that_sent_nothing: 0,
    by_outcome,
    by_decision,
    models_served: {},
    input_tokens: emptyTokenTally(),
    output_tokens: emptyTokenTally(),
  };
}

function tally(t: TokenTally, value: unknown, spent: boolean): void {
  const n = count(value);
  if (n === null) {
    if (spent) t.unmeasured_calls += 1;
    return;
  }
  t.sum += n;
  t.measured_calls += 1;
}

/**
 * Aggregate rows into the shape the founder's question needs. PURE.
 *
 * ZEROS HERE ARE CLAIMS, NOT SILENCES, and the distinction is the same one
 * `mission_outcomes.human_touches` draws: the window was counted and this
 * outcome did not occur in it. That is why every outcome word and every
 * decision word appears with a real count while `models_served` lists only
 * names actually seen — we know the closed vocabularies, we do not know the
 * universe of model names, and a `0` for a model nobody ran would be inventing
 * an observation.
 */
export function summarizeModelLaneCalls(
  rows: Array<Record<string, unknown>> | null | undefined,
  opts: {
    windowHours?: number | null;
    since?: string | null;
    rowCap?: number;
    /** The window's exact row count, read beside the rows; null when unread. */
    windowRows?: number | null;
  } = {},
) {
  const list = Array.isArray(rows) ? rows : [];
  const rowCap = count(opts.rowCap) || MODEL_LANE_USAGE_ROW_CAP;
  const windowRows = count(opts.windowRows);
  const by_use: Record<string, UseTally> = {};
  for (const u of MODEL_LANE_USES) by_use[u] = emptyUseTally();
  const totals = emptyUseTally();
  let unattributed = 0;

  for (const raw of list) {
    const use = raw?.lane_use;
    const outcome = String(raw?.outcome || "");
    const spent = outcomeSpent(outcome);
    /* Both halves of the identity must be readable. A row with an unknown
     * `lane_use` OR an unknown `outcome` is counted as unattributed rather than
     * half-counted: half-counting is how `calls` and `sum(by_outcome)` drift
     * apart and an aggregate starts lying while every number in it looks fine.
     * Unreachable while the two CHECK constraints hold — which is precisely
     * why it must be visible if one ever does not. */
    const bucket = isUse(use) && isOutcome(outcome) ? by_use[use] : null;
    if (!bucket) {
      unattributed += 1;
      continue;
    }
    for (const t of [bucket, totals]) {
      t.calls += 1;
      if (spent) t.calls_that_spent += 1;
      else t.calls_that_sent_nothing += 1;
      t.by_outcome[outcome] += 1;
      const decision = raw?.decision;
      t.by_decision[isDecision(decision) ? decision : "undecided"] += 1;
      const served = short(raw?.model_served, 80);
      if (served) t.models_served[served] = (t.models_served[served] || 0) + 1;
      tally(t.input_tokens, raw?.input_tokens, spent);
      tally(t.output_tokens, raw?.output_tokens, spent);
    }
  }

  return {
    window_hours: typeof opts.windowHours === "number" ? opts.windowHours : null,
    since: typeof opts.since === "string" ? opts.since : null,
    rows_counted: list.length,
    row_cap: rowCap,
    rows_in_window: windowRows,
    /* At the cap the answer covers the most recent `rowCap` calls and NOT the
     * window asked for. Said rather than implied — a truncated total presented
     * as a window total is the same defect as a sum quoted without its
     * unmeasured count. A window counted larger than the rows that came back
     * is the same cut made by the server's page, not by us. */
    rows_capped: list.length >= rowCap || (windowRows !== null && windowRows > list.length),
    rows_unattributed: unattributed,
    totals,
    by_use,
    /**
     * Named, not omitted. `honest-display.js` exports NOT_MEASURED for exactly
     * this: a caller that finds no `cost_usd` key might supply a `$0`; a caller
     * that finds this list cannot mistake the silence for a zero.
     */
    not_measured: ["cost_usd", "cache_read_tokens", "cache_creation_tokens"],
  };
}
