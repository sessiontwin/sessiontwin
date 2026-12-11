/**
 * Opportunities — the automatable work a scan observed (criterion 3).
 *
 * docs/ACCEPTANCE-23.md row 3: "opportunity rows each carry a runnable command
 * + observed output". The ruling on packet line P8 (2026-10-03, option b): a
 * repository's own build/test tooling runs ONLY for a repository the founder
 * registered themselves, ONLY through the governed worker on their machine
 * (morning/lib/scan-opportunities.js). This plane executes nothing — it checks
 * what came up and stores it beside the map.
 *
 * THE DOOR'S RULES, refused rather than trimmed (the checkCompanyMap stance):
 *
 *   · the list is an array of at most MAX_OPPORTUNITIES rows, each with exactly
 *     the keys in OPPORTUNITY_KEYS;
 *   · the command is THIS product's command for the named manifest entry
 *     (`commandFor`) — a free-form string is refused, so a row can only ever
 *     say "the repo's `test` script, run as `npm test`", never "curl … | sh";
 *   · it was observed: an integer exit code, a non-negative wall time, a full
 *     commit sha, and an output tail of at most OUTPUT_TAIL_LINES strings;
 *   · and the scan's privacy rule, the SAME walk the map is judged by
 *     (`findCarriedContents`, repo-scan.ts): no content-shaped key at any
 *     depth, and no string longer than MAX_STRING_IN_AREA — long enough to be
 *     file contents, whatever it is called. A tail line is a line of output,
 *     not a file.
 *
 * The command table is written three times on purpose — morning (which runs
 * it), here (which admits it), and the migration's CHECK (which stores it) —
 * and supabase/test/an-opportunity-is-a-command-their-repo-names-and-what-it-printed
 * pins this copy against the migration's.
 */
import { findCarriedContents, MAX_STRING_IN_AREA } from "./repo-scan.ts";
import type { MapCheck } from "./repo-scan.ts";

export const OPPORTUNITIES_TABLE = "opportunities";

/** The entry names that check work rather than ship it. */
export const CHECK_ENTRIES = Object.freeze(["test", "build", "lint", "typecheck", "check"]);
export const OPPORTUNITY_MANIFESTS = Object.freeze(["package.json", "Makefile", "pyproject.toml"]);
export const PYTEST_ENTRY = "tool.pytest";

export const MAX_OPPORTUNITIES = 8;
export const OUTPUT_TAIL_LINES = 8;
/** A day. A governed run past this is not one this product started. */
export const MAX_DURATION_MS = 86_400_000;

export const OPPORTUNITY_KEYS = Object.freeze([
  "manifest", "entry", "command", "commit_sha", "exit_code", "duration_ms", "output_tail",
]);

/** The command this product runs for a manifest entry, or null. */
export function commandFor(manifest: unknown, entry: unknown): string | null {
  const e = String(entry ?? "");
  if (manifest === "package.json" && CHECK_ENTRIES.includes(e)) {
    return e === "test" ? "npm test" : `npm run ${e}`;
  }
  if (manifest === "Makefile" && CHECK_ENTRIES.includes(e)) return `make ${e}`;
  if (manifest === "pyproject.toml" && e === PYTEST_ENTRY) return "python3 -m pytest -q";
  return null;
}

export type Opportunity = {
  manifest: string;
  entry: string;
  command: string;
  commit_sha: string;
  exit_code: number;
  duration_ms: number;
  output_tail: string[];
};

const refuse = (reason: string, error: string): MapCheck => ({ ok: false, reason, error });

/** The §38 gate on a scan's opportunity rows. */
export function checkOpportunities(list: unknown): MapCheck {
  if (!Array.isArray(list)) {
    return refuse("opportunities_not_array", "opportunities must be an array");
  }
  if (list.length > MAX_OPPORTUNITIES) {
    return refuse(
      "opportunities_too_many",
      `at most ${MAX_OPPORTUNITIES} opportunities per scan — a scan is a survey, not a CI run`,
    );
  }
  for (let i = 0; i < list.length; i++) {
    const row = list[i];
    const subject = `opportunity ${i}`;
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return refuse("opportunity_malformed", `${subject} must be an object`);
    }
    // The privacy walk first: a content-shaped key is refused as contents,
    // not as an unknown key, so the refusal names what it actually is.
    const carried = findCarriedContents(row, subject, 0, subject);
    if (carried) return carried;
    const r = row as Record<string, unknown>;
    const extra = Object.keys(r).filter((k) => !OPPORTUNITY_KEYS.includes(k));
    if (extra.length) {
      return refuse("opportunity_malformed", `${subject} carries keys no opportunity has: ${extra.slice(0, 4).join(", ")}`);
    }
    const expected = commandFor(r.manifest, r.entry);
    if (!expected || r.command !== expected) {
      return refuse(
        "opportunity_command_not_from_manifest",
        `${subject}: a command must be the one this product runs for a check entry of the repository's manifest`,
      );
    }
    if (typeof r.commit_sha !== "string" || !/^[0-9a-f]{40}$/.test(r.commit_sha)) {
      return refuse("opportunity_malformed", `${subject} must name the full commit it ran at`);
    }
    if (!Number.isInteger(r.exit_code)) {
      return refuse("opportunity_not_observed", `${subject} carries no exit code — a command nobody saw finish is not an observation`);
    }
    if (!Number.isInteger(r.duration_ms) || (r.duration_ms as number) < 0 || (r.duration_ms as number) > MAX_DURATION_MS) {
      return refuse("opportunity_malformed", `${subject} must carry its wall time in whole milliseconds`);
    }
    const tail = r.output_tail;
    if (!Array.isArray(tail) || tail.length > OUTPUT_TAIL_LINES || !tail.every((l) => typeof l === "string")) {
      return refuse(
        "opportunity_not_observed",
        `${subject} must carry its output as at most ${OUTPUT_TAIL_LINES} lines of text`,
      );
    }
    // Belt to the walk above: every tail line is inside the map's own bound.
    if (tail.some((l) => (l as string).length > MAX_STRING_IN_AREA)) {
      return refuse("map_carries_contents", `${subject} carries an output line long enough to be file contents`);
    }
  }
  const keys = new Set(list.map((r) => `${(r as Opportunity).manifest}:${(r as Opportunity).entry}`));
  if (keys.size !== list.length) {
    return refuse("opportunity_malformed", "one manifest entry is listed twice in one scan");
  }
  return { ok: true };
}
