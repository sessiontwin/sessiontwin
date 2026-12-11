/**
 * Employee chat queues Claude on this Mac — not a GUI session, not Cursor.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  employeeExecutorKind,
  formatMissionReport,
  formatWorkQueuedReply,
  resolveWorkRepo,
  shouldQueueClaudeWork,
} from "../src/lib/employee-work-order.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("employee chat → Claude work order", () => {
  it("queues build text for a Claude employee", () => {
    const agent = { executor_uri: "cli://claude-code", agent_id: "a1" };
    assert.equal(employeeExecutorKind(agent), "claude");
    assert.equal(shouldQueueClaudeWork("Ship the billing fix on main", agent).ok, true);
  });

  it("does not treat Objective / Approve / short questions as a work order", () => {
    const agent = { executor_uri: "cli://claude-code" };
    assert.equal(shouldQueueClaudeWork("Objective: ship billing", agent).ok, false);
    assert.equal(shouldQueueClaudeWork("Approve: ap-1", agent).ok, false);
    assert.equal(shouldQueueClaudeWork("What is the status?", agent).reason, "question");
    assert.equal(shouldQueueClaudeWork("ok", agent).reason, "too_short");
  });

  it("refuses Cursor and ungoverned tools", () => {
    assert.equal(shouldQueueClaudeWork("Ship the billing fix now", { executor_uri: "cli://cursor" }).reason, "cursor_blocked");
    assert.equal(shouldQueueClaudeWork("Ship the billing fix now", { executor_uri: "cli://codex" }).reason, "ungoverned");
  });

  it("queued copy is honest — CLI worker, not a Claude window", () => {
    const text = formatWorkQueuedReply({ mission_id: "m-abc12345" });
    assert.match(text, /Queued for Claude Code on this machine/);
    assert.match(text, /not the Claude chat window/);
    assert.match(text, /Brief gets the Verdict/);
    assert.match(text, /Verdict is written even if you leave/);
    assert.doesNotMatch(text, /opened a session/i);
    assert.doesNotMatch(text, /This thread and Brief get the report/);
  });

  it("reports Verdict / stop from mission detail", () => {
    const done = formatMissionReport({
      mission: { status: "completed", goal: "billing fix" },
      verdict: { passed: true },
    });
    assert.equal(done.done, true);
    assert.match(done.text, /Brief has the same row/);

    const waiting = formatMissionReport({
      mission: { status: "completed", goal: "billing fix" },
    });
    assert.equal(waiting.done, false);
    assert.match(waiting.text, /waiting on verify/);

    const stopped = formatMissionReport({
      mission: { status: "failed", goal: "billing fix", last_error: "offline" },
    });
    assert.equal(stopped.done, true);
    assert.match(stopped.text, /Stopped/);

    const unbound = formatMissionReport({
      mission: { status: "completed", goal: "billing fix" },
      verdict: { passed: true, unbound: true, binding: "unbound" },
    });
    assert.equal(unbound.done, true);
    assert.equal(unbound.status, "refused");
    assert.match(unbound.text, /Not a PASS/);
    assert.doesNotMatch(unbound.text, /Verdict on Claude/);
  });

  it("EmployeeChatView starts a machine mission and watches for a report", () => {
    const src = readFileSync(join(root, "src/components/os/views/EmployeeChatView.jsx"), "utf8");
    assert.match(src, /startMachineMission/);
    assert.match(src, /fetchMissionDetail/);
    assert.match(src, /shouldQueueClaudeWork/);
    assert.match(src, /resolveWorkRepo/);
    assert.match(src, /employeeExecutorKind\(selected\) !== "claude"/);
    assert.match(src, /report\.done && detail\.verdict/);
    assert.doesNotMatch(src, /CURSOR_LIVE_PROVEN = true/);
  });

  it("resolveWorkRepo uses the hire, then the only registered repo", () => {
    assert.equal(resolveWorkRepo({ repo: "acme/app" }, {}), "acme/app");
    assert.equal(resolveWorkRepo({ bound_repo: "acme/app" }, {}), "acme/app");
    assert.equal(
      resolveWorkRepo({}, { repositories: [{ full_name: "acme/only" }] }),
      "acme/only",
    );
    assert.equal(
      resolveWorkRepo({}, { repositories: [{ full_name: "acme/a" }, { full_name: "acme/b" }] }),
      null,
    );
    assert.equal(resolveWorkRepo({}, {}), null);
  });
});
