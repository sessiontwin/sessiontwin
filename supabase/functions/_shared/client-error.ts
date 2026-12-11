/**
 * WHAT A CLIENT IS TOLD WHEN THE SERVER FAILS, AND WHAT ONLY THE LOG IS TOLD.
 *
 * Until 2026-09-28 the workspace handler answered a failed query with the
 * database's own sentence — `json({ error: someErr.message }, 500)`, some
 * sixty times, and a catch-all that returned `String(e.message)` for anything
 * that threw. A PostgREST / Postgres message names relations, columns,
 * constraints and sometimes the offending value ("duplicate key value violates
 * unique constraint \"…\"", "column workspaces.x does not exist"), so every
 * transient failure handed the caller a piece of the schema, and every caller
 * — a browser, a member, a machine token — got the same text.
 *
 * The rule now:
 *
 *   · the CLIENT gets a stable `code: "internal_error"` and a sentence this
 *     repository wrote — the handler's own fallback where it had one ("pair
 *     redeem failed", "missions could not be read"), else GENERIC. The
 *     handler's `reason` word, where it sends one, is untouched: those are the
 *     machine-readable codes existing callers and tests key on.
 *   · the LOG gets the detail — message, code, details and hint, capped — as
 *     one JSON line on stderr, which Supabase keeps as the function's logs.
 *     `_shared/log.ts` deliberately never logs an `error` message on its
 *     per-request line; this is the separate, error-only line that does.
 *   · email-shaped substrings in message, details and hint are REDACTED before
 *     the line is written (2026-10-08). A unique-key violation quotes the
 *     offending value back — "Key (signup_email)=(alice@example.com) already
 *     exists." — and the privacy policy and DPA Annex II say what this line
 *     carries. The code and name are kept: they name no one, and they are what
 *     an operator triages on. Other values a database sentence can quote (a
 *     company name, an id) are NOT redacted, and the documents say so.
 *
 * `err` absent (a `x?.message || "…"` site whose error object was null — the
 * "wrote no row" branches) means nothing failed on the server's side: the
 * authored sentence is returned alone, with no code and no log line.
 */
import { sliceChars } from "./char-length.ts";

export const INTERNAL_ERROR_CODE = "internal_error";

export const GENERIC_INTERNAL_ERROR =
  "The server could not complete this request. The details were written to the function log.";

export type ClientError = { error: string; code?: typeof INTERNAL_ERROR_CODE };

const CAP = 500;

/* Anything shaped like an address: a run of non-separator characters on each
 * side of an "@". Separators are what a database sentence puts around a value —
 * whitespace, parentheses, quotes, brackets, commas, semicolons, angle brackets
 * — so `(alice@example.com)` loses the address and keeps its parentheses.
 * Deliberately wider than RFC 5322: a false positive costs a log reader one
 * token, a false negative puts a person's address in the log. */
const EMAIL_SHAPED = /[^\s()<>\[\]{}"'`,;]+@[^\s()<>\[\]{}"'`,;]+/g;

export const REDACTED_EMAIL = "[email redacted]";

/** The text with every email-shaped substring replaced. */
export function redactEmails(text: string): string {
  return String(text).replace(EMAIL_SHAPED, REDACTED_EMAIL);
}

/* Redacted BEFORE the cut: cut first and an address straddling the cap would
 * leave "alice@exa…" behind, which the pattern above still catches, but a cut
 * that lands right after the "@" would not. */
function capped(v: unknown, redact = false): string | undefined {
  if (v == null) return undefined;
  const s = redact ? redactEmails(String(v)) : String(v);
  if (!s) return undefined;
  /* Cut by character: a database sentence can quote their text back, and a
   * code-unit cut through an emoji would put half a character in the reply. */
  const cut = sliceChars(s, CAP);
  return cut.length < s.length ? `${cut}…` : s;
}

/* The free-text fields a database sentence can quote a value into. `code` and
 * `name` are vocabularies (SQLSTATE, an error class), never a person's text. */
const REDACTED_KEYS = new Set(["message", "details", "hint"]);

/** The parts of a thrown value or a PostgREST error worth keeping in the log, email-shaped text redacted. */
export function errorDetail(err: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    for (const key of ["message", "code", "details", "hint", "name"]) {
      const v = capped(e[key], REDACTED_KEYS.has(key));
      if (v) out[key] = v;
    }
    if (!out.message) {
      const whole = capped(String(err), true);
      if (whole && whole !== "[object Object]") out.message = whole;
    }
  } else {
    const v = capped(err, true);
    if (v) out.message = v;
  }
  return out;
}

/** One error line on stderr. Never throws: a log that fails must not turn a 500 into a crash. */
export function logInternalError(where: string, err: unknown): void {
  try {
    console.error(JSON.stringify({ level: "error", where: String(where || "unknown"), ...errorDetail(err) }));
  } catch {
    // Nothing: the client answer does not depend on the log line.
  }
}

/**
 * The body a client receives for a server-side failure.
 *
 * @param where   the action (or step) — goes to the log only
 * @param err     the error object or thrown value; absent means nothing failed
 * @param message the handler's own sentence for this failure, if it had one
 */
export function internalError(where: string, err: unknown, message?: string): ClientError {
  if (err == null || err === false) return { error: message || GENERIC_INTERNAL_ERROR };
  logInternalError(where, err);
  return { error: message || GENERIC_INTERNAL_ERROR, code: INTERNAL_ERROR_CODE };
}
