/**
 * A grant the plane failed to record is said, not swallowed.
 *
 * The claim response carries `recorded: {step, carriage, errors}`: whether the
 * plane's own claim-time writes (the SkillsGranted step, the skill_carries
 * rows) landed. They are best-effort by design and the plane reports a failure
 * instead of failing the claim, so that "the worker is told". Morning never
 * read the field. A carriage row that did not land made this worker's own
 * carriage report come back refused ("this mission was granted no such
 * skill"), and nothing in the run output or on the mission's timeline said
 * the cause was the plane's missing row.
 *
 * THE OBSERVABLE is the two places a person reads: the worker's run output
 * and the mission's timeline on the plane. The control is the same claim with
 * a clean record, which must say nothing.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { saveCloudConfig } from "../lib/cloud.js";
import { watchOnce } from "../lib/watch.js";
import { claimRecordFindings, claimRecordLine, claimRecordStep } from "../lib/claim-record.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

function seedRepo() {
  const repo = tempDir("morning-claim-record-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "test@morning.dev");
  git("config", "user.name", "morning test");
  writeFileSync(join(repo, "f.txt"), "x\n");
  git("add", "-A");
  git("commit", "-qm", "seed");
  return repo;
}

/** Run one watch cycle and keep what it printed to stderr. */
async function watchCapturing(repo) {
  const lines = [];
  const orig = console.error;
  console.error = (...a) => { lines.push(a.map(String).join(" ")); };
  try {
    const out = await watchOnce({ repo, demo: true, cloud: true });
    return { out, stderr: lines.join("\n") };
  } finally {
    console.error = orig;
  }
}

const FAILED_CARRIAGE = { step: true, carriage: false, errors: ["skill_carries: insert_failed"] };

describe("the claim response's `recorded` field reaches the run output and the timeline", () => {
  let home;
  let prevHome;
  let cloud;

  before(async () => {
    prevHome = process.env.HOME;
    home = tempDir("morning-claim-record-home-");
    process.env.HOME = home;
    cloud = await startFakeCloud();
  });

  after(async () => {
    await cloud.close();
    process.env.HOME = prevHome;
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("a carriage the plane did not record is printed and noted on the mission's timeline", { timeout: 120_000 }, async () => {
    const repo = seedRepo();
    saveCloudConfig({ workspace_id: "ws-claim-record", api_base: cloud.apiBase, token: cloud.token });
    const m = cloud.addMission({ id: "m-claim-record", goal: "a mission whose grant half-landed", executor: "cli://script" });
    m.recorded = FAILED_CARRIAGE;

    const { stderr } = await watchCapturing(repo);
    assert.ok(cloud.calls("claim").length >= 1, "harness: the mission was never claimed");

    assert.match(stderr, /the plane's record of this grant is incomplete: the skill_carries rows did not land \(skill_carries: insert_failed\)/,
      `the run output never said the plane's carriage write failed:\n${stderr}`);

    const notes = m.steps.filter((s) => s.local_event === "ClaimRecordIncomplete");
    assert.equal(notes.length, 1, `no timeline note for the plane's failed write: ${JSON.stringify(m.steps.map((s) => s.title))}`);
    assert.match(notes[0].title, /skill_carries rows not recorded/);
    assert.equal(notes[0].detail, "skill_carries: insert_failed");
    assert.equal(notes[0].kind, "note");
  });

  it("CONTROL: a clean record, and an absent one, say nothing", { timeout: 120_000 }, async () => {
    for (const [id, recorded] of [["m-clean", { step: true, carriage: true, errors: [] }], ["m-absent", undefined]]) {
      const repo = seedRepo();
      saveCloudConfig({ workspace_id: `ws-${id}`, api_base: cloud.apiBase, token: cloud.token });
      const m = cloud.addMission({ id, goal: "a mission whose grant landed", executor: "cli://script" });
      if (recorded !== undefined) m.recorded = recorded;
      const { stderr } = await watchCapturing(repo);
      assert.doesNotMatch(stderr, /record of this grant is incomplete/, `${id}: ${stderr}`);
      assert.equal(m.steps.filter((s) => s.local_event === "ClaimRecordIncomplete").length, 0, id);
    }
  });
});

describe("what counts as a finding", () => {
  it("null is NOT ATTEMPTED, not a failure; only an explicit false or an error word is reported", () => {
    assert.equal(claimRecordFindings(undefined), null);
    assert.equal(claimRecordFindings(null), null);
    assert.equal(claimRecordFindings({ step: null, carriage: null, errors: [] }), null);
    assert.equal(claimRecordFindings({ step: true, carriage: true, errors: [] }), null);
    assert.deepEqual(claimRecordFindings({ step: false, carriage: null, errors: [] }).missing, ["the SkillsGranted step"]);
    assert.deepEqual(claimRecordFindings({ step: true, carriage: true, errors: ["missions: seq_read_failed"] }).errors,
      ["missions: seq_read_failed"]);
  });

  it("the line names the consequence only when the carriage rows are missing", () => {
    assert.match(claimRecordLine(FAILED_CARRIAGE), /refused as "no such skill"; that refusal is the plane's missing row/);
    assert.doesNotMatch(claimRecordLine({ step: false, carriage: true, errors: [] }), /no such skill/);
  });

  it("the step carries the plane's words and nothing a model wrote", () => {
    const step = claimRecordStep({ step: false, carriage: false, errors: ["mission_steps: insert_failed", "skill_carries: threw"] });
    assert.equal(step.kind, "note");
    assert.match(step.title, /the SkillsGranted step and the skill_carries rows not recorded/);
    assert.equal(step.detail, "mission_steps: insert_failed; skill_carries: threw");
    assert.deepEqual(step.payload.recorded, { step: false, carriage: false, errors: ["mission_steps: insert_failed", "skill_carries: threw"] });
  });
});
