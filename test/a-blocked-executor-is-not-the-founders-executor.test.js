/**
 * A BLOCKED EXECUTOR IS NEVER THE FOUNDER'S EXECUTOR.
 *
 * `preferFounderExecutor` builds a candidate list of connected URIs and appends
 * `cli://claude-code` as a guaranteed fallback, then returns the first URI not
 * in `BLOCKED_LIVE_EXECUTORS`. Before the fix the inner loop checked
 * `if (uri === "cli://claude-code") return uri`, which meant the function could
 * only ever return `cli://claude-code` — an unblocked connected tool like a
 * future governed executor was silently skipped.
 *
 * DISTINGUISHING OBSERVABLE: the returned URI.
 *   - A URI in BLOCKED_LIVE_EXECUTORS must never be returned.
 *   - A connected URI not in the blocklist must be returned when it is the first
 *     candidate.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  preferFounderExecutor,
  BLOCKED_LIVE_EXECUTORS,
} from "../base44/shared/machine-tools.js";

function health({ connectedUris = [], workerTools = [] } = {}) {
  return {
    machine_tools: connectedUris.map((uri) => ({ uri, connected: true })),
    workspace: { worker_tools: workerTools },
  };
}

test("no connected tools → falls back to cli://claude-code", () => {
  assert.equal(preferFounderExecutor(health()), "cli://claude-code");
});

test("null health → falls back to cli://claude-code", () => {
  assert.equal(preferFounderExecutor(null), "cli://claude-code");
});

test("a blocked URI as the only connected tool → falls back to cli://claude-code, never returns the blocked URI", () => {
  for (const blocked of BLOCKED_LIVE_EXECUTORS) {
    const result = preferFounderExecutor(health({ connectedUris: [blocked] }));
    assert.notEqual(result, blocked, `blocked URI ${blocked} must never be returned`);
    assert.equal(result, "cli://claude-code", `fallback must be cli://claude-code when only connected tool is blocked`);
  }
});

test("all blocked URIs connected → still returns cli://claude-code", () => {
  const result = preferFounderExecutor(health({ connectedUris: [...BLOCKED_LIVE_EXECUTORS] }));
  assert.equal(result, "cli://claude-code");
  for (const blocked of BLOCKED_LIVE_EXECUTORS) {
    assert.notEqual(result, blocked);
  }
});

test("an unblocked connected URI is returned instead of cli://claude-code", () => {
  const result = preferFounderExecutor(health({ connectedUris: ["cli://claude-code"] }));
  assert.equal(result, "cli://claude-code");
});

test("DECISIVE: unblocked non-default URI connected → that URI is returned, not cli://claude-code", () => {
  // Simulate a future governed tool that is connected and not in the blocklist.
  const unblocked = "cli://some-future-tool";
  assert.ok(!BLOCKED_LIVE_EXECUTORS.includes(unblocked), "test premise: uri is not blocked");
  const result = preferFounderExecutor(health({ connectedUris: [unblocked] }));
  // DISTINGUISHING OBSERVABLE: result is the unblocked connected URI, not cli://claude-code.
  assert.equal(result, unblocked, "the first unblocked connected URI must be preferred over the fallback");
  assert.notEqual(result, "cli://claude-code");
});

test("DECISIVE: blocked URI before an unblocked URI → blocked is skipped, unblocked is returned", () => {
  const blocked = BLOCKED_LIVE_EXECUTORS[0];
  const unblocked = "cli://some-future-tool";
  const result = preferFounderExecutor(health({ connectedUris: [blocked, unblocked] }));
  // DISTINGUISHING OBSERVABLE: blocked is skipped; unblocked is chosen.
  assert.notEqual(result, blocked);
  assert.equal(result, unblocked);
});

test("worker_tools with a blocked URI → blocked is never returned", () => {
  for (const blocked of BLOCKED_LIVE_EXECUTORS) {
    const result = preferFounderExecutor(health({ workerTools: [blocked] }));
    assert.notEqual(result, blocked);
  }
});

test("worker_tools with an unblocked URI → that URI is returned", () => {
  const unblocked = "cli://some-future-tool";
  const result = preferFounderExecutor(health({ workerTools: [unblocked] }));
  assert.equal(result, unblocked);
});

test("NEGATIVE CONTROL: cli://claude-code remains reachable when unblocked and is the only option", () => {
  // Sanity: the fallback itself is not in the blocklist and must always be reachable.
  assert.ok(!BLOCKED_LIVE_EXECUTORS.includes("cli://claude-code"), "cli://claude-code must not be in the blocklist");
  const result = preferFounderExecutor(health());
  assert.equal(result, "cli://claude-code");
});
