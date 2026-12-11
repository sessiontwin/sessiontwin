/**
 * The company may tell their something closed — it may not pretend that is a
 * decision, and it may not take their word for it.
 *
 * THE GAP THIS CLOSES (2026-08-22): nothing notified the founder when an
 * objective was ACHIEVED. `notify` accepted `approval_id` and nothing else, so
 * the only way to reach their phone was to raise something that Needs You would
 * show as a question waiting on them.
 *
 * THE REFUSAL THAT CAME FIRST, AND WAS RIGHT: an earlier attempt stopped
 * because the fan-out (`pushApprovalToWorkspace`) hardcoded
 * `notificationForApproval(approval)`. Routing an objective through it would
 * have minted title "Needs you", tag `approval:<objective_id>`,
 * `data.approval_id = <objective_id>`, and a tap opening Needs You filtered to
 * an approval that does not exist — four false statements to the founder, from
 * one missing parameter. The payload is a parameter now (see push.test.mjs
 * §4c/§4d for the composed strings and the decrypted bytes); this file holds
 * the DOOR.
 *
 * The two things a door can get wrong:
 *   1. it announces an outcome the row does not have (§21 — the system never
 *      manufactures a PASS; §38 — objective success is on the never-fabricate
 *      list). The caller names an id; every claim comes from the row this
 *      function loads.
 *   2. it borrows the decision channel (§17 — ONE queue of things that require
 *      the founder, and this is not one of them; §15 — cognitive load is a
 *      product requirement).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const wp = await import(pathToFileURL(join(ROOT, "functions/_shared/web-push.ts")).href);

/** Comments may cite a rule; only code can break one. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

/**
 * Prose may cite a column name; only a real read of it is a second reader.
 * Blanks the contents of every string/template literal (delimiters and
 * length kept, so indices into the original text still line up) so a
 * `doesNotMatch` check on the result is a check on code, not on a message
 * a refusal happens to print to the founder.
 */
function stripStringLiterals(source) {
  return source
    .replace(/`(?:[^`\\]|\\.)*`/g, (m) => "`" + " ".repeat(m.length - 2) + "`")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, (m) => '"' + " ".repeat(m.length - 2) + '"')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, (m) => "'" + " ".repeat(m.length - 2) + "'");
}

/**
 * The matching close-paren for the `(` at `openIdx`, skipping parens that
 * appear inside string/template literals. Used to bound a `return json(...)`
 * call to exactly its own statement, so a sibling refusal's status code (or
 * a `blocked` object grown by a later commit) cannot be mistaken for this
 * one's — see the-check-that-ceased-to-exist: a fixed-width slice is a check
 * on byte offsets, not on the statement it claims to grade.
 */
function matchingParen(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === "\\") i++;
        i++;
      }
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** The exact `return json(...)` call reachable from `fromIdx` — not a slice of bytes after it. */
function refusalCall(block, fromIdx) {
  const jsonAt = block.indexOf("return json(", fromIdx);
  assert.ok(jsonAt >= fromIdx, "expected a return json(...) call at this refusal site");
  const openParen = jsonAt + "return json".length;
  const closeParen = matchingParen(block, openParen);
  assert.ok(closeParen > openParen, "the return json(...) call must be a balanced statement");
  return block.slice(jsonAt, closeParen + 1);
}

const NOTIFY = stripComments(read("functions/notify/index.ts"));

const SEND_AT = NOTIFY.indexOf('action === "send"');
const OBJECTIVE_AT = NOTIFY.indexOf('action === "send_objective"');
const UNKNOWN_AT = NOTIFY.indexOf("unknown action");
const APPROVAL_BLOCK = NOTIFY.slice(SEND_AT, OBJECTIVE_AT);
const OBJECTIVE_BLOCK = NOTIFY.slice(OBJECTIVE_AT, UNKNOWN_AT);

describe("the door exists, and it is a door onto objectives", () => {
  it("send_objective is a real branch, after send and before the unknown-action refusal", () => {
    assert.ok(SEND_AT > 0, "the approval door must still exist");
    assert.ok(OBJECTIVE_AT > SEND_AT, "the objective door must exist");
    assert.ok(UNKNOWN_AT > OBJECTIVE_AT, "and must be reachable — not after the catch-all");
  });

  it("it takes objective_id, and refuses a request that names none", () => {
    assert.match(OBJECTIVE_BLOCK, /const objectiveId = String\(body\.objective_id \|\| ""\)\.trim\(\)/);
    assert.match(OBJECTIVE_BLOCK, /if \(!objectiveId\) return json\(\{ error: "objective_id is required" \}, 400\)/);
  });

  it("the action is advertised, so a caller can discover it", () => {
    assert.match(NOTIFY, /actions: \["config", "send", "send_objective"\]/);
  });
});

describe("it reads the objective itself — the caller's claim is not evidence", () => {
  it("the row is loaded from the table, scoped to the caller's workspace", () => {
    const loadAt = OBJECTIVE_BLOCK.indexOf('.from("objectives")');
    assert.ok(loadAt > 0, "the branch must read the objectives table");
    const load = OBJECTIVE_BLOCK.slice(loadAt, loadAt + 400);
    assert.match(load, /\.eq\("id", objectiveId\)/);
    assert.match(
      load,
      /\.eq\("workspace_id", workspaceId\)/,
      "knowing an id must not reach another founder's phone",
    );
    assert.match(OBJECTIVE_BLOCK, /if \(!objective\) return json\(\{ error: "no such objective" \}, 404\)/);
  });

  it("every field the notification asserts is SELECTED — a gate cannot read a column nobody loaded", () => {
    const select = OBJECTIVE_BLOCK.match(/\.select\("([^"]+)"\)/);
    assert.ok(select, "the objective read must name its columns");
    const columns = select[1].split(",").map((c) => c.trim());
    for (const needed of ["id", "workspace_id", "statement", "status", "outcome_evidence"]) {
      assert.ok(columns.includes(needed), `notificationForObjective reads ${needed}; the select omits it`);
    }
  });

  it("nothing about the outcome is taken from the request body", () => {
    for (const forged of ["body.status", "body.verdict_ids", "body.achieved", "body.outcome_evidence", "body.statement"]) {
      assert.ok(
        !OBJECTIVE_BLOCK.includes(forged),
        `${forged} would let a caller assert its own success — the row is the only source`,
      );
    }
    /* The only thing the caller supplies is which row to look at. */
    const fromBody = OBJECTIVE_BLOCK.match(/body\.[a-z_]+/g) || [];
    assert.deepEqual([...new Set(fromBody)], ["body.objective_id"]);
  });

  it("it writes nothing — notify has never been a way to change state", () => {
    assert.doesNotMatch(OBJECTIVE_BLOCK, /\.insert\(|\.update\(|\.upsert\(|\.delete\(/);
    assert.doesNotMatch(OBJECTIVE_BLOCK, /status: "achieved"/, "this door never sets a status, it reads one");
  });
});

/**
 * Both refusals below also carry `blocked: { missing, why, do }` (added
 * 507a1bc, the shape every founder-actionable refusal in this plane uses).
 * That shape is pinned, key by key, by
 * a-refusal-the-founder-cannot-act-on-is-not-a-refusal.test.mjs — this file
 * does not re-pin it; it only asserts the status code and reason each
 * `blocked` object now sits next to.
 */
describe("an unachieved or unevidenced objective is refused, not softened", () => {
  it("a status that is not achieved is a 4xx", () => {
    assert.match(OBJECTIVE_BLOCK, /if \(status !== OBJECTIVE_ACHIEVED_STATUS\) \{/);
    const at = OBJECTIVE_BLOCK.indexOf("if (status !== OBJECTIVE_ACHIEVED_STATUS)");
    /* Bound to this statement's own return json(...) — not a fixed byte
     * window, so a `blocked` object grown between the reason and the status
     * code cannot push the 409 out of view while it is still there. */
    const call = refusalCall(OBJECTIVE_BLOCK, at);
    assert.match(call, /reason: "not_achieved"/);
    assert.match(
      call,
      /\}, 409\)$/,
      "the 409 must close THIS refusal's own json(...) call, not a 200 with sent: 0",
    );
    assert.match(call, /sent: 0/, "and it must say plainly that nothing was sent");
  });

  it("achieved with no verdict cited is also a 4xx", () => {
    const at = OBJECTIVE_BLOCK.indexOf("if (!verdictIds.length)");
    assert.ok(at > 0, "the branch must require outcome_evidence.verdict_ids");
    const call = refusalCall(OBJECTIVE_BLOCK, at);
    assert.match(call, /reason: "no_verdict_evidence"/);
    assert.match(call, /\}, 409\)$/, "the 409 must close THIS refusal's own json(...) call");
    assert.match(call, /sent: 0/);
  });

  it("both refusals DOMINATE the fan-out — an unevidenced objective never reaches a device", () => {
    const statusAt = OBJECTIVE_BLOCK.indexOf("if (status !== OBJECTIVE_ACHIEVED_STATUS)");
    const evidenceAt = OBJECTIVE_BLOCK.indexOf("if (!verdictIds.length)");
    const pushAt = OBJECTIVE_BLOCK.indexOf("pushObjectiveToWorkspace(sr, workspaceId, objective)");
    assert.ok(pushAt > 0, "the branch must still deliver for an evidenced objective");
    assert.ok(statusAt > 0 && statusAt < pushAt, "the status gate must precede the fan-out");
    assert.ok(evidenceAt > 0 && evidenceAt < pushAt, "the evidence gate must precede the fan-out");
  });

  it("the gates use the shared predicate's own reader, not a second hand-rolled one", () => {
    assert.match(
      NOTIFY,
      /import \{[\s\S]*?objectiveVerdictIds[\s\S]*?\} from "\.\.\/_shared\/web-push\.ts"/,
      "the door must read evidence the same way the composer does",
    );
    /* Code, not prose: a refusal is allowed to SAY "outcome_evidence.verdict_ids"
     * to the founder (the `blocked.why` strings do); it is not allowed to READ
     * it. Blank the string/template literal contents first so a message about
     * the column doesn't get mistaken for a second hand-rolled reader of it. */
    assert.doesNotMatch(
      stripStringLiterals(OBJECTIVE_BLOCK),
      /outcome_evidence\?\.|outcome_evidence\./,
      "reaching into the jsonb here would be a second reader that can drift from the composer's",
    );
    /* And the two agree, evaluated for real. */
    const achieved = {
      id: "o1",
      workspace_id: "ws1",
      statement: "Close the September books",
      status: "achieved",
      outcome_evidence: { verdict_ids: ["v1"] },
    };
    assert.equal(wp.isEvidencedAchievedObjective(achieved), true);
    assert.deepEqual(wp.objectiveVerdictIds(achieved), ["v1"]);
    assert.equal(wp.isEvidencedAchievedObjective({ ...achieved, status: "executing" }), false);
    assert.equal(wp.isEvidencedAchievedObjective({ ...achieved, outcome_evidence: {} }), false);
  });
});

describe("it is gated like the approval door, and channelled unlike it", () => {
  it("the same owner gate, named the same action — not a weaker one", () => {
    const gate = /requireOwnerMutation\(auth, "start_machine_mission", workspace\)/;
    assert.match(APPROVAL_BLOCK, gate, "the approval door's gate is the reference");
    assert.match(OBJECTIVE_BLOCK, gate, "the objective door must not invent a looser gate");
    const gateAt = OBJECTIVE_BLOCK.search(gate);
    const loadAt = OBJECTIVE_BLOCK.indexOf('.from("objectives")');
    assert.ok(gateAt >= 0 && gateAt < loadAt, "the caller is checked before the row is read");
  });

  it("the two doors do not cross: neither calls the other's fan-out", () => {
    assert.ok(APPROVAL_BLOCK.includes("pushApprovalToWorkspace(sr, workspaceId, approval)"));
    assert.ok(!APPROVAL_BLOCK.includes("pushObjectiveToWorkspace"));
    assert.ok(OBJECTIVE_BLOCK.includes("pushObjectiveToWorkspace(sr, workspaceId, objective)"));
    assert.ok(!OBJECTIVE_BLOCK.includes("pushApprovalToWorkspace"));
  });

  it("the objective door never touches the founder-blocking predicate", () => {
    /* payment and judgment are what may INTERRUPT them (judgment.ts). An
     * objective that closed asks nothing of them, so it must not be able to
     * reach that channel by consulting — or claiming — that predicate. */
    assert.ok(
      !OBJECTIVE_BLOCK.includes("isFounderBlockingApproval"),
      "an objective is not an approval and must not be graded as one",
    );
    assert.ok(APPROVAL_BLOCK.includes("isFounderBlockingApproval"), "the approval gate must still be there");
  });

  it("nothing in the branch mints the decision title or the decision path", () => {
    for (const decisionOnly of ["Needs you", "needs-you", "NOTIFICATION_TITLE", "NEEDS_YOU_PATH", "approval_id"]) {
      assert.ok(
        !OBJECTIVE_BLOCK.includes(decisionOnly),
        `the objective door must not carry ${decisionOnly}`,
      );
    }
  });

  it("an unconfigured push still answers 503 here, and never invents a count", () => {
    /* Debt E9 (2026-09-29): the inline `fanout.configured ? 200 : 503` is now
     * `fanoutHttpStatus` in web-push.ts, whose 503s push.test.mjs grades by
     * behaviour. This door must take its status from it. */
    assert.match(OBJECTIVE_BLOCK, /\}, fanoutHttpStatus\(fanout\)\);/);
    assert.doesNotMatch(OBJECTIVE_BLOCK, /sent:\s*(true|[1-9])/, "a hardcoded delivery count is a fabrication");
    assert.match(OBJECTIVE_BLOCK, /publicFanout\(fanout\)/, "endpoints are device addresses — never echoed");
  });
});
