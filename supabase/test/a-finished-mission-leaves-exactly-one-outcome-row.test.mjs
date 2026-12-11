/**
 * A FINISHED MISSION LEAVES EXACTLY ONE OUTCOME ROW.
 *
 * `mission_outcomes` (20260901100000) said of itself: "NOTHING WRITES THIS
 * TABLE … the table earns its place only when a writer lands." Two writers
 * landed on two branches on two days — `_shared/mission-outcome-write.ts`
 * (2026-09-06, called from `verify`) and a second module on a branch cut
 * before it existed (2026-09-17, called from the governor's terminal
 * transitions). Merged on 2026-09-17: the 2026-09-06 writer is THE writer,
 * the second one is deleted, and every terminal transition the verifier can
 * never grade now goes through the one that remains. This file is the grade
 * for that: one writer, one row, and the row is written at every moment a
 * mission stops for good.
 *
 * What the row itself may contain — NULL for NOT_MEASURED, a counted
 * `human_touches`, tokens as both halves or neither — is graded by
 * `an-outcome-nobody-measured-is-not-a-zero.test.mjs` and is not repeated
 * here. This file holds the writer to the laws that are about WHERE and HOW
 * OFTEN:
 *
 *   · written EXACTLY ONCE: a second write for the same mission is
 *     `already_recorded` and stores nothing (`unique (mission_id)`); the first
 *     word stands.
 *   · written at the FIRST measured word — `verify`, with the verifier's word
 *     verbatim — and at the four terminal transitions the verifier can never
 *     grade (claim-capped, reaped, fleet-refused, founder-stopped), each as
 *     ABANDONED. NOT at the worker's `close` — except for a kind no verifier
 *     grades (scan, fleet), and at verify's final refusal, each INCONCLUSIVE
 *     (2026-09-29, audit F148).
 *   · no site anywhere hands the writer PASS, FAIL or INCONCLUSIVE as a
 *     literal — only the verifier's variable.
 *   · ONE module inserts into the table. A second writer would be a second
 *     opinion about the same mission, and `unique (mission_id)` would make
 *     whichever ran first the ledger's truth by accident of timing.
 *
 * The writer is EXECUTED here against a client that knows only what the
 * migrations declare (columns, the unique key, and an `approvals` table to
 * count). The call sites in the three handlers are source-scanned, because
 * Node cannot run them; `cancel-mission-probe.mjs` and
 * `stale-mission-probe.mjs` (Deno) execute the founder-stop and claim-cap
 * paths end to end and assert the row lands.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = join(SUPA, "migrations");
const FUNCTIONS = join(SUPA, "functions");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");

const mo = await import(
  pathToFileURL(join(SUPA, "functions/_shared/mission-outcome-write.ts")).href
);
const iso = await import(
  pathToFileURL(join(SUPA, "functions/_shared/isolation-assert.ts")).href
);

const TABLE = mo.MISSION_OUTCOMES_TABLE;
const WS = "9b9b9b9b-0000-4000-8000-000000000001";
const MID = "9b9b9b9b-0000-4000-8000-000000000002";
const AGENT = "9b9b9b9b-0000-4000-8000-000000000003";

/** Comments may cite a rule; only code can break one. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

/** Column names of `public.<table>` as the LAST create table across migrations declares them. */
function columnsOf(table) {
  let found = null;
  for (const name of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    const src = readFileSync(join(MIGRATIONS, name), "utf8").replace(/--[^\n]*/g, "");
    const re = new RegExp(`create table(?: if not exists)? public\\.${table}\\s*\\(`);
    const m = src.match(re);
    if (!m) continue;
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")") depth--;
    }
    const body = src.slice(start, i - 1);
    const cols = [];
    let level = 0;
    let cur = "";
    for (const ch of body) {
      if (ch === "(") level++;
      if (ch === ")") level--;
      if (ch === "," && level === 0) { cols.push(cur); cur = ""; } else cur += ch;
    }
    cols.push(cur);
    found = {
      migration: name,
      columns: new Set(cols.map((c) => c.trim().match(/^([a-z_]+)\b/)?.[1])
        .filter((n) => n && !["constraint", "primary", "unique", "check", "foreign"].includes(n))),
    };
  }
  return found;
}

/**
 * A client that knows the migration's columns, enforces `unique (mission_id)`
 * the way Postgres does — 23505 on the second row for one mission — and
 * answers the writer's `approvals` count with the rows it was seeded with.
 */
function schemaAwareClient(opts = {}) {
  const rows = [];
  const approvals = opts.approvals ?? [];
  const schema = columnsOf(TABLE);
  return {
    rows,
    from(table) {
      if (table === "approvals") {
        const q = { eq() { return q; }, limit() { return q; },
          then(res, rej) {
            return Promise.resolve(
              opts.approvalsUnreadable
                ? { data: null, count: null, error: { message: "boom" } }
                : { data: approvals, count: approvals.length, error: null },
            ).then(res, rej);
          } };
        return { select() { return q; } };
      }
      return {
        insert(row) {
          if (opts.throwOnInsert) throw new Error("client blew up mid-insert");
          if (opts.relationMissing || table !== TABLE || !schema) {
            return Promise.resolve({ data: null, error: { code: "42P01", message: `relation "public.${table}" does not exist` } });
          }
          for (const key of Object.keys(row)) {
            if (!schema.columns.has(key)) {
              return Promise.resolve({ data: null, error: { code: "42703", message: `column "${key}" of relation "${table}" does not exist` } });
            }
          }
          if (rows.some((r) => r.mission_id === row.mission_id)) {
            return Promise.resolve({
              data: null,
              error: { code: "23505", message: `duplicate key value violates unique constraint "${table}_mission_id_key"` },
            });
          }
          rows.push(row);
          return Promise.resolve({ data: [row], error: null });
        },
      };
    },
  };
}

describe("the row and the migrations agree, executed not read", () => {
  it("every key the writer sends is a column of mission_outcomes", () => {
    const schema = columnsOf(TABLE);
    assert.ok(schema, `no migration creates public.${TABLE}`);
    const row = mo.missionOutcomeRow({ workspaceId: WS, missionId: MID, verdict: "PASS", humanTouches: 0 });
    assert.ok(row, "HARNESS: the writer refused a well-formed row");
    const missing = Object.keys(row).filter((k) => !schema.columns.has(k));
    assert.deepEqual(missing, [], `the writer sends keys the table has no column for: ${missing.join(", ")}`);
  });

  it("regressions was made nullable by a migration; human_touches deliberately was NOT", () => {
    /* 20260906123000's header: `human_touches` IS measurable (it is a count
     * over `approvals`), so it stays NOT NULL and the writer counts it, and a
     * count that cannot be read refuses the row rather than writing 0.
     * `regressions` is not measurable by anything in this repository, so it
     * became nullable. A later migration that drops the NOT NULL on
     * human_touches would let a writer omit the count — the fiction with one
     * more step in front of it. */
    const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
    const all = files.map((f) => readFileSync(join(MIGRATIONS, f), "utf8").replace(/--[^\n]*/g, "")).join("\n");
    assert.match(all, /alter table public\.mission_outcomes\s+alter column regressions drop not null/);
    assert.match(all, /alter table public\.mission_outcomes\s+alter column regressions drop default/);
    assert.doesNotMatch(all, /alter column human_touches drop not null/, "human_touches is a COUNT the writer has; it stays NOT NULL");
    assert.equal(mo.missionOutcomeRow({ workspaceId: WS, missionId: MID, verdict: "PASS", humanTouches: null }), null,
      "a null count must refuse the row, not default to 0");
  });

  it("the table is on TENANT_TABLES", () => {
    assert.ok(iso.TENANT_TABLES.includes(TABLE));
  });
});

describe("written exactly once, and never throws", () => {
  it("first write is recorded with the tenant key on the row, and every cost NULL", async () => {
    const sr = schemaAwareClient();
    const out = await mo.writeMissionOutcome(sr, { workspaceId: WS, missionId: MID, verdict: "ABANDONED", employeeId: AGENT, workflowKind: "machine_queue" });
    assert.deepEqual(out, { outcome_recorded: true, outcome_status: "recorded" });
    assert.equal(sr.rows.length, 1);
    assert.equal(sr.rows[0].workspace_id, WS);
    assert.equal(sr.rows[0].employee_id, AGENT);
    assert.equal(sr.rows[0].workflow_kind, "machine_queue");
    for (const col of ["cost_usd", "tokens", "session_seconds", "wall_clock_seconds", "regressions"]) {
      assert.equal(sr.rows[0][col], null, `${col} must be NULL (NOT_MEASURED) when no attempt_cost was handed over`);
    }
  });

  it("human_touches is the approvals COUNT — 0 when none were raised, n when n were", async () => {
    const none = schemaAwareClient();
    await mo.writeMissionOutcome(none, { workspaceId: WS, missionId: MID, verdict: "ABANDONED" });
    assert.equal(none.rows[0].human_touches, 0, "zero approvals raised is a measurement, not an absence");
    const two = schemaAwareClient({ approvals: [{ id: "a1" }, { id: "a2" }] });
    await mo.writeMissionOutcome(two, { workspaceId: WS, missionId: MID, verdict: "ABANDONED" });
    assert.equal(two.rows[0].human_touches, 2);
  });

  it("a second write for the same mission is already_recorded and stores nothing — the first word stands", async () => {
    const sr = schemaAwareClient();
    await mo.writeMissionOutcome(sr, { workspaceId: WS, missionId: MID, verdict: "PASS" });
    const again = await mo.writeMissionOutcome(sr, { workspaceId: WS, missionId: MID, verdict: "ABANDONED" });
    assert.deepEqual(again, { outcome_recorded: false, outcome_status: "already_recorded" });
    assert.equal(sr.rows.length, 1);
    assert.equal(sr.rows[0].verdict, "PASS");
  });

  it("a missing table, a bad word, a missing client, an unreadable count and a client that throws each resolve to a named status — and write no row", async () => {
    const cases = [
      [schemaAwareClient({ relationMissing: true }), { verdict: "PASS" }, "outcome_relation_missing"],
      [schemaAwareClient(), { verdict: "completed" }, "outcome_bad_input"],
      [null, { verdict: "PASS" }, "outcome_no_client"],
      [schemaAwareClient({ approvalsUnreadable: true }), { verdict: "PASS" }, "outcome_touches_unreadable"],
      [schemaAwareClient({ throwOnInsert: true }), { verdict: "PASS" }, "outcome_write_failed"],
    ];
    for (const [sr, extra, status] of cases) {
      const out = await mo.writeMissionOutcome(sr, { workspaceId: WS, missionId: MID, ...extra });
      assert.deepEqual(out, { outcome_recorded: false, outcome_status: status });
      if (sr) assert.equal(sr.rows.length, 0, `${status} must store nothing`);
      assert.ok(mo.MISSION_OUTCOME_STATUSES.includes(status));
    }
  });
});

describe("where the plane writes it — the first measured word, and the four transitions nobody grades", () => {
  const VERIFY = stripComments(read("functions/verify/index.ts"));
  const REPORT = stripComments(read("functions/report/index.ts"));
  const WORKSPACE = stripComments(read("functions/workspace/index.ts"));
  const CAP = stripComments(read("functions/_shared/claim-cap-terminal.ts"));

  it("verify writes the outcome with the verifier's word, after the Verdict is stored", () => {
    const insertAt = VERIFY.indexOf(".insert({ ...decision.row");
    const at = VERIFY.indexOf("const outcome = await writeMissionOutcome(");
    assert.ok(insertAt > 0 && at > insertAt, "the outcome write must come after the verdicts insert");
    const call = VERIFY.slice(at, at + 400);
    assert.match(call, /verdict:\s*decision\.verdictColumns\.verdict/, "the word is the verifier's, verbatim");
    assert.match(call, /employeeId:\s*mission\.agent_id/);
    assert.match(call, /workflowKind:\s*mission\.kind/);
    assert.match(VERIFY, /\.\.\.outcome,/, "the status reaches the wire");
  });

  it("the claim-cap transition writes ABANDONED inside the one body report and workspace both run", () => {
    /* Moved out of report on 2026-09-17 (`_shared/claim-cap-terminal.ts`) so
     * advance could fail a capped mission whose worker will never poll. */
    const fn = CAP.slice(CAP.indexOf("async function failClaimCapExhausted("));
    for (const [name, src] of [["report", REPORT], ["workspace", WORKSPACE]]) {
      assert.match(
        src,
        /failClaimCapExhausted\(\s*sr,\s*workspaceId,\s*\w+(?: as Record<string, unknown>)?,\s*nowMs,?\s*\)/,
        `${name} never runs the transition`,
      );
    }
    const body = fn.slice(0, fn.indexOf("\n}\n") + 3);
    assert.match(body, /writeMissionOutcome\(sr, \{[\s\S]{0,200}verdict:\s*"ABANDONED"/);
    assert.match(body, /\.select\("id, agent_id, kind"\)/);
    /* audit F150: the no-transition answer is "no_row" (a refusal is its own
     * answer, "refused"), where it was `false` for both. Same pin: no row. */
    assert.match(body, /if \(!data\?\.id\) return "no_row";/, "no transition, no row");
  });

  it("workspace writes ABANDONED for a reaped (silent, founder-stopped) mission, a fleet it refused, and a mission the founder stopped", () => {
    const reapAt = WORKSPACE.indexOf('if (decision.action === "reap")');
    assert.ok(reapAt > 0, "HARNESS: the reap branch moved");
    const reap = WORKSPACE.slice(reapAt, reapAt + 2200);
    assert.match(reap, /if \(reaped\?\.id\) \{[\s\S]{0,120}writeMissionOutcome\(sr, \{[\s\S]{0,200}verdict:\s*"ABANDONED"/);
    const fleetAt = WORKSPACE.indexOf('status: "refused",');
    assert.ok(fleetAt > 0, "HARNESS: the refused-fleet write moved");
    const fleet = WORKSPACE.slice(fleetAt, fleetAt + 1200);
    assert.match(fleet, /if \(refusedFleet\?\.id\) \{[\s\S]{0,120}writeMissionOutcome\(sr, \{[\s\S]{0,200}verdict:\s*"ABANDONED"/);
    const cancelAt = WORKSPACE.indexOf('if (action === "cancel_mission")');
    assert.ok(cancelAt > 0, "HARNESS: the cancel_mission branch moved");
    const cancel = WORKSPACE.slice(cancelAt, WORKSPACE.indexOf("if (action ===", cancelAt + 10));
    assert.match(cancel, /const outcome = await writeMissionOutcome\(sr, \{[\s\S]{0,200}verdict:\s*"ABANDONED"/);
    assert.match(cancel, /mission_outcome:\s*outcome\.outcome_status/, "the founder is told whether the row landed");
  });

  it("EVERY missions -> failed write in workspace is followed by its ABANDONED row, not only the first reap", () => {
    /* The test above slices from the FIRST `decision.action === "reap"` and
     * so never saw the stall sweep's own reap, which wrote no row (audit F56).
     * Each site must reach the writer before the next site begins, so one
     * write cannot be counted for two transitions. */
    const sites = [...WORKSPACE.matchAll(/\.from\("missions"\)\s*\.update\(\{\s*status: "failed"/g)].map((m) => m.index);
    assert.ok(sites.length >= 3, `HARNESS: found only ${sites.length} failed-mission writes — the scan went blind`);
    sites.forEach((at, i) => {
      const window = WORKSPACE.slice(at, Math.min(at + 4000, sites[i + 1] ?? WORKSPACE.length));
      assert.match(
        window,
        /writeMissionOutcome\(sr, \{[\s\S]{0,200}verdict:\s*"ABANDONED"/,
        `the failed-mission write at offset ${at} leaves no outcome row: ${WORKSPACE.slice(Math.max(0, at - 200), at).split("\n").slice(-3).join(" ").trim()}`,
      );
    });
  });

  it("no site anywhere hands the writer PASS or FAIL as a literal — only the verifier's variable", () => {
    /* CHANGED 2026-09-29 (audit F148), to the correct behaviour. This also
     * forbade the literal INCONCLUSIVE, which left no way to record the two
     * finished missions no verifier grades — a mission verify refuses after
     * close, and a scan or fleet close — and the table ended up holding only
     * the survivors. INCONCLUSIVE is the table's own word for "a mission whose
     * verifier could not run"; it is allowed ONLY at those two sites, pinned
     * below. PASS and FAIL stay the verifier's alone. */
    for (const [name, src] of [["verify", VERIFY], ["report", REPORT], ["workspace", WORKSPACE], ["claim-cap-terminal", CAP]]) {
      for (const m of src.matchAll(/writeMissionOutcome\(sr, \{[\s\S]{0,300}?\}\)/g)) {
        assert.doesNotMatch(m[0], /verdict:\s*"(PASS|FAIL)"/, `${name} invents a verdict word`);
      }
    }
    for (const [name, src] of [["workspace", WORKSPACE], ["claim-cap-terminal", CAP]]) {
      for (const m of src.matchAll(/writeMissionOutcome\(sr, \{[\s\S]{0,300}?\}\)/g)) {
        assert.doesNotMatch(m[0], /verdict:\s*"INCONCLUSIVE"/, `${name} writes INCONCLUSIVE outside the two ungraded sites`);
      }
    }
    const inconclusive = (src) => [...src.matchAll(/writeMissionOutcome\(sr, \{[\s\S]{0,300}?verdict:\s*"INCONCLUSIVE"/g)].length;
    assert.equal(inconclusive(VERIFY), 1, "verify writes INCONCLUSIVE once: on its final refusal");
    assert.equal(inconclusive(REPORT), 1, "report writes INCONCLUSIVE once: at a close no verifier follows");
    const refusal = VERIFY.slice(VERIFY.indexOf("if (!decision.ok) {"), VERIFY.indexOf(".insert({ ...decision.row"));
    assert.match(refusal, /const ungraded = await writeMissionOutcome\(sr, \{[\s\S]{0,200}verdict:\s*"INCONCLUSIVE"/,
      "the INCONCLUSIVE row is written only where the decision refused");
  });

  it("the worker's close writes an outcome ONLY for a kind no verifier grades — for every other kind the verifier follows", () => {
    /* CHANGED 2026-09-29 (audit F148), to the correct behaviour: this pinned
     * that close never writes, which is right for a kind the verifier grades
     * and left scans and fleet parents with no row at all. */
    const close = REPORT.slice(REPORT.indexOf('if (action === "close")'), REPORT.indexOf('if (action === "skills_carried")'));
    assert.ok(close.length > 1000, "HARNESS: the close branch was not found");
    assert.match(close, /closeIsTheLastWord\(data\.kind\)\s*\?\s*await writeMissionOutcome\(sr, \{/,
      "a close may write only behind the never-verified-kind gate");
    assert.equal([...REPORT.matchAll(/writeMissionOutcome\(/g)].length, 1, "report writes the outcome at one site only");
    assert.deepEqual([...mo.NEVER_VERIFIED_KINDS].sort(), ["fleet_queue", "scan_queue"]);
    assert.equal(mo.closeIsTheLastWord("machine_queue"), false, "a machine mission's verifier follows its close");
  });

  it("ONE writer: every module that reaches a terminal transition imports it, and only it touches the table", () => {
    /* Debt E9 (2026-09-29): verify/index.ts imported this module twice, once
     * per name; the two imports are one now, so the writer is matched as a
     * member of the import rather than as its only name. */
    for (const src of [VERIFY, WORKSPACE]) {
      assert.match(src, /import \{[^}]*\bwriteMissionOutcome\b[^}]*\} from "\.\.\/_shared\/mission-outcome-write\.ts";/);
    }
    assert.match(REPORT, /import \{ closeIsTheLastWord, writeMissionOutcome \} from "\.\.\/_shared\/mission-outcome-write\.ts";/);
    assert.match(CAP, /import \{ writeMissionOutcome \} from "\.\/mission-outcome-write\.ts";/);
    /* The second writer (`_shared/mission-outcome.ts`, 2026-09-17) was deleted
     * in the merge that made this file grade the first. It must stay deleted:
     * two writers with two status vocabularies racing for one unique row is
     * how a ledger comes to hold whichever word arrived first. */
    assert.equal(existsSync(join(FUNCTIONS, "_shared", "mission-outcome.ts")), false, "a second mission_outcomes writer is back");
    const writers = [];
    const walk = (dir) => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (/\.ts$/.test(ent.name)) {
          const code = stripComments(readFileSync(p, "utf8"));
          if (/\.from\((?:"mission_outcomes"|MISSION_OUTCOMES_TABLE)\)/.test(code)) writers.push(p.slice(FUNCTIONS.length + 1));
        }
      }
    };
    walk(FUNCTIONS);
    assert.deepEqual(writers, ["_shared/mission-outcome-write.ts"], "more than one module touches mission_outcomes");
    const mod = stripComments(read("functions/_shared/mission-outcome-write.ts"));
    const froms = [...new Set([...mod.matchAll(/\.from\(([^)]*)\)/g)].map((m) => m[1]))].sort();
    assert.deepEqual(froms, ['"approvals"', "MISSION_OUTCOMES_TABLE"], "the writer reads approvals (to count) and writes its one table, nothing else");
  });
});
