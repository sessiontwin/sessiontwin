/**
 * THE SHARED "LATEST WINS, IN FILE ORDER" SCAN FOR ONE FUNCTION'S LIVE BODY.
 *
 * Pulled out of `a-hand-copy-does-not-quietly-outlive-its-migration.test.mjs`
 * so that a second suite (`bounded-claims.test.mjs`) does not grow its own
 * third copy of the same scan — two copies of "find the latest definition"
 * is the drift this file exists to close, not a style preference.
 *
 * `create or replace function` means a later migration can silently
 * supersede an earlier one. Pinning an assertion to ONE migration — by
 * literal filename, or by a filename PATTERN that happens to match only that
 * file today — freezes the check at that migration's day and lets every
 * migration after it walk away unwatched while the pinned text stays true of
 * itself forever. This scans every migration in filename (== chronological)
 * order and returns the body of the LAST `create or replace function
 * public.<name>(...)` found, or null if no migration defines it.
 *
 * Generalized only as far as the suites that use it need: one name in, one
 * `{file, body}` out, no `drop function` handling.
 * `a-row-of-nulls-is-not-a-yes.test.mjs` needs more than that — every
 * table-returning function, drops included, so a dropped function is never
 * reported as a live one — and keeps its own broader scanner for exactly
 * that reason; this helper does not replace it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

/**
 * @param {string} supaRoot absolute path to `sessiontwin/supabase`
 * @param {string} rpcName bare function name, e.g. "claim_mission_first"
 * @returns {{file: string, body: string} | null} the LAST definition found,
 *   in chronological migration order, or null if no migration defines it.
 */
export function latestFunctionDefinition(supaRoot, rpcName) {
  const migrationsDir = join(supaRoot, "migrations");
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  const marker = `create or replace function public.${rpcName}(`;
  let found = null;
  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    const at = sql.indexOf(marker);
    if (at < 0) continue;
    const end = sql.indexOf("\n$$;", at);
    assert.ok(end > at, `HARNESS: ${file} defines ${rpcName} with no "$$;" terminator`);
    found = { file, body: sql.slice(at, end) };
  }
  return found;
}
