/**
 * The outcome finished, and the user is told — once.
 *
 * `notify send_objective` composes an honest informational push for an
 * achieved objective, but nothing called it: `advance` wrote the terminal
 * close and the founder learned about it only by opening the app. The whole
 * promise (§7 — the user is not the polling loop) was one call short.
 *
 * WHERE the call goes is the load-bearing decision, not whether it exists.
 * `notify send_objective` is a door anyone may knock on twice, and it holds no
 * "already announced" flag — it cannot, because `notify` writes nothing and
 * the tests forbid it writing. The close, by contrast, happens exactly once:
 * the update carries `.in("status", OPEN)`, so the second tick matches no row
 * and never reaches the announcement. Putting the push at the transition makes
 * the transition itself the re-send guard.
 *
 * The push must stay a courtesy, never a summons: low urgency is pinned inside
 * `pushObjectiveToWorkspace`, and the founder-blocking approval kinds remain
 * the only things that buzz them as a decision.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const SRC = read("functions/workspace/index.ts");
const push = await import(pathToFileURL(join(ROOT, "functions/_shared/web-push.ts")).href);

/** The close block: from the terminal update to the `closed.push` that ends it. */
const closeBlock = (() => {
  const start = SRC.indexOf('status: closeDecision.to,');
  const end = SRC.indexOf("continue;", SRC.indexOf("closed.push({", start));
  assert.ok(start !== -1 && end > start, "the terminal close block moved");
  return SRC.slice(start, end);
})();

describe("advance announces the close it just wrote", () => {
  it("calls the objective push, not the approval one", () => {
    assert.match(closeBlock, /pushObjectiveToWorkspace\(sr, workspaceId,/);
    assert.doesNotMatch(closeBlock, /pushApprovalToWorkspace/);
  });

  it("announces the verdict ids it just closed on — not the caller's word", () => {
    assert.match(closeBlock, /verdict_ids: closeDecision\.verdict_ids/);
    assert.match(closeBlock, /status: closeDecision\.to/);
  });

  it("a push failure cannot unwind a close that is already written", () => {
    assert.match(closeBlock, /try \{[\s\S]*pushObjectiveToWorkspace[\s\S]*\} catch/);
    assert.match(closeBlock, /not_sent:/);
  });

  it("reports what the phone actually did — never a silent success", () => {
    assert.match(closeBlock, /notified: closeNotified/);
    assert.match(closeBlock, /fan\.configured \? fan\.sent > 0 : "not_configured"/);
  });
});

describe("it can only fire once", () => {
  it("the close update is guarded to open statuses, so a second tick never reaches it", () => {
    assert.match(closeBlock, /\.in\("status", OPEN\)/);
    const guard = closeBlock.indexOf('.in("status", OPEN)');
    const announce = closeBlock.indexOf("pushObjectiveToWorkspace");
    assert.ok(guard !== -1 && announce > guard, "the announcement must sit AFTER the guarded write");
  });

  it("and after a write that matched no row, the tick continues without announcing", () => {
    const bail = closeBlock.indexOf("if (closeErr || !closedRow)");
    assert.notEqual(bail, -1, "the failed-close bail must be in this block");
    assert.match(closeBlock.slice(bail), /continue;/);
    assert.ok(bail < closeBlock.indexOf("pushObjectiveToWorkspace"),
      "a close that wrote no row must return before the announcement");
  });
});

describe("it is a courtesy, not a summons", () => {
  it("low urgency is pinned inside the function, not at this call site", () => {
    const web = read("functions/_shared/web-push.ts");
    assert.match(
      web,
      /export async function pushObjectiveToWorkspace[\s\S]{0,600}urgency: PUSH_URGENCY\.informational/,
    );
    /* Code only — the comment beside the call explains the pinning and would
     * otherwise match. A caller that passed `urgency:` could promote a
     * courtesy into a buzz. */
    const code = closeBlock.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(code, /urgency\s*:/, "the caller must not get to choose");
  });

  it("an objective with no verdict ids is refused by the composer, not announced", () => {
    assert.throws(
      () => push.notificationForObjective({
        id: "o1", workspace_id: "w1", statement: "Ship it",
        status: "achieved", outcome_evidence: { verdict_ids: [] },
      }),
      /verdict|evidence/i,
    );
  });

  it("the composed notification asks for nothing and claims no PASS", () => {
    const note = push.notificationForObjective({
      id: "o1", workspace_id: "w1", statement: "Ship it",
      status: "achieved", outcome_evidence: { verdict_ids: ["v1"] },
    });
    assert.equal(note.tag, "objective:o1");
    assert.doesNotMatch(note.title, /needs you/i);
    assert.doesNotMatch(String(note.body), /PASS/);
    assert.ok(!note.actions, "no approve/deny buttons on something that is not a decision");
    assert.match(String(note.data?.url || ""), /view=objective/);
  });
});

describe("an unreadable push never invents a decision", () => {
  const sw = read("../public/sw.js");
  const fallback = sw.slice(sw.indexOf("const PUSH_FALLBACK"), sw.indexOf('addEventListener("push"'));

  it("the fallback does not say Needs you", () => {
    assert.doesNotMatch(fallback, /Needs you/);
    assert.doesNotMatch(fallback, /decision/i);
  });

  it("and does not borrow the approval tag or the Needs You queue", () => {
    const handler = sw.slice(sw.indexOf('addEventListener("push"'));
    assert.doesNotMatch(handler, /note\.tag \|\| "approval"/);
    assert.doesNotMatch(handler, /note\.data \|\| \{ url: "\/os\?view=needs-you" \}/);
  });
});
