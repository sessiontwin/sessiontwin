/**
 * A claimed scan mission — the third arm of watch's dispatch fork.
 *
 * Stage 3 (2026-08-29). Mirrors fleet-claim's shape: `claimIsScan` decides the
 * branch, `runClaimedScan` owns the whole life of the claim and returns the
 * same `{ok, phase, error, mission_id}` contract `watchOnceLocked`
 * post-processes. A scan must NOT enter `runMission` — there is no participant,
 * no model, no brief. It is `git ls-files` + `git log`, folded by the pure
 * functions in scan-map.js, uploaded as scan_result, closed as completed.
 *
 * Every collaborator is injectable (the fleet-claim testing pattern): tests
 * hand in throwing scanners to prove refusal ordering without a repo.
 *
 * 2026-10-03 (criterion 3, P8 option b): a scan of a registered repository also
 * runs that repository's own check commands — only the ones its manifests name,
 * only through stwin's verify() — and uploads each one's exit code and a
 * bounded output tail beside the map. See lib/scan-opportunities.js. The map
 * itself is unchanged: still names and counts, no file opened for it.
 */
import { git as hardenedGit } from "./git.js";
import { buildCompanyMap } from "./scan-map.js";
import { cloudClaim, cloudClose, cloudScanResult, cloudSteps } from "./cloud.js";
import { isDefinitiveClaimLoss, saveCloudState } from "./run.js";
import { claimNamesRegisteredRepo, runOpportunities } from "./scan-opportunities.js";

/** Same wire discipline as claimIsFleet: `=== true`, never truthiness. */
export function claimIsScan(claimed) {
  const mission = claimed?.mission;
  return claimed?.scan === true
    || (typeof mission === "object" && mission !== null && mission.scan === true);
}

const GIT_TIMEOUT_MS = 60_000;

function git(repo, args) {
  return hardenedGit(repo, args, {
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
  });
}

/**
 * Tracked paths — names only; no file is ever opened. `-z` with quotePath off:
 * by default git C-quotes every non-ASCII name (`"docs/\327\252…md"`), which
 * filed a Hebrew file under a bogus area named `"docs` (audit F83).
 */
export function readTrackedPaths(repo) {
  return git(repo, ["-c", "core.quotePath=false", "ls-files", "-z"]).split("\0").filter(Boolean);
}

/**
 * `git log --name-only` for the window, split per commit. Best effort: a repo
 * with unreadable history yields null, and the map says unmeasured, not idle.
 */
export function readCommitActivity(repo, windowDays = 90) {
  try {
    // Raw names, NUL-separated, for the same reason as readTrackedPaths.
    const out = git(repo, [
      "-c", "core.quotePath=false",
      "log", `--since=${windowDays}.days`, "--name-only", "-z", "--pretty=format:@@commit@@",
    ]);
    return out.split("@@commit@@")
      .map((chunk) => chunk.replace(/^\n/, "").split("\0").filter(Boolean))
      .filter((files) => files.length);
  } catch {
    return null;
  }
}

export function readContributorCount(repo, windowDays = 365) {
  try {
    const out = git(repo, ["log", `--since=${windowDays}.days`, "--format=%ae"]);
    return new Set(out.split("\n").map((l) => l.trim()).filter(Boolean)).size;
  } catch {
    return null;
  }
}

/**
 * The code graph, if the vendored stwin can produce one. Optional by design:
 * a missing graph is `graph: null` on the map, never a failed scan.
 */
export async function readGraphInfo(repo) {
  try {
    const { ensureGraph } = await import("stwin/graph");
    const built = await ensureGraph(repo);
    if (!built?.ok) return null;
    return { digest: built.digest || null, node_count: built.nodeCount ?? null, builder: built.builder || null };
  } catch {
    return null;
  }
}

/**
 * Run one claimed scan to a definite outcome.
 *
 * @param {{
 *   repo: string,
 *   claimed: { mission_id: string, claim_token: string },
 *   readPaths?: (repo: string) => string[],
 *   readActivity?: (repo: string) => string[][] | null,
 *   readContributors?: (repo: string) => number | null,
 *   readGraph?: (repo: string) => Promise<object | null>,
 *   readOpportunities?: typeof runOpportunities,
 *   renewLease?: typeof cloudClaim,
 *   pushSteps?: typeof cloudSteps,
 *   uploadMap?: typeof cloudScanResult,
 *   close?: typeof cloudClose,
 *   nowIso?: () => string,
 * }} opts
 * @returns {Promise<{ok: boolean, phase: string, mission_id: string|null, error?: string}>}
 */
export async function runClaimedScan({
  repo,
  claimed,
  readPaths = readTrackedPaths,
  readActivity = readCommitActivity,
  readContributors = readContributorCount,
  readGraph = readGraphInfo,
  readOpportunities = runOpportunities,
  renewLease = cloudClaim,
  pushSteps = cloudSteps,
  uploadMap = cloudScanResult,
  close = cloudClose,
  saveState = saveCloudState,
  nowIso = () => new Date().toISOString(),
} = {}) {
  const missionId = claimed?.mission_id ? String(claimed.mission_id) : null;
  const claimToken = claimed?.claim_token ? String(claimed.claim_token) : "";
  /* Review finding (2026-08-29): every other arm persists `closed` into the
   * local claim state after the cloud close — this one did not, so a finished
   * scan left `claimed: true, closed: false` on disk: the next watch tick
   * took the resume path, re-claimed a terminal mission, and burned a cycle
   * abandoning it. The header said "mirrors fleet-claim's shape"; this is the
   * part it had not mirrored. */
  /* A close that did not land keeps what its retry needs: the claim token
   * (without it the retry can only 403) and the close itself, because a scan
   * has no ledger to regrade — `flushPendingCloud` re-sends exactly this body
   * (audit F72). `{ok:false}` without a throw is a close that did not land. */
  const persistClose = (closed, status, summary = "") => {
    const landed = Boolean(closed) && closed.ok !== false && !closed.error;
    try {
      saveState(repo, {
        mission_id: missionId,
        goal: claimed?.goal || "repo scan",
        executor: "cli://scan",
        scan: true,
        closed: landed,
        ...(landed
          ? { status, closed_at: nowIso() }
          : {
            claim_token: claimToken,
            pending_close: { mission_id: missionId, status, summary },
            pending_error: `scan close failed${closed?.error ? `: ${closed.error}` : ""}`,
            pending_phase: "close",
            updated_at: nowIso(),
          }),
      });
    } catch { /* local state is best-effort; the cloud row is the record */ }
  };
  if (!missionId || !claimToken) {
    return { ok: false, phase: "scan-claim", mission_id: missionId, error: "scan claim carries no mission_id/claim_token" };
  }
  if (!repo) {
    return { ok: false, phase: "scan-claim", mission_id: missionId, error: "scan claim without a repo" };
  }

  // ── gather (local, read-only, no file contents) ───────────────────────────
  let paths;
  try {
    paths = readPaths(repo);
  } catch (e) {
    const error = `git ls-files failed: ${e?.message || e}`;
    const summary = `Scan could not read the repo. ${error}`.slice(0, 4000);
    const closedFail = await close(missionId, { status: "failed", summary, claimToken })
      .catch(() => null);
    persistClose(closedFail, "failed", summary);
    return { ok: false, phase: "scan-read", mission_id: missionId, error };
  }
  if (!paths.length) {
    const error = "repository tracks zero files — nothing to map";
    const closedRefuse = await close(missionId, { status: "refused", summary: error, claimToken }).catch(() => null);
    persistClose(closedRefuse, "refused", error);
    return { ok: false, phase: "scan-read", mission_id: missionId, error };
  }

  const commitsFiles = readActivity(repo);
  const contributors = readContributors(repo);
  const graph = await readGraph(repo);

  const map = buildCompanyMap({
    // The claim's owner/name only — the local filesystem path must not ride
    // up inside the map (review finding 2026-08-29).
    repo: String(claimed?.repo || ""),
    paths,
    commitsFiles,
    contributors,
    graph,
    scannedAtIso: nowIso(),
  });

  // ── observe: the repository's own check commands (criterion 3, P8 option b) ─
  /* Only for a claim that names the registered owner/name it was enqueued for
   * — a scan mission exists only for a repository row of their workspace — and
   * only through lib/scan-opportunities.js, which runs each command under
   * stwin's verify() on a clean checkout. The lease is renewed before each
   * command, because a scan that now runs a suite can outlive the claim TTL. */
  let observed = null;
  if (claimNamesRegisteredRepo(claimed)) {
    const renew = async () => {
      const r = await renewLease({ missionId, repo: String(claimed.repo), claimToken });
      return { lost: isDefinitiveClaimLoss(r) };
    };
    observed = await readOpportunities(repo, { renew })
      .catch((e) => ({ rows: [], unobserved: [], commit_sha: null, stopped: `the commands could not be run: ${e?.message || e}` }));
  }
  const opportunities = observed ? observed.rows : null;

  // ── report: one honest step, then the artifact, then the close ────────────
  const steps = [{
    kind: "note",
    title: `Repo scanned — ${map.totals.files} files, ${map.totals.areas} areas`,
    detail: graph
      ? `graph ${graph.builder || "?"} · ${graph.node_count ?? "?"} nodes`
      : "graph: not built (optional)",
    payload: { areas: map.totals.areas, files: map.totals.files, graph_digest: graph?.digest || null },
  }];
  if (observed) {
    const ran = observed.rows.length;
    const tried = ran + observed.unobserved.length;
    steps.push({
      kind: "note",
      title: `Repo commands observed — ${ran} of ${tried} ran to an exit code`,
      detail: [
        ...observed.rows.map((r) => `${r.command} (${r.manifest}) exited ${r.exit_code}`),
        ...observed.unobserved.map((u) => `${u.command}: not observed — ${u.reason}`),
        ...(observed.stopped ? [observed.stopped] : []),
      ].join("\n").slice(0, 1500) || "the repository's manifests name no test, build, lint, typecheck or check command",
    });
  }
  await pushSteps(missionId, steps, { claimToken }).catch(() => null);

  const uploaded = await uploadMap(missionId, { map, claimToken, ...(opportunities ? { opportunities } : {}) })
    .catch((e) => ({ error: String(e?.message || e) }));
  if (uploaded?.error) {
    const error = `map upload refused: ${uploaded.error}`;
    const closedUpload = await close(missionId, { status: "failed", summary: error.slice(0, 4000), claimToken }).catch(() => null);
    persistClose(closedUpload, "failed", error.slice(0, 4000));
    return { ok: false, phase: "scan-upload", mission_id: missionId, error };
  }

  const summary = `Company map v1 uploaded — ${map.totals.files} files in ${map.totals.areas} areas.`
    + (opportunities ? ` ${opportunities.length} repository command(s) observed.` : "");
  const closed = await close(missionId, { status: "completed", summary, claimToken })
    .catch((e) => ({ error: String(e?.message || e) }));
  if (!closed || closed.error || closed.ok === false) {
    persistClose(closed || null, "completed", summary);
    return { ok: false, phase: "scan-close", mission_id: missionId, error: closed?.error || "scan close failed" };
  }
  persistClose(closed, "completed", summary);
  return { ok: true, phase: "scan", mission_id: missionId };
}
