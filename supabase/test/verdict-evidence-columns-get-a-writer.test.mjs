/**
 * `_shared/verdict-evidence-write.ts` LANDED AT `3f68810` COMPLETELY UNGRADED.
 *
 * Migration 20260830093000 added five columns to `public.verdicts` — `pack_digest`,
 * `skills_granted`, `self_critique_path`, `self_critique_digest`, `attempt_cost` —
 * and said in its own words "NOTHING WRITES THESE YET". `3f68810` gave them a
 * writer. Its own report: "no test names it… it is type-checked and otherwise
 * ungraded." This file is that grade, and it pins the four things the module's
 * own header argues for at length rather than the whole surface, because those
 * four are the ones a careless rewrite would silently undo:
 *
 *   1. THE FORGED-STEP REJECTION. `skills_granted` is written at CLAIM time from
 *      the cloud's own `mission_steps` rows, and the forgery is closed by a
 *      mechanism that already existed before this module did: `report/index.ts`'s
 *      step-write action spreads the caller's payload and THEN overwrites
 *      `payload.source` with `"cli"`, so `source: "cloud_claim"` is unreachable
 *      from the wire. A worker step that carries the grant shape but the
 *      worker's own source must read back as `null` — not as an empty grant,
 *      which would be indistinguishable from "the cloud never recorded one".
 *
 *   2. `usd_source` IS STAMPED, NEVER ACCEPTED. `MissionDetailView`'s allowlist
 *      trusts `"ledger:attempt_cost"` precisely because that column is written by
 *      `verify` and never by the worker being graded. Passing the machine's own
 *      `usd_source` through would let a worker post `usd_source: "ledger"` and
 *      put an unmeasured dollar in the founder's headline.
 *
 *   3. THE ABSOLUTE-PATH REFUSAL. `self_critique_path` must be repo-relative; an
 *      absolute path is the customer's own home directory leaking into this
 *      company's database.
 *
 *   4. THE MISSING-COLUMN FALLBACK. Functions and migrations deploy on separate
 *      commands, and the live plane was deployed 2026-08-22 — eight days before
 *      this migration. A handler that assumes the five columns exist turns every
 *      Verdict on that plane into a 500. The insert must retry WITHOUT the five
 *      columns and report `columns_present: false`, not swallow the failure and
 *      not claim a measurement that was never stored.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");

const ev = await import(
  pathToFileURL(join(SUPA, "functions/_shared/verdict-evidence-write.ts")).href
);

const REPORT = read("functions/report/index.ts");
const VERIFY = read("functions/verify/index.ts");

/** Comments may cite a rule; only code can break one — same helper as the file
 * beside this one (fleet-queue.test.mjs). */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}
const REPORT_CODE = stripComments(REPORT);
const VERIFY_CODE = stripComments(VERIFY);

/* ───────────────────── 1. the forged-step rejection ───────────────────── */

describe("skills_granted is written at claim time, and a worker cannot forge it", () => {
  const pairs = [{ slug: "release-notes", version: "3" }, { slug: "triage", version: "1" }];

  it("grantStepPayload always stamps CLOUD_CLAIM_SOURCE — the caller cannot choose the source", () => {
    const payload = ev.grantStepPayload(pairs, { employee: true });
    assert.equal(payload.source, ev.CLOUD_CLAIM_SOURCE);
    assert.equal(payload.stwin_type, ev.GRANT_STEP_TYPE);
    assert.deepEqual(payload.skills, [
      { slug: "release-notes", version: "3" },
      { slug: "triage", version: "1" },
    ]);
  });

  it("a step the cloud wrote at claim time reads back as the grant", () => {
    const step = { id: "s1", seq: 5, kind: "note", payload: ev.grantStepPayload(pairs) };
    assert.deepEqual(ev.skillsGrantedFromSteps([step]), pairs);
  });

  it("MEASURED (edge-hand, 3f68810): a forged step — same shape, worker's own "
    + "source \"cli\" — reads back as null, not as the worker's claimed grant", () => {
    const forged = {
      id: "s1",
      seq: 5,
      kind: "note",
      payload: {
        stwin_type: ev.GRANT_STEP_TYPE,
        source: "cli", // what report/index.ts stamps on every worker-submitted step
        skills: [{ slug: "root-access", version: "99" }],
        recorded_by: "worker_forged",
      },
    };
    assert.equal(
      ev.skillsGrantedFromSteps([forged]),
      null,
      "a worker-sourced step must not be readable as the cloud's claim-time grant",
    );
  });

  it("a real cloud claim is not shadowed by a later forged note with the same stwin_type", () => {
    const real = { id: "s1", seq: 1, kind: "note", payload: ev.grantStepPayload(pairs) };
    const forged = {
      id: "s2",
      seq: 2,
      kind: "note",
      payload: { stwin_type: ev.GRANT_STEP_TYPE, source: "cli", skills: [{ slug: "evil" }] },
    };
    // "last cloud-written wins" — the forged row must be filtered out before
    // the "last" rule is applied, or a later forgery could overwrite a real grant.
    assert.deepEqual(ev.skillsGrantedFromSteps([real, forged]), pairs);
  });

  it("THE MECHANISM THAT CLOSES THE FORGERY: report/index.ts overwrites "
    + "payload.source AFTER spreading the caller's payload, on the step-write path", () => {
    const at = REPORT_CODE.indexOf('action === "step" || action === "steps"');
    assert.ok(at > 0, "HARNESS: report no longer has a step/steps action");
    const block = REPORT_CODE.slice(at, REPORT_CODE.indexOf('action === "release"', at));
    const insertAt = block.indexOf(".insert({");
    assert.ok(insertAt > 0, "HARNESS: the step write no longer inserts via .insert({");
    const insertLit = block.slice(insertAt, block.indexOf("}).select(", insertAt));
    const spreadAt = insertLit.indexOf("...rawPayload");
    const sourceAt = insertLit.indexOf('source: "cli"');
    assert.ok(spreadAt > 0 && sourceAt > 0, "HARNESS: the payload literal changed shape");
    assert.ok(
      sourceAt > spreadAt,
      "payload.source must be overwritten AFTER the caller's payload is spread — "
        + "spread-then-override is what makes source: \"cloud_claim\" unreachable from the wire; "
        + "reversing the order would let a worker set its own source",
    );
  });

  it("the grant is read from the cloud's own rows (steps), never accepted from the verify body", () => {
    // The second argument (audit F249) is the mission's claim_count, read from
    // the missions row — still nothing off the body.
    const at = VERIFY_CODE.indexOf("verdictEvidenceColumns({ body, steps }");
    assert.ok(at > 0, "HARNESS: verify no longer calls verdictEvidenceColumns with { body, steps }");
    // skills_granted must never be read straight off `body` anywhere in verify —
    // that would let the worker being graded assert its own grant.
    assert.doesNotMatch(VERIFY_CODE, /body\.skills_granted/);
  });
});

/* ───────────────────── 2. usd_source is stamped, never accepted ───────────────────── */

describe("usd_source is stamped, never accepted", () => {
  it("a machine-reported usd is always stamped MACHINE_COST_SOURCE, whatever usd_source it sent", () => {
    const out = ev.attemptCostValue({ usd: 12.5, usd_source: "ledger" });
    assert.ok(out, "a valid usd must still be recorded");
    assert.equal(out.usd, 12.5);
    assert.equal(
      out.usd_source,
      ev.MACHINE_COST_SOURCE,
      "the caller's usd_source must never survive — that would launder a self-report as a ledger measurement",
    );
    assert.notEqual(out.usd_source, "ledger");
  });

  it("also true when the caller sends the exact allowlisted string", () => {
    const out = ev.attemptCostValue({ usd: 1, usd_source: "ledger:attempt_cost" });
    assert.equal(out.usd_source, ev.MACHINE_COST_SOURCE);
  });

  it("MACHINE_COST_SOURCE is the string that gets refused twice over on the render side "
    + "(src/components/os/views/MissionDetailView.jsx isLedgerCostSource): "
    + "absent from LEDGER_COST_SOURCES and matched by its self-report pattern", () => {
    const view = read("../src/components/os/views/MissionDetailView.jsx");
    const listAt = view.indexOf("LEDGER_COST_SOURCES");
    assert.ok(listAt > 0, "HARNESS: the render-side allowlist moved or was renamed");
    const list = view.slice(listAt, view.indexOf("]);", listAt));
    assert.doesNotMatch(list, /machine:self_report/, "the stamped source must not be on the allowlist");
    const fnAt = view.indexOf("function isLedgerCostSource");
    assert.ok(fnAt > 0, "HARNESS: isLedgerCostSource was renamed or removed");
    const guardBlock = view.slice(fnAt, view.indexOf("}", fnAt) + 1);
    assert.match(
      guardBlock,
      /self\[-_\]\?report/,
      "the renderer's self-report pattern must still exist to catch the stamped source",
    );
    assert.match(ev.MACHINE_COST_SOURCE, /self[-_]?report/i);
  });

  it("no cost fields is null, never an object of zeros", () => {
    assert.equal(ev.attemptCostValue({}), null);
    assert.equal(ev.attemptCostValue(null), null);
    assert.equal(ev.attemptCostValue(undefined), null);
  });

  it("a usd of exactly zero is still measured and still stamped (zero is not absence)", () => {
    const out = ev.attemptCostValue({ usd: 0, usd_source: "ledger" });
    assert.equal(out.usd, 0);
    assert.equal(out.usd_source, ev.MACHINE_COST_SOURCE);
  });
});

/* ───────────────────── 3. the absolute-path refusal ───────────────────── */

describe("self_critique_path must be repo-relative — an absolute path is a customer's home directory", () => {
  it("a POSIX absolute path is refused", () => {
    assert.equal(ev.relativeEvidencePath("/Users/jane/repo/notes/critique.md"), null);
  });

  it("a home-relative (~) path is refused", () => {
    assert.equal(ev.relativeEvidencePath("~/repo/critique.md"), null);
  });

  it("a Windows drive path is refused", () => {
    assert.equal(ev.relativeEvidencePath("C:\\Users\\jane\\repo\\critique.md"), null);
    assert.equal(ev.relativeEvidencePath("C:/Users/jane/repo/critique.md"), null);
  });

  it("a path that climbs out of the repository is refused, even mid-path", () => {
    assert.equal(ev.relativeEvidencePath("../secrets/critique.md"), null);
    assert.equal(ev.relativeEvidencePath("notes/../../etc/passwd"), null);
  });

  it("a repo-relative path is accepted, unchanged", () => {
    assert.equal(
      ev.relativeEvidencePath(".claude/skills/employee/critique.md"),
      ".claude/skills/employee/critique.md",
    );
  });

  it("verdictEvidenceColumns drops the whole self-critique pair when the path is absolute", () => {
    const out = ev.verdictEvidenceColumns({
      body: {
        self_critique_path: "/Users/jane/repo/critique.md",
        self_critique_digest: "a".repeat(64),
      },
    });
    assert.ok(!("self_critique_path" in out.columns));
    assert.ok(!("self_critique_digest" in out.columns), "a digest without its path must not be stored either");
    assert.equal(out.any, false);
  });
});

/* ───────────────────── 4. the missing-column fallback ───────────────────── */

describe("the insert retries WITHOUT the five columns on a plane that predates the migration", () => {
  it("PostgREST's schema-cache miss (PGRST204) on a named evidence column is recognized", () => {
    assert.equal(
      ev.isMissingEvidenceColumn({ code: "PGRST204", message: "Could not find the 'pack_digest' column of 'verdicts'" }),
      true,
    );
  });

  it("Postgres's undefined-column (42703) on a named evidence column is recognized", () => {
    assert.equal(
      ev.isMissingEvidenceColumn({ code: "42703", message: 'column "skills_granted" of relation "verdicts" does not exist' }),
      true,
    );
  });

  it("all five column names are recognized, not just one", () => {
    for (const col of ["pack_digest", "skills_granted", "self_critique_path", "self_critique_digest", "attempt_cost"]) {
      assert.equal(
        ev.isMissingEvidenceColumn({ code: "42703", message: `column "${col}" does not exist` }),
        true,
        `${col} must be recognized as an evidence column`,
      );
    }
  });

  it("a DIFFERENT missing column is not retried under this cause — the wrong cause must not be recorded", () => {
    assert.equal(
      ev.isMissingEvidenceColumn({ code: "42703", message: 'column "unrelated_column" does not exist' }),
      false,
    );
  });

  it("no error at all is not a missing column", () => {
    assert.equal(ev.isMissingEvidenceColumn(null), false);
    assert.equal(ev.isMissingEvidenceColumn(undefined), false);
  });

  it("an error naming the column but neither the right code nor a recognizable phrase is not matched", () => {
    assert.equal(
      ev.isMissingEvidenceColumn({ code: "23505", message: "duplicate key on pack_digest" }),
      false,
      "a name collision alone must not be read as the column being absent",
    );
  });

  it("verify/index.ts only falls back when the FIRST insert failed AND there was evidence to lose", () => {
    const at = VERIFY_CODE.indexOf("const fellBack =");
    assert.ok(at > 0, "HARNESS: verify no longer computes fellBack");
    const block = VERIFY_CODE.slice(at, VERIFY_CODE.indexOf(";", VERIFY_CODE.indexOf(";", VERIFY_CODE.indexOf(";", at) + 1) + 1) + 1);
    assert.match(block, /Boolean\(firstInsert\.error\)/);
    assert.match(block, /evidence\.any/);
    assert.match(block, /isMissingEvidenceColumn\(firstInsert\.error\)/);
  });

  it("the retry insert re-writes decision.row WITHOUT the evidence columns", () => {
    const at = VERIFY_CODE.indexOf("const retry = fellBack");
    assert.ok(at > 0, "HARNESS: verify no longer defines a fallback retry");
    const stmt = VERIFY_CODE.slice(at, VERIFY_CODE.indexOf(";", at) + 1);
    assert.match(stmt, /\.insert\(decision\.row\)/);
    assert.doesNotMatch(
      stmt,
      /\.\.\.evidence\.columns/,
      "the fallback insert must not still carry the five columns — that is the whole point of the retry",
    );
  });

  it("columns_present in the recorded evidence reflects whether the fallback actually fired", () => {
    const at = VERIFY_CODE.indexOf("const evidenceRecorded =");
    assert.ok(at > 0, "HARNESS: verify no longer builds evidenceRecorded");
    const line = VERIFY_CODE.slice(at, VERIFY_CODE.indexOf("\n", at));
    assert.match(line, /columns_present:\s*!fellBack/);
  });

  it("a successful insert with all five columns reports columns_present: true", () => {
    const out = ev.verdictEvidenceColumns({ body: { attempt_cost: { usd: 1 } }, steps: [] });
    assert.equal(out.record.columns_present, true, "verdictEvidenceColumns itself never knows about a failed insert");
  });
});
