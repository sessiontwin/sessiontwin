/**
 * `_shared/os-brief-edge.ts` — `parseWindowHours`, `rowInWindow`,
 * `dataLimitsFromLoaded`. Pure functions, handed over by edge-hand with no
 * test of their own.
 *
 * ABSENT MEANS ALL TIME, NOT 24H. Defaulting to a day would silently narrow
 * every caller that never asked for a window — morning's clock, the CLI, an
 * operator with curl. `os-brief-edge.ts:132-137` states the rule; this file
 * pins it as a value, not a comment.
 *
 * BOOLEANS ARE REJECTED OUTRIGHT, not coerced. `Number(true) === 1` sits
 * exactly on the lower bound (`WINDOW_HOURS_MIN`), so a naive numeric coercion
 * would turn `window_hours: true` — a type error — into a real, silent
 * one-hour window. `os-brief-edge.ts:145-150` routes any non-number,
 * non-string value straight to the 400 before it ever reaches `Number(...)`.
 *
 * TWO SCISSORS, TWO REPORTS. `missions_truncated` is the cap; the window
 * fields are a second, independent measurement, and `missions_truncated_by`
 * must name every scissors that actually cut — never fold two questions into
 * one bit (`os-brief-edge.ts:553-559`).
 *
 * `missions_truncated` is now MEASURED by a cap+1 probe read rather than
 * guessed from `loaded >= cap` — the old guess called an exact-cap read
 * "truncated" even when there was nothing past it. Pinned at the boundary.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const edge = await import(
  pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href
);
const {
  parseWindowHours,
  rowInWindow,
  dataLimitsFromLoaded,
  OS_BRIEF_CAPS,
  WINDOW_HOURS_MIN,
  WINDOW_HOURS_MAX,
  WINDOW_HOURS_ERROR,
} = edge;

const NOW = Date.parse("2026-08-30T12:00:00.000Z");

describe("parseWindowHours — absent means all time, not 24h", () => {
  it("undefined → {ok:true, hours:null, since:null}", () => {
    const r = parseWindowHours(undefined, NOW);
    assert.deepEqual(r, { ok: true, hours: null, since: null });
    assert.notEqual(r.hours, 24, "absent must not silently become a day");
  });

  it("null → same as undefined", () => {
    assert.deepEqual(parseWindowHours(null, NOW), { ok: true, hours: null, since: null });
  });

  it("bounds are 1..8760, read from the exported constants", () => {
    assert.equal(WINDOW_HOURS_MIN, 1);
    assert.equal(WINDOW_HOURS_MAX, 8760);
  });
});

describe("parseWindowHours — booleans are rejected outright, not coerced", () => {
  it("true is refused, not silently turned into a 1-hour window (Number(true)===1===MIN)", () => {
    const r = parseWindowHours(true, NOW);
    assert.equal(r.ok, false);
    assert.equal(r.error, WINDOW_HOURS_ERROR);
    assert.notEqual(r.hours, 1, "a boolean must never resolve to the numeric window it would coerce to");
  });

  it("false is refused too — not merely because 0 is out of range", () => {
    const r = parseWindowHours(false, NOW);
    assert.equal(r.ok, false);
    assert.equal(r.error, WINDOW_HOURS_ERROR);
  });
});

describe("parseWindowHours — garbage is a 400, not a shrug", () => {
  const bad = [0, -5, NaN, Infinity, -Infinity, {}, [], "yesterday", "", "   "];
  for (const value of bad) {
    it(`${JSON.stringify(value)} → refused`, () => {
      const r = parseWindowHours(value, NOW);
      assert.equal(r.ok, false, JSON.stringify(value));
      assert.equal(r.error, WINDOW_HOURS_ERROR);
    });
  }

  it("8761 (one past the ceiling) is refused", () => {
    assert.equal(parseWindowHours(8761, NOW).ok, false);
  });
});

describe("parseWindowHours — the honoured range, including its edges", () => {
  it("1 (the floor) is honoured", () => {
    const r = parseWindowHours(1, NOW);
    assert.equal(r.ok, true);
    assert.equal(r.hours, 1);
    assert.equal(r.since, new Date(NOW - 3_600_000).toISOString());
  });

  it("8760 (the ceiling) is honoured", () => {
    const r = parseWindowHours(8760, NOW);
    assert.equal(r.ok, true);
    assert.equal(r.hours, 8760);
  });

  it("fractional hours above the floor are honoured — 1.5h is a real question", () => {
    const r = parseWindowHours(1.5, NOW);
    assert.equal(r.ok, true);
    assert.equal(r.hours, 1.5);
    assert.equal(r.since, new Date(NOW - 5_400_000).toISOString());
  });

  /* FINDING, not asserted as a defect here — reported instead (edge-hand's
   * file). `os-brief-edge.ts:139-143` says in its own comment: "Fractions are
   * allowed (0.5h is a real question)". But `WINDOW_HOURS_MIN` is 1, and the
   * range check is `n < WINDOW_HOURS_MIN`, so 0.5 is REFUSED — the exact
   * example the comment names does not pass. This pins the MEASURED behaviour
   * (refused) rather than the commented intent (allowed), so this suite does
   * not silently certify a promise the bound does not keep. See report. */
  it("MEASURED, not the comment's promise: 0.5h is refused because MIN is 1, not below it", () => {
    const r = parseWindowHours(0.5, NOW);
    assert.equal(r.ok, false, "if this starts passing, the comment and the bound have been reconciled — update this test, do not delete it");
    assert.equal(r.error, WINDOW_HOURS_ERROR);
  });

  it("numeric strings are coerced, trimmed", () => {
    assert.equal(parseWindowHours("24", NOW).hours, 24);
    assert.equal(parseWindowHours("  24  ", NOW).hours, 24);
  });
});

describe("rowInWindow — no window means everything is in it", () => {
  it("sinceIso: null → true for any row, including an empty one", () => {
    assert.equal(rowInWindow({}, null), true);
    assert.equal(rowInWindow({ updated_at: "garbage" }, null), true);
  });

  it("an unparsable sinceIso is treated as no window, not as excluding everything", () => {
    assert.equal(rowInWindow({}, "not-a-date"), true);
  });

  const since = new Date(NOW - 3_600_000).toISOString(); // 1h ago

  it("a row updated inside the window → true", () => {
    assert.equal(rowInWindow({ updated_at: new Date(NOW).toISOString() }, since), true);
  });

  it("a row with every timestamp older than the window → false", () => {
    const old = new Date(NOW - 7_200_000).toISOString(); // 2h ago
    assert.equal(rowInWindow({ updated_at: old, created_at: old }, since), false);
  });

  it("a row with no timestamp fields at all → false, not included by default", () => {
    assert.equal(rowInWindow({ id: "m1" }, since), false);
  });

  it("falls through to created_at when updated_at is stale", () => {
    const old = new Date(NOW - 7_200_000).toISOString();
    const recent = new Date(NOW).toISOString();
    assert.equal(rowInWindow({ updated_at: old, created_at: recent }, since), true);
  });

  it("reads the snake alternates too: updated_date, created_date", () => {
    const recent = new Date(NOW).toISOString();
    assert.equal(rowInWindow({ updated_date: recent }, since), true);
    assert.equal(rowInWindow({ created_date: recent }, since), true);
  });
});

function limitsFor(overrides) {
  return dataLimitsFromLoaded({
    caps: OS_BRIEF_CAPS,
    ...overrides,
  });
}

describe("dataLimitsFromLoaded — missions_truncated is MEASURED at the boundary", () => {
  it("exactly cap rows loaded, probe says exactly cap → NOT truncated", () => {
    const limits = limitsFor({ loaded: { missions: 80 }, probes: { missions: 80 } });
    assert.equal(limits.missions_truncated, false);
  });

  it("exactly cap rows loaded, probe says cap+1 → truncated", () => {
    const limits = limitsFor({ loaded: { missions: 80 }, probes: { missions: 81 } });
    assert.equal(limits.missions_truncated, true);
  });

  it("no probe given: falls back to the old loaded>=cap guess (kept for callers without a probe)", () => {
    assert.equal(limitsFor({ loaded: { missions: 80 } }).missions_truncated, true);
    assert.equal(limitsFor({ loaded: { missions: 79 } }).missions_truncated, false);
  });

  it("a probe, when given, is the measurement — it is read for the loaded count, not re-derived from it", () => {
    // `probes.missions` is only ever produced by a cap+1 read against the SAME
    // query as `loaded.missions`, so in the shipped caller the two cannot
    // diverge like this. But the function itself trusts the probe outright —
    // pinned here so a future edit does not quietly start re-deriving
    // truncation from `loaded` once a probe already answered the question.
    const limits = limitsFor({ loaded: { missions: 10 }, probes: { missions: 999 } });
    assert.equal(limits.missions_truncated, true);
  });
});

describe("dataLimitsFromLoaded — two scissors, two reports", () => {
  const since = new Date(NOW - 24 * 3_600_000).toISOString();

  it("cap-only: no window key for the collection → no window_* fields, truncated_by:[\"cap\"]", () => {
    const limits = limitsFor({ loaded: { missions: 80 }, probes: { missions: 81 } });
    assert.equal(limits.missions_truncated, true);
    assert.equal("missions_window_hours" in limits, false);
    assert.deepEqual(limits.missions_truncated_by, ["cap"]);
  });

  it("window-only: cap not hit, window dropped rows → truncated_by:[\"window\"]", () => {
    const limits = limitsFor({
      loaded: { missions: 10 },
      probes: { missions: 10 },
      windows: { missions: { hours: 24, since, dropped: 3, exact: true } },
    });
    assert.equal(limits.missions_truncated, false);
    assert.equal(limits.missions_window_truncated, true);
    assert.deepEqual(limits.missions_truncated_by, ["window"]);
  });

  it("both cut: cap AND window → truncated_by names both, window first", () => {
    const limits = limitsFor({
      loaded: { missions: 80 },
      probes: { missions: 81 },
      windows: { missions: { hours: 24, since, dropped: 5, exact: false } },
    });
    assert.equal(limits.missions_truncated, true);
    assert.equal(limits.missions_window_truncated, true);
    assert.deepEqual(limits.missions_truncated_by, ["window", "cap"]);
  });

  it("neither cut: under cap, window dropped nothing → truncated_by:[]", () => {
    const limits = limitsFor({
      loaded: { missions: 10 },
      probes: { missions: 10 },
      windows: { missions: { hours: 24, since, dropped: 0, exact: true } },
    });
    assert.equal(limits.missions_truncated, false);
    assert.equal(limits.missions_window_truncated, false);
    assert.deepEqual(limits.missions_truncated_by, []);
  });

  it("window_exact is false only when the cap bit first — a floor, not a measurement", () => {
    const limits = limitsFor({
      loaded: { missions: 80 },
      probes: { missions: 81 },
      windows: { missions: { hours: 24, since, dropped: 5, exact: false } },
    });
    assert.equal(limits.missions_window_exact, false);

    const exactLimits = limitsFor({
      loaded: { missions: 10 },
      probes: { missions: 10 },
      windows: { missions: { hours: 24, since, dropped: 3, exact: true } },
    });
    assert.equal(exactLimits.missions_window_exact, true);
  });

  it("hours:null (an all-time window object) never reads as truncated even if dropped is stale/nonzero", () => {
    const limits = limitsFor({
      loaded: { missions: 10 },
      probes: { missions: 10 },
      windows: { missions: { hours: null, since: null, dropped: 5, exact: true } },
    });
    assert.equal(limits.missions_window_truncated, false, "hours:null means no window was asked for");
  });

  it("only the loaded collections get fields; an unloaded key emits nothing", () => {
    const limits = limitsFor({ loaded: { missions: 5 }, probes: { missions: 5 } });
    for (const key of Object.keys(OS_BRIEF_CAPS)) {
      if (key === "missions") continue;
      assert.equal(`${key}_loaded` in limits, false, key);
      assert.equal(`${key}_truncated` in limits, false, key);
    }
  });
});

describe("wired: workspace/index.ts reads window_hours from the body and validates before querying", () => {
  it("os/brief/founder_query call parseWindowHours and 400 on refusal", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /const windowAsked = parseWindowHours\(body\.window_hours\)/);
    assert.match(src, /if \(!windowAsked\.ok\) return json\(\{ error: windowAsked\.error \}, 400\)/);
  });

  it("missions_truncated is measured by a cap+1 probe read, not guessed", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /\.limit\(OS_BRIEF_CAPS\.missions \+ 1\)/);
    assert.match(src, /probes: missionsErr \? undefined : \{ missions: missionsProbe \}/);
  });
});
