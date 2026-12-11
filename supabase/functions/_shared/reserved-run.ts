/**
 * ONE RUN RESERVED, AND HANDED BACK UNLESS A MISSION SPENT IT (register W2).
 *
 * `reserve_mission_run` spends one of their runs BEFORE a mission row exists —
 * it has to, so two starts cannot both take the last run of a free month. The
 * run is then either used (a mission row now stands for it) or handed back by
 * `release_mission_run`. Every door wrote that hand-back by hand, once per
 * failure branch, and two things were wrong with all of them:
 *
 *   · there was no `finally`. A throw anywhere between the reserve and the
 *     release — a bug in a builder, a helper that throws — skipped every hand
 *     release, and the run was kept for work that never started;
 *   · the release's answer was never read. A release that failed (a reset
 *     connection, a timeout) returned its error to nobody, so the run was
 *     kept and the log said nothing.
 *
 * `withReservedRun` owns the pair. It reserves, runs the door's body with a
 * `ReservedRun` handle, and in `finally` hands the run back UNLESS the body
 * called `run.spend()`. A door calls `spend()` the moment its mission row
 * exists — that run is used, and a throw after it must not refund a run a
 * live mission is holding. Every other exit — an idempotent answer that
 * found the mission already queued, a failed insert, a throw — hands it back
 * exactly once.
 *
 * A RELEASE THAT FAILED IS LOGGED, NEVER SWALLOWED, AND NEVER REPLACES THE
 * FAULT THAT CAUSED IT. `logInternalError` writes it (with the door's `where`)
 * to the function log. It is not re-thrown: the door has already decided its
 * answer, and turning an idempotent 200 into a 500 because the hand-back
 * failed would tell them the work was not queued when it was. A throw from the
 * release itself is caught for the same reason, so a body's own error still
 * reaches the caller.
 *
 * THE RESERVE'S TWO REFUSALS STAY TWO (audit F113). An ERROR from the reserve
 * is a server fault (`reserve_failed`, the door answers 503 or defers); an
 * answer without an id is the run cap (`capped`). A composite of nulls is an
 * object, so the cap is read by `?.id`, never by truthiness
 * (`a-row-of-nulls-is-not-a-yes`). The body runs in neither case, and nothing
 * is released, because nothing was reserved.
 *
 * WHAT THIS DOES NOT DO. It cannot run a loop's `continue` — a body is a
 * function — so a door whose reserve sits inside a loop converts only by
 * returning a verdict the loop acts on. It does not survive the isolate
 * being killed mid-body (a wall-clock limit): `finally` does not run then,
 * and no code in this function can.
 */
import { logInternalError } from "./client-error.ts";

/** The one method this module calls on the service-role client. */
export type RunReserveClient = {
  // deno-lint-ignore no-explicit-any
  rpc: (fn: string, params: Record<string, unknown>) => PromiseLike<{ data: any; error: unknown }>;
};

export type ReservedRun = {
  /** The workspace row `reserve_mission_run` answered — plan and usage after the reserve. */
  // deno-lint-ignore no-explicit-any
  readonly row: any;
  /** A mission row now stands for this run: keep it, do not hand it back. */
  spend(): void;
};

export type ReservedRunOutcome<T> =
  | { status: "ran"; value: T }
  | { status: "reserve_failed"; error: unknown }
  | { status: "capped" };

/**
 * Hand one reserved run back. Answers whether it came back; a failure is
 * written to the log with `where`, and never thrown.
 */
export async function releaseReservedRun(
  sr: RunReserveClient,
  workspaceId: string,
  where: string,
): Promise<boolean> {
  const at = `${where}.release_mission_run`;
  try {
    const { data: released, error: releaseErr } = await sr.rpc("release_mission_run", {
      p_workspace_id: workspaceId,
    });
    if (releaseErr || !released?.id) {
      logInternalError(
        at,
        releaseErr ?? new Error("release_mission_run changed no workspace row — the run was not handed back"),
      );
      return false;
    }
    return true;
  } catch (e) {
    logInternalError(at, e);
    return false;
  }
}

/**
 * Reserve one run for `workspaceId`, run `fn`, and hand the run back in
 * `finally` unless `fn` called `run.spend()`.
 *
 * @param where the door's name ("founder_instruct") — goes to the log only
 */
export async function withReservedRun<T>(
  sr: RunReserveClient,
  workspaceId: string,
  where: string,
  fn: (run: ReservedRun) => Promise<T>,
): Promise<ReservedRunOutcome<T>> {
  const { data: reserved, error: reserveErr } = await sr.rpc("reserve_mission_run", {
    p_workspace_id: workspaceId,
  });
  if (reserveErr) return { status: "reserve_failed", error: reserveErr };
  if (!reserved?.id) return { status: "capped" };

  let spent = false;
  const run: ReservedRun = {
    row: reserved,
    spend() { spent = true; },
  };
  try {
    return { status: "ran", value: await fn(run) };
  } finally {
    if (!spent) await releaseReservedRun(sr, workspaceId, where);
  }
}
