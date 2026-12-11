/**
 * THE WORKER PULSE — is anything working for this company right now, and how
 * long will its credential last. A PRIVATE read: `workspace` action
 * `worker_pulse`, the owner's browser session only, their own company only.
 *
 * WHY NOT /health. `health/index.ts` has no auth and answers anyone; its
 * header (audit F117) is the rule that a liveness answer is not a diagnostic
 * channel. A count of a company's machines, or when its credential expires, is
 * exactly the reconnaissance that rule keeps off a public door. So these facts
 * live here, behind the owner gate, and /health stays as it is.
 *
 * WHAT A "WORKER" IS, ON THIS PLANE. Not a process the plane can see: the
 * only trace a worker leaves is `environments.last_seen_at`, refreshed by
 * `report` (`upsertEnvironment`) each time a linked machine polls. One row is
 * one machine watching one repository (`<host>:<owner/repo>`), so two `morning
 * watch` processes on one Mac are two rows. "Live" is the same window
 * `connection_health` calls online (`ENV_ONLINE_MS`, imported, not copied).
 * Archived machines are excluded by the read, as they are everywhere else.
 *
 * WHAT THE PLANE KNOWS ABOUT EXPIRY, AND WHAT IT DOES NOT.
 *   · The linked Mac's CLI token (`workspaces.cli_token_hash`) has NO expiry
 *     column. It lasts until it is revoked. Reported as `expires_at: null`
 *     with that reason — never as a date, and never as "does not expire" in a
 *     sentence that would read as a promise.
 *   · Service tokens (`service_tokens.expires_at`) do carry one. The clock's
 *     own ten-minute tokens (`stsa_clock_`, minted by the plane for its tick,
 *     20260924100000) are excluded by the read: they are not a worker's
 *     credential, and one expiring every ten minutes is the design, not news.
 *
 * Pure: no client, no clock of its own — `nowMs` is handed in, so a test holds
 * every branch without a database.
 */
import { ENV_ONLINE_MS } from "./connection-health-edge.ts";
import { HOSTED_WORKER_PURPOSE } from "./hosted-worker-token.ts";

const HOSTED = "hosted";

/** The most environments one pulse reads; the read asks for one more. */
export const WORKER_PULSE_ENV_CAP = 50;
/** The most service tokens one pulse reads; the read asks for one more. */
export const WORKER_PULSE_TOKEN_CAP = 20;
/** The plane's own clock tokens — excluded from a worker's credentials. */
export const CLOCK_TOKEN_PREFIX = "stsa_clock_";

export type PulseEnv = { last_seen_at?: unknown; archived_at?: unknown; hosting?: unknown };
export type PulseToken = { token_prefix?: unknown; expires_at?: unknown; created_at?: unknown; purpose?: unknown };

function parseMs(v: unknown): number | null {
  if (v == null || v === "") return null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

export function workerPulse(input: {
  /** Unarchived environments, newest `last_seen_at` first, read cap + 1. */
  environments: PulseEnv[];
  /** Non-clock service tokens, read cap + 1. */
  serviceTokens: PulseToken[];
  /** Whether the workspace row holds a CLI token digest right now. */
  cliLinked: boolean;
  nowMs: number;
}) {
  const nowMs = input.nowMs;
  const envRead = Array.isArray(input.environments) ? input.environments : [];
  const envTruncated = envRead.length > WORKER_PULSE_ENV_CAP;
  const envs = envRead.slice(0, WORKER_PULSE_ENV_CAP).filter((e) => !e?.archived_at);

  let newest: number | null = null;
  let live = 0;
  let liveHosted = 0;
  /* HOSTED is the column `report` writes from the credential that polled
   * (`environments.hosting`, _shared/hosted-worker-token.ts) — never a field
   * a worker sent. Exactly 'hosted'; a row read without the column is local. */
  const isHosted = (e: PulseEnv) => e?.hosting === HOSTED;
  for (const e of envs) {
    const t = parseMs(e?.last_seen_at);
    if (t == null) continue;
    if (newest == null || t > newest) newest = t;
    if (nowMs - t <= ENV_ONLINE_MS) {
      live += 1;
      if (isHosted(e)) liveHosted += 1;
    }
  }
  /* Newest first, so a cut read can only have hidden rows OLDER than the last
   * one read. If that last one was still live, some hidden ones may be too:
   * the count is a floor. If it was not, nothing hidden is live. */
  const lastRead = envRead.length ? parseMs(envRead[Math.min(envRead.length, WORKER_PULSE_ENV_CAP) - 1]?.last_seen_at) : null;
  const liveIsFloor = envTruncated && lastRead != null && nowMs - lastRead <= ENV_ONLINE_MS;

  const tokRead = Array.isArray(input.serviceTokens) ? input.serviceTokens : [];
  const tokTruncated = tokRead.length > WORKER_PULSE_TOKEN_CAP;
  const tokens = tokRead.slice(0, WORKER_PULSE_TOKEN_CAP)
    .filter((t) => !String(t?.token_prefix ?? "").startsWith(CLOCK_TOKEN_PREFIX))
    .map((t) => {
      const exp = parseMs(t?.expires_at);
      /* `purpose` rides only on a token minted FOR one (today: a hosted
       * worker). A purpose-less token keeps exactly the four fields it always
       * had — absent here means `service_tokens.purpose` is null. */
      const purpose = t?.purpose == null || t.purpose === "" ? null : String(t.purpose);
      return {
        prefix: t?.token_prefix ? String(t.token_prefix) : null,
        expires_at: exp == null ? null : new Date(exp).toISOString(),
        expired: exp != null && exp <= nowMs,
        expires_in_s: exp == null ? null : Math.floor((exp - nowMs) / 1000),
        ...(purpose ? { purpose } : {}),
      };
    });
  /* Hosted-worker credentials the user holds right now: read, unexpired. A floor
   * when the token read was cut (`service_tokens_truncated`). */
  const hostedTokens = tokens.filter((t) => t.purpose === HOSTED_WORKER_PURPOSE && !t.expired).length;
  const liveExpiries = tokens.filter((t) => t.expires_at && !t.expired).map((t) => t.expires_at as string).sort();
  const soonest = liveExpiries[0] ?? null;

  return {
    last_heartbeat_at: newest == null ? null : new Date(newest).toISOString(),
    last_heartbeat_age_s: newest == null ? null : Math.max(0, Math.floor((nowMs - newest) / 1000)),
    ...(newest == null ? { last_heartbeat_absent_because: "no_linked_machine_has_reported" } : {}),
    live_workers: live,
    live_workers_is_floor: liveIsFloor,
    /* Of `live_workers`, the ones whose last poll came under a hosted-worker
     * token. Same window, same read, same floor rule. */
    live_hosted_workers: liveHosted,
    hosted_machines_read: envs.filter(isHosted).length,
    live_window_s: Math.floor(ENV_ONLINE_MS / 1000),
    machines_read: envs.length,
    machines_truncated: envTruncated,
    credentials: {
      cli_token: {
        linked: Boolean(input.cliLinked),
        expires_at: null,
        expires_at_absent_because: input.cliLinked ? "cli_token_has_no_expiry_on_record" : "no_cli_token_linked",
      },
      service_tokens: tokens,
      service_tokens_truncated: tokTruncated,
      hosted_worker_tokens: hostedTokens,
      soonest_expires_at: soonest,
      soonest_expires_in_s: soonest == null ? null : Math.floor((Date.parse(soonest) - nowMs) / 1000),
      ...(soonest == null
        ? {
          soonest_absent_because: tokens.length === 0
            ? "no_service_token_on_record"
            : tokens.some((t) => t.expires_at == null) ? "no_unexpired_token_with_an_expiry" : "every_token_on_record_has_expired",
        }
        : {}),
    },
  };
}
