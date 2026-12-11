/**
 * Same fork as base44/shared/brain-judgment.js resolveHireFirstWork.
 * No planner. Worker online → enqueue. Unlinked / offline → connections.
 */

export function resolveHireFirstWork({
  executorUri = null,
  cloudDispatched = false,
  connectionHealth = null,
}: {
  executorUri?: string | null;
  cloudDispatched?: boolean;
  connectionHealth?: { workspace?: { cli_linked?: boolean; worker_online?: boolean } } | null;
} = {}): { action: "enqueue" | "connections" | "none"; reason: string } {
  const exec = String(executorUri || "");
  const wantsMachine = exec.startsWith("cli://") || !cloudDispatched;
  if (!wantsMachine) {
    return { action: "none", reason: "cloud_dispatched" };
  }
  const w = connectionHealth?.workspace || null;
  if (!w?.cli_linked) {
    return { action: "connections", reason: "cli_unlinked" };
  }
  if (!w?.worker_online) {
    return { action: "connections", reason: "worker_offline" };
  }
  return { action: "enqueue", reason: "worker_online" };
}

export function wantsHireFirstWork(body: Record<string, unknown>, firstGoal: string): boolean {
  const explicit = Boolean(body.enqueue_first_work || body.start_first_work);
  const autoOff = body.auto_dispatch === false
    || body.auto_dispatch === "false"
    || body.auto_dispatch === 0
    || body.auto_dispatch === "no";
  return explicit || (!autoOff && Boolean(firstGoal));
}
