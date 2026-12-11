// Fleet morning report — rollup across streams.

import { VERDICTS } from "../verifiers/index.js";

/** The closed four, as a Set. Derived from VERDICTS so a fifth word cannot be
 *  rendered here without being admitted there. */
const VERDICT_WORDS = new Set(VERDICTS);

/**
 * @param {object} manifest
 * @param {object[]} streamResults
 * @param {object|null} parentVerdict
 */
export function formatFleetReport(manifest, streamResults, parentVerdict) {
  const lines = [];
  const fleetId = manifest.fleet_id;
  const goal = manifest.parent?.goal || manifest.goal || "(fleet)";
  const verified = streamResults.filter((s) => s.status === "completed").length;
  const quarantined = streamResults.filter((s) => s.status === "quarantined").length;
  const failed = streamResults.filter((s) => s.status === "failed").length;
  const needsYou = streamResults.reduce((n, s) => n + (Number(s.decisions_pending) || 0), 0);
  const total = streamResults.length;

  lines.push(`FLEET ${fleetId} — ${goal}`);
  /* "0/0 streams verified · 0 quarantined · 0 failed" reads like a clean sweep
   * and is the opposite: nothing ran, so nothing was measured. Say that in
   * words rather than in a tally a reader has to interpret. */
  if (total === 0) {
    lines.push("  NO STREAM RAN — nothing was measured, so this is not a result");
  } else {
    lines.push(
      `  ${verified}/${total} streams verified · ${quarantined} quarantined · ${failed} failed`
      + (needsYou ? ` · Needs you: ${needsYou}` : " · Needs you: 0"),
    );
  }

  /* ONE STREAM, ONE ROW — INCLUDING THE STREAM WHOSE REASON IS A PAGE.
   *
   * `s.detail` is whatever produced the verdict, and on the failure paths that
   * is a subprocess's whole stderr: `stwin start`'s multi-line refusal, a git
   * error, a participant's stack. Interpolated raw, its newlines split the row
   * and the NEXT stream's line was no longer the next line of the report — so
   * the one place a founder counts verdicts stopped being countable exactly when
   * something went wrong.
   *
   * Nothing is dropped. The detail is flattened to one logical line and wrapped
   * onto continuation lines indented past the mark, so every row still begins
   * with a mark in the same column and the reader can still count them.
   */
  const WIDTH = 96;
  for (const s of streamResults) {
    const mark = s.status === "completed" ? "✓" : s.status === "quarantined" ? "⚠" : "✗";
    const pending = s.decisions_pending ? ` · ${s.decisions_pending} decision(s)` : "";
    const flat = String(s.detail || s.status)
      .split("\n").map((l) => l.trim()).filter(Boolean).join(" · ");
    const head = `  ${mark} ${s.stream_key.padEnd(12)} — `;
    lines.push(...wrap(`${flat}${pending}`, head, " ".repeat(head.length), WIDTH));
  }

  if (parentVerdict) {
    /* THE WORD THE VERIFIER SAID, NOT A BOOLEAN RE-SPELLED.
     *
     * `parentVerdict.passed ? "PASS" : "FAIL"` printed `Parent contract: FAIL`
     * for a contract nothing measured. FAIL is "I measured it and the work is
     * wrong"; INCONCLUSIVE is "I could not measure it". They want opposite
     * responses — fix the work, versus clear the obstacle — and this line is
     * where a founder decides which the user is doing at 7am.
     *
     * The fallback is the honest reading of a manifest written BEFORE
     * `coordinator.js` recorded the word. Such a manifest carries only
     * `{passed, summary}`, and `passed: false` genuinely could have been FAIL or
     * INCONCLUSIVE: the information was destroyed and cannot be recovered here.
     * `passed: true` is safe in the other direction, because `passed` has always
     * been exactly `verdict === "PASS"`. So a legacy false says it does not
     * know, rather than guessing FAIL and reproducing the defect at the point of
     * display after it was fixed at the point of persistence. */
    const pmark = VERDICT_WORDS.has(parentVerdict.verdict)
      ? parentVerdict.verdict
      : (parentVerdict.passed ? "PASS" : "NOT PASS (word not recorded)");
    lines.push("");
    lines.push(`  Parent contract: ${pmark} — ${parentVerdict.summary || ""}`);
  }

  lines.push("");
  return lines.join("\n");
}

/**
 * Wrap `body` after `head`, continuing at `cont`, never exceeding `width`.
 *
 * A word longer than the line — a git ref, an absolute path — is emitted whole
 * rather than broken: half a branch name is not a branch name, and this report
 * exists so that a founder can copy the branch their work is on.
 */
function wrap(body, head, cont, width) {
  const out = [];
  let line = head;
  let first = true;
  for (const word of String(body).split(/\s+/).filter(Boolean)) {
    if (!first && line.length + 1 + word.length > width) {
      out.push(line);
      line = cont + word;
    } else {
      line += (first ? "" : " ") + word;
      first = false;
    }
  }
  out.push(line);
  return out;
}

/**
 * Derive stream status from subprocess exit and optional reason.
 */
export function streamStatusFromRun(exitCode, reason) {
  if (exitCode === 0) return { status: "completed", detail: "verified" };
  if (reason?.includes("quarantine") || exitCode === 6) {
    return { status: "quarantined", detail: reason || "quarantined" };
  }
  return { status: "failed", detail: reason || `exit ${exitCode}` };
}
