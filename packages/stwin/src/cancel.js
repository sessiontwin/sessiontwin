// Stopping a mission that is already running.
//
// `Supervisor.stop()` existed and killed the current child, and `morning`
// carries an `AbortController` — both are IN-PROCESS signals. Neither is
// reachable from the machine the operator is actually sitting at, which is the
// whole point of driving a tool remotely: the thing that needs to stop the
// mission is by construction not the process running it.
//
// So cancellation is a FILE in the mission home, and the supervisor's existing
// watch loop reads it. No daemon, no port, no second heartbeat to keep in sync
// with the truth — the same argument `supervise.js` makes for "progress is
// ledger movement".
//
// THE DIRECTION OF THE MISTAKE (rule 13). A cancel file that exists but cannot
// be parsed is still a cancel. Reading is not the check — PRESENCE is the check,
// and the contents only supply the reason. The alternative direction is a
// supervisor that keeps a runaway mission alive because it could not read the
// note asking it to stop, which is a gate that silently passes.

import { writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
// One durable whole-file write for the entire runtime — see src/atomic.js
// for what a bare temp-then-rename does not survive.
import { writeFileAtomicSync } from "./atomic.js";



export const CANCEL_FILE = "cancel.json";

function cancelPath(repo) { return join(repo, ".stwin", CANCEL_FILE); }

/**
 * Ask the mission in `repo` to stop.
 *
 * Idempotent, and deliberately does NOT append to the ledger: the process that
 * types `stwin cancel` does not hold the mission's lease, and a writer without
 * the current fencing token is refused by the log (that is the mechanism
 * working, not a bug to route around). The supervisor — which does hold the
 * lease — is what records the cancellation as an event.
 */
export function requestCancel(repo, { reason = "operator asked", by = "operator" } = {}) {
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const body = { at: new Date().toISOString(), reason: String(reason), by: String(by) };
  writeFileAtomicSync(cancelPath(repo), JSON.stringify(body, null, 2) + "\n");
  return body;
}

/**
 * Has a stop been asked for?
 *
 * @returns {{requested: boolean, reason: string, at: string|null, by: string|null}}
 */
export function cancelRequested(repo) {
  const path = cancelPath(repo);
  if (!existsSync(path)) return { requested: false, reason: "", at: null, by: null };
  try {
    const o = JSON.parse(readFileSync(path, "utf8"));
    return {
      requested: true,
      reason: typeof o?.reason === "string" && o.reason ? o.reason : "operator asked",
      at: typeof o?.at === "string" ? o.at : null,
      by: typeof o?.by === "string" ? o.by : null,
    };
  } catch {
    // Unreadable, truncated, half-written, or not JSON at all. The file is
    // there, so the answer is yes. See the note at the top of this file: the
    // only unsafe direction here is refusing to stop.
    return { requested: true, reason: "cancel requested (unreadable cancel.json)", at: null, by: null };
  }
}

/** Remove a stale request, so the next `stwin run` is not cancelled at birth. */
export function clearCancel(repo) {
  try { rmSync(cancelPath(repo), { force: true }); } catch { /* nothing to clear */ }
}
