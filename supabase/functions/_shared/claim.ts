/** Machine claim digests — matches base44/shared/machine-claim.js semantics */
/* The kind literals, from the leaf that owns them. Until 2026-08-30 this line
 * read `from "./repo-scan.ts"` and MACHINE_QUEUE_KIND was declared below by
 * hand; mission-kinds.ts imports nothing, so every kind-aware module can reach
 * every literal without a direction and without a cycle. `isClaimableScanMission`
 * still takes `isClaimableByMachine` as a PARAMETER rather than importing it —
 * that injection is pinned by
 * a-company-map-carries-paths-and-counts-never-code.test.mjs and must stay. */
import { MACHINE_QUEUE_KIND, SCAN_QUEUE_KIND } from "./mission-kinds.ts";

export const MACHINE_CLAIM_TTL_MS = 15 * 60 * 1000;
export const MACHINE_CLAIM_TTL_SECONDS = 900;
/* A mission gets this many machine claims, ever — then it is done being retried.
 *
 * OBSERVED LIVE 2026-08-21: mission 6dbda619 was claimed 3 consecutive times by
 * the on-shift worker and abandoned on launch-cap each time. Nothing counted the
 * claims, so every lease expiry re-offered the same mission — claimable forever,
 * every 15 minutes, burning real model spend on work that could not finish. That
 * unbounded churn is why the worker had to be parked. Three is the observed
 * churn: the count at which "retry" stopped being recovery and became a loop.
 * The same number is enforced in SQL by `claim_mission_first`
 * (migrations/20260821170000_bounded_claims.sql) so two racing machines cannot
 * take a fourth lease between Edge checks. */
export const MACHINE_CLAIM_CAP = 3;
export const MACHINE_CLAIM_PREFIX = "morning:";
/* Re-exported, not re-declared: one literal, in mission-kinds.ts. Every caller
 * that imported it from here keeps working, which is why this is a re-export
 * and not a move. */
export { MACHINE_QUEUE_KIND };
export const CLAIM_DIGEST_PREFIX = "claimdig:";

/**
 * THE KINDS THE CLAIM CAP BINDS — one list, read by BOTH sides of the rule.
 *
 * `claim_mission_first`, as last defined by
 * 20260829180000_a_company_map_is_derived_on_her_machine_and_only_the_map_comes_up.sql,
 * grants a lease under:
 *
 *     and kind in ('machine_queue', 'fleet_queue', 'scan_queue')
 *     and (kind = 'fleet_queue' or claim_count < 3)
 *
 * So the cap binds machine_queue AND scan_queue, and exempts fleet_queue alone.
 *
 * That one rule has TWO sides in this plane — may this mission be CLAIMED, and
 * may it be FAILED — and until 2026-08-30 each side carried its own hand-written
 * copy of the kind. When scan_queue joined the cap, the claim side followed
 * (`isClaimableScanMission`, repo-scan.ts) and the failure side did not:
 * `claimCapFailureEligible` below and the terminal UPDATE in
 * `report/index.ts` `failClaimCapExhausted` both still read `machine_queue` by
 * hand. A scan claimed and abandoned three times was therefore claimable by
 * nobody (correctly capped) and failable by nothing — `running` for ever,
 * offered to no worker and never made terminal. That is exactly the deadlock
 * `a-capped-fleet-is-neither-claimable-nor-failable.test.mjs` documents, this
 * time on the kind a customer meets FIRST: the repo scan behind the work map.
 *
 * Both sides read this list now, so a fourth capped kind is one edit here and
 * cannot desynchronise them again. fleet_queue is absent DELIBERATELY and stays
 * absent: bounding fleets is fleet-streams.ts's open decision, the SQL exempts
 * them, and two tests pin that a capped fleet is not failure-eligible.
 */
export const CLAIM_CAP_KINDS = [MACHINE_QUEUE_KIND, SCAN_QUEUE_KIND];

/** Does the claim cap bind this kind? The one answer claim AND fail both ask. */
export function claimCapAppliesToKind(kind: unknown): boolean {
  return CLAIM_CAP_KINDS.includes(String(kind ?? ""));
}

export async function digestClaimToken(raw: string): Promise<string> {
  const data = new TextEncoder().encode(`sessiontwin-claim-v1:${String(raw || "")}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${CLAIM_DIGEST_PREFIX}${hex}`;
}

export function mintClaimToken(machineId = "machine"): string {
  const id = String(machineId || "machine").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 48) || "machine";
  const nonce = crypto.randomUUID();
  return `${MACHINE_CLAIM_PREFIX}${id}:${nonce}`;
}

export function leaseIsActive(
  mission: { lease_holder?: string | null; leased_at?: string | null },
  nowMs = Date.now(),
  ttlMs = MACHINE_CLAIM_TTL_MS,
): boolean {
  if (!mission?.lease_holder || !mission?.leased_at) return false;
  const leasedAtMs = new Date(mission.leased_at).getTime();
  if (!Number.isFinite(leasedAtMs)) return false;
  if (!Number.isFinite(nowMs) || !Number.isFinite(ttlMs)) return true;
  return nowMs < leasedAtMs + ttlMs;
}

/** At/over the cap the queue owes this mission a terminal status, not a lease. */
export function claimCapExhausted(mission: { claim_count?: number | null }): boolean {
  return Number(mission?.claim_count || 0) >= MACHINE_CLAIM_CAP;
}

/**
 * The honest reason a capped mission fails, stored where every mission failure
 * reason already lives: `missions.summary` (`close_mission` writes
 * `summary = coalesce(p_summary, summary, p_status)` — there is no separate
 * failure_reason column, and inventing one is not this change's job).
 */
export function claimCapFailureSummary(claimCount?: unknown): string {
  const n = Math.max(Number(claimCount) || 0, MACHINE_CLAIM_CAP);
  return `Failed at the claim cap — claimed and abandoned ${n} times (cap ${MACHINE_CLAIM_CAP}); ` +
    "a mission that cannot finish becomes terminal, not silently retried forever";
}

/**
 * May THIS worker, RIGHT NOW, transition a passed-over mission to failed?
 * True only for a mission of a CAPPED kind (CLAIM_CAP_KINDS — machine_queue and
 * scan_queue, never fleet_queue) that is still running, at/over the claim cap,
 * with no live lease — the current holder always gets to finish.
 * The DB-side UPDATE re-checks every condition in its WHERE, so two racing
 * workers both answering "yes" still produce exactly one transition.
 *
 * THE KIND QUESTION IS ASKED THROUGH `claimCapAppliesToKind`, NOT BY HAND. It
 * used to read `kind !== MACHINE_QUEUE_KIND` here while the claim side had
 * already learned about scan_queue, and the gap between the two had no exit:
 * capped, so no worker could take it; not machine_queue, so nothing could fail
 * it. See CLAIM_CAP_KINDS above.
 */
export function claimCapFailureEligible(
  mission: Record<string, unknown>,
  nowMs = Date.now(),
): boolean {
  if (!claimCapAppliesToKind(mission?.kind)) return false;
  if (mission?.status !== "running") return false;
  if (!claimCapExhausted(mission as { claim_count?: number })) return false;
  if (leaseIsActive(mission as { lease_holder?: string; leased_at?: string }, nowMs)) return false;
  return true;
}

/**
 * THE LEASE RULES, WITHOUT THE MACHINE_QUEUE CAP — source, kind, status, lease.
 *
 * Split out because `isClaimableFleetMission` (fleet-streams.ts) answers a fleet
 * by substituting `kind: MACHINE_QUEUE_KIND` and delegating here for exactly
 * these four questions — its docstring says so, listing "source, status, lease
 * freshness". When the claim cap was added to `isClaimableByMachine` on
 * 2026-08-21, fleets silently inherited it, and the SQL that grants the lease
 * says the opposite in the same breath:
 *
 *     and (kind <> 'machine_queue' or claim_count < 3)
 *
 * with the migration stating the exemption as a decision — "bounding it is that
 * seam's decision to make, not a default inherited from this one". A capped
 * fleet was therefore claimable by nobody (this file refused it) and failable by
 * nothing (`claimCapFailureEligible` refuses a kind the cap does not bind — read
 * from CLAIM_CAP_KINDS since 2026-08-30, and it has never listed fleet_queue),
 * so it sat `running` for ever, offered to no worker and never made terminal.
 *
 * One set of lease rules, and the cap applied by the predicate whose migration
 * introduced it.
 */
export function leaseRulesAllowClaim(
  mission: Record<string, unknown>,
  nowMs = Date.now(),
): boolean {
  if (mission?.source !== "cli") return false;
  if (mission?.kind !== MACHINE_QUEUE_KIND) return false;
  if (mission?.status !== "running") return false;
  if (leaseIsActive(mission as { lease_holder?: string; leased_at?: string }, nowMs)) return false;
  return true;
}

export function isClaimableByMachine(
  mission: Record<string, unknown>,
  nowMs = Date.now(),
): boolean {
  if (!leaseRulesAllowClaim(mission, nowMs)) return false;
  /* Bounded claims: an abandoned mission is not re-claimable forever (3x churn
   * observed live on 6dbda619 — see MACHINE_CLAIM_CAP above). The cap is asked
   * through the SAME list the failure path asks (CLAIM_CAP_KINDS), so the two
   * sides of one rule cannot drift: the SQL exempts fleet_queue and so does
   * this. `isClaimableScanMission` reaches this line with kind substituted to
   * machine_queue, which is in the list — a scan is capped, and now failable. */
  if (claimCapAppliesToKind(mission?.kind) && claimCapExhausted(mission as { claim_count?: number })) {
    return false;
  }
  return true;
}

/** Same rules as base44/shared/machine-claim.js `normalizeRepoId`. */
export function normalizeRepoId(repo: unknown): string {
  const raw = String(repo || "").trim().toLowerCase().replace(/\.git$/, "");
  if (!raw) return "";
  const host = raw.match(
    /^(?:https?:\/\/)?(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org)[/:]([^/]+)\/([^/]+)$/i,
  );
  if (host) return `${host[1]}/${host[2]}`;
  const parts = raw.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (parts.length === 2) return `${parts[0]}/${parts[1]}`;
  if (parts.length === 1) return parts[0];
  return parts.join("/");
}

/**
 * An ILIKE pattern that every mission repo `repoMatchesMission` would accept for
 * this machine repo matches — a SUPERSET, never the match itself.
 *
 * The queue reads (`report` pending and the claim queue pick) are capped, so
 * another repository's queued work could fill the window and hide this
 * worker's mission. The database cannot run `normalizeRepoId`, but every
 * segment of a normalized id is a substring of the raw value, in order, up to
 * case — so `%seg1%seg2%` cannot exclude a row that matches. Rows it lets
 * through that do not match are still sorted by `repoMatchesMission` in code.
 * LIKE metacharacters in a segment become `_` (one character), which keeps the
 * superset. Null when there is no repo to match: nothing can match it.
 */
export function repoPrefilterPattern(machineRepo: unknown): string | null {
  const id = normalizeRepoId(machineRepo);
  if (!id) return null;
  return `%${id.split("/").map((seg) => seg.replace(/[%_\\*]/g, "_")).join("%")}%`;
}

export function repoMatchesMission(missionRepo: unknown, machineRepo: unknown): boolean {
  const want = normalizeRepoId(missionRepo);
  if (!want) return false;
  const have = normalizeRepoId(machineRepo);
  if (!have) return false;
  return want === have;
}

export function environmentClaimAllowed(
  mission: { environment_id?: string | null },
  claimingEnvironmentId: string | null,
): { ok: boolean; error?: string } {
  if (!mission?.environment_id) return { ok: true };
  if (!claimingEnvironmentId) {
    return { ok: false, error: "mission is pinned to an environment — worker must identify itself" };
  }
  if (String(mission.environment_id) !== String(claimingEnvironmentId)) {
    return { ok: false, error: "executor environment mismatch — this mission is assigned to another worker" };
  }
  return { ok: true };
}

export function executorClaimAllowed(
  mission: { executor?: string | null },
  workerTools: string[] | null,
): { ok: boolean; error?: string } {
  const need = String(mission?.executor || "");
  if (!need.startsWith("cli://")) return { ok: true };
  if (!Array.isArray(workerTools) || workerTools.length === 0) {
    return { ok: false, error: `worker must declare its tools to claim a CLI mission — this one needs ${need}` };
  }
  if (!workerTools.some((t) => String(t) === need)) {
    return { ok: false, error: `executor mismatch — mission needs ${need}; worker tools: ${workerTools.join(", ")}` };
  }
  return { ok: true };
}

/**
 * Split a worker's visible queue into THREE groups, every row in exactly one.
 *
 *   matched          claimable by this worker — the rule `pending` always used
 *   repoMismatched   registered to a different repository
 *   unclaimableHere  this repository, but pinned to another worker's
 *                    environment or needing a `cli://` tool this worker did not
 *                    declare — with the refusal the claim seam would give
 *
 * The third group used to be dropped from both of the others, so a worker's
 * poll read `count: 0, repo_mismatched_count: 0` — the reply for an empty
 * queue — while a mission for its own repository waited on it indefinitely.
 * See supabase/test/a-mission-this-worker-cannot-claim-is-named-to-it.test.mjs.
 */
export function partitionPendingQueue<M extends Record<string, unknown>>(
  queue: M[],
  { machineRepo, environmentId, workerTools }: {
    machineRepo: string | null;
    environmentId: string | null;
    workerTools: string[] | null;
  },
): { matched: M[]; repoMismatched: M[]; unclaimableHere: { mission: M; reason: string }[] } {
  const matched: M[] = [];
  const repoMismatched: M[] = [];
  const unclaimableHere: { mission: M; reason: string }[] = [];
  for (const m of queue) {
    if (!repoMatchesMission(m.repo, machineRepo)) {
      repoMismatched.push(m);
      continue;
    }
    const env = environmentClaimAllowed(m as { environment_id?: string | null }, environmentId);
    if (!env.ok) {
      unclaimableHere.push({ mission: m, reason: env.error || "environment refused" });
      continue;
    }
    const exe = executorClaimAllowed(m as { executor?: string | null }, workerTools);
    if (!exe.ok) {
      unclaimableHere.push({ mission: m, reason: exe.error || "executor refused" });
      continue;
    }
    matched.push(m);
  }
  return { matched, repoMismatched, unclaimableHere };
}

export async function claimTokenMatchesStored(stored: string | null | undefined, claimToken: string): Promise<boolean> {
  if (!claimToken || !stored) return false;
  if (!String(stored).startsWith(CLAIM_DIGEST_PREFIX)) return false;
  return (await digestClaimToken(claimToken)) === stored;
}

/** Public mission shape — never include lease_holder */
export function publicMission(m: Record<string, unknown>) {
  const {
    lease_holder: _lh,
    ...rest
  } = m;
  return rest;
}
