/**
 * A RULE THE USER WROTE BINDS EVERY START OF WORK — NOT ONLY A LEAD'S DELEGATION.
 *
 * PoliciesView tells the founder: "Rules you write bind every start of work
 * and every delegation by a lead — a matching start is held". Measured
 * 2026-09-29 on the Edge plane: only `advance` read the `policies` table. With
 * an active `ask_before_repo` on acme/billing, every other door that inserts a
 * `missions` row started work on acme/billing anyway — 200, one running
 * mission, one run reserved:
 *
 *   start_machine_mission   as the founder, the stwin_ CLI token, the stsa_ service token
 *   founder_instruct        as the founder and the stsa_ service token
 *   start_fleet_mission · hire_agent first work · start_repo_scan · schedules_due
 *
 * The call site the view's own comment named was
 * `base44/functions/workspace/entry.js` — the plane that was left. The Edge
 * port of that door never carried the check.
 *
 * EXECUTED, not read: `test/harness/supabase-plane/policy-binds-every-start-probe.mjs`
 * imports the real `workspace/index.ts` and drives each door four ways. The
 * `other` arm (the same rule on a different repository) must still start, so a
 * door cannot pass by refusing everything; the `unread` arm (policies table
 * failing) must start nothing, because a rule that could not be read is not
 * "no rule".
 *
 * `denoAvailable: false` is NOT_MEASURED for every executed case — said in
 * each assertion, never a quiet pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
const VIEW = readFileSync(join(ROOT, "..", "src/components/os/views/PoliciesView.jsx"), "utf8");
const { denoAvailable, results: R } = planeProbeResults("policy-binds-every-start");
const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";

/** Door name in the probe -> the action it drives. */
const DOORS = {
  start_machine_mission_owner: "start_machine_mission",
  start_machine_mission_cli_token: "start_machine_mission",
  start_machine_mission_service_token: "start_machine_mission",
  founder_instruct: "founder_instruct",
  founder_instruct_service_token: "founder_instruct",
  start_fleet_mission: "start_fleet_mission",
  hire_agent_first_work: "hire_agent",
  start_repo_scan: "start_repo_scan",
  schedules_due: "schedules_due",
};

/** Actions that insert a mission and are graded somewhere else, with why. */
const GRADED_ELSEWHERE = {
  advance: "applies the rules itself and raises an approval card (wave1-advance-answer / the delegation path)",
};

it("the screen still makes the promise this file holds the plane to", () => {
  assert.match(VIEW, /Rules you write bind every start of work/);
});

it("every action that inserts a mission is driven by the probe or named as graded elsewhere", () => {
  const heads = [...SRC.matchAll(/if \(action === "([a-z_]+)"\)/g)].map((m) => ({ name: m[1], at: m.index }));
  const inserting = new Set();
  heads.forEach((h, i) => {
    const block = SRC.slice(h.at, i + 1 < heads.length ? heads[i + 1].at : SRC.length);
    if (/from\("missions"\)\s*\.insert\(/.test(block)) inserting.add(h.name);
  });
  assert.ok(inserting.size >= 7, `the scan found only ${[...inserting].join(", ")} — the scanner went blind, not the plane`);
  const covered = new Set([...Object.values(DOORS), ...Object.keys(GRADED_ELSEWHERE)]);
  const loose = [...inserting].filter((a) => !covered.has(a)).sort();
  assert.deepEqual(loose, [], `start doors no test holds to their rules: ${loose.join(", ")}`);
});

for (const [door, action] of Object.entries(DOORS)) {
  it(`${door}: no rule starts work; them ask_before_repo on that repo starts nothing`, () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = R[door];
    assert.ok(r, `probe recorded nothing for ${door}`);

    // Control: with no rule the door really starts work — otherwise "held"
    // below could pass by the door never starting anything at all.
    assert.equal(r.control.status, 200, `${action} control: ${JSON.stringify(r.control)}`);
    assert.equal(r.control.inserted, 1, `${action} control inserted no mission: ${JSON.stringify(r.control)}`);

    assert.equal(r.held.inserted, 0, `${action} started work past their rule: ${JSON.stringify(r.held)}`);
    assert.equal(r.held.reserved, 0, `${action} spent a run on a start their rule held: ${JSON.stringify(r.held)}`);
    if (action === "schedules_due") {
      assert.equal(r.held.status, 200, JSON.stringify(r.held));
      assert.equal(r.held.results?.[0]?.reason, "schedule_held_by_policy", JSON.stringify(r.held));
    } else if (action === "hire_agent") {
      assert.equal(r.held.status, 200, "the hire itself stands — only the first work waits");
      assert.equal(r.held.reason, "policy", JSON.stringify(r.held));
      assert.equal(r.held.first_work, null, JSON.stringify(r.held));
    } else {
      assert.equal(r.held.status, 409, JSON.stringify(r.held));
      assert.equal(r.held.reason, "policy", JSON.stringify(r.held));
      assert.match(String(r.held.error), /acme\/billing/, "the refusal asks their own question, naming the repo");
    }
  });

  it(`${door}: the same rule on another repository does not hold this start`, () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = R[door];
    assert.equal(r.other.status, 200, JSON.stringify(r.other));
    assert.equal(r.other.inserted, 1, `${action} refused work their rule does not name: ${JSON.stringify(r.other)}`);
  });

  it(`${door}: rules that could not be read are not "no rules" — nothing starts`, () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = R[door];
    assert.equal(r.unread.inserted, 0, `${action} started work past an unread rule: ${JSON.stringify(r.unread)}`);
    assert.equal(r.unread.reserved, 0, JSON.stringify(r.unread));
    assert.equal(r.unread.reason, "policies_read_failed", JSON.stringify(r.unread));
    if (action !== "hire_agent") {
      assert.ok(r.unread.status >= 500, `a failed read is a server fault, not a ${r.unread.status}`);
      assert.doesNotMatch(JSON.stringify(r.unread.error), /unreadable|XX000/, "the database's own words stay in the log");
    }
  });

  /* Register W1: the start doors read `.limit(60)` rules, unordered, while
   * `advance` read 500 ordered. Behind 60 older rules them ask_before_repo
   * was the 61st, never read, and every door below started the work. */
  it(`${door}: their rule still holds the start when it is the 61st active rule`, () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = R[door].behind_60;
    assert.ok(r, `probe recorded no behind_60 arm for ${door}`);
    assert.equal(r.inserted, 0, `${action} started work past the 61st rule: ${JSON.stringify(r)}`);
    assert.equal(r.reserved, 0, JSON.stringify(r));
    if (action === "schedules_due") {
      assert.equal(r.results?.[0]?.reason, "schedule_held_by_policy", JSON.stringify(r));
    } else {
      assert.equal(r.reason, "policy", JSON.stringify(r));
    }
  });

  it(`${door}: more active rules than the read holds starts nothing, and says policies_truncated`, () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = R[door].truncated;
    assert.ok(r, `probe recorded no truncated arm for ${door}`);
    assert.equal(r.inserted, 0, `${action} started work past a rule set it read only in part: ${JSON.stringify(r)}`);
    assert.equal(r.reserved, 0, JSON.stringify(r));
    if (action === "schedules_due") {
      assert.equal(r.status, 200, JSON.stringify(r));
      assert.equal(r.results?.[0]?.reason, "policies_truncated", JSON.stringify(r));
    } else if (action === "hire_agent") {
      assert.equal(r.status, 200, "the hire itself stands — only the first work waits");
      assert.equal(r.reason, "policies_truncated", JSON.stringify(r));
      assert.equal(r.first_work, null, JSON.stringify(r));
    } else {
      assert.equal(r.status, 409, JSON.stringify(r));
      assert.equal(r.reason, "policies_truncated", JSON.stringify(r));
    }
  });
}
