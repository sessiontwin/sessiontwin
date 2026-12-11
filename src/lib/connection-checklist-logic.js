const STEPS = [
  {
    id: "cli",
    done: (w) => w.cli_linked,
    required: true,
  },
  {
    id: "watch",
    done: (w) => w.worker_online,
    required: true,
    after: (w) => w.cli_linked,
  },
  {
    id: "github",
    done: (w) => w.github_connected,
    required: false,
  },
  {
    id: "gmail",
    done: (w) => w.gmail_connected,
    required: false,
  },
  {
    id: "machine_tools",
    done: (w) => w.any_machine_tool_connected,
    required: false,
    after: (w) => w.cli_linked,
  },
  {
    id: "repos",
    done: (w) => w.repos_registered > 0,
    required: false,
    after: (w) => w.github_connected,
  },
];

/** Incomplete until CLI is linked AND the worker is on shift (when linked). */
export function isConnectionSetupIncomplete(health) {
  const w = health?.workspace;
  if (!w) return true;
  if (!w.cli_linked) return true;
  return !w.worker_online;
}

export function connectionProgress(health) {
  const w = health?.workspace;
  if (!w) return { done: 0, total: 3 };
  const visible = STEPS.filter((s) => !s.after || s.after(w));
  const done = visible.filter((s) => s.done(w)).length;
  return { done, total: visible.length };
}

export function isConnectionFullyComplete(health) {
  const w = health?.workspace;
  if (!w || !w.cli_linked || !w.worker_online) return false;
  const visible = STEPS.filter((s) => !s.after || s.after(w));
  return visible.every((s) => s.done(w));
}
