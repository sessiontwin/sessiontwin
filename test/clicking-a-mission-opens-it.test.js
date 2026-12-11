/**
 * CLICKING A MISSION ON THE WORK SCREEN OPENED NOTHING.
 *
 * Two shapes carry a mission to the client and they name its identity
 * differently:
 *
 *   · `snapshot.missions` — raw rows from the `os` handler's select. The column
 *     is `id`. There is no `mission_id` column on `public.missions`, so no
 *     select could produce one.
 *   · `snapshot.mission_cards` — rebuilt in `buildOsBriefSnapshot`, which stamps
 *     `mission_id: m.id` with a comment saying it is there "because MissionsView
 *     keys and opens rows by it while the raw rows carry only `id`".
 *
 * MissionsView is handed the FIRST one (OS.runtime.jsx passes
 * `missions={snapshot.missions || []}`) and reads the SECOND one's name. So for
 * every row `m.mission_id` is undefined:
 *
 *   · `key={m.mission_id}` — every row shares the same undefined key
 *   · `onOpenMission?.(m.mission_id)` — fires with undefined, OS.runtime runs
 *     `setSelectedMissionId(undefined); setSection("mission")`, and the detail
 *     pane is guarded `section === "mission" && selectedMissionId` — false. The
 *     list is replaced by an empty pane. No mission, no error, no way back but
 *     Escape or the nav.
 *   · `team.find((t) => t.mission_id === m.mission_id)` — team cards DO carry a
 *     real `mission_id`, so the owner never matches and the per-row Chat button
 *     never appears for any mission.
 *
 * The same click works from Overview and the Brief, which are wired to
 * `mission_cards`. The user sees one screen open a mission and another dead-end on
 * the same row.
 *
 * THE ANSWER ALREADY EXISTED, TWICE, INLINE. `missionSummary` in OS.runtime.jsx
 * matches `m.id === id || m.mission_id === id`, and `verdictLabels` in
 * objective-presentation.js does `card.mission_id != null ? … : card.id`. Both
 * are the same rule written by hand at the point of use, and the third place
 * that needed it did not have it. It is one exported helper now.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { missionIdOf } from "../src/lib/os-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const edge = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/os-brief-edge.ts")).href
);

const ID = "1af99a8e-1d77-4b6a-95bf-398f0b377b0e";

/** Exactly the columns the `os` handler selects, plus the evidence it merges. */
const OS_ROW = Object.freeze({
  id: ID,
  status: "running",
  goal: "Close the runCommand budget",
  title: "Close the runCommand budget",
  kind: "machine_queue",
  repo: "acme/billing",
  agent_id: "a1",
  created_at: "2026-08-24T10:00:00.000Z",
  updated_at: "2026-08-24T10:00:00.000Z",
  executor: "cli://claude-code",
  objective_id: null,
  source: "cli",
  claim_count: 0,
  lease_holder: null,
  leased_at: null,
  step_count: 2,
});

describe("PREMISE — the two shapes name the identity differently", () => {
  it("the raw os row carries `id` and no `mission_id`", () => {
    assert.equal(OS_ROW.id, ID);
    assert.equal("mission_id" in OS_ROW, false);
    // And the select really is a column list with no mission_id in it.
    const src = read("supabase/functions/workspace/index.ts");
    const at = src.indexOf("const { data: missionsForJudgment");
    assert.ok(at > 0, "HARNESS: the os missions select was not found");
    assert.doesNotMatch(src.slice(at, at + 800), /mission_id/);
  });

  it("the mission card carries `mission_id`, stamped for this very screen", () => {
    const [card] = edge.buildOsBriefSnapshot({ missions: [OS_ROW] }).mission_cards;
    assert.equal(card.mission_id, ID);
    assert.equal(card.id, ID);
  });

  it("and the Work screen is handed the raw rows, not the cards", () => {
    const runtime = read("src/pages/OS.runtime.jsx");
    const at = runtime.indexOf("<MissionsView");
    assert.ok(at > 0, "HARNESS: MissionsView is no longer rendered here");
    assert.match(runtime.slice(at, at + 200), /missions=\{snapshot\.missions/);
  });
});

describe("one identity, whichever shape the row arrived in", () => {
  it("THE DEFECT: a raw os row has an identity and it is not undefined", () => {
    assert.equal(missionIdOf(OS_ROW), ID);
    assert.notEqual(missionIdOf(OS_ROW), undefined);
  });

  it("a mission card answers the same id", () => {
    const [card] = edge.buildOsBriefSnapshot({ missions: [OS_ROW] }).mission_cards;
    assert.equal(missionIdOf(card), ID);
    assert.equal(missionIdOf(card), missionIdOf(OS_ROW), "card and row must open the same mission");
  });

  it("a team card matches the mission it owns, from either side", () => {
    const teamCard = { agent_id: "a1", mission_id: ID };
    assert.equal(missionIdOf(teamCard), missionIdOf(OS_ROW));
  });

  it("no id is null, never a string that looks like one", () => {
    for (const bad of [null, undefined, {}, { id: null }, { mission_id: "" }, { id: "  " }]) {
      assert.equal(missionIdOf(bad), null, JSON.stringify(bad));
    }
    // §38: absent is absent. A caller must be able to tell "no mission" from an id.
    assert.notEqual(missionIdOf({}), "undefined");
  });

  it("`mission_id` wins when both are present and disagree", () => {
    // The card stamps mission_id from the row's own id, so they agree in
    // practice; if a producer ever disagreed, the field named for the purpose
    // is the one to trust.
    assert.equal(missionIdOf({ id: "row", mission_id: "card" }), "card");
  });
});

describe("the Work screen opens what it renders", () => {
  const view = read("src/components/os/views/MissionsView.jsx");
  /* Comments describe the defect and name the old expression, so the code check
   * below reads the code. Asserting over a file that documents what it stopped
   * doing is how a guard starts failing on its own explanation. */
  const code = view.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  it("the row's key, its click and its owner lookup all go through the helper", () => {
    assert.match(view, /import \{[^}]*missionIdOf[^}]*\} from "\.\.\/\.\.\/\.\.\/lib\/os-presentation\.js"/);
    assert.doesNotMatch(
      code,
      /\bm\.mission_id\b/,
      "a bare m.mission_id is back — undefined for every raw os row",
    );
    // The identity is derived once per row and then used; assert the derivation
    // and every consumer of it, not one particular spelling of the expression.
    assert.match(code, /const missionId = missionIdOf\(m\);/);
    assert.match(code, /key=\{missionId\}/);
    assert.match(code, /onOpenMission\?\.\(missionId\)/);
    assert.match(code, /missionIdOf\(t\) === missionId/, "the owner lookup still compares raw field names");
  });

  it("the id the click sends is the one the detail pane is guarded on", () => {
    const runtime = read("src/pages/OS.runtime.jsx");
    // `section === "mission" && selectedMissionId` — an undefined id renders
    // nothing at all, which is the blank pane this file is about.
    assert.match(runtime, /section === "mission" && selectedMissionId/);
    // And the summary lookup accepts both names, so the pane finds its row.
    assert.match(runtime, /missionIdOf\(m\) === id|m\.mission_id === id/);
  });
});
