/**
 * THE TRUTH WAS BUILT AND NOTHING READ IT.
 *
 * The lane before this one traced what the customer is actually charged for,
 * found that the metered unit is a mission START printed to them as "3 verified
 * runs per month", and built the reconciliation that says so: `billingTruth()`,
 * `refundIfAskedToday()`, four hour states where there had been two zeroes,
 * `unverifiedTerminalMissions()`. Then it reported, honestly, that nothing
 * consumed any of it — `functions/billing/entry.js` still returned only
 * `usageForWorkspace`, and both new functions had zero callers.
 *
 * A truth nobody reads is not yet a fix. This file is the other half: the
 * endpoint now has an action that returns the reconciliation, the rows it is
 * over are loaded by code that can be RUN rather than only grepped, and every
 * count it publishes can be asked how it knows.
 *
 * ── THE QUESTION THAT DRIVES THE SHAPE ────────────────────────────────────
 *
 * "How do you know?" is answerable for the hours (`hours_source`), for the run
 * state (`run_state_source`), and — from this lane on — for the POPULATION. Two
 * meters over two different sets of rows, printed side by side with no note of
 * which rows each saw, is how a partial answer gets read as a total. So the
 * payload carries `rows`: the scope, the cap, what was truncated, and what was
 * withheld from this particular reader. `covers_metered_month` is fixed at
 * `false` in every shape, because no query against this schema can return the
 * missions `runs_this_month` counted — it is one integer with no mission ids.
 *
 * ── WHAT THIS FILE REFUSED TO ADD ─────────────────────────────────────────
 *
 * An amount. The `$9/VUH` figure lives in `docs/OPERATING-BIBLE.md` under its
 * own `[UNVERIFIED]` marker, and it stays there.
 *
 * ── NEGATIVE CONTROLS, EXECUTED ───────────────────────────────────────────
 *
 * On 2026-08-11 the sources were mutated six ways and this file — plus the three
 * neighbours that share its subject — re-run against each. All six went red, and
 * every source was restored byte-identical afterwards (shasum compared before
 * and after). Counts are LEAF tests, not the suite rollups above them:
 *
 *   1. `loadBillingRows` drops the `canReadMission` filter          → 1 failed
 *   2. a failed Mission query returns `[]` instead of `unavailable` → 1 failed
 *   3. the steps array is not reversed before grading               → 1 failed
 *   4. VERDICT_CAP drops to 1 (newest row read as the grade)        → 1 failed
 *   5. `covers_metered_month` set to `true`                         → 1 failed
 *   6. `vuh.js` reverts to the two-argument pre-graded call         → 2 failed
 *
 * Mutation 1 is the one worth re-running by hand after any refactor: it fails
 * one test and leaves its own negative control green, which is the signature of
 * a leak that a coarser suite would sleep through.
 *
 * Without that run this file would only be evidence that the code agrees with
 * itself.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  BILLING_LOAD_CAPS,
  HOURS_STATE,
  billingReconciliation,
  billingTruth,
  loadBillingRows,
} from "../base44/shared/billing.js";
import { reset, createClient } from "./harness/base44-fake.js";

const ENTRY_SRC = readFileSync(
  new URL("../base44/functions/billing/entry.js", import.meta.url),
  "utf8",
);
/* The handler with its commentary removed. The comments deliberately NAME the
 * things some assertions below look for the absence of — "verified", the rate,
 * the collapsed adjective — because saying what it refuses to print is half of
 * what it documents. */
const ENTRY_CODE = ENTRY_SRC
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");

const BILLING_SRC = readFileSync(
  new URL("../base44/shared/billing.js", import.meta.url),
  "utf8",
);

const ALICE = "alice@acme.test";
const BOB = "bob@acme.test";

let sr;
let ws;

beforeEach(async () => {
  reset();
  const client = createClient();
  sr = client.asServiceRole;
  ws = await sr.entities.Workspace.create({
    name: "Acme",
    owner_email: ALICE,
    member_emails: [ALICE, BOB],
    plan: "free",
    runs_this_month: 0,
  });
});

/** A mission every workspace member may read. */
async function mission(id, patch = {}) {
  return sr.entities.Mission.create({
    id,
    workspace_id: ws.id,
    owner_email: ALICE,
    workspace_member_emails: [ALICE, BOB],
    status: "completed",
    ...patch,
  });
}

/** A runtime snapshot step. `seq` decides which one is last. */
async function snapshotStep(missionId, seq, snap) {
  return sr.entities.Step.create({
    mission_id: missionId,
    seq,
    payload: { runtime_snapshot: { schema: "stwin.report.v1", ...snap } },
  });
}

async function verdict(missionId, attempt, passed, patch = {}) {
  return sr.entities.Verdict.create({
    mission_id: missionId,
    attempt,
    passed,
    verifier: "ci://github",
    results: [{ id: "ledger-binding", passed: true, actual: "local_head cited" }],
    ...patch,
  });
}

/** Every mission id named anywhere in the payload's citations. */
function citedIds(truth) {
  return [
    ...truth.billable.citations.map((c) => c.id),
    ...truth.charged_without_verification.citations.map((c) => c.id),
  ];
}

/* ── the endpoint stopped returning one adjective ─────────────────────────── */

describe("the billing endpoint returns the reconciliation, not a single number", () => {
  it("there is an action that answers it, and it calls the one builder", () => {
    assert.match(ENTRY_CODE, /action === "reconciliation"/);
    assert.match(
      ENTRY_CODE,
      /billingReconciliation\(sr, \{ workspace: ws, readerEmail: email \}\)/,
      "the handler must not assemble the rows itself — one call or the rows block describes a load that did not happen",
    );
    assert.match(ENTRY_CODE, /from "\.\/shared\/billing\.js"/);
  });

  it("it is gated at the read permission, beside status", () => {
    const table = ENTRY_CODE.slice(
      ENTRY_CODE.indexOf("const BILLING_PERMISSION"),
      ENTRY_CODE.indexOf("const needed"),
    );
    assert.ok(table.length > 40, "anchor not found, re-point this test");
    assert.match(table, /reconciliation: "billing:view_usage"/);
    // NEGATIVE CONTROL — a read must not be filed under the permission that pays.
    assert.equal(/reconciliation: "billing:manage"/.test(table), false);
  });

  it("the handler publishes the whole object and collapses nothing", () => {
    const block = ENTRY_CODE.slice(
      ENTRY_CODE.indexOf('action === "reconciliation"'),
      ENTRY_CODE.indexOf('action === "create_checkout"'),
    );
    assert.ok(block.length > 40, "anchor not found, re-point this test");
    assert.match(block, /Response\.json\(\{ ok: true, truth \}\)/);
    for (const collapsed of [
      /verified:\s*(true|false)/,
      /\?\?\s*0/,          // the one-character way UNKNOWN becomes a zero
      /\|\|\s*0/,
      /amount/i,
    ]) {
      assert.equal(collapsed.test(block), false, `the handler must not flatten: ${collapsed}`);
    }
  });

  it("status stays a one-row read and says where the verified side lives", () => {
    const block = ENTRY_CODE.slice(
      ENTRY_CODE.indexOf('action === "status"'),
      ENTRY_CODE.indexOf('action === "reconciliation"'),
    );
    assert.ok(block.length > 40, "anchor not found, re-point this test");
    assert.equal(
      /billingReconciliation/.test(block), false,
      "a settings page polling for a cap must not pay for a ledger walk",
    );
    assert.match(block, /billable_unit: BILLABLE_UNIT/);
    assert.match(block, /action: "reconciliation"/);
  });

  it("no rate reached the handler from a strategy document", () => {
    for (const src of [ENTRY_CODE, BILLING_SRC]) {
      assert.equal(
        /\b9\s*\/\s*VUH\b|per_unit_usd:\s*9|\bRATE\w*\s*=\s*9\b/.test(src), false,
        "the $9/VUH figure carries an [UNVERIFIED] marker in OPERATING-BIBLE.md; it is not a rate",
      );
    }
  });

  it("the comment-stripper actually stripped something", () => {
    // Otherwise every absence asserted above would be an absence from "".
    assert.ok(ENTRY_CODE.length < ENTRY_SRC.length * 0.8, "check the stripper");
    assert.ok(ENTRY_CODE.includes("Deno.serve"));
  });
});

/* ── the rows are real rows, and the load says which ──────────────────────── */

describe("the reconciliation runs over rows that were actually read", () => {
  it("a verified mission and a failed one land on opposite sides", async () => {
    await mission("m-pass");
    await snapshotStep("m-pass", 1, { unattended_hours: 4.2, verified: true });
    await mission("m-fail", { status: "failed" });

    const truth = await billingReconciliation(sr, { workspace: ws, readerEmail: ALICE });

    assert.equal(truth.billable.state, HOURS_STATE.MEASURED);
    assert.equal(truth.billable.hours, 4.2);
    assert.equal(truth.billable.missions_verified, 1);
    assert.equal(truth.charged_without_verification.count, 1);
    assert.deepEqual(truth.charged_without_verification.citations.map((c) => c.id), ["m-fail"]);
    assert.equal(truth.rows.missions_supplied, 2);
    assert.equal(truth.rows.scope, "recent_missions_all_months");
    assert.match(truth.rows.source, /Mission\.filter/);
  });

  it("NEGATIVE CONTROL — a workspace with no missions is not the same as a load that failed", async () => {
    const loaded = await loadBillingRows(sr, { workspace: ws, readerEmail: ALICE });
    assert.deepEqual(loaded.missions, []);
    assert.equal(loaded.rows.scope, "recent_missions_all_months",
      "the query ran and returned nothing — that is a finding, and it must not read as an outage");
    assert.equal(loaded.rows.missions_truncated, false);
  });

  it("a failed Mission query is UNAVAILABLE, and never a customer who owes nothing", async () => {
    const broken = {
      entities: {
        Mission: { filter: async () => { throw new Error("upstream down"); } },
      },
    };
    const loaded = await loadBillingRows(broken, { workspace: ws, readerEmail: ALICE });
    assert.equal(loaded.rows.scope, "unavailable");
    assert.match(loaded.rows.why, /outage into a bill/i);

    const truth = billingTruth({ workspace: ws, missions: loaded.missions, rows: loaded.rows });
    assert.equal(truth.billable.hours, null, "an outage bills null, never 0");
    assert.notEqual(truth.billable.hours, 0);
    assert.equal(truth.rows.scope, "unavailable");
  });

  it("an unnamed reader is refused rather than served everything or nothing", async () => {
    await mission("m1");
    const loaded = await loadBillingRows(sr, { workspace: ws, readerEmail: null });
    assert.deepEqual(loaded.missions, []);
    assert.equal(loaded.rows.scope, "unavailable");
    assert.match(loaded.rows.why, /reader/i);
  });

  it("the mission cap is reported when it bites", async () => {
    await mission("m1", { created_date: "2026-08-01T00:00:00.000Z" });
    await mission("m2", { created_date: "2026-08-02T00:00:00.000Z" });
    const loaded = await loadBillingRows(sr, {
      workspace: ws,
      readerEmail: ALICE,
      caps: { ...BILLING_LOAD_CAPS, MISSION_CAP: 1 },
    });
    assert.equal(loaded.missions.length, 1);
    assert.equal(loaded.rows.missions_truncated, true);
    assert.equal(loaded.rows.missions_cap, 1);
    assert.equal(loaded.missions[0].id, "m2", "newest first");
  });

  it("the LAST snapshot decides, not the first one the query happened to return", async () => {
    /* `Step.filter` is ordered `-seq`, and `runtimeSnapshotFromSteps` walks
     * backwards for the newest snapshot. Hand it the query order unreversed and
     * it reads the OLDEST report as the final one — here, a run that reported 9
     * hours mid-flight and 1.5 at the close. */
    await mission("m1");
    await snapshotStep("m1", 1, { unattended_hours: 9, verified: true });
    await snapshotStep("m1", 2, { unattended_hours: 1.5, verified: true });

    const truth = await billingReconciliation(sr, { workspace: ws, readerEmail: ALICE });
    assert.equal(truth.billable.hours, 1.5, "the closing snapshot is the report");
    assert.notEqual(truth.billable.hours, 9);
  });

  it("a re-verification that failed at a higher attempt is read, not the newest row", async () => {
    /* The reason the verdict cap is above 1. `vuh.js` orders verdicts by
     * `attempt` and takes the last; newest-by-created_date is only a PROXY for
     * that. Here the FAIL is attempt 2 and was written first, so a load that
     * took one row by created_date would hand the grader the PASS and bill an
     * hour the verifier had already withdrawn. */
    await mission("m1");
    await snapshotStep("m1", 1, { unattended_hours: 6 });
    await verdict("m1", 2, false, { created_date: "2026-08-01T00:00:00.000Z" });
    await verdict("m1", 1, true, { created_date: "2026-08-09T00:00:00.000Z" });

    const truth = await billingReconciliation(sr, { workspace: ws, readerEmail: ALICE });
    assert.equal(truth.billable.state, HOURS_STATE.NOTHING_VERIFIED);
    assert.equal(truth.billable.hours, 0, "rows exist and none passed — zero is a finding here");
    assert.equal(truth.charged_without_verification.citations[0].grade, "FAIL");
  });
});

/* ── a smaller number needs a reason, or it is a wrong number ─────────────── */

describe("what one reader may not see is withheld and counted", () => {
  it("a mission this reader cannot read is not cited to them", async () => {
    await mission("m-shared");
    await snapshotStep("m-shared", 1, { unattended_hours: 2, verified: true });
    await mission("m-private", { workspace_member_emails: [ALICE] });
    await snapshotStep("m-private", 1, { unattended_hours: 5, verified: true });

    const forBob = await billingReconciliation(sr, { workspace: ws, readerEmail: BOB });
    assert.equal(forBob.rows.missions_supplied, 1);
    assert.equal(forBob.rows.missions_hidden_from_reader, 1);
    assert.equal(citedIds(forBob).includes("m-private"), false, "the id leaks nothing either");
    assert.equal(forBob.billable.hours, 2);
  });

  it("NEGATIVE CONTROL — the owner sees both and nothing is reported as hidden", async () => {
    await mission("m-shared");
    await snapshotStep("m-shared", 1, { unattended_hours: 2, verified: true });
    await mission("m-private", { workspace_member_emails: [ALICE] });
    await snapshotStep("m-private", 1, { unattended_hours: 5, verified: true });

    const forAlice = await billingReconciliation(sr, { workspace: ws, readerEmail: ALICE });
    assert.equal(forAlice.rows.missions_hidden_from_reader, 0);
    assert.equal(forAlice.billable.hours, 7);
  });
});

/* ── how do you know which rows ───────────────────────────────────────────── */

describe("the population can be asked how it was chosen", () => {
  it("a caller that does not say gets UNKNOWN, not an implied yes", () => {
    const truth = billingTruth({
      workspace: { runs_this_month: 2, plan: "free" },
      missions: [{ id: "m1", status: "failed" }],
    });
    assert.equal(truth.rows.scope, "unstated");
    assert.equal(truth.rows.source, null);
    assert.equal(truth.rows.missions_truncated, null);
    assert.notEqual(truth.rows.missions_truncated, false, "false would be a claim nobody made");
    // The one thing that IS known without being told.
    assert.equal(truth.rows.missions_supplied, 1);
    assert.match(truth.rows.why, /UNKNOWN/);
  });

  it("no shape of this payload ever claims to cover the month it charged for", async () => {
    await mission("m1");
    const shapes = [
      billingTruth({}),
      billingTruth({ workspace: ws, missions: [{ id: "m1", status: "completed" }] }),
      await billingReconciliation(sr, { workspace: ws, readerEmail: ALICE }),
    ];
    for (const truth of shapes) {
      assert.equal(truth.rows.covers_metered_month, false);
      assert.match(truth.rows.covers_metered_month_why, /no mission ids|single integer/i);
    }
  });

  it("the two meters are still not joined, now that both are published", async () => {
    await sr.entities.Workspace.update(ws.id, {
      runs_this_month: 3,
      runs_month_key: new Date().toISOString().slice(0, 7),
    });
    const fresh = await sr.entities.Workspace.get(ws.id);
    await mission("m1", { status: "failed" });

    const truth = await billingReconciliation(sr, { workspace: fresh, readerEmail: ALICE });
    assert.equal(truth.metered.count, 3);
    assert.equal(truth.metered.verification_consulted, false);
    assert.equal(truth.charged_without_verification.count, 1);
    assert.equal(truth.charged_without_verification.joined_to_charges, false);
    // The tempting fabricated field must not exist under any spelling, at any depth.
    const blob = JSON.stringify(truth);
    assert.equal(
      /"(runs_wasted|wasted_runs|refundable_runs|owed_usd|credit_usd)"/.test(blob), false,
      "subtracting two differently-scoped counts would be a fabricated number with a convincing name",
    );
  });
});

/* ── the refund question survived the wiring unanswered ───────────────────── */

describe("the endpoint still cannot say what the user would get back", () => {
  it("the reconciliation carries the refusal with its three named absences", async () => {
    await mission("m1");
    await snapshotStep("m1", 1, { unattended_hours: 10, verified: true });

    const truth = await billingReconciliation(sr, { workspace: ws, readerEmail: ALICE });
    // Ten verified hours, published, and still no amount attached to them.
    assert.equal(truth.billable.hours, 10);
    assert.equal(truth.amount.usd, null);
    assert.equal(truth.amount.per_unit_usd, null);
    assert.equal(truth.refund.answerable, false);
    assert.equal(truth.refund.amount_usd, null);
    assert.deepEqual(
      truth.refund.blockers.map((b) => b.id),
      ["no-charge-ledger", "no-refund-row", "no-per-hour-rate"],
    );
  });
});
