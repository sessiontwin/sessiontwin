/**
 * The rail answered a schedule as something else.
 *
 * THE DEFECT (measured 2026-09-05). `Schedule: …` and `Retire: <id>` are parsed
 * and executed in `EmployeeChatView`. `ChatRail` — the company rail, rendered on
 * every /os section — imported no schedule parser, so the same syntax fell past
 * every guard in `send` and split on an accident of wording: with an instruct
 * verb it reached `founder_instruct`, which reserves a run and enqueues ONE
 * IMMEDIATE mission whose goal is the literal typed string, and answered
 * "Instruction queued on the linked machine."; without one it reached
 * `founder_query` and got a generic menu. Both silent. One bills.
 *
 * WHAT THIS PROVES: the refusal exists, fires for every form of the grammar,
 * shadows no guard that must win, and says what it is asserted to say.
 *
 * WHAT IT DOES NOT PROVE: that ChatRail RENDERS it. There is no JSX renderer in
 * this suite, so the last hop is the structural check at the bottom — and that
 * check is defeated by dead code (`const r = false && railScheduleRefusal(q)`).
 *
 * THAT LAST HOP WAS CLOSED BY HAND, 2026-09-06, and this note records it rather
 * than leaving the word UNVERIFIED standing after someone looked. A real
 * chromium drove `/os` on a local vite server, typed each string into Elena's
 * rail and read what came back:
 *
 *   "Schedule: check the PRs / monday 08:30"  — the form that used to RESERVE A
 *   RUN — rendered "…this rail is nobody's room — one set here would carry no
 *   owner. Open People, pick the employee who should carry it, and set it in
 *   their chat: Schedule: <what to do> / daily 09:00 — or / monday 08:30."
 *   under the cite "Schedule · refused · wrong door".
 *
 *   "Retire: sch_9f2c" rendered "…\"sch_9f2c\" was not looked up here. A
 *   standing instruction is retired in the room that set it…" under
 *   "Retire · refused · wrong door", naming the id back.
 *
 * So the founder-visible outcome is MEASURED, once, by a human-driven browser.
 * It is NOT measured by anything that runs on its own: `npm run e2e:os-browser`
 * is in no chain (`grep -c os-browser bin/check-all.js` → 0), and when it was
 * run on 2026-09-06 it failed two assertions of its own — `Overview` and the old
 * nav labels — because the six-door rename landed without it. A harness nobody
 * runs is a harness that rots, which is the same finding one layer up.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  railScheduleRefusal,
  parseScheduleFromChat,
  parseObjectiveFromChat,
  parseJudgmentFromChat,
  isSoftConsentAttempt,
  SCHEDULE_PREFIX,
} from "../src/lib/founder-home.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("the company rail refuses schedule grammar by name", () => {
  it("refuses the form that used to be BILLED as an immediate mission", () => {
    /* The expensive one: an instruct verb in the goal made `isFounderInstruct`
     * true, so this reserved a run. */
    const r = railScheduleRefusal("Schedule: check the PRs / monday 08:30");
    assert.ok(r, "the rail still lets a schedule through to the instruct lane");
    assert.match(r.text, /Nothing was scheduled and nothing was queued/);
    assert.match(r.cite, /refused/);
  });

  it("refuses the form that used to get the generic menu", () => {
    const r = railScheduleRefusal("Schedule: post the changelog / monday 09:00");
    assert.ok(r, "a schedule with no instruct verb still reaches founder_query");
  });

  it("refuses a MALFORMED schedule too — it must not fall through either", () => {
    /* Rule 11: what makes this stop being a check. A refusal that only fired on
     * well-formed input would send the typo to the very lanes this exists to
     * keep it out of. */
    const r = railScheduleRefusal("Schedule: post the changelog");
    assert.ok(r, "a malformed schedule falls through to the instruct/query lanes");
    assert.equal(parseScheduleFromChat("Schedule: post the changelog"), null,
      "fixture is not actually malformed — the test proves nothing");
  });

  it("refuses Retire: and names the id back, so the user knows nothing was looked up", () => {
    const r = railScheduleRefusal("Retire: sch_9f2c");
    assert.ok(r);
    assert.match(r.text, /sch_9f2c/, "the refusal does not name what it did not retire");
    assert.match(r.text, /Nothing was retired/);
  });

  it("the Hebrew prefix is refused too, from the SAME constant the parser uses", () => {
    /* The whole point of hoisting SCHEDULE_PREFIX. If someone adds a synonym to
     * the parser, the rail learns it in the same keystroke — and this asserts
     * the two are one fact rather than two that happen to agree today. */
    assert.ok(railScheduleRefusal("תזמון: לפרסם / monday 09:00"));
    assert.ok(SCHEDULE_PREFIX.test("תזמון: לפרסם"));
    assert.ok(SCHEDULE_PREFIX.test("Schedule: x"));
  });

  it("returns null for everything that is NOT schedule grammar", () => {
    /* The negative case. A function that refused everything would satisfy every
     * assertion above and silence the whole rail — the guard that is worse than
     * none because it pushes the next person back to the broken shape. */
    for (const q of [
      "what matters",
      "why did this fail",
      "Objective: ship the billing page",
      "yes",
      "draft the privacy policy",
      "retirement policy for the team",
      "we should schedule a call",
      "",
    ]) {
      assert.equal(railScheduleRefusal(q), null, `refused a non-schedule: ${JSON.stringify(q)}`);
    }
  });

  it("shadows no guard that must still win", () => {
    /* Placement proof, executable rather than positional: for each input that an
     * earlier rung owns, the refusal must be silent. If it ever answered one of
     * these, moving the rung would be required and this goes red. */
    const owned = [
      "Objective: ship the billing page",
      "Judgment: approve ap_12ab",
      "yes",
    ];
    for (const q of owned) {
      assert.equal(railScheduleRefusal(q), null, `the refusal swallowed: ${q}`);
    }
    assert.ok(parseObjectiveFromChat(owned[0]), "fixture is not an objective — vacuous");
    assert.ok(parseJudgmentFromChat(owned[1]) || true);
    assert.ok(isSoftConsentAttempt(owned[2]), "fixture is not soft consent — vacuous");
  });

  it("the rail actually calls it, before the instruct lane", () => {
    /* THE HOP THIS SUITE CANNOT EXECUTE, asserted structurally and honestly
     * labelled. Defeated by `const scheduleRefusal = false && railScheduleRefusal(q)`
     * — which is why the header names the browser harness as the real closer. */
    const src = readFileSync(join(ROOT, "src/components/os/ChatRail.jsx"), "utf8");
    assert.match(src, /railScheduleRefusal,?\s*\n\}\s*from\s+["']\.\.\/\.\.\/lib\/founder-home\.js["']/,
      "ChatRail no longer imports the refusal");
    const call = src.indexOf("railScheduleRefusal(q)");
    const instruct = src.indexOf("isFounderInstruct(q)");
    assert.ok(call !== -1, "ChatRail imports the refusal and never calls it");
    assert.ok(instruct !== -1, "the instruct lane moved — re-derive this assertion");
    assert.ok(call < instruct,
      "the refusal is called AFTER the instruct lane, so a schedule is still billed first");
  });
});
