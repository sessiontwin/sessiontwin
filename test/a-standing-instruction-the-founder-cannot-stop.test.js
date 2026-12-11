/**
 * A standing instruction the founder cannot stop.
 *
 * THE DEFECT (measured 2026-09-04). After creating a standing instruction,
 * `EmployeeChatView` replied "Retire it any time from Schedules." There is no
 * Schedules screen. There is no route named Schedules. `listSchedules` and
 * `retireSchedule` sat in `lib/os-api.js` with **zero importers** — and behind
 * them the edge action `schedule_retire`, its `_shared/iam.ts` entry, and a
 * server that deactivates rather than deletes so "why did this run on a
 * Thursday" stays answerable. Every part existed. Nothing called them.
 *
 * That is this repository's named defect class, in `stwin/CLAUDE.md`: it
 * "builds mechanisms reliably and wires them unreliably." Here the missing
 * wire meant a governed runtime told its founder the user could stop a recurring
 * instruction and gave them no way to do it — which is a governance defect, not
 * a copy defect, and it is why this suite checks the caller and not the text.
 *
 * WHAT THIS PROVES: the two API functions have a real caller, the retire
 * grammar parses, and the sentence no longer names a screen that is not there.
 * WHAT IT DOES NOT PROVE: that a retire round-trip succeeds against the live
 * plane. No suite here can reach it; that is UNVERIFIED until someone retires
 * a real schedule and watches `active` go false.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isRetireScheduleRequest, parseRetireScheduleCommand } from "../src/lib/founder-home.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const VIEW = `${ROOT}src/components/os/views/EmployeeChatView.jsx`;
const view = readFileSync(VIEW, "utf8");

describe("a standing instruction the founder cannot stop", () => {
  it("the view file is really the one being read", () => {
    /* Rule 11. An empty or moved file would make every grep below pass by
     * finding nothing to contradict — except they assert presence, so state
     * the precondition anyway rather than rely on that asymmetry. */
    assert.ok(view.length > 1000, "EmployeeChatView.jsx is missing or truncated; this suite is grading nothing");
    assert.match(view, /createSchedule/, "this view no longer creates schedules — re-derive whether it should still retire them");
  });

  it("both retire APIs are CALLED, not merely imported", () => {
    /* The first version of this test matched the bare name and passed with
     * the whole handler deleted — the import line alone satisfied it. That is
     * the defect this suite exists for, reproduced inside the guard against
     * it: an unwired mechanism and an unwired check look identical from the
     * outside. Caught by deleting the handler and watching only one assertion
     * go red. So: strip the import block, then require a call. */
    const body = view.replace(/^import[\s\S]*?from\s+["'][^"']+["'];$/gm, "");
    for (const fn of ["listSchedules", "retireSchedule"]) {
      assert.match(body, new RegExp(`\\b${fn}\\s*\\(`),
        `${fn} is imported but never called. It reaches a working edge action; with no CALL the founder ` +
        `cannot stop a recurring instruction, and an import satisfies a grep while changing nothing.`);
    }
  });

  it("the reply no longer sends them to a screen that does not exist", () => {
    assert.doesNotMatch(view, /from Schedules/,
      "the chat is pointing at a Schedules screen again. There is no such route — grep src/App.jsx before restoring this.");
  });

  it("the retire grammar reads like the Approve grammar already in this chat", () => {
    assert.equal(parseRetireScheduleCommand("Retire: a1b2c3d4"), "a1b2c3d4");
    assert.equal(parseRetireScheduleCommand("retire: A1B2"), "A1B2", "case-insensitive verb, case-preserved id");
    assert.equal(parseRetireScheduleCommand("retire the schedule"), "", "a request is not a command");
    assert.equal(parseRetireScheduleCommand(""), "");
    assert.equal(parseRetireScheduleCommand(null), "");
  });

  it("asking to see or stop them is recognised, and ordinary sentences are not", () => {
    for (const yes of [
      "schedules", "standing instructions", "stop the standing instruction",
      "retire schedule", "cancel schedules", "what schedules do i have?",
    ]) assert.equal(isRetireScheduleRequest(yes), true, yes);

    /* The half that matters. A predicate loose enough to swallow real work
     * would silently turn a mission request into a list of schedules — the
     * failure would look like the employee ignoring them. */
    for (const no of [
      "stop", "", null, "write me a schedule for the week",
      "schedule a post for Thursday", "why did this run on a Thursday",
      "retire the engineer",
    ]) assert.equal(isRetireScheduleRequest(no), false, JSON.stringify(no));
  });

  it("the confirmation repeats the server's caveat instead of implying a clean stop", () => {
    /* The server keeps already-enqueued work running and says so in `kept`.
     * A founder who reads "retired" and then watches a run land was told
     * wrong, so the honest half must survive in the view. */
    assert.match(view, /keeps running/,
      "the retire confirmation no longer carries the server's caveat that work already enqueued keeps running");
  });
});
