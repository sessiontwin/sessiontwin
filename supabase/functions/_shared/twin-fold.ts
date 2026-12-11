/**
 * THE COMPANY-LEVEL TWIN — a deterministic fold, and the diff between two of them.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT THIS IS FOR
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Everything called "Twin" in this repository before today answers ONE
 * question — "have we been asked this before" — over decisions:
 * `stwin/src/twin.js` for effect approvals, `_shared/twin-edge.ts` for
 * approval questions, `src/lib/twin.js` recomputing the second on the client.
 *
 * None of them can answer "what is this company, and what changed since I last
 * looked", and neither could the founder's brief: `os-brief-edge.ts` composes
 * an answer from capped row windows on every request and stores NOTHING. Two
 * consecutive briefs cannot be compared, so no follow-up can ever be caused by
 * a change. That absence is the whole reason a content writer never hears that
 * engineering shipped something.
 *
 * This module is the missing half, and it is deliberately small: two pure
 * functions and a canonical serialiser.
 *
 *   foldCompany(rows)        → the company, as one state object
 *   diffTwin(prev, next)     → what changed, from a closed vocabulary
 *   canonicalTwinJson(state) → the exact bytes the digest is taken over
 *   twinDigest(state)        → sha256 hex of those bytes
 *   twinCursor(rows)         → the watermark, which is NOT part of the digest
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE THREE PROPERTIES, AND WHAT EACH ONE COSTS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 1. PURE. No client, no clock, no `Date.now()`, no I/O. `foldCompany` takes
 *    already-loaded row arrays exactly as `buildOsBriefSnapshot` does, for the
 *    same reason: a function that reads is a function a test has to mock, and
 *    a mocked fold proves nothing about the real one.
 *
 * 2. DETERMINISTIC — the property the whole design rests on. Same rows in,
 *    byte-identical JSON out, therefore the same digest. That costs three
 *    disciplines that must never be relaxed:
 *
 *      · EVERY array is sorted by a TOTAL order. Sorting by `created_at`
 *        alone is not total — two rows written in the same millisecond tie,
 *        and `Array.prototype.sort` is only guaranteed stable with respect to
 *        the input order, which is Postgres's row order, which is not
 *        guaranteed either. Every comparator here falls through to `id`.
 *      · EVERY object is serialised with sorted keys (`canonicalTwinJson`).
 *        `JSON.stringify` preserves insertion order, so two folds that built
 *        the same object in a different branch order would digest differently
 *        while being equal.
 *      · NOTHING ambient enters the state. No timestamp of the fold, no
 *        request id, no cap that could be passed differently. `computed_at`
 *        lives on the ROW, outside `state`, precisely so it cannot poison the
 *        digest.
 *
 * 3. REPLAYABLE. Because of 1 and 2, `twin_snapshots` is a cache of a
 *    function. Delete every row and the same inputs rebuild the same states
 *    with the same digests. That is what keeps this from being the "parallel
 *    version of an existing system" §40 forbids: it cannot disagree with the
 *    rows it was folded from, because it IS them.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * §38 INSIDE A FOLD: A WINDOWED COUNT IS NOT A TOTAL
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The caller reads capped windows (OS_BRIEF_CAPS: 80 missions, 40 approvals,
 * …). A count over a capped window that arrives in the state as `missions: 80`
 * is a fabricated total the moment the 81st mission exists.
 *
 * So every count here is named for what it counts — `in_window` — and every
 * windowed section carries `truncated: true | false`, which is `false` only
 * when the returned row count was strictly below the cap. `truncated: true`
 * means the true number is UNKNOWN and larger, and the UI must say so rather
 * than print the window as a headcount.
 *
 * The one place a number is `null` rather than 0 is `inference`: tokens are
 * read off an API response and are absent for a timeout, so a 0 there would be
 * a measurement saying the call was free. Same rule as
 * `mission_outcomes.cost_usd` and `model_lane_calls.input_tokens`.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY `product_changed` REQUIRES A DEPARTMENT AND WILL NOT GUESS ONE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A product change is a VERIFIED change to the product. Two halves, both
 * necessary:
 *
 *   · verified — a `verdicts` row with the word PASS. A mission that merely
 *     closed `completed` is the worker's own account of itself (§19, §21) and
 *     is not evidence of anything.
 *   · to the product — the mission belonged to `engineering`. A PASS on a
 *     content mission is a verified DOCUMENT, not a verified product change,
 *     and firing `product_changed` on it would make the content department
 *     subscribe to its own output — a loop that writes about writing.
 *
 * A mission with no department produces NO `product_changed`. That is
 * deliberate and it is the §38 answer: an unstated department is UNKNOWN, and
 * inferring "well, it had a repo and it passed, so it was probably
 * engineering" is precisely the invention this product exists not to make. The
 * cost is real — an engineering mission started without a department is
 * invisible to this delta — and it is the correct cost, because the opposite
 * error starts work nobody asked for.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHERE A MISSION'S DEPARTMENT COMES FROM, GIVEN THAT IT HAS NO SUCH COLUMN
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `public.missions` carries no `department_id`. Measured 2026-09-06: the only
 * `department_id` columns in the schema are on `agents` (20260812190000:40),
 * `objectives` (20260813010000:9) and now `department_subscriptions`. So the
 * department of a piece of work has TWO candidate sources and they answer two
 * different questions:
 *
 *   · the OBJECTIVE's department — what the work was commissioned as;
 *   · the AGENT's department — who happened to carry it out.
 *
 * `resolveDepartment` prefers the objective and falls back to the agent, and
 * `department_source` RECORDS WHICH ONE ANSWERED. Collapsing them into one
 * unlabelled string would make "engineering commissioned this" and "an
 * engineer happened to run this" indistinguishable in the one field that
 * decides whether a follow-up gets proposed — and the second is a much weaker
 * claim, because an engineer running a documentation errand is not a product
 * change.
 *
 * The order is preference, not precedence: an objective states intent and an
 * agent states staffing, and intent is what a follow-up should be caused by.
 * Neither present is `null` and `null` never fires anything.
 */
import { sliceChars } from "./char-length.ts";

/** Bump when the SHAPE of `state` changes. Two states from different folds
 *  must never be compared as though one function produced both.
 *  v2 (audit F64): `work.verified_truncated` is also true when the verified
 *  list was cut to TWIN_VERIFIED_CAP, not only when the read cap bit.
 *  v2 also carries `inference.truncated` (audit F231) and
 *  `inference.unmeasured_calls` (audit F230) — the same unreleased wave, so
 *  they ride this bump rather than taking a second one.
 *  v3 (audit v2 2026-10-20, F4): each `work.verified` entry carries
 *  `attestation` — who vouches for its verdict — so the Twin's "Verified work"
 *  can say which PASS is worker-attested. */
export const TWIN_FOLD_VERSION = "sessiontwin.twin.v3";

/**
 * The department whose verified work counts as a change to the PRODUCT.
 * Named rather than inlined because `diffTwin` and the subscription wire must
 * agree about it, and two copies of a literal is the defect `mission-kinds.ts`
 * was written to end.
 */
export const PRODUCT_DEPARTMENT = "engineering";

/** The word a verdict must carry to be evidence. Not `passed === true` — the
 *  boolean cannot distinguish FAIL from a verdict nobody could bind. */
export const VERIFIED_WORD = "PASS";

/**
 * The closed delta vocabulary. Mirrored key-for-key by the CHECK on
 * `department_subscriptions.on_delta`; a word added here is a migration first.
 */
export const TWIN_DELTA_KINDS = Object.freeze([
  "product_changed",
  "verdict_landed",
  "objective_closed",
  "approval_answered",
  "employee_hired",
  "map_refreshed",
] as const);

export type TwinDeltaKind = typeof TWIN_DELTA_KINDS[number];

/** Row windows the fold observes. Same caps as the brief, for the same
 *  reason: the two must describe the same company. */
export const TWIN_FOLD_CAPS = Object.freeze({
  missions: 80,
  verdicts: 80,
  objectives: 40,
  approvals: 40,
  agents: 80,
  repositories: 40,
  company_maps: 40,
});

/** How many verified rows the state carries. Below the verdict cap on
 *  purpose: the state is a summary, and the full ledger is one query away. */
export const TWIN_VERIFIED_CAP = 40;

export type Row = Record<string, unknown>;

export type TwinFoldInput = {
  missions?: Row[] | null;
  verdicts?: Row[] | null;
  objectives?: Row[] | null;
  approvals?: Row[] | null;
  agents?: Row[] | null;
  repositories?: Row[] | null;
  company_maps?: Row[] | null;
  /** Aggregated model-lane usage. Absent relation ⇒ omit, never zero. */
  inference?: {
    calls?: unknown;
    input_tokens?: unknown;
    output_tokens?: unknown;
    unmeasured_calls?: unknown;
    truncated?: unknown;
  } | null;
};

export type TwinVerified = {
  verdict_id: string;
  mission_id: string;
  verdict: string;
  attempt: number | null;
  evidence_count: number;
  department_id: string | null;
  /** WHERE the department came from, because `missions` has no such column and
   *  the two candidates mean different things. See `resolveDepartment`. */
  department_source: "objective" | "agent" | null;
  repo: string | null;
  head_authenticated: boolean;
  /** `verdicts.attestation`, or null when the row carries none (a row from
   *  before the column, or a plane without it). Null is never independent —
   *  `verdictRowIsIndependentlyVerified` is the reader rule. */
  attestation: "distinct_credential" | "worker_attested" | null;
};

export type TwinSnapshotState = {
  fold_version: string;
  product: {
    repositories: Array<{
      id: string;
      full_name: string | null;
      default_branch: string | null;
      language: string | null;
      has_tests: boolean | null;
      map_id: string | null;
    }>;
    truncated: boolean;
  };
  work: {
    missions_by_status: Record<string, number>;
    missions_in_window: number;
    missions_truncated: boolean;
    verified: TwinVerified[];
    verified_truncated: boolean;
  };
  objectives: {
    by_status: Record<string, number>;
    in_window: number;
    truncated: boolean;
    terminal_ids: string[];
  };
  judgment: {
    open_in_window: number;
    answered: Array<{ id: string; pattern: string | null; kind: string | null }>;
    truncated: boolean;
  };
  people: {
    employees: Array<{ id: string; department_id: string | null; status: string | null }>;
    truncated: boolean;
  };
  inference: {
    calls: number | null;
    input_tokens: number | null;
    output_tokens: number | null;
    /** v2 (audit F230): calls in the window that carried no token count
     *  (a timeout, a 5xx). Non-zero means the token sums are lower bounds. */
    unmeasured_calls: number | null;
    /** v2 (audit F231): the caller's read was capped and full, so every
     *  number above is a lower bound over the newest calls, not a total. */
    truncated: boolean;
  };
};

export type TwinDelta = {
  kind: TwinDeltaKind;
  /** The row this delta is ABOUT. Stable, so a subscription's approval
   *  pattern derived from it is stable across ticks. */
  subject_id: string;
  /** Measured facts only — never prose, never anything a model produced. */
  facts: Record<string, string | number | boolean | null>;
};

export type TwinCursor = {
  verdicts_at: string | null;
  missions_at: string | null;
  approvals_at: string | null;
  objectives_at: string | null;
  agents_at: string | null;
};

/* ── helpers ──────────────────────────────────────────────────────────────── */

function id(v: unknown): string {
  return String(v ?? "").trim();
}

function textOrNull(v: unknown, max = 200): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  return s.length > max ? sliceChars(s, max) : s;
}

function boolOrNull(v: unknown): boolean | null {
  if (v === true) return true;
  if (v === false) return false;
  return null;
}

/**
 * A count, or null when there is no count. NEVER 0 for "unknown".
 *
 * THE ABSENT CASE IS CHECKED BEFORE THE COERCION, AND THAT IS THE WHOLE
 * FUNCTION. `Number(null)` is `0` in JavaScript — not NaN — so the obvious
 * one-liner
 *
 *     const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null;
 *
 * turns every UNMEASURED value into a measured zero. Measured on the live
 * plane 2026-09-06, minutes after this shipped: `model_lane_calls` held no
 * rows, the caller correctly passed `input_tokens: null` meaning NOT_MEASURED,
 * and the stored snapshot read
 *
 *     "inference": { "calls": 0, "input_tokens": 0, "output_tokens": 0 }
 *
 * — a number on the founder's screen saying their model calls were free, in the
 * one module whose header promises the opposite. `Number(undefined)` is NaN and
 * would have been caught; `null` is the value that slips through, and `null` is
 * exactly what every "we did not measure this" path produces.
 *
 * `""` is here for the same reason: `Number("")` is also 0.
 */
function countOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

function rows(v: Row[] | null | undefined): Row[] {
  return Array.isArray(v) ? v.filter((r) => r && typeof r === "object") : [];
}

/**
 * Below the cap, strictly. Equal to the cap means the window MAY have bitten
 * and we cannot tell from here — which is `truncated: true`, i.e. UNKNOWN and
 * larger, not a total.
 */
function truncatedAt(list: unknown[], cap: number): boolean {
  return list.length >= cap;
}

/** Tally by a string field, with sorted keys so the object is canonical. */
function tallyBy(list: Row[], field: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of list) {
    const k = String(r?.[field] ?? "").trim() || "unknown";
    out[k] = (out[k] || 0) + 1;
  }
  return sortedObject(out);
}

function sortedObject<T>(o: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(o).sort()) out[k] = o[k];
  return out;
}

/** Total order: the named field, then `id`. See the header — a comparator
 *  that can tie is a comparator that makes the digest flap. */
function byFieldThenId(field: string) {
  return (a: Row, b: Row) => {
    const av = String(a?.[field] ?? "");
    const bv = String(b?.[field] ?? "");
    if (av !== bv) return av < bv ? -1 : 1;
    const ai = id(a?.id);
    const bi = id(b?.id);
    return ai === bi ? 0 : ai < bi ? -1 : 1;
  };
}

function maxTimestamp(list: Row[], field: string): string | null {
  let max: string | null = null;
  for (const r of list) {
    const t = String(r?.[field] ?? "").trim();
    if (!t) continue;
    if (max === null || t > max) max = t;
  }
  return max;
}

/* ── canonical JSON and digest ────────────────────────────────────────────── */

/**
 * The exact bytes the digest is taken over: JSON with every object's keys in
 * sorted order, recursively. `JSON.stringify` alone preserves INSERTION order,
 * so two folds that built an equal object along different branches would
 * produce different bytes and therefore different digests while describing the
 * identical company. That is not a theoretical worry — it is the same class as
 * `canonical()` in `stwin/src/log.js`, which exists for exactly this reason on
 * the mission ledger.
 *
 * Arrays keep their order: their order is already deterministic because every
 * producer here sorts with a total comparator.
 */
export function canonicalTwinJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src).sort()) out[k] = canonicalize(src[k]);
    return out;
  }
  return value;
}

/**
 * sha256 hex of the canonical bytes. Async because `crypto.subtle` is; the
 * FOLD stays synchronous so a test can execute it and read the state without
 * awaiting anything.
 */
export async function twinDigest(state: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalTwinJson(state));
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/* ── the fold ─────────────────────────────────────────────────────────────── */

/**
 * The company, folded. Pure, synchronous, total: every branch produces a
 * complete state, and an empty input produces the empty company rather than
 * throwing — a workspace with no rows yet is a real state, not an error.
 */
export function foldCompany(input: TwinFoldInput = {}): TwinSnapshotState {
  const missions = rows(input.missions);
  const verdicts = rows(input.verdicts);
  const objectives = rows(input.objectives);
  const approvals = rows(input.approvals);
  const agents = rows(input.agents);
  const repositories = rows(input.repositories);
  const maps = rows(input.company_maps);

  /* A mission is looked up by id to attach its department and repo to the
   * verdict. `verdicts` carries neither, and reading a department off the
   * verdict row is impossible — so a verdict whose mission is outside the
   * window contributes `department_id: null` and therefore never becomes a
   * `product_changed`. That is the §38 outcome and it is stated rather than
   * hidden: an unstated department is UNKNOWN, and this fold does not guess. */
  const missionById = new Map<string, Row>();
  for (const m of missions) {
    const key = id(m.id);
    if (key) missionById.set(key, m);
  }

  /* The two department sources — see the header. Built once, read per verdict. */
  const objectiveById = new Map<string, Row>();
  for (const o of objectives) {
    const key = id(o.id);
    if (key) objectiveById.set(key, o);
  }
  const agentById = new Map<string, Row>();
  for (const a of agents) {
    const key = id(a.id);
    if (key) agentById.set(key, a);
  }

  /**
   * The department of one mission, and which source said so. Objective first
   * (intent), agent second (staffing), `null` for neither — never a guess.
   */
  const resolveDepartment = (mission: Row | null): {
    department_id: string | null;
    department_source: "objective" | "agent" | null;
  } => {
    if (!mission) return { department_id: null, department_source: null };
    const objective = objectiveById.get(id(mission.objective_id));
    const fromObjective = objective ? textOrNull(objective.department_id, 40) : null;
    if (fromObjective) return { department_id: fromObjective, department_source: "objective" };
    const agent = agentById.get(id(mission.agent_id));
    const fromAgent = agent ? textOrNull(agent.department_id, 40) : null;
    if (fromAgent) return { department_id: fromAgent, department_source: "agent" };
    return { department_id: null, department_source: null };
  };

  /* The newest map per repository, by a total order, so "which map is current"
   * cannot flap between two maps written in the same millisecond. */
  const mapByRepo = new Map<string, string>();
  for (const m of [...maps].sort(byFieldThenId("created_at"))) {
    const repoId = id(m.repository_id);
    if (repoId) mapByRepo.set(repoId, id(m.id));
  }

  const verifiable = [...verdicts].filter((v) => id(v.id) && id(v.mission_id));
  const verified: TwinVerified[] = verifiable
    .sort(byFieldThenId("created_at"))
    .map((v) => {
      const mission = missionById.get(id(v.mission_id)) || null;
      const evidence = Array.isArray(v.evidence) ? v.evidence.length : 0;
      const dept = resolveDepartment(mission);
      return {
        verdict_id: id(v.id),
        mission_id: id(v.mission_id),
        verdict: textOrNull(v.verdict, 20) || "",
        attempt: countOrNull(v.attempt),
        evidence_count: evidence,
        department_id: dept.department_id,
        department_source: dept.department_source,
        repo: mission ? textOrNull(mission.repo, 200) : null,
        head_authenticated: v.head_authenticated === true,
        attestation: v.attestation === "distinct_credential"
          ? "distinct_credential" as const
          : v.attestation === "worker_attested" ? "worker_attested" as const : null,
      };
    })
    .slice(-TWIN_VERIFIED_CAP);

  const answeredApprovals = approvals
    .filter((a) => a.answered === true && id(a.id))
    .sort(byFieldThenId("id"))
    .map((a) => ({
      id: id(a.id),
      pattern: textOrNull(a.pattern, 200),
      kind: textOrNull(a.kind, 40),
    }));

  const terminal = new Set(["completed", "achieved", "failed", "cancelled"]);

  return {
    fold_version: TWIN_FOLD_VERSION,
    product: {
      repositories: [...repositories]
        .filter((r) => id(r.id))
        .sort(byFieldThenId("id"))
        .map((r) => ({
          id: id(r.id),
          full_name: textOrNull(r.full_name),
          default_branch: textOrNull(r.default_branch, 80),
          language: textOrNull(r.language, 40),
          has_tests: boolOrNull(r.has_tests),
          map_id: mapByRepo.get(id(r.id)) || null,
        })),
      truncated: truncatedAt(repositories, TWIN_FOLD_CAPS.repositories),
    },
    work: {
      missions_by_status: tallyBy(missions, "status"),
      missions_in_window: missions.length,
      missions_truncated: truncatedAt(missions, TWIN_FOLD_CAPS.missions),
      verified,
      /* Cut by EITHER cap. The read cap alone said "exact" over a list the
       * slice above had already cut to 40 — "40 verdicts" when 50 were in the
       * window (audit F64). */
      verified_truncated: truncatedAt(verdicts, TWIN_FOLD_CAPS.verdicts)
        || verifiable.length > TWIN_VERIFIED_CAP,
    },
    objectives: {
      by_status: tallyBy(objectives, "status"),
      in_window: objectives.length,
      truncated: truncatedAt(objectives, TWIN_FOLD_CAPS.objectives),
      terminal_ids: objectives
        .filter((o) => id(o.id) && terminal.has(String(o.status || "")))
        .map((o) => id(o.id))
        .sort(),
    },
    judgment: {
      open_in_window: approvals.filter((a) => a.answered !== true).length,
      answered: answeredApprovals,
      truncated: truncatedAt(approvals, TWIN_FOLD_CAPS.approvals),
    },
    people: {
      employees: [...agents]
        .filter((a) => id(a.id))
        .sort(byFieldThenId("id"))
        .map((a) => ({
          id: id(a.id),
          department_id: textOrNull(a.department_id, 40),
          status: textOrNull(a.status, 40),
        })),
      truncated: truncatedAt(agents, TWIN_FOLD_CAPS.agents),
    },
    inference: {
      calls: countOrNull(input.inference?.calls),
      input_tokens: countOrNull(input.inference?.input_tokens),
      output_tokens: countOrNull(input.inference?.output_tokens),
      unmeasured_calls: countOrNull(input.inference?.unmeasured_calls),
      truncated: input.inference?.truncated === true,
    },
  };
}

/**
 * The watermark this fold observed. NOT part of the state and therefore NOT
 * part of the digest — it is how the next reader asks for a window instead of
 * re-reading everything, and folding it in would make two identical companies
 * digest differently because one was read a second later.
 */
export function twinCursor(input: TwinFoldInput = {}): TwinCursor {
  return {
    verdicts_at: maxTimestamp(rows(input.verdicts), "created_at"),
    missions_at: maxTimestamp(rows(input.missions), "updated_at"),
    approvals_at: maxTimestamp(rows(input.approvals), "created_at"),
    objectives_at: maxTimestamp(rows(input.objectives), "updated_at"),
    agents_at: maxTimestamp(rows(input.agents), "created_at"),
  };
}

/* ── the diff ─────────────────────────────────────────────────────────────── */

/**
 * What changed between two states. PURE over the two states — it never reads a
 * row — which is what makes a delta reproducible: given the same two
 * snapshots, now or in a year, the same deltas.
 *
 * `prev === null` returns NOTHING. Seq 1 has no previous state, and reading
 * "everything is new" as change would fire every subscription in the company
 * the moment a workspace is created — the founder's first act would be a
 * screenful of questions about things that had not happened.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE COST OF THAT RULE, MEASURED, AND NOT PAPERED OVER
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WORK THAT WAS ALREADY VERIFIED WHEN THE FIRST FOLD RAN PRODUCES NO DELTA,
 * EVER. It is inside seq 1, so seq 2 sees nothing new about it, and no
 * subscription can fire on it.
 *
 * Found 2026-09-06 by running the loop against a real cluster, not by reading
 * this file: the chain verified an engineering mission and THEN folded for the
 * first time, and the `product_changed` everyone expected never appeared. The
 * fold was behaving exactly as written; the expectation was wrong.
 *
 * It matters in one real case and one only — a company whose FIRST advance tick
 * happens after work has already been verified. That is every existing
 * workspace on the day this migration lands, and it means their whole history
 * enters the Twin silently as the baseline rather than as a stream of changes.
 *
 * THAT IS THE CORRECT BEHAVIOUR AND IT IS STILL A COST. Emitting the backlog
 * would ask the founder to review, one card at a time, months of work that is
 * already done — the "everything is new" flood one paragraph up, wearing the
 * costume of a migration. The trade is deliberate: the Twin's first snapshot is
 * a baseline, not an announcement, and the company starts being watched from
 * the tick after it. Anything already verified is visible in `state.work.verified`
 * — it is only the DELTA that is absent, so nothing is lost from the record.
 */
export function diffTwin(
  prev: TwinSnapshotState | null | undefined,
  next: TwinSnapshotState,
): TwinDelta[] {
  if (!prev || !next) return [];
  const out: TwinDelta[] = [];

  const seenVerdicts = new Set(prev.work?.verified?.map((v) => v.verdict_id) || []);
  for (const v of next.work?.verified || []) {
    if (seenVerdicts.has(v.verdict_id)) continue;
    out.push({
      kind: "verdict_landed",
      subject_id: v.verdict_id,
      facts: {
        mission_id: v.mission_id,
        verdict: v.verdict,
        attempt: v.attempt,
        evidence_count: v.evidence_count,
        department_id: v.department_id,
        department_source: v.department_source,
        head_authenticated: v.head_authenticated,
      },
    });
    /* Both halves required. See the header: verified, AND to the product. */
    if (v.verdict === VERIFIED_WORD && v.department_id === PRODUCT_DEPARTMENT) {
      out.push({
        kind: "product_changed",
        subject_id: v.verdict_id,
        facts: {
          mission_id: v.mission_id,
          repo: v.repo,
          department_id: v.department_id,
          department_source: v.department_source,
          evidence_count: v.evidence_count,
          head_authenticated: v.head_authenticated,
        },
      });
    }
  }

  const prevTerminal = new Set(prev.objectives?.terminal_ids || []);
  for (const oid of next.objectives?.terminal_ids || []) {
    if (prevTerminal.has(oid)) continue;
    out.push({ kind: "objective_closed", subject_id: oid, facts: {} });
  }

  const prevAnswered = new Set(prev.judgment?.answered?.map((a) => a.id) || []);
  for (const a of next.judgment?.answered || []) {
    if (prevAnswered.has(a.id)) continue;
    out.push({
      kind: "approval_answered",
      subject_id: a.id,
      facts: { pattern: a.pattern, kind: a.kind },
    });
  }

  const prevEmployees = new Set(prev.people?.employees?.map((e) => e.id) || []);
  for (const e of next.people?.employees || []) {
    if (prevEmployees.has(e.id)) continue;
    out.push({
      kind: "employee_hired",
      subject_id: e.id,
      facts: { department_id: e.department_id, status: e.status },
    });
  }

  const prevMaps = new Map(
    (prev.product?.repositories || []).map((r) => [r.id, r.map_id]),
  );
  for (const r of next.product?.repositories || []) {
    if (!r.map_id) continue;
    if (prevMaps.get(r.id) === r.map_id) continue;
    out.push({
      kind: "map_refreshed",
      subject_id: r.id,
      facts: { map_id: r.map_id, full_name: r.full_name },
    });
  }

  /* Total order on the output too. A delta list is stored in a jsonb column
   * that is part of no digest today, but it is READ by the subscription wire,
   * and a wire whose input order depends on which branch ran first is a wire
   * whose behaviour depends on it. */
  out.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    return a.subject_id < b.subject_id ? -1 : a.subject_id > b.subject_id ? 1 : 0;
  });
  return out;
}

/** Is this a delta word the fold can actually emit? Used by the wire to
 *  refuse a subscription that could never fire. */
export function isTwinDeltaKind(v: unknown): v is TwinDeltaKind {
  return (TWIN_DELTA_KINDS as readonly string[]).includes(String(v ?? ""));
}
