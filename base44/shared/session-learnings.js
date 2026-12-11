/**
 * SESSION LEARNINGS — the cloud half of the observation edge.
 *
 * `morning/lib/session-learnings.js` extracts candidates on the founder's
 * machine, with their model, and posts them here. This module is what decides
 * whether they may become `Belief` rows.
 *
 * IT VALIDATES EVERYTHING AGAIN, and the reason is not belt-and-braces. The
 * client is `morning` running on a laptop this backend does not control, its
 * request is one `stwin_…` token away from anyone who has that token, and
 * `Belief` rows ride to future workers as the company's own knowledge. A
 * validator that lives only on the client is a validator an attacker skips. So
 * the local one exists to save a round trip; this one exists to be the rule.
 *
 * ── THE ONE RULE THAT MATTERS MOST ──────────────────────────────────────────
 *
 * `standing` is forced to `"asserted"` here — not defaulted, forced, and a
 * caller that sends `"evidenced"` does not get it. A model that read a
 * transcript and concluded something has asserted it. Evidence in this system
 * means a row in this workspace says so, and the only things that produce such
 * rows are the verifier and the ledger. If session extraction could mint
 * `evidenced`, the word would stop meaning anything for every other belief in
 * the store — which is the precise failure `Belief.json` was written to prevent.
 */

/** The only kinds this edge may produce. A subset of the Brain's PERSISTED_KINDS. */
export const SESSION_LEARNING_KINDS = Object.freeze(["failure", "learning", "assumption"]);

/** Hard cap per session. The cap IS the quality mechanism — see the local module. */
export const MAX_LEARNINGS_PER_SESSION = 3;

/** Matches `Belief.statement`'s own maxLength. */
export const MAX_STATEMENT_CHARS = 600;

/** Below this a statement is a fragment, not a claim. */
export const MIN_STATEMENT_CHARS = 20;

/**
 * Session-extracted beliefs are never evidenced. Exported so a test can assert
 * the constant rather than a string literal buried in a branch.
 */
export const SESSION_BELIEF_STANDING = "asserted";

/** Who wrote it, in the same URI shape as the Brain's `brain://company`. */
export function sessionRecordedBy(tool) {
  const t = String(tool || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "") || "unknown";
  return `session://${t}`;
}

/**
 * A STATEMENT ABOUT THIS RUN IS NOT KNOWLEDGE ABOUT THE SYSTEM.
 *
 * Measured, not imagined: on a real session whose goal was the single character
 * ">", extraction produced "The session ran 210h 13m fully unattended with zero
 * human inputs, zero effects and zero participant turns". Every word of that is
 * true and none of it changes what a future session does — it is narration of
 * one run wearing the shape of a learning, and once stored it rides forever.
 *
 * The three kinds cannot separate these on their own, because "this run stalled
 * for 30h" and "shell commands stall unattended runs" are both failures. So the
 * separation is made here, on the sentence: durable knowledge does not name
 * elapsed time, does not count effects or turns, and does not say "this
 * session". Deterministic, cheap, and it refuses the exact class measured above.
 *
 * Deliberately narrow. It matches the vocabulary this runtime actually prints
 * into its own reports, not every conceivable way to be transient — a broad
 * filter here would start eating real learnings, which is the more expensive
 * mistake.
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
export function isRunNarration(statement) {
  const s = String(statement ?? "");
  return RUN_NARRATION_PATTERNS.some((re) => re.test(s));
}

function normalise(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim();
}

function dedupeKey(s) {
  return normalise(s).toLowerCase().replace(/[.!?;:,\s]+$/, "");
}

/**
 * Validate a posted batch into rows that are safe to store.
 *
 * Returns `{rows, rejected}` rather than throwing: a mission that has already
 * completed must not be failed by an extraction problem, and the founder is
 * entitled to see what was refused and why rather than watching a count go down.
 *
 * @param {object[]} items       `{kind, statement}` as posted
 * @param {object}   context     mission/workspace provenance, all server-read
 */
export function validateSessionLearnings(items, {
  workspace_id,
  owner_email,
  workspace_member_emails = [],
  acl_epoch = null,
  mission_id = null,
  objective_id = null,
  repo = null,
  tool = null,
  session_id = null,
  digest = null,
  observed_at = null,
} = {}) {
  const rows = [];
  const rejected = [];
  const seen = new Set();

  for (const item of Array.isArray(items) ? items : []) {
    const kind = String(item?.kind ?? "").trim().toLowerCase();
    const statement = normalise(item?.statement);
    const reject = (why) => rejected.push({ kind, statement: statement.slice(0, 120), why });

    if (!SESSION_LEARNING_KINDS.includes(kind)) { reject("kind not allowed from a session"); continue; }
    if (statement.length < MIN_STATEMENT_CHARS) { reject("statement too short"); continue; }
    if (statement.length > MAX_STATEMENT_CHARS) { reject("statement too long"); continue; }

    if (isRunNarration(statement)) { reject("describes one run, not the system"); continue; }

    const key = dedupeKey(statement);
    if (seen.has(key)) { reject("duplicate within this batch"); continue; }
    seen.add(key);

    if (rows.length >= MAX_LEARNINGS_PER_SESSION) { reject("over the per-session cap"); continue; }

    /* THE CITATION IS NOT OPTIONAL. `belief()` in company-brain.js throws
     * without one, and Belief.json says an empty `citations` means something
     * other than the Brain wrote the row. A session-sourced belief cites the
     * session: which one, which repo, which tool, and a digest of the text the
     * extractor read — so "why does the company believe this" is answerable
     * even though the text itself was never stored. */
    const citation = { type: "session" };
    if (session_id) citation.id = String(session_id).slice(0, 200);
    if (mission_id) citation.mission_id = String(mission_id).slice(0, 200);
    if (repo) citation.repo = String(repo).slice(0, 200);
    if (tool) citation.tool = String(tool).slice(0, 60);
    if (digest) citation.digest = String(digest).slice(0, 64);

    rows.push({
      workspace_id,
      owner_email,
      workspace_member_emails,
      ...(acl_epoch === null ? {} : { acl_epoch }),
      kind,
      statement,
      /* Forced. Not `item.standing ?? "asserted"` — see the header. */
      standing: SESSION_BELIEF_STANDING,
      citations: [citation],
      ...(objective_id ? { objective_id } : {}),
      observed_at: observed_at || new Date().toISOString(),
      valid: true,
      recorded_by: sessionRecordedBy(tool),
    });
  }

  return { rows, rejected };
}
