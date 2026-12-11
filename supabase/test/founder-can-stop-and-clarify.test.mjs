/**
 * The founder can STOP an outcome, and can say what success means.
 *
 * `src/lib/os-api.js` has sent `cancel_objective` and `clarify_objective`
 * since the Objectives surface shipped. The Supabase plane answered
 * `unknown action: …` (400) to every one of them: on the live plane the only
 * exit an objective had was `advance` closing it from a verdict, and the only
 * answer to a `no_target` block was to state the objective again. A founder
 * could start work the user could not stop, and could not answer the one question
 * the Super Agent asked them.
 *
 * These tests hold the two handlers to the laws that make them safe:
 *
 *   · Cancelling is NOT achieving. It writes `status: "cancelled"` and a
 *     sentence, and deliberately writes NO `outcome_evidence` — that field is
 *     the audit wire for a close a stranger can recompute (migration
 *     20260821090000), and a founder pressing Stop is not a recomputation.
 *     `advance`'s observe close stays its only writer. (§21)
 *   · Neither handler claims to have stopped a live tool session. Missions
 *     already leased by a machine keep running under the Runtime; the answer
 *     COUNTS them from rows and says so, and says nothing when the count
 *     could not be read. (§38 — Unknown is not zero.)
 *   · A terminal objective refuses both. Rewriting what success meant for an
 *     outcome that already ended would rewrite the record of whether it was
 *     reached.
 *   · Both are owner mutations, and both re-check the status in the WHERE of
 *     the write itself, so a tick that closed the objective between the read
 *     and the write WINS rather than being overwritten.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const SRC = read("functions/workspace/index.ts");

/** The handler body for one action, from its `if` to the next one. */
function branch(action) {
  const start = SRC.indexOf(`if (action === "${action}")`);
  assert.notEqual(start, -1, `no handler for ${action} — the UI's call would 400`);
  const rest = SRC.slice(start + 10);
  const next = rest.indexOf('if (action === "');
  return next === -1 ? rest : rest.slice(0, next);
}

describe("the actions the UI sends exist on the plane it sends them to", () => {
  it("cancel_objective and clarify_objective are handled", () => {
    assert.match(SRC, /if \(action === "cancel_objective"\)/);
    assert.match(SRC, /if \(action === "clarify_objective"\)/);
  });

  it("the client really does send them, by these names", () => {
    const api = read("../src/lib/os-api.js");
    assert.match(api, /action:\s*"cancel_objective"/);
    assert.match(api, /action:\s*"clarify_objective"/);
  });
});

describe("cancel_objective — stopping is not achieving", () => {
  const body = branch("cancel_objective");

  it("is an owner mutation, not something a machine credential can do", () => {
    assert.match(body, /requireOwnerMutation\(auth, action, workspace\)/);
  });

  it("writes cancelled and a sentence — and no verdict, no outcome_evidence", () => {
    assert.match(body, /status:\s*"cancelled"/);
    assert.match(body, /outcome_summary/);
    assert.doesNotMatch(body, /outcome_evidence/, "a founder pressing Stop mints no evidence");
    assert.doesNotMatch(body, /verdict/i, "cancelling never touches a verdict");
    assert.doesNotMatch(body, /status:\s*"achieved"/);
  });

  it("refuses an objective that already ended", () => {
    assert.match(body, /TERMINAL_OBJECTIVE_STATUSES\.includes\(currentStatus\)/);
    assert.match(body, /409/);
  });

  it("scopes every read and write to this workspace", () => {
    const scoped = body.match(/\.eq\("workspace_id", workspaceId\)/g) || [];
    assert.ok(scoped.length >= 3, `expected the objective read, the write and the mission count to be scoped; saw ${scoped.length}`);
  });

  it("lets a racing tick win instead of overwriting a real outcome", () => {
    assert.match(body, /\.in\("status", \[\.\.\.OPEN_OBJECTIVE_STATUSES\]\)/);
  });

  it("counts missions still running from rows, and says nothing when it cannot", () => {
    assert.match(body, /from\("missions"\)/);
    assert.match(body, /\.eq\("status", "running"\)/);
    assert.match(body, /inFlightErr \? null :/, "a failed read must be null, never 0");
    assert.match(body, /runningCount == null/);
    assert.match(body, /mission read failed/);
  });

  it("does not claim to have stopped what a machine is already running", () => {
    assert.match(body, /keep running under the Runtime/);
    assert.doesNotMatch(body, /killed|terminated|stopped the mission/i);
  });
});

describe("clarify_objective — naming success, and starting nothing", () => {
  const body = branch("clarify_objective");

  it("is an owner mutation — direction is the founder's job", () => {
    assert.match(body, /requireOwnerMutation\(auth, action, workspace\)/);
  });

  it("requires a target and asks the question in words", () => {
    assert.match(body, /target is required/);
    assert.match(body, /what would be true if this succeeded/);
  });

  it("writes the target and nothing else that could start work", () => {
    /* 2026-10-03: was `target\.slice\(0, 500\)`. Every free-text cut on this
     * plane moved to `sliceChars` (a-cut-through-free-text-is-by-character);
     * the pin follows the same expression, by character. */
    assert.match(body, /target: sliceChars\(target, 500\)/);
    assert.doesNotMatch(body, /from\("missions"\)\s*\n?\s*\.insert/);
    assert.doesNotMatch(body, /reserve_mission_run/);
    assert.match(body, /Nothing has run yet/);
  });

  it("only un-blocks from blocked — it invents no other transition", () => {
    assert.match(body, /if \(statusNow === "blocked"\) patch\.status = "planning"/);
  });

  it("refuses to redefine success for an objective that already ended", () => {
    assert.match(body, /TERMINAL_OBJECTIVE_STATUSES\.includes\(statusNow\)/);
    assert.match(body, /its definition of success cannot change/);
  });

  it("lets a racing tick win", () => {
    assert.match(body, /\.in\("status", \[\.\.\.OPEN_OBJECTIVE_STATUSES\]\)/);
  });
});
