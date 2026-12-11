/**
 * MVP hub trust — hired employees only claim tools the machine can run,
 * and hire charters never masquerade as verified work.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_EXECUTOR_BY_DEPT,
  validateHireInput,
  assertExecutorHireable,
  pickHireDisplayMission,
  isHireCharterMission,
  resolveExecutorUri,
} from "../base44/shared/hire-agent.js";
import { machineToolConnection } from "../base44/shared/machine-tools.js";
import { missionsInWindow } from "../base44/shared/os-brief.js";

const cursorOnline = [
  { id: "cursor", uri: "cli://cursor", connected: true, online: true },
];
const claudeOnline = [
  { id: "claude-code", uri: "cli://claude-code", connected: true, online: true },
];

describe("hub MVP — executor defaults do not invent Cursor", () => {
  // "Identical machinery" is not evidence. Every department listed here
  // shares hire-agent.js's `agent://worker` fallback with marketing, but
  // sharing a fallback is not a mission — none of these has ever had a
  // governed mission close on a `cli://` executor, so none may claim one.
  // If a future change proves one of them (a closed, verified mission, cited
  // the way marketing is cited below), it moves out of this list with that
  // citation — it does not get removed because a neighboring department was
  // already proven.
  it("social defaults off unproven CLIs", () => {
    for (const dept of [
      "social",
    ]) {
      assert.equal(
        DEFAULT_EXECUTOR_BY_DEPT[dept],
        "agent://worker",
        `${dept} must not default onto an unproven machine tool`,
      );
    }
  });

  // marketing moved off this list on 2026-09-04 — not on the strength of an
  // argument, on the strength of a closed mission. Ledger:
  // ~/stwin-lanes/marketing-mission/.stwin/events.jsonl (54 events, chain
  // intact), commit 1f13385 in that worktree ("The marketing department
  // writes its own launch note, to the brief it already held",
  // docs/marketing/LAUNCH-NOTE.md, 52 insertions, nothing else touched).
  // VerificationVerdict PASS at seq 51: verifier "independent-verifier",
  // checkout "clean worktree @ HEAD", setup "npm ci --ignore-scripts" ok,
  // invariant "the-grader-is-not-the-graded" PASS (judged=deterministic),
  // outcome "done-when" PASS (judged=deterministic, `node --test
  // test/a-marketing-claim-that-cannot-be-graded-is-not-a-mission.test.js`).
  // MissionCompleted PASS at seq 53. The sole participant was claude-code.
  // Separately: morning/lib/run.js refuses any executorUri that does not
  // start with "cli://" before writing anything (the doctor-phase gate next
  // to the participant resolution), so this mission could not have reached
  // a commit while declaring a tool the machine cannot run.
  //
  // This is a citation of one closed mission, not a general proof mechanism
  // this suite can check by itself — there is no committed, in-repo record
  // linking a department to a closed mission for this test to read
  // mechanically. Anyone changing this value again must bring their own
  // citation here, in the same form, not extend this comment by analogy.
  it("marketing defaults to Claude Code, proven by a closed governed mission (see citation above)", () => {
    assert.equal(DEFAULT_EXECUTOR_BY_DEPT.marketing, "cli://claude-code");
  });

  // 2026-10-01: nine departments moved off the unproven list, each on its own
  // closed mission, not by analogy with marketing. Every one was a `morning run`
  // with executor cli://claude-code whose done-when was that department's own
  // generated grader; each reached MissionCompleted with an independent-verifier
  // PASS, and each changed exactly one file, its declared artifact. Ledgers and
  // run logs: docs/evidence-departments-2026-10-01/<dept>/ in the workspace
  // root; INDEX.txt there lists the event count and delivery commit per
  // department. Social stays above: nothing has run it.
  it("nine document departments default to Claude Code, each proven by its own closed mission", () => {
    for (const dept of ["content", "sales", "research", "design", "growth", "legal", "people", "analytics", "founder-brand"]) {
      assert.equal(DEFAULT_EXECUTOR_BY_DEPT[dept], "cli://claude-code", dept);
    }
  });

  it("engineering still defaults to Claude Code", () => {
    assert.equal(resolveExecutorUri("engineering"), "cli://claude-code");
  });
});

describe("hub MVP — Cursor hire stays Blocked until LIVE-PROVEN", () => {
  it("refuses cli://cursor when health was measured and the worker lacks it", () => {
    const gate = assertExecutorHireable("cli://cursor", { machine_tools: claudeOnline });
    assert.equal(gate.ok, false);
    assert.match(gate.error, /Blocked until LIVE-PROVEN|Cursor/i);
  });

  it("refuses explicit cli://cursor even when health is not measured yet", () => {
    const gate = assertExecutorHireable("cli://cursor", {});
    assert.equal(gate.ok, false);
    assert.match(gate.error, /Blocked until LIVE-PROVEN/i);
  });

  it("refuses cli://cursor even when the worker advertises it online", () => {
    const gate = assertExecutorHireable("cli://cursor", { machine_tools: cursorOnline });
    assert.equal(gate.ok, false);
    assert.match(gate.error, /Blocked until LIVE-PROVEN/i);
  });

  it("validateHireInput refuses an explicit Cursor override", () => {
    const v = validateHireInput({
      display_name: "Sam",
      department_id: "marketing",
      executor_uri: "cli://cursor",
      machine_tools: cursorOnline,
    });
    assert.equal(v.ok, false);
    assert.match(v.error, /Blocked until LIVE-PROVEN|Cursor/i);
  });

  it("validateHireInput allows Claude Code without measured tools", () => {
    const v = validateHireInput({
      display_name: "Alex",
      department_id: "engineering",
    });
    assert.equal(v.ok, true);
    assert.equal(v.data.executor_uri, "cli://claude-code");
  });
});

describe("hub MVP — Codex/Gemini stay ungoverned even when advertised", () => {
  it("refuses cli://codex and cli://gemini when the worker advertises them", () => {
    for (const uri of ["cli://codex", "cli://gemini"]) {
      const gate = assertExecutorHireable(uri, {
        machine_tools: [{ id: uri.slice("cli://".length), uri, connected: true, online: true }],
      });
      assert.equal(gate.ok, false, `${uri} hire succeeded without governance`);
      assert.match(gate.error, /ungoverned/i);
    }
  });
});

describe("hub MVP — hire charter is not verified work", () => {
  it("isHireCharterMission names the identity receipt", () => {
    assert.equal(isHireCharterMission({ kind: "hire_charter", status: "completed" }), true);
    assert.equal(isHireCharterMission({ kind: "machine_queue", status: "completed" }), false);
  });

  it("missionsInWindow drops hire_charter so Brief cannot PASS on identity alone", () => {
    const now = new Date().toISOString();
    const rows = missionsInWindow([
      { id: "c1", kind: "hire_charter", status: "completed", created_date: now, closed_at: now },
      { id: "m1", kind: "machine_queue", status: "completed", created_date: now, closed_at: now },
    ], 24);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, "m1");
  });

  it("pickHireDisplayMission prefers real work over the charter", () => {
    const picked = pickHireDisplayMission([
      { id: "c1", kind: "hire_charter", status: "completed", created_date: "2026-08-11T10:00:00.000Z" },
      { id: "m1", kind: "machine_queue", status: "running", created_date: "2026-08-11T11:00:00.000Z" },
    ]);
    assert.equal(picked.id, "m1");
  });
});

describe("machineToolConnection", () => {
  it("reports unmeasured when tools are absent", () => {
    const c = machineToolConnection("cli://cursor", null);
    assert.equal(c.known, true);
    assert.equal(c.measured, false);
    assert.equal(c.connected, false);
    assert.equal(c.unproven, true);
  });

  it("reports not-connected when health was measured without Cursor", () => {
    const c = machineToolConnection("cli://cursor", claudeOnline);
    assert.equal(c.known, true);
    assert.equal(c.measured, true);
    assert.equal(c.connected, false);
  });

  it("does not treat PATH advertisement as Connected while Cursor is unproven", () => {
    const c = machineToolConnection("cli://cursor", cursorOnline);
    assert.equal(c.measured, true);
    assert.equal(c.connected, false);
    assert.equal(c.unproven, true);
  });

  it("names cursor-agent as the install binary, never the IDE launcher", () => {
    const c = machineToolConnection("cli://cursor", []);
    assert.equal(c.tool?.binary, "cursor-agent");
    assert.match(c.tool?.blurb || "", /cursor-agent/i);
    assert.match(c.tool?.blurb || "", /BLOCKED|LIVE-PROVEN/i);
    assert.equal(c.connected, false);
  });
});

describe("hub MVP — Cursor hire refuses when require_measured and offline", () => {
  it("refuses cli://cursor when require_measured and tools were never measured", () => {
    const gate = assertExecutorHireable("cli://cursor", { require_measured: true });
    assert.equal(gate.ok, false);
    assert.match(gate.error, /Blocked until LIVE-PROVEN/i);
  });

  it("refuses cli://cursor when measured tools list is empty", () => {
    const gate = assertExecutorHireable("cli://cursor", { machine_tools: [] });
    assert.equal(gate.ok, false);
    assert.match(gate.error, /Blocked until LIVE-PROVEN/i);
  });
});
