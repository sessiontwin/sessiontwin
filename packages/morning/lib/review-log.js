/**
 * How long does a human actually spend reviewing a morning report?
 *
 * NOBODY KNOWS, AND THAT IS THE POINT OF THIS FILE.
 *
 * "Morning report: median review time measured from pilots" is a line on the
 * Anthropic-grade checklist, and an audit on 2026-08-24 found it ABSENT — not
 * "not yet computed", but with no sample of any kind anywhere to compute it
 * from. Its adversary found something sharper still:
 * `stwin/test/claims.test.js:165` is a green guard named "no review-time promise
 * a pilot has not measured", which FORBIDS the number appearing in the README.
 * The repository is actively enforcing the absence it is being marked down for,
 * and it is right to: a review time nobody measured is exactly the kind of claim
 * this product exists to refuse.
 *
 * So this does not compute a median. It starts the sample.
 *
 * WHAT IT RECORDS AND WHAT THAT IS WORTH
 *
 * One line per `morning report`: when it was shown, and to which repo. That is
 * the START of a review. It is NOT a duration, and `medianReviewMs()` below
 * returns null and says so rather than inventing an end.
 *
 * The end has to be a separate, human-caused event — an approval answered, a
 * decision resolved, the next command run against that mission — and pairing
 * them is a second change with its own design questions ("is a report the user never
 * came back to a review of infinite length, or not a review at all?"). Recorded
 * as the open question it is rather than guessed at.
 *
 * IT IS LOCAL AND IT STAYS LOCAL. `<repo>/.stwin/review-log.jsonl`, mode 0600,
 * never read by `lib/cloud.js` and never in any payload. `morning` promises zero
 * telemetry unlinked, that promise is measured by
 * `test/an-unlinked-cli-says-nothing-to-anyone.test.js`, and a file that
 * measures the operator must not be the thing that breaks it.
 *
 * EVERY WRITE IS BEST-EFFORT. A logging failure must never take down the report
 * it is logging: the report is the product, this is instrumentation about it.
 */
import { appendFileNoFollowWithin, mkdirWithin } from "./fs-trust.js";
import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export function reviewLogPath(repo) {
  return join(repo, ".stwin", "review-log.jsonl");
}

/**
 * Create `<repo>/.stwin`, and NEVER recursively.
 *
 * WHY NON-RECURSIVE — measured 2026-09-17, Node 22.22.2 on Linux 6.18.
 * `mkdirSync(p, {recursive: true})` NEVER RETURNS when an ancestor of `p` is a
 * procfs directory: `timeout 5 node -e 'require("fs").mkdirSync(
 * "/proc/nonexistent/nowhere/.stwin",{recursive:true})'` exits 124. Node's
 * recursive implementation retries on the ENOENT it gets for a parent that
 * already exists, and under `/proc` that condition never changes, so it spins
 * for ever inside one synchronous call. The whole `npm test` suite hung on it
 * (`a-median-nobody-measured-is-not-a-number.test.js` passed exactly that path),
 * and a CI job timed out instead of failing.
 *
 * That is not only a test problem. `recordReportShown` is documented directly
 * above as BEST-EFFORT — "a logging failure must never take down the report it
 * is logging" — and a call that never returns is the one failure mode that
 * takes the report down completely: `morning report` would hang, not degrade.
 * A `catch` cannot save a call that does not come back.
 *
 * One `mkdir` of the leaf answers in one syscall. EEXIST means it is already
 * there; anything else (ENOENT for a repo that is not there, ENOTDIR for a
 * parent that is a file, EACCES) is a write that cannot happen, which the caller
 * reports as `false` — exactly the contract the instrumentation already had.
 */
function ensureStwinDir(repo) {
  // One component, one syscall, and never through a symlink (SEC-09 class):
  // mkdirWithin makes `.stwin` non-recursively and refuses a link there.
  mkdirWithin(repo, join(repo, ".stwin"), { mode: 0o755 });
}

/**
 * Record that a report was put in front of a human.
 * @returns {boolean} whether the line was written — false is not an error here.
 */
export function recordReportShown(repo, { at = new Date().toISOString(), mission_id = null } = {}) {
  try {
    ensureStwinDir(repo);
    appendFileNoFollowWithin(
      repo,
      reviewLogPath(repo),
      JSON.stringify({ event: "report_shown", at, mission_id }) + "\n",
      { mode: 0o600 },
    );
    return true;
  } catch {
    return false;
  }
}

/** Every well-formed line. A torn or partial line is skipped, not fatal. */
export function reviewSamples(repo) {
  const p = reviewLogPath(repo);
  if (!existsSync(p)) return [];
  let raw;
  try { raw = readFileSync(p, "utf8"); } catch { return []; }
  const out = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o.at === "string") out.push(o);
    } catch { /* a half-written line is not a sample */ }
  }
  return out;
}

/**
 * The median review DURATION, or null with the reason.
 *
 * Always null today, and deliberately so: nothing records the end of a review.
 * Returning 0, or the age of the newest sample, would be a fabricated
 * measurement — and this project has already had to retract two of those.
 *
 * @returns {{ms: number|null, samples: number, why: string}}
 */
export function medianReviewMs(repo) {
  const shown = reviewSamples(repo).filter((s) => s.event === "report_shown");
  return {
    ms: null,
    samples: shown.length,
    why: shown.length === 0
      ? "no reports recorded yet — the sample is empty"
      : `${shown.length} report(s) recorded, but nothing records when a review ENDED. `
        + "A duration needs a paired human-caused event (an approval answered, a decision "
        + "resolved). Until that exists this is UNKNOWN, not zero.",
  };
}
