/**
 * Independent Verdict decision. Not the worker, not report close.
 *
 * `passed` is taken only from a stored VerificationVerdict step that names
 * `fn://verify`. Worker `status=completed`, MissionCompleted, and a request
 * body `passed` field are not inputs. Unbound / missing head cannot be PASS.
 *
 * WHAT THIS DOES NOT PROVE (do not weaken this comment):
 * The independent verifier is *local stwin*, on the founder's machine. The
 * cloud records its verdict; it does not re-run it and holds no key to
 * authenticate the ledger head (see `verify-gate.ts`). So a Verdict attests
 * "a machine holding this workspace's credential reported that its local
 * verifier passed" — bounded by the integrity of that machine, on which the
 * agent also has shell. `head_authenticated:false` carries that bound in the
 * row itself. Closing it needs a per-machine head key issued at pair time and
 * recomputed here; until then nothing may render a Verdict as cryptographic
 * proof (THE-COMPANY.md §21 §38).
 *
 * THE TWO PLANES DO NOT VERIFY ALIKE — do not infer parity from the shared
 * vocabulary. `base44/shared/verify.js` + `base44/functions/verify/entry.js`
 * are a genuinely independent verifier: they read the work from storage, RUN
 * the contract's checks against what the worker produced, refuse when the
 * caller cannot name an `executor` distinct from the `verifier`, and count a
 * check that could not run as a failure rather than a skip. Their own note is
 * the distinction in one line — "a verifier that accepts the work as an
 * argument is a verifier the caller can lie to."
 *
 * This module does not do that. It RECORDS a verdict computed by stwin on the
 * founder's machine, because the cloud cannot run the customer's repo. That is
 * a consequence of the wire, not an oversight — but it means a Verdict on this
 * plane is a weaker claim than a Verdict on that one, and no surface may
 * present the two as the same thing.
 */

/**
 * 2026-08-31 · WHY THIS MODULE STOPPED SPEAKING IN BOOLEANS.
 *
 * The runtime's verdict vocabulary is closed at PASS, FAIL, INCONCLUSIVE,
 * ABANDONED, and the rule bolted to it is that INCONCLUSIVE is never promoted to
 * PASS and never collapsed into FAIL — everything that could not be measured
 * returns INCONCLUSIVE (`.claude/skills/stwin-effect-vocabulary/SKILL.md`). This
 * module knew two of the four. `independentVerdictsFromSteps` counted a step
 * only when it read PASS or FAIL, so a local verifier that honestly reported
 * INCONCLUSIVE was SKIPPED; `decideVerdictRow` then fell into its
 * `!independent.length` branch and the control plane answered 409 "no
 * independent VerificationVerdict in storage — worker completed is not a
 * Verdict" for a mission whose verifier had run, reported, and stored its
 * answer. That is the same defect the relabelled-step comment further down
 * already records — a refusal that misdescribes its own evidence — arriving
 * through the other door. The four words now travel whole and are written into
 * the row. `passed` is kept and is exactly `verdict === "PASS"`, so no reader
 * downstream changed meaning without being asked to. An unbound head still
 * forces a non-PASS outcome, but it now produces INCONCLUSIVE rather than
 * something a reader can mistake for FAIL, because an unauthenticated head means
 * we could not measure, not that the work was wrong; a FAIL under an unbound
 * head stays FAIL, because softening a measured negative for a chain the worker
 * declined to sign would hand every worker an escape hatch it can reach by not
 * signing. Nothing here can spell UNVERIFIED: that state is derived from the
 * ABSENCE of a row (migration 20260830093000) and a written word must never be
 * able to claim it. The same wave's migrations carry the other half — the row
 * now stores the word, what was cited, the verifier's own probability and one
 * sentence of prose — and a PASS or a FAIL that cites nothing it examined is
 * recorded INCONCLUSIVE, because `verify()` returns PASS over an empty list of
 * results and the database refuses to store that as a measurement.
 *
 * ── EVERY WRITE PATH STAMPS THE WORD. HOW THAT WAS ENUMERATED ─────────────
 *
 * Added later the same day, once the READERS had moved off `passed`. The
 * writers are the other half of the condition migration 20260901090000 names
 * for dropping the column, and a list from memory would have been worthless, so
 * this one is from grep over the whole functions tree:
 *
 *     grep -rn 'from("verdicts")' supabase/functions/
 *
 * Seven hits, and only ONE of them writes:
 *
 *   · `verify/index.ts` firstInsert — spreads `decision.verdictColumns`, so the
 *     word has always been on it.
 *   · `verify/index.ts` retry — `insert(decision.row)`, the pre-wave columns
 *     ALONE. This was the path that leaned on the shim, and it is now split in
 *     two: it stamps the word whenever the column exists, and falls back to
 *     `decision.row` only on a plane that has no `verdict` column at all.
 *   · `verify/index.ts` unique-conflict lookup, and three in
 *     `workspace/index.ts` — all `.select(...)`. Reads, not writes.
 *
 * ONE DERIVATION, NOT TWO. `decideVerdictRow` computes `verdict` once and sets
 * `passed = verdict === "PASS"` from it (see the `passed` line below), so the
 * flag and the word cannot disagree by construction — the same equality
 * `verdicts_passed_agrees_with_verdict` enforces in the database. They are
 * returned in two objects rather than one for the missing-column fallback and
 * for no other reason, and `row` is deliberately still the pre-wave shape: a
 * plane that has not had this wave's migration applied must stay able to record
 * a Verdict at all. Nothing recomputes the word from a second input, which is
 * the rule that would have prevented the two defects this session opened with.
 *
 * WHAT THIS DOES TO THE SHIM, SAID PRECISELY. The one-release trigger
 * `verdicts_verdict_follows_passed` translates the single legacy shape — no
 * `verdict` named, `passed = true` — into PASS. After this change no insert
 * from this deployment reaches it when the column exists: the only remaining
 * word-less insert is the one taken when the column is ABSENT, and on that
 * plane the trigger from the same migration is absent too. So the shim is
 * unreachable FROM THE EDGE FUNCTIONS. It is NOT proven unreachable in general
 * — psql, `supabase/scripts/`, a backfill, or any client holding the service
 * role can still insert a bare `{passed:true}` row, and none of those are in
 * this territory or in this enumeration. `migration-hand` should keep the
 * trigger for that reason and not on the strength of this handler.
 *
 * AND THE COLUMN IS NOW DROPPABLE, WHICH IS STILL NOT DROP IT. Readers moved
 * (`verdict-evidence.ts`, `os-brief-edge.ts`), writers stamp; both preconditions
 * the migration names are met. The drop remains the single change most likely to
 * expose a reader nobody enumerated, this enumeration covers `supabase/functions`
 * and nothing else, and the timing is the founder's. What was built is the
 * option, not the event.
 */
import { normalizeVerdictWord, rejectUnsignedHead } from "./verify-gate.ts";
import { CLOUD_CLAIM_SOURCE, GRANT_STEP_TYPE } from "./verdict-evidence-write.ts";
import { EVIDENCE_KIND } from "./step-kind.ts";
import { sliceChars } from "./char-length.ts";

export type Row = Record<string, unknown>;

export const VERIFIER = "fn://verify";

/**
 * Verifier identities a VerificationVerdict step may honestly carry.
 *
 * `independent-verifier` is what stwin's supervisor actually writes
 * (stwin/src/supervise.js — `verify(... verifier: "independent-verifier")`),
 * and it is the only name a real local ledger has ever carried. `fn://verify`
 * stays accepted for steps this function's own re-grades may have minted.
 * Anything else — absent, empty, or unknown — is not evidence.
 */
export const ACCEPTED_INDEPENDENT_VERIFIERS: ReadonlySet<string> = new Set([
  VERIFIER,
  "independent-verifier",
]);

/**
 * The closed verdict vocabulary, and only these four.
 *
 * A word outside the set is refused, not interpreted: "UNKNOWN", "Blocked",
 * "skipped", "" and absent are all still "not evidence", exactly as they were
 * when this function only understood two words. UNVERIFIED is deliberately
 * absent — it is derived from a missing row and can never be written.
 */
export const VERDICT_WORDS = ["PASS", "FAIL", "INCONCLUSIVE", "ABANDONED"] as const;
export type VerdictWord = typeof VERDICT_WORDS[number];
const VERDICT_WORD_SET: ReadonlySet<string> = new Set<string>(VERDICT_WORDS);

/**
 * ONE THING THAT WAS EXAMINED. The shape `verify()` already returns.
 *
 * `{id, status, judged, detail}` per predicate (stwin/src/verify.js:1290),
 * where `judged` is what separates a deterministic measurement from a model's
 * opinion, plus `exit_code` when the source carried one. Migration
 * 20260901093000 stores this array and CHECKS it: PASS and FAIL must cite at
 * least one entry, INCONCLUSIVE and ABANDONED may cite none.
 *
 * NOTHING IS INVENTED FOR IT AND NOTHING IS SUMMARISED INTO IT. That migration
 * refuses a placeholder in as many words — "a manufactured citation is worse
 * than an empty array because it reads like a measurement" — so the verifier's
 * own name, the ledger head hash and the pack digest are all deliberately NOT
 * entries here: the first two are not predicates, and all three are already
 * columns on this same row. An entry that would carry neither an `id` nor a
 * `status` is dropped, because a record that a check existed, with nothing
 * naming it and no ruling on it, cites nothing.
 *
 * 2026-08-31 (second): that last sentence said `neither`, and `neither` is what
 * a wire-check audit walked through — half an entry was a whole citation, and
 * `{"id":"x"}` with no ruling passed the database's array-length check. It is
 * `either` now: an entry needs a name AND a word from the closed four, on every
 * path. The argument is under `readEvidenceFromVerdictStep`, with the payload.
 */
export type EvidenceEntry = Record<string, unknown>;

export function isVerdictUniqueConflict(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  return code === "23505" || msg.includes("verdicts_mission_attempt_uidx");
}

export function isMissingVerdictsRelation(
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
    || (msg.includes("verdicts") && msg.includes("does not exist"))
  );
}

function payloadOf(step: Row): Row {
  return step.payload && typeof step.payload === "object" && !Array.isArray(step.payload)
    ? step.payload as Row
    : {};
}

function stepType(step: Row): string {
  const p = payloadOf(step);
  return String(p.stwin_type || step.local_event || p.raw_type || "");
}

function text(v: unknown, limit: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  return s.length > limit ? sliceChars(s, limit) : s;
}

function whole(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) ? v : null;
}

/** A probability, or nothing. 0 and 1 are values; neither stands in for UNKNOWN. */
function unitInterval(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
}

/**
 * WHAT THE STEP ACTUALLY CITED, in the shape the column is checked against.
 *
 * `verdictEvent()` (stwin/src/verify.js:947) puts the per-predicate results on
 * `results`, which is where every entry here comes from. THE REAL CLIENT DOES
 * NOT SEND THEM TODAY: `morning/lib/ledger.js` maps a VerificationVerdict to a
 * payload of exactly `{passed, verdict, verifier}`, dropping `results` on the
 * floor, so on today's wire this returns `[]` for every genuine run and
 * `decideVerdictRow` records INCONCLUSIVE rather than a PASS that cites
 * nothing. That is a fact about the wire and it is written down in the handoff,
 * not worked around here: filling the array to keep a PASS alive would be the
 * manufactured citation migration 20260901093000 refuses by name.
 *
 * Only `id` and `status` decide whether an entry is a citation at all. `judged`
 * is carried when the source said so and NEVER guessed — the whole value of
 * that key is that it separates a measurement from a model's opinion, and a
 * default would erase the distinction it exists to draw.
 */
/**
 * 2026-08-31 · AN OBSERVATION IS NAMED AND RULED ON. ONE STRING WAS NOT ENOUGH.
 *
 * A wire-check audit defeated the evidence guarantee this whole wave was built
 * to create, with a body a machine credential can POST to `functions/report`
 * and nothing else. Verbatim, so nobody re-widens it:
 *
 *     {"stwin_type":"VerificationVerdict","verifier":"stwin-verify",
 *      "verdict":"PASS","passed":true,"command":"x"}
 *
 * ONE CORRECTION TO THAT REPORT, MEASURED HERE BEFORE THE FIX, because a
 * refusal — or a finding — that misdescribes its evidence is the failure this
 * file keeps meeting. As written, with `verifier:"stwin-verify"`, that payload
 * is refused one gate EARLIER: `ACCEPTED_INDEPENDENT_VERIFIERS` holds only
 * `fn://verify` and `independent-verifier`, so `independentVerdictsFromSteps`
 * skipped it and `decideVerdictRow` answered `no_independent_evidence`. Swap
 * the name for `independent-verifier` — the one every real ledger writes, so
 * this is not a hard step — and the defeat is exactly as described:
 *
 *     evidence -> [{"id":"x"}]        verdict PASS   passed true
 *     reason   -> "The independent verifier reported PASS over 1 cited check,
 *                  against a bound ledger head."
 *
 * A PASS that examined nothing, past the `!evidence.length` branch below and
 * past `jsonb_array_length(evidence) >= 1` in migration 20260901093000, on the
 * strength of one string field. Two more doors were the same width and needed
 * no `command` at all — both measured, both PASS, both stored:
 *
 *     results: [{"ok":true}]          -> evidence [{"status":"PASS"}]
 *     results: [{"status":"sort of"}] -> evidence [{"status":"SORT OF"}]
 *
 * THE PRINCIPLE, AND IT IS NOT A PATCH TO THE `command` LINE. An entry in this
 * array is a record that something WAS OBSERVED, and the minimum record of an
 * observation is two halves that must both be present:
 *
 *   · a predicate identity — WHICH check ran. `verify()` always has one
 *     (`pred.id`, stwin/src/verify.js:1290); a citation that names nothing
 *     cannot be looked up, argued with, or re-run.
 *   · a ruling from the CLOSED vocabulary — WHAT it came to. PASS, FAIL,
 *     INCONCLUSIVE or ABANDONED, the same four words the verdict itself is
 *     limited to, normalised through the same `normalizeVerdictWord` the
 *     verdict word goes through. `verify()` emits exactly PASS / FAIL /
 *     INCONCLUSIVE per predicate and nothing else. A word outside the four is
 *     refused rather than interpreted — "SORT OF" is not a ruling — and it does
 *     not fall back onto a boolean either, because a caller that wrote an
 *     unknown word has not been silent, it has said something this side does
 *     not understand.
 *
 * Both halves or the entry is dropped, and the rule is applied to EVERY
 * candidate from EVERY source: `results`, `evidence`, `checks`, and the single
 * command reported on the step itself, which used to be appended AFTER the drop
 * rule and so could never be dropped at all. That trailing entry now goes
 * through the same gate as the rest and — carrying an id and no ruling — is
 * refused by it. A bare command name with no outcome is not an observation of
 * anything, and `exit_code` is not a ruling: reading "exit 0" as PASS is a
 * judgement, and this module does not make judgements about work it did not
 * watch.
 *
 * WHAT THIS DOES NOT CLAIM. It does not make a citation unforgeable. A caller
 * that can post `{"id":"x","status":"PASS"}` still asserts rather than proves,
 * and it always could — the trust boundary on this plane is the machine
 * credential and the verifier allowlist, and the header of this file already
 * says the cloud cannot re-run the customer's repo. What it removes is the
 * cheaper thing: evidence that never even had the SHAPE of a measurement, which
 * is what the constraint in the database was reading when it counted an array
 * length. A PASS or FAIL left citing nothing after this filter is recorded
 * INCONCLUSIVE by `decideVerdictRow`, with the absence named in `reason` — that
 * rule was already written; this is what makes it unreachable by assertion.
 */
export type EvidenceReading = {
  entries: EvidenceEntry[];
  /** Candidates offered as citations and refused. Named in `reason`, never hidden. */
  discarded: number;
};

/**
 * ONE CANDIDATE, ADMITTED OR NOT. The only place in this module that decides
 * what a citation is — every source funnels through it, which is the whole
 * correction of 2026-08-31.
 */
function observation(rec: Row): EvidenceEntry | null {
  const id = text(rec.id ?? rec.name ?? rec.predicate ?? rec.command, 300);
  const said = normalizeVerdictWord(rec.status);
  let status: VerdictWord | null = null;
  if (said) {
    // A word outside the closed four is refused, not interpreted — the same
    // rule the verdict word itself gets in `independentVerdictsFromSteps`.
    if (VERDICT_WORD_SET.has(said)) status = said as VerdictWord;
  } else if (rec.ok === true || rec.passed === true) {
    /* An entry that rules with a boolean instead of a word gets the same legacy
     * mapping the verdict itself gets one level up — `{ok}` / `{passed}` has
     * only ever meant these two words. Nothing else is inferred: an entry with
     * neither a status nor a boolean simply carries no ruling. */
    status = "PASS";
  } else if (rec.ok === false || rec.passed === false) {
    status = "FAIL";
  }
  // An entry whose word says PASS while its own boolean says false is not a
  // PASS, for the same reason the step-level contradiction resolves downward:
  // the other direction is a way to unsay a FAIL.
  if (status === "PASS" && (rec.ok === false || rec.passed === false)) status = "FAIL";

  const judged = text(rec.judged, 120);
  const detail = text(rec.detail ?? rec.message ?? rec.summary, 1000);
  const exit = whole(rec.exit_code ?? rec.exit);

  // BOTH HALVES OR NEITHER. A record that a check existed, naming none or
  // ruling nothing, cites nothing. `exit_code`, `detail` and `judged` cannot
  // carry an entry — they describe an observation, they are not one.
  if (!id || !status) return null;

  const entry: EvidenceEntry = { id, status };
  if (judged) entry.judged = judged;
  if (detail) entry.detail = detail;
  if (exit !== null) entry.exit_code = exit;
  return entry;
}

export function readEvidenceFromVerdictStep(step: Row): EvidenceReading {
  const p = payloadOf(step);

  const cited = Array.isArray(p.results)
    ? p.results
    : Array.isArray(p.evidence)
    ? p.evidence
    : Array.isArray(p.checks)
    ? p.checks
    : [];
  const candidates: unknown[] = [...cited];

  /* One command reported on the step itself rather than in a list. Same rule:
   * the command IS the id, the exit code is carried raw, and no status is
   * derived from it here — reading "exit 0" as PASS is a judgement, and this
   * module does not make judgements about work it did not watch.
   *
   * 2026-08-31: it is APPENDED AS A CANDIDATE and no longer pushed straight
   * onto the output. It used to be built with `id` always set and added below
   * the drop rule, which is what made `"command":"x"` a citation. Carrying no
   * ruling of its own, it does not survive `observation()` — and it is left
   * here, going through the gate, rather than deleted, so that there is exactly
   * one place that decides what a citation is and a future payload that does
   * name a per-command status is admitted by the same rule as everything else,
   * not by a second one written beside it. */
  const command = text(p.command ?? p.cmd, 300);
  const exit = whole(p.exit_code ?? p.exit);
  if (command) candidates.push(exit !== null ? { id: command, exit_code: exit } : { id: command });

  const entries: EvidenceEntry[] = [];
  let discarded = 0;
  for (const raw of candidates) {
    const entry = raw && typeof raw === "object" && !Array.isArray(raw)
      ? observation(raw as Row)
      : null;
    if (entry) entries.push(entry);
    else discarded += 1;
  }
  return { entries, discarded };
}

export function evidenceFromVerdictStep(step: Row): EvidenceEntry[] {
  return readEvidenceFromVerdictStep(step).entries;
}

/** The four-word verdict of one stored VerificationVerdict step. */
export type IndependentVerdict = {
  verdict: VerdictWord;
  seq: number;
  /**
   * Exactly `verdict === "PASS"`, kept beside the word so that every reader
   * written against the boolean shape keeps the meaning it was written against.
   * It is derived, never a second opinion.
   */
  passed: boolean;
  evidence: EvidenceEntry[];
  /**
   * How many candidate citations this step offered that were NOT observations
   * (2026-08-31). Carried so that `decideVerdictRow` can tell a verifier that
   * cited nothing from one that cited three things none of which named a check
   * or ruled with one of the four words. Both end INCONCLUSIVE; they are not
   * the same event, and a founder reading one sentence deserves to know which
   * the user is looking at.
   */
  discarded: number;
  /**
   * The verifier's own probability, if it reported one, and null otherwise.
   * NULL is UNKNOWN and is the right answer for every verdict this plane writes
   * today — `verify()` emits statuses, never probabilities. Never invented, and
   * never used to promote: an INCONCLUSIVE at 0.99 is still INCONCLUSIVE.
   */
  confidence: number | null;
  /** The verifier's own sentence about this verdict, if it sent one. */
  detail: string | null;
};

/** Only stwin VerificationVerdict. MissionCompleted is the worker's own report. */
/**
 * DID A DIFFERENT CREDENTIAL WRITE THE VERDICT THAN WROTE THE WORK?
 *
 * WHAT THIS IS NOT. It is not "was the work independently verified", and no
 * field it produces may be named `independent`. This module does not compute a
 * verdict — stwin does, on the customer's machine — so a cloud field claiming
 * independence would be exactly the fiction §38 forbids, on the surface built to
 * end fictions. It answers one narrow, checkable question: were the credentials
 * DISTINCT.
 *
 * WHY IT EXISTS. `scripts/local-plane/chain.js` §16 established that a worker's
 * own `close` cannot become a Verdict — the cloud demands a separate
 * `kind:"verify"` step. §17 then established that the SAME claim token may write
 * both, and the mission passes. Two labels, one party, and nothing could tell.
 *
 * WHY NOT A SCOPE. Every `cli_token` carries the same fixed `CLI_TOKEN_SCOPES`
 * (`requireScope` in `_shared/iam.ts`), and the worker in the field is exactly
 * that mode — so a scope cannot tell one claim token from another.
 * Identity works where a scope cannot.
 *
 * THREE ANSWERS, AND THE THIRD IS THE HONEST ONE MOST OF THE TIME:
 *   true   — the verify step's credential wrote no work step
 *   false  — the same credential wrote both
 *   null   — UNKNOWN: at least one relevant step carries no principal, because
 *            it predates the field or was written by a deployment that does not
 *            stamp it. Null is never reported as separation.
 */
/** The evidence-kind steps, in the order given. */
function verifyStepsOf(rows: unknown[]): unknown[] {
  return rows.filter((st) => String((st as { kind?: unknown })?.kind ?? "") === EVIDENCE_KIND);
}

/** The verify-kind step a verdict is read from: the one at `verdictSeq` when the
 * caller names it, else the last. A named seq with no such step is none. */
function decisiveVerifyStep(verifySteps: unknown[], verdictSeq: number | undefined): unknown {
  return verdictSeq === undefined
    ? verifySteps[verifySteps.length - 1]
    : verifySteps.filter((st) => Number((st as { seq?: unknown })?.seq || 0) === verdictSeq).pop();
}

export function verifierCredentialDistinct(steps: unknown[], opts: { verdictSeq?: number } = {}): {
  distinct: boolean | null;
  reason: string;
  verifier_principal: string | null;
  work_principals: string[];
} {
  const rows = Array.isArray(steps) ? steps : [];
  const principalOf = (st: unknown): string | null => {
    const p = (st as { payload?: Record<string, unknown> })?.payload;
    const v = p && typeof p === "object" ? (p as Record<string, unknown>).principal : null;
    return typeof v === "string" && v ? v : null;
  };
  const kindOf = (st: unknown) => String((st as { kind?: unknown })?.kind ?? "");

  const verifySteps = verifyStepsOf(rows);
  if (!verifySteps.length) {
    return { distinct: null, reason: "no_verify_step", verifier_principal: null, work_principals: [] };
  }
  /* The LAST verify step is the one a verdict is built from, matching the
   * "take the last" rule `storedHeadFromSteps` already follows — unless the
   * caller names the seq the verdict was actually read from (`decideVerdictRow`
   * does), because the last verify-KIND step need not be evidence at all, and a
   * later non-evidence step written by another credential must not lend its
   * separation to a verdict the worker wrote (audit v2 F4). A named seq that is
   * not a verify step here is UNKNOWN, never separation. */
  const decisive = decisiveVerifyStep(verifySteps, opts.verdictSeq);
  if (!decisive) {
    return { distinct: null, reason: "no_verify_step", verifier_principal: null, work_principals: [] };
  }
  const verifier = principalOf(decisive);
  /* CLOUD-AUTHORED STEPS ARE NOT WORK, and excluding them is not a loophole.
   *
   * Measured on a real Postgres: a mission chain contains steps the CLOUD wrote
   * — `source: "cloud_claim"` at the claim, `source: "cloud_verify"` beside the
   * verdict. They carry no worker principal and never will, and counting them as
   * unattributed work made this function answer UNKNOWN on every real mission:
   * correct by its own rule, and useless.
   *
   * A worker cannot dress its own step this way. On the step path `source` is
   * stamped AFTER the payload spread (`report/index.ts`, `source: "cli"`), so a
   * `source` sent over the wire is overwritten before it is stored — the same
   * mechanism that makes `principal` unforgeable. The only writers who can set a
   * `cloud_` source are the handlers themselves. */
  const cloudAuthored = (st: unknown) => {
    const p = (st as { payload?: Record<string, unknown> })?.payload;
    const src = p && typeof p === "object" ? String((p as Record<string, unknown>).source ?? "") : "";
    return src.startsWith("cloud_");
  };
  const work = rows.filter((st) => kindOf(st) !== EVIDENCE_KIND && !cloudAuthored(st));
  const workPrincipals = [...new Set(work.map(principalOf).filter((v): v is string => Boolean(v)))];

  if (!verifier) {
    return { distinct: null, reason: "verify_step_unattributed", verifier_principal: null, work_principals: workPrincipals };
  }
  /* A work step with no principal cannot be cleared. Reporting `true` here
   * would let one unstamped step launder the whole comparison — the vacuity
   * this repository keeps rediscovering. */
  if (work.length && work.some((st) => !principalOf(st))) {
    return { distinct: null, reason: "work_step_unattributed", verifier_principal: verifier, work_principals: workPrincipals };
  }
  if (!workPrincipals.length) {
    return { distinct: null, reason: "no_work_steps", verifier_principal: verifier, work_principals: [] };
  }
  const same = workPrincipals.includes(verifier);
  return {
    distinct: !same,
    reason: same ? "verifier_is_the_worker" : "distinct_credentials",
    verifier_principal: verifier,
    work_principals: workPrincipals,
  };
}

/**
 * WHO VOUCHES FOR A VERDICT — stored on the row as `verdicts.attestation`
 * (audit v2 2026-10-20, F4).
 *
 * `verifierCredentialDistinct` measured the question on every verdict and
 * `verify` reported the answer beside `enforced: false`, so a step the worker's
 * own claim token wrote, naming `independent-verifier`, was counted as
 * independent evidence by every founder surface. A verifier name is a string
 * any credential can type; the credential that wrote the step is the one thing
 * on this plane the worker cannot choose (`report` stamps `principal` after the
 * payload spread).
 *
 * Two words, closed — migration 20261020090000 CHECKs them:
 *   distinct_credential — the step the verdict was read from was written by a
 *                         credential that wrote none of the work, sits in a
 *                         seat no worker can mint (`principal_role`
 *                         "service", see `credentialRoleForAuth`), cannot
 *                         claim a lease (`principal_can_claim_leases` false),
 *                         and saw all of the work (no step after it).
 *   worker_attested     — anything else: the same credential, another token
 *                         of the same Mac, a hosted worker's token, or
 *                         UNKNOWN (an unstamped step, no seat, no work to
 *                         compare against). UNKNOWN is never separation.
 *
 * WHAT `distinct_credential` STILL DOES NOT PROVE. It proves the verdict was
 * written by a credential the worker could not mint for itself — not that
 * nobody coordinated with it, and not that the credential held the worker's
 * claim. CORRECTED (verifier on 5c3ee30): this said every step write needs
 * the mission's claim token. That is true only of the LEASED kinds —
 * `report`'s steps action asks for the claim token when the mission is
 * machine_queue, fleet or scan (and for a draft pull request outcome on any
 * kind). On every other CLI mission it checks none, so a service token with
 * `mission:answer` and without `mission:claim_lease` writes its verify step
 * there holding no claim at all — report's verifier door limits it to verify
 * steps, and does not ask for the claim (`verifyStepsOnly`, report/index.ts).
 *
 * Neither word changes the verdict itself. The honest flow today is one
 * `morning` token for both the work and the verdict; refusing it would refuse
 * every real run. What the word decides is whether a PASS may be called
 * verified — `verdictRowIsIndependentlyVerified` below, the one reader rule.
 *
 * THE DECISIVE STEP, NOT THE LAST VERIFY-KIND STEP. The comparison is made
 * against the step the verdict was read from (`verdictSeq`), so a later
 * non-evidence step written by another credential cannot lend its separation
 * to a verdict the worker wrote.
 */
export const VERDICT_ATTESTATIONS = ["distinct_credential", "worker_attested"] as const;

/** The seat `report` stamps as `principal_role` — written by
 * `credentialRoleForAuth` (_shared/hosted-worker-token.ts), which says what
 * each word means. */
export type CredentialRole = "workspace_machine" | "hosted_worker" | "service";

/** The only seat whose verdict step may count as separate from the worker. */
export const NON_WORKER_ROLE: CredentialRole = "service";
export type VerdictAttestation = typeof VERDICT_ATTESTATIONS[number];

export function verdictAttestation(steps: unknown[], verdictSeq: number, opts: { truncated?: boolean } = {}): {
  attestation: VerdictAttestation;
  /** Why — `credential.reason` when the tokens were not distinct, else one of
   * the seat reasons below. Reported by `verify`, never stored. */
  reason: string;
  /** The `principal_role` stamped on the decisive step, or null. */
  verifier_role: string | null;
  credential: ReturnType<typeof verifierCredentialDistinct>;
} {
  const credential = verifierCredentialDistinct(steps, { verdictSeq });
  const rows = Array.isArray(steps) ? steps : [];
  const decisive = decisiveVerifyStep(verifyStepsOf(rows), verdictSeq);
  const p = (decisive as { payload?: Record<string, unknown> } | undefined)?.payload;
  const rawRole = p && typeof p === "object" ? p.principal_role : null;
  const role = typeof rawRole === "string" && rawRole ? rawRole : null;
  if (credential.distinct !== true) {
    return { attestation: "worker_attested", reason: credential.reason, verifier_role: role, credential };
  }
  /* A chain read through a full window is part of a chain: the credential that
   * wrote the verdict may have written work the window cut off. */
  if (opts.truncated === true) {
    return { attestation: "worker_attested", reason: "steps_truncated", verifier_role: role, credential };
  }
  /* A VERDICT VOUCHES FOR WHAT IT SAW, AND NOTHING WRITTEN AFTER IT.
   *
   * Measured on the real handlers against 2495f05: the service token wrote the
   * PASS verify step, the worker's own token then wrote more work in the same
   * claim and closed, and this answered `distinct_credential` — a separate
   * party's PASS stretched over work it never saw. So any step after the
   * decisive one is the worker's word alone, with exactly two exceptions, each
   * of which a worker cannot produce from the wire:
   *   · a cloud-authored step (`cloud_*` source, stamped by the handlers);
   *   · the close's head citation — `kind:"ledger_head"`, `source:"worker_close"`,
   *     which `report` close writes at max(seq)+1, after the verdict on every
   *     real chain. The step path stamps `source:"cli"` after the spread, so a
   *     `ledger_head` sent through `steps` is not this, and counts.
   * Evidence-kind steps are NOT excepted here: a verify-kind step that is not
   * the verdict the row was read from is a report like any other. And a step
   * whose order cannot be shown — a seq equal to the verdict's, absent, or not
   * a number — is after: UNKNOWN is never separation (rule 11).
   *
   * SEQ IS AN ORDER ONLY BECAUSE THE DATABASE MAKES IT ONE. `report` assigns
   * it read-max-then-insert, so a worker batch that read max(seq) before the
   * verdict was written could insert after it, at seqs below the verdict's,
   * where this rule does not look. `unique (mission_id, seq)`
   * (20260812194500) refuses that insert: every seq up to the max the
   * verifier read is already taken. Executed on the real handlers
   * (`stale_batch` in verdict-attestation-probe.mjs); the constraint is
   * pinned by a-pass-the-worker-graded-itself-is-not-verified.test.mjs. An
   * equal seq is unreachable while it holds, and counts as after if it
   * does not. */
  const orderOf = (st: unknown): number => {
    const v = (st as { seq?: unknown })?.seq;
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) ? n : NaN;
  };
  const closeCitation = (st: unknown) => {
    const q = (st as { payload?: Record<string, unknown> })?.payload;
    return String((st as { kind?: unknown })?.kind ?? "") === "ledger_head"
      && Boolean(q && typeof q === "object" && q.source === "worker_close");
  };
  const cloudStep = (st: unknown) => {
    const q = (st as { payload?: Record<string, unknown> })?.payload;
    return Boolean(q && typeof q === "object" && String(q.source ?? "").startsWith("cloud_"));
  };
  const writtenAfter = rows.some((st) => {
    if (st === decisive || cloudStep(st) || closeCitation(st)) return false;
    const at = orderOf(st);
    return !Number.isFinite(at) || !Number.isFinite(verdictSeq) || at >= verdictSeq;
  });
  if (writtenAfter) {
    return { attestation: "worker_attested", reason: "work_after_verdict", verifier_role: role, credential };
  }
  /* DISTINCT TOKENS ARE NOT YET A DISTINCT PARTY. Two `stwin_` tokens are the
   * same Mac before and after a re-pair, and a `hosted_worker` token is a
   * worker — measured on the real handlers, each read as separation when only
   * the token label was compared. The seat decides: only a credential no
   * worker can mint (`NON_WORKER_ROLE`) may vouch, and a step with no seat, or
   * one this file was not taught, is UNKNOWN — worker-attested. */
  if (role !== NON_WORKER_ROLE) {
    return {
      attestation: "worker_attested",
      reason: role === "workspace_machine" || role === "hosted_worker"
        ? "verifier_is_a_worker_seat"
        : "verifier_seat_unknown",
      verifier_role: role,
      credential,
    };
  }
  /* A CREDENTIAL THAT CAN CLAIM A LEASE CAN BE THE WORKER, wherever it lives.
   * The `service` seat used to rest on an operator never leaving a
   * purpose-less token carrying `mission:claim_lease` where the worker can read
   * it — documented, not enforced. The plane cannot see where a token lives;
   * it can see what the token may do, and `report` stamps it
   * (`principal_can_claim_leases`, `credentialCanClaimLeases`). Only a stamped
   * `false` clears: absent, null, or anything else is UNKNOWN (rule 11). */
  if (p?.principal_can_claim_leases !== false) {
    return { attestation: "worker_attested", reason: "verifier_can_claim_leases", verifier_role: role, credential };
  }
  return { attestation: "distinct_credential", reason: credential.reason, verifier_role: role, credential };
}

/**
 * MAY THIS STORED VERDICT ROW BE CALLED INDEPENDENTLY VERIFIED?
 *
 * Only when the row proves it: its ledger head was authenticated by the plane
 * (`head_authenticated` — false on every row today, no head key exists), or
 * its verdict came from a distinct credential. A row with no attestation — one
 * written before the column, or on a plane whose migration is not applied — or
 * with any other value is NOT, because absence must never read as separation.
 * This says nothing about PASS or FAIL; callers ask it only of a PASS.
 */
export function verdictRowIsIndependentlyVerified(row: Row | null | undefined): boolean {
  if (!row || typeof row !== "object") return false;
  return row.head_authenticated === true || row.attestation === "distinct_credential";
}

/**
 * Did an insert fail because this deployment has no `verdicts.attestation`?
 *
 * Functions and migrations ship on separate commands, the reason
 * `isMissingVerdictColumn` and `isMissingEvidenceColumn` exist. Matched on the
 * column's own name, so it is disjoint from both (neither names `attestation`)
 * and it must run BEFORE `isMissingVerdictsRelation`, whose
 * "verdicts … does not exist" test would otherwise read a missing column as a
 * missing table. The fallback it licenses loses only the attestation, and a row
 * without one reads as worker-attested — the conservative direction.
 */
export function isMissingAttestationColumn(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const errCode = String(err.code || "");
  if (errCode === "42P01") return false;
  const msg = String(err.message || "").toLowerCase();
  if (!/(^|[^a-z_])attestation([^a-z_]|$)/.test(msg)) return false;
  return (
    errCode === "42703"
    || errCode === "PGRST204"
    || msg.includes("does not exist")
    || msg.includes("schema cache")
    || msg.includes("could not find")
  );
}

export function independentVerdictsFromSteps(
  steps: Row[] | null | undefined,
): IndependentVerdict[] {
  const out: IndependentVerdict[] = [];
  for (const step of Array.isArray(steps) ? steps : []) {
    if (stepType(step) !== "VerificationVerdict") continue;
    // Worker `note` steps can name any stwin_type. Only a verify-kind step
    // that claims fn://verify is evidence. HMAC of the ledger head is still
    // not checked here (the reporting machine holds the key), and the name
    // below proves nothing about WHO wrote the step — `verdictAttestation`
    // answers that, and only its answer may make a PASS "verified".
    if (String(step.kind || "") !== EVIDENCE_KIND) continue;
    const p = payloadOf(step);
    const verifier = String(p.verifier || p.stwin_verifier || "").trim();
    // Fail closed. An ABSENT verifier used to pass this gate (`if (verifier &&
    // …)`), so a hand-written step could become "independent evidence" without
    // naming any verifier at all. The local runtime must say who verified.
    //
    // 2026-08-21 · measured live, mission a9efbaae (the first real end-to-end
    // run through this chain): this line demanded the CLOUD's own name,
    // `fn://verify` — but the local runtime has never written that. stwin's
    // supervisor runs `verify(... verifier: "independent-verifier")` and every
    // real ledger's VerificationVerdict carries exactly that string, so every
    // genuine governed run was refused here as "no independent evidence"
    // (HTTP 409) while only a hand-written step that LIED about its verifier
    // name could ever have passed. The gate was inverted: it admitted the
    // forgeable name and rejected the honest one.
    //
    // The fix is an allowlist of REAL verifier identities, not a translation:
    // morning must never rewrite the verifier name in transit, because a
    // client that renames the verifier is minting trust. Absent, empty, or
    // unknown names still fail closed exactly as before.
    if (!ACCEPTED_INDEPENDENT_VERIFIERS.has(verifier)) continue;
    /* 2026-08-31 (second): the same `normalizeVerdictWord` `closeClaimGate`
     * reads its word through, so the two sides of this plane cannot disagree
     * about whether a body said PASS. This was `.trim().toUpperCase()`, which
     * left `"\u200BPASS"`, `"P\u00ADASS"` and fullwidth `"ＰＡＳＳ"`
     * unreadable — measured, all three SKIPPED, which answered a verifier that
     * had genuinely run with 409 "no independent VerificationVerdict in
     * storage". The gate is no looser: a word outside the closed four is still
     * skipped, and so is an absent one. */
    const word = normalizeVerdictWord(String(p.verdict || ""));
    let verdict: VerdictWord | null = null;
    if (word) {
      // Missing / UNKNOWN / Blocked is not evidence. kind==="verify" must not mint PASS.
      //
      // 2026-08-31: this used to read the word only to ask "is it PASS or is it
      // FAIL", which meant an honest INCONCLUSIVE fell through the same hole as
      // a garbage word and the mission was told no verifier had run at all. The
      // gate is UNCHANGED in strictness — a word outside the closed four is
      // still skipped, and so is an absent one — but a word INSIDE it is now
      // carried whole instead of being flattened to a boolean.
      if (!VERDICT_WORD_SET.has(word)) continue;
      verdict = word as VerdictWord;
    } else if (p.passed === true) {
      verdict = "PASS";
    } else if (p.passed === false) {
      // The legacy shape: `{passed}` with no word at all. Still accepted, still
      // mapped to the same two words it always meant.
      verdict = "FAIL";
    }
    if (!verdict) continue;
    // A step whose word says PASS while its own boolean says false is not a
    // PASS. `explicitFail` won that contradiction before this change; it still
    // does, and it must, because the other direction is a way to unsay a FAIL.
    if (verdict === "PASS" && p.passed === false) verdict = "FAIL";
    const cited = readEvidenceFromVerdictStep(step);
    out.push({
      verdict,
      seq: Number(step.seq || 0),
      passed: verdict === "PASS",
      evidence: cited.entries,
      discarded: cited.discarded,
      confidence: unitInterval(p.confidence),
      detail: text(p.reason ?? p.detail ?? p.summary ?? step.detail, 1200),
    });
  }
  out.sort((a, b) => a.seq - b.seq);
  return out;
}

/**
 * The seq of the claim the ledger is currently on, or null when none is stored.
 *
 * A machine_queue mission can hold up to three leases (MACHINE_CLAIM_CAP), and
 * nothing clears `mission_steps` between them. Every claim that takes a lease —
 * and every `start` — writes the company's `SkillsGranted` step
 * (`employee-grant.ts:recordEmployeeGrant`) at `max(seq) + 1`, with
 * `source: "cloud_claim"`, a source the step path overwrites to `"cli"` so no
 * worker can write one. The last such step is therefore where the claim now
 * being graded began, and everything below it was written by an EARLIER claim.
 *
 * null — no such step in the window — keeps the old reading of the whole
 * window: a mission from before the grant step existed, or a claim whose
 * best-effort grant write did not land. That is a named residual, not a pass.
 */
export function currentClaimStartSeq(steps: Row[] | null | undefined): number | null {
  let start: number | null = null;
  for (const step of Array.isArray(steps) ? steps : []) {
    const p = payloadOf(step);
    if (String(p.stwin_type || "") !== GRANT_STEP_TYPE) continue;
    if (String(p.source || "") !== CLOUD_CLAIM_SOURCE) continue;
    const seq = Number(step.seq);
    if (!Number.isFinite(seq)) continue;
    if (start === null || seq > start) start = seq;
  }
  return start;
}

export function storedHeadFromSteps(steps: Row[] | null | undefined): unknown {
  const series = (Array.isArray(steps) ? steps : []).filter((s) => {
    if (s.kind === "ledger_head") return true;
    const p = payloadOf(s);
    return p.local_head != null;
  });
  if (!series.length) return null;
  series.sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0));
  const last = series[series.length - 1];
  const p = payloadOf(last);
  return p.local_head ?? null;
}

/**
 * Does a cited ledger head contradict the one stored at close?
 *
 * Lifted verbatim out of `verify/index.ts`, where it was eight inline lines
 * inside `Deno.serve`, and therefore reachable only by standing up the whole
 * isolate with a mocked auth and a mocked database. `head_disagree` was one of
 * twenty-one refusal codes in this deployment with no test naming it anywhere,
 * and it is one of the two on a governed path: it is the answer to "the machine
 * asking for a Verdict is describing a different chain than the one we closed."
 *
 * Out here it is a pure function over two values and it can simply be run.
 *
 * DISAGREEMENT IS NOT THE SAME AS ABSENCE, and the distinction is the whole
 * function. Only two present, comparable, non-empty hashes that DIFFER are a
 * refusal. A missing head, a head with no hash, a non-object, an empty string —
 * none of those are evidence of a contradiction, and treating them as one would
 * turn "I could not tell" into "you are lying". Where nothing is cited, the
 * caller falls back to the stored head, which is the existing behaviour.
 */
export function headDisagreement(
  storedHead: unknown,
  citedHead: unknown,
): { error: string; reason: "head_disagree" } | null {
  if (!storedHead || !citedHead) return null;
  if (typeof storedHead !== "object" || typeof citedHead !== "object") return null;
  const storedHash = String((storedHead as Record<string, unknown>).hash || "");
  const citedHash = String((citedHead as Record<string, unknown>).hash || "");
  if (!storedHash || !citedHash) return null;
  if (storedHash === citedHash) return null;
  return {
    error: "cited local_head disagrees with the head stored at close",
    reason: "head_disagree",
  };
}

/** Cap for `verdicts.reason`, which is CHECKed at 1..2000 characters. */
export const VERDICT_REASON_MAX = 2000;

/**
 * ONE SENTENCE SAYING WHY, IN THE WRITER'S WORDS.
 *
 * `verdicts.reason` is prose, not a code — its column comment calls it "the
 * most valuable column in the table" for an INCONCLUSIVE, because a row that
 * says "could not tell" and nothing else tells nobody anything. So this returns
 * a sentence a founder can read, and where the CLOUD changed the verifier's own
 * word it says so and says what it changed it from.
 *
 * `notes` are the reasons the word was changed, in the order they were found.
 * The verifier's own sentence is appended last and quoted, so it is never
 * confused with this side's account of what happened.
 */
export function verdictReasonSentence(input: {
  verdict: VerdictWord;
  reported: VerdictWord;
  cited: number;
  notes: string[];
  detail?: string | null;
}): string {
  const cites = `${input.cited} cited check${input.cited === 1 ? "" : "s"}`;
  const parts: string[] = [];
  if (input.notes.length) {
    parts.push(
      `The independent verifier reported ${input.reported}; recorded as `
      + `${input.verdict} because ${input.notes.join(", and because ")}.`,
    );
  } else if (input.verdict === "PASS") {
    parts.push(`The independent verifier reported PASS over ${cites}, against a bound ledger head.`);
  } else if (input.verdict === "FAIL") {
    parts.push(`The independent verifier reported FAIL over ${cites}.`);
  } else if (input.verdict === "ABANDONED") {
    parts.push("The attempt was reported ABANDONED; the work was not graded.");
  } else {
    parts.push(`The independent verifier reported INCONCLUSIVE over ${cites}.`);
  }
  const detail = text(input.detail, 1200);
  if (detail) parts.push(`Verifier: ${detail}`);
  const sentence = parts.join(" ");
  return sentence.length > VERDICT_REASON_MAX
    ? sliceChars(sentence, VERDICT_REASON_MAX)
    : sentence;
}

/**
 * Did an insert fail because this deployment has no 2026-08-31 verdict columns?
 *
 * The twin of `isMissingEvidenceColumn` (verdict-evidence-write.ts) and it
 * exists for the same measured reason: functions and migrations deploy on
 * separate commands, so this handler can reach a `verdicts` table that predates
 * the migration adding `verdict`, `evidence`, `confidence` and `reason`. Without
 * this, every Verdict on such a plane would be a 500 — new metadata destroying
 * the artifact it was meant to describe.
 *
 * `verdicts` the RELATION is not `verdict` the column: the column names are
 * matched with a boundary on both sides, so `relation "verdicts" does not exist`
 * does not match here and is left to `isMissingVerdictsRelation`, which answers
 * 503 fail-closed. Code `42P01` is refused outright for the same reason — a
 * missing table must never be retried as a missing column.
 */
export function isMissingVerdictColumn(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const errCode = String(err.code || "");
  if (errCode === "42P01") return false;
  const msg = String(err.message || "").toLowerCase();
  if (!/(^|[^a-z_])(verdict|evidence|confidence|reason)([^a-z_]|$)/.test(msg)) return false;
  return (
    errCode === "42703"
    || errCode === "PGRST204"
    || msg.includes("does not exist")
    || msg.includes("schema cache")
    || msg.includes("could not find")
  );
}

/**
 * The four columns of this wave, kept OFF `row` on purpose.
 *
 * `row` is the shape `verdicts` has carried since the plane was deployed on
 * 2026-08-22. These four arrive with migrations 20260901090000 and
 * 20260901093000, written in the same wave, and functions and migrations ship
 * on separate commands — so this handler can reach a database that has not seen
 * them yet. Keeping them separate is what lets `verify` insert them and, if the
 * column is not there, re-insert `row` alone rather than turn every Verdict on
 * that plane into a 500. Same argument, and the same shape, as the five
 * evidence columns one file over: a Verdict written without its new metadata is
 * strictly better than a Verdict that failed to exist because the metadata was
 * new.
 *
 * THE TYPES HERE ARE THE MIGRATION'S, NOT THIS FILE'S PREFERENCE. `confidence`
 * is `numeric` CHECKed to [0,1] — a word there would fail every insert with an
 * invalid-input-syntax error this module could not recognise as a missing
 * column — and `reason` is `text` CHECKed to 1..2000 characters, prose rather
 * than a code. If either type moves, this type is what has to move with it.
 */
export type VerdictColumns = {
  /** One of the closed four. Never UNVERIFIED — that is absence, not a word. */
  verdict: VerdictWord;
  /**
   * What the verifier cited, `{id, status, judged, detail}` per predicate.
   * NON-EMPTY WHENEVER `verdict` IS PASS OR FAIL — not as a convention but
   * because `verdicts_a_measured_verdict_cites_evidence` refuses the row
   * otherwise, and `decideVerdictRow` records INCONCLUSIVE rather than hand the
   * database a PASS it will reject or a citation nobody made.
   */
  evidence: EvidenceEntry[];
  /** The verifier's own probability in [0,1], or null for UNKNOWN. Never invented. */
  confidence: number | null;
  /** One sentence saying why, capped at `VERDICT_REASON_MAX`. */
  reason: string;
};

export type VerdictDecision =
  | {
    ok: true;
    verdictColumns: VerdictColumns;
    /**
     * THE PRE-WAVE COLUMNS ONLY, AND THEREFORE NOT THE WHOLE VERDICT.
     *
     * `passed` here is `verdictColumns.verdict === "PASS"` and nothing else, so
     * the two can never disagree — `verdicts_passed_agrees_with_verdict`
     * (20260901090000) enforces the same equality in the database. But `false`
     * covers three different words, and this object cannot say which. Anything
     * reconstructing a verdict row for a reader must merge `verdictColumns`,
     * the way `verify/index.ts` does at its insert; a reader handed this object
     * alone gets the pre-2026-08-31 answer, which is exactly the conflation the
     * word was added to end.
     */
    row: {
      workspace_id: string;
      mission_id: string;
      attempt: number;
      passed: boolean;
      unbound: boolean;
      ledger_unbound: boolean;
      binding: string;
      /**
       * FALSE until the cloud holds a per-machine head key and recomputes the
       * mac. `binding` is a hash the reporting machine chose; it is structural,
       * not authenticated. Nothing may render a Verdict as cryptographic proof
       * while this is false (THE-COMPANY.md §21 §38).
       */
      head_authenticated: boolean;
    };
    /**
     * `verdicts.attestation`, kept OFF `row` and `verdictColumns` for the same
     * reason those two are split: it arrives with its own migration, and a
     * plane without it must still be able to record a Verdict.
     */
    attestation: VerdictAttestation;
    /** The comparison `attestation` was decided from, reported by `verify`. */
    credential: ReturnType<typeof verifierCredentialDistinct>;
    /** Why `attestation` is what it is, and the seat it read — reported only. */
    attestation_reason: string;
    verifier_role: string | null;
  }
  | { ok: false; error: string; reason: string };

/**
 * Decide the Verdict row. `bodyPassed` is accepted only to prove it is ignored.
 */
export function decideVerdictRow(input: {
  workspaceId: string;
  missionId: string;
  attempt: number;
  head: unknown;
  steps: Row[];
  /**
   * The caller read a capped window and it was full (`verify`'s STEP_WINDOW).
   * Required: a work step outside the window may have been written by the
   * very credential that wrote the verdict, so a cut chain cannot clear the
   * comparison — `verdictAttestation` answers worker_attested.
   */
  stepsTruncated: boolean;
  bodyPassed?: unknown;
}): VerdictDecision {
  void input.bodyPassed;
  const workspaceId = String(input.workspaceId || "");
  const missionId = String(input.missionId || "");
  if (!workspaceId || !missionId) {
    return { ok: false, error: "workspace_id and mission_id required", reason: "missing_ids" };
  }

  /* A VERDICT FROM AN EARLIER CLAIM IS NOT THIS RUN'S VERDICT (F147).
   *
   * "Take the last" was the whole rule, over every step the mission ever had.
   * On a re-claimed mission that reached back past the claim being closed:
   * claim 1 pushed a PASS VerificationVerdict (morning syncs steps every 12 s,
   * before close), its close never landed, the lease expired, claim 2 died
   * before verifying and closed "failed" — and verify recorded claim 1's PASS,
   * bound to claim 2's head, into a first-write-wins `mission_outcomes` row,
   * after which `advance` closed the objective "achieved". Measured on the real
   * report/verify/workspace handlers (`reclaimed-mission-verdict-probe.mjs`).
   *
   * Only verdicts written after the current claim began are evidence. A FAIL
   * from an earlier claim is dropped for the same reason a PASS is: it
   * measured a different run. */
  const claimStart = currentClaimStartSeq(input.steps);
  const everIndependent = independentVerdictsFromSteps(input.steps);
  const independent = claimStart === null
    ? everIndependent
    : everIndependent.filter((v) => v.seq > claimStart);
  if (!independent.length && everIndependent.length) {
    const earlier = everIndependent.length;
    return {
      ok: false,
      error: `no independent VerificationVerdict from the claim being closed — ${earlier} `
        + `verdict${earlier === 1 ? "" : "s"} in storage ${earlier === 1 ? "was" : "were"} written `
        + "by an earlier claim of this mission, which measured a different run and is not "
        + "evidence for this one",
      reason: "verdict_from_an_earlier_claim",
    };
  }
  if (!independent.length) {
    /* SAY WHAT WAS ACTUALLY THERE.
     *
     * "no independent VerificationVerdict in storage" was said in one case where
     * it was FALSE: a client that sends a failed verdict under a kind other than
     * `verify` has its `stwin_type` rewritten to "WorkerClaimedVerdict" by
     * report/index.ts — deliberately, so a worker cannot mint evidence out of a
     * note — and the step is then skipped here. The verdict WAS in storage; this
     * function could not count it. A refusal that misdescribes the evidence is
     * the one thing the founder cannot investigate their way out of, so it names
     * the relabelled steps when there are any.
     *
     * The gate itself is unchanged: a relabelled step is still not evidence. */
    const relabelled = (Array.isArray(input.steps) ? input.steps : []).filter((s) =>
      String(payloadOf(s).stwin_type || "") === "WorkerClaimedVerdict"
    ).length;
    return {
      ok: false,
      error: relabelled > 0
        ? `no independent VerificationVerdict in storage — ${relabelled} verdict-shaped `
          + "step(s) arrived under a kind other than `verify` and were recorded as the "
          + "worker's own claim, which is not evidence"
        : "no independent VerificationVerdict in storage — worker completed is not a Verdict",
      reason: relabelled > 0 ? "verdict_relabelled_as_worker_claim" : "no_independent_evidence",
      ...(relabelled > 0 ? { relabelled_steps: relabelled } : {}),
    };
  }

  const headCheck = rejectUnsignedHead(input.head);
  const unbound = !headCheck.ok;
  const latest = independent[independent.length - 1];
  const evidence = latest.evidence;
  const reported = latest.verdict;
  let verdict: VerdictWord = reported;
  const notes: string[] = [];

  /* A VERDICT THAT CITES NOTHING CANNOT SAY PASS — and cannot say FAIL either.
   *
   * `verify()` returns PASS over an EMPTY results array (stwin/src/verify.js:
   * 1596-1598 — zero failed and zero inconclusive is a pass), which is the
   * "[].every is true on empty" scar with a mission attached, and migration
   * 20260901093000 answers it in the only place that cannot be refactored past:
   * `verdicts_a_measured_verdict_cites_evidence` refuses to store a PASS or a
   * FAIL whose `evidence` array is empty. INCONCLUSIVE and ABANDONED may cite
   * nothing, deliberately — not being able to measure is exactly the case where
   * there is nothing to cite.
   *
   * So this is not decoration in front of a database rule; it is the only
   * writable honest outcome. The alternatives were both worse and both were
   * refused by name in that migration: manufacture a citation, which reads like
   * a measurement nobody made, or hand the database a row it will reject, which
   * stops the mission with a constraint violation instead of a record.
   *
   * IT WILL FIRE ON REAL TRAFFIC AND THAT IS NOT A BUG IN THIS BRANCH. Today's
   * client drops `results` in transit (`morning/lib/ledger.js` maps a
   * VerificationVerdict to `{passed, verdict, verifier}`), so a genuine PASS
   * arrives uncited and is recorded INCONCLUSIVE with this sentence on it. The
   * fix for that is one line in the CLIENT, in morning's territory, and it is
   * written into the handoff. Recording it as INCONCLUSIVE says something true
   * in the meantime; recording it as PASS would not. */
  /* 2026-08-31 (second): TWO ABSENCES, TOLD APART.
   *
   * `evidence` is now what survived `observation()` — an entry names a check
   * AND rules on it with one of the four words — so this branch is reached by
   * two different events that used to be one. A verifier that sent no results
   * at all is today's honest wire (`morning/lib/ledger.js` drops them). A
   * verifier that sent records which were not observations is the shape the
   * 2026-08-31 audit posted: `{"command":"x"}`, `{"ok":true}`,
   * `{"status":"sort of"}`. Recording both as "it cited nothing" would be this
   * file's own recurring defect — a sentence that misdescribes the evidence —
   * so the count of refused candidates is named when there is one. */
  if ((reported === "PASS" || reported === "FAIL") && !evidence.length) {
    notes.push(
      latest.discarded > 0
        ? `it offered ${latest.discarded} citation${latest.discarded === 1 ? "" : "s"} and none `
          + "of them was an observation — an entry must name the check it ran and rule on it "
          + `with one of PASS/FAIL/INCONCLUSIVE/ABANDONED, so this ${reported} examined nothing`
        : `it cited nothing it examined — a ${reported} over an empty list of checks is `
          + "not a measurement",
    );
    verdict = "INCONCLUSIVE";
  }

  // Session C leftover: passed:true + unbound head is not a Verdict this function writes.
  //
  // 2026-08-31: the outcome under an unbound head is INCONCLUSIVE and no longer
  // only a false `passed`, which a reader could not tell from a verifier that
  // ruled against the work. A FAIL is left alone: it was measured, and a worker
  // must not be able to unsay it by declining to sign the head it cites.
  //
  // Read off `reported` and not off `verdict`, so that a PASS which is BOTH
  // uncited and unbound has both facts in its sentence. Two causes recorded as
  // one is how a founder ends up fixing the wrong half.
  if (reported === "PASS" && unbound) {
    notes.push(
      `the ledger head cited on close is ${!headCheck.ok ? headCheck.reason : "unbound"}`
      + " — nothing binds this verdict to a chain",
    );
    verdict = "INCONCLUSIVE";
  }

  const passed = verdict === "PASS";
  const reason = verdictReasonSentence({
    verdict,
    reported,
    cited: evidence.length,
    notes,
    detail: latest.detail,
  });
  const binding = unbound
    ? "unbound"
    : (headCheck.ok ? String(headCheck.head.hash) : "unbound");
  const attested = verdictAttestation(input.steps, latest.seq, { truncated: input.stepsTruncated === true });

  return {
    ok: true,
    attestation: attested.attestation,
    credential: attested.credential,
    attestation_reason: attested.reason,
    verifier_role: attested.verifier_role,
    verdictColumns: { verdict, evidence, confidence: latest.confidence, reason },
    row: {
      workspace_id: workspaceId,
      mission_id: missionId,
      attempt: Number.isInteger(input.attempt) && input.attempt >= 1 ? input.attempt : 1,
      passed,
      unbound,
      ledger_unbound: unbound,
      binding,
      // No cloud-side key exists yet, so this is always false. It is a field
      // and not a comment so the Brief/UI cannot quietly over-claim.
      head_authenticated: false,
    },
  };
}
