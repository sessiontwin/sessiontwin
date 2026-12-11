/**
 * Brief is a look floor + one waiting card + Now (work, not people).
 *
 * The Sept 2 IA was written into a comment and a canvas, then the JSX kept
 * mapping every hire and every judgment. This file is the barrier.
 *
 * THE PROPERTY: a live-plane roster of many hired cards with no run_state
 * / activity must not become a yearbook of "Waiting on you", and the
 * remainder must be named, never dropped.
 *
 * What input makes this stop being a check rather than fail:
 *   · LOOK_FLOOR stays 4 but hired.map returns — the cap is theatre
 *   · lookFloor().hidden is computed and never printed — silent drop
 *   · deskStatus exists and the floor still calls employeeState's fallback
 *
 * Mutation: restore hired.map / restJudgment.map / nowPeople / "Waiting on
 * you" on an unreported card → this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UNKNOWN } from "../src/lib/honest-display.js";
import { employeeState } from "../src/lib/os-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = process.env.DAILY_BRIEF_VIEW_UNDER_TEST
  || join(ROOT, "src/components/os/views/DailyBriefView.jsx");
const src = readFileSync(VIEW, "utf8");

function loadFn(source, name, deps = {}) {
  const start = source.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} is not exported from the view under test`);
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} has no top-level close brace`);
  const body = source.slice(start, end + 2).replace(/^export /, "");
  const keys = Object.keys(deps);
  return new Function(...keys, `${body}\nreturn ${name};`)(...keys.map((k) => deps[k]));
}

function loadConst(source, name) {
  const m = source.match(new RegExp(`export const ${name} = (\\d+)`));
  assert.ok(m, `${name} is not an exported number`);
  return Number(m[1]);
}

const LOOK_FLOOR = loadConst(src, "LOOK_FLOOR");
const cardReportedState = loadFn(src, "cardReportedState");
const lookFloor = loadFn(src, "lookFloor", { cardReportedState, LOOK_FLOOR });
const remainderLine = loadFn(src, "remainderLine");
const deskStatus = loadFn(src, "deskStatus", {
  cardReportedState,
  employeeState,
  UNKNOWN,
  displayStateLabel: (card) => employeeState(card),
});

function livePlaneHiredCard(name, extras = {}) {
  return {
    id: name,
    agent_id: name,
    name,
    hired: true,
    status: "active",
    mission_id: extras.mission_id ?? "old-mission",
    needs_founder: false,
    ...extras,
  };
}

describe("the floor is four desks, and the rest are named", () => {
  it("LOOK_FLOOR is the look HTML's four — a larger number is the yearbook", () => {
    assert.equal(LOOK_FLOOR, 4);
  });

  it("48 unreported hires become 4 desks and 44 named, not dropped", () => {
    const hired = Array.from({ length: 48 }, (_, i) => livePlaneHiredCard(`Smoke ${i}`));
    const floor = lookFloor(hired);
    assert.equal(floor.desks.length, 4);
    assert.equal(floor.hidden, 44);
    assert.equal(remainderLine(floor.hidden, "People"), "44 more in People");
  });

  it("a roster of four or fewer has no remainder — the more-line must not invent one", () => {
    const floor = lookFloor([livePlaneHiredCard("A"), livePlaneHiredCard("B")]);
    assert.equal(floor.desks.length, 2);
    assert.equal(floor.hidden, 0);
    assert.equal(remainderLine(floor.hidden, "People"), null);
  });

  it("reported people take the desks first, so a working card is not buried under smoke", () => {
    const hired = [
      livePlaneHiredCard("Smoke"),
      livePlaneHiredCard("Worker", { activity: "typing", has_evidence: true }),
    ];
    const floor = lookFloor(hired);
    assert.equal(floor.desks[0].name, "Worker");
    assert.equal(floor.desks[1].name, "Smoke");
  });

  it("the call site maps lookFloor(hired).desks — hired.map would make LOOK_FLOOR theatre", () => {
    assert.match(src, /lookFloor\(hired\)/);
    assert.match(src, /floor\.desks\.map/);
    assert.doesNotMatch(
      src,
      /hired\.map\s*\(/,
      "hired.map is back — the cap no longer decides what the user sees",
    );
    assert.match(src, /remainderLine\(floor\.hidden, "People"\)/);
  });
});

describe("an unreported desk is Unknown, not Waiting on you", () => {
  it("fixture: employeeState still falls back to waiting — that is the lie deskStatus exists to refuse", () => {
    assert.equal(employeeState(livePlaneHiredCard("E")), "waiting");
    assert.equal(cardReportedState(livePlaneHiredCard("E")), false);
  });

  it("deskStatus on a live-plane card says Unknown", () => {
    const st = deskStatus(livePlaneHiredCard("E"), false);
    assert.equal(st.text, UNKNOWN);
    assert.notEqual(st.text, "Waiting on you");
  });

  it("NEGATIVE CONTROL — a card that reported waiting still says Waiting on you", () => {
    const st = deskStatus(livePlaneHiredCard("E", { activity: "waiting" }), false);
    assert.equal(st.text, "Waiting on you");
  });

  it("the floor calls deskStatus, not the unguarded fallback helper", () => {
    assert.match(src, /deskStatus\(e, macOn\)/);
    assert.doesNotMatch(src, /floorStatus\(/);
  });
});

describe("one waiting card; Now is work, not the same people", () => {
  it("the rest of the queue is named, not drawn as compact cards", () => {
    assert.doesNotMatch(
      src,
      /restJudgment\.map\s*\(/,
      "every judgment is back on Brief — Needs You is no longer the overflow",
    );
    assert.match(src, /remainderLine\(restJudgment\.length, "Needs You"\)/);
  });

  it("Now does not replay the roster", () => {
    assert.doesNotMatch(src, /nowPeople/);
    assert.match(src, /overnight\.flatMap/);
  });

  it("Talk to stays on the one card — the chat door is not deleted", () => {
    assert.match(src, /Talk to/);
  });

  it("Objectives is a bar door, not a second home footer", () => {
    assert.doesNotMatch(src, /Objectives →/);
  });
});
