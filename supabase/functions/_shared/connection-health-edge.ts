/**
 * Founder-facing connection_health.workspace on the Supabase plane.
 * Same field names the React door reads (cli_linked, worker_online, …).
 * GitHub OAuth is not on this tip — github_connected stays false.
 *
 * WHY THIS FILE CARRIES QUEUE STATE (2026-08-26).
 *
 * `worker_online` answers "is a heartbeat arriving", and for five days that was
 * read as "the company is working". Measured on production: a `morning watch`
 * on `sessiontwin/sessiontwin` heartbeated every 15s while three missions sat
 * queued for `…/sessiontwin` and `…/sessiontwin-demo`. Its own log said
 * `nothing here will ever match` on every cycle. This surface answered
 * `worker_online: true`, `claude_code_connected: true`, `ready_for_cli: true`.
 *
 * Liveness is not capability. A worker is only useful for a mission whose repo
 * it actually watches, and `environments.machine_fingerprint` already records
 * that (`<host>:<owner/repo>`, written by `machineIdFor` in morning/lib/watch.js).
 * So the answer is derivable here with no worker change and no migration.
 *
 * The Base44 plane had half of this (`queue_waiting`, `worker_offline_with_work`)
 * and the port to Supabase dropped it. The offline case is restored below; the
 * ONLINE-but-unclaimable case is new, and it is the one that was actually hit.
 */

import { leaseIsActive, normalizeRepoId } from "./claim.ts";
import { FLEET_QUEUE_KIND, MACHINE_QUEUE_KIND, SCAN_QUEUE_KIND } from "./mission-kinds.ts";

/**
 * Every kind a linked machine claims off this queue — the lease set
 * `claim_mission_first` grants under. Counting machine_queue alone told an owner
 * who pressed Scan now with their Mac offline that nothing was waiting.
 */
const QUEUED_KINDS: unknown[] = [MACHINE_QUEUE_KIND, FLEET_QUEUE_KIND, SCAN_QUEUE_KIND];

export const ENV_ONLINE_MS = 2 * 60 * 1000;
export const ENV_STALE_MS = 15 * 60 * 1000;

export type HealthEnv = {
  last_seen_at?: unknown;
  tools?: unknown;
  label?: unknown;
  machine_fingerprint?: unknown;
  /** 'hosted' | 'local' — written by `report` from the credential, never the body. */
  hosting?: unknown;
};

export type HealthMission = {
  kind?: unknown;
  status?: unknown;
  repo?: unknown;
  lease_holder?: string | null;
  leased_at?: string | null;
};

function envAgeMs(env: HealthEnv | null | undefined, nowMs: number): number | null {
  const raw = env?.last_seen_at;
  if (!raw) return null;
  const t = Date.parse(String(raw));
  if (!Number.isFinite(t)) return null;
  return Math.max(0, nowMs - t);
}

function toolsOf(env: HealthEnv): string[] {
  return Array.isArray(env?.tools) ? env.tools.map((t) => String(t || "").toLowerCase()) : [];
}

export function environmentPresence(
  env: HealthEnv | null | undefined,
  nowMs = Date.now(),
): { status: "unknown" | "online" | "stale" | "offline" } {
  const age = envAgeMs(env, nowMs);
  if (age == null) return { status: "unknown" };
  if (age <= ENV_ONLINE_MS) return { status: "online" };
  if (age <= ENV_STALE_MS) return { status: "stale" };
  return { status: "offline" };
}

export function claudeOnEnvironments(environments: HealthEnv[] = []): boolean {
  return (environments || []).some((e) => {
    const tools = toolsOf(e);
    return tools.some((t) => t === "claude-code" || t === "claude" || t.includes("claude-code"));
  });
}

/**
 * `<host>:<owner/repo>` — written by machineIdFor() in morning/lib/watch.js.
 * The host segment may itself contain dots but not colons, so split on the first.
 */
export function repoFromFingerprint(fingerprint: unknown): string {
  const raw = String(fingerprint || "").trim();
  const colon = raw.indexOf(":");
  if (colon < 0) return "";
  return normalizeRepoId(raw.slice(colon + 1));
}

/**
 * `machineIdFor` cuts the repo part of the fingerprint to this many characters
 * (`.slice(0, 40)` in morning/lib/watch.js). A watched id of exactly this length
 * may therefore be the head of a longer repo name — `acme-corporation/customer-portal-frontend`
 * is fingerprinted as `…/customer-portal-fronten` — and exact equality told an
 * owner with a correctly running `morning watch` that no worker could claim them
 * work, while the claim path (which is sent the full repo) matched.
 */
export const FINGERPRINT_REPO_CAP = 40;

/**
 * Does a repo read out of a fingerprint cover this mission repo. A watched id
 * shorter than the cap is the whole name and must match exactly; one at the cap
 * may have been cut, so it covers any repo it is a prefix of.
 */
export function watchedRepoCovers(watched: string, repo: string): boolean {
  if (!watched || !repo) return false;
  return watched === repo || (watched.length === FINGERPRINT_REPO_CAP && repo.startsWith(watched));
}

function isWatched(repo: string, watched_repos: string[]): boolean {
  return watched_repos.some((w) => watchedRepoCovers(w, repo));
}

/**
 * The most machine_queue rows `connection_health` reads. The read asks for one
 * more than this, so a cut read is known to be cut.
 */
export const HEALTH_MISSIONS_CAP = 200;

/**
 * What is queued, and can anything currently online actually claim it.
 *
 * Returns null counts when missions were not readable — an unread queue is
 * unknown, not empty, and callers must not raise a blocker on a guess.
 *
 * `truncated`: the read was cut, so every count is a floor ("at least"), and
 * an unclaimable count of 0 is unknown — the unwatched repo may be past the cut.
 */
export function machineQueueState(
  missions: HealthMission[] | null | undefined,
  environments: HealthEnv[] = [],
  nowMs = Date.now(),
  truncated = false,
) {
  const watched_repos = [
    ...new Set(
      (environments || [])
        .filter((e) => environmentPresence(e, nowMs).status === "online")
        .map((e) => repoFromFingerprint(e?.machine_fingerprint))
        .filter(Boolean),
    ),
  ];

  if (!Array.isArray(missions)) {
    return {
      queue_waiting: null,
      stuck_leases: null,
      unclaimable_waiting: null,
      watched_repos,
      waiting_repos: [] as string[],
      queue_truncated: false,
    };
  }

  let queue_waiting = 0;
  let stuck_leases = 0;
  let unclaimable_waiting = 0;
  const waiting_repos = new Set<string>();

  for (const m of missions) {
    if (!QUEUED_KINDS.includes(m?.kind) || m?.status !== "running") continue;
    if (leaseIsActive(m, nowMs)) continue;
    if (m.lease_holder) stuck_leases += 1;
    else queue_waiting += 1;

    const repo = normalizeRepoId(m?.repo);
    if (repo) waiting_repos.add(repo);
    // No repo on the mission means any watcher may take it; only a named repo
    // outside the watched set is provably unclaimable right now.
    if (repo && !isWatched(repo, watched_repos)) unclaimable_waiting += 1;
  }

  return {
    queue_waiting,
    stuck_leases,
    unclaimable_waiting: truncated && unclaimable_waiting === 0 ? null : unclaimable_waiting,
    watched_repos,
    waiting_repos: [...waiting_repos],
    queue_truncated: truncated,
  };
}

/**
 * Hard blockers — states that strand work silently if the door stays green.
 * Ported from base44/shared/connection-health.js, plus the online-but-blind case.
 */
export function integrationBlockingFailures({
  cli_linked = false,
  hosted_worker_linked = false,
  worker_online = false,
  queue_waiting = null,
  stuck_leases = null,
  unclaimable_waiting = null,
  watched_repos = [],
  waiting_repos = [],
  queue_truncated = false,
}: {
  cli_linked?: boolean;
  hosted_worker_linked?: boolean;
  worker_online?: boolean;
  queue_waiting?: number | null;
  stuck_leases?: number | null;
  unclaimable_waiting?: number | null;
  watched_repos?: string[];
  waiting_repos?: string[];
  queue_truncated?: boolean;
} = {}) {
  const blocking: Record<string, unknown>[] = [];
  /* A company is linked when SOME machine credential can claim its queue: the
   * Mac's CLI token, or an unexpired hosted-worker token (Company OS stage 2).
   * Telling a company whose hosted worker is claiming work that "No CLI token"
   * strands it would send them to link a Mac the user does not need. The message is
   * unchanged — it is still true of the case it is now raised in. */
  if (!cli_linked && !hosted_worker_linked) {
    blocking.push({
      id: "cli_unlinked",
      message: "No CLI token — machine_queue missions cannot be claimed.",
    });
    return blocking;
  }

  const waiting = (queue_waiting ?? 0) + (stuck_leases ?? 0);
  const counted = queue_waiting != null && stuck_leases != null;
  // A cut read counted a floor, not the queue.
  const atLeast = queue_truncated ? "at least " : "";

  if (!worker_online && counted && waiting > 0) {
    blocking.push({
      id: "worker_offline_with_work",
      message:
        `Worker offline while ${atLeast}${waiting} machine mission(s) wait — Start will not run until morning watch is online.`,
      queue_waiting,
      stuck_leases,
    });
  } else if (worker_online && unclaimable_waiting != null && unclaimable_waiting > 0) {
    const unwatched = waiting_repos.filter((r) => !isWatched(r, watched_repos));
    blocking.push({
      id: "worker_online_with_unclaimable_work",
      message:
        `Worker online but watching ${watched_repos.length ? watched_repos.join(", ") : "no repo"} — `
        + `${atLeast}${unclaimable_waiting} mission(s) wait on ${unwatched.join(", ") || "another repo"} `
        + "and no worker can claim them. Run `morning watch` in that repo.",
      unclaimable_waiting,
      watched_repos,
      unwatched_repos: unwatched,
    });
  }
  return blocking;
}

/**
 * @param ws live workspaces row (may include cli_token_hash)
 * @param environments heartbeat rows
 * @param repoCount active registered repositories
 * @param missions recent missions, or null when unreadable
 */
export function buildSupabaseWorkspaceHealth(
  ws: Record<string, unknown> | null | undefined,
  environments: HealthEnv[] = [],
  repoCount = 0,
  nowMs = Date.now(),
  opts: {
    includePrefix?: boolean;
    missions?: HealthMission[] | null;
    missionsTruncated?: boolean;
    /** An unexpired `purpose = 'hosted_worker'` service token exists — read by the caller. */
    hostedWorkerLinked?: boolean;
  } = {},
) {
  /* `cli_linked` keeps meaning the Mac's CLI token and nothing else. */
  const cli_linked = Boolean(ws?.cli_token_hash);
  const hosted_worker_linked = Boolean(opts.hostedWorkerLinked);
  const presence = (environments || []).map((e) => ({
    env: e,
    ...environmentPresence(e, nowMs),
  }));
  const onlineEnv = presence.find((e) => e.status === "online");
  const staleEnv = presence.find((e) => e.status === "stale");
  const worker_online = Boolean(onlineEnv);
  const worker_stale = !worker_online && Boolean(staleEnv);
  const repos_registered = Number(repoCount) || 0;
  const claude_code_connected = claudeOnEnvironments(environments);

  const queue = machineQueueState(
    opts.missions === undefined ? null : opts.missions,
    environments,
    nowMs,
    Boolean(opts.missionsTruncated),
  );
  const counted = queue.queue_waiting != null && queue.stuck_leases != null;
  const waiting = (queue.queue_waiting ?? 0) + (queue.stuck_leases ?? 0);
  const hosted_workers_online = presence
    .filter((e) => e.status === "online" && e.env?.hosting === "hosted").length;
  const blocking_failures = integrationBlockingFailures({
    cli_linked,
    hosted_worker_linked,
    worker_online,
    ...queue,
  });

  return {
    cli_linked,
    // Prefix is a credential hint — only the owner session may see it.
    cli_token_prefix: opts.includePrefix && ws?.cli_token_prefix
      ? String(ws.cli_token_prefix)
      : null,
    github_connected: false,
    github_login: null,
    gmail_connected: false,
    repos_registered,
    ready_for_cli: cli_linked,
    ready_for_git_routing: repos_registered > 0,
    ready_for_email_agent: false,
    worker_online,
    worker_stale,
    hosted_worker_linked,
    hosted_workers_online,
    worker_last_seen_at: (onlineEnv || staleEnv)?.env?.last_seen_at || null,
    claude_code_connected,
    any_machine_tool_connected: claude_code_connected,

    // Liveness and capability are separate answers. A heartbeat says a worker
    // exists; watched_repos says what it can actually take off the queue.
    queue_waiting: queue.queue_waiting,
    stuck_leases: queue.stuck_leases,
    unclaimable_waiting: queue.unclaimable_waiting,
    watched_repos: queue.watched_repos,
    queue_truncated: queue.queue_truncated,
    work_waiting: counted ? waiting > 0 : null,
    // An unclaimable count the cut read could not settle leaves this unknown.
    work_claimable: counted && !(queue.queue_truncated && queue.unclaimable_waiting == null)
      ? waiting === 0 || (worker_online && (queue.unclaimable_waiting ?? 0) < waiting)
      : null,
    blocking_failures,
  };
}

export function machineToolsFromEnvironments(environments: HealthEnv[] = []) {
  const connected = claudeOnEnvironments(environments);
  const env = (environments || [])[0];
  return [
    {
      id: "claude-code",
      label: "Claude Code",
      connected,
      environment_label: env?.label ? String(env.label) : null,
    },
  ];
}
