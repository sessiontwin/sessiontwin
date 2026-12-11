/**
 * THE BRIEF OPENS THE MISSION IT NAMES.
 *
 * The Brief's graded rows — "PASS · Fix the signup email" — come from
 * `overnightItemsFromMissionCards` (src/lib/brief-overnight.js), which gave
 * every row `href: { section: "missions", id }`. The click handler,
 * `openBriefHref` in src/pages/OS.runtime.jsx, opens ONE mission only for
 * `{ section: "mission", mission_id }` or a bare `target.mission_id`; it never
 * reads `id`. So a click on the mission the Brief had just told their passed
 * fell through to `goSection("missions")` and landed on the Work list, where
 * the user has to find it again. Them first verdict, one click away, was not.
 *
 * HOW THIS FILE MEASURES. The href is read off the real builder. The router is
 * NOT re-implemented here: `openBriefHref`'s own body is lifted out of
 * OS.runtime.jsx (read-only, the `loadFn` slicing pattern) and run with
 * recording stubs for its setters, so the route asserted is the one the
 * product's own branch order picks.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { overnightItemsFromMissionCards } from "../src/lib/brief-overnight.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME = join(ROOT, "src/pages/OS.runtime.jsx");

const HEAD = "const openBriefHref = useCallback(";
const TAIL = "}, [openJudgmentOffice, goSection, openCasesFromDecisions, writeDeepLink]);";

/** Lift `openBriefHref`'s arrow function out of OS.runtime.jsx and bind recording stubs. */
function loadFn() {
  const src = readFileSync(RUNTIME, "utf8");
  const at = src.indexOf(HEAD);
  assert.ok(at >= 0, "HARNESS: openBriefHref moved: update HEAD");
  const end = src.indexOf(TAIL, at);
  assert.ok(end > at, "HARNESS: openBriefHref's deps line moved: update TAIL");
  const body = src.slice(at + HEAD.length, end + 1);
  const seen = [];
  const rec = (name) => (...args) => { seen.push([name, ...args]); };
  const deps = {
    openJudgmentOffice: rec("openJudgmentOffice"),
    openCasesFromDecisions: rec("openCasesFromDecisions"),
    setSelectedMissionId: rec("setSelectedMissionId"),
    setSection: rec("setSection"),
    writeDeepLink: rec("writeDeepLink"),
    goSection: rec("goSection"),
  };
  const fn = new Function(...Object.keys(deps), `return (${body});`)(...Object.values(deps));
  return { open: fn, seen };
}

const passCard = {
  id: "m-42",
  goal: "Fix the signup email",
  verified: true,
  verdict_source: "verdict",
  verified_line: "PASS",
  updated_at: new Date().toISOString(),
};

describe("a graded mission on the Brief opens that mission", () => {
  it("the Brief row for a PASS card carries the mission's id where the router reads it", () => {
    const items = overnightItemsFromMissionCards([passCard]);
    assert.equal(items.length, 1, `HARNESS: the PASS card built ${items.length} rows`);
    const [item] = items;
    assert.equal(item.href?.mission_id, passCard.id,
      `the row's href ${JSON.stringify(item.href)} does not name the mission`);
  });

  it("openBriefHref, given that row, opens the mission page for that mission — not the Work list", () => {
    const [item] = overnightItemsFromMissionCards([passCard]);
    const { open, seen } = loadFn();
    open(item.href, item);
    assert.deepEqual(seen, [
      ["setSelectedMissionId", "m-42"],
      ["setSection", "mission"],
      ["writeDeepLink", "mission", "m-42"],
    ], `the click routed as ${JSON.stringify(seen)}`);
  });

  it("CONTROL: the lifted router still sends a bare section to that section", () => {
    const { open, seen } = loadFn();
    open({ section: "missions" }, {});
    assert.deepEqual(seen, [["goSection", "missions"]]);
  });
});
