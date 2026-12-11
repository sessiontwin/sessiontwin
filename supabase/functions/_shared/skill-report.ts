/**
 * THE RECEIVING HALF OF A CARRIAGE — what the worker says it did with the file.
 *
 * `skill-carriage.ts` is the GRANT half: one empty row per skill the cloud
 * actually sent, inserted at claim time. This is the other half. It shapes the
 * worker's self-report of `materializeSkills` (`morning/lib/knowledge-pack.js`)
 * into the UPDATE that fills the `reported_*` block, and — much more of its
 * body — into the refusals for everything that is not that.
 *
 * Pure: values in, values out. No I/O, no clock, no database. The clock is
 * passed in; the slug→`skill_id` resolution needs a read and therefore lives in
 * `report/index.ts`, where the read is.
 *
 * ── THE ONE IDEA THIS FILE IS BUILT ON ──────────────────────────────────────
 *
 * `public.skill_carries` (20260830160000) already refuses every malformed
 * report. Six database constraints do it, and each of them fails a statement
 * with a Postgres error the caller cannot read and nobody can act on:
 *
 *   check (reported_outcome in ('written','refused'))          → bad_outcome
 *   check (reported_refusal in (…five…))                       → unknown_refusal
 *   check (reported_bytes between 0 and 100000)                → bytes_out_of_range
 *   check (reported_digest ~ '^[0-9a-f]{64}$')                 → digest_not_sha256
 *   constraint skill_carries_report_is_whole                   → report_not_whole
 *   the guard trigger's INSERT ban / no row to UPDATE          → unknown_skill
 *
 * So this module refuses, IN THE CALLER'S VOCABULARY AND BY NAME, exactly what
 * the database would otherwise refuse as a 500 with a message about a check
 * constraint. Nothing here is a second opinion about what is legal — every
 * predicate below is a mirror of a line in that migration, and the migration
 * remains the enforcement. This is the half that can say WHICH SKILL and WHY.
 *
 * The list is 1:1 on purpose. A rule here with no constraint behind it would be
 * a policy invented in an Edge handler that a direct `service_role` writer walks
 * straight past; a constraint there with no rule here is a 500 the worker cannot
 * fix. Both halves, both directions, and the mapping written down so a reviewer
 * can check it rather than trust it.
 *
 * ── THE SIXTH BRANCH IS NOT HYPOTHETICAL. IT ALREADY EXISTS. ────────────────
 *
 * The migration enumerates five refusal words "because five branches exist" in
 * `materializeSkills`, and says a sixth must be REFUSED here rather than
 * coerced into one of the five — "loud and lost beats quiet and wrong".
 *
 * Measured 2026-08-31: THERE ARE SIX. `morning/lib/knowledge-pack.js:525`
 * pushes a refusal whose reason word is `revoke` + `_failed`, from the
 * REVOCATION loop at the end of the same function. It is not in the migration's
 * check constraint and it is not in the list below.
 *
 * (That word is written as a sum above rather than as a string literal ON
 * PURPOSE. `every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs`
 * scans this directory's raw source — comments included — for a quoted code
 * after `reason:`, so quoting `morning`'s line verbatim reports a refusal THIS
 * plane cannot emit as an uncovered debt of this plane. Measured: it did,
 * before this paragraph replaced it. Everything this module can actually return
 * is a real literal at its emit site, where that scan must see it.)
 *
 * That word is refused here as `unknown_refusal`, loudly, and that is correct
 * twice over. It is a sixth word the store's vocabulary has never been opened
 * for — the exact drift the migration predicted. And it is a word about a slug
 * that was NOT granted into this claim (the revocation loop walks slugs that are
 * no longer granted), so it has no carriage row and would be refused
 * `unknown_skill` even if the vocabulary were widened. A sender must not forward
 * revocation refusals; if one arrives anyway it is named, never coerced into
 * `write_failed`, which is the nearest-looking word and would be a lie about
 * which branch fired.
 *
 * ── BARE HEX. NOT `sha256:`. THE OPPOSITE OF THE COLUMN BESIDE IT. ──────────
 *
 * `skill_carries.reported_digest` is `~ '^[0-9a-f]{64}$'`. `verdicts.pack_digest`
 * is `PACK_DIGEST_RE = /^sha256:[0-9a-f]{64}$/` (`verdict-evidence-write.ts:125`).
 * Same tree, same afternoon's work, two conventions, and a sender that reuses
 * the verdict recipe writes a value the carriage column rejects. The refusal
 * below therefore SAYS which convention it wants, because "digest_not_sha256"
 * on a perfectly good sha256 with a prefix is a maddening error to receive.
 *
 * It never echoes the value it refused, only its length — the rule
 * `report/index.ts`'s `digest_not_sha256` already keeps for the session digest,
 * where echoing the input would have put a transcript in a response body.
 */

import { carriageSlug } from "./skill-carriage.ts";
import { sliceChars } from "./char-length.ts";

/* ── the vocabulary, mirrored from the migration's own CHECK clauses ──────── */

/**
 * `check (reported_outcome in ('written', 'refused'))`.
 *
 * Exactly two words and neither of them means "the model used it". FIRING IS
 * NOT OBSERVABLE HERE, there is no column for it, and this module never invents
 * a third word to stand in for one.
 */
export const SKILL_REPORT_OUTCOMES = Object.freeze(["written", "refused"]) as readonly string[];

/**
 * `check (reported_refusal in ('bad_slug','reserved_slug','no_instruction','escapes_repo','write_failed'))`.
 *
 * The five branches of `materializeSkills` that return a GRANTED skill in
 * `refused` rather than `written`. This array is the proof that granted is not
 * carried. It is a copy of a SQL list — see `unknown_refusal` below for what
 * happens when the two disagree, which is the only interesting case.
 */
export const SKILL_REPORT_REFUSALS = Object.freeze([
  "bad_slug",
  "reserved_slug",
  "no_instruction",
  "escapes_repo",
  "write_failed",
]) as readonly string[];

/** `check (reported_bytes between 0 and 100000)` — the column's upper bound. */
export const MAX_REPORTED_BYTES = 100_000;

/**
 * ONE, NOT ZERO, AND THE COLUMN SAYS SO: "NULL is UNKNOWN, never 0."
 *
 * The database accepts 0 because `between 0 and 100000` does. This handler does
 * not, and the difference is the whole reason the column comment exists: a
 * `materializeSkills` write is frontmatter plus a body, so a written SKILL.md is
 * never zero bytes, and a 0 arriving here is a caller that meant "I did not
 * measure" and reached for a number. Omitting the field records UNKNOWN, which
 * is what that caller meant. A stored 0 would read as a measurement of an empty
 * file for ever.
 */
export const MIN_REPORTED_BYTES = 1;

/** `check (reported_digest ~ '^[0-9a-f]{64}$')` — BARE hex. See the header. */
export const REPORTED_DIGEST_RE = /^[0-9a-f]{64}$/;

/**
 * The most skills one report may carry.
 *
 * The real ceiling is `MAX_CLAIM_SKILLS` (12, `employee-claim.ts:53`): no claim
 * ever granted more, so no mission can have a thirteenth carriage row. This is
 * deliberately looser. A slice at 12 would SILENTLY drop entries 13+, and a
 * silently dropped entry is indistinguishable from one that was never sent —
 * the same "empty table is not telemetry" failure the whole store exists to
 * end. At 50 the surplus entries fall out as `unknown_skill`, named one by one,
 * and only a payload past 50 is truncated at all — which is answered with an
 * explicit `dropped` count rather than by silence. 50 is the bound `learnings`
 * already uses for the same reason (`report/index.ts`, `body.learnings.slice(0, 50)`).
 */
export const MAX_SKILL_REPORTS = 50;

/* ── the refusal codes ────────────────────────────────────────────────────── */

/**
 * Every code this module can put in a `reason:`, in one place, so the test that
 * has to name them can enumerate them and so a seventh cannot appear without
 * appearing here.
 *
 * They are STRING LITERALS at each emit site below, not references to this
 * object, and that is not redundancy. `every-refusal-this-plane-can-emit-is-
 * named-somewhere.test.mjs` scans for `/\b(?:reason|code):\s*"([a-z][a-z0-9_]{4,40})"/`
 * — a literal after the key. A handler that emits `reason: SOME_CONST` is
 * INVISIBLE to that enumerator and ships an uncovered refusal with the ratchet
 * still green. (That blind spot is real and pre-existing —
 * `report/index.ts:1129` emits `reason: claim.reason` — and it is reported as a
 * finding, not exploited here.) So the literals stay literal, this list is
 * documentation, and the enumerator can see every one of them.
 */
export const SKILL_REPORT_REASONS = Object.freeze([
  "unknown_skill",
  "bad_outcome",
  "unknown_refusal",
  "report_not_whole",
  "bytes_out_of_range",
  "digest_not_sha256",
]) as readonly string[];

/* ── shapes ───────────────────────────────────────────────────────────────── */

/**
 * The UPDATE payload for one carriage row.
 *
 * ALL FIVE `reported_` COLUMNS ARE NAMED ON EVERY PATCH, INCLUDING THE NULLS,
 * and that is load-bearing rather than tidy. A report may be SUPERSEDED — a
 * mission's second lease may write what its first refused (up to 3 machine
 * leases, uncapped on a fleet). A patch that set only the columns it had a value
 * for would leave the previous report's `reported_refusal` sitting beside the
 * new `written`, and `skill_carries_report_is_whole` would refuse the whole
 * statement. Or worse on the other arm: a `refused` landing on top of a
 * `written` would keep the old `reported_bytes` and `reported_digest`, and the
 * row would then claim a refusal that carries a digest of a file — evidence
 * pointing at a write that this very report says did not happen.
 *
 * `reported_at` is never null here. The guard trigger refuses an UPDATE that
 * sets it back to null: "a materialization report may be superseded by a later
 * one but never erased".
 */
export type SkillReportPatch = {
  reported_at: string;
  reported_outcome: string;
  reported_refusal: string | null;
  reported_bytes: number | null;
  reported_digest: string | null;
};

/** One accepted entry: the slug it names, and the UPDATE it becomes. */
export type SkillReportEntry = { slug: string; patch: SkillReportPatch };

/** One refused entry, always carrying the code and never the digest value. */
export type SkillReportRejection = {
  slug: string | null;
  reason: string;
  [key: string]: unknown;
};

export type ShapedSkillReports = {
  entries: SkillReportEntry[];
  rejected: SkillReportRejection[];
  /** Entries past MAX_SKILL_REPORTS, counted rather than silently discarded. */
  dropped: number;
  /**
   * Set when two entries name the same slug after truncation. The caller is
   * expected to refuse the WHOLE payload on this, not to pick a winner: two
   * reports for one (mission, skill) resolved by array order is a contradiction
   * settled by accident, and the row can hold only one of them.
   */
  duplicateSlug: string | null;
};

function isRow(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Echoed back to the caller so it can see what it sent, never unbounded. */
function echo(v: unknown): string {
  return sliceChars(String(v ?? ""), 40);
}

/**
 * An INTEGER or nothing, on exactly the recipe `skillVersion` uses one file
 * over: a JS number, or a string of digits so a driver change cannot empty the
 * column, and everything else REFUSED rather than coerced. `1e3` is a number and
 * an integer and passes; `"1e3"`, `"12 "`, `12.5`, `NaN` and `Infinity` do not.
 */
function reportedBytes(v: unknown): number | null {
  const n = typeof v === "number"
    ? v
    : (typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
  if (!Number.isInteger(n)) return null;
  return n;
}

/**
 * Shape a posted `skills` array into UPDATEs and refusals.
 *
 * WHAT THIS FUNCTION DOES NOT DECIDE: whether the slug names a skill this
 * mission was actually granted. That needs the carriage rows, which needs a
 * read, which is the handler's. Everything an entry can get wrong ON ITS OWN
 * FACE is decided here, and the handler adds exactly one more refusal
 * (`unknown_skill`) once it knows what the cloud granted.
 *
 * `reportedAt` is passed in rather than read from a clock, which keeps this
 * module pure AND puts the choice of clock where a reader can see it. See the
 * handler for why it is the cloud's arrival time and not the worker's.
 */
export function shapeSkillReports(
  posted: unknown,
  reportedAt: string,
): ShapedSkillReports {
  const list = Array.isArray(posted) ? posted : [];
  const dropped = Math.max(list.length - MAX_SKILL_REPORTS, 0);
  const entries: SkillReportEntry[] = [];
  const rejected: SkillReportRejection[] = [];
  const seen = new Set<string>();
  let duplicateSlug: string | null = null;

  for (const raw of list.slice(0, MAX_SKILL_REPORTS)) {
    const entry = isRow(raw) ? raw : {};

    /* THE JOIN KEY, TRUNCATED BY THE FUNCTION THAT TRUNCATED IT ON THE WAY OUT.
     * `carriageSlug` is `shapeClaimSkills`'s `text(slug, 48)`. A 60-character
     * slug left at 60 here would match no carriage row and be refused
     * `unknown_skill` — a report lost to a string length. */
    const slug = carriageSlug(entry.slug);
    if (!slug) {
      /* A slug we cannot state is a skill we cannot name, which is the same
       * answer as a slug that names nothing this mission carried. Folded
       * deliberately rather than given a code of its own: the response echoes
       * `slug: null`, so the two cases are distinguishable on the wire without
       * spending a second entry against the refusal ledger. */
      rejected.push({ slug: null, reason: "unknown_skill" });
      continue;
    }
    if (seen.has(slug)) {
      duplicateSlug = slug;
      continue;
    }
    seen.add(slug);

    /* `check (reported_outcome in ('written','refused'))`. Read STRICTLY — a
     * bare `typeof === "string"` and membership, so `true`, `1` and `"WRITTEN"`
     * are refused rather than coerced. Uppercase is refused for the same reason
     * `close` refuses `INCONCLUSIVE`: statuses on this plane are lowercase and
     * accepting the other case makes the vocabulary two vocabularies. */
    const outcome = typeof entry.outcome === "string" ? entry.outcome : "";
    if (!SKILL_REPORT_OUTCOMES.includes(outcome)) {
      rejected.push({
        slug,
        reason: "bad_outcome",
        received: echo(entry.outcome),
        accepted: SKILL_REPORT_OUTCOMES,
      });
      continue;
    }

    const hasRefusal = entry.refusal !== undefined && entry.refusal !== null;
    const hasBytes = entry.bytes !== undefined && entry.bytes !== null;
    const hasDigest = entry.digest !== undefined && entry.digest !== null;

    if (outcome === "refused") {
      /* `report_is_whole`: refused ⇒ refusal is not null AND bytes/digest ARE.
       * An absent refusal is a SHAPE failure (the constraint), a present-but-
       * unrecognised one is a VOCABULARY failure (the check on the column).
       * They are different facts and they get different codes — collapsing them
       * would hide the sixth-branch drift inside a generic "malformed". */
      if (!hasRefusal) {
        rejected.push({
          slug,
          reason: "report_not_whole",
          detail: "outcome \"refused\" must name which of materializeSkills' branches fired",
          accepted: SKILL_REPORT_REFUSALS,
        });
        continue;
      }
      const refusal = typeof entry.refusal === "string" ? entry.refusal : "";
      if (!SKILL_REPORT_REFUSALS.includes(refusal)) {
        /* THE LOUD ONE. A sixth branch of `materializeSkills` reaches here and
         * is NAMED, never mapped onto the nearest of the five. `revoke_failed`
         * exists today and lands here — see this file's header. The report is
         * lost until the migration's check constraint is opened for the word in
         * a new timestamped file, and that is the trade the store chose:
         * "loud and lost beats quiet and wrong". */
        rejected.push({
          slug,
          reason: "unknown_refusal",
          received: echo(entry.refusal),
          accepted: SKILL_REPORT_REFUSALS,
          detail: "this word is not one of materializeSkills' five enumerated branches; "
            + "widening skill_carries.reported_refusal is a migration, not a coercion",
        });
        continue;
      }
      if (hasBytes || hasDigest) {
        rejected.push({
          slug,
          reason: "report_not_whole",
          detail: "a refused skill never reached disk, so it has neither bytes nor a digest",
        });
        continue;
      }
      entries.push({
        slug,
        patch: {
          reported_at: reportedAt,
          reported_outcome: "refused",
          reported_refusal: refusal,
          reported_bytes: null,
          reported_digest: null,
        },
      });
      continue;
    }

    /* ── outcome === "written" ───────────────────────────────────────────── */

    if (hasRefusal) {
      rejected.push({
        slug,
        reason: "report_not_whole",
        detail: "a written skill carries no refusal — one of the two is wrong and this side cannot tell which",
      });
      continue;
    }

    /* THE DIGEST IS REQUIRED ON `written`, AND THE COLUMN DOES NOT REQUIRE IT.
     *
     * A decision, stated rather than smuggled: `reported_digest` is nullable and
     * `report_is_whole` says nothing about it, so the database would accept a
     * `written` with no evidence at all. This handler will not. `reported_bytes`
     * is "a self-report that nothing checks"; `reported_digest` is the one
     * EVIDENCE column in the table — the founder can recompute it from their own
     * tree with `shasum -a 256`. A `written` without it is a claim that the file
     * exists with nothing anyone can check it against, which is the shape of
     * report this whole store was built to stop being the only option.
     *
     * The asymmetry with `bytes` is deliberate and matches the spec the sender
     * is being written to: `bytes` is explicitly omittable for UNKNOWN, `digest`
     * is not. */
    if (!hasDigest) {
      rejected.push({
        slug,
        reason: "report_not_whole",
        detail: "outcome \"written\" must carry the sha256 of the SKILL.md it wrote — "
          + "bytes may be omitted as UNKNOWN, the digest may not",
      });
      continue;
    }
    const digest = typeof entry.digest === "string" ? entry.digest.trim() : "";
    if (!REPORTED_DIGEST_RE.test(digest)) {
      /* NEVER THE VALUE, ONLY THE LENGTH — the rule `digest_not_sha256` already
       * keeps for the session digest, where echoing the input would have put a
       * transcript in a response body. And the message names the CONVENTION,
       * because the column beside this one (`verdicts.pack_digest`,
       * PACK_DIGEST_RE) requires the exact opposite: a `sha256:` prefix. */
      rejected.push({
        slug,
        reason: "digest_not_sha256",
        received_length: digest.length,
        detail: "reported_digest is BARE lowercase hex, ^[0-9a-f]{64}$ — no \"sha256:\" prefix "
          + "(verdicts.pack_digest is the other convention; they do not share a recipe)",
      });
      continue;
    }

    /* Absent bytes is UNKNOWN and is stored as NULL, which is what the column
     * comment demands. It is not an error and it is not zero. */
    let bytes: number | null = null;
    if (hasBytes) {
      const n = reportedBytes(entry.bytes);
      if (n === null || n < MIN_REPORTED_BYTES || n > MAX_REPORTED_BYTES) {
        rejected.push({
          slug,
          reason: "bytes_out_of_range",
          received: echo(entry.bytes),
          accepted: `integer ${MIN_REPORTED_BYTES}..${MAX_REPORTED_BYTES}, or omitted for UNKNOWN`,
        });
        continue;
      }
      bytes = n;
    }

    entries.push({
      slug,
      patch: {
        reported_at: reportedAt,
        reported_outcome: "written",
        reported_refusal: null,
        reported_bytes: bytes,
        reported_digest: digest,
      },
    });
  }

  return { entries, rejected, dropped, duplicateSlug };
}

/**
 * Is this postgrest error "the table is not on this project"?
 *
 * `skill_carries` landed in a migration (20260830160000) that reaches the live
 * project only when the founder runs `supabase db push`. The handler may be
 * deployed first — it is deployable first, deliberately — and on such a project
 * every read here fails with a schema-cache miss. That is a 200 saying so, not a
 * 500 and not a silent zero: a worker whose report cannot land must be told the
 * store is not there yet, or it retries a missing table for ever.
 *
 * Same recipe as `isMissingSessionLearningsRelation` (`session-learnings.ts:311`)
 * and `isMissingVersionColumn`, keyed to this table's own name. Kept as its own
 * function rather than generalised: a shared "is this table missing" helper that
 * matched the wrong table's name would answer "not deployed" about a table that
 * is, and turn a real failure into a reassuring 200.
 */
export function isMissingSkillCarriesRelation(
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
    || (msg.includes("skill_carries") && msg.includes("does not exist"))
  );
}

/**
 * slug → `skill_id`, from the carriage rows this mission actually has.
 *
 * The rows arrive as `select("skill_id, skills (slug)")`, so the slug is the one
 * in the `skills` table — the FULL one — while the worker was handed
 * `shapeClaimSkills`'s 48-character truncation. Both sides go through
 * `carriageSlug` here, which is the same function `skill-carriage.ts` used to
 * build the row in the first place. A 60-character slug is 48 on the wire, 48 in
 * this map, and matches.
 *
 * PostgREST types a to-one embed as an array and returns a bare object at
 * runtime; both shapes are flattened, exactly as the claim path does.
 *
 * First row wins for a slug, the same rule `skillCarryRows` takes. Two active
 * skills cannot share a slug in one workspace, so this is a belt rather than a
 * choice — but it is a stated one, not an accident of iteration order.
 */
export function carriageIndex(
  rows: ReadonlyArray<unknown> | null | undefined,
): Map<string, string> {
  const bySlug = new Map<string, string>();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isRow(row)) continue;
    const skillId = typeof row.skill_id === "string" ? row.skill_id.trim() : "";
    if (!skillId) continue;
    const embedded = Array.isArray(row.skills) ? row.skills[0] : row.skills;
    if (!isRow(embedded)) continue;
    const slug = carriageSlug(embedded.slug);
    if (!slug || bySlug.has(slug)) continue;
    bySlug.set(slug, skillId);
  }
  return bySlug;
}
