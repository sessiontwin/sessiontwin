/**
 * The Work window may not hide what Needs You asks about.
 *
 * The measured defect (2026-09-28): os/brief windowed the mission list with
 * `rowInWindow` alone — "updated or created since X". A mission that went
 * silent is exactly the row that did not move, so its `updated_at` is as old as
 * its last check-in. Needs You asked them to stop "a mission [that] has been
 * running for 8445 minutes" and the Work window beside it, windowed to a day,
 * did not contain that mission. The user was asked to act on work the screen hid.
 *
 * Also: the capped read is the newest 80 by created_at, so a six-day-old
 * silent mission in a busy workspace was not even LOADED. The handler now
 * reads the approval-named missions the capped read missed.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.parse("2026-09-28T12:00:00.000Z");
const HOUR = 3_600_000;
const ago = (ms) => new Date(NOW - ms).toISOString();
const SINCE = ago(24 * HOUR);

let edge;
let src;
before(async () => {
  edge = await import(pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href);
  src = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
});

const OLD = ago(8445 * 60_000);
const silent = { id: "m-silent", status: "running", created_at: OLD, updated_at: OLD };
const oldDone = { id: "m-done", status: "completed", created_at: OLD, updated_at: OLD };
const oldFailedAsked = { id: "m-asked", status: "failed", created_at: OLD, updated_at: OLD };
const fresh = { id: "m-fresh", status: "completed", created_at: ago(HOUR), updated_at: ago(HOUR) };
const staleApproval = { id: "a-1", mission_id: "m-silent", answered: false };
const askedApproval = { id: "a-2", mission_id: "m-asked", answered: false };
const answeredApproval = { id: "a-3", mission_id: "m-done", answered: true };

describe("missionsForWorkWindow", () => {
  it("keeps a silent running mission inside a one-day window", () => {
    const ids = edge.missionsForWorkWindow([silent, fresh], SINCE, [staleApproval]).map((m) => m.id);
    assert.ok(ids.includes("m-silent"), `the mission Needs You asks about is hidden: ${ids}`);
    assert.ok(ids.includes("m-fresh"));
  });

  it("keeps an open mission even when no approval names it (in flight is in flight)", () => {
    const ids = edge.missionsForWorkWindow([silent], SINCE, []).map((m) => m.id);
    assert.deepEqual(ids, ["m-silent"]);
  });

  it("keeps a settled mission an unanswered approval names", () => {
    const ids = edge.missionsForWorkWindow([oldFailedAsked], SINCE, [askedApproval]).map((m) => m.id);
    assert.deepEqual(ids, ["m-asked"]);
  });

  it("still drops an old settled mission nobody is asking about — the window still cuts", () => {
    const ids = edge.missionsForWorkWindow([oldDone, fresh], SINCE, [answeredApproval]).map((m) => m.id);
    assert.deepEqual(ids, ["m-fresh"], "an answered approval pins nothing");
  });

  it("no window keeps everything", () => {
    assert.equal(edge.missionsForWorkWindow([oldDone, silent, fresh], null, []).length, 3);
  });

  it("openApprovalMissionIds: unanswered only, deduped, no blanks", () => {
    assert.deepEqual(
      edge.openApprovalMissionIds([
        staleApproval, answeredApproval, askedApproval,
        { id: "a-4", mission_id: "m-silent", answered: false },
        { id: "a-5", mission_id: null, answered: false },
      ]),
      ["m-silent", "m-asked"],
    );
  });
});

describe("wired: os/brief windows the Work list through missionsForWorkWindow", () => {
  it("the handler calls missionsForWorkWindow with the approvals, not rowInWindow alone", () => {
    assert.match(src, /const missions = missionsForWorkWindow\(\s*missionsLoaded,\s*windowSince,/);
    assert.doesNotMatch(src, /missionsLoaded\.filter\([^)]*rowInWindow/);
  });

  it("the handler reads the approval-named missions the capped read missed", () => {
    assert.match(src, /openApprovalMissionIds\(/);
    assert.match(src, /\.in\("id", askedAboutIds\)/);
    const block = src.slice(src.indexOf("const askedAboutIds"), src.indexOf("const missionsLoaded = ["));
    assert.match(block, /\.eq\("workspace_id", workspaceId\)/, "the extra read must stay workspace-scoped");
  });
});
