/**
 * Phase 4 — first living-company loop as the founder reads it.
 * Clock is morning watch → workspace `advance` (this tenant). Not GitHub Actions.
 * Needs You = judgment queue only. A Verdict exists only when a step is verified.
 */

import {
  agentsFromSnapshot,
  companyMacState,
  isEngineeringClaudeEmployee,
  repoBound,
} from "./company-mac-state.js";
import { managementLine } from "./super-agent-presentation.js";
import { isTerminalObjective } from "./objective-presentation.js";

function objectivesOf(snapshot) {
  return Array.isArray(snapshot?.objectives) ? snapshot.objectives : [];
}

export function snapshotHasVerdict(snapshot) {
  return objectivesOf(snapshot).some((o) => Number(o?.steps_verified) > 0);
}

export function snapshotNeedsYou(snapshot) {
  const items = Array.isArray(snapshot?.judgment?.items) ? snapshot.judgment.items : [];
  return items.length > 0;
}

export function snapshotHasOpenObjective(snapshot) {
  return objectivesOf(snapshot).some((o) => o?.id && !isTerminalObjective(o));
}

export function snapshotHasTarget(snapshot) {
  return objectivesOf(snapshot).some((o) => String(o?.target || "").trim());
}

/**
 * @returns {{
 *   id: string,
 *   label: string,
 *   detail: string,
 *   pill: "ok"|"wait"|"warn",
 *   briefReady: boolean,
 *   needsYou: boolean,
 * }}
 */
export function livingLoopStatus({ health, snapshot, registeredRepo = "" } = {}) {
  const mac = companyMacState(health);
  const staffed = agentsFromSnapshot(snapshot).some(isEngineeringClaudeEmployee);
  const repo = repoBound(health) || Boolean(String(registeredRepo || "").trim());
  const hasObjective = snapshotHasOpenObjective(snapshot);
  const hasTarget = snapshotHasTarget(snapshot);
  const needsYou = snapshotNeedsYou(snapshot);
  const briefReady = snapshotHasVerdict(snapshot);
  const mgmt = managementLine(snapshot?.management);

  if (needsYou) {
    return {
      id: "needs_you",
      label: "Needs you",
      detail: "Something is in the judgment queue. Open Company OS.",
      pill: "warn",
      briefReady,
      needsYou: true,
    };
  }

  if (briefReady) {
    return {
      id: "verdict",
      label: "Brief has a Verdict",
      detail: "Independent verify landed. Open Company OS for Brief.",
      pill: "ok",
      briefReady: true,
      needsYou: false,
    };
  }

  if (hasObjective && !hasTarget) {
    return {
      id: "blocked_no_target",
      label: "Blocked — no target",
      detail: "The company will ask what success means before it starts. Nothing has run.",
      pill: "warn",
      briefReady: false,
      needsYou: false,
    };
  }

  if (hasObjective && !staffed) {
    return {
      id: "blocked_no_employee",
      label: "Blocked — not staffed",
      detail: "No Engineering Claude employee yet. The loop cannot delegate.",
      pill: "warn",
      briefReady: false,
      needsYou: false,
    };
  }

  if (hasObjective && !repo) {
    return {
      id: "blocked_no_repo",
      label: "Blocked — no repository",
      detail: "A registered repo is required before a mission can be claimed.",
      pill: "warn",
      briefReady: false,
      needsYou: false,
    };
  }

  if (mac.id === "degraded") {
    return {
      id: "degraded",
      label: mac.label,
      detail: mac.detail,
      pill: "warn",
      briefReady: false,
      needsYou: false,
    };
  }

  if (mac.id === "paused" || mac.id === "not_connected") {
    return {
      id: "paused",
      label: mac.label,
      detail: `${mac.detail} The clock is this machine's watch — not GitHub Actions.`,
      pill: "warn",
      briefReady: false,
      needsYou: false,
    };
  }

  if (!hasObjective) {
    return {
      id: "no_objective",
      label: "Nothing to manage yet",
      detail: "State an objective with a target. The company does not invent work.",
      pill: "wait",
      briefReady: false,
      needsYou: false,
    };
  }

  if (snapshot?.management?.state === "live") {
    return {
      id: "ticking",
      label: mgmt.label,
      detail: "This machine's watch drove a tick. Waiting for verify — not a Verdict yet.",
      pill: "ok",
      briefReady: false,
      needsYou: false,
    };
  }

  return {
    id: "waiting_clock",
    label: "Waiting for this machine's watch",
    detail: "Objective is recorded. Keep this machine online — the company does not run while it is asleep. Nothing has run yet.",
    pill: "wait",
    briefReady: false,
    needsYou: false,
  };
}
