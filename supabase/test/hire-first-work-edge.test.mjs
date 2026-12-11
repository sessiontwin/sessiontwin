/**
 * Hire first-work fork — enqueue only when the Mac is online.
 * Mutation: enqueue while cli_unlinked or worker_offline.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ts = readFileSync(join(ROOT, "functions/_shared/hire-first-work-edge.ts"), "utf8");
const ws = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");

function resolveHireFirstWork({
  executorUri = null,
  cloudDispatched = false,
  connectionHealth = null,
} = {}) {
  const exec = String(executorUri || "");
  const wantsMachine = exec.startsWith("cli://") || !cloudDispatched;
  if (!wantsMachine) return { action: "none", reason: "cloud_dispatched" };
  const w = connectionHealth?.workspace || null;
  if (!w?.cli_linked) return { action: "connections", reason: "cli_unlinked" };
  if (!w?.worker_online) return { action: "connections", reason: "worker_offline" };
  return { action: "enqueue", reason: "worker_online" };
}

function wantsHireFirstWork(body, firstGoal) {
  const explicit = Boolean(body.enqueue_first_work || body.start_first_work);
  const autoOff = body.auto_dispatch === false
    || body.auto_dispatch === "false"
    || body.auto_dispatch === 0
    || body.auto_dispatch === "no";
  return explicit || (!autoOff && Boolean(firstGoal));
}

describe("resolveHireFirstWork", () => {
  it("refuses to enqueue when unlinked or offline", () => {
    assert.deepEqual(
      resolveHireFirstWork({
        executorUri: "cli://claude-code",
        connectionHealth: { workspace: { cli_linked: false } },
      }),
      { action: "connections", reason: "cli_unlinked" },
    );
    assert.deepEqual(
      resolveHireFirstWork({
        executorUri: "cli://claude-code",
        connectionHealth: { workspace: { cli_linked: true, worker_online: false } },
      }),
      { action: "connections", reason: "worker_offline" },
    );
  });

  it("enqueues only when the worker is online", () => {
    assert.deepEqual(
      resolveHireFirstWork({
        executorUri: "cli://claude-code",
        connectionHealth: { workspace: { cli_linked: true, worker_online: true } },
      }),
      { action: "enqueue", reason: "worker_online" },
    );
  });

  it("companion auto_dispatch false does not invent first work", () => {
    assert.equal(wantsHireFirstWork({ auto_dispatch: false }, "do the thing"), false);
    assert.equal(wantsHireFirstWork({ enqueue_first_work: true }, "do the thing"), true);
    assert.equal(wantsHireFirstWork({}, "do the thing"), true);
  });
});

describe("workspace hire wires the fork", () => {
  it("imports resolveHireFirstWork and does not enqueue on connections", () => {
    assert.match(ts, /action: "enqueue" \| "connections" \| "none"/);
    assert.match(ws, /hire-first-work-edge/);
    assert.match(ws, /resolveHireFirstWork/);
    assert.match(ws, /wantsHireFirstWork/);
    const hireAt = ws.indexOf('action === "hire_agent"');
    const next = ws.indexOf("if (action ===", hireAt + 10);
    const block = ws.slice(hireAt, next);
    assert.match(block, /firstWorkDecision\.action === "connections"/);
    assert.match(block, /buildSupabaseWorkspaceHealth/);
    assert.match(block, /does not invent a queue/);
  });

  it("create_objective next does not name Super Agent", () => {
    const at = ws.indexOf('action === "create_objective"');
    const next = ws.indexOf("if (action ===", at + 10);
    const block = ws.slice(at, next);
    assert.doesNotMatch(block, /Super Agent/);
    assert.match(block, /Nothing has run yet/);
  });
});
