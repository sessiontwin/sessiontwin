/**
 * Wave 2 — hire saga honesty + connections stubs (source + unit).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("Wave 2 hire saga", () => {
  it("hire refuses Cursor/Codex/Gemini and never claims Working", () => {
    const src = read("functions/workspace/index.ts");
    const gate = read("functions/_shared/executor-gate.ts");
    assert.match(src, /from "\.\.\/_shared\/executor-gate\.ts"/);
    assert.match(gate, /Cursor is Blocked until LIVE-PROVEN/);
    assert.match(gate, /Codex\/Gemini are ungoverned/);
    assert.match(src, /activity: "standing_by"/);
    assert.match(src, /hire_phase: "ready"/);
    assert.doesNotMatch(src, /activity: "Working"/);
    assert.match(src, /enqueue_first_work/);
    assert.match(src, /register_repo first/);
    const start = src.slice(src.indexOf('action === "start_machine_mission"'));
    const startOnly = start.slice(0, start.indexOf("if (action ==="));
    assert.match(startOnly, /refuseBlockedExecutor/);
    const advanceAt = src.indexOf("const picked = pickAgentForObjective");
    const advance = src.slice(advanceAt, advanceAt + 2500);
    assert.match(advance, /founder-available executor/);
    assert.match(advance, /refuseBlockedExecutor/);
    assert.match(advance, /will not invent a worker/);
    assert.doesNotMatch(advance, /founder-assigned cli:\/\/cursor/);
    const report = read("functions/report/index.ts");
    const startAt = report.indexOf('if (action === "start")');
    /* Bounded by the NEXT action, not by a character count. This was
     * `slice(startAt, startAt + 1800)` and it broke on a comment added inside
     * the block — the assertion it protects (report `start` refuses a blocked
     * executor) was still true, and the window had simply stopped containing
     * the line. The same fixed-offset slice shape cost a red suite in wave 2.
     * The structural form is already used ten lines up for workspace's copy of
     * this same block. */
    const nextAction = report.indexOf("if (action ===", startAt + 10);
    assert.ok(nextAction > startAt, "HARNESS: report start is no longer followed by another action");
    const startBlock = report.slice(startAt, nextAction);
    assert.match(startBlock, /refuseBlockedExecutor/);
  });

  it("hire first-work uses doneWhenGate before enqueue", () => {
    const src = read("functions/workspace/index.ts");
    const hireAt = src.indexOf('action === "hire_agent"');
    const next = src.indexOf("if (action ===", hireAt + 10);
    const block = src.slice(hireAt, next);
    assert.match(block, /doneWhenGate/);
    assert.match(block, /standing_by/);
  });
});

describe("Wave 2 connections / repos", () => {
  it("connection_health is honest stubs on Supabase tip", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /action === "connection_health"/);
    assert.match(src, /OAuth deferred/);
    assert.match(src, /deferred: \["github", "gmail", "stripe"\]/);
  });

  it("React Settings/Connections do not pretend Gmail works on Supabase", () => {
    const os = readFileSync(join(ROOT, "..", "src/pages/OS.runtime.jsx"), "utf8");
    assert.match(os, /Gmail OAuth \+ CX cases are not on Supabase tip yet/);
    assert.match(os, /onRegisterRepo/);
    const settings = readFileSync(join(ROOT, "..", "src/pages/Settings.jsx"), "utf8");
    assert.match(settings, /list_connections/);
    assert.match(settings, /OAuth still deferred/);
  });
});
