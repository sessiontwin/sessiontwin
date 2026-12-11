import { useEffect, useRef, useState } from "react";
import { fetchMissionDetail } from "../../../lib/os-api.js";
import {
  missionHonestyLine,
  missionHonestyWords,
  deptLabel,
  executorLabel,
  ownerOfWork,
  passIsWorkerAttested,
  PASS_WORKER_ATTESTED,
} from "../../../lib/os-presentation.js";
import { realText, UNKNOWN, NOT_MEASURED } from "../../../lib/honest-display.js";
import { missionQuestions, questionsAnsweredText } from "../../../lib/mission-interventions.js";
import { stepRail } from "../../../lib/os-ui.js";
import { shouldPollMission, missionDetailChanged, MISSION_POLL_MS, SETTLED_MISSION_STATUSES } from "../../../lib/mission-liveness.js";
import { draftFromMission } from "../../../lib/employee-chat-context.js";
import FounderRulingPanel from "../FounderRulingPanel.jsx";
import MissionProgressRow from "./MissionProgressRow.jsx";

/**
 * Ledger accounting identity — never agent self-report.
 * A dollar amount without one of these sources must not render.
 */
export const LEDGER_COST_SOURCES = Object.freeze([
  "ledger",
  "accounting_identity",
  "ParticipantLaunchResult",
  "BudgetConsumed",
  "ledger:attempt_cost",
]);

/* WHY A FIFTH SOURCE IS ON THAT LIST.
 *
 * `verdicts.attempt_cost` (migration 20260830093000) is written by the verify
 * handler at verify time, never by the worker being graded, and its `usd` key
 * is populated only when real metered spend was billed. That is the same trust
 * class as the four above, so it is NAMED here and goes through
 * `isLedgerCostSource` like everything else — rather than being smuggled past
 * the guard by a special case further down. The string carries `ledger:` on the
 * front because the founder reads the source beside the number and "where did
 * this dollar figure come from" must be answerable from the screen alone.
 *
 * The literal is repeated rather than referenced because
 * `test/mission-cost-truth.test.js` evaluates the slice of this file that
 * starts at LEDGER_COST_SOURCES; a const declared above that line would be out
 * of scope inside the test's `new Function`. */
export const VERDICT_ATTEMPT_COST_SOURCE = "ledger:attempt_cost";

export const COST_UNKNOWN = "Unknown";

/**
 * The four words a verdict may be, and no fifth.
 *
 * UNVERIFIED IS DERIVED FROM ABSENCE. Migration 20260830093000 refused to widen
 * `verdicts.passed` into a state enum precisely so that "this mission closed
 * with nobody grading it" stays expressed as NO ROW — never as a row that says
 * so. There is nothing to write and there must never be anything to write; the
 * reader's job is to notice the hole and name it.
 *
 * INCONCLUSIVE is rendered when the Edge derives it and is NEVER synthesised
 * here. A row that exists but whose `passed` is unreadable is Unknown, which is
 * a statement about this reader's knowledge; INCONCLUSIVE is a statement about
 * the verification, and only the verifier may make it.
 *
 * "UNKNOWN" IS DELIBERATELY ABSENT FROM THIS LIST, and its absence is load-
 * bearing rather than an oversight. This constant enumerates the states a
 * mission's GRADE can be in, and "the verdicts table could not be read" is not
 * a grade — it is ignorance of one. The Edge draws the same line
 * (`_shared/verdict-evidence.ts`: `VERDICT_STATE_UNKNOWN` sits outside
 * `VERDICT_STATES` for exactly this reason), so a `verdict_state: "UNKNOWN"`
 * arriving on the wire must NOT fall through this membership test into the row
 * check below it — that fall-through is what printed UNVERIFIED over a mission
 * nobody could look up. See `verdictReadFailed`, which is consulted first.
 */
export const VERDICT_STATES = Object.freeze(["PASS", "FAIL", "INCONCLUSIVE", "UNVERIFIED"]);

/* The words for an absent column are NOT invented here. UNKNOWN and
 * NOT_MEASURED come from `src/lib/honest-display.js`, which is the single
 * vocabulary the whole product substitutes for a number it does not have. A
 * sixth word minted on this screen ("Not recorded", "No data yet", "—") would
 * be a private dialect of §38, and the next surface would mint a seventh. */

/**
 * THE PACK DIGEST IS RECORDED, AND A CUSTOMER CANNOT YET RECOMPUTE IT.
 *
 * Two earlier versions of this panel each offered a check, and each was false.
 *
 * 1. Until 2026-08-30 it printed a one-liner,
 *    `find .claude/skills -type f | sort | xargs cat | shasum -a 256`, which
 *    hashes CONTENT ONLY. `packDigest()` (morning/lib/knowledge-pack.js) hashes
 *    rel-path, NUL, bytes, NUL for every file in sorted order, because "two
 *    packs whose files are the same bytes under different names are not the
 *    same instructions to an agent that reads them by name." The two disagreed
 *    on every tree, so a founder who ran it saw a mismatch that read as
 *    tampering: a FALSE FAIL manufactured by the feature built to detect it.
 *
 * 2. From 2026-08-30 to 2026-10-11 it printed "from the sessiontwin repo root
 *    run scripts/local-plane/recompute-digest.sh <repo>". That script is a
 *    second implementation the local plane holds to `packDigest()`
 *    (`scripts/local-plane/chain.js`), and it is the right instrument for
 *    SessionTwin. It is not one a customer has: the sessiontwin repository is
 *    private and the script ships in no customer package. And it sorted
 *    bytewise where morning sorts with localeCompare, so for anyone who could
 *    run it, a skill's `SKILL.md` beside a lowercase file re-opened the same
 *    false alarm (fixed in the script; graded by
 *    `test/a-pack-digest-recomputed-in-shell-sorts-the-way-morning-does.test.js`).
 *
 * So the panel now says what is true: the digest is recorded with the verdict,
 * and recomputing it outside SessionTwin is NOT_MEASURED until a tool a
 * customer can run exists. A check offered to someone who cannot perform it is
 * the writer's word dressed as verification (§38). No path under `scripts/` is
 * rendered; that is graded in the source and in the built bundle by
 * `test/a-digest-check-a-customer-cannot-run-is-not-offered.test.js`. When a
 * customer-runnable tool ships, name THAT tool here, and only after running it
 * against a recorded digest.
 *
 * WHY THE DIGEST IS STILL SHOWN WHOLE. What is shown is `sha256:<64 hex>`,
 * the only shape the verdict writer will store
 * (`_shared/verdict-evidence-write.ts`, `PACK_DIGEST_RE`), so the day a tool
 * exists its output compares with this screen character for character.
 */

/** The second number `recompute-digest.sh` prints beside `pack_digest`: a
 * weaker content-only hash that never matches it. Internal vocabulary, never
 * rendered. It also marks this file's chunk for
 * `test/the-office-does-not-ship-every-room-on-first-paint.test.js`. */
export const PACK_DIGEST_DECOY_FIELD = "content_only_digest";

function isLedgerCostSource(source) {
  if (typeof source !== "string") return false;
  const s = source.trim();
  if (!s) return false;
  if (/agent|claimed|self[-_]?report|requested|derived/i.test(s)) return false;
  return LEDGER_COST_SOURCES.includes(s);
}

function asMeasuredUsd(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

/** Measured money only. Caller has already named a ledger source. */
export function fmtMeasuredUsd(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (Number.isInteger(a)) return `${sign}$${a}`;
  if (a >= 1) return `${sign}$${a.toFixed(2)}`;
  if (a >= 0.0001) return `${sign}$${a.toFixed(4)}`;
  return `${sign}$<0.0001`;
}

function namedText(value) {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s || null;
}

/**
 * Wall time the founder may read, or null. Never a rounded-up claim.
 *
 * `wall_seconds` is the one field of `attempt_cost` that is measurable on every
 * plane — a subscription run has no dollar figure and may report no tokens, but
 * it always took some amount of time. So duration is reported on its own row
 * rather than folded into the money line: a missing dollar amount must not take
 * a real measurement down with it.
 */
export function fmtWallSeconds(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  if (value < 60) {
    return `${Number.isInteger(value) ? value : value.toFixed(1)}s`;
  }
  const whole = Math.floor(value);
  const hours = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  return hours > 0 ? `${hours}h ${mins}m ${secs}s` : `${mins}m ${secs}s`;
}

/** A counted integer, or null. A token count is never inferred from anything. */
function fmtCount(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (!Number.isInteger(value) || value < 0) return null;
  return value.toLocaleString("en-US");
}

/**
 * `verdicts.attempt_cost` → what may be shown, field by field.
 *
 * THE RULE THAT MUST NOT BEND: a missing key is UNKNOWN, never 0. `usd` is
 * nullable ON PURPOSE — customers run on a Claude Max/Pro subscription where no
 * metered dollars exist at all, and multiplying a token count by a list price
 * the customer never paid would be fiction under §38. So `usdText` is null when
 * the key is absent and the surface says "Not measured", while a genuinely
 * measured zero comes back through `fmtMeasuredUsd` as a real amount. Those two
 * must never render alike: this repo already printed a flat zero for a mission
 * that had honestly measured a fraction of a cent, and that is the scar this
 * function exists to keep closed.
 *
 * @param {unknown} attempt
 * @returns {{ recorded: boolean, duration: string|null, usd: number|null,
 *             usdText: string|null, inputTokens: string|null,
 *             outputTokens: string|null }}
 */
export function attemptCostDisplay(attempt) {
  if (!attempt || typeof attempt !== "object" || Array.isArray(attempt)) {
    return {
      recorded: false,
      duration: null,
      usd: null,
      usdText: null,
      inputTokens: null,
      outputTokens: null,
    };
  }
  const usd = asMeasuredUsd(attempt.usd);
  /* The Edge stamps `usd_source` beside a non-null `usd`
   * (_shared/verdict-evidence.ts attemptCost). Where it names one, that is the
   * real provenance and it outranks the fallback label this file would
   * otherwise supply — the founder is reading "where did this number come
   * from", and the answer must be the producer's, not the renderer's.
   *
   * AND THE SAME GATE APPLIES HERE AS ON THE HEADLINE. `usdText` is populated
   * only when the source survives `isLedgerCostSource`, so an agent-shaped
   * dollar cannot reach the evidence row by the back door while the headline
   * refuses it — one number, refused in one place, or the guard is decorative.
   * `usdRefusedSource` keeps the refusal visible instead of silent: a claim was
   * made, it is not shown, and the founder is told which source was rejected. */
  const source = usd === null
    ? null
    : (namedText(attempt.usd_source) || VERDICT_ATTEMPT_COST_SOURCE);
  const measured = usd !== null && isLedgerCostSource(source);
  return {
    recorded: true,
    duration: fmtWallSeconds(attempt.wall_seconds),
    usd,
    usdText: measured ? fmtMeasuredUsd(usd) : null,
    usdSource: measured ? source : null,
    usdRefusedSource: usd !== null && !measured ? source : null,
    inputTokens: fmtCount(attempt.input_tokens),
    outputTokens: fmtCount(attempt.output_tokens),
  };
}

/**
 * `verdicts.skills_granted` → the pairs the employee carried.
 *
 * NULL AND `[]` ARE DIFFERENT FACTS and the column comment says so. NULL is
 * "the grant was not recorded" — UNKNOWN. `[]` is "the worker carried nothing",
 * a measurement someone actually made. Collapsing the first into the second
 * would report an observation nobody performed, so `recorded` carries the
 * distinction out to the surface instead of an empty list standing for both.
 *
 * @param {unknown} value
 * @returns {{ recorded: boolean, skills: Array<{slug: string, version: string|null}> }}
 */
export function skillsGrantedDisplay(value) {
  if (!Array.isArray(value)) return { recorded: false, skills: [] };
  const skills = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const slug = namedText(entry.slug);
    if (!slug) continue;
    const raw = entry.version;
    const version = typeof raw === "number" && Number.isFinite(raw)
      ? String(raw)
      : namedText(raw);
    skills.push({ slug, version: version || null });
  }
  return { recorded: true, skills };
}

/**
 * A digest the founder can CHECK, or nothing.
 *
 * Shown whole and never abbreviated: a truncated hash cannot be compared
 * against a recomputed one, which is the entire point of carrying it. A digest
 * presented as a badge is theatre; a digest presented beside a program that
 * reproduces it is evidence. `wellFormed` is not a verdict on the value — it
 * only says whether the string has the shape of a sha256, so a surface can
 * decline to point at a recompute for something that plainly is not one.
 *
 * THE `sha256:` PREFIX IS PART OF THE SHAPE, and leaving it out made this
 * predicate reject every real value. `packDigest()` returns `sha256:<64 hex>`
 * and `packDigestValue` (`_shared/verdict-evidence-write.ts`) stores nothing
 * else, so a bare-hex-only test was false for every `pack_digest` the writer
 * has ever written — and the "check it yourself" line it gated was unreachable
 * on real data. The critique digest arrives bare OR prefixed
 * (`CONTENT_DIGEST_RE`), so both shapes are accepted here, matching the Edge
 * rather than inventing a third rule on the client.
 *
 * @param {unknown} value
 * @returns {{ recorded: boolean, digest: string|null, wellFormed: boolean }}
 */
export function digestDisplay(value) {
  const s = namedText(value);
  if (!s) return { recorded: false, digest: null, wellFormed: false };
  return { recorded: true, digest: s, wellFormed: /^(?:sha256:)?[0-9a-f]{64}$/i.test(s) };
}

/**
 * HOW THIS SCREEN SAYS "WE COULD NOT LOOK" — once, for every read.
 *
 * Two separate reads behind this page can fail independently — the verdicts
 * SELECT and the `mission_steps` SELECT — and each failure has to be told to
 * the founder in the same voice, because it is the SAME FACT about a different
 * table: we did not manage to look. Written twice it would drift into two
 * explanations of one thing, and the second one would eventually be softer than
 * the first. So the shape lives here and the callers supply only the two nouns.
 *
 * The closing clause is the load-bearing half. "Nobody could look" is a
 * statement about the reader; the phrase it explicitly refuses — "nobody graded
 * it", "nothing ran" — is a statement about the company, and only a read that
 * SUCCEEDED may make one (§38). Naming the refused claim inside the sentence is
 * deliberate: the founder has almost certainly just seen that claim on this very
 * screen, because until this file learned better, that claim is what the screen
 * printed.
 */
export const COULD_NOT_LOOK = "Nobody could look.";

/**
 * @param {string} whatFailed the read that did not happen, as a full sentence
 * @param {string} refusedClaim the measurement this is NOT, in the founder's words
 * @returns {string}
 */
export function unreadableSentence(whatFailed, refusedClaim) {
  return `${whatFailed} This is not “${refusedClaim}” — that would be a measurement. ${COULD_NOT_LOOK}`;
}

/**
 * The one sentence for a verdict nobody was able to look up.
 *
 * It exists as a named constant because two screens print it and they must not
 * drift into two explanations of one fact: this file's evidence panel, and
 * EmployeeDetailView, which imports the derivation rather than keeping a second
 * opinion. It never uses the word UNVERIFIED, and that is the whole point.
 *
 * Byte-identical to the literal it replaced on 2026-08-30; the constant was
 * rebuilt from `unreadableSentence` when the steps read needed the same words,
 * not reworded.
 */
export const VERDICT_UNREADABLE_SENTENCE = unreadableSentence(
  "The verdict record could not be read for this mission, so nothing here knows whether it was graded.",
  "nobody graded it",
);

/**
 * The one sentence for a step ledger nobody was able to read.
 *
 * THE SAME LIE, A DIFFERENT KEY, AND THE IRONY IS WORTH KEEPING IN THE FILE.
 * When the verdicts read was fixed on the wire (2026-08-30), the STEPS read was
 * held up as the correct example to copy — `workspace/index.ts` has separated
 * `steps_loaded` from `steps: null` since 2026-08-16, with a comment saying in
 * so many words that returning `[]` "would render an empty timeline that reads
 * exactly like a mission which did nothing". The Edge was right for two weeks
 * and this renderer never read the key. `haveLedgerSteps` was
 * `Boolean(detail?.steps?.length)`, so a failed read — which arrives as `steps:
 * null` — collapsed into the same false branch as a mission that genuinely
 * recorded nothing, and the Progress section simply vanished.
 *
 * A section that vanishes is not silence. On a page whose whole job is to show
 * what the work did, an absent Progress block asserts that there was no
 * progress to show. That assertion is a measurement, and on a failed read
 * nobody made it.
 */
export const STEPS_UNREADABLE_SENTENCE = unreadableSentence(
  "The step ledger could not be read for this mission, so nothing here knows what it did or how far it got.",
  "nothing ran",
);

/**
 * Did the plane fail to READ the verdicts, as opposed to reading them and
 * finding none?
 *
 * THE TWO FACTS THIS SEPARATES, AND WHY THE SEPARATION LIVES HERE.
 * UNVERIFIED means we looked and nobody graded the work — a fact about the
 * mission. UNKNOWN means we could not look — a fact about the read. They must
 * never render alike, and until 2026-08-30 they did: `workspace/index.ts`
 * dropped the verdicts error, so a timed-out SELECT produced `verdict: null`,
 * which this file turned into UNVERIFIED, which printed "This mission closed
 * with no verdict on record" over a mission that may have PASSED. The Edge now
 * states the difference on the wire; this function is where the renderer stops
 * flattening it.
 *
 * `verdict: null` is NOT consulted and must not be: it is null in both cases,
 * deliberately, because no row-shaped field has a third value. The distinction
 * is carried by these fields only.
 *
 * `=== false`, never `!payload.verdicts_loaded`. On a plane older than
 * 2026-08-30 that key was a ROW COUNT, and `0` — no verdict rows, which is a
 * measured absence — is falsy. A truthiness test would read the honest zero as
 * a failed read and invert the very distinction this function carries.
 *
 * ANY ONE SOURCE SAYING "UNREADABLE" IS ENOUGH. The producer derives all of
 * these from one variable, so they cannot honestly disagree; if a plane ever
 * makes them disagree, declining to claim a grade is the only safe direction.
 * The nested cards are consulted because `mission_detail.card` carries
 * `verdict_state_source` and `verdicts_loaded` of its own, so a reader holding
 * a card can still tell absence from ignorance.
 *
 * @param {object|null|undefined} payload mission_detail payload, or a card
 * @returns {boolean} true only when the read is REPORTED to have failed
 */
export function verdictReadFailed(payload) {
  const saysUnreadable = (o) => {
    if (!o || typeof o !== "object") return false;
    if (o.verdicts_loaded === false) return true;
    const source = namedText(o.verdict_state_source);
    if (source && source.toLowerCase() === "unreadable") return true;
    const state = namedText(o.verdict_state);
    if (state && state.toUpperCase() === "UNKNOWN") return true;
    return namedText(o.verdict_state_reason) === "verdict_read_failed";
  };
  if (!payload || typeof payload !== "object") return false;
  return saysUnreadable(payload)
    || saysUnreadable(payload.card)
    || saysUnreadable(payload.mission_card);
}

/**
 * The verdict word for a mission_detail payload that actually came back.
 *
 * Call this ONLY with a loaded payload. "The Edge could not be asked" is not a
 * verdict state — it is ignorance of one — and conflating the two would let a
 * network failure print UNVERIFIED about a mission that may well have passed.
 * The component keeps that distinction; this function assumes it was kept.
 *
 * Order of authority:
 *   0. the read itself. A payload that says the verdicts read FAILED yields
 *      null — Unknown — before any row or word is examined, for the same
 *      reason the Edge checks its `read` argument first: when the read failed,
 *      nothing else in the payload is evidence about a grade.
 *   1. `detail.verdict_state`, derived by the Edge, when it is one of the four.
 *   2. `verdict.passed`, the boolean the table has carried since 20260814030000.
 *   3. no row at all → UNVERIFIED, which is what absence means here.
 *   4. a row that answers neither → null, and the caller says Unknown.
 *
 * Rules 3 and 0 both concern a null `verdict` and they are not the same rule.
 * Rule 3 is a measured absence; rule 0 is an unmeasured one, and it runs first
 * so that the absence rule only ever fires on an absence somebody observed.
 *
 * Note the deliberate gap: nothing here turns a null `self_critique_path` into
 * a FAIL. The column comment forbids it outright — absence of a self-critique
 * is data about how the mission ran, not a failing grade — and a reader that
 * invented one would be enforcing a rule the mission was never given.
 *
 * @param {object|null|undefined} detail loaded mission_detail payload
 * @returns {string|null} one of VERDICT_STATES, or null for Unknown
 */
export function verdictStateOf(detail) {
  if (!detail || typeof detail !== "object") return null;
  if (verdictReadFailed(detail)) return null;
  const given = namedText(detail.verdict_state);
  if (given && VERDICT_STATES.includes(given.toUpperCase())) return given.toUpperCase();
  const row = detail.verdict;
  if (row === null || row === undefined) return "UNVERIFIED";
  if (typeof row !== "object") return null;
  /* 2026-08-31. THE ROW-ONLY PATH PRINTED A FAILURE NOBODY MEASURED.
   *
   * `verdicts.passed` is `verdict === "PASS"` by construction, so a bound row
   * whose verifier honestly reported INCONCLUSIVE, and an attempt that was
   * ABANDONED before anything graded it, BOTH arrive here as `passed: false`
   * and fell straight into the line below as "FAIL". FAIL is a measured
   * failure — a claim about work that was graded and found wrong. Neither of
   * those two was graded at all, so it is the same over-claim as PASS pointed
   * the other way, and it is exactly what `decideVerdictRow`
   * (_shared/verdict-write.ts) and `formatMissionReport`
   * (src/lib/employee-work-order.js) both closed today.
   *
   * THIS FIRES ONLY ON THE ROW-ONLY PATH, WHICH IS WHY IT MATTERS. When the
   * Edge ships `verdict_state` the branch above wins and this is never
   * reached; a plane that has not shipped the field, or a payload carrying a
   * bare row, lands here. A defect that hides behind a newer field until the
   * one deployment that lacks it is not a smaller defect.
   *
   * A WORD MAY ONLY DEMOTE — the same rule `missionVerdictState` and
   * `decideVerdictRow` already hold. PASS is deliberately NOT read from the
   * word: a pass still has to come from `passed === true` below, so no string
   * in this column can ever mint one. FAIL is not read from the word either,
   * for the same reason the Edge does not read it — the boolean below already
   * says it, and one fact needs one source.
   *
   * ABANDONED reports INCONCLUSIVE because VERDICT_STATES has four members and
   * ABANDONED is not one of them; the fold is the Edge's
   * (verdict-evidence.ts:337-344) and this mirrors it rather than inventing a
   * fifth state. `verdictSentence` then tells the two apart by
   * `verdict_state_reason`, which is where that distinction is carried.
   *
   * A ROW WITH NO WORD KEEPS TODAY'S BEHAVIOUR BYTE-FOR-BYTE. The set is the
   * closed four and nothing else, matched after trim/upper exactly as
   * `storedVerdictWord` matches it, so a row written before the column existed
   * — and a row carrying a fifth word, which
   * a-fifth-verdict-word-is-refused-not-displayed.test.js pins at FAIL —
   * falls through untouched. */
  const storedWord = typeof row.verdict === "string" ? row.verdict.trim().toUpperCase() : "";
  if (storedWord === "INCONCLUSIVE" || storedWord === "ABANDONED") return "INCONCLUSIVE";
  if (typeof row.passed === "boolean") return row.passed ? "PASS" : "FAIL";
  return null;
}

/**
 * Pill tone per verdict word, from the existing `.pill` vocabulary only.
 *
 * UNVERIFIED gets the bare outline — never `ok`, which is the green PASS wears.
 * The whole reason this surface exists is that a mission nobody graded must not
 * be able to borrow the colour of one that passed.
 */
export function verdictTone(state) {
  if (state === "PASS") return "ok";
  if (state === "FAIL") return "danger";
  if (state === "INCONCLUSIVE") return "warn";
  return "";
}

/**
 * One sentence saying what the word means for THIS mission, or null.
 *
 * THE REASON DECIDES, NOT THE WORD. `verdict_state_reason` from the Edge
 * (`_shared/verdict-evidence.ts`) distinguishes cases that share one word and
 * do not share one explanation. UNVERIFIED covers BOTH "no verdict row exists"
 * and `ledger_not_bound` — a mission that has a row, and even a passing one,
 * whose ledger chain could not be bound to the work it claims to grade. Writing
 * "closed with no verdict on record" over that second case would be a false
 * statement about a row the founder could go and read, so the reason is
 * consulted before the sentence is chosen and the local guess is only the
 * fallback for a plane that has not shipped the field yet.
 *
 * The remaining UNVERIFIED split is run state: a mission still moving has not
 * been graded YET, a mission already stopped will never be graded at all. Both
 * keep the word, so no fifth state is invented to carry what a sentence carries.
 *
 * `readFailed` OUTRANKS EVERY ARM BELOW IT, including the two that read a
 * reason. It is a separate argument rather than a fifth `state`, because the
 * caller can know the read failed from `verdicts_loaded` alone on a plane that
 * ships the boolean and not the reason string — and without it this function
 * would fall through to `state === null` and print "A verdict row is present
 * but does not say whether it passed" about a row nobody ever saw. Both the
 * flag and the reason are honoured, so either half of the contract is enough.
 */
/**
 * WHERE A PASS WAS CHECKED, SAID BESIDE IT.
 *
 * The checks behind a verdict run on the company's own Mac, and the cloud
 * records what that Mac reported: it does not re-run them, and its own verdict
 * row marks the ledger head `head_authenticated: false`. A green PASS alone read
 * as "SessionTwin verified this". The founder's ruling (2026-09-23) is an
 * honest label rather than a signature — a key held on that same Mac would only
 * prove the Mac sent it, which its login token already proves.
 *
 * Only PASS gets the caption: a FAIL or an INCONCLUSIVE over-claims nothing.
 */
export const PASS_WHERE_CHECKED = "checked on this company's machine — SessionTwin records the result, it does not re-run it";

export function verdictSentence(state, settled, reason, readFailed) {
  if (readFailed === true || reason === "verdict_read_failed") {
    return VERDICT_UNREADABLE_SENTENCE;
  }
  if (reason === "ledger_not_bound") {
    return "A verdict was recorded, but the ledger chain behind it could not be bound to the work it grades. Nothing here can show what it checked, so it does not count as a pass.";
  }
  if (reason === "verdict_says_nothing") {
    return "A verdict row is present but does not say whether it passed. That is unreadable, not a pass.";
  }
  /* 2026-08-31. THE SENTENCE THAT ASSERTED A RUN THAT NEVER HAPPENED.
   *
   * `_shared/verdict-evidence.ts` folds an ABANDONED verdict word into
   * `state: "INCONCLUSIVE"` with `state_reason: "verdict_abandoned"` — it folds
   * because VERDICT_STATES has four members and ABANDONED is not one of them,
   * and INCONCLUSIVE is the honest member. The fold is correct. What was not
   * correct is that this function had no arm for the reason, so an ABANDONED
   * attempt fell through to the INCONCLUSIVE state arm below and printed "The
   * verifier ran and could not reach a decision." For an abandoned attempt the
   * verifier DID NOT RUN. Nothing graded the work at all. That sentence names a
   * specific agent activity that did not occur, which is the first thing §38
   * lists as unfabricable — and it was measured in the shipped bundle, where
   * the string was present and `verdict_abandoned` appeared nowhere.
   *
   * This is the same rule the docstring above already states — THE REASON
   * DECIDES, NOT THE WORD — applied to the third reason that shares a word with
   * a case it does not share an explanation with.
   *
   * NO CAUSE IS NAMED. Whether the founder stopped it, the runtime stopped it,
   * or it died is not in the row, so the sentence must not imply any of the
   * three: it says the attempt stopped and stops there.
   *
   * The clause is byte-for-byte the one three sibling surfaces settled today —
   * `_shared/employee-chat.ts` (formatStoredVerdictChat) and
   * `src/lib/employee-work-order.js` (formatMissionReport) both say "The
   * attempt stopped and the work was not graded", and `verifiedLine()` in
   * `_shared/os-brief-edge.ts` prints "ABANDONED · attempt stopped" — so the
   * same mission does not read three ways in three places. The "not a pass"
   * closer is this function's own shape, carried by every arm around it.
   *
   * The INCONCLUSIVE arm below is UNCHANGED and is the control: a verifier that
   * genuinely ran and could not decide arrives with reason
   * `verdict_inconclusive`, misses this arm, and still prints exactly the
   * sentence it printed before — because for that mission the sentence is true. */
  if (reason === "verdict_abandoned") {
    return "The attempt stopped and the work was not graded. That is not a pass.";
  }
  if (state === "UNVERIFIED") {
    return settled
      ? "This mission closed with no verdict on record. Nothing graded it, so nothing here says it worked."
      : "No verdict yet. Nothing has graded this mission, and a running mission has not passed anything.";
  }
  /* 2026-08-31, later the same day. THE RESIDUAL POINTED AT THE SENTENCE THAT
   * CLAIMS THE MOST.
   *
   * The three arms above name their reason. This one did not: it matched the
   * WORD `INCONCLUSIVE` and so it was the bucket defined BY EXCLUSION, which
   * meant a `verdict_state_reason` this build does not recognise — a newer
   * Edge, a partial payload, a reason added after this bundle shipped —
   * inherited "The verifier ran and could not reach a decision." for free. That
   * sentence asserts a specific AGENT ACTIVITY, which §38 lists first among the
   * unfabricable, about a row from which no verifier was ever observed. It is
   * the same over-claim removed from the ABANDONED path a few hours ago, in the
   * same function, under the same rule the docstring above states in capitals:
   * THE REASON DECIDES, NOT THE WORD.
   *
   * THE FIX IS STRUCTURAL, NOT A REWORDING. `verdict_inconclusive` becomes a
   * POSITIVE match — it is now the only input that can print the verifier-ran
   * sentence — and the residual below catches everything else. This is
   * byte-for-byte the shape `undecidedInWindow` in
   * `_shared/founder-query-edge.ts:152-166` took an hour earlier, where the
   * `inconclusive` bucket was likewise the complement and likewise inherited
   * that sentence; the two files are one rule and should stay recognisably one.
   *
   * THE STATE IS STILL REQUIRED, not just the reason. A `verdict_inconclusive`
   * reason arriving beside a PASS or FAIL word keeps today's `null` rather than
   * printing an undecided sentence over a decided row.
   *
   * AN ABSENT REASON IS THE ROW-ONLY PATH, AND IT CARRIED THE SAME DEFECT
   * THROUGH THIS MORNING'S FIX. `verdict-evidence.ts:341` always ships a reason
   * beside an INCONCLUSIVE state, so nothing on the live plane moves. But
   * `verdictStateOf` above has a second entrance: a payload with no
   * `verdict_state` field folds a stored word of INCONCLUSIVE *or* ABANDONED
   * into `"INCONCLUSIVE"` from the row alone, and that path produces no reason
   * at all. So an ABANDONED attempt read on a plane that has not shipped the
   * field went on printing "The verifier ran and could not reach a decision."
   * after the arm above was added — the reason arm could not see it, because
   * there was no reason. The residual is what closes that entrance, and it is
   * why the fix had to be structural: with no reason in hand the two cases are
   * indistinguishable, and the honest sentence is the one that claims neither.
   *
   * THE RESIDUAL SENTENCE IS THIS FILE'S OWN, verbatim from the
   * `verdict_says_nothing` arm at the top of this function and from the
   * state-unknown arm below it. Both describe the ROW, which is the only thing
   * an unrecognised reason gives us, and name no agent because none was
   * observed. No fifth verdict word is invented to carry it: the word stays
   * INCONCLUSIVE and only the sentence changes.
   *
   * DOWNWARD-ONLY, and this is not theoretical. Migration 20260901090000 says
   * in its own header that `passed` survives one release and is then dropped;
   * with the column gone, `missionVerdictState` classifies a row
   * `{verdict:"PASS"}` as `verdict_says_nothing`, so on that day every graded
   * mission in the company arrives at this residual. Nothing here can mint a
   * PASS in either shape — what changes is that those missions are told their
   * row is unreadable instead of being told a verifier ran and could not decide
   * about work that passed. */
  if (state === "INCONCLUSIVE" && reason === "verdict_inconclusive") {
    return "The verifier ran and could not reach a decision. That is not a pass.";
  }
  if (state === "INCONCLUSIVE" || state === null || state === undefined) {
    return "A verdict row is present but does not say whether it passed. That is unreadable, not a pass.";
  }
  return null;
}

/**
 * Did the plane fail to READ `mission_steps`, as opposed to reading them and
 * finding none?
 *
 * THE TWO FACTS THIS SEPARATES. "This mission recorded no steps" is a
 * measurement: somebody looked at the ledger and it was empty. "We could not
 * read the steps" is not a measurement of anything. They must never render
 * alike, and until this commit they did — worse than alike, they rendered as
 * NOTHING, because `steps.length > 0` gated the whole Progress section and a
 * failed read arrives as `steps: null`.
 *
 * `payload.steps` IS NOT CONSULTED AS THE SIGNAL, for the same reason
 * `verdictReadFailed` refuses to read `verdict === null`: the caller cannot tell
 * from the value alone which fact it represents, and guessing is what produced
 * the defect. The distinction is carried by `steps_loaded` and `steps_error`,
 * which `workspace/index.ts` has shipped since 2026-08-16, and by nothing else.
 *
 * `=== false`, NEVER `!payload.steps_loaded`. `0` is falsy and `0` is exactly
 * what a successful read of a mission with no steps would report if any plane
 * ever ships this key as a count instead of a boolean — which is not
 * hypothetical: `verdicts_loaded` on this same payload WAS a row count until
 * 2026-08-30, and a truthiness test on it read the honest zero as a failed read.
 * A `{ steps_loaded: 0 }` payload is a read that HAPPENED, and this returns
 * false for it.
 *
 * `steps_error` is honoured on its own so that a plane which ships the message
 * without flipping the boolean still cannot pass a failure off as an absence.
 * `namedText` means an empty or whitespace-only string is not an error — the
 * Edge sends `null` on success, and a blank string is not evidence of anything.
 *
 * There is no nested-card branch here, unlike `verdictReadFailed`: the card
 * carries `step_count` (null on a failed read) but not `steps_loaded`, and
 * `step_count: null` is also what a card that never carried the key looks like
 * on the other payloads this app builds cards from. An ambiguous signal is not
 * an improvement on no signal, so it is left out and the caller claims nothing.
 *
 * @param {object|null|undefined} payload mission_detail payload
 * @returns {boolean} true only when the read is REPORTED to have failed
 */
export function stepsReadFailed(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (payload.steps_loaded === false) return true;
  return namedText(payload.steps_error) !== null;
}

/**
 * What the Progress panel says when it has no steps to draw.
 *
 * THREE RENDERS, AND ONLY THE MIDDLE TWO ARE SENTENCES. Steps present draws the
 * timeline and never reaches this function. The other two are the pair this
 * whole change exists to separate, and the reason they are one function is that
 * a reader comparing them must be able to see, in one place, that one of them
 * reports on the MISSION and the other reports on the READ.
 *
 * The settled split is the same split `verdictSentence` makes and for the same
 * reason: "no steps yet" and "no steps, ever" are both true statements about an
 * empty ledger, and which one is honest depends on whether the mission can
 * still write one. Neither invents a fifth state to carry it — a sentence
 * carries it.
 *
 * @param {boolean} readFailed the ledger read did not happen
 * @param {boolean} settled the mission can no longer write a step
 * @returns {string}
 */
export function stepsSentence(readFailed, settled) {
  if (readFailed === true) return STEPS_UNREADABLE_SENTENCE;
  return settled
    ? "This mission closed with no steps on record. The step ledger was read and it is empty, so there is no account of what happened along the way — nothing wrote one."
    : "No steps are on record yet. The step ledger was read and it is empty; steps appear here as the work writes them.";
}

/**
 * Did the plane CUT the step list before sending it?
 *
 * A DIFFERENT LIE FROM THE ONE ABOVE, AND IT NEEDS ITS OWN KEY. `stepsReadFailed`
 * separates a read that happened from one that did not. This separates a read
 * that returned EVERYTHING from one that returned the first slice of it. Both
 * arrive as a perfectly ordinary array of steps, and a list is read as the whole
 * list unless something says otherwise — so a 900-step mission drawn as 400 rows
 * tells the founder their employee did well under half of what it did, and every
 * count taken from those rows is wrong while looking precise (§38).
 *
 * `workspace/index.ts` has sent the key since 2026-08-16: `STEP_LIMIT = 400`,
 * `.limit(STEP_LIMIT + 1)`, `steps_truncated: allSteps.length > STEP_LIMIT`,
 * with a comment saying it exists "rather than silently implying the mission was
 * short". Nothing in `src/` read it until this commit. The Edge was right for two
 * weeks and the screen was wrong for two weeks — the same shape of miss as
 * `steps_loaded`, one payload key to the right.
 *
 * `=== true` AND NOTHING ELSE, FOR THE SAME REASON `steps_loaded` IS `=== false`.
 * A truthiness test here is worse than usual, because the plausible non-boolean
 * shapes for this key point in OPPOSITE directions: a plane that ships the number
 * of rows it dropped means `0` = nothing was cut, while a plane that ships the cap
 * it applied means `400` = a cap that may not have bitten. One value, two readings,
 * and no way to tell them apart from the value — so a number is not evidence of
 * truncation and is not evidence against it either. Only the boolean `true` says
 * the list was cut, and only the boolean `false` says it was not; see
 * `stepsWholeness` for the third answer this leaves room for.
 *
 * @param {object|null|undefined} payload mission_detail payload
 * @returns {boolean} true only when the plane REPORTS that it cut the list
 */
export function stepsTruncated(payload) {
  if (!payload || typeof payload !== "object") return false;
  return payload.steps_truncated === true;
}

/**
 * Three answers, because there are three: cut, whole, or nobody said.
 *
 * `"truncated"`  the plane said it cut the list. Say so where the steps are drawn
 *                and refuse every total derived from them.
 * `"whole"`      the plane said `steps_truncated: false`. The rows ARE the run, and
 *                a count of them is a real total.
 * `"unknown"`    no boolean came back — an older plane, a hand-built payload, or
 *                `src/lib/dev-client.js`, which sends `steps` with neither
 *                `steps_loaded` nor `steps_truncated` (measured 2026-08-30).
 *                Nothing was said, so nothing may be claimed: the rows are still
 *                drawn, because they are real rows that really came back, but the
 *                count of them is NOT reported as a total anywhere.
 *
 * The screen only shouts for `"truncated"`. `"unknown"` earns silence in the
 * timeline and a `Unknown` in the technical record, which is the honest split:
 * "we were told this was cut" is a fact about the run worth interrupting a reader
 * for, while "nobody told us either way" is a fact about the WIRE, and a banner on
 * every payload from an older plane would train the founder to ignore the banner
 * that matters.
 *
 * @param {object|null|undefined} payload mission_detail payload
 * @returns {"truncated"|"whole"|"unknown"}
 */
export function stepsWholeness(payload) {
  if (!payload || typeof payload !== "object") return "unknown";
  if (payload.steps_truncated === true) return "truncated";
  if (payload.steps_truncated === false) return "whole";
  return "unknown";
}

/**
 * What the founder reads, in the Progress panel, when the list was cut.
 *
 * TWO SCISSORS, TWO REPORTS — the shape `missions_truncated` already uses on the
 * missions list, deliberately reused rather than reinvented. The cap that cut the
 * list and the window that was returned are separate facts, and this sentence
 * reports both: how many rows arrived (a measurement) and how many the mission
 * actually took (not on the wire, therefore Unknown). It never subtracts one from
 * the other, because the plane sends no total to subtract from.
 *
 * IT ALSO REFUSES THE ORDER. The Edge orders by `seq` ASCENDING and keeps the
 * first slice, so on a cut payload the bottom row is step 400 of 900 — the middle
 * of the run, sitting exactly where a reader expects the latest thing that
 * happened. Which end was kept is not stated on the wire, so this claims neither
 * end and warns against reading the last row as the newest.
 *
 * `unknownWord` is a PARAMETER and not the imported `UNKNOWN` constant, for the
 * same reason `unreadableSentence` takes its nouns from its callers: the vocabulary
 * has exactly one home (`src/lib/honest-display.js`) and this helper stays a pure
 * function of its arguments, so it can be read, tested and evaluated without the
 * module's imports. Both callers pass `UNKNOWN`.
 *
 * @param {number|null|undefined} shownCount rows that actually arrived
 * @param {string} unknownWord the honest-display word for an unmeasured value
 * @returns {string}
 */
export function stepsTruncatedSentence(shownCount, unknownWord) {
  const n = Number.isFinite(shownCount) ? shownCount : null;
  const shown = n === null ? "the steps below" : `${n} step${n === 1 ? "" : "s"}`;
  return `Truncated — this is part of the run, not the run. The plane sent ${shown} and said the step ledger holds more. How many steps this mission actually took is ${unknownWord}, so read ${shown} as a floor and never as a total, and do not read the last row as the latest thing that happened: which end of the ledger was kept is ${unknownWord.toLowerCase()} too.`;
}

/**
 * Cost / model the founder may read. Missing → omit (or Unknown), never `$0` fiction.
 * Agent `cost` / `claimed_cost` / unsourced `cost_usd` are not the headline.
 *
 * THE LINE THAT WAS BUILT RIGHT AND NEVER FED. Every guard below has been
 * correct since it was written, and every mission still rendered Unknown,
 * because no producer ever stamped a `cost_source` a card could name. The
 * verdict's own `attempt_cost` (migration 20260830093000) is the first real
 * supply. It is read as a FALLBACK, after the cards: a card that already names
 * a ledger cost keeps its headline, so nothing that renders today changes
 * meaning — this only fills a row that has been empty every time.
 *
 * `durationText` is deliberately NOT part of `line`. Money and time are
 * different measurements with different availability: `usd` is absent on any
 * subscription run, `wall_seconds` is present almost always. Folding them into
 * one string would mean an unknown dollar figure suppressed a duration that was
 * genuinely measured, and `unknown` would stop meaning "no cost was measured".
 *
 * @param {object|null|undefined} detail
 * @param {object|null|undefined} summary
 * @returns {{ line: string|null, costText: string|null, costSource: string|null,
 *             model: string|null, modelSource: string|null, unknown: boolean,
 *             durationText: string|null }}
 */
export function missionCostDisplay(detail, summary) {
  const cards = [
    detail?.mission_card,
    detail?.card,
    summary,
    detail?.mission,
    detail,
  ].filter((c) => c && typeof c === "object");

  let costUsd = null;
  let costSource = null;
  let model = null;
  let modelSource = null;

  for (const card of cards) {
    if (costUsd === null) {
      const src = namedText(card.cost_source);
      const usd = asMeasuredUsd(card.cost_usd);
      if (usd !== null && isLedgerCostSource(src)) {
        costUsd = usd;
        costSource = src;
      }
    }
    if (!model) {
      const src = namedText(card.model_source);
      const name = namedText(card.attributed_model) || namedText(card.model);
      if (name && isLedgerCostSource(src)) {
        model = name;
        modelSource = src;
      }
    }
  }

  /* The verdict's own measurement, only where no card named one — and only
   * where the source it names is a ledger source. A `usd_source` the Edge
   * stamped as agent-shaped is refused here exactly as it would be on a card:
   * arriving on a newer field does not make a self-reported dollar measured.
   *
   * AND ONLY FROM A READ THAT HAPPENED. The Edge nulls `verdict` when the
   * verdicts read failed, so this is belt-and-braces — but a dollar amount or a
   * duration taken off a row the payload says was never fetched would be a
   * measurement nobody made, which is the one thing this function exists to
   * refuse. Unknown is the honest output there, and it is what falls out. */
  const attempt = attemptCostDisplay(
    verdictReadFailed(detail) ? null : detail?.verdict?.attempt_cost,
  );
  if (costUsd === null && attempt.usd !== null && isLedgerCostSource(attempt.usdSource)) {
    costUsd = attempt.usd;
    costSource = attempt.usdSource;
  }

  const costText = costUsd !== null && costSource ? fmtMeasuredUsd(costUsd) : null;
  const parts = [];
  if (costText && costSource) parts.push(`${costText} · ${costSource}`);
  if (model && modelSource) parts.push(`${model} · ${modelSource}`);

  return {
    line: parts.length ? parts.join(" · ") : null,
    costText,
    costSource,
    model,
    modelSource,
    unknown: parts.length === 0,
    unknownLabel: COST_UNKNOWN,
    durationText: attempt.duration,
  };
}

/**
 * Headline string, or null (omit the row). Never `$0` from a missing measurement.
 * @param {object} detail
 * @param {object} summary
 * @returns {string|null}
 */
export function costModelLine(detail, summary) {
  return missionCostDisplay(detail, summary).line;
}

/**
 * THE ONE LINE ABOUT THEIR DRAFT PULL REQUEST.
 *
 * `mission_detail` carries `draft_pr` (the user asked, in Employee Chat) and
 * `draft_pr_outcome` (what the worker reported — morning/lib/draft-pr.js via
 * report/index.ts, shape fixed by the CHECK in migration 20261007150000).
 * Self-contained on purpose: `test/the-draft-pr-outcome-reaches-their-mission-
 * page.test.js` evaluates exactly this function's source.
 *
 *   not asked                → null: no row at all
 *   asked, nothing reported  → "asked for — no outcome reported yet"
 *   opened, github.com URL   → "Draft pull request opened: " + the link
 *   opened, no address       → opened, and says the address was not reported
 *   not opened               → "No draft pull request — " + the reason in words
 *
 * The link is drawn only for an exact https://github.com/<owner>/<repo>/pull/<n>
 * address — the database already refuses anything else, and this is the second
 * lock on the one place a stored string becomes an href. A reason word this
 * page does not know is said as not recognised, never guessed at.
 */
export function draftPrOutcomeLine(detail) {
  if (detail?.draft_pr !== true) return null;
  const o = detail.draft_pr_outcome;
  if (!o || typeof o !== "object") return { text: "Draft pull request asked for — no outcome reported yet", url: null };
  if (o.opened === true) {
    const url = typeof o.url === "string"
      && /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}\/pull\/[1-9][0-9]{0,9}$/.test(o.url)
      ? o.url : null;
    return url
      ? { text: "Draft pull request opened: ", url }
      : { text: "Draft pull request opened — its address was not reported", url: null };
  }
  const WHY = {
    not_passed: "the mission did not pass",
    no_receipt: "no receipt was written for the mission",
    nothing_to_propose: "the mission left no new commit to propose",
    git_failed: "git could not read the repository's remotes",
    no_remote: "the repository has no git remote",
    ambiguous_remote: "the repository has several remotes and none is called origin",
    gh_missing: "gh (the GitHub CLI) is not installed on the machine",
    gh_failed: "gh could not be run on the machine",
    gh_not_authenticated: "gh is not signed in on the machine",
    detached_head: "the repository's HEAD was detached",
    on_mission_branch: "the repository was already on the mission's branch",
    push_failed: "the push to the remote failed",
    pr_create_failed: "gh pr create failed; the mission's branch was pushed and left on the remote",
    error: "the attempt failed unexpectedly",
  };
  return {
    text: `No draft pull request — ${Object.prototype.hasOwnProperty.call(WHY, o.reason) ? WHY[o.reason] : "the reason reported was not recognised"}`,
    url: null,
  };
}

export default function MissionDetailView({
  missionId,
  missionSummary,
  client,
  workspaceId,
  onBack,
  onOpenEmployee,
  onChatEmployee,
  onCancel,
  cancelling,
  team,
}) {
  const [detail, setDetail] = useState(null);
  const [detailUnavailable, setDetailUnavailable] = useState(false);
  const [fetchError, setFetchError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  /* The poll's own load(), handed out so the Retry beside a failed first read
   * asks through the same one-read-at-a-time gate the interval uses. */
  const loadRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    let readOnce = false;
    setDetail(null);
    setDetailUnavailable(false);
    setFetchError("");
    setRefreshError("");

    /* Keep asking while the mission could still move.
     *
     * This used to fetch once, so the page a founder opens to WATCH the work
     * was frozen from the moment it rendered — steps were landing every ~12s
     * and nobody asked for them again. Polling stops the moment the mission
     * settles (see shouldPollMission), so a finished mission is not polled
     * forever. Only a plane that answers `unknown action: mission_detail`
     * stops the poll on the first read; any other first-read failure backs off
     * and keeps asking, and an error after a good read keeps polling (see the
     * catch). */
    /* ONE READ AT A TIME (audit F209). mission_detail can take longer than a
     * tick; without this a slow earlier "running" answer landed after a newer
     * "completed" one had already stopped the poll, and froze a passed mission
     * as running with nothing left to correct it. A tick that finds a read
     * still out is skipped, so answers can only arrive in the order asked. */
    let inFlight = false;
    /* Back-off for a FIRST read that failed (EmployeeDetailView's pattern):
     * one more skipped tick per consecutive failure, capped near a minute. */
    let skip = 0;
    let failures = 0;
    const load = async ({ now = false } = {}) => {
      if (!client || !workspaceId || !missionId) return;
      if (inFlight) return;
      if (!now && skip > 0) { skip -= 1; return; }
      inFlight = true;
      try {
        const d = await fetchMissionDetail(client, workspaceId, missionId);
        if (cancelled) return;
        setDetail((prev) => (missionDetailChanged(prev, d) ? d : prev));
        setDetailUnavailable(false);
        setFetchError("");
        setRefreshError("");
        readOnce = true;
        failures = 0;
        skip = 0;
        if (!shouldPollMission(d?.mission) && timer) {
          clearInterval(timer);
          timer = null;
        }
      } catch (e) {
        // Edge has no mission_detail on this control plane. Show the summary
        // we already have — never a spinner that cannot resolve, never a
        // minted PASS / cost / step count from the empty catch.
        if (cancelled) return;
        /* AFTER A GOOD READ, ONE FAILED POLL IS A BLIP, NOT AN ABSENT ACTION
         * (audit F208). It used to wipe the loaded steps and verdict, say the
         * detail "is not on this control plane yet" and stop polling for good,
         * so a mission that finished a minute later was never shown. Keep what
         * was read, say the refresh failed, and keep asking. */
        if (readOnce) {
          setRefreshError(e.message || "the refresh did not answer");
          return;
        }
        /* A FIRST READ THAT FAILED IS NOT A MISSING DOOR EITHER. This branch
         * used to stop the poll for good and say the detail "is not on this
         * control plane yet" over a 401 from an expired session, a 5xx, or the
         * client's 60 s timeout on a cold start — on a plane that serves
         * mission_detail. A mission that passed a minute later was never shown.
         * Only an explicit `unknown action: mission_detail` reply means the
         * door is absent; that alone stops asking. Every other failure is said
         * in the plane's words, backs off, and keeps asking. */
        const said = String(e?.message || "").trim();
        const noDoor = /^unknown action:\s*mission_detail\b/i
          .test(String(e?.data?.error || said).trim());
        if (noDoor) {
          if (timer) { clearInterval(timer); timer = null; }
          setDetail(null);
          setDetailUnavailable(true);
          setFetchError(said || "mission_detail is not available");
          return;
        }
        failures += 1;
        skip = Math.min(failures, 11);
        setDetailUnavailable(false);
        setFetchError(said || "mission_detail did not answer");
      } finally {
        inFlight = false;
      }
    };

    /* `typeof`: the poll is also driven with this body sliced out of the
     * component (test/mission-detail-a-closed-mission-stays-closed.test.js),
     * where the ref is not in scope. */
    if (typeof loadRef !== "undefined") loadRef.current = () => load({ now: true });
    load();
    timer = setInterval(load, MISSION_POLL_MS);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [client, workspaceId, missionId]);

  const m = missionSummary || {};
  // §38: a mission with no title on record is untitled — not "Mission".
  const title = realText(detail?.mission?.title, detail?.mission?.goal, m.title)
    || "Untitled mission";
  const status = detail?.mission?.status || m.status;
  /* THE ROW THIS SCREEN ALREADY FETCHED, ASKED FOR THE RUN WORD TOO.
   *
   * `detail.mission` is the full Mission row (`select("*")`); the lines above
   * and below already read its title, status and goal. The run word was the one
   * thing still taken from the summary card alone — and the card is a rebuilt
   * subset, so a machine mission arrived here looking like cloud work and read
   * WORKING off seven old ledger steps while its lease had been expired for
   * twenty minutes. The card stays as the fallback: it is what this screen has
   * on first paint, and all it has when mission_detail is unavailable. */
  const words = missionHonestyWords({
    ...m,
    ...(detail?.mission || {}),
    status,
    needs_founder: m.needs_founder,
  });
  const st = words.state;
  const goal = realText(detail?.mission?.goal, m.goal, m.impact);
  const verdict = words.verified_label
    || realText(detail?.verdict?.label, m.verdict_label);
  const why = realText(
    detail?.verdict?.why,
    detail?.verdict?.reason,
    m.recommendation,
    m.why,
  );
  const costModel = costModelLine(detail, m);
  const costDisplay = missionCostDisplay(detail, m);

  /* THE DISTINCTION THIS WHOLE BLOCK EXISTS TO PROTECT.
   *
   * "We asked the plane and there is no verdict row" is UNVERIFIED — a fact
   * about the mission. "We could not ask the plane" is Unknown — a fact about
   * this browser. They are one boolean apart and they must never merge: a
   * flaky network printing UNVERIFIED over a mission that genuinely passed
   * would be fiction in the opposite direction, and just as false.
   *
   * `answered` is therefore true only when a payload actually came back. While
   * the first fetch is still in flight `detail` is null and `detailUnavailable`
   * is false, so nothing is claimed at all — the row keeps whatever word the
   * summary card arrived with, exactly as it did before. */
  const answered = Boolean(detail) && !detailUnavailable;
  /* AND THE SAME DISTINCTION ONE LAYER IN, WHICH IS WHERE IT WAS LOST.
   *
   * `answered` covers "this browser reached the Edge". It says nothing about
   * whether the Edge reached the verdicts table. Until 2026-08-30 nothing did:
   * a payload arrived with `verdict: null` because the SELECT had errored, and
   * this screen printed UNVERIFIED — "closed with no verdict on record" — over
   * a mission that may have passed. That is the same lie as a flaky network
   * printing UNVERIFIED, arriving through a different door, and it is worse,
   * because it wears the authority of a payload that came back. */
  const vUnreadable = answered && verdictReadFailed(detail);
  const vState = answered ? verdictStateOf(detail) : null;
  /* The one terminal list, not a private copy of it: the copy here lacked
   * refused, inconclusive and abandoned, so a closed mission was told its steps
   * "appear here as the work writes them" (audit F207). */
  const settled = SETTLED_MISSION_STATUSES.includes(
    String(status || "").trim().toLowerCase(),
  );
  const vTone = verdictTone(vState);
  /* Audit v2 F4: a PASS no separate credential vouches for says so beside the pill. */
  const vWorkerAttested = answered ? passIsWorkerAttested(detail) : false;
  const vReason = answered ? namedText(detail.verdict_state_reason) : null;
  const vSentence = answered
    ? verdictSentence(vState, settled, vReason, vUnreadable)
    : null;
  /* A row that arrived beside a FAILED read is not evidence, whatever it holds.
   * The Edge already nulls it, and this reader does not depend on that: every
   * row below (spend, skills, digest, critique) presupposes a read that
   * happened. */
  const vRow = answered && !vUnreadable ? detail.verdict : null;
  const vReadError = vUnreadable ? namedText(detail.verdicts_error) : null;
  const grants = skillsGrantedDisplay(vRow?.skills_granted);
  const pack = digestDisplay(vRow?.pack_digest);
  const critiquePath = namedText(vRow?.self_critique_path);
  const critiqueDigest = digestDisplay(vRow?.self_critique_digest);
  const attempt = attemptCostDisplay(vRow?.attempt_cost);
  // `m.executor` is a URI scheme (cli://claude-code), not a name. Same leak
  // as the Work list; same helper fixes it.
  /* THE OWNER IS THE EMPLOYEE; THE EXECUTOR IS THE TOOL (E2, 2026-10-29).
   * This line used to put the executor label ("script", "Claude") in the
   * Owner row ahead of the employee the mission row names, so Dana's mission
   * read "Owner: script". The executor now has its own "Runs on" row. */
  const executorName = executorLabel(m);
  /* HOW OFTEN THIS MISSION ASKED, AND WHO ANSWERED (criterion 18, shown).
   * Only once a payload came back, for the same reason as the Verdict row:
   * before that nothing is claimed. After it, a failed or absent questions
   * read prints Not measured — never 0. The rule and its words live in
   * `src/lib/mission-interventions.js`. */
  const questionLine = answered ? questionsAnsweredText(missionQuestions(detail, missionId)) : null;
  const prLine = draftPrOutcomeLine(detail);

  /* AND THE SAME DISTINCTION AGAIN, ON THE READ THE EDGE GOT RIGHT FIRST.
   *
   * `haveLedgerSteps` was `Boolean(detail?.steps?.length)`, which is one
   * expression holding three different facts down: a read that returned rows, a
   * read that returned none, and a read that never happened. The Edge has told
   * these apart since 2026-08-16 — `steps: stepsLoaded ? steps : null` beside
   * `steps_loaded` and `steps_error` — and nothing in this app read either key.
   * So the failure fell into the same branch as the empty success and the
   * Progress section disappeared, which on this page reads as "nothing ran".
   *
   * THE FOUR STATES, KEPT APART DELIBERATELY:
   *   stepsUnreadable   the read is reported to have failed. Claim nothing
   *                     about the mission, say what failed, and DO NOT fall
   *                     back to the summary timeline (below).
   *   haveLedgerSteps   rows came back. Unchanged behaviour, unchanged render.
   *   stepsMeasuredEmpty  the read happened and found zero rows. This is a
   *                     measurement and it earns a sentence of its own; it is
   *                     the one honest "nothing was recorded" on this page.
   *   noLedgerRead      no payload yet, no `steps` key at all, or an unknown
   *                     shape. Nothing was measured and nothing is claimed —
   *                     this is the only branch that may use the card's
   *                     timeline, and it is exactly today's behaviour.
   *
   * `Array.isArray` is the test for "a read happened", not `!= null`: it is the
   * one shape that can only come from a read that returned, and it keeps an
   * unknown plane that sends `steps: null` with no `steps_loaded` out of the
   * measured-empty branch, where it would produce a sentence nobody earned. */
  const stepsUnreadable = answered && stepsReadFailed(detail);
  const ledgerSteps = !stepsUnreadable && Array.isArray(detail?.steps) ? detail.steps : null;
  const haveLedgerSteps = Boolean(ledgerSteps?.length);
  const stepsMeasuredEmpty = ledgerSteps !== null && ledgerSteps.length === 0;
  const noLedgerRead = !stepsUnreadable && ledgerSteps === null;
  /* AND THE FIFTH STATE, WHICH IS NOT A STATE OF THE READ AT ALL.
   *
   * The four above are about whether the ledger was READ. This one is about
   * whether what came back is ALL of it, and it is orthogonal: a cut list is a
   * successful read, `haveLedgerSteps` is true, every row is genuine, and the
   * page is still lying — because a list is read as the whole list. It rides
   * alongside rather than joining the four, and it never suppresses the rows. */
  const stepsCut = !stepsUnreadable && stepsTruncated(detail);
  const stepsWhole = stepsWholeness(detail);
  /* THE FALLBACK IS FENCED, NOT REMOVED.
   *
   * `m.timeline` is a summary-card field, and a summary timeline is not the
   * ledger — it carries no seq, no kind, no detail, and nothing verified it.
   * Drawn inside the Progress block it is indistinguishable from ledger steps,
   * so on a FAILED read it would be worse than the vanishing section it
   * replaced: evidence-shaped, and not evidence. It may therefore only render
   * where nothing at all was read.
   *
   * Measured on this tree, 2026-08-30: nothing in `src/`, `supabase/functions/`
   * or `base44/` writes a `timeline` key onto a mission card, so this fallback
   * yields `[]` on every payload the product can currently produce. It is kept
   * rather than deleted because deleting a fallback is a different change with
   * a different blast radius than fencing one — but its being dead today is
   * also why the live symptom of this defect was the vanishing section. */
  const steps = haveLedgerSteps
    ? ledgerSteps.map((s) => s.title || s.kind || "Step")
    : (noLedgerRead ? (m.timeline?.map((t) => t.title) || []) : []);
  /* Only mark done/current from ledger steps we actually fetched. A summary
   * timeline with no detail must not pin the first row as "in progress".
   *
   * THE CLAMP IS DROPPED ON A CUT LIST, AND THAT IS THE POINT. `Math.min(steps
   * .length - 1, …)` pins the LAST VISIBLE ROW as "current" whenever every row
   * that arrived is settled. On a whole list that is right: the last step is
   * where the work is. On a cut list it is a fabricated claim about where the
   * employee is — the real current step is past the cap and was never sent, so
   * pointing at row 400 of 900 says "it is here" about a place it is not.
   * Unclamped, `settledStepCount` lands past the end of the window and no row is
   * marked current, which is exactly true: the current step is not on screen.
   *
   * AND A ROW WITH NO `state` IS NOT A ROW THAT HAS NOT SETTLED. The Supabase
   * plane's rows carry no `state` at all, so counting settled rows read zero
   * and painted row 0 "current" on a completed mission. `stepRail` — the same
   * call the employee card makes — marks every row done once the mission is
   * settled, marks none current while it runs (and says why in `note`), and
   * keeps the reading above, clamp and all, for rows that do carry state. */
  const rail = haveLedgerSteps
    ? stepRail(ledgerSteps, { missionSettled: settled, cut: stepsCut })
    : null;
  const stepIdx = rail ? rail.stepIdx : -1;
  const stepsReadError = stepsUnreadable ? namedText(detail.steps_error) : null;
  /* `agent_id` from the detail row (a deep link has no card) or the card,
   * then the older guesses. See `ownerOfWork`. */
  const owner = ownerOfWork(team, {
    agentId: detail?.mission?.agent_id ?? m.agent_id,
    missionId,
  });
  const technical = detail || (detailUnavailable && fetchError ? { error: fetchError } : null);
  /* THE STOP CONTROL `cancel_objective`'s answer points at.
   *
   * Only for a mission the plane will accept a stop for: `cancel_mission`
   * refuses every status outside running/verifying with 409, so a button on a
   * finished mission would be a control that cannot do anything. The
   * confirmation says exactly what the plane does and does not do — it
   * releases the machine lease and records the stop; it does NOT kill a tool
   * session already running on their Mac, and it writes no verdict. The plane's
   * terminal word is "failed" (its status vocabulary has no "cancelled" for a
   * mission), and the user is told that before the user presses, not after. */
  const stoppable = ["running", "verifying"].includes(String(status || ""));
  const confirmStop = () => {
    if (typeof window === "undefined" || typeof window.confirm !== "function") return true;
    return window.confirm(
      "Stop this mission?\n\n"
      + "This machine lets go of it, so nothing can report on, close or re-claim it, "
      + "and records that you stopped it (the plane's status word for it is \"failed\" — "
      + "its vocabulary has no \"cancelled\" for a mission; the summary says it was stopped, not that the work failed).\n\n"
      + "A tool session already running on your machine is NOT stopped from here — stop it there too.\n"
      + "No verdict is written.",
    );
  };

  return (
    <>
      <button type="button" className="back" onClick={onBack}>← Missions</button>
      {/* "Unassigned" is said only when nobody owns it: a card with no
        * department but an owner takes the owner's department, else "Work". */}
      <p className="page-kicker">
        {(m.department_id || owner?.department_id)
          ? deptLabel(m.department_id || owner?.department_id)
          : owner ? "Work" : deptLabel(null)}
      </p>
      <h1 className="page-title">{title}</h1>
      {detailUnavailable && (
        <p className="page-sub">
          Detail is not on this control plane yet.
        </p>
      )}
      {!detail && !detailUnavailable && fetchError && (
        <p className="page-sub">
          Mission detail could not be read — {fetchError}{/[.!?]$/.test(fetchError) ? "" : "."} Nothing here says
          whether it passed; still asking.{" "}
          <button type="button" className="btn" onClick={() => loadRef.current?.()}>Retry</button>
        </p>
      )}
      {refreshError && (
        <p className="page-sub">
          The last refresh did not answer ({refreshError}). What is shown was
          read before it; still asking.
        </p>
      )}

      <div className="section panel panel-pad">
        <dl className="kv">
          {goal && (
            <>
              <dt>Goal</dt>
              <dd>{goal}</dd>
            </>
          )}
          <dt>Status</dt>
          <dd>
            <span className={`st ${st}`}>
              <i />
              {missionHonestyLine({ ...m, status, needs_founder: m.needs_founder })}
            </span>
          </dd>
          {/* THE ROW USED TO DISAPPEAR WHEN THERE WAS NO VERDICT.
            * That is the failure this task exists to fix: a mission nobody
            * graded rendered as a page with no Verdict line at all, which reads
            * as "nothing to report here" rather than "nothing checked this".
            * Once the plane has answered, the row is always present and always
            * carries a word. */}
          {(answered || verdict) && (
            <>
              <dt>Verdict</dt>
              <dd>
                {answered
                  ? <span className={vTone ? `pill ${vTone}` : "pill"}>{vState || UNKNOWN}</span>
                  : verdict}
                {answered && vState === "PASS" && <small className="verdict-where"> {PASS_WHERE_CHECKED}</small>}
                {vState === "PASS" && vWorkerAttested && <small className="verdict-attestation"> {PASS_WORKER_ATTESTED}</small>}
                {/* THE SECOND WORD IS SUPPRESSED WHEN THE READ FAILED.
                  * `verdict` here is the summary card's grade word, and on a
                  * card it is `gradeMission`'s UNVERIFIED — which is derived
                  * from the same absence, from a different request, and may
                  * itself be unmeasured. Printing "Unknown UNVERIFIED" in one
                  * cell would hand back the exact word this fix removed, one
                  * space to the right of the honest one. */}
                {answered && !vUnreadable && verdict && verdict !== vState ? ` ${verdict}` : ""}
              </dd>
            </>
          )}
          {questionLine && (
            <>
              <dt>Questions answered</dt>
              <dd>{questionLine}</dd>
            </>
          )}
          {why && (
            <>
              <dt>Why</dt>
              <dd>{why}</dd>
            </>
          )}
          {costModel && (
            <>
              <dt>Cost / model</dt>
              <dd>{costModel}</dd>
            </>
          )}
          {prLine && (
            <>
              <dt>Pull request</dt>
              <dd>{prLine.text}{prLine.url && <a href={prLine.url} target="_blank" rel="noopener noreferrer">{prLine.url}</a>}</dd>
            </>
          )}
          <dt>Owner</dt>
          <dd>{owner?.name || m.owner || "—"}</dd>
          {executorName !== "—" && (
            <>
              <dt>Runs on</dt>
              <dd>{executorName}</dd>
            </>
          )}
        </dl>
      </div>

      {/* PROGRESS — AND THE THIRD CONDITION ON THIS LINE IS THE WHOLE FIX.
        *
        * `steps.length > 0` alone meant the section existed only when there was
        * something to draw, so both of the interesting cases — the read that
        * found nothing and the read that did not happen — rendered as an absent
        * section. An absent section on this page is not neutral: the founder is
        * reading it to find out what the work did, and a missing Progress block
        * answers "nothing". One of those two cases had not earned that answer.
        *
        * The section now appears whenever there is something TRUE to say, which
        * includes saying that we do not know. It still stays away entirely
        * while the first fetch is in flight and on a plane with no steps read
        * at all, because in those cases there is nothing true to say yet. */}
      {(steps.length > 0 || stepsUnreadable || stepsMeasuredEmpty) && (
        <div className="section">
          {/* THE WARNING GOES IN THE HEADING, NOT IN A FOOTNOTE UNDER THE LIST.
            * A note below 400 rows is read after the founder has already counted
            * them, if it is read at all. `.section-head` is `display: flex;
            * justify-content: space-between`, so the pill lands opposite the word
            * "Progress" — above the first row, at the width of the section, in the
            * same `pill warn` the rest of the OS uses for "this is not what it
            * looks like". Existing classes only; nothing moves when it is absent. */}
          <div className="section-head">
            <h2 className="section-title">Progress</h2>
            {stepsCut && (
              <span className="pill warn" data-steps-truncated="true">Truncated</span>
            )}
          </div>
          <div className="panel panel-pad">
            {stepsUnreadable ? (
              <>
                <p style={{ margin: "0 0 10px", color: "var(--muted)", fontSize: 13.5 }}>
                  {stepsSentence(true, settled)}
                </p>
                {/* The plane's own words, or an honest note that it sent none.
                  * Same shape as the verdict panel above: a founder who can see
                  * the error can tell a timeout from a permissions problem, and
                  * a founder who cannot must not be left thinking the blank
                  * space means something. */}
                {stepsReadError ? (
                  <p style={{ margin: 0, color: "var(--muted)", fontSize: 12.5, overflowWrap: "anywhere" }}>
                    The plane reported: <code>{stepsReadError}</code>
                  </p>
                ) : (
                  <p style={{ margin: 0, color: "var(--muted)", fontSize: 12.5 }}>
                    No error message came back with the failure, so why the read
                    failed is {UNKNOWN.toLowerCase()} too. Reload to try again;
                    the mission itself was not changed.
                  </p>
                )}
              </>
            ) : stepsMeasuredEmpty ? (
              /* THE ONE HONEST EMPTY STATE ON THIS PANEL. Somebody looked and
               * the ledger was empty — that is a measurement, and it is the
               * only branch entitled to tell the founder that nothing was
               * recorded. It is not a gap waiting to be filled with a
               * friendlier zero. */
              <p style={{ margin: 0, color: "var(--muted)", fontSize: 13.5 }}>
                {stepsSentence(false, settled)}
              </p>
            ) : (
              <>
                {/* THE SECOND HALF OF THE WARNING, WHERE THE ROWS ARE.
                  * The pill above says the list was cut; this says what that
                  * costs the reader — that the count is a floor, that the total
                  * is Unknown, and that the bottom row is not the newest. It is
                  * placed BEFORE the timeline for the same reason it is not a
                  * footnote: it has to arrive before the counting does. */}
                {stepsCut && (
                  <p
                    data-steps-truncated="true"
                    style={{ margin: "0 0 10px", color: "var(--warn)", fontSize: 13.5, fontWeight: 550 }}
                  >
                    {stepsTruncatedSentence(haveLedgerSteps ? ledgerSteps.length : null, UNKNOWN)}
                  </p>
                )}
                {rail?.note && (
                  <p data-step-state-unreported="true" style={{ margin: "0 0 10px", color: "var(--muted)", fontSize: 13.5 }}>
                    {rail.note}
                  </p>
                )}
                {/* Each row reads as what happened — title, target, detail, and
                  * the model's own words quoted, never ranked. The row lives in
                  * MissionProgressRow.jsx so a test can RENDER it; the labels
                  * and `stepIdx` are decided here and passed through untouched. */}
                <div className="progress">
                  {steps.map((s, i) => (
                    <MissionProgressRow
                      key={`${s}-${i}`}
                      label={s}
                      step={haveLedgerSteps ? ledgerSteps[i] : null}
                      index={i}
                      stepIdx={stepIdx}
                    />
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* WHAT PRODUCED THE VERDICT.
        *
        * The difference between "an AI did some work" and "an AI did work you
        * can check" is entirely in this block. Every row below is either a
        * measurement someone made or an honest word saying nobody did — there
        * is no third kind of row, and no row is omitted merely because its
        * value is absent, because a missing row is exactly how this page used
        * to hide the fact that nothing had been recorded.
        *
        * THE ONE CASE THAT DROPS THE ROWS, AND WHY IT IS NOT THAT RULE BENDING.
        * When the verdicts read FAILED, no value below was absent — none was
        * looked at. Six rows reading "Unknown" would together read as a verdict
        * record that happened to be empty, which is a claim about a row nobody
        * fetched. So the panel takes the same shape it already takes when the
        * whole payload is missing: one paragraph saying what did not happen,
        * plus the plane's own error. Not getting an answer is not an answer. */}
      {(answered || detailUnavailable) && (
        <div className="section">
          <div className="section-head">
            <h2 className="section-title">Verdict evidence</h2>
          </div>
          <div className="panel panel-pad">
            {detailUnavailable ? (
              <p style={{ margin: 0, color: "var(--muted)", fontSize: 13.5 }}>
                The verdict could not be read from this control plane, so this
                mission is neither passed nor unverified here — it is unknown.
                Not getting an answer is not an answer.
              </p>
            ) : (
              <>
                <p style={{ margin: "0 0 10px" }}>
                  <span className={vTone ? `pill ${vTone}` : "pill"}>{vState || UNKNOWN}</span>
                  {vState === "PASS" && <small className="verdict-where"> {PASS_WHERE_CHECKED}</small>}
                  {vState === "PASS" && vWorkerAttested && <small className="verdict-attestation"> {PASS_WORKER_ATTESTED}</small>}
                </p>
                {vSentence && (
                  <p style={{ margin: "0 0 14px", color: "var(--muted)", fontSize: 13.5 }}>
                    {vSentence}
                  </p>
                )}
                {vUnreadable ? (
                  <>
                    <p style={{ margin: "0 0 10px", color: "var(--muted)", fontSize: 13.5 }}>
                      Duration, spend, skills, pack digest and self-critique are
                      not listed at all. Every one of them would have to say
                      Unknown, and a list of Unknowns reads as a verdict that
                      recorded nothing — which nobody is in a position to say
                      about a record that was never fetched. Reload to try the
                      read again; the mission itself was not changed.
                    </p>
                    {vReadError ? (
                      <p style={{ margin: 0, color: "var(--muted)", fontSize: 12.5, overflowWrap: "anywhere" }}>
                        The plane reported: <code>{vReadError}</code>
                      </p>
                    ) : (
                      <p style={{ margin: 0, color: "var(--muted)", fontSize: 12.5 }}>
                        No error message came back with the failure, so why the
                        read failed is {UNKNOWN.toLowerCase()} too.
                      </p>
                    )}
                  </>
                ) : (
                <dl className="kv">
                  {/* Time first: it is the one figure a subscription run can
                    * always produce, so it is the row least likely to be a
                    * substitution word. */}
                  <dt>Duration</dt>
                  <dd>{attempt.duration || (attempt.recorded ? NOT_MEASURED : UNKNOWN)}</dd>

                  {/* THE SCAR ROW, AND A THIRD CASE BESIDE IT.
                    *
                    * A measured zero prints as an amount; a `usd` key that was
                    * absent from a cost record prints "Not measured"; and a
                    * mission with no cost record at all prints "Unknown". The
                    * first two must never look alike — a `toFixed` once printed
                    * a flat zero over an honestly measured fraction of a cent.
                    * The third is not the same fact as the second either: "the
                    * verifier recorded a cost and no dollars were metered" is an
                    * observation, "nobody recorded anything" is the lack of one,
                    * and the sentence below only makes sense for the former. */}
                  <dt>Spend</dt>
                  <dd>
                    {attempt.usdText
                      ? `${attempt.usdText} · ${attempt.usdSource}`
                      : (attempt.recorded ? NOT_MEASURED : UNKNOWN)}
                    {attempt.usdRefusedSource && (
                      <span style={{ display: "block", color: "var(--muted)", fontSize: 12.5, fontWeight: 400 }}>
                        A dollar figure was recorded against the source
                        “{attempt.usdRefusedSource}”, which is not a ledger
                        source. It is not shown, because a cost the worker
                        reported about itself is a claim rather than a
                        measurement.
                      </span>
                    )}
                    {attempt.recorded && !attempt.usdText && !attempt.usdRefusedSource && (
                      <span style={{ display: "block", color: "var(--muted)", fontSize: 12.5, fontWeight: 400 }}>
                        No metered spend was recorded. A run on a Claude Max or
                        Pro subscription has no dollar figure to record, and a
                        token count multiplied by a list price nobody paid would
                        be an invented number, not a cost.
                      </span>
                    )}
                  </dd>

                  <dt>Tokens</dt>
                  <dd>
                    {attempt.inputTokens || attempt.outputTokens
                      ? `${attempt.inputTokens || UNKNOWN} in · ${attempt.outputTokens || UNKNOWN} out`
                      : (attempt.recorded ? NOT_MEASURED : UNKNOWN)}
                  </dd>

                  {/* NULL and [] are different facts and the column says so. */}
                  <dt>Skills granted</dt>
                  <dd>
                    {!grants.recorded && UNKNOWN}
                    {grants.recorded && grants.skills.length === 0
                      && "None — the employee carried no skills on this attempt."}
                    {grants.recorded && grants.skills.length > 0 && (
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {grants.skills.map((s) => (
                          <li key={`${s.slug}@${s.version || "?"}`}>
                            {s.slug}
                            {s.version ? ` · v${s.version}` : ` · version ${UNKNOWN.toLowerCase()}`}
                          </li>
                        ))}
                      </ul>
                    )}
                    {vRow && !grants.recorded && (
                      <span style={{ display: "block", color: "var(--muted)", fontSize: 12.5, fontWeight: 400 }}>
                        The grant was not recorded. That is not the same as the
                        employee carrying nothing, which would be an empty list.
                      </span>
                    )}
                  </dd>

                  {/* Shown whole, and said for what it is: recorded, not yet
                    * recomputable by them. Offering a check the user cannot run would
                    * be the writer's word twice (see the comment above
                    * PACK_DIGEST_DECOY_FIELD). */}
                  <dt>Skill pack digest</dt>
                  <dd style={{ overflowWrap: "anywhere" }}>
                    {pack.recorded ? <code>{pack.digest}</code> : UNKNOWN}
                    {pack.recorded && pack.wellFormed && (
                      <span style={{ display: "block", marginTop: 4, color: "var(--muted)", fontSize: 12.5, fontWeight: 400 }}>
                        Recorded with this verdict, as the machine that ran the
                        mission reported it. It cannot yet be
                        recomputed outside SessionTwin: no tool that does it
                        ships to customers. Independent recompute:{" "}
                        {NOT_MEASURED}. Read it as SessionTwin's own record of
                        which instructions ran, not as a check you have repeated.
                      </span>
                    )}
                    {pack.recorded && !pack.wellFormed && (
                      <span style={{ display: "block", marginTop: 4, color: "var(--muted)", fontSize: 12.5, fontWeight: 400 }}>
                        That is not the shape a pack digest is written in
                        (<code>sha256:</code> followed by 64 hex characters), so
                        there is nothing to recompute it against. The value is
                        shown as recorded rather than hidden or corrected.
                      </span>
                    )}
                    {vRow && !pack.recorded && (
                      <span style={{ display: "block", color: "var(--muted)", fontSize: 12.5, fontWeight: 400 }}>
                        No pack digest on this verdict, so there is nothing to
                        recompute and no claim about which instructions ran.
                      </span>
                    )}
                  </dd>

                  {/* ABSENT IS DATA — BUT ONLY WHEN SOMEONE LOOKED.
                    *
                    * A null `self_critique_path` on a verdict that exists means
                    * verify checked at verify time and the file was not there:
                    * that is a real observation, it says the attempt was
                    * one-shot, and it is never a failure. With NO verdict row
                    * there was no verify step and nobody checked anything, so
                    * the same sentence would be an observation nobody made.
                    * Unknown is the only honest word for that case. */}
                  <dt>Self-critique</dt>
                  <dd style={{ overflowWrap: "anywhere" }}>
                    {critiquePath ? <code>{critiquePath}</code>
                      : (vRow
                        ? "None on record — the employee did not critique its own work, so this attempt was one-shot."
                        : UNKNOWN)}
                    {critiquePath && critiqueDigest.recorded && (
                      <span style={{ display: "block", marginTop: 4, color: "var(--muted)", fontSize: 12.5, fontWeight: 400 }}>
                        Content digest <code>{critiqueDigest.digest}</code> — an
                        edit to that file after the fact will not match.
                      </span>
                    )}
                    {critiquePath && !critiqueDigest.recorded && (
                      <span style={{ display: "block", marginTop: 4, color: "var(--muted)", fontSize: 12.5, fontWeight: 400 }}>
                        No content digest, so a later edit to that file would not
                        be detectable from here.
                      </span>
                    )}
                  </dd>
                </dl>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* THEIR RULING GOES DIRECTLY UNDER THE EVIDENCE THE USER JUST READ.
        *
        * `public.founder_rulings` (migration 20260830120000) has held zero rows
        * since the day it shipped, because nothing in this product could write
        * one — and docs/ACCEPTANCE-23.md row 22 reads NOT MET with exactly that
        * parenthesis: *(no ruling has ever been made)*. This is the door.
        *
        * It sits below Verdict evidence and above the Technical record on
        * purpose: a ruling is a judgement about what the user has just been shown,
        * so it belongs after the showing. Above it and the user would be ruling
        * before reading; inside the <details> and the one human act on this
        * page would be folded away behind a disclosure triangle.
        *
        * `verdictReadable` is `answered && !vUnreadable` — the same two-fact
        * distinction the rest of this file keeps apart, handed on rather than
        * flattened. While the first fetch is in flight, and after a verdicts
        * read that FAILED, this page does not know which row a ruling would
        * cite, and the panel refuses instead of guessing. A ruling cannot be
        * edited afterwards (`founder_rulings_guard` raises on every UPDATE), so
        * a wrong subject is permanent. */}
      <FounderRulingPanel
        client={client}
        workspaceId={workspaceId}
        missionId={missionId}
        verdictId={vRow?.id || null}
        verdictReadable={answered && !vUnreadable}
      />

      {technical && (
        <details className="evidence">
          <summary>Technical record</summary>
          <pre>{JSON.stringify(detail ? {
            mission_id: missionId,
            status,
            /* `null` here is load-bearing and is not tidied away. A reader of
             * this blob must be able to tell a column nobody wrote from a
             * column that was written empty, which is the same distinction the
             * rows above render in words. */
            verdict_state: vState,
            verdict_state_source: detail.verdict_state_source ?? null,
            verdict_state_reason: vReason,
            verdict_present: vRow ? true : false,
            /* Without these two, `verdict_state: null` in this blob is the same
             * ambiguity the screen above just resolved: a debugger must be able
             * to see whether the table was read at all. `?? null` and never a
             * default — an older plane that ships neither key says so. */
            verdicts_loaded: detail.verdicts_loaded ?? null,
            verdicts_error: detail.verdicts_error ?? null,
            pack_digest: vRow ? (vRow.pack_digest ?? null) : null,
            skills_granted: vRow ? (vRow.skills_granted ?? null) : null,
            self_critique_path: vRow ? (vRow.self_critique_path ?? null) : null,
            self_critique_digest: vRow ? (vRow.self_critique_digest ?? null) : null,
            attempt_cost: vRow ? (vRow.attempt_cost ?? null) : null,
            /* Null, never `[]`, when the questions were not read — the same
             * rule as `steps_loaded` below. This was `|| []` over a key the
             * plane did not send, so it printed an empty queue every time. */
            approvals: Array.isArray(detail?.approvals)
              ? detail.approvals.map((a) => ({ id: a.id, answered: a.answered, answered_by: a.answered_by ?? null, kind: a.kind }))
              : null,
            approvals_loaded: detail?.approvals_loaded ?? null,
            approvals_error: detail?.approvals_error ?? null,
            approvals_truncated: detail?.approvals_truncated ?? null,
            /* THE READ, REPORTED — for the same reason `verdicts_loaded` sits
             * above. `steps_total` was `detail?.steps?.length`, which is
             * `undefined` on a failed read and therefore DROPPED by
             * JSON.stringify, while `steps` fell through `|| []` and printed an
             * empty array. A debugger reading this blob saw a mission with a
             * ledger that had been read and found empty. It had not been read.
             * Null, never 0 and never `[]`, when there was no read to count. */
            steps_loaded: detail?.steps_loaded ?? null,
            steps_error: detail?.steps_error ?? null,
            /* THE SCISSORS, REPORTED VERBATIM AND SEPARATELY FROM THE WINDOW.
             * Two scissors, two reports — the same rule the missions list follows
             * with `missions_truncated`. This is what the plane SAID (`null` when
             * it said nothing); `steps_shown` is what arrived; `steps_total` is the
             * claim, and it is only made when something backs it. A debugger who
             * sees `steps_total: "Unknown"` must be able to see, one line up, which
             * of the two reasons produced it. */
            steps_truncated: detail?.steps_truncated ?? null,
            /* WHAT THIS SCREEN ACTUALLY HAS. Always a real count of real rows. */
            steps_shown: ledgerSteps ? ledgerSteps.length : null,
            /* AND WHAT IT CLAIMS THE MISSION DID — which until this commit was
             * `ledgerSteps.length` unconditionally, i.e. the number 400 printed
             * under the name `steps_total` for a mission that took 900 steps. A
             * cap reported as a completeness. The count is only a total when the
             * plane says nothing was cut; otherwise the total is not on the wire
             * at all — there is no `steps_available`, no `steps_count`, nothing to
             * subtract from — and Unknown is the only true answer. Never a bare
             * 400 that reads as the total, and never `null`, which on this blob
             * already means "there was no read to count". */
            steps_total: !ledgerSteps
              ? null
              : (stepsWhole === "whole" ? ledgerSteps.length : UNKNOWN),
            steps_total_source: !ledgerSteps
              ? null
              : (stepsWhole === "whole"
                ? "counted — the plane reported steps_truncated: false"
                : (stepsWhole === "truncated"
                  ? "not on the wire — the plane cut the list and sends no total"
                  : "not on the wire — the plane did not say whether the list was cut")),
            /* WHICH steps arrived, when only some did. `seq` is monotonic per
             * mission (assigned in report/index.ts), so the pair below is the one
             * measurement that tells a reader where in the run this window sits.
             * Null, never guessed, when a producer did not write `seq`. */
            steps_seq_first: haveLedgerSteps && Number.isFinite(ledgerSteps[0]?.seq)
              ? ledgerSteps[0].seq : null,
            steps_seq_last: haveLedgerSteps && Number.isFinite(ledgerSteps[ledgerSteps.length - 1]?.seq)
              ? ledgerSteps[ledgerSteps.length - 1].seq : null,
            /* The preview is `slice(-8)`, i.e. the last 8 OF WHAT ARRIVED. That is
             * only "the last 8 of the mission" when nothing was cut. */
            steps_preview_note: (ledgerSteps?.length || 0) > 8
              ? (stepsWhole === "whole"
                ? "Showing the last 8 of steps_total"
                : (stepsWhole === "truncated"
                  ? `Showing the last 8 of steps_shown — NOT the last 8 of the mission: the list was cut, and which end of the ledger was kept is ${UNKNOWN.toLowerCase()}`
                  : `Showing the last 8 of steps_shown; whether anything was cut is ${UNKNOWN.toLowerCase()}, so whether these are the mission's last 8 is ${UNKNOWN.toLowerCase()} too`))
              : undefined,
            steps: ledgerSteps
              ? ledgerSteps.slice(-8).map((s) => ({
                seq: s.seq, kind: s.kind, title: s.title,
              }))
              : null,
          } : technical, null, 2)}</pre>
        </details>
      )}

      {(owner || (stoppable && onCancel)) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {owner && (
            <button type="button" className="btn btn-secondary" onClick={() => onOpenEmployee?.(owner)}>
              View {owner.name?.split(" ")[0] || "employee"}
            </button>
          )}
          {owner && onChatEmployee && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onChatEmployee(owner, {
                draft: draftFromMission(detail?.mission || m, owner),
                from: "Mission",
              })}
            >
              Chat with {owner.name?.split(" ")[0] || "owner"}
            </button>
          )}
          {stoppable && onCancel && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={cancelling}
              onClick={() => { if (confirmStop()) onCancel(missionId); }}
            >
              {cancelling ? "Stopping…" : "Stop this mission"}
            </button>
          )}
        </div>
      )}
    </>
  );
}
