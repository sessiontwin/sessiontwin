/**
 * founder_rulings — THE INLET FOR THE ONE TABLE NOTHING COULD WRITE.
 *
 * `20260830120000_a_model_generated_row_cannot_become_a_founder_ruling.sql`
 * creates `public.founder_rulings`, spends four hundred lines saying why every
 * row must be a human act, and ends with a STATUS block that names the hole:
 *
 *     "Nothing writes these rows yet — the handler is `edge-hand`'s
 *      (`supabase/functions/`) — so the table is empty on arrival, and an empty
 *      table is not a corpus."
 *
 * Measured 2026-09-03: zero files in `supabase/functions/`, `src/` or `morning/`
 * named the table at all. RLS denies `anon` and `authenticated` outright, so the
 * only way to put a row in it was raw service-role SQL at the founder's own
 * terminal. This module and the two `founder_ruling*` actions in
 * `workspace/index.ts` are the way in.
 *
 * ── THE LAST MILE THE MIGRATION HANDED TO THIS LANE ─────────────────────────
 *
 * The migration is explicit about what the database cannot see, and it is the
 * whole reason this file is careful:
 *
 *     "The Edge runs under `service_role` and the database cannot see where a
 *      handler got a uuid. A handler that takes `ruled_by` from the verified JWT
 *      is correct; one that takes it from the request body is a forgery
 *      surface."
 *
 * So `ruled_by` IS NOT A FIELD OF THE ROW THIS MODULE BUILDS. It cannot be: the
 * composer has no parameter for it and no branch that reads one, and the handler
 * stamps it from `auth.userId`, which `resolveAuth` sets only after
 * `sr.auth.getUser(bearer)` has verified a real Supabase session. A CLI token or
 * an `stsa_` service token resolves to no `auth.users` row at all and therefore
 * has no `userId` — the handler refuses those principals before reaching here.
 *
 * And a body that NAMES `ruled_by` is refused BY NAME rather than ignored. That
 * is `claimedForeignStanding`'s rule in `session-learnings.ts:129-141`, applied
 * to the field one layer down: silently dropping a forged field tells the caller
 * trying to launder it that it worked, so they keep trying. The refusal is the
 * message. `payload.source: "cloud_claim"` is closed the same way one lane over
 * (`verdict-evidence-write.ts:70-75`): the value the caller cannot be allowed to
 * choose is written by the server AFTER the caller's fields, never merged with
 * them.
 *
 * ── WHY THE BOUNDS ARE REPEATED HERE ────────────────────────────────────────
 *
 * Every limit below is a CHECK constraint from that migration, restated. That is
 * `skills-edge.ts`'s argument and it holds identically: without it a 601-
 * character reason reaches Postgres and comes back as `new row for relation
 * "founder_rulings" violates check constraint "founder_rulings_reason_check"` on
 * a 500 — a sentence that tells the founder nothing and tells everyone else the
 * schema. A bound the caller can be told about must be checked where the caller
 * is.
 *
 * TWO BOUNDS HERE ARE STRICTER THAN THE DATABASE'S, DELIBERATELY, AND THEY ARE
 * NAMED SO NOBODY LATER READS THEM AS THE SCHEMA:
 *
 *   · the four `delta` counts must be non-negative INTEGERS. The CHECK says
 *     `jsonb_typeof(...) = 'number'`, because JSON has one number type. A count
 *     of lines that is -3 or 2.5 is not a count, and a `1e308` would pass the
 *     type check and blow the 512-character cap in a way the caller could not
 *     read from the error;
 *   · `subject_path` must not contain a `..` segment. The CHECK refuses only
 *     absolute and `~`-rooted paths and newlines. `docs/../../etc/passwd` is
 *     repo-relative by that test and is not a path in the repository.
 *
 * Nothing here touches the network, the clock or the database. It is pure so the
 * refusals can be executed by a test rather than described to one — the reason
 * `social-slot-edge.ts`, `scheduled-instructions.ts` and `skills-edge.ts` are
 * all shaped this way.
 *
 * ── WHAT THIS MODULE DOES NOT CLAIM ─────────────────────────────────────────
 *
 * NOT_MEASURED, and it belongs in the file rather than in a summary: that any
 * ruling improves any employee's output. This is the INDEX into a corpus whose
 * bytes stay on the founder's machine. The corpus is 0% built until the user has
 * ruled on real work, and no mechanical comparison against it exists yet
 * (docs/PLAN-EMPLOYEES.md §8). A row here is a record of a decision, not
 * evidence that the decision helped.
 */

import { charLength, overCharLimit, sliceChars, underCharLimit } from "./char-length.ts";

/** `founder_rulings.ruling` — the CHECK's four words, in the CHECK's order. */
export const RULING_WORDS = Object.freeze([
  "accepted",
  "edited",
  "overridden",
  "rejected",
] as const);

/** `founder_rulings.subject_kind` — the CHECK's five words. */
export const SUBJECT_KINDS = Object.freeze([
  "mission",
  "verdict",
  "learning",
  "skill",
  "document",
] as const);

/**
 * `founder_rulings.standing`, forced. An allow-list of ONE, and disjoint from
 * `session_learnings.standing = 'asserted'` by construction — see the
 * migration's rule 2. This module never reads a standing from a caller; it is
 * here so the handler stamps a named constant rather than a floating string.
 */
export const RULING_STANDING = "ruled";

/** The closed key set of `delta`. Nothing else may appear, and cannot. */
export const DELTA_KEYS = Object.freeze([
  "after_digest",
  "lines_added",
  "lines_removed",
  "chars_before",
  "chars_after",
] as const);

/** The four keys of `delta` that are counts. `after_digest` is the fifth key. */
export const DELTA_COUNT_KEYS = Object.freeze([
  "lines_added",
  "lines_removed",
  "chars_before",
  "chars_after",
] as const);

/** `char_length(delta::text) <= 512`, from the CHECK. */
export const MAX_DELTA_CHARS = 512;

/** `char_length(reason) between 12 and 600`, from the CHECK. */
export const MIN_REASON_CHARS = 12;
export const MAX_REASON_CHARS = 600;

/** `char_length(subject_path) between 1 and 400`, from the CHECK. */
export const MAX_SUBJECT_PATH_CHARS = 400;

/** One page of rulings. A cap, never a count — the caller is told when it bit. */
export const RULINGS_LIST_CAP = 50;

/** `^[0-9a-f]{64}$`, the CHECK's own expression, for both digest columns. */
export const SHA256_HEX = /^[0-9a-f]{64}$/;

/** A uuid as Postgres will accept it. Checked here so a typo is a 400, not a 22P02 on a 500. */
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The subject columns, by kind — the same partition `founder_rulings_one_subject`
 * enforces, in the one place this plane reads it.
 *
 * `table` is the row that must exist IN THIS WORKSPACE before the ruling is
 * written. The foreign keys prove the row exists; they do not prove it belongs
 * to the company filing the ruling, because `workspace_id` and the subject key
 * are separate columns and nothing joins them. Citing another company's verdict
 * from inside your own workspace passes every constraint in the migration. That
 * boundary is this lane's, and it is asserted twice — once as a `.eq` filter on
 * the lookup, once by `guardRulingSubjectTenancy` below.
 *
 * `document` has no row anywhere: it is named by path and pinned by digest, so
 * its entry is `null` and there is nothing to look up.
 */
export const SUBJECT_COLUMNS = Object.freeze({
  mission: Object.freeze({ column: "subject_mission_id", table: "missions" }),
  verdict: Object.freeze({ column: "subject_verdict_id", table: "verdicts" }),
  learning: Object.freeze({ column: "subject_learning_id", table: "session_learnings" }),
  skill: Object.freeze({ column: "subject_skill_id", table: "skills" }),
  document: null,
} as Record<string, { column: string; table: string } | null>);

/** Every subject column, so a kind can be checked for the ones it must leave empty. */
export const SUBJECT_ID_COLUMNS = Object.freeze([
  "subject_mission_id",
  "subject_verdict_id",
  "subject_learning_id",
  "subject_skill_id",
] as const);

/**
 * Fields the CALLER may never name, and what to say when they do.
 *
 * `workspace_id` is absent from this list on purpose: the handler already
 * compares a body `workspace_id` against the session's and answers 403
 * `cross_workspace` at the top of the dispatch, which is the stronger answer and
 * the one every other action on this surface gives.
 */
export const SERVER_OWNED_FIELDS = Object.freeze([
  "ruled_by",
  "standing",
  "id",
  "created_at",
] as const);

export type RulingWord = (typeof RULING_WORDS)[number];
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

/**
 * A refusal a caller can act on.
 *
 * NO `reason` CODE, AND THAT IS A GAP RATHER THAN A DESIGN. Every other refusal
 * family on this plane carries a machine-readable code, and
 * `every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs` is a ratchet
 * that fails the moment a code ships with no test naming it. That test lives in
 * `supabase/test/`, which is `plane-test-mender`'s territory, not this lane's —
 * so a code invented here would turn the plane's own grader red and leave the
 * only two files that could close it out of reach. The codes belong in the same
 * commit as the suite that names them; until then these refusals carry the
 * status and the sentence, which is what a caller acts on, and the two codes
 * this module DOES emit (`digest_not_sha256`, `cross_workspace`) are existing
 * ones already named in tests, reused because they mean exactly this.
 */
export type RulingRefusal = {
  ok: false;
  status: number;
  error: string;
  reason?: string;
};

/** Exactly the columns this lane may write. `workspace_id` and `ruled_by` are the handler's. */
export type FounderRulingRow = {
  subject_kind: string;
  subject_mission_id: string | null;
  subject_verdict_id: string | null;
  subject_learning_id: string | null;
  subject_skill_id: string | null;
  subject_skill_version: number | null;
  subject_path: string | null;
  subject_digest: string | null;
  ruling: string;
  standing: string;
  delta: Record<string, number | string> | null;
  reason: string | null;
  mission_id: string | null;
};

export type RulingComposeResult = { ok: true; row: FounderRulingRow } | RulingRefusal;

/**
 * Text, or nothing. Deliberately NOT `String(value)` — the argument is
 * `skills-edge.ts`'s: coercing an object here writes `"[object Object]"` into
 * the founder's own sentence and every check below passes it.
 */
function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function present(value: unknown): boolean {
  return value !== undefined && value !== null && String(value).trim() !== "";
}

/**
 * A FIELD THE SERVER OWNS, NAMED BY THE CALLER, IS REFUSED — NOT DROPPED.
 *
 * `cloudLearnings` sends no `standing` at all, so any standing reaching that
 * edge came from something other than the caller in the field; the same is true
 * here of `ruled_by`. `session-learnings.ts` refuses it rather than rewriting
 * it, because a handler that silently corrected a forged field would tell the
 * forger it had succeeded. This is that rule, for the field the migration's own
 * header calls "a forgery surface".
 *
 * Returns the first offending field, or null.
 */
export function claimedServerOwnedField(
  body: unknown,
): { field: string; claimed: string } | null {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  for (const field of SERVER_OWNED_FIELDS) {
    const raw = b[field];
    if (raw === undefined || raw === null) continue;
    /* `standing: "ruled"` is the one harmless echo — it names the value the
     * server was going to write anyway. Everything else, including a `ruled_by`
     * that happens to be the caller's own id, is refused: the point is that the
     * field is not the caller's to send, not that this particular value was
     * wrong. */
    if (field === "standing" && String(raw).trim().toLowerCase() === RULING_STANDING) continue;
    return { field, claimed: sliceChars(String(raw).trim(), 60) };
  }
  return null;
}

/**
 * The rendered length of `delta` as Postgres will count it.
 *
 * `char_length(delta::text)` measures jsonb's OWN rendering, which is
 * `{"a": 1, "b": 2}` — a space after every colon and after every comma.
 * `JSON.stringify` emits neither and undercounts by two characters per key, so
 * a delta this module accepted at 512 could be refused by the CHECK at 520.
 * Key ORDER differs between the two (jsonb sorts by key length then bytes) and
 * does not matter: reordering a set of pairs does not change the total length.
 *
 * The numbers are rendered with `String(n)`, which agrees with jsonb for the
 * only numbers this module admits — non-negative integers below 2^53.
 */
export function deltaTextLength(delta: Record<string, unknown>): number {
  const parts = Object.entries(delta).map(([k, v]) =>
    `${JSON.stringify(k)}: ${typeof v === "number" ? String(v) : JSON.stringify(v)}`
  );
  return charLength(`{${parts.join(", ")}}`);
}

/**
 * Validate the `delta` object against all three of the CHECK's enforcements at
 * once — closed key set, per-key type, and the 512-character cap — plus the
 * integer rule this module adds and names in the header.
 */
function composeDelta(
  raw: unknown,
  ruling: string,
): { ok: true; delta: Record<string, number | string> | null } | RulingRefusal {
  if (raw === undefined || raw === null) return { ok: true, delta: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      status: 400,
      error: "delta must be an object of digests and counts.",
    };
  }
  /* `founder_rulings_delta_belongs_to_an_edit`. A delta IS what 'edited' means:
   * 'accepted' asserts nothing changed, 'rejected' shipped nothing, and
   * 'overridden' reversed a verdict rather than rewriting a draft. */
  if (ruling !== "edited") {
    return {
      ok: false,
      status: 400,
      error:
        `A delta belongs to an edit. This ruling is "${ruling}", which asserts `
        + "that nothing was rewritten — record it as \"edited\" or leave delta out.",
    };
  }

  const input = raw as Record<string, unknown>;
  const out: Record<string, number | string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null) continue;
    if (!(DELTA_KEYS as readonly string[]).includes(key)) {
      /* CLOSED BY SUBTRACTION, exactly as the CHECK is. An unknown key is the
       * whole risk this column was built around: the migration's own words are
       * "a column that CAN hold a document will eventually hold one". The key
       * is echoed, never its value — a rejected value could be the document. */
      return {
        ok: false,
        status: 400,
        error:
          `delta does not carry "${sliceChars(String(key), 40)}". It holds only `
          + `${DELTA_KEYS.join(", ")} — digests and counts, never the work itself.`,
      };
    }
    if (key === "after_digest") {
      const digest = str(value).toLowerCase();
      if (!SHA256_HEX.test(digest)) {
        /* NEVER THE VALUE, ONLY THE LENGTH. The rule `digest_not_sha256`
         * already keeps everywhere else on this plane, and the reason is that
         * the thing most likely to arrive in a field named "digest" is the text
         * that should have been hashed. */
        return {
          ok: false,
          status: 400,
          reason: "digest_not_sha256",
          error:
            `delta.after_digest must be 64 lowercase hex characters; got `
            + `${charLength(String(value))}. Send the sha256 of the bytes you shipped, not the bytes.`,
        };
      }
      out.after_digest = digest;
      continue;
    }
    const n = typeof value === "number" ? value : Number.NaN;
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) {
      return {
        ok: false,
        status: 400,
        error: `delta.${key} must be a whole number of zero or more.`,
      };
    }
    out[key] = n;
  }

  if (Object.keys(out).length === 0) {
    /* An empty object is not the same fact as NULL. NULL is UNKNOWN — the
     * difference was not captured — and `{}` would store "we looked and there
     * was nothing", which is a claim nobody made. */
    return { ok: true, delta: null };
  }
  if (deltaTextLength(out) > MAX_DELTA_CHARS) {
    return {
      ok: false,
      status: 400,
      error: `delta is ${deltaTextLength(out)} characters; the limit is ${MAX_DELTA_CHARS}.`,
    };
  }
  return { ok: true, delta: out };
}

/**
 * Validate one founder ruling into the row the handler may insert.
 *
 * `ruled_by` and `workspace_id` are ABSENT from the returned row by
 * construction: this function has no parameter that could carry either, so the
 * only thing that can supply them is the handler, from the verified session.
 * That is the migration's last mile, expressed as a type rather than as a rule
 * someone has to remember.
 *
 * Order is deliberate. Vocabulary first (so an unknown word is refused as an
 * unknown word and never interpreted), then the subject partition, then the
 * cross-column rules the CHECKs pair together, then the free text.
 */
export function composeFounderRuling(
  input: Record<string, unknown> = {},
): RulingComposeResult {
  const subjectKind = str(input.subject_kind).toLowerCase();
  if (!subjectKind) {
    return {
      ok: false,
      status: 400,
      error: `subject_kind is required — one of ${SUBJECT_KINDS.join(", ")}.`,
    };
  }
  if (!(SUBJECT_KINDS as readonly string[]).includes(subjectKind)) {
    /* REFUSED, NOT INTERPRETED — including a differently-cased or near-miss
     * word. `founder_rulings_one_subject`'s `else false` branch does the same
     * thing in the database: a kind the constraint was not opened for is a row
     * with no subject, and it is refused rather than admitted. */
    return {
      ok: false,
      status: 400,
      error:
        `"${sliceChars(subjectKind, 40)}" is not something this company rules on. `
        + `Use one of ${SUBJECT_KINDS.join(", ")}.`,
    };
  }

  const ruling = str(input.ruling).toLowerCase();
  if (!ruling) {
    return {
      ok: false,
      status: 400,
      error: `ruling is required — one of ${RULING_WORDS.join(", ")}.`,
    };
  }
  if (!(RULING_WORDS as readonly string[]).includes(ruling)) {
    return {
      ok: false,
      status: 400,
      error:
        `"${sliceChars(ruling, 40)}" is not a ruling. Use ${RULING_WORDS.join(", ")}.`,
    };
  }

  /* `founder_rulings_override_is_a_verdict`. 'overridden' means the user reversed a
   * MACHINE's judgement, and the only rows carrying one are verdicts. Rejecting
   * a model's belief is 'rejected' — the vocabulary already covers it, so this
   * refusal names the word to use instead. */
  if (ruling === "overridden" && subjectKind !== "verdict") {
    return {
      ok: false,
      status: 400,
      error:
        "Only a verdict can be overridden — that word means you reversed the "
        + `machine's judgement. To turn down a ${subjectKind}, rule "rejected".`,
    };
  }

  const row: FounderRulingRow = {
    subject_kind: subjectKind,
    subject_mission_id: null,
    subject_verdict_id: null,
    subject_learning_id: null,
    subject_skill_id: null,
    subject_skill_version: null,
    subject_path: null,
    subject_digest: null,
    ruling,
    standing: RULING_STANDING,
    delta: null,
    reason: null,
    mission_id: null,
  };

  const wanted = SUBJECT_COLUMNS[subjectKind];

  /* EXACTLY ONE SUBJECT, AND THE OTHERS REFUSED RATHER THAN DROPPED. The CHECK
   * requires the other columns to be NULL, so silently nulling them here would
   * store a row the caller did not describe and report success doing it. A
   * request that names two subjects is a confused caller, and the answer that
   * helps is the one that says which two. */
  for (const column of SUBJECT_ID_COLUMNS) {
    if (!present(input[column])) continue;
    if (wanted && column === wanted.column) continue;
    return {
      ok: false,
      status: 400,
      error:
        `subject_kind is "${subjectKind}", so ${column} does not belong on this `
        + "ruling. A ruling has exactly one subject.",
    };
  }

  if (wanted) {
    const id = str(input[wanted.column]).toLowerCase();
    if (!id) {
      return {
        ok: false,
        status: 400,
        error: `${wanted.column} is required when subject_kind is "${subjectKind}".`,
      };
    }
    if (!UUID_RE.test(id)) {
      return { ok: false, status: 400, error: `${wanted.column} is not a uuid.` };
    }
    if (wanted.column === "subject_mission_id") row.subject_mission_id = id;
    if (wanted.column === "subject_verdict_id") row.subject_verdict_id = id;
    if (wanted.column === "subject_learning_id") row.subject_learning_id = id;
    if (wanted.column === "subject_skill_id") row.subject_skill_id = id;
  }

  if (subjectKind === "skill") {
    /* THE VERSION IS NOT OPTIONAL AND THE MIGRATION SAYS WHY: without it a
     * ruling on version 3 silently reads as a ruling on version 4 after the
     * next upsert — a ruling pointing at bytes it never saw. */
    const raw = input.subject_skill_version;
    const version = typeof raw === "number" ? raw : Number(str(raw));
    if (!Number.isInteger(version) || version < 1) {
      return {
        ok: false,
        status: 400,
        error:
          "subject_skill_version is required when ruling on a skill — the version "
          + "you actually read. Without it this ruling would silently re-point at a later rewrite.",
      };
    }
    row.subject_skill_version = version;
  } else if (present(input.subject_skill_version)) {
    return {
      ok: false,
      status: 400,
      error: `subject_skill_version belongs to a skill ruling, not a ${subjectKind} one.`,
    };
  }

  if (subjectKind === "document") {
    const path = str(input.subject_path);
    if (!path) {
      return {
        ok: false,
        status: 400,
        error: "subject_path is required when ruling on a document.",
      };
    }
    if (overCharLimit(path, MAX_SUBJECT_PATH_CHARS)) {
      return {
        ok: false,
        status: 400,
        error:
          `subject_path is ${charLength(path)} characters; the limit is `
          + `${MAX_SUBJECT_PATH_CHARS}.`,
      };
    }
    if (/^[/~]/.test(path)) {
      /* The CHECK's own `!~ '^[/~]'`. An absolute path leaks the layout of them
       * machine and resolves nowhere else — the corpus is joined by digest, and
       * the path only has to mean something inside the repository. */
      return {
        ok: false,
        status: 400,
        error:
          "subject_path must be repo-relative. An absolute path names a folder on "
          + "one machine and resolves nowhere else.",
      };
    }
    if (/[\n\r]/.test(path)) {
      return { ok: false, status: 400, error: "subject_path must be a single line." };
    }
    /* STRICTER THAN THE CHECK, and named in the header. `docs/../../etc/passwd`
     * is repo-relative by the constraint's test and is not a path in the
     * repository. A citation that resolves outside the tree is not evidence. */
    if (path.split("/").some((seg) => seg === "..")) {
      return {
        ok: false,
        status: 400,
        error: "subject_path must stay inside the repository — no `..` segments.",
      };
    }
    row.subject_path = path;

    const digest = str(input.subject_digest).toLowerCase();
    if (!digest) {
      return {
        ok: false,
        status: 400,
        error:
          "subject_digest is required when ruling on a document — a path alone rots, "
          + "and the digest is what joins this row to the bytes on your machine.",
      };
    }
    if (!SHA256_HEX.test(digest)) {
      return {
        ok: false,
        status: 400,
        reason: "digest_not_sha256",
        error:
          `subject_digest must be 64 lowercase hex characters; got ${charLength(String(input.subject_digest))}. `
          + "Send the sha256 of the file, not the file.",
      };
    }
    row.subject_digest = digest;
  } else {
    for (const column of ["subject_path", "subject_digest"]) {
      if (present(input[column])) {
        return {
          ok: false,
          status: 400,
          error: `${column} belongs to a document ruling, not a ${subjectKind} one.`,
        };
      }
    }
  }

  /* `mission_id` is provenance for the two kinds that do not resolve to a
   * mission by themselves. The other three must leave it NULL — their subject
   * already names the mission, and a second copy of a value already reachable
   * is drift, which is the rule that kept `session_id` off `session_learnings`. */
  if (present(input.mission_id)) {
    if (subjectKind !== "skill" && subjectKind !== "document") {
      return {
        ok: false,
        status: 400,
        error:
          `mission_id does not belong on a ${subjectKind} ruling — the subject `
          + "already names its mission.",
      };
    }
    const missionId = str(input.mission_id).toLowerCase();
    if (!UUID_RE.test(missionId)) {
      return { ok: false, status: 400, error: "mission_id is not a uuid." };
    }
    row.mission_id = missionId;
  }

  const delta = composeDelta(input.delta, ruling);
  if (!delta.ok) return delta;
  row.delta = delta.delta;

  const reason = str(input.reason);
  /* `founder_rulings_disagreement_carries_a_reason`. When the user and the machine
   * disagree the SENTENCE IS THE SIGNAL — the delta is empty by definition and
   * the row records only that the user said no. A reasonless override teaches
   * nothing. The cost is named in the migration and it is real: no CHECK can
   * make a sentence true, so a UI that does not ask will write junk here. */
  if (!reason) {
    if (ruling === "overridden" || ruling === "rejected") {
      return {
        ok: false,
        status: 400,
        error:
          `A ruling of "${ruling}" needs one sentence saying why — that sentence is `
          + "the whole signal, because nothing was shipped for a diff to describe.",
      };
    }
  } else {
    if (underCharLimit(reason, MIN_REASON_CHARS)) {
      return {
        ok: false,
        status: 400,
        error:
          `That reason is ${charLength(reason)} characters; ${MIN_REASON_CHARS} is the `
          + "minimum. A fragment is not a sentence.",
      };
    }
    if (overCharLimit(reason, MAX_REASON_CHARS)) {
      return {
        ok: false,
        status: 400,
        error:
          `That reason is ${charLength(reason)} characters; the limit is ${MAX_REASON_CHARS}.`,
      };
    }
    row.reason = reason;
  }

  return { ok: true, row };
}

/** The row that must exist in this workspace before the ruling is written, or null. */
export function subjectReference(
  row: FounderRulingRow,
): { table: string; column: string; id: string } | null {
  const wanted = SUBJECT_COLUMNS[row.subject_kind];
  if (!wanted) return null;
  const id = wanted.column === "subject_mission_id"
    ? row.subject_mission_id
    : wanted.column === "subject_verdict_id"
    ? row.subject_verdict_id
    : wanted.column === "subject_learning_id"
    ? row.subject_learning_id
    : row.subject_skill_id;
  if (!id) return null;
  return { table: wanted.table, column: wanted.column, id };
}

/**
 * THE TENANT BOUNDARY, ASSERTED A SECOND TIME.
 *
 * The handler loads the subject with `.eq("workspace_id", workspaceId)`, so a
 * foreign row is invisible there and the answer is 404. This is the same
 * invariant said again, for `guardSkillGrantTenancy`'s two reasons: it is what
 * still refuses if the `.eq` is lost in a refactor — which is exactly how a
 * tenant boundary is usually lost, silently, by someone simplifying a query —
 * and it is reachable from a unit test with one plain object, which the 404 path
 * is not.
 *
 * It matters more here than almost anywhere else on this plane: every foreign
 * key in `founder_rulings` proves only that the row EXISTS. Nothing in the
 * database refuses a ruling filed under workspace A that cites workspace B's
 * verdict, and such a row would put another company's work into this company's
 * corpus permanently — the table refuses UPDATE, so it could not be corrected.
 */
export function guardRulingSubjectTenancy(input: {
  workspaceId: unknown;
  subject: Record<string, unknown> | null | undefined;
}): { ok: true } | RulingRefusal {
  const ws = String(input.workspaceId ?? "").trim();
  if (!ws) {
    /* Fail closed. An empty workspace id must never mean "any workspace" —
     * `_shared/isolation-assert.ts`'s `selectTenant` rule. */
    return {
      ok: false,
      status: 400,
      reason: "missing_workspace_id",
      error: "workspace_id required",
    };
  }
  const subjectWs = String(input.subject?.workspace_id ?? "").trim();
  if (!subjectWs || subjectWs !== ws) {
    return {
      ok: false,
      status: 403,
      reason: "cross_workspace",
      error: "that subject belongs to another workspace",
    };
  }
  return { ok: true };
}

/**
 * THE TABLE IS NOT ON THIS PROJECT YET, AND THAT IS SAID OUT LOUD.
 *
 * The migration's own STATUS line: "WRITTEN, NOT APPLIED … it reaches the live
 * project only when the founder runs `supabase db push`." Functions and
 * migrations ship on two different commands, so "the schema in the repository"
 * and "the schema this handler is talking to" are separate facts on every
 * release (`skills-edge.ts:270-299` makes the same argument at length).
 *
 * UNLIKE the learnings path, a missing relation here is NOT swallowed. There the
 * mission had already closed and a nightly extraction must not read as a broken
 * cloud. Here the founder is at the keyboard, has just made a decision, and
 * pressed a button. Answering `ok: true` over a table that took nothing would be
 * the worst failure this whole feature can have: the user would believe their judgement
 * was recorded and it would be nowhere. So it is a 503 that names the missing
 * step.
 */
export function isMissingFounderRulingsRelation(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  return relationIsMissing(err, "founder_rulings");
}

/** `42P01` from Postgres, `PGRST205` from PostgREST's schema cache. Both name the table. */
export function relationIsMissing(
  err: { message?: string; code?: string } | null | undefined,
  table: string,
): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  const named = msg.includes(String(table).toLowerCase());
  if (code === "42P01") return named || msg.includes("does not exist");
  if (code === "PGRST205") return true;
  if (!named) return false;
  return msg.includes("does not exist") || msg.includes("schema cache")
    || msg.includes("could not find the table");
}

/**
 * The guard trigger's two refusals, translated.
 *
 * `founder_rulings_guard()` raises `insufficient_privilege` when `ruled_by` is
 * not a human who owns or belongs to the workspace, and `restrict_violation` on
 * every UPDATE. Both arrive as a raw Postgres sentence naming the function and
 * the table; both mean something a caller can act on. Returns null when the
 * error is not one this function recognises — and null must never become a
 * guess, which is `mapStoreRefusal`'s rule in `repo-scan.ts`.
 */
export function rulingStoreRefusal(
  err: { message?: string; code?: string; details?: string } | null | undefined,
): RulingRefusal | null {
  if (!err) return null;
  const code = String(err.code || "");
  const text = `${err.message || ""} ${err.details || ""}`.toLowerCase();

  if (code === "42501" || text.includes("has no auth.users row and cannot rule")) {
    return {
      ok: false,
      status: 403,
      error:
        "A ruling records a human decision, and this account is not a member of "
        + "this company. Sign in as the owner and rule again.",
    };
  }
  if (code === "23503" || text.includes("violates foreign key constraint")) {
    /* The subject was deleted between the lookup and the insert, or the account
     * is not in `auth.users`. Either way the citation cannot resolve, and the
     * migration is explicit that a ruling whose subject cannot be resolved is
     * not evidence. */
    return {
      ok: false,
      status: 409,
      error:
        "That subject no longer exists, so a ruling citing it could never be read "
        + "back. Nothing was recorded.",
    };
  }
  if (code === "23514" || text.includes("violates check constraint")) {
    return {
      ok: false,
      status: 400,
      error: "That ruling does not describe one decision the store will accept.",
    };
  }
  return null;
}

/** What a ruling looks like to the browser. Every column, and no invented one. */
export function publicFounderRulingRow(
  row: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const r = row || {};
  return {
    id: r.id ?? null,
    subject_kind: r.subject_kind ?? null,
    subject_mission_id: r.subject_mission_id ?? null,
    subject_verdict_id: r.subject_verdict_id ?? null,
    subject_learning_id: r.subject_learning_id ?? null,
    subject_skill_id: r.subject_skill_id ?? null,
    subject_skill_version: r.subject_skill_version ?? null,
    subject_path: r.subject_path ?? null,
    subject_digest: r.subject_digest ?? null,
    ruling: r.ruling ?? null,
    standing: r.standing ?? null,
    delta: r.delta ?? null,
    reason: r.reason ?? null,
    mission_id: r.mission_id ?? null,
    created_at: r.created_at ?? null,
    /* `ruled_by` IS NOT RETURNED. It is an `auth.users` id, it is the same
     * person for every row a browser session can read here, and handing account
     * ids back to a page that has no use for them is surface for nothing. */
  };
}
