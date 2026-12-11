/**
 * THE WORKER'S REPORT HALF of a skill carriage — "the cloud believes it sent
 * a skill" turned into "the machine says it landed".
 *
 * `edge-hand` built the GRANT half: `public.skill_carries` gets one empty row
 * per (mission, skill) at claim time (`sessiontwin/supabase/functions/report/
 * index.ts`, the `claim` action), shaped by `skill-carriage.ts`. That row
 * records what the cloud SENT. This module shapes what THIS MACHINE DID with
 * it — the answer `materializeSkills` (`knowledge-pack.js`) already computes
 * and, until now, only rendered as a console line (`skillsLine`) and threw
 * away.
 *
 * Pure: values in, values out. No I/O, no clock, no network — the same
 * discipline `skill-carriage.ts` states for its own half. The one function
 * that reaches the wire is `cloudSkillCarriage` in `cloud.js`, and it wraps
 * this module's output, never builds its own.
 *
 * ── THE CONTRACT, FROZEN ─────────────────────────────────────────────────
 *
 *   { action, mission_id, claim_token,
 *     skills: [{ slug, outcome: "written"|"refused",
 *                refusal: null | one of SKILL_CARRIAGE_REFUSALS,
 *                bytes?: integer 0..100000,   // 'written' only, omit if unknown
 *                digest?: 64 lowercase hex }] // 'written' only, BARE — no
 *   }                                          // "sha256:" prefix
 *
 * `digest` is bare hex on purpose, the OPPOSITE convention from
 * `packDigest()` (`knowledge-pack.js:163`, `sha256:<hex>`) and from
 * `verdicts.pack_digest`. The two must never be confused: this value goes to
 * a column the cloud checks with `~ '^[0-9a-f]{64}$'`, and a `sha256:`-
 * prefixed string would fail that CHECK outright.
 *
 * ── WHY A FAILED REPORT CAN NEVER FAIL THE MISSION ───────────────────────
 *
 * Guaranteed three ways here, matching `edge-hand`'s three guarantees on the
 * grant half:
 *
 *   1. `skillCarriageEntries` and `buildSkillCarriageReport` are pure and
 *      cannot throw on any input shape — every field is read through an
 *      optional chain or a type check, never trusted. A malformed
 *      `applied` or `employeeSkills` (wrong type, missing keys, `undefined`)
 *      degrades to fewer reported lines, never an exception.
 *   2. `buildSkillCarriageReport` returns `{ ok: false, reason }` — never
 *      throws — when there is nothing reportable to send. The caller in
 *      `run.js` is expected to treat that exactly like a successful mission
 *      with nothing to add, the same way `cloudLearnings` treats an empty
 *      `learnings` array.
 *   3. The actual network call (`cloudSkillCarriage`, `cloud.js`) is called
 *      from `run.js` the same way `cloudLearnings` is: awaited, wrapped in
 *      its own `.catch`, and its result is attached to the run's return
 *      value for logging only — it is never consulted by the `ok` the
 *      mission closes with. See `run.js` around `syncToCloud` for the
 *      wiring; the close and the verify happen first and are untouched by
 *      anything below them.
 *
 * ── TRAP 4, AND THE FINDING IT SURFACED ──────────────────────────────────
 *
 * Independent count of `materializeSkills`' refusal branches, read directly
 * off `knowledge-pack.js` rather than off the migration's own five:
 *
 *   bad_slug        SKILL_SLUG failed                              (:459)
 *   reserved_slug   RESERVED_SKILL_SLUGS                            (:464)
 *   no_instruction  empty body                                      (:469)
 *   escapes_repo    target resolves outside .claude/skills          (:475)
 *   escapes_repo    SAME WORD, second check after mkdir              (:505)
 *   write_failed    the try/catch around rmSync/mkdirSync/writeFileSync (:520)
 *   revoke_failed   NOT one of the five — a slug that was PREVIOUSLY
 *                   managed, is NOT in this claim's grant, and whose
 *                   directory removal threw                          (:535)
 *
 * That is SIX distinct words the function can push into its `refused` array,
 * where the migration and the frozen contract name five. Reported per the
 * brief's instruction to stop and say so.
 *
 * It does not, however, reach this module's output: `revoke_failed` can only
 * attach to a slug that is `previouslyManaged` AND absent from `granted`
 * (the just-written set) — by construction that is a slug NOT in the current
 * claim's `employee.skills`, i.e. not a slug this report is ever asked to
 * cite. `skillCarriageEntries` below still refuses to trust that invariant
 * silently: it validates every refusal word against `SKILL_CARRIAGE_REFUSALS`
 * before using it, and a word outside that set is dropped into `unreportable`
 * rather than sent, coerced, or allowed to crash the shaper — the defence
 * this trap asked for, kept live even though today's control flow does not
 * exercise it for a reportable skill.
 *
 * A SEVENTH word, added later and never sent to the wire either:
 * `budget_dropped` — a slug this claim still grants, that
 * `materializeSkills`' own task-skill budget (MAX_TASK_SKILLS /
 * TASK_SKILLS_BYTE_CEILING, `docs/PLAN-EMPLOYEES.md` §1) chose not to write.
 * The role standard is never in this set — it is written whole regardless of
 * size (M1 repair round orchestrator ruling) — so every slug named here is a
 * task skill. Before this word existed the same slug fell into
 * this file's generic `no_materialize_result` catch-all, which is a true
 * statement (materializeSkills really did not produce a write or refusal
 * entry for it) but an unhelpfully vague one given the caller already knows
 * exactly why: it is in `applied.budgetDroppedSlugs`. Named here rather than
 * left to blur with a genuinely-unaccounted-for slug.
 *
 * An EIGHTH, also local-only: `name_taken` — a granted slug whose directory
 * already exists in the repository and was never recorded by this machine
 * (audit F37). `materializeSkills` refuses rather than delete the team's own
 * skill; the word is outside the five, so it lands in `unreportable`.
 *
 * ── THE ACTION WORD ──────────────────────────────────────────────────────
 *
 * `edge-hand` built the receiver after this module first shipped with a
 * placeholder (`skill_carries`, the table name, guessed because no receiver
 * existed yet to read it from). The real word, confirmed against
 * `report/index.ts` and `_shared/done-when.ts`'s `MACHINE_MUTATION_ACTIONS`
 * (its service-token scope falls out as `mission:claim_lease`, matching every
 * claim-token operation this module sends), is **`skills_carried`** — past
 * tense, plural subject, and deliberately NOT the table's name
 * (`skill_carries`): `SKILL_CARRIAGE_ACTION` is the WIRE WORD `report/index.ts`
 * dispatches on, not a second name for the store it writes. Keep the two
 * distinct in every comment in this file; conflating them is exactly the kind
 * of one-word drift the placeholder existed to make loud instead of silent.
 */

/** The five refusal words `materializeSkills` can attach to a GRANTED skill
 * — i.e. a slug present in the claim's own `employee.skills` — and the exact
 * vocabulary `skill_carries.reported_refusal`'s CHECK constraint accepts
 * (20260830160000). Frozen so a typo here is one place to find, not two. */
export const SKILL_CARRIAGE_REFUSALS = Object.freeze([
  "bad_slug",
  "reserved_slug",
  "no_instruction",
  "escapes_repo",
  "write_failed",
]);

const REFUSAL_WORDS = new Set(SKILL_CARRIAGE_REFUSALS);

/** The wire word `report/index.ts` dispatches this claim-token mutation on
 * — confirmed against the real receiver and `MACHINE_MUTATION_ACTIONS`, see
 * the header above. Past tense, plural subject: NOT `skill_carries`, which is
 * the table this action's handler writes into, not the action itself. */
export const SKILL_CARRIAGE_ACTION = "skills_carried";

/** Exactly the shape `reported_digest`'s CHECK accepts: 64 lowercase hex,
 * no prefix. */
const DIGEST_RE = /^[0-9a-f]{64}$/;

function firstBySlug(list, slug) {
  if (!Array.isArray(list)) return null;
  for (const entry of list) {
    if (entry && typeof entry === "object" && entry.slug === slug) return entry;
  }
  return null;
}

/**
 * The `skills` array half of the contract, plus what could not be stated.
 *
 * `employeeSkills` is `employee.skills` — the same list `materializeSkills`
 * was handed, in the same order, so the report walks exactly the skills the
 * claim carried and nothing else (a skill the claim budget dropped before
 * `materializeSkills` ever saw it gets no line here, the same way it gets no
 * carriage row on the cloud's side).
 *
 * `applied` is `materializeSkills`'s own return value — `{written, refused}`
 * — read, never recomputed: this function must report what THAT call
 * actually did, not infer it a second time from the input.
 *
 * @param {ReadonlyArray<{slug?: unknown}>|null|undefined} employeeSkills
 * @param {{written?: Array, refused?: Array, budgetDroppedSlugs?: Array<string>}|null|undefined} applied
 * @returns {{skills: object[], unreportable: {slug: string, reason: string}[]}}
 */
export function skillCarriageEntries(employeeSkills, applied) {
  const list = Array.isArray(employeeSkills) ? employeeSkills : [];
  const written = applied?.written;
  const refused = applied?.refused;
  // `budgetDroppedSlugs` (`knowledge-pack.js` `materializeSkills`) names the
  // slugs that were GRANTED by this claim but did not fit this machine's
  // task-skill materialization budget (the role standard is never in this
  // set — it is always written whole). It is a real, named local event, not
  // an unknown one — reported below as `budget_dropped` rather than falling
  // through to the generic "materializeSkills never touched this slug"
  // catch-all. Still local-only: `budget_dropped` is not one of the five
  // `SKILL_CARRIAGE_REFUSALS` the frozen wire contract accepts, so this
  // reason never leaves `unreportable` and never reaches the wire body.
  const budgetDropped = new Set(Array.isArray(applied?.budgetDroppedSlugs) ? applied.budgetDroppedSlugs : []);
  const skills = [];
  const unreportable = [];

  for (const entry of list) {
    const slug = entry?.slug;
    // A slug materializeSkills itself could not have named either — it falls
    // back to "(unnamed)" internally rather than crash. Nothing to cite.
    if (typeof slug !== "string" || !slug) continue;

    const wroteIt = firstBySlug(written, slug);
    if (wroteIt) {
      const row = { slug, outcome: "written" };
      // 'never 0 when unknown' — 0 is only ever sent if materializeSkills
      // actually measured it as 0, which SKILL_SLUG's no_instruction refusal
      // makes unreachable today; the guard stays honest regardless.
      if (Number.isInteger(wroteIt.bytes) && wroteIt.bytes >= 0 && wroteIt.bytes <= 100000) {
        row.bytes = wroteIt.bytes;
      }
      if (typeof wroteIt.digest === "string" && DIGEST_RE.test(wroteIt.digest)) {
        row.digest = wroteIt.digest;
      }
      skills.push(row);
      continue;
    }

    const refusal = firstBySlug(refused, slug);
    if (refusal && REFUSAL_WORDS.has(refusal.reason)) {
      skills.push({ slug, outcome: "refused", refusal: refusal.reason });
      continue;
    }

    // TRAP 4. Either materializeSkills dropped this slug for the local
    // context budget (reported above as `budget_dropped`), never touched it
    // at all, or it touched it with a word outside the five (the sixth branch
    // this file's
    // header names — not reachable here today for a REPORTABLE skill, but
    // never trusted blindly). The reason to refuse it is not "the cloud would
    // reject it" — edge-hand confirmed it does, with a 0-write refusal naming
    // exactly this word, and confirmed something sharper: revocation refusals
    // describe a DIFFERENT EVENT with no table of its own. Carriage answers
    // "did a granted skill land"; revocation answers "did a withdrawn skill
    // get cleaned up". A slug bearing `revoke_failed` was, by construction,
    // never granted into this claim, so there is no carriage row for it to
    // update even if this vocabulary were widened — it would resolve to
    // `unknown_skill`, not to a wider `reported_refusal`. So this is not
    // coercion avoided at the wire; it is a word that was never this
    // function's to speak. Dropped, and named, so the drift is loud rather
    // than a silently wrong report landing in the cloud's own store.
    unreportable.push({
      slug,
      reason: refusal ? refusal.reason : budgetDropped.has(slug) ? "budget_dropped" : "no_materialize_result",
    });
  }

  return { skills, unreportable };
}

/**
 * The full wire body, or a reason there is nothing to send — never a throw.
 *
 * @param {{employeeSkills?: unknown, applied?: unknown, missionId?: unknown,
 *   claimToken?: unknown, action?: string}} args
 */
export function buildSkillCarriageReport({
  employeeSkills,
  applied,
  missionId,
  claimToken,
  action = SKILL_CARRIAGE_ACTION,
} = {}) {
  if (typeof missionId !== "string" || !missionId) {
    return { ok: false, reason: "no_mission_id", skills: [], unreportable: [] };
  }
  const { skills, unreportable } = skillCarriageEntries(employeeSkills, applied);
  if (!skills.length) {
    return { ok: false, reason: "nothing_to_report", skills: [], unreportable };
  }
  return {
    ok: true,
    unreportable,
    body: {
      action,
      mission_id: missionId,
      ...(claimToken ? { claim_token: claimToken } : {}),
      skills,
    },
  };
}
