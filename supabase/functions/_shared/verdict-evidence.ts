/**
 * WHAT PRODUCED A RESULT, AND WHETHER ANYTHING GRADED IT AT ALL.
 *
 * Two questions the mission page could not answer on 2026-08-30, both of them
 * the customer's actual question — "did it work, and what made it work?"
 *
 * ── 1. UNVERIFIED IS A DERIVED STATE, AND ABSENCE IS HOW IT IS EXPRESSED ──
 *
 * A mission that closed with no Verdict row rendered as nothing in particular.
 * `report/index.ts` already says the right sentence to the API caller — "close
 * is the worker's report — PASS requires a Verdict row" (report/index.ts:859) —
 * and the founder never saw it. `missionVerdictState` is that sentence as a
 * value.
 *
 * It is a LEFT JOIN, evaluated here and nowhere else:
 *
 *     the read itself failed    -> UNKNOWN        (state_source: "unreadable")
 *     no verdict row            -> UNVERIFIED     (state_source: "absence")
 *     row, ledger not bound     -> INCONCLUSIVE   (state_source: "verdict")
 *     row, word INCONCLUSIVE    -> INCONCLUSIVE
 *     row, word ABANDONED       -> INCONCLUSIVE
 *     row, passed === true      -> PASS
 *     row, passed === false     -> FAIL
 *     row, word PASS, no flag   -> PASS             (gap-fill, see below)
 *     row, word FAIL, no flag   -> FAIL             (gap-fill, see below)
 *     row, passed is neither    -> INCONCLUSIVE
 *
 * ── A FAILED READ IS UNKNOWN. IT IS NOT ABSENCE, AND THE TWO MUST NOT RENDER
 *    ALIKE ──
 *
 * The first row of that table was added on 2026-08-30, after the rest of it
 * had shipped, and it closes a hole the rest of it OPENED. Once UNVERIFIED is
 * derived from absence, every way of arriving at "no row" becomes a claim about
 * the mission — and one of those ways is not a fact about the mission at all.
 * `workspace/index.ts` read the verdicts with `const { data: verdicts } = ...`
 * and dropped the `error`, so a transient PostgREST failure produced
 * `verdicts === null`, then `verdict === null`, then UNVERIFIED, then the
 * customer-facing sentence "This mission closed with no verdict on record.
 * Nothing graded it, so nothing here says it worked" — over a mission that may
 * have PASSED. That is the product's core promise inverted by a dropped
 * variable, and it is §38's exact shape: a failure to measure reported as a
 * measurement of nothing.
 *
 * So the caller must say whether the read SUCCEEDED, and this function believes
 * only an explicit yes: `{ ok: false }`, `null`, or a shape with no `ok` are
 * all UNKNOWN. The asymmetry is deliberate — the failure being guarded against
 * is a LOST failure signal, so an ambiguous signal must land on the side that
 * claims less.
 *
 * The third argument defaults to `{ ok: true }`, and that default is the one
 * soft spot left in this design, named rather than hidden. Omitting it is an
 * assertion that the rows are in hand; a future caller who simply forgets it
 * re-opens the hole silently. Making it REQUIRED would close that, and it was
 * not done today for one reason: both production call sites already pass it
 * explicitly (`workspace/index.ts` mission_detail, and `os-brief-edge.ts`'s
 * `verdictsRead`), so the change would buy no live safety while turning every
 * two-argument assertion in
 * `supabase/test/a-verdict-nobody-wrote-is-absence-not-a-row.test.mjs` red.
 * If that suite is ever revised, requiring the argument is the right move and
 * this paragraph is the reason.
 *
 * UNKNOWN IS NOT IN `VERDICT_STATES`, and that is not an oversight.
 * `VERDICT_STATES` enumerates the states a mission's GRADE can be in, and
 * "nobody could read the table" is not a grade — it is ignorance of one.
 * `MissionDetailView` already draws exactly this line for its own layer ("'We
 * could not ask the plane' is Unknown — a fact about this browser"); this is
 * the same line one layer down, where the fact is about the plane rather than
 * the browser. Keeping the four separate is also what stops UNKNOWN from ever
 * being mistaken for a fifth verdict a writer could mint.
 *
 * ── THE WORD WHERE THERE IS NO FLAG: A GAP-FILL, AND NOT A PROMOTION ──────
 *
 * Added 2026-08-31, after `passed` acquired a successor and a date of death.
 * Migration 20260901090000 keeps `passed` for one release and says a later
 * migration drops it "once the readers have moved". THIS FUNCTION IS ONE OF THE
 * READERS THAT HAD NOT MOVED. With the column gone, a row reading
 * `{verdict: "PASS"}` fell past `passed === true` and `passed === false` to the
 * bottom of this function and came back `verdict_says_nothing` — so EVERY
 * graded mission in the company would have collapsed into one bucket and the
 * founder's Brief would have gone blank. Executed, not reasoned about.
 *
 * The two branches that fix it are guarded so that they are a gap-fill and
 * never a promotion, which is the distinction that lets them sit beside the
 * standing law two paragraphs down:
 *
 *   · `verdict.passed !== false` on the PASS branch. A word may speak only
 *     where the flag is ABSENT. An explicit `passed: false` still wins, so no
 *     word can overturn a recorded demotion.
 *   · `verdict.passed !== true` on the FAIL branch, for the same reason
 *     pointed the other way.
 *
 * THEY ARE UNREACHABLE TODAY, BY CONSTRUCTION. `verdicts_passed_agrees_with_verdict`
 * (20260901090000) holds `(verdict = 'PASS') = passed` in the database, so no
 * live row can carry a word without the matching flag, and every row that
 * exists is byte-for-byte what it was before these branches were added. That is
 * what makes this safe to do NOW rather than in the same breath as the drop:
 * the readers are pre-positioned, and nothing about today moved.
 *
 * NO NEW `state_reason` IS MINTED. A word-sourced PASS reports `verdict_passed`,
 * the same code as a flag-sourced one, because the reason names the GRADE and
 * `state_source` already names the row. Minting `verdict_word_passed` would add
 * a code to a vocabulary 96 entries long that `MissionDetailView.verdictSentence`
 * switches on, for a distinction no surface renders.
 *
 * AND THE COLUMN IS NOW DROPPABLE, WHICH IS NOT THE SAME AS DROP IT. Moving
 * this reader and `gradeMission` satisfies the condition the migration names,
 * and that is the whole of what it does. The drop is the single change most
 * likely to expose a reader nobody enumerated, the enumeration is not this
 * file's to certify, and the timing is the founder's. What was built here is
 * the option, not the event.
 *
 * NOTHING WRITES "UNVERIFIED" AS A ROW, and nothing may. Migration
 * 20260830093000 says so in its own words: "UNVERIFIED is a DERIVED state — a
 * mission with NO verdict row — and absence is how it is expressed, never a
 * written row saying so." Writing it would mean a worker could mint the state
 * by inserting one, and the whole point is that the state is what you get when
 * nobody graded the work. `passed` is NOT widened into an enum here either;
 * that is a separate deliberate decision with its own migration.
 *
 * WHY UNBOUND IS INCONCLUSIVE AND NOT FAIL. `decideVerdictRow` writes
 * `passed = independentPassed && !unbound`, so a mission whose local verifier
 * PASSED but whose ledger head could not be bound lands as
 * `{passed: false, unbound: true}`. Past that point the row cannot say which
 * happened — "the verifier said FAIL" and "the verifier said PASS and nothing
 * binds it" are the same `passed: false`. FAIL there is a claim about work
 * nothing can be shown about: the same over-claim as PASS, pointed the other
 * way. `os-brief-edge.ts:284-288` reached the same conclusion and spelled it
 * UNVERIFIED, because it had no fourth word. This module has one, and it does
 * not change what that function returns — `verdict_label` still reads
 * UNVERIFIED for both, and every existing reader of it is untouched.
 *
 * ── 2. THE EVIDENCE COLUMNS, WITH THEIR TWO NON-NEGOTIABLE RULES ──
 *
 * Migration 20260830093000 added five nullable columns to `verdicts` and
 * deliberately backfilled none. `verdictEvidence` reads them out. Two of its
 * rules are law, written in the column comments, and neither may be softened
 * by any reader:
 *
 *   · `self_critique_path` NULL MEANS ABSENT, WHICH IS DATA. It must never be
 *     synthesized into a FAIL. Structurally guaranteed here rather than
 *     promised: `missionVerdictState` does not reference `self_critique_path`,
 *     `self_critique_digest`, `pack_digest`, `skills_granted` or `attempt_cost`
 *     at all, so no reachable path can turn a missing critique into a verdict.
 *     Absence is recorded, reported, and left as a fact for the founder.
 *
 *   · `attempt_cost.usd` IS NULLABLE ON PURPOSE. Customers run this on a Claude
 *     Max/Pro subscription where no metered dollars exist at all, so a missing
 *     key is UNKNOWN and never 0. Inventing one — tokens times a list price the
 *     customer never paid — is fiction under §38. `wall_seconds` is measurable
 *     everywhere; the token counts arrive only when the runtime reports them;
 *     `usd` only when real metered spend was billed.
 *
 * And one more distinction the schema is explicit about: `skills_granted` NULL
 * means the grant was NOT RECORDED (UNKNOWN). It is not the same fact as `[]`,
 * which means the worker carried nothing. Both survive this function unmerged.
 *
 * ── WHO WRITES THEM, SINCE 2026-08-30, AND WHAT EACH IS WORTH ──────────────
 *
 * This header said "NOTHING WRITES THESE COLUMNS YET" for one day, and it was
 * true: the reader shipped, the mission page rendered all five, and every
 * verdict the product wrote carried five NULLs. `verify/index.ts` populates
 * them now, through `_shared/verdict-evidence-write.ts`, and the two halves are
 * NOT worth the same thing:
 *
 *   · `skills_granted` is CLOUD-RECORDED. The cloud selected those rows itself
 *     at claim time and wrote them into a `mission_steps` row a worker cannot
 *     forge; `verify` reads them back out of storage, never off the wire.
 *
 *   · `pack_digest`, `self_critique_path`, `self_critique_digest` and
 *     `attempt_cost` are MACHINE-REPORTED. They are facts about a tree and a
 *     process on the customer's machine, the cloud cannot recompute any of
 *     them, and a cloud-side approximation would be a different number wearing
 *     the same column name. So they are the worker's account of its own run —
 *     a claim, not a measurement — and no reader may present them otherwise.
 *     `attempt_cost.source` carries that word in the row; the other three have
 *     no column to carry it and rely on the note `verify` leaves on the
 *     mission's timeline. The argument in full is in the writer's header.
 *
 * A NULL still means the field was not captured, which is what every row
 * written before that writer says. This module makes an uncaptured field say so
 * out loud instead of not appearing at all.
 *
 * Pure: rows in, shapes out. No I/O, no clock, no database.
 */

export type Row = Record<string, unknown>;

/**
 * The four states a mission's grade can be in. Three come from a Verdict row;
 * the fourth comes from there not being one.
 *
 * `UNKNOWN` is deliberately NOT a member. It is not a grade — see the header.
 */
export const VERDICT_STATES = Object.freeze(
  ["PASS", "FAIL", "INCONCLUSIVE", "UNVERIFIED"] as const,
);

export type VerdictState = typeof VERDICT_STATES[number];

/** The state of a mission nobody graded. Derived, never stored. */
export const UNVERIFIED: VerdictState = "UNVERIFIED";

/**
 * The state of a mission nobody could LOOK UP. Not a grade, not absence, and
 * never to be rendered with the same sentence as UNVERIFIED: one says the work
 * was not graded, the other says we do not know whether it was.
 */
export const VERDICT_STATE_UNKNOWN = "UNKNOWN";

/** What `missionVerdictState` can return: the four grades, plus not knowing. */
export type VerdictStateOrUnknown = VerdictState | "UNKNOWN";

export type VerdictStateReason =
  /** No row at all. The LEFT JOIN found nothing, which IS the answer. */
  | "no_verdict_row"
  /** The verdicts read errored. Nothing is known about this mission's grade. */
  | "verdict_read_failed"
  /** A verifier ran; the ledger head could not be bound, so PASS/FAIL is undecidable. */
  | "ledger_not_bound"
  /** A row exists and its `passed` is neither true nor false. */
  | "verdict_says_nothing"
  /** The row carries the verifier's own INCONCLUSIVE. It could not decide. */
  | "verdict_inconclusive"
  /** The row carries ABANDONED: the attempt stopped, the work was not graded. */
  | "verdict_abandoned"
  | "verdict_passed"
  | "verdict_failed";

/**
 * Did the caller's read of `verdicts` actually succeed?
 *
 * A separate argument rather than a magic `verdict` value, because every value
 * `verdict` can take is already spoken for: a row is a grade, and null is
 * absence. There is nothing left for "I could not ask", which is exactly how
 * the failure got in.
 */
export type VerdictRead = { ok: boolean };

/** The default for callers holding rows they already loaded and reported on. */
const READ_OK: VerdictRead = Object.freeze({ ok: true });

export type MissionVerdictState = {
  state: VerdictStateOrUnknown;
  /**
   * "verdict" — a row decided it. "absence" — nothing graded this mission.
   * "unreadable" — the read failed, so neither of the other two was measured.
   */
  state_source: "verdict" | "absence" | "unreadable";
  state_reason: VerdictStateReason;
  /**
   * A row was read AND it was there. False for absence and false for an
   * unreadable read — which is why it can never be the only field consulted:
   * `state_source` is what separates those two.
   */
  verdict_present: boolean;
  /**
   * The mission's own loop ended failed/cancelled. Carried beside the state,
   * never folded into it: a passing Verdict over a failed mission is the
   * isolate's grade of the contract, not walk-away success (§21), and one word
   * cannot hold both halves. `verifiedLine` already prints "PASS · failed" from
   * exactly this pair.
   */
  loop_failed: boolean;
};

function isRow(v: unknown): v is Row {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function text(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s : null;
}

/** A finite, non-negative measurement, or null. Never coerced, never defaulted. */
function measured(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

/** The three ways a row can carry "the chain behind this could not be bound". */
function verdictUnbound(verdict: Row): boolean {
  return verdict.unbound === true
    || verdict.ledger_unbound === true
    || String(verdict.binding || "") === "unbound";
}

/**
 * The verdict WORD the row carries, if the row carries one at all.
 *
 * Added 2026-08-31 with the column. Three rules, and each of them is the reason
 * this is a function and not an inline read:
 *
 *   · null for every row written before the column existed, which is every row
 *     on the live plane today — those rows keep the exact derivation they had.
 *   · a word outside the closed four is null, never interpreted.
 *   · "UNVERIFIED" is not one of the four and so can never come back from here.
 *     UNVERIFIED is derived from the ABSENCE of a row (migration 20260830093000)
 *     and no stored word may be allowed to spell it.
 *
 * PASS is deliberately not read here — see `missionVerdictState`. A word may
 * demote; it may never promote.
 *
 * That last sentence is kept verbatim and is still the law; what changed later
 * the same day is where its boundary runs. `missionVerdictState` now reads PASS
 * and FAIL out of this function's return, but ONLY where `passed` carries no
 * value at all — a gap-fill, guarded, unreachable while the database constraint
 * holds, and never able to overturn an explicit flag. Promotion is a word
 * beating a `passed: false`. That still cannot happen, here or there.
 */
function storedVerdictWord(verdict: Row): "PASS" | "FAIL" | "INCONCLUSIVE" | "ABANDONED" | null {
  const word = typeof verdict.verdict === "string" ? verdict.verdict.trim().toUpperCase() : "";
  return word === "PASS" || word === "FAIL" || word === "INCONCLUSIVE" || word === "ABANDONED"
    ? word
    : null;
}

function missionLoopFailed(mission: Row | null | undefined): boolean {
  const status = String((isRow(mission) ? mission.status : "") || "").toLowerCase();
  return status === "failed" || status === "cancelled";
}

/** The read counts as done only when it says so. Silence is not success. */
function readSucceeded(read: VerdictRead | null | undefined): boolean {
  return !!read && read.ok === true;
}

/**
 * mission LEFT JOIN verdicts -> PASS | FAIL | INCONCLUSIVE | UNVERIFIED,
 * or UNKNOWN when the join could not be performed at all.
 *
 * `verdict` is the LATEST verdict row for the mission, or null/undefined when
 * there is none. Null is not a degraded input here — it is the input that
 * produces the state this function exists for. That is precisely why `read`
 * exists: once null MEANS "nobody graded it", a failed read has no honest way
 * to be expressed through `verdict`, and passing null for one would state the
 * other. `read` is checked FIRST, before `verdict` is examined at all, because
 * when the read failed the row argument carries no information — it is whatever
 * the client library left behind, not evidence.
 */
export function missionVerdictState(
  mission: Row | null | undefined,
  verdict: Row | null | undefined,
  read: VerdictRead | null | undefined = READ_OK,
): MissionVerdictState {
  const loop_failed = missionLoopFailed(mission);
  if (!readSucceeded(read)) {
    return {
      state: VERDICT_STATE_UNKNOWN,
      state_source: "unreadable",
      state_reason: "verdict_read_failed",
      verdict_present: false,
      loop_failed,
    };
  }
  if (!isRow(verdict)) {
    return {
      state: UNVERIFIED,
      state_source: "absence",
      state_reason: "no_verdict_row",
      verdict_present: false,
      loop_failed,
    };
  }
  if (verdictUnbound(verdict)) {
    return {
      state: "INCONCLUSIVE",
      state_source: "verdict",
      state_reason: "ledger_not_bound",
      verdict_present: true,
      loop_failed,
    };
  }
  /* THE WORD, WHERE THERE IS ONE, AND ONLY DOWNWARD.
   *
   * 2026-08-31. `verdicts` now carries the verifier's own word, and the three
   * lines below this comment were the last place an INCONCLUSIVE could still be
   * read as a FAIL: `passed` is `verdict === "PASS"` by construction, so a row
   * whose verifier honestly could not decide arrives here as `passed:false` and
   * would have been reported "verdict_failed" — a claim about work nothing was
   * shown about, which is the same over-claim as PASS pointed the other way.
   *
   * A word can only DEMOTE. PASS is not read here at all: it still has to come
   * from `passed === true`, so a word alone can never mint a pass, exactly as
   * `decideVerdictRow` refuses to. The unbound check above still runs first and
   * still wins, so nothing about an unbound row changed. ABANDONED is reported
   * as INCONCLUSIVE because the four display states do not include it and
   * INCONCLUSIVE is the honest member: the work was not graded. */
  const word = storedVerdictWord(verdict);
  if (word === "INCONCLUSIVE" || word === "ABANDONED") {
    return {
      state: "INCONCLUSIVE",
      state_source: "verdict",
      state_reason: word === "ABANDONED" ? "verdict_abandoned" : "verdict_inconclusive",
      verdict_present: true,
      loop_failed,
    };
  }
  if (verdict.passed === true) {
    return {
      state: "PASS",
      state_source: "verdict",
      state_reason: "verdict_passed",
      verdict_present: true,
      loop_failed,
    };
  }
  if (verdict.passed === false) {
    return {
      state: "FAIL",
      state_source: "verdict",
      state_reason: "verdict_failed",
      verdict_present: true,
      loop_failed,
    };
  }
  /* THE GAP-FILL. Both guards are load-bearing and neither may be dropped: the
   * word speaks only where the flag is absent, so a `passed: false` can never
   * be overturned by a word, and the two branches below can only ever be
   * reached once the column stops arriving. See the header. */
  if (word === "PASS" && verdict.passed !== false) {
    return {
      state: "PASS",
      state_source: "verdict",
      state_reason: "verdict_passed",
      verdict_present: true,
      loop_failed,
    };
  }
  if (word === "FAIL" && verdict.passed !== true) {
    return {
      state: "FAIL",
      state_source: "verdict",
      state_reason: "verdict_failed",
      verdict_present: true,
      loop_failed,
    };
  }
  return {
    state: "INCONCLUSIVE",
    state_source: "verdict",
    state_reason: "verdict_says_nothing",
    verdict_present: true,
    loop_failed,
  };
}

/** One skill the worker was carrying. `version` null = the pair was half-recorded. */
export type SkillGrant = { slug: string; version: string | null };

/**
 * `{wall_seconds, input_tokens?, output_tokens?, usd?}` as the founder may read
 * it. Every field is `number | null`, and null is UNKNOWN — never 0.
 */
export type AttemptCost = {
  wall_seconds: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  /**
   * NULL IS THE NORMAL CASE, not a defect. A subscription customer has no
   * metered dollars; there is no figure to record and none may be computed.
   */
  usd: number | null;
  /**
   * Who says so. Null unless the writer recorded a source — this module will
   * not mint a provenance claim for a column whose writer does not exist yet,
   * and a dollar figure with no named source is not a measurement the mission
   * page is allowed to headline (MissionDetailView's ledger-only allowlist).
   */
  usd_source: string | null;
  /**
   * WHO PRODUCED THIS COST OBJECT AT ALL — not just its dollar figure.
   *
   * `usd_source` answers "where did the money number come from" and is carried
   * only beside a non-null `usd`. This answers the wider question the mission
   * page could not ask: a duration and a token count with no provenance read as
   * measurements, and every one of them is currently the machine's account of
   * its own run (`_shared/verdict-evidence-write.ts` stamps `machine_reported`
   * on the object it writes). Null on rows written before that writer existed —
   * which is UNKNOWN, and not a claim that nobody said it.
   */
  source: string | null;
  /** Exactly which keys carried a real number. `[]` is a fact: nothing was measured. */
  measured_keys: string[];
};

export type SelfCritique = {
  /** false = the file was not there at verify time. That is DATA, never a FAIL. */
  present: boolean;
  path: string | null;
  digest: string | null;
};

export type VerdictEvidence = {
  attempt: number | null;
  /**
   * sha256 over the sorted pack files — for each, REL-PATH, NUL, CONTENT, NUL
   * (`morning/lib/knowledge-pack.js:155-164`). The path is hashed as well as
   * the bytes on purpose: two packs whose files are the same bytes under
   * different names are not the same instructions to an agent that reads them
   * by name. `find … | sort | xargs cat | shasum -a 256` omits the path and
   * therefore CANNOT reproduce this value; the second implementation that can
   * is `scripts/local-plane/recompute-digest.sh`.
   *
   * NULL = not captured — never a zero digest, and never the digest of an
   * empty directory dressed up as a measurement.
   */
  pack_digest: string | null;
  /** NULL = not recorded (UNKNOWN). `[]` = the worker carried nothing. Different facts. */
  skills_granted: SkillGrant[] | null;
  skills_granted_count: number | null;
  self_critique: SelfCritique;
  /** NULL = no cost was recorded at all. Never an object of zeros. */
  attempt_cost: AttemptCost | null;
  /**
   * FALSE until the cloud holds a per-machine head key. Carried out to the
   * reader so no surface can quietly render a Verdict as cryptographic proof
   * (THE-COMPANY.md §21 §38).
   */
  head_authenticated: boolean;
};

function skillGrants(value: unknown): SkillGrant[] | null {
  if (!Array.isArray(value)) return null;
  const out: SkillGrant[] = [];
  for (const entry of value) {
    if (!isRow(entry)) continue;
    const slug = text(entry.slug);
    if (!slug) continue;
    out.push({ slug, version: text(entry.version) });
  }
  return out;
}

function attemptCost(value: unknown): AttemptCost | null {
  if (!isRow(value)) return null;
  const wall = measured(value.wall_seconds);
  const input = measured(value.input_tokens);
  const output = measured(value.output_tokens);
  const usd = measured(value.usd);
  const measured_keys: string[] = [];
  if (wall !== null) measured_keys.push("wall_seconds");
  if (input !== null) measured_keys.push("input_tokens");
  if (output !== null) measured_keys.push("output_tokens");
  if (usd !== null) measured_keys.push("usd");
  return {
    wall_seconds: wall,
    input_tokens: input,
    output_tokens: output,
    usd,
    usd_source: usd === null ? null : text(value.usd_source),
    source: text(value.source),
    measured_keys,
  };
}

/**
 * The five evidence columns, shaped. `null` when there is no Verdict row at all
 * — absence is reported by `missionVerdictState`, not faked into empty evidence.
 *
 * It is also null when the read FAILED, and this function cannot tell the two
 * apart, because it is handed a row and not a read. That is deliberate rather
 * than a gap: the distinction is carried once, by `missionVerdictState`'s
 * `state_source`, and a reader must consult it before drawing anything from a
 * null here. Two functions each deciding "was there a row" is the drift this
 * module's header refuses.
 */
export function verdictEvidence(verdict: Row | null | undefined): VerdictEvidence | null {
  if (!isRow(verdict)) return null;
  const grants = skillGrants(verdict.skills_granted);
  const path = text(verdict.self_critique_path);
  return {
    attempt: measured(verdict.attempt),
    pack_digest: text(verdict.pack_digest),
    skills_granted: grants,
    skills_granted_count: grants === null ? null : grants.length,
    self_critique: {
      present: path !== null,
      path,
      digest: text(verdict.self_critique_digest),
    },
    attempt_cost: attemptCost(verdict.attempt_cost),
    head_authenticated: verdict.head_authenticated === true,
  };
}
