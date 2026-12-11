/**
 * Employee Chat + Phase 3 OS slice surface tests (Node).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("supabase employee-chat surface", () => {
  it("migration creates append-only employee_chat_messages", () => {
    const sql = read("migrations/20260813003000_employee_chat.sql");
    assert.match(sql, /create table if not exists public\.employee_chat_messages/);
    assert.match(sql, /check \(role in \('founder', 'employee', 'system'\)\)/);
    assert.match(sql, /enable row level security/);
  });

  it("shared module enforces founder-only append and bare-kind → system", () => {
    const src = read("functions/_shared/employee-chat.ts");
    assert.match(src, /role: "founder"/);
    assert.match(src, /status: "recorded"/);
    assert.match(src, /forceRole: "system"/);
    assert.match(src, /objective_id: objectiveId/);
    assert.match(src, /mission is not targeted at this agent/);
    assert.match(src, /formatStoredVerdictChat/);
    assert.match(src, /Never treats worker `completed` as PASS/);
  });

  /* Executed, not read. This used to be two regexes over a code comment and
   * one doesNotMatch over one exact spelling, so `if (mission.status ===
   * "completed") { status = "applied"; }` passed every chat suite while a
   * reply citing a mission the worker merely reported done was shown as
   * applied (audit F139). A worker's `completed` is not a Verdict. */
  it("a cited mission is queued until a Verdict, whatever the worker reported; refused/failed is refused", async () => {
    const { verifyChatEffect } = await import(pathToFileURL(join(ROOT, "functions/_shared/employee-chat.ts")).href);
    const srFor = (mission) => ({
      from: () => {
        const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: mission, error: null }) };
        return q;
      },
    });
    const cases = [
      ["completed", "queued"], ["running", "queued"], ["queued", "queued"], ["leased", "queued"],
      ["refused", "refused"], ["failed", "refused"],
    ];
    for (const [missionStatus, expected] of cases) {
      const mission = { id: "m-1", workspace_id: "ws-1", agent_id: "agent-1", status: missionStatus };
      const r = await verifyChatEffect(srFor(mission), "ws-1", "agent-1", { mission_id: "m-1" });
      assert.equal(r.ok, true, `mission.status=${missionStatus}: ${JSON.stringify(r)}`);
      assert.equal(r.status, expected, `mission.status=${missionStatus} rendered as ${r.status}`);
    }
  });

  it("workspace Edge exposes list/append/effect with founder gate", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /action === "employee_chat_list"/);
    assert.match(src, /action === "employee_chat_append"/);
    assert.match(src, /action === "employee_chat_effect"/);
    assert.match(src, /client may only append founder messages/);
    assert.match(src, /from "\.\.\/_shared\/employee-chat\.ts"/);
  });
});

describe("verify writes one chat line after a stored Verdict", () => {
  it("verify imports appendStoredVerdictChat and does not fail the Verdict on chat error", () => {
    const src = read("functions/verify/index.ts");
    assert.match(src, /appendStoredVerdictChat/);
    assert.match(src, /agent_id/);
    assert.match(src, /must not unwind the Verdict/);
  });
});

describe("supabase Phase 3 OS slice", () => {
  it("objectives migration exists", () => {
    const sql = read("migrations/20260813010000_objectives_hire.sql");
    assert.match(sql, /create table if not exists public\.objectives/);
    assert.match(sql, /add column if not exists role_title/);
  });

  it("workspace exposes hire, objective, instruct, richer os", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /action === "hire_agent"/);
    assert.match(src, /action === "create_objective"/);
    assert.match(src, /action === "founder_instruct"/);
    assert.match(src, /buildOsBriefSnapshot/);
    assert.match(src, /"team" in snap/);
    assert.match(src, /action === "get" \|\| action === "list" \|\| action === "ensure"/);
  });

  it("React connect prefers Supabase Auth when project env is set", () => {
    const connect = read("../src/lib/connect.js");
    assert.match(connect, /supabaseProjectConfigured/);
    assert.match(connect, /createSupabaseAuthOsClient/);
  });

  it("Edge auth accepts user JWT mode", () => {
    const auth = read("functions/_shared/auth.ts");
    assert.match(auth, /user_jwt/);
    assert.match(auth, /auth\.getUser/);
    assert.match(auth, /workspaceForEmail/);
  });
});