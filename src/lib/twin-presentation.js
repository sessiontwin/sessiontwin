/**
 * THE TWIN, RENDERED — runtime facts in, founder-readable lines out.
 *
 * Same contract as `os-presentation.js` and `memoryFromSnapshot`: pure, no
 * fetch, and it never invents a number. Three §38 rules do the work here, and
 * each one exists because the honest answer and the convenient answer differ:
 *
 * 1. NOT LOADED IS NOT EMPTY. `twin` absent from the response and `twin` with
 *    zero deltas are different facts. The first is Unknown; the second is a
 *    company that has not changed. Coercing the first to `[]` would draw a
 *    quiet, confident "nothing has changed" over a read that never happened —
 *    which is the one thing a founder checking on their company overnight must
 *    never be shown.
 *
 * 2. A WINDOWED COUNT IS NOT A TOTAL. Every count in a snapshot is over a
 *    capped read, and the state carries `truncated` beside it. Where it is
 *    true the line says "at least N", never N.
 *
 * 3. NULL IS NOT ZERO. `inference.calls === null` means nothing counted the
 *    model calls — usually because the meter's migration has not been pushed.
 *    Rendering that as "0 calls" would report a company that made none.
 *
 * The delta vocabulary is CLOSED and mirrored from `_shared/twin-fold.ts`. An
 * unknown word renders as itself rather than as a friendly guess, so a fold
 * that starts emitting something new is visible instead of silently mislabelled.
 */
import { UNKNOWN, NOT_MEASURED } from "./honest-display.js";

/** One phrase per delta the fold can emit. Mirrored from TWIN_DELTA_KINDS. */
export const DELTA_LABELS = Object.freeze({
  product_changed: "The product changed",
  verdict_landed: "A verdict landed",
  objective_closed: "An objective closed",
  approval_answered: "You answered a question",
  employee_hired: "An employee was hired",
  map_refreshed: "The company map was refreshed",
});

/*
 * What the response means when it carries no snapshot. Four states, not two:
 *   "unknown"       we did not look, or the read failed
 *   "not_on_plane"  the migration has not been pushed
 *   "never_folded"  the table exists and advance has not written a row
 *   "loaded"
 * (Was an exported TWIN_STATES array that nothing imported; removed
 * 2026-09-28 and kept here as the vocabulary the reader below returns.)
 */

/**
 * Read a `workspace {action:"twin"}` response into a surface.
 * Pass the response or omit it. NEVER falls back to an empty snapshot.
 */
export function twinSurface(response) {
  if (!response || typeof response !== "object") {
    return {
      state: "unknown",
      seq: null,
      digest: null,
      loaded: false,
      headline: `${UNKNOWN} — the Twin was not loaded.`,
      detail: "This is not an empty company. Nothing asked, or the read failed.",
    };
  }
  if (response.reason === "twin_snapshots_relation_missing") {
    return {
      state: "not_on_plane",
      seq: null,
      digest: null,
      loaded: false,
      headline: `${UNKNOWN} — the Twin has no table on this plane.`,
      detail: "The migration has not been pushed, so nothing has ever been folded. Run supabase db push.",
    };
  }
  if (response.ok && response.snapshot === null) {
    return {
      state: "never_folded",
      seq: null,
      digest: null,
      loaded: true,
      headline: "Nothing folded yet.",
      detail: "The Twin is folded on advance. Advance has not run since the table landed.",
    };
  }
  if (!response.snapshot || typeof response.snapshot !== "object") {
    return {
      state: "unknown",
      seq: null,
      digest: null,
      loaded: false,
      headline: `${UNKNOWN} — the response carried no snapshot.`,
      detail: "Not an empty company.",
    };
  }
  const seq = numOrNull(response.seq);
  return {
    state: "loaded",
    seq,
    digest: typeof response.digest === "string" ? response.digest : null,
    loaded: true,
    headline: seq === null
      ? "The company, folded."
      : `The company, folded — change ${seq}.`,
    /* `seq` counts CHANGES, not ticks. Saying so here is the difference
     * between a founder reading "41" as "41 things happened" and as "the cron
     * has been up for three hours". */
    detail: "Each change is one fold of the ledgers, digested and chained.",
  };
}

/**
 * The singular of a plural noun this module prints.
 *
 * `noun.replace(/s$/, "")` was the first version and it shipped "1 repositorie"
 * onto the screen — caught by looking at the rendered page, not by any of the
 * twenty-one tests over this file, because none of them passed a plural that
 * does not simply end in a bare "s".
 *
 * Two rules, both narrow on purpose: `-ies → -y` and then a trailing `-s`.
 * That covers every noun this screen actually prints (repositories, verdicts,
 * questions, missions) and nothing else. A general English pluraliser here
 * would be a library-sized guess in aid of four words.
 */
function singular(noun) {
  const w = String(noun ?? "");
  if (/ies$/.test(w)) return `${w.slice(0, -3)}y`;
  return w.replace(/s$/, "");
}

/**
 * A number, or null. Checked for absence BEFORE coercion: `Number(null)` is 0
 * in JavaScript, so the shorter spelling turns "we did not measure this" into
 * a measured zero. That exact slip put `"input_tokens": 0` into a live Twin
 * snapshot for tokens nothing had counted — see twin-fold.ts's `countOrNull`.
 */
function numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** A short, honest count line. `truncated` turns N into "at least N". */
export function countLine(n, truncated, noun) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return `${UNKNOWN} ${noun}`;
  const v = Number(n);
  const word = v === 1 ? singular(noun) : noun;
  return truncated === true ? `at least ${v} ${word}` : `${v} ${word}`;
}

/** The verified-work line. A PASS with no evidence cannot exist (the DB
 *  refuses it), so a 0 here means the row predates that CHECK — say so. */
export function verifiedLine(entry) {
  if (!entry || typeof entry !== "object") return UNKNOWN;
  /* A PASS no credential separate from the worker's vouches for says so
   * (audit v2 F4) — by the plane's one reader rule: independent only with an
   * authenticated head or `attestation: "distinct_credential"`. A fold from
   * before `attestation` existed carries none, and none is never independent. */
  const workerAttested = entry.verdict === "PASS"
    && !(entry.head_authenticated === true || entry.attestation === "distinct_credential");
  const parts = [workerAttested ? "PASS · worker-attested" : (entry.verdict || UNKNOWN)];
  if (entry.department_id) {
    /* WHICH SOURCE ANSWERED, always. "engineering commissioned this" and "an
     * engineer happened to run this" are different claims and the second is
     * much weaker — a reader must not have to guess which one they are being
     * shown. */
    parts.push(entry.department_source === "agent"
      ? `${entry.department_id} (by the employee's department)`
      : `${entry.department_id}`);
  } else {
    parts.push(`department ${UNKNOWN}`);
  }
  const ev = numOrNull(entry.evidence_count);
  parts.push(ev === null ? `evidence ${UNKNOWN}` : `${ev} evidence`);
  parts.push(entry.head_authenticated === true ? "head bound" : "head not authenticated");
  return parts.join(" · ");
}

/** Model-lane usage. Null anywhere means NOT_MEASURED and says so by name. */
export function inferenceLine(inference) {
  if (!inference || typeof inference !== "object") return `${NOT_MEASURED} — no usage was read.`;
  const { calls, input_tokens: inTok, output_tokens: outTok } = inference;
  if (calls === null || calls === undefined) {
    return `${NOT_MEASURED} — nothing counted the model calls (the meter's table may not be on this plane).`;
  }
  /* Rule 2: a full window is a lower bound. The fold read the newest calls up
   * to a cap, so the count AND the token sums are "at least". */
  const atLeast = inference.truncated === true ? "at least " : "";
  /* A call that carried no token count (a timeout, a 5xx) makes the sums a
   * lower bound too — and the line names how many, rather than folding them
   * into the total as though they were free. */
  const unmeasured = Number(inference.unmeasured_calls) > 0 ? Number(inference.unmeasured_calls) : 0;
  const tokAtLeast = atLeast || (unmeasured > 0 ? "at least " : "");
  const tokens = (inTok === null || inTok === undefined) && (outTok === null || outTok === undefined)
    ? `tokens ${NOT_MEASURED}`
    : `${tokAtLeast}${Number(inTok || 0)} in · ${tokAtLeast}${Number(outTok || 0)} out`
      + (unmeasured > 0 ? ` (${unmeasured} call${unmeasured === 1 ? "" : "s"} without a token count)` : "");
  /* No dollars. The response carries no price and this repository holds no
   * price table; tokens x a list price nobody looked up is the fiction §38.1
   * names. The user divides by a price the user reads off the invoice. */
  return `${atLeast}${calls} call${calls === 1 ? "" : "s"} in this window · ${tokens} · cost ${NOT_MEASURED}`;
}

/**
 * Deltas for display, newest first, each with a readable label.
 * Pass the array or omit it. `null` in means `null` out — not `[]`.
 */
export function deltaRows(deltas) {
  if (!Array.isArray(deltas)) return null;
  return deltas.map((d) => {
    const kind = String(d?.kind || "");
    return {
      kind,
      /* An unlabelled word renders as ITSELF. A fold that starts emitting a
       * new delta must be visible, not quietly relabelled "Something changed". */
      label: DELTA_LABELS[kind] || kind || UNKNOWN,
      subject_id: String(d?.subject_id || ""),
      seq: numOrNull(d?.seq),
      at: d?.at || null,
      facts: d?.facts && typeof d.facts === "object" ? d.facts : {},
    };
  });
}

/** The one-line summary of a delta's measured facts. Ids and counts only. */
export function deltaFactLine(row) {
  const f = row?.facts || {};
  const bits = [];
  if (f.repo) bits.push(String(f.repo));
  if (f.department_id) bits.push(String(f.department_id));
  if (f.verdict) bits.push(String(f.verdict));
  const evidence = numOrNull(f.evidence_count);
  if (evidence !== null) bits.push(`${evidence} evidence`);
  if (f.head_authenticated === false) bits.push("head not authenticated");
  return bits.length ? bits.join(" · ") : "";
}
