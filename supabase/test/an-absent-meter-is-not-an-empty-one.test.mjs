/**
 * `model_lane_meter_absent` SHIPPED WITH NOTHING NAMING IT.
 *
 * Commit 2830ac4 ("The one thing this product pays a model for is now
 * counted") added the meter — writer, reader, migration — in four product
 * files and zero test files. The enumerator
 * (`every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs`) caught it
 * the day the suite ran on a second machine: one refusal a caller can be
 * handed with nothing asserting it is right. This file is that assertion. The
 * enumerator's debt list is not extended; the refusal is covered.
 *
 * WHAT THE REFUSAL MEANS. `model_lane_usage` reads `model_lane_calls`. The
 * migration that creates that table is written and NOT applied — `supabase db
 * push` is the founder's act — so on the live plane today the table does not
 * exist, and that is the normal case. The handler must answer that with
 * `measured: false, reason: "model_lane_meter_absent"`, never with an empty
 * summary: a caller handed zeros would render "0 calls" for a lane that has
 * been armed and answering all week. ABSENT IS NOT EMPTY, and `measured` is
 * the value that differs (rule 4).
 *
 * TWO HALVES, BOTH EXECUTED OR PINNED.
 *   1. `isMissingModelLaneCallsRelation` — the predicate that decides the
 *      refusal — is RUN under deno from the shipped module, over the signals
 *      it must accept and the errors it must NOT mistake for absence: a
 *      missing grant, a different table missing, a duplicate key, no error.
 *      Too eager and a permissions defect reads as "not migrated yet"; too
 *      strict and the live plane 500s on every read until the push.
 *   2. The handler's shape in `workspace/index.ts`: the refusal is emitted
 *      only inside that predicate's branch, carries `measured: false`, never
 *      spreads a summary, and any other read error is a 500 — not the
 *      refusal, not a summary.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const METER = join(ROOT, "supabase", "functions", "_shared", "model-lane-meter.ts");
const WORKSPACE = join(ROOT, "supabase", "functions", "workspace", "index.ts");

/* The read errors, and what each one is here to stop. `absent: true` means the
 * handler answers `model_lane_meter_absent`; `absent: false` means it must not. */
const CASES = [
  { name: "Postgres undefined_table (42P01)", err: { code: "42P01", message: 'relation "public.model_lane_calls" does not exist' }, absent: true },
  { name: "PostgREST table not in schema cache (PGRST205)", err: { code: "PGRST205", message: "Could not find the table 'public.model_lane_calls' in the schema cache" }, absent: true },
  { name: "a schema-cache message with no code", err: { message: "Could not find the table 'public.model_lane_calls' in the schema cache" }, absent: true },
  { name: "the table named as not existing, no code", err: { message: 'relation "model_lane_calls" does not exist' }, absent: true },
  { name: "the same, in upper case", err: { message: 'RELATION "MODEL_LANE_CALLS" DOES NOT EXIST' }, absent: true },
  { name: "a missing GRANT on a table that exists", err: { code: "42501", message: "permission denied for table model_lane_calls" }, absent: false },
  { name: "a DIFFERENT table missing", err: { code: "42P01", message: 'relation "missions" does not exist' }, absent: true,
    /* 42P01 alone is accepted — the predicate cannot see which relation the
     * code was about, and the handler only ever queries the one table, so
     * this is the correct answer for the query it guards. Recorded, not
     * hidden: if the query ever joins a second table this case must flip. */
  },
  { name: "another table missing, by message only", err: { message: 'relation "missions" does not exist' }, absent: false },
  { name: "a duplicate key", err: { code: "23505", message: "duplicate key value violates unique constraint" }, absent: false },
  { name: "a statement timeout", err: { code: "57014", message: "canceling statement due to statement timeout" }, absent: false },
  { name: "no error at all", err: null, absent: false },
  { name: "an error with nothing in it", err: {}, absent: false },
];

let ran = null;
let empty = null;
let denoAvailable = true;

before(() => {
  assert.ok(existsSync(METER), `HARNESS: ${METER} is missing`);
  const script = `
    const m = await import(${JSON.stringify("file://" + METER)});
    const cases = ${JSON.stringify(CASES.map(({ name, err }) => ({ name, err })))};
    console.log(JSON.stringify({
      verdicts: cases.map((c) => ({ name: c.name, out: m.isMissingModelLaneCallsRelation(c.err) })),
      empty: m.summarizeModelLaneCalls([]),
    }));
  `;
  try {
    const out = execFileSync("deno", ["eval", "--quiet", script], {
      encoding: "utf8",
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    ({ verdicts: ran, empty } = JSON.parse(out.trim().split("\n").pop()));
  } catch (err) {
    // Deno is how the shipped module is actually executed. If it is not here
    // the predicate is UNVERIFIED, and that is said rather than passed over.
    if (/ENOENT|not found/i.test(String(err?.message))) { denoAvailable = false; return; }
    throw err;
  }
});

describe("the predicate behind model_lane_meter_absent, executed — not transcribed", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(
      denoAvailable,
      "UNVERIFIED: deno is not installed, so the shipped predicate was never run. "
      + "This is not a pass — install deno or run this where the edge runtime lives.",
    );
  });

  it("the case list covers both verdicts, so a predicate stuck on one answer cannot pass", () => {
    assert.ok(CASES.some((c) => c.absent) && CASES.some((c) => !c.absent));
  });

  for (const c of CASES) {
    it(`${c.name} → ${c.absent ? "model_lane_meter_absent" : "NOT the refusal"}`, () => {
      if (!denoAvailable) return;
      const got = ran.find((r) => r.name === c.name);
      assert.ok(got, `HARNESS: no result for "${c.name}"`);
      assert.equal(typeof got.out, "boolean", `${c.name}: the predicate answered ${JSON.stringify(got.out)}, not a boolean`);
      if (c.absent) {
        assert.equal(got.out, true, `${c.name}: the meter table is absent and the reader would 500 on every call until the push`);
      } else {
        assert.equal(got.out, false, `${c.name}: a real error was reported to the caller as "not migrated yet"`);
      }
    });
  }
});

describe("absent is not empty", () => {
  it("an EMPTY meter is a counted zero — rows_counted 0, and no reason", () => {
    if (!denoAvailable) return;
    assert.equal(empty.rows_counted, 0);
    assert.equal(empty.totals.calls, 0);
    assert.equal(empty.rows_capped, false);
    // The summary carries no `measured` and no `reason`: the handler adds
    // `measured: true` above it. The refusal below is the only place
    // `measured: false` and this reason appear together.
    assert.ok(!("measured" in empty) && !("reason" in empty), "the summary shape started carrying the refusal's fields — they can no longer be told apart");
    assert.deepEqual(empty.not_measured, ["cost_usd", "cache_read_tokens", "cache_creation_tokens"]);
  });
});

describe("the handler emits the refusal only where the table is absent", () => {
  const src = readFileSync(WORKSPACE, "utf8");
  const start = src.indexOf('action === "model_lane_usage"');
  const end = src.indexOf('action === "model_lane_status"');
  const handler = src.slice(start, end);

  it("HARNESS: the handler slice is the usage handler and nothing after it", () => {
    assert.ok(start > 0 && end > start, "the two guard strings this test anchors on have moved");
    assert.equal(src.split("model_lane_meter_absent").length - 1, 1, "the refusal is emitted from more than one site; this test pins one");
  });

  it("the refusal sits inside the predicate's branch, and a non-missing error is a 500", () => {
    const predicate = handler.indexOf("if (isMissingModelLaneCallsRelation(usageErr))");
    const refusal = handler.indexOf('reason: "model_lane_meter_absent"');
    const otherwise = handler.indexOf("return json({ ok: false, measured: false, ...internalError(action, usageErr) }, 500)");
    assert.ok(predicate > 0, "the refusal is no longer gated on isMissingModelLaneCallsRelation");
    assert.ok(refusal > predicate, "the refusal is emitted before the table was found absent");
    assert.ok(otherwise > refusal, "a read error that is NOT the table being absent no longer 500s — it is reported as the refusal, or as a summary");
  });

  it("the refusal says measured: false and never spreads a summary", () => {
    const branch = handler.slice(
      handler.indexOf("if (isMissingModelLaneCallsRelation(usageErr))"),
      handler.indexOf("return json({ ok: false, measured: false, ...internalError(action, usageErr) }, 500)"),
    );
    assert.match(branch, /measured: false,\s*reason: "model_lane_meter_absent"/, "the refusal no longer says measured: false — a caller will read it as a count");
    assert.doesNotMatch(branch, /summarizeModelLaneCalls|totals|by_use/, "the refusal carries a summary — zeros for a table that does not exist");
    assert.match(branch, /has not been created on this deployment yet/, "the reason no longer says what to do about it");
  });

  it("only the measured path says measured: true, and it is after the read", () => {
    const measuredTrue = handler.indexOf("measured: true");
    const read = handler.indexOf(".from(MODEL_LANE_CALLS_TABLE)");
    const owner = handler.indexOf("requireOwner(auth, action, workspace)");
    assert.ok(owner > 0 && owner < read, "the rows are read before the owner gate — what the company spent is owner-only");
    assert.ok(read > 0 && measuredTrue > read, "measured: true is claimed before anything was read");
    assert.equal(handler.split("measured: true").length - 1, 1, "measured: true appears more than once in the handler");
  });
});
