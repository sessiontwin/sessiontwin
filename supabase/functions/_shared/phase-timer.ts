/**
 * Where one request spent its time, phase by phase, as one JSON line.
 *
 * ── WHY (LOG-1, 2026-09-30) ─────────────────────────────────────────────
 * The request line (`_shared/log.ts`) says how long a handler took and
 * nothing about where. Measured on the live plane over 48h: 4 of 553
 * `advance` ticks took 8.2 s, 15.9 s, 19.2 s and 24.8 s against a p50 of
 * about 1.2 s, while every other action stayed under 2.3 s. The one slow
 * tick that could be traced (2026-09-29 19:10Z) spent ~50–160 ms of
 * database time per PostgREST call but ~0.7–1.0 s between consecutive
 * calls, across ~23 calls made one after another. Which phase carries the
 * serial calls was NOT_MEASURED; this line measures it on every tick, so the
 * next slow one names itself instead of needing a trace reconstruction.
 *
 * ── WHAT A LINE CARRIES, AND WHAT IT NEVER MAY ──────────────────────────
 * The same rule as the request line: ids and numbers only. No body, no
 * error text, no email, no token.
 *
 *   fn            which function
 *   timing        which action was timed ("advance")
 *   workspace_id  the workspace the handler resolved, or null
 *   ms            wall time from the timer's start to the line
 *   phases        { name: ms } in the order the phases closed
 */

export type PhaseTimer = {
  /** Close the phase running since the previous mark (or the start) under `name`.
   * A name marked twice accumulates, so a phase inside a loop is one number. */
  mark: (name: string) => void;
  /** The phases closed so far, in order, rounded to whole ms. */
  phases: () => Record<string, number>;
  /** Wall time since the timer started, whole ms. */
  elapsed: () => number;
};

export function phaseTimer(clock: () => number = () => performance.now()): PhaseTimer {
  const start = clock();
  let last = start;
  const acc = new Map<string, number>();
  return {
    mark(name: string) {
      const t = clock();
      const key = String(name || "unnamed");
      acc.set(key, (acc.get(key) ?? 0) + Math.max(0, t - last));
      last = t;
    },
    phases() {
      const out: Record<string, number> = {};
      for (const [k, v] of acc) out[k] = Math.round(v);
      return out;
    },
    elapsed() {
      return Math.round(Math.max(0, clock() - start));
    },
  };
}

export type PhaseLine = {
  fn: string;
  timing: string;
  workspace_id: string | null;
  ms: number;
  phases: Record<string, number>;
};

/** One line, written through `write` (console.log by default). Never throws. */
export function logPhases(
  fn: string,
  timing: string,
  workspaceId: string | null,
  timer: PhaseTimer,
  write: (line: string) => void = (line) => console.log(line),
): void {
  try {
    const line: PhaseLine = {
      fn: String(fn),
      timing: String(timing),
      workspace_id: workspaceId ? String(workspaceId) : null,
      ms: timer.elapsed(),
      phases: timer.phases(),
    };
    write(JSON.stringify(line));
  } catch {
    // Nothing: the answer to the caller does not depend on the log line.
  }
}
