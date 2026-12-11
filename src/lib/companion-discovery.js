/**
 * Phase 3 — companion /health is a proposal, not a connection.
 * PATH + git origin, plus the refusal the worker itself recorded
 * (`watch.last_failure`). Never scrape credentials.
 * Cursor.app / cursor-agent on PATH is never Connected.
 *
 * Base44 cutover step 2 (2026-08-30): repointed from
 * `base44/shared/machine-tools.js` to the sibling first-class `./machine-tools.js`
 * copy (landed cutover step 1) — this was the second of the two documented
 * two-copy drift risks (departments.js / machine-tools.js) and it is now closed
 * on this side.
 */

import {
  machineToolIsUngoverned,
  machineToolIsUnproven,
} from "./machine-tools.js";

const LABELS = {
  "claude-code": "Claude Code",
  cursor: "Cursor",
  codex: "Codex",
  gemini: "Gemini",
};

export function normalizeRepoIdentity(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s || s.startsWith("/") || s.includes("\\") || s.includes("..")) return "";
  const parts = s.split("/").filter(Boolean);
  if (parts.length !== 2) return "";
  if (parts.some((p) => p.includes("@"))) return "";
  return `${parts[0]}/${parts[1]}`;
}

export function matchGithubRepo(repos, identity) {
  const id = normalizeRepoIdentity(identity);
  if (!id) return null;
  // A 200 shaped wrong (`repos: {}` rather than `[]`) is a truthy non-array;
  // `repos || []` let it straight through to `.find`, which does not exist
  // on a plain object. Same defect class as `hiredEmployees`
  // (src/lib/honest-display.js) and `brainOptionsForObjective`
  // (src/lib/brain-judgment.js), same fix.
  return (Array.isArray(repos) ? repos : []).find(
    (r) => String(r.full_name || "").toLowerCase() === id,
  ) || null;
}

export function classifyCompanionTool(uri) {
  const raw = String(uri || "").trim();
  const id = raw.replace(/^cli:\/\//, "");
  const label = LABELS[id] || id || "Unknown";
  if (machineToolIsUnproven(id) || machineToolIsUnproven(raw)) {
    return {
      uri: raw,
      id,
      label,
      status: "blocked",
      pill: "Blocked",
      detail: "On PATH — Blocked until LIVE-PROVEN.",
    };
  }
  if (machineToolIsUngoverned(id) || machineToolIsUngoverned(raw)) {
    return {
      uri: raw,
      id,
      label,
      status: "ungoverned",
      pill: "Ungoverned",
      detail: "On PATH — ungoverned, not available.",
    };
  }
  if (id === "claude-code") {
    return {
      uri: raw,
      id,
      label,
      status: "ready",
      pill: "Ready",
      detail: "Ready on this machine",
    };
  }
  return {
    uri: raw,
    id,
    label,
    status: "proposal",
    pill: "Seen",
    detail: "Seen on PATH — not offered.",
  };
}

/* A sentence that came over loopback is the responder's, not the page's: one
 * line, bounded, so a squatter on the port cannot paint a page of its own. */
const RELAYED_MAX = 400;
function relayed(raw) {
  const s = String(raw ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > RELAYED_MAX ? `${s.slice(0, RELAYED_MAX - 1)}…` : s;
}

/* The executor a refusal names, read off the fields the record KEEPS.
 * `executorStartRefusal` (morning/lib/watch.js) builds `executor_probe`, but
 * `recordWatchFailure` (morning/lib/companion.js) persists only `at, ok,
 * phase, error, blocked, repo_mismatch` — so /health never carries it. The
 * same gate writes the URI into both sentences it does keep:
 * `blocked.why` = "Mission requires <uri>; <detail>" and
 * `error` = "<label> cannot start for <uri> (<stage>): …". Read raw, before
 * `relayed` bounds the sentence. "" = the record names no executor we can
 * read (UNKNOWN), never "Claude Code". */
const EXECUTOR_IN_WHY = /^\s*Mission requires ([a-z][a-z0-9+.-]*:\/\/[^\s;]+);/i;
const EXECUTOR_IN_ERROR = /\bcannot start for ([a-z][a-z0-9+.-]*:\/\/[^\s(]+) \(/i;
function refusedExecutor(record, blocked) {
  for (const [raw, re] of [[blocked.why, EXECUTOR_IN_WHY], [record.error, EXECUTOR_IN_ERROR]]) {
    const m = typeof raw === "string" ? raw.match(re) : null;
    if (m) return m[1].toLowerCase();
  }
  return "";
}

/**
 * The refusal the worker on this Mac recorded, as /health serves it.
 *
 * Shape (morning/lib/companion.js): `/health` → `watch: watchReport(repo)`,
 * whose `last_failure` is `readWatchFailure(repo)` — the record
 * `recordWatchFailure` wrote, `{ at, ok: false, phase, error, blocked?,
 * repo_mismatch? }`, or null. Nothing else the caller passed survives that
 * write. The executor gate (morning/lib/watch.js `executorStartRefusal`)
 * records `phase: "executor"`, an `error` naming the executor URI, and
 * `blocked: { missing, why, do }`, whose `why` names it too.
 *
 * §38: null means no failure is recorded on that Mac — not that the worker is
 * running or healthy. A record whose `ok` is not exactly false is not a
 * failure (the same filter `readWatchFailure` applies).
 *
 * @returns {null|{ phase: string, executor: string, label: string, missing: string, why: string, do: string, at: string }}
 */
export function watchRefusal(companion) {
  const f = companion?.watch?.last_failure;
  if (!f || typeof f !== "object" || f.ok !== false) return null;
  const blocked = f.blocked && typeof f.blocked === "object" ? f.blocked : {};
  const executor = relayed(refusedExecutor(f, blocked));
  const id = executor.replace(/^cli:\/\//, "");
  return {
    phase: relayed(f.phase) || "watch",
    executor,
    label: executor ? (LABELS[id] || id) : "",
    missing: relayed(blocked.missing),
    why: relayed(blocked.why || f.error) || "The worker on this machine recorded a refusal without a reason.",
    do: relayed(blocked.do),
    at: relayed(f.at),
  };
}

/** What an executor refusal says about Claude Code: "refused" (it names
 * Claude Code), "unknown" (it names no executor we can read), or "" (it is
 * not an executor refusal, or it names another executor). */
function claudeVerdict(refusal) {
  if (!refusal || refusal.phase !== "executor") return "";
  if (!refusal.executor) return "unknown";
  return refusal.executor === "cli://claude-code" ? "refused" : "";
}

/**
 * "Keep online" the founder asked for and the helper could not install.
 *
 * Field contract (companion lane): `/health` → `connect.launchd =
 * { ok: boolean, detail: string|null }`. Absent, null, or `ok !== false`
 * says nothing — only a measured failure is a sentence.
 */
export function keepOnlineFailure(companion) {
  const launchd = companion?.connect?.launchd;
  if (!launchd || typeof launchd !== "object" || launchd.ok !== false) return "";
  const detail = relayed(launchd.detail);
  return `Keep online was not set up: ${detail || "the helper did not say why."}`;
}

/**
 * @param {object|null} companion — GET /health body
 */
export function companionDiscovery(companion) {
  const tools = Array.isArray(companion?.tools) ? companion.tools : [];
  const repoIdentity = normalizeRepoIdentity(companion?.repo_identity);
  const refusal = watchRefusal(companion);
  const verdict = claudeVerdict(refusal);
  const claudeOnPath = tools.includes("cli://claude-code");
  const proposals = tools.map(classifyCompanionTool).map((p) => {
    if (p.id !== "claude-code" || !verdict) return p;
    return verdict === "refused"
      ? {
        ...p,
        status: "degraded",
        pill: "Degraded",
        detail: "On PATH — the worker on this machine cannot start it, so it claims no mission.",
      }
      : {
        ...p,
        status: "unverified",
        pill: "Unverified",
        detail: "On PATH — the worker on this machine refused a mission without naming which executor, so this is not called ready.",
      };
  });
  return {
    ready: Boolean(companion?.ok),
    repoIdentity,
    proposals,
    /* On PATH is not ready: the worker's own executor gate has the last word —
     * but only about the executor it names. A Gemini refusal says nothing
     * about Claude Code. */
    claudeOnPath,
    claudeReady: claudeOnPath && !verdict,
    cursorSeen: tools.includes("cli://cursor"),
    watchRefusal: refusal,
    blocked: verdict === "refused" ? { why: refusal.why, do: refusal.do } : null,
    keepOnlineFailed: keepOnlineFailure(companion),
  };
}
