/**
 * THE SAME MISSION, TWO SCREENS, OPPOSITE WORDS.
 *
 * Followed one machine mission through every hop — browser → enqueue → claim →
 * worker → snapshot → screen — and the row loses the fields that decide its own
 * run word on the way out of the cloud.
 *
 * `missionRunState` has two branches and picks between them on ONE question:
 * does this work need a linked machine? It reads `source: "cli"` (isCliMission)
 * and `executor: "cli://…"` to answer. For machine work the evidence is the
 * LEASE — the docstring is explicit that a stale lease means no machine is on
 * the mission whatever else says otherwise. For cloud work there is no lease to
 * hold, so the ledger alone is enough to say Working.
 *
 * Both readers of that derivation are handed a row with those fields removed:
 *
 *   · `snapshot.missions` — the array MissionsView renders — comes from a select
 *     in workspace/index.ts that lists `kind, repo, executor, lease_holder,
 *     leased_at` and NOT `source`.
 *   · `snap.mission_cards` — which `missionSummary` prefers, so it is what
 *     MissionDetailView derives from — is rebuilt field by field in
 *     `buildOsBriefSnapshot` and carries none of the four.
 *
 * Measured, on a mission claimed 20 minutes ago with a 15-minute TTL — nobody
 * holds it, and seven steps sit in its ledger from before the worker vanished:
 *
 *     Missions list  → "No worker"        (executor survived; falls to STALLED)
 *     Mission detail → "Working"          (cloud branch, ledger is enough)
 *
 * The second is a lie about the only thing the screen exists to report, and it
 * is the lie the lease was introduced to make impossible. The detail view is
 * not even missing the facts: `fetchMissionDetail` returns `detail.mission`,
 * the full row, and the view already reads its title, status and goal — it just
 * never asked it for the run word.
 *
 * THE OTHER HALF, asserted as hard as the defect: a mission that IS being
 * worked must still read Working through a card. Making every card read
 * "No worker" because some of them lied would be the same failure inverted.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  MACHINE_CLAIM_TTL_MS,
  missionRunState,
  RUN_STATE,
  RUN_STATE_LABEL,
} from "../base44/shared/machine-claim.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const edge = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/os-brief-edge.ts")).href
);

const NOW = Date.parse("2026-08-24T12:00:00.000Z");
const EXPIRED = new Date(NOW - MACHINE_CLAIM_TTL_MS - 5 * 60_000).toISOString();
const FRESH = new Date(NOW - 60_000).toISOString();

/** The row as `missions` holds it: enqueued by the machine funnel, then abandoned. */
const ABANDONED = Object.freeze({
  id: "m-abandoned",
  title: "Close the runCommand budget",
  goal: "Close the runCommand budget",
  status: "running",
  source: "cli",
  kind: "machine_queue",
  repo: "acme/billing",
  executor: "cli://claude-code",
  lease_holder: "claimdig:deadbeef",
  leased_at: EXPIRED,
  updated_at: new Date(NOW).toISOString(),
  step_count: 7,
  last_step: { title: "ran the suite", kind: "run", at: EXPIRED, seq: 7 },
});

/** The same shape, held by a worker that is still renewing. */
const WORKING = Object.freeze({ ...ABANDONED, id: "m-working", leased_at: FRESH });

const cardFor = (mission) =>
  edge.buildOsBriefSnapshot({ missions: [mission] }).mission_cards[0];

describe("PREMISE — the lease is the evidence, and it has expired", () => {
  it("the full row reads No worker: nothing holds it, ledger or no ledger", () => {
    const run = missionRunState(ABANDONED, [], NOW);
    assert.notEqual(run, RUN_STATE.WORKING, "an expired lease cannot read as Working");
    assert.equal(RUN_STATE_LABEL[run] !== "Working", true);
  });

  it("the same row with a live lease reads Working — the control", () => {
    assert.equal(missionRunState(WORKING, [], NOW), RUN_STATE.WORKING);
  });
});

describe("a mission card carries what the run derivation reads", () => {
  /**
   * Asserted on the card the snapshot actually builds, not on a list of column
   * names, so the next edit to `buildOsBriefSnapshot` cannot drop one silently.
   */
  it("the card names the work as machine work", () => {
    const card = cardFor(ABANDONED);
    assert.equal(card.source, "cli", "the card forgot `source` — isCliMission answers no");
    assert.equal(card.kind, "machine_queue", "the card forgot `kind`");
    assert.equal(card.executor, "cli://claude-code", "the card forgot `executor`");
    assert.equal(card.repo, "acme/billing", "the card forgot `repo` — claimability cannot answer");
  });

  it("THE DEFECT: an abandoned machine mission does not read Working off its card", () => {
    const run = missionRunState(cardFor(ABANDONED), [], NOW);
    assert.notEqual(
      run,
      RUN_STATE.WORKING,
      "Mission detail said Working for a mission whose lease expired 20 minutes ago",
    );
    assert.equal(run, missionRunState(ABANDONED, [], NOW), "card and row must answer alike");
  });

  it("a mission that IS being worked still reads Working off its card", () => {
    assert.equal(missionRunState(cardFor(WORKING), [], NOW), RUN_STATE.WORKING);
  });

  it("a card built from a row that never loaded those fields still answers", () => {
    // Absent is absent: a caller with no `source` to give must not crash the
    // derivation, and must not be upgraded into a claim either.
    const bare = cardFor({ id: "m-bare", status: "running" });
    assert.equal(bare.source, null);
    assert.equal(bare.kind, null);
    assert.equal(typeof missionRunState(bare, [], NOW), "string");
  });
});

describe("the snapshot select hands over the fields it decides with", () => {
  const src = read("supabase/functions/workspace/index.ts");

  it("the os missions select carries `source`", () => {
    // Sibling of the lease_holder / leased_at guard in
    // a-running-mission-can-be-watched.test.js, and for the same reason:
    // without `source`, isCliMission is false for every row on this plane and
    // the CLI branch of missionRunState is unreachable.
    const at = src.indexOf("const { data: missionsForJudgment");
    assert.ok(at > 0, "HARNESS: the os missions select was not found");
    const osSel = src.slice(at, at + 700);
    assert.match(osSel, /\bsource\b/, "the os select omits source");
  });
});

describe("the detail screen asks the row it already fetched", () => {
  const view = read("src/components/os/views/MissionDetailView.jsx");

  it("the run word is derived from detail.mission when it has arrived", () => {
    // `detail.mission` is the FULL row from workspace{action:"mission_detail"}
    // (`select("*")`). The view already reads its title, status and goal. The
    // run word was the one thing still taken from the summary card alone.
    const at = view.indexOf("missionHonestyWords(");
    assert.ok(at > 0, "HARNESS: the detail view no longer derives honesty words");
    // The CALL, not the lines after it. Sliced to a fixed width this assertion
    // passed against the unfixed file, because `const goal = realText(
    // detail?.mission?.goal, …)` sits two lines below and matched instead.
    const end = view.indexOf(";", at);
    assert.ok(end > at, "HARNESS: the honesty-words call does not end in this file");
    const call = view.slice(at, end);
    assert.match(
      call,
      /detail\?\.mission/,
      "the detail view derives the run word from the summary card, not the row it fetched",
    );
  });
});
