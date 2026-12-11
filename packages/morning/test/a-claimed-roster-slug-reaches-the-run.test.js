/**
 * THE CLAIM'S ROSTER SLUG REACHES THE RUN — THROUGH THE PRODUCTION CLAIM PATH.
 *
 * test/a-roster-agent-reaches-the-participant.test.js proves the binding at
 * `runMission`, the layer that writes it. This is the layer above (CLAUDE.md
 * rule 6): a real `watchOnce` in a child process claims a mission from the fake
 * cloud whose claim carries `employee.roster_slug`, the way the plane will
 * (ROSTER-WIRING §6 Step 2, `_shared/employee-claim.ts`). If watch.js ever
 * rebuilt the employee from named fields, or dropped it, the run below would be
 * an unbound run and nothing at the runMission layer could see it.
 *
 * OBSERVABLES: the claimed repo holds `.claude/agents/<slug>.md` whose body
 * hashes to employees/agents/<slug>.md's body, the worker's stderr names the
 * slug and hash, and the receipt beside the ledger carries `agent.slug` and
 * `agent.body_sha256`. Control: the same claim with no slug leaves none of it.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, runWorker, mustHaveRun, cleanupTempDirs, ledger } from "./helpers/overnight.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const SLUG = "legal-counsel";
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
function bodyOf(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, "harness failure: a roster file with no frontmatter block");
  return text.slice(m[0].length);
}
const EXPECTED = sha256(bodyOf(readFileSync(join(HERE, "..", "employees", "agents", `${SLUG}.md`), "utf8")));

const EMPLOYEE = (extra) => ({
  id: "ag_claim", display_name: "Rae", role_title: "Legal Counsel", department_id: "legal", ...extra,
});

function explain(run, machine) {
  return `\nexit=${run.code}\nstdout:\n${run.stdout.slice(-3000)}\nstderr:\n${run.stderr.slice(-3000)}`
    + `\nledger types: ${ledger(machine).map((e) => e.type).join(", ")}`;
}

describe("a claimed mission carries its roster slug to the run", () => {
  let cloud;
  let bound, unbound;
  before(async () => {
    cloud = await startFakeCloud();
    bound = newFixtureMachine("roster-bound");
    cloud.addMission({ id: "m-roster", goal: "make divide raise on zero", employee: EMPLOYEE({ roster_slug: SLUG }) });
    bound.run = await runWorker(bound, cloud, { timeoutMs: 300_000 });
    unbound = newFixtureMachine("roster-unbound");
    cloud.addMission({ id: "m-plain", goal: "make divide raise on zero", employee: EMPLOYEE({ roster_slug: null }) });
    unbound.run = await runWorker(unbound, cloud, { timeoutMs: 300_000 });
  });
  after(async () => { await cloud?.close(); cleanupTempDirs(); });

  it("bound: the claimed repo holds the roster agent's own body, and the run says so", () => {
    mustHaveRun(bound.run, assert, "bound worker");
    assert.ok(ledger(bound).some((e) => e.type === "MissionCreated"),
      `HARNESS FAILURE: the claimed mission never started${explain(bound.run, bound)}`);
    const p = join(bound.repo, ".claude", "agents", `${SLUG}.md`);
    assert.ok(existsSync(p), `the claim's roster_slug never reached the run — watch.js dropped it${explain(bound.run, bound)}`);
    assert.equal(sha256(bodyOf(readFileSync(p, "utf8"))), EXPECTED);
    assert.match(bound.run.stderr, new RegExp(`roster: ${SLUG} · sha256 ${EXPECTED.slice(0, 12)}`));
  });

  it("bound: the receipt names the slug and the body hash", () => {
    mustHaveRun(bound.run, assert, "bound worker");
    const rp = join(bound.repo, ".stwin", "receipt.json");
    assert.ok(existsSync(rp), `HARNESS FAILURE: the claimed mission was never graded${explain(bound.run, bound)}`);
    const r = JSON.parse(readFileSync(rp, "utf8"));
    assert.equal(r.agent?.slug, SLUG, `the receipt names no agent: ${JSON.stringify(r.agent)}`);
    assert.equal(r.agent?.body_sha256, EXPECTED);
  });

  it("unbound (roster_slug: null): no agent file, no roster line, no agent on the receipt", () => {
    mustHaveRun(unbound.run, assert, "unbound worker");
    assert.ok(ledger(unbound).some((e) => e.type === "MissionCreated"),
      `HARNESS FAILURE: the claimed mission never started${explain(unbound.run, unbound)}`);
    assert.equal(existsSync(join(unbound.repo, ".claude", "agents")), false);
    assert.doesNotMatch(unbound.run.stderr, /roster:/);
    const rp = join(unbound.repo, ".stwin", "receipt.json");
    assert.ok(existsSync(rp), `HARNESS FAILURE: the claimed mission was never graded${explain(unbound.run, unbound)}`);
    assert.equal("agent" in JSON.parse(readFileSync(rp, "utf8")), false);
  });
});
