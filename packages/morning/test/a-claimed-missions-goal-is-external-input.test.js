/**
 * SEC-18 (a): A CLAIMED MISSION'S GOAL IS EXTERNAL INPUT, AND THE LEDGER SAYS SO.
 *
 * stwin's `deriveTaint` (E3) reads `contract.intent_provenance` out of the
 * frozen `MissionCreated`. Before this, a claimed mission with no done-when —
 * or one whose done-when resolved through the operator's allowlist — froze a
 * contract with nothing but local provenance, so a goal written by whoever
 * could enqueue on the plane ran as if the founder had typed it, and
 * `tainted-escalation` never fired (a push went unattended).
 *
 * Observable: `MissionCreated.payload.contract.intent_provenance` on the
 * ledger `runMission` produced — "remote" for a claimed mission, absent for
 * the identical local one. `MissionCreated` itself is asserted first, so a
 * mission that never started reads as HARNESS FAILURE, not as a pass.
 *
 * What it then REQUIRES (push needs a human) is proven at stwin's layer:
 * packages/stwin/test/attack/external-content-taints-the-mission.test.js.
 * morning runs its vendored stwin, which carries E3 only after re-vendoring.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMission, stampIntentProvenance } from "../lib/run.js";

process.env.MORNING_CREDENTIAL_STORE = "file";
const made = [];
const prevHome = process.env.HOME;
after(() => { process.env.HOME = prevHome; for (const d of made) rmSync(d, { recursive: true, force: true }); });

function scratch(prefix) { const d = mkdtempSync(join(tmpdir(), prefix)); made.push(d); return d; }

function repoWithRedTests() {
  const repo = scratch("morning-intent-");
  const g = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.invalid"); g("config", "user.name", "t");
  writeFileSync(join(repo, "package.json"), JSON.stringify({
    name: "p", version: "1.0.0", scripts: { test: "node -e \"process.exit(require('fs').existsSync('done.txt')?0:1)\"" },
  }));
  g("add", "-A"); g("commit", "-qm", "init");
  return repo;
}

function frozenIntent(repo) {
  const ev = join(repo, ".stwin", "events.jsonl");
  assert.ok(existsSync(ev), "HARNESS FAILURE — runMission left no ledger, so no mission started");
  const created = readFileSync(ev, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .filter((e) => e.type === "MissionCreated");
  assert.equal(created.length, 1, "HARNESS FAILURE — expected exactly one MissionCreated");
  return created[0].payload.contract.intent_provenance;
}

describe("SEC-18: the goal's provenance is frozen into the mission", () => {
  it("a claimed mission with no done-when is frozen as remote intent", { timeout: 180_000 }, async () => {
    process.env.HOME = scratch("morning-intent-home-");
    const repo = repoWithRedTests();
    await runMission({ repo, goal: "a goal from the plane", doneWhen: null, provenance: "remote", demo: true, cloud: false });
    assert.equal(frozenIntent(repo), "remote",
      "a claimed mission started with a contract that says nothing about where its goal came from");
  });

  it("the identical local run is not", { timeout: 180_000 }, async () => {
    process.env.HOME = scratch("morning-intent-home-");
    const repo = repoWithRedTests();
    await runMission({ repo, goal: "a goal typed here", doneWhen: null, provenance: "local", demo: true, cloud: false });
    assert.equal(frozenIntent(repo), undefined, "a local mission was marked as externally sourced");
  });
});

describe("stampIntentProvenance", () => {
  const contract = (extra = {}) => {
    const repo = scratch("morning-stamp-");
    writeFileSync(join(repo, "contract.json"), JSON.stringify({ outcomes: [{ id: "t", run: "npm test" }], ...extra }));
    return repo;
  };
  const read = (repo) => JSON.parse(readFileSync(join(repo, "contract.json"), "utf8"));

  it("stamps any non-local provenance as remote, and is idempotent", () => {
    for (const p of ["remote", "machine_queue", "fleet"]) {
      const repo = contract();
      assert.deepEqual(stampIntentProvenance(repo, p), { changed: true });
      assert.equal(read(repo).intent_provenance, "remote");
      assert.deepEqual(stampIntentProvenance(repo, p), { changed: false });
    }
  });

  it("a local run removes the stamp an earlier claim left in the same file", () => {
    const repo = contract({ intent_provenance: "remote" });
    assert.deepEqual(stampIntentProvenance(repo, "local"), { changed: true });
    assert.equal("intent_provenance" in read(repo), false);
    assert.deepEqual(stampIntentProvenance(repo, "local"), { changed: false });
  });

  it("an unreadable contract is an error, never a silent clean start (R11)", () => {
    const repo = scratch("morning-stamp-bad-");
    writeFileSync(join(repo, "contract.json"), "{not json");
    assert.ok(stampIntentProvenance(repo, "remote").error);
    writeFileSync(join(repo, "contract.json"), "[]");
    assert.ok(stampIntentProvenance(repo, "remote").error);
    assert.deepEqual(stampIntentProvenance(scratch("morning-stamp-none-"), "remote"), { changed: false });
  });
});
