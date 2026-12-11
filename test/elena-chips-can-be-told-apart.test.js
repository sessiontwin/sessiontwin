/**
 * 2026-09-28 · Elena's suggestion chips read "A mission has bee…" three times,
 * each with the same tooltip ("An approval is waiting on you."). Every
 * escalation producer opens its question with the same clause and the rail
 * cuts a chip at 42 characters, so what told the three apart was past the cut.
 *
 * The rail's own cut (founder-next.js railChipText, which ChatRail.jsx calls)
 * is imported here, not copied, so the test grades what the user sees, not the
 * string the library returns. A copy kept passing when the real cut narrowed
 * to 36 and two chips read "Stop? silent 5+ days · Ship the bi…" (audit F134).
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const stall = (minutes) =>
  `A mission has been running for ${minutes} minutes without a single check-in from `
  + "your machine, and no other worker has picked it up. Nothing here can tell whether "
  + "it is still working or the machine stopped. Approve to stop it — the objective then "
  + "retries the ordinary way — or deny to leave it running and be asked nothing further "
  + "about it.";

describe("Needs You chips on Elena's rail can be told apart", () => {
  let build;
  let railCut;
  let rail;
  before(async () => {
    ({ buildFounderNextSuggestions: build, railChipText: railCut } = await import("../src/lib/founder-next.js"));
    rail = readFileSync(join(root, "src/components/os/ChatRail.jsx"), "utf8");
  });

  const snapshotOf = (items) => ({
    objectives: [{ id: "o1", status: "executing" }],
    agents: [{ id: "a1", hire_phase: "ready" }],
    judgment: { items },
  });

  it("three stalled-mission questions show three different chips and three tooltips", () => {
    const items = [
      { id: "approval:aaaa1111", approval_id: "aaaa1111", kind: "approval", title: stall(60), summary: "Ship the billing fix" },
      { id: "approval:bbbb2222", approval_id: "bbbb2222", kind: "approval", title: stall(8445), summary: "Ship the billing fix" },
      { id: "approval:cccc3333", approval_id: "cccc3333", kind: "approval", title: stall(8445), summary: "Ship the billing fix" },
    ];
    const chips = build(snapshotOf(items)).filter((c) => c.source === "judgment");
    assert.equal(chips.length, 3);
    const shown = chips.map(railCut);
    assert.equal(new Set(shown).size, 3, `three chips must not read the same: ${JSON.stringify(shown)}`);
    for (const s of shown) {
      assert.doesNotMatch(s, /^A mission has bee/, "the shared opening clause is not what tells them apart");
      assert.ok(s.length <= 42, `within the rail's budget: ${s}`);
    }
    assert.match(shown[0], /^Stop\? silent 60 min/);
    // 8445 min is 5.86 days: a lower bound with "+", never rounded up to 6.
    assert.match(shown[1], /^Stop\? silent 5\+ days/);
    const titles = chips.map((c) => c.title);
    assert.equal(new Set(titles.map((t, i) => `${t}|${chips[i].id}`)).size, 3);
    assert.equal(titles[0], stall(60), "the tooltip is the whole question, in its own words");
    assert.notEqual(titles[0], titles[1]);
  });

  it("a span is never rounded up past what was measured", () => {
    const one = (m) => railCut(build(snapshotOf([
      { id: "approval:dddd4444", approval_id: "dddd4444", kind: "approval", title: stall(m) },
    ])).find((c) => c.source === "judgment"));
    assert.match(one(89), /^Stop\? silent 89 min/);
    assert.match(one(120), /^Stop\? silent 2 h/, "an exact span carries no +");
    assert.match(one(179), /^Stop\? silent 2\+ h/, "179 min is under 3 h");
    assert.match(one(2880), /^Stop\? silent 2 days/);
    assert.match(one(4319), /^Stop\? silent 2\+ days/, "4319 min is under 3 days");
  });

  it("the plane's newer since-shape is recognised too, with the date the question names", () => {
    const since = (iso, minutes) =>
      `A mission has not checked in from your machine since ${iso} — ${minutes} minutes of silence `
      + `when this was raised at 2026-09-28T09:00:00.000Z — and no other worker has picked it up. `
      + "Nothing here can tell whether it is still working or the machine stopped.";
    const chips = build(snapshotOf([
      { id: "approval:eeee5555", approval_id: "eeee5555", kind: "approval", title: since("2026-09-22T08:15:00.000Z", 8445) },
      { id: "approval:ffff6666", approval_id: "ffff6666", kind: "approval", title: since("2026-09-27T21:00:00.000Z", 60) },
    ])).filter((c) => c.source === "judgment").map(railCut);
    assert.match(chips[0], /^Stop\? silent since 22 Sep/);
    assert.match(chips[1], /^Stop\? silent since 27 Sep/);
    for (const s of chips) assert.doesNotMatch(s, /^A mission has not/, "the shared opening clause is not what tells them apart");
  });

  it("the plane's current past-tense shape leads with the silence it states", () => {
    const current = (minutes) =>
      `A mission went silent on your machine: it had not checked in for ${minutes} minutes `
      + "when this was raised, and no other worker had picked it up. Nothing here can tell "
      + "whether it is still working or the machine stopped.";
    const chips = build(snapshotOf([
      { id: "approval:gggg7777", approval_id: "gggg7777", kind: "approval", title: current(75) },
      { id: "approval:hhhh8888", approval_id: "hhhh8888", kind: "approval", title: current(8445) },
    ])).filter((c) => c.source === "judgment").map(railCut);
    assert.match(chips[0], /^Stop\? silent 75 min/);
    assert.match(chips[1], /^Stop\? silent 5\+ days/);
  });

  it("the rail renders the chip's own label and tooltip", () => {
    assert.match(rail, /title=\{c\.title \|\| c\.why/, "the tooltip reads the chip's own title first");
    assert.equal(typeof railCut, "function", "the rail's cut is one exported function, not a copy in this file");
    assert.match(rail, /\{railChipText\(c\)\}/, "the chip's visible words are the cut this file grades");
    assert.doesNotMatch(rail, /\.length > \d+ \? `\$\{\w+\.slice\(0, \d+\)\}…`/, "no second, inline cut in the rail for this test to miss");
  });

  it("the cut the rail applies keeps the distinguisher, and stays within the budget", () => {
    assert.equal(railCut({ label: "x".repeat(42) }), "x".repeat(42));
    assert.equal(railCut({ label: "x".repeat(43) }), `${"x".repeat(40)}…`);
    assert.equal(railCut({ chipLabel: "short", label: "x".repeat(60) }), "short", "the distinguishing label wins");
  });
});
