/**
 * Engineering ops snapshot — NOT for founder Brief / Company OS presentation.
 *
 * Pure aggregation of queue depth, stuck leases, verify fails, worker presence.
 * Callers must keep this off founder-facing surfaces (Zero-compromise §13).
 */

import { isMachineQueueMission, leaseIsActive, MACHINE_CLAIM_TTL_MS } from "./machine-claim.js";
import { environmentPresence } from "./execution-environment.js";

const TERMINAL = new Set(["completed", "refused", "failed", "inconclusive"]);

/**
 * @param {object} opts
 * @param {object[]} [opts.missions]
 * @param {object[]} [opts.environments]
 * @param {object[]} [opts.verdicts]
 * @param {object[]} [opts.approvals]
 * @param {number} [opts.nowMs]
 * @param {number} [opts.claimTtlMs]
 */
export function buildOpsSnapshot({
  missions = [],
  environments = [],
  verdicts = [],
  approvals = [],
  nowMs = Date.now(),
  claimTtlMs = MACHINE_CLAIM_TTL_MS,
} = {}) {
  const queue = [];
  const stuck = [];
  const running = [];
  const terminal = { completed: 0, refused: 0, failed: 0, inconclusive: 0 };

  for (const m of missions) {
    if (!m) continue;
    const status = String(m.status || "");
    if (TERMINAL.has(status)) {
      terminal[status] = (terminal[status] || 0) + 1;
      continue;
    }
    if (status === "running") running.push(m.id);

    if (isMachineQueueMission(m) && status === "running") {
      if (!leaseIsActive(m, nowMs, claimTtlMs)) {
        if (!m.lease_holder) {
          queue.push({
            mission_id: m.id,
            kind: "unclaimed_queue",
            goal: String(m.goal || "").slice(0, 120),
          });
        } else {
          stuck.push({
            mission_id: m.id,
            kind: "lease_expired",
            lease_holder_digest: String(m.lease_holder || "").startsWith("claimdig:")
              ? m.lease_holder
              : "[redacted]",
            leased_at: m.leased_at || null,
            goal: String(m.goal || "").slice(0, 120),
          });
        }
      }
    }
  }

  const workers = (environments || []).map((e) => {
    const p = environmentPresence(e, nowMs);
    const status = p.status || e.status || "offline";
    return {
      id: e.id,
      label: e.label,
      status,
      online: status === "online",
      last_seen_at: e.last_seen_at || null,
      tools: Array.isArray(e.tools) ? e.tools.slice(0, 12) : [],
    };
  });

  const onlineWorkers = workers.filter((w) => w.online).length;
  const verifyFails = (verdicts || []).filter((v) => v && v.passed === false).length;
  const verifyPass = (verdicts || []).filter((v) => v && v.passed === true).length;
  const openApprovals = (approvals || []).filter((a) => a && a.answered !== true).length;

  return {
    schema: "sessiontwin.ops_snapshot.v1",
    audience: "engineering",
    generated_at: new Date(nowMs).toISOString(),
    queue_depth: queue.length,
    stuck_count: stuck.length,
    running_count: running.length,
    terminal,
    verify: { pass: verifyPass, fail: verifyFails },
    approvals_open: openApprovals,
    workers: {
      total: workers.length,
      online: onlineWorkers,
      offline: workers.length - onlineWorkers,
      detail: workers,
    },
    queue,
    stuck,
  };
}
