/**
 * SESSION LEARNINGS — the cloud half of the observation edge, on this plane.
 *
 * ── THE DEAD HOP THIS CLOSES ────────────────────────────────────────────────
 *
 * `morning/lib/session-learnings.js` extracts at most three `{kind, statement}`
 * rows out of a finished session, on the founder's own machine, through their own
 * `claude`, on their subscription. `cloudLearnings` (`morning/lib/cloud.js:1100`)
 * posts them to `report?action=learnings`. Until this module existed
 * `report/index.ts` answered 501 `action not implemented` — nine actions and
 * none of them this one — and cloud.js's own comment says such a failure is
 * "logged and dropped". Their tokens were spent every run on knowledge that
 * landed nowhere and said nothing about it.
 *
 * ── WHY THE RULES ARE RE-CHECKED HERE ───────────────────────────────────────
 *
 * The client runs on a laptop this backend does not control and its request is
 * one `stwin_…` token away from anyone holding that token. The local validator
 * exists to save a round trip; THIS one exists to be the rule. That reasoning
 * is `base44/shared/session-learnings.js`'s, and so is every rule below — this
 * is a port, deliberately, because a working implementation already settled the
 * kind whitelist, the length bounds, the run-narration filter and the cap.
 *
 * ── THE ONE RULE THAT MATTERS MOST ──────────────────────────────────────────
 *
 * `standing` is `asserted`, always, and the word is not merely FORCED here — a
 * payload that CLAIMS any other standing is refused by name, before a row is
 * read. A model that read a transcript and concluded something has ASSERTED it:
 * no verdict, no test, no row backs it. Evidence in this system means a
 * verifier or the ledger wrote a row. `morning/lib/session-learnings.js:46`
 * promises "the cloud refuses it if it tries"; this file is where that promise
 * is kept, and `session_learnings_standing_is_asserted` in
 * `20260830103000_a_learning_the_founder_paid_for_has_somewhere_to_land.sql` is
 * where it survives this file being refactored away.
 *
 * Forcing alone was not enough. A handler that silently rewrote `evidenced` to
 * `asserted` would tell a caller trying to launder the word that it had
 * succeeded, and the caller would keep trying. The refusal is the message.
 *
 * Nothing in this module touches the network or the database. It is pure so the
 * rules can be executed by a test rather than described to one.
 */
import { charLength } from "./char-length.ts";
import { sliceChars } from "./char-length.ts";

/** The only kinds this edge may produce. A subset of the Brain's PERSISTED_KINDS. */
export const SESSION_LEARNING_KINDS = Object.freeze([
  "failure",
  "learning",
  "assumption",
] as const);

export type SessionLearningKind = (typeof SESSION_LEARNING_KINDS)[number];

/** Hard cap per session. The cap IS the quality mechanism — see the local module. */
export const MAX_LEARNINGS_PER_SESSION = 3;

/** Belief.statement's own ceiling, and the migration's upper CHECK. */
export const MAX_STATEMENT_CHARS = 600;

/** Below this a statement is a fragment, not a claim. The migration's lower CHECK. */
export const MIN_STATEMENT_CHARS = 20;

/**
 * Session-extracted knowledge is never evidenced. Exported so a test can assert
 * the constant rather than a string literal buried in a branch.
 */
export const SESSION_BELIEF_STANDING = "asserted";

/** sha256, hex, lowercase — and NOT the text that was hashed. See below. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * A STATEMENT ABOUT THIS RUN IS NOT KNOWLEDGE ABOUT THE SYSTEM.
 *
 * Measured, not imagined: on a real session whose goal was the single character
 * ">", extraction produced "The session ran 210h 13m fully unattended with zero
 * human inputs, zero effects and zero participant turns". Every word of that is
 * true and none of it changes what a future session does.
 *
 * Deliberately narrow: it matches the vocabulary this runtime prints into its
 * own reports, not every conceivable way to be transient. A broad filter here
 * would start eating real learnings, which is the more expensive mistake.
 */
export const RUN_NARRATION_PATTERNS = Object.freeze([
  /\bthis (session|run|mission|attempt)\b/i,
  /\bthe (session|run|mission) (ran|was|took|ended|stalled|abandoned)\b/i,
  /\b\d+\s*h\s*\d+\s*m\b/i,
  /\b\d+\s*(hours?|minutes?)\s+unattended\b/i,
  /\bzero\s+(human\s+inputs?|effects?|participant\s+turns?|crashes?)\b/i,
  /\b\d+\s+(blocked\s+effects?|participant\s+turns?|crashes?(\s+recovered)?)\b/i,
  /\bwas (abandoned|marked abandoned)\b/i,
]);

/** True when a statement describes one run rather than the system. */
export function isRunNarration(statement: unknown): boolean {
  const s = String(statement ?? "");
  return RUN_NARRATION_PATTERNS.some((re) => re.test(s));
}

function normalise(s: unknown): string {
  return String(s ?? "").replace(/\s+/g, " ").trim();
}

function dedupeKey(s: string): string {
  return normalise(s).toLowerCase().replace(/[.!?;:,\s]+$/, "");
}

/**
 * Code points, not UTF-16 units — because the CHECK this has to agree with is
 * `char_length(statement) between 20 and 600`, and Postgres counts characters.
 * Ten astral characters are `.length === 20` in JavaScript and `char_length =
 * 10` in the database, so `.length` would hand the store a row it refuses, and
 * a 23514 is a 500 the founder reads as "the cloud is broken" rather than as
 * "that statement was too short".
 *
 * THE BODY MOVED TO `char-length.ts` ON 2026-09-01; THE RULE DID NOT.
 * This was the only bound on the plane counting the right thing, and the fix
 * for the dozen that were not took this function's own argument. Delegating
 * rather than keeping a second `Array.from` here is the point of that fix: two
 * hand-written copies of a unit is how two units drift apart. The name and the
 * behaviour are unchanged, so this remains the export the learnings tests call.
 */
export function statementCharLength(s: string): number {
  return charLength(s);
}

export type ClaimedStanding = { claimed: string; where: string };

/**
 * THE REFUSAL, BY NAME.
 *
 * `cloudLearnings` maps every item down to `{kind, statement}` and sends no
 * standing at all, so any `standing` reaching this edge came from something
 * other than the caller in the field. It is compared and DISCARDED — never
 * assigned — and anything that is not the one admitted word is refused with the
 * word it tried to use quoted back at it.
 *
 * An allow-list of one, for the reason the migration gives: `!== "evidenced"`
 * would admit `verified`, `proven`, `confirmed` — one synonym and the guard is
 * gone while still reading like a guard.
 *
 * Returns the first claim found, or null when the payload claims nothing.
 */
export function claimedForeignStanding(body: unknown): ClaimedStanding | null {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

  const check = (raw: unknown, where: string): ClaimedStanding | null => {
    if (raw === undefined || raw === null) return null;
    const word = String(raw).trim().toLowerCase();
    if (word === SESSION_BELIEF_STANDING) return null;
    return { claimed: sliceChars(String(raw).trim(), 40), where };
  };

  const top = check(b.standing, "payload");
  if (top) return top;

  const items = Array.isArray(b.learnings) ? b.learnings : [];
  for (let i = 0; i < items.length; i += 1) {
    const item = (items[i] && typeof items[i] === "object" ? items[i] : {}) as Record<string, unknown>;
    const hit = check(item.standing, `learnings[${i}]`);
    if (hit) return hit;
  }
  return null;
}

export type DigestResult =
  | { ok: true; value: string | null }
  | { ok: false; length: number };

/**
 * 64 lowercase hex, or nothing.
 *
 * This is not decoration. TWO different things in `morning/lib/` are called a
 * digest: `digestForRepo()` returns the SESSION TEXT — up to ~100KB of
 * transcript — while `run.js:845` hashes that text into 64 hex characters. A
 * handler that passed the first where it meant the second would store the
 * transcript this whole design promises never leaves the machine.
 *
 * So it REFUSES rather than nulls: silently dropping a malformed digest would
 * leave that confusion unreported, and the confusion is the whole risk. The
 * refusal carries the LENGTH and never the value — echoing it back would put
 * the transcript in a response body, which is the same mistake one hop later.
 */
export function normalizeSessionDigest(raw: unknown): DigestResult {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  const s = String(raw).trim().toLowerCase();
  if (!s) return { ok: true, value: null };
  if (SHA256_HEX.test(s)) return { ok: true, value: s };
  return { ok: false, length: String(raw).length };
}

/**
 * `tool` is the one field taken from the caller, because only the machine knows
 * which agent ran. Sliced to the column's 60 and blanked to NULL — NULL is
 * UNKNOWN, never "no tool", and an empty string is a fake value wearing a real
 * one's clothes, which the CHECK refuses.
 */
export function normalizeTool(raw: unknown): string | null {
  const t = sliceChars(String(raw ?? "").trim(), 60);
  return t || null;
}

export type SessionLearningRow = {
  workspace_id: string;
  mission_id: string;
  kind: string;
  statement: string;
  standing: string;
  tool: string | null;
  session_digest: string | null;
};

export type RejectedLearning = { kind: string; statement: string; why: string };

export type ValidationContext = {
  workspace_id: string;
  mission_id: string;
  tool?: string | null;
  session_digest?: string | null;
};

/**
 * Validate a posted batch into rows that are safe to store.
 *
 * Returns `{rows, rejected}` rather than throwing: the mission has ALREADY
 * closed by the time this runs (`morning/lib/run.js` — close, verify, then
 * observe), so an extraction problem must not become an error, and the founder
 * is entitled to see what was refused and why rather than watching a count go
 * down for no stated reason.
 *
 * Every rule below is `base44/shared/session-learnings.js:104-169`, ported. The
 * differences are the two the target demanded: rows are shaped for
 * `public.session_learnings` instead of `Belief`, and `standing` is compared
 * and refused upstream by `claimedForeignStanding` rather than only forced.
 */
export function validateSessionLearnings(
  items: unknown,
  ctx: ValidationContext,
): { rows: SessionLearningRow[]; rejected: RejectedLearning[] } {
  const rows: SessionLearningRow[] = [];
  const rejected: RejectedLearning[] = [];
  const seen = new Set<string>();

  const list = Array.isArray(items) ? items : [];
  for (const raw of list) {
    const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    /* Lowercased here, not in the database. The migration is explicit about the
     * split: a word outside the vocabulary is REFUSED, not interpreted —
     * including a differently-cased one — because a store that guesses what
     * `Failure` meant is a store that guesses. Normalising is the caller's job,
     * and on this hop the Edge is the caller. */
    const kind = String(item.kind ?? "").trim().toLowerCase();
    const statement = normalise(item.statement);
    const reject = (why: string) => {
      rejected.push({ kind, statement: sliceChars(statement, 120), why });
    };

    if (!(SESSION_LEARNING_KINDS as readonly string[]).includes(kind)) {
      reject("kind not allowed from a session");
      continue;
    }
    const chars = statementCharLength(statement);
    if (chars < MIN_STATEMENT_CHARS) { reject("statement too short"); continue; }
    if (chars > MAX_STATEMENT_CHARS) { reject("statement too long"); continue; }

    if (isRunNarration(statement)) { reject("describes one run, not the system"); continue; }

    const key = dedupeKey(statement);
    if (seen.has(key)) { reject("duplicate within this batch"); continue; }
    seen.add(key);

    if (rows.length >= MAX_LEARNINGS_PER_SESSION) { reject("over the per-session cap"); continue; }

    rows.push({
      workspace_id: ctx.workspace_id,
      mission_id: ctx.mission_id,
      kind,
      statement,
      /* Forced. Not `item.standing ?? "asserted"` — see the header, and see
       * `claimedForeignStanding`, which has already refused the request if the
       * payload named any other word. */
      standing: SESSION_BELIEF_STANDING,
      tool: ctx.tool ?? null,
      session_digest: ctx.session_digest ?? null,
    });
  }

  return { rows, rejected };
}

/**
 * The retry landed on `session_learnings_retry_uidx` — which is SUCCESS.
 *
 * `morning`'s `flushPendingCloud` re-posts unlanded cloud work by design, so
 * this POST is retried on purpose. Answering 409 would tell it to retry for
 * ever. The unique index over `(mission_id, coalesce(session_digest,''),
 * statement)` is what makes the retry safe; this predicate is how the handler
 * USES it instead of fighting it.
 */
export function isSessionLearningDuplicate(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  return code === "23505" || msg.includes("session_learnings_retry_uidx");
}

/**
 * The table is not on this project yet.
 *
 * The migration's own STATUS line says "written, not applied" — it reaches the
 * live project only when the founder runs `supabase db push`. Until the user does,
 * a nightly extraction must not read as a broken cloud: the mission closed,
 * the work is fine, and a missing table is not the founder's problem to see as
 * an error. Same shape as `isMissingVerdictsRelation` in `verdict-write.ts`,
 * for the same reason.
 */
export function isMissingSessionLearningsRelation(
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
    || (msg.includes("session_learnings") && msg.includes("does not exist"))
  );
}
