/**
 * The model lane — the ONE place this plane may call an LLM.
 *
 * Stage 5 (2026-08-29). Until today the product made zero model calls, by
 * decision; this module is the deliberate end of that, and it ends narrowly.
 * Two uses, one lane:
 *
 *   · NAMING — friendly labels for company-map areas. Inferred, and marked so.
 *   · LANGUAGE — free prose in chat becomes a PROPOSED typed command that
 *     fills the composer. The founder's send is the declared intent
 *     (MEMO-ROUTING Q1: intent is declared, never inferred — the model may
 *     draft the declaration, never make it).
 *
 * What the model may NEVER do here, and the shape of this module enforces:
 *   · write a Verdict, a status word, or any effect — nothing in this file
 *     touches the database;
 *   · answer a fact question the ledger can answer — the facts path
 *     (founder-query-edge, employee-chat-facts) never imports this;
 *   · be trusted — every output is validated against a closed grammar or a
 *     closed schema, and an output that does not fit is REFUSED, not repaired.
 *
 * DARK UNTIL ARMED — the Stripe pattern (stripe-checkout.ts): real code, no
 * keys. Without SESSIONTWIN_ANTHROPIC_KEY in the function's secrets every
 * caller gets a named refusal, and the founder arms it with one secret. Cost
 * stays on OUR bill, which is why NOW.md §2's law ("our cloud LLMs — keep
 * ~$0") picks the default model: the small one. The founder may override with
 * SESSIONTWIN_MODEL_LANE_MODEL; the law is theirs, and so is the override.
 */
import { sliceChars } from "./char-length.ts";

export const MODEL_LANE_ENV_KEYS = Object.freeze({
  apiKey: "SESSIONTWIN_ANTHROPIC_KEY",
  model: "SESSIONTWIN_MODEL_LANE_MODEL",
});

/** NOW.md §2: the brain must not need a frontier model. Overridable, theirs. */
export const MODEL_LANE_DEFAULT_MODEL = "claude-haiku-4-5";

/** One lane, hard ceilings. A drafting call is a sentence, not an essay. */
export const MODEL_LANE_MAX_TOKENS = 300;
export const MODEL_LANE_TIMEOUT_MS = 10_000;

type Getenv = (k: string) => string | undefined;
const denoEnv: Getenv = (k) => {
  try {
    // deno-lint-ignore no-explicit-any
    return (globalThis as any).Deno?.env?.get?.(k);
  } catch {
    return undefined;
  }
};

export function modelLaneConfigured(getenv: Getenv = denoEnv): { configured: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!String(getenv(MODEL_LANE_ENV_KEYS.apiKey) || "").trim()) {
    missing.push(MODEL_LANE_ENV_KEYS.apiKey);
  }
  return { configured: missing.length === 0, missing };
}

/* ── THE METER: what one call actually was, as opposed to what it produced ───
 *
 * Added 2026-09-04. Until today this module was the only place the product
 * calls an LLM, it was ARMED on the live plane, and NOTHING ANYWHERE RECORDED
 * THAT A CALL HAPPENED — no table, no counter, no log. The founder asked
 * whether to move to cheaper models and the honest answer was that there is no
 * number to improve.
 *
 * WHAT IS RECORDED IS WHAT THE RESPONSE CARRIED, AND NOTHING ELSE. §38 treats
 * an estimate presented as a measurement as a defect, so:
 *
 *   · `input_tokens` / `output_tokens` are read off `usage` in the response
 *     body, which the Messages API returns on every 2xx. They are NOT derived
 *     from prompt length, and they are NOT zero when absent — they are `null`,
 *     which means NOT_MEASURED. A timeout costs tokens nobody can count; a `0`
 *     there would be a measurement saying the call was free.
 *   · `model_served` is the `model` field of the RESPONSE — what the API says
 *     it actually ran. It is deliberately separate from `model_requested`,
 *     which is our own env var. `os-brief-edge.ts:812` already draws that line
 *     for the mission ledger ("requested / agent-claimed names are not a
 *     fallback — they are self-report"); this is the same line, drawn here.
 *   · There is NO dollar figure, at all. The response carries no price, this
 *     repository holds no price table, and tokens × a list price nobody looked
 *     up is exactly the fiction `mission_outcomes.cost_usd` refuses. The
 *     founder divides by a price the user reads from the invoice; this module does
 *     not invent one for them.
 *
 * THE OUTCOME IS THE COUNTER, NOT THE SUCCESS. A call that timed out, that came
 * back 429, or whose text the decider threw away all cost the same tokens as
 * one that worked. Every one of them gets a meter, and the outcome word says
 * which it was — because a counter that only counts successes undercounts
 * spend, and a number that undercounts spend is worse than no number.
 *
 * This block adds NO database, NO client and NO import. The cage in the header
 * still holds: nothing in this file touches a table. The meter is a VALUE
 * returned to the caller, and `_shared/model-lane-meter.ts` — a different
 * module, reached only from the workspace handler — is what stores it.
 */

/** The closed vocabulary for how one lane attempt ended. */
export const MODEL_LANE_OUTCOMES = Object.freeze(
  ["unconfigured", "timed_out", "transport_failed", "http_error", "empty_text", "ok"] as const,
);

export type ModelLaneOutcome = typeof MODEL_LANE_OUTCOMES[number];

/**
 * The outcomes in which an HTTP request ACTUALLY LEFT THIS PLANE — i.e. the
 * ones that may have cost money. Exported rather than re-derived by each
 * reader: "did this spend anything" is one question and it gets one answer.
 *
 * `unconfigured` is the only word absent, and that is the whole point of it:
 * the lane refused before `fetch`, so the cost is PROVABLY zero rather than
 * unknown. That distinction is why there is no `request_sent` column anywhere —
 * a column that is `true` in every row measures nothing, and this list carries
 * the same fact without the dead weight.
 */
export const MODEL_LANE_OUTCOMES_THAT_SPENT = Object.freeze(
  ["timed_out", "transport_failed", "http_error", "empty_text", "ok"] as const,
);

export type LaneMeter = {
  outcome: ModelLaneOutcome;
  /** The model name we SENT. Our own env — a request, not a measurement of what ran. */
  model_requested: string | null;
  /** The model the RESPONSE named. `null` when no JSON body arrived. */
  model_served: string | null;
  /** The `max_tokens` ceiling actually on the wire — 8 for routing, 300 otherwise. */
  max_tokens: number | null;
  /** `null` when no response arrived at all (timeout, DNS, TLS). */
  http_status: number | null;
  /** `usage.input_tokens` as carried. `null` is NOT_MEASURED and never 0. */
  input_tokens: number | null;
  /** `usage.output_tokens` as carried. `null` is NOT_MEASURED and never 0. */
  output_tokens: number | null;
  /** `stop_reason` as carried — `max_tokens` here is the ceiling truncating an answer. */
  stop_reason: string | null;
  /**
   * Milliseconds from just before `fetch` to the moment this outcome was known.
   * Measured here with the wall clock, so a clock adjustment mid-call would
   * distort one row; it is not corrected for, and it is not a latency claim
   * about the deployed function, only about this call.
   */
  wall_ms: number | null;
};

/** A meter with the outcome set and every measurement absent. */
export function emptyLaneMeter(outcome: ModelLaneOutcome): LaneMeter {
  return {
    outcome,
    model_requested: null,
    model_served: null,
    max_tokens: null,
    http_status: null,
    input_tokens: null,
    output_tokens: null,
    stop_reason: null,
    wall_ms: null,
  };
}

/** A count the response actually carried, or `null`. Never 0 for "absent". */
function reportedCount(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  return Math.trunc(v);
}

/** A short string the response actually carried, or `null`. */
function reportedText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? sliceChars(s, max) : null;
}

type LaneBody = {
  content?: Array<{ type?: string; text?: string }>;
  model?: unknown;
  stop_reason?: unknown;
  usage?: { input_tokens?: unknown; output_tokens?: unknown };
};

export type LaneResult =
  | { ok: true; text: string; model: string; meter: LaneMeter }
  | { ok: false; error: string; reason: string; status?: number; meter: LaneMeter };

/**
 * One call. Raw HTTP on purpose — the house pattern for third parties
 * (stripe-checkout, repo-observe): hard-coded origin, manual redirect, a
 * deadline, and no SDK surface an edge bundle has to carry.
 *
 * Every return path carries a `meter`, including the failures. That is not
 * tidiness: the failure paths are the ones a success-only counter loses.
 */
export async function callModelLane(
  opts: { system: string; prompt: string; maxTokens?: number; getenv?: Getenv; fetchImpl?: typeof fetch },
): Promise<LaneResult> {
  const getenv = opts.getenv || denoEnv;
  const armed = modelLaneConfigured(getenv);
  if (!armed.configured) {
    return {
      ok: false,
      reason: "model_lane_unconfigured",
      error: `model lane is dark — set ${armed.missing.join(", ")} to arm it`,
      // Nothing was requested and nothing left, so every field stays absent.
      meter: emptyLaneMeter("unconfigured"),
    };
  }
  const model = String(getenv(MODEL_LANE_ENV_KEYS.model) || "").trim() || MODEL_LANE_DEFAULT_MODEL;
  const maxTokens = Math.min(Number(opts.maxTokens) || MODEL_LANE_MAX_TOKENS, MODEL_LANE_MAX_TOKENS);
  const meter = emptyLaneMeter("transport_failed");
  meter.model_requested = model;
  meter.max_tokens = maxTokens;
  const doFetch = opts.fetchImpl || fetch;
  const startedAt = Date.now();
  let res: Response;
  try {
    res = await doFetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(MODEL_LANE_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "x-api-key": String(getenv(MODEL_LANE_ENV_KEYS.apiKey)),
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        system: opts.system,
        messages: [{ role: "user", content: opts.prompt }],
      }),
    });
  } catch (e) {
    meter.wall_ms = Date.now() - startedAt;
    /* Timeout vs any other transport failure, and this one can be said with
     * certainty rather than guessed: the ONLY AbortSignal on this request is
     * `AbortSignal.timeout(MODEL_LANE_TIMEOUT_MS)` above, so an abort reaching
     * here IS the deadline. Runtimes spell it `TimeoutError` (the spec) or
     * `AbortError` (older fetch implementations); both mean the same event on
     * this one call site. Anything else stays `transport_failed` — a bucket we
     * cannot name is not renamed into one we can. */
    const name = e && typeof e === "object" && "name" in e
      ? String((e as { name?: unknown }).name || "")
      : "";
    meter.outcome = name === "TimeoutError" || name === "AbortError" ? "timed_out" : "transport_failed";
    const why = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: "model_lane_failed", error: `model lane unreachable: ${why}`, meter };
  }
  meter.http_status = res.status;
  if (!res.ok) {
    meter.wall_ms = Date.now() - startedAt;
    /* No `usage` is read here on purpose. An error body does not carry one, and
     * the status is the honest measurement: a 429 spent nothing, a 5xx after
     * generation may have spent everything, and `null` tokens says we do not
     * know which — which is true. */
    meter.outcome = "http_error";
    return {
      ok: false,
      reason: "model_lane_failed",
      status: res.status,
      error: `model lane answered ${res.status}`,
      meter,
    };
  }
  /* The deadline covers the body too. A body that could not be read is not
   * "no text": `.catch(() => null)` metered a deadline mid-body as
   * `empty_text` with tokens it never saw (F233, 2026-09-29). The same
   * reasoning as the fetch catch above names the deadline; anything else —
   * a broken stream, a 200 that is not JSON — is `transport_failed`, the
   * closed word for "the answer did not arrive", never a new one. */
  let body: LaneBody | null;
  try {
    body = await res.json() as LaneBody | null;
  } catch (e) {
    meter.wall_ms = Date.now() - startedAt;
    const name = e && typeof e === "object" && "name" in e
      ? String((e as { name?: unknown }).name || "")
      : "";
    const timedOut = name === "TimeoutError" || name === "AbortError";
    meter.outcome = timedOut ? "timed_out" : "transport_failed";
    return {
      ok: false,
      reason: "model_lane_failed",
      error: timedOut ? "model lane timed out while its answer was being read" : "model lane answer could not be read",
      meter,
    };
  }
  meter.wall_ms = Date.now() - startedAt;
  meter.model_served = reportedText(body?.model, 80);
  meter.stop_reason = reportedText(body?.stop_reason, 40);
  meter.input_tokens = reportedCount(body?.usage?.input_tokens);
  meter.output_tokens = reportedCount(body?.usage?.output_tokens);
  const text = (body?.content || [])
    .filter((b) => b?.type === "text")
    .map((b) => String(b.text || ""))
    .join("")
    .trim();
  if (!text) {
    /* A 200 that produced no usable text. It carried `usage`, so this is the
     * clearest case in the whole design: tokens MEASURED, answer thrown away. */
    meter.outcome = "empty_text";
    return { ok: false, reason: "model_lane_failed", error: "model lane returned no text", meter };
  }
  meter.outcome = "ok";
  return { ok: true, text, model, meter };
}

/* ── LANGUAGE: free prose → a proposed typed command ───────────────────────── */

/** The closed grammar a proposal must land in. The model drafts; this decides. */
const TYPED_COMMAND = /^(Schedule|Objective|Approve|Deny):\s\S.{0,300}$/;

export function proposalIsTypedCommand(s: unknown): boolean {
  const line = String(s || "").trim();
  if (!line || line.includes("\n")) return false;
  return TYPED_COMMAND.test(line);
}

export function composeCommandSystem(): string {
  return [
    "You translate a founder's free-form request into EXACTLY ONE line of a closed command grammar, or the single word NONE.",
    "Grammar (one line, nothing else):",
    "  Schedule: <what to do> / daily HH:MM",
    "  Schedule: <what to do> / <weekday> HH:MM",
    "  Objective: <statement>",
    "  Objective: <statement> / target: <measurable target>",
    "  Approve: <approval-id>    (only when the request names an id)",
    "  Deny: <approval-id>",
    "Rules: never invent ids, times default to 09:00 only when the request says a daypart like morning, keep <what to do> under 200 characters, answer NONE for anything that is not clearly one of these.",
    "Output the line only. No quotes, no explanation.",
  ].join("\n");
}

export function parseComposeProposal(raw: string): string | null {
  const line = String(raw || "").trim().split("\n")[0].trim();
  if (!line || line.toUpperCase() === "NONE") return null;
  return proposalIsTypedCommand(line) ? line : null;
}

/* ── NAMING: map areas → friendly labels (Inferred) ────────────────────────── */

export function labelAreasSystem(): string {
  return [
    "You name areas of a software repository for a business reader.",
    'Input: a JSON array of {"path", "language", "files"}.',
    'Output: ONLY a JSON array of {"path", "label"} — same paths, label is 2-4 plain words (e.g. "Billing engine", "Marketing site").',
    "Never invent paths, never add fields, never explain.",
  ].join("\n");
}

/**
 * Validate the naming output: paths must be a subset of what we sent, labels
 * short plain strings. Anything else is refused whole — a half-valid answer
 * from a model is not merged (§38: trimming would certify the rest).
 */
export function parseAreaLabels(raw: string, sentPaths: string[]): Array<{ path: string; label: string }> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(raw || "").trim());
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || !parsed.length) return null;
  const allowed = new Set(sentPaths.map(String));
  const out: Array<{ path: string; label: string }> = [];
  for (const row of parsed) {
    if (!row || typeof row !== "object") return null;
    const path = String((row as Record<string, unknown>).path || "");
    const label = String((row as Record<string, unknown>).label || "").trim();
    if (!allowed.has(path)) return null;
    if (!label || label.length > 40 || /[<>{}]/.test(label)) return null;
    out.push({ path, label });
  }
  return out;
}

/* ── ROUTING: free prose → one closed question kind ────────────────────────── */

/**
 * Stage 6 (2026-09-04). The third use, and the narrowest of the three.
 *
 * NOW.md §4 row 3 named the chat as "the widest gap between what 'employee'
 * promises and what runs". Stage 1 closed part of it: a question is answered
 * from the ledger by `src/lib/employee-chat-facts.js`. But that module reaches
 * its four answers through a regex ladder, and a founder who phrases a
 * question any other way — or in Hebrew, or with a typo — falls past it into
 * `founder_query`, whose fallback names five company topics and answers
 * nothing about the employee the user is talking to. That fall is what "the chat
 * feels dead" is, mechanically.
 *
 * So the model ROUTES and the ledger ANSWERS. This half takes their sentence and
 * returns ONE WORD from a closed set — the name of a deterministic answer that
 * already exists — or nothing. It never sees a mission row, never writes a
 * sentence the founder reads, never produces a number, a status word or a
 * Verdict. Exactly the rule the LANGUAGE half already carries, moved from
 * commands to questions: the model may draft the declaration, never make it.
 *
 * The set is deliberately the four kinds `classifyEmployeeQuestion` can
 * answer and no more. A fifth word here would be a route to a reply that does
 * not exist, which is the failure mode this whole file is shaped against.
 */
export const ROUTE_KINDS = Object.freeze(
  ["why_failed", "steps", "cost", "working_on"] as const,
);

export type RouteKind = typeof ROUTE_KINDS[number];

export function routeQuestionSystem(): string {
  return [
    "A founder is talking to one AI employee about one piece of work.",
    "Decide which SINGLE fact the user is asking for, and answer with EXACTLY ONE of these words:",
    "  why_failed   — why the work failed, stopped, errored or was refused",
    "  steps        — what the employee actually did, which steps ran",
    "  cost         — what the work cost, how long it took, how much was spent",
    "  working_on   — what is happening now, status, progress",
    "  none         — anything else, including a new instruction or a question about the company",
    "The message may be in any language. Answer with the one word only — no punctuation, no explanation.",
  ].join("\n");
}

/**
 * The model proposes a word; this decides. One bare token from the closed set,
 * or null. "none", a sentence, a near-miss and an invented kind are all null —
 * never repaired into the closest match, because a repaired route answers a
 * question the user did not ask with a row that does not bear on it.
 */
export function parseQuestionRoute(raw: string): RouteKind | null {
  const token = String(raw || "").trim().split("\n")[0].trim().replace(/[.\s]+$/, "").toLowerCase();
  if (!token || /\s/.test(token)) return null;
  return (ROUTE_KINDS as readonly string[]).includes(token) ? token as RouteKind : null;
}
