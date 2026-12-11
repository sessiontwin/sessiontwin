/**
 * A failed skill-carriage report must never fail the mission it describes.
 *
 * `edge-hand` guaranteed the grant half's insert cannot fail a claim three
 * ways (`skill-carriage.ts`'s own header: a discarded PostgREST error, a
 * best-effort try, and an insert that runs after the lease is already
 * taken). This file proves the same shape on the worker's report half,
 * guaranteed the same three ways, named in `lib/skill-carriage.js`'s header:
 *
 *   1. `buildSkillCarriageReport` cannot throw on any input.
 *   2. `cloudSkillCarriage` sends nothing (no network call at all) when there
 *      is nothing to send, and degrades a cloud refusal to `{ok:false}`
 *      rather than throwing for the ordinary case.
 *   3. `run.js`'s own wrapper (`reportSkillCarriage`) wraps the whole thing
 *      in its own try/catch and is called, and its result attached, strictly
 *      AFTER the mission's `ok` has already been decided by `cloudClose` and
 *      `cloudVerify` — proven at the source level the same way
 *      `a-run-with-no-employee-is-not-a-run-with-one.test.js` proves a call
 *      site exists rather than re-running the whole mission pipeline (which
 *      needs a live `stwin` binary and is out of this file's reach).
 *
 * NOT_MEASURED: that a real POST to a real deployment behaves this way. No
 * network leaves this machine in this suite (`MORNING_CREDENTIAL_STORE=file`,
 * `npm test`'s own posture) — see the module headers for what remains
 * unproven on the wire.
 */
import { test, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildSkillCarriageReport } from "../lib/skill-carriage.js";

describe("buildSkillCarriageReport never throws", () => {
  test("across a spread of malformed inputs", () => {
    const garbage = [null, undefined, 42, "x", {}, [1, 2, 3], () => {}];
    for (const employeeSkills of garbage) {
      for (const applied of garbage) {
        for (const missionId of garbage) {
          assert.doesNotThrow(() => buildSkillCarriageReport({ employeeSkills, applied, missionId }));
        }
      }
    }
  });
});

describe("cloudSkillCarriage — nothing to send means no request at all", () => {
  let cloudSkillCarriage;
  let saveCloudConfig;
  let home;
  let savedHome;
  let posted;
  let originalFetch;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-skill-carriage-wire-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";

    posted = [];
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    };

    const mod = await import(`../lib/cloud.js?t=skill-carriage-wire-${Date.now()}`);
    cloudSkillCarriage = mod.cloudSkillCarriage;
    saveCloudConfig = mod.saveCloudConfig;
    saveCloudConfig({
      token: "stwin_carriage",
      workspace_id: "ws-carriage",
      api_base: "https://example.test/api/functions",
    });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  test("null body — no network call, ok:true, sent:0", async () => {
    posted.length = 0;
    const r = await cloudSkillCarriage(null);
    assert.equal(r.ok, true);
    assert.equal(r.sent, 0);
    assert.equal(posted.length, 0, "buildSkillCarriageReport already said there was nothing to report — do not ask the wire again");
  });

  test("a body with an empty skills array — no network call either", async () => {
    posted.length = 0;
    const r = await cloudSkillCarriage({ action: "skills_carried", mission_id: "m-1", skills: [] });
    assert.equal(r.ok, true);
    assert.equal(posted.length, 0);
  });

  test("a real body posts action + mission_id + claim_token + skills verbatim", async () => {
    posted.length = 0;
    const body = {
      // The real wire word, confirmed against edge-hand's receiver
      // (`report/index.ts`, `MACHINE_MUTATION_ACTIONS`) — past tense, plural
      // subject, deliberately not `skill_carries`, the table it writes.
      action: "skills_carried",
      mission_id: "m-1",
      claim_token: "morning:host:lease",
      skills: [{ slug: "s", outcome: "written", bytes: 7, digest: "a".repeat(64) }],
    };
    const r = await cloudSkillCarriage(body);
    assert.equal(r.ok, true);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].action, "skills_carried");
    assert.equal(posted[0].mission_id, "m-1");
    assert.equal(posted[0].claim_token, "morning:host:lease");
    assert.deepEqual(posted[0].skills, body.skills);
  });

  test("a cloud refusal degrades to {ok:false}, it does not throw", async () => {
    // A GENERIC refusal, not a claim about what the real receiver returns for
    // any particular input — that is edge-hand's surface to measure and
    // report, not this suite's to guess at or reach for on the wire (no
    // network leaves this machine here). This proves only report()'s own
    // existing degrade path, exercised through this call site.
    globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: "refused" }) });
    const body = {
      action: "skills_carried",
      mission_id: "m-1",
      skills: [{ slug: "s", outcome: "written", bytes: 7, digest: "a".repeat(64) }],
    };
    const r = await cloudSkillCarriage(body);
    assert.equal(r.ok, false);
    assert.equal(r.status, 400,
      "any non-ok cloud response must degrade to {ok:false}, never throw into the caller");
  });
});

describe("run.js wiring — the report is placed after the mission's own ok is decided", () => {
  const run = readFileSync(new URL("../lib/run.js", import.meta.url), "utf8");

  test("reportSkillCarriage exists and wraps its own body in a try/catch", () => {
    assert.match(run, /async function reportSkillCarriage\(/);
    const start = run.indexOf("async function reportSkillCarriage(");
    const body = run.slice(start, start + 1200);
    assert.match(body, /try\s*\{/, "must guard its own body — bookkeeping must not throw into the caller");
    assert.match(body, /catch\s*\(err\)/);
  });

  test("the mission's ok:true literal is written before skills_carriage is computed, not gated by it", () => {
    const idx = run.indexOf("const skillsCarried = await reportSkillCarriage(");
    assert.notEqual(idx, -1, "the call site must exist — the answer materializeSkills already computed must actually be sent");
    const after = run.slice(idx, idx + 400);
    assert.match(after, /ok:\s*true/, "the return still says ok:true regardless of what reportSkillCarriage found");
  });

  test("skill carriage is reported strictly after cloudClose and cloudVerify in source order", () => {
    const closeIdx = run.indexOf("const closed = await cloudClose(");
    const verifyIdx = run.indexOf("const verdict = await cloudVerify(");
    const carriedIdx = run.indexOf("const skillsCarried = await reportSkillCarriage(");
    assert.ok(closeIdx > 0 && verifyIdx > closeIdx && carriedIdx > verifyIdx,
      "the mission's own evidence must be written before a single byte is spent on carriage bookkeeping");
  });

  test("materializeSkills' return value is threaded through, not thrown away", () => {
    /* Audit F38: materializeSkills is reached through applyEmployeeSkills
     * (knowledge-pack.js), which reads `skills_unknown`; its return value is
     * still what reaches syncToCloud as `skillsApplied`. */
    assert.match(run, /const \{ applied: skillsApplied, line: skLine \} = applyEmployeeSkills\(employee, repo\);/);
    assert.match(run, /skillsApplied,\n/, "skillsApplied must actually reach syncToCloud, not stop at the console line");
  });
});
