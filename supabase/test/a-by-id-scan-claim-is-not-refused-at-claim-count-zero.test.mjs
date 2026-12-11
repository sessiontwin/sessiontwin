/**
 * EVERY BY-ID SCAN CLAIM RETURNED 409 AT `claim_count` 0 — SCAN-BY-ID NEVER
 * WORKED AT ALL, AND HAD NO TEST THAT WOULD HAVE CAUGHT IT.
 *
 * `report/index.ts`'s `claim` action answers "is this mission admissible?" in
 * TWO places that must agree: the QUEUE PICK, which scans `status = 'running'`
 * rows for one this worker may take, and the BY-ID branch, which is asked when
 * a worker already knows which mission it wants. Both are supposed to read the
 * same three-way admission — `isClaimableByMachine`, OR a fleet the worker
 * declared, OR a scan the worker declared — because a worker is handed exactly
 * this set of mission_ids by the same `pending` action the queue pick answers.
 *
 * The by-id branch had only ever asked `isClaimableByMachine(mission, nowMs)`.
 * That predicate refuses on `kind`: a `scan_queue` row's kind is never
 * `machine_queue`, so it returned `false` for every scan, whatever the worker
 * declared, whatever the mission's status, whatever `claim_count` — the by-id
 * branch fell straight into the "not claimable" refusal, which reads
 * `claim_count` off the (never-incremented) row and reports 0. Fixed at
 * `519d6e0`. `report/index.ts:366` now reads the same three-way admission the
 * queue pick and the `pending` action already agreed on — but nothing named
 * the defect before it shipped, and nothing pins the fix now. This file does.
 *
 * BEHAVIOURAL, NOT A FROZEN STRING: this compiles and RUNS the actual
 * admission expression the shipped handler guards its refusal with — pulled
 * out of the real source at the real call sites — against the real
 * `isClaimableByMachine` / `isClaimableFleetMission` / `isClaimableScanMission`
 * from `_shared/claim.ts`, `_shared/fleet-streams.ts` and `_shared/repo-scan.ts`.
 * A regression that silently narrows the by-id gate back to
 * `isClaimableByMachine` alone turns these tests red without this file's
 * author touching a single line — see `supabase/test/lib/enclosing-if.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { outermostIfCondition, matchBalanced, compileBooleanExpr } from "./lib/enclosing-if.mjs";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");

const claim = await import(pathToFileURL(join(SUPA, "functions/_shared/claim.ts")).href);
const fleet = await import(pathToFileURL(join(SUPA, "functions/_shared/fleet-streams.ts")).href);
const repoScan = await import(pathToFileURL(join(SUPA, "functions/_shared/repo-scan.ts")).href);

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const REPORT_CODE = stripComments(read("functions/report/index.ts"));

const claimAt = REPORT_CODE.indexOf('action === "claim"');
assert.ok(claimAt > 0, "HARNESS: report has no claim action");
const CLAIM_BLOCK = REPORT_CODE.slice(claimAt, REPORT_CODE.indexOf('action === "start"', claimAt));

const BINDING_NAMES = [
  "mission", "nowMs", "wantsFleet", "wantsScan",
  "isClaimableByMachine", "isClaimableFleetMission", "isClaimableScanMission",
];
const BINDING_VALUES = [
  claim.isClaimableByMachine, fleet.isClaimableFleetMission, repoScan.isClaimableScanMission,
];
function bind(fn) {
  return (mission, nowMs, wantsFleet, wantsScan) => fn(mission, nowMs, wantsFleet, wantsScan, ...BINDING_VALUES);
}

/* THE BY-ID GATE, COMPILED FROM THE REAL SOURCE.
 * `if (!( <admission> )) { ... "mission is not claimable" ... }` — the
 * compiled function below answers the REFUSAL question the source itself asks,
 * `!admission`, not "is it admissible" — see the naming below. */
const byIdRefusalCond = outermostIfCondition(CLAIM_BLOCK, "mission is not claimable");
const byIdRefuses = bind(compileBooleanExpr(byIdRefusalCond, BINDING_NAMES));

/* THE QUEUE-PICK GATE, COMPILED FROM THE REAL SOURCE.
 * `.find((m) => ( <admission> && repo && env && tools ))` — only the leading
 * admission clause is pulled out here; the rest is a different question this
 * file does not need answered to test scan-by-id specifically. */
const findBodyRaw = (() => {
  const marker = ".find((m) =>";
  const at = CLAIM_BLOCK.indexOf(marker);
  assert.ok(at > 0, "HARNESS: the queue pick no longer uses .find((m) => ...)");
  let i = at + marker.length;
  while (CLAIM_BLOCK[i] !== "(") i += 1;
  const end = matchBalanced(CLAIM_BLOCK, i, "(", ")");
  assert.ok(end > i, "HARNESS: unbalanced parens after .find((m) =>");
  return CLAIM_BLOCK.slice(i + 1, end);
})();
const queueAdmissionCond = (() => {
  const start = findBodyRaw.indexOf("(");
  assert.ok(start >= 0, "HARNESS: the queue-pick predicate has no leading admission group");
  const end = matchBalanced(findBodyRaw, start, "(", ")");
  return findBodyRaw.slice(start, end + 1);
})();
const queueAdmits = bind(
  compileBooleanExpr(queueAdmissionCond, ["m", ...BINDING_NAMES.slice(1)]),
);

const NOW = Date.parse("2026-08-30T12:00:00.000Z");

function scanMission(over = {}) {
  return {
    id: "scan-1",
    source: "cli",
    kind: "scan_queue",
    status: "running",
    claim_count: 0,
    lease_holder: null,
    leased_at: null,
    ...over,
  };
}
function fleetMission(over = {}) {
  return { ...scanMission(over), id: "fleet-1", kind: "fleet_queue" };
}
function machineMission(over = {}) {
  return { ...scanMission(over), id: "mq-1", kind: "machine_queue" };
}

describe("PREMISE — the pure predicates already agree a fresh scan is claimable", () => {
  it("isClaimableScanMission admits a fresh scan_queue row", () => {
    assert.equal(
      repoScan.isClaimableScanMission(scanMission(), claim.isClaimableByMachine, NOW),
      true,
    );
  });
  it("but isClaimableByMachine alone refuses it — kind is not machine_queue", () => {
    assert.equal(claim.isClaimableByMachine(scanMission(), NOW), false);
  });
});

describe("THE DEFECT, if it ever comes back: by-id refuses a scan the queue pick would hand out", () => {
  it("a fresh scan_queue mission, worker declares scan support: the queue pick admits it", () => {
    assert.equal(
      queueAdmits(scanMission(), NOW, false, true),
      true,
      "the queue pick no longer admits a claimable scan — this file's premise changed, read it again",
    );
  });

  it("MEASURED (the historic bug): the SAME mission, asked by id, must not be refused", () => {
    const mission = scanMission({ claim_count: 0 });
    assert.equal(
      byIdRefuses(mission, NOW, false, true),
      false,
      "a by-id claim on a fresh, claimable scan_queue mission (claim_count 0) was refused "
        + "'mission is not claimable' for every scan ever offered by id — 519d6e0 fixed this; "
        + "if this assertion is red, it has come back",
    );
  });

  it("the by-id gate references both isClaimableFleetMission and isClaimableScanMission, not just isClaimableByMachine", () => {
    assert.match(byIdRefusalCond, /isClaimableFleetMission\(/);
    assert.match(byIdRefusalCond, /isClaimableScanMission\(/);
  });
});

describe("the two admission answers agree, across all three kinds", () => {
  const cases = [
    ["machine_queue, no declarations needed", machineMission(), false, false, true],
    ["fleet_queue, worker declares fleet support", fleetMission(), true, false, true],
    ["fleet_queue, worker did NOT declare fleet support", fleetMission(), false, false, false],
    ["scan_queue, worker declares scan support", scanMission(), false, true, true],
    ["scan_queue, worker did NOT declare scan support", scanMission(), false, false, false],
  ];
  for (const [name, mission, wantsFleet, wantsScan, admitted] of cases) {
    it(name, () => {
      assert.equal(queueAdmits(mission, NOW, wantsFleet, wantsScan), admitted, "queue pick disagrees");
      assert.equal(byIdRefuses(mission, NOW, wantsFleet, wantsScan), !admitted, "by-id disagrees");
    });
  }

  it("a mission that is not claimable by any predicate (wrong status) is refused both ways", () => {
    const done = scanMission({ status: "completed" });
    assert.equal(queueAdmits(done, NOW, false, true), false);
    assert.equal(byIdRefuses(done, NOW, false, true), true);
  });
});
