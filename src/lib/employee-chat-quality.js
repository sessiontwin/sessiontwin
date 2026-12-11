/**
 * Wave 4 — Chat roster quality: sort, unread, local analytics.
 * Browser-local only; never invents company-wide product metrics.
 */

import { employeeState } from "./os-presentation.js";

const SEEN_KEY = "stwin_chat_seen_v1";
const ANALYTICS_KEY = "stwin_chat_analytics_v1";

export function agentKey(e) {
  return e?.agent_id || e?.id || e?.executor_id || e?.name || null;
}

function readJson(key, fallback) {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* quota */ }
}

export function getChatSeenMap(workspaceId) {
  const all = readJson(SEEN_KEY, {});
  const ws = all[workspaceId];
  return ws && typeof ws === "object" ? ws : {};
}

export function markChatSeen(workspaceId, agentId, at = new Date().toISOString()) {
  const id = String(agentId || "").trim();
  const wsId = String(workspaceId || "").trim();
  if (!id || !wsId) return;
  const all = readJson(SEEN_KEY, {});
  const bag = { ...(all[wsId] || {}) };
  bag[id] = at;
  all[wsId] = bag;
  writeJson(SEEN_KEY, all);
}

/**
 * Unread = last employee/system message is newer than last-seen.
 * Openers without created_at never count.
 */
export function threadIsUnread(messages, seenAt) {
  if (!Array.isArray(messages) || !messages.length) return false;
  let last = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role === "user" || m.role === "founder") continue;
    last = m;
    break;
  }
  if (!last?.created_at) return false;
  if (!seenAt) return true;
  return Date.parse(last.created_at) > Date.parse(seenAt);
}

export function sortChatRoster(team, { unreadKeys = new Set() } = {}) {
  // `[...(team || [])]` only rejects null/undefined; a 200 shaped wrong
  // (`team: {}` rather than `[]`) is a truthy non-array, and spreading a
  // non-iterable throws `TypeError: … is not iterable`. Same defect class as
  // `hiredEmployees` (src/lib/honest-display.js), same fix.
  const list = Array.isArray(team) ? [...team] : [];
  const stateOrder = { working: 0, reviewing: 1, waiting: 2, blocked: 3, idle: 4, offline: 5 };
  list.sort((a, b) => {
    const ka = agentKey(a);
    const kb = agentKey(b);
    const ra = a?.needs_founder ? 0 : unreadKeys.has(ka) ? 1
      : ["working", "reviewing"].includes(employeeState(a)) ? 2
        : ["waiting", "blocked"].includes(employeeState(a)) ? 3
          : 4;
    const rb = b?.needs_founder ? 0 : unreadKeys.has(kb) ? 1
      : ["working", "reviewing"].includes(employeeState(b)) ? 2
        : ["waiting", "blocked"].includes(employeeState(b)) ? 3
          : 4;
    if (ra !== rb) return ra - rb;
    const sa = stateOrder[employeeState(a)] ?? 9;
    const sb = stateOrder[employeeState(b)] ?? 9;
    if (sa !== sb) return sa - sb;
    return String(a?.name || "").localeCompare(String(b?.name || ""));
  });
  return list;
}

export function filterChatRoster(team, query) {
  const roster = Array.isArray(team) ? team : [];
  const q = String(query || "").trim().toLowerCase();
  if (!q) return roster;
  return roster.filter((e) => {
    const hay = [
      e?.name,
      e?.role,
      e?.mission,
      e?.department_id,
      e?.executor_id,
      e?.executor_uri,
    ].filter(Boolean).join(" ").toLowerCase();
    return hay.includes(q);
  });
}

export function emptyChatAnalytics() {
  return {
    sends: 0,
    applied: 0,
    refused: 0,
    queued: 0,
    recorded: 0,
    instruct: 0,
  };
}

export function getChatAnalytics(workspaceId) {
  const all = readJson(ANALYTICS_KEY, {});
  const row = all[workspaceId];
  return { ...emptyChatAnalytics(), ...(row && typeof row === "object" ? row : {}) };
}

/**
 * Record one founder send outcome. Local-only conversion / refuse rate.
 */
export function recordChatAnalytics(workspaceId, { status, instruct = false } = {}) {
  const wsId = String(workspaceId || "").trim();
  if (!wsId) return emptyChatAnalytics();
  const all = readJson(ANALYTICS_KEY, {});
  const row = { ...emptyChatAnalytics(), ...(all[wsId] || {}) };
  row.sends += 1;
  const st = String(status || "recorded");
  if (st === "applied") row.applied += 1;
  else if (st === "refused") row.refused += 1;
  else if (st === "queued") row.queued += 1;
  else row.recorded += 1;
  if (instruct) row.instruct += 1;
  all[wsId] = row;
  writeJson(ANALYTICS_KEY, all);
  return row;
}

export function formatChatAnalytics(stats) {
  const s = { ...emptyChatAnalytics(), ...(stats || {}) };
  if (!s.sends) return "";
  const decided = s.applied + s.refused + s.queued;
  /* `decided > 0 ? rate : 0` printed "0% applied · 0% refused" when nothing
   * had been decided at all — a rate over an empty denominator, presented as
   * a measurement of how their employee performs. Zero percent applied is a
   * damning number to invent. With no decisions there is no rate, so the
   * sends stand alone. */
  if (decided === 0) {
    return `${s.sends} send${s.sends === 1 ? "" : "s"} · nothing decided yet`;
  }
  const refuseRate = Math.round((s.refused / decided) * 100);
  const appliedRate = Math.round((s.applied / decided) * 100);
  return `${s.sends} send${s.sends === 1 ? "" : "s"} · ${appliedRate}% applied · ${refuseRate}% refused`;
}

export function chatAnalyticsTitle(stats) {
  const s = { ...emptyChatAnalytics(), ...(stats || {}) };
  return [
    "Local Chat metrics for this browser/workspace only.",
    `sends=${s.sends}`,
    `applied=${s.applied}`,
    `queued=${s.queued}`,
    `refused=${s.refused}`,
    `recorded=${s.recorded}`,
    `instruct=${s.instruct}`,
  ].join(" ");
}
