/**
 * A CHECK-constraint refusal from `company_maps` is the product working
 * correctly. Until `f748faf`, `report/index.ts` answered it with the
 * database's own sentence — relation, constraint and column names — attached
 * to a 500, as if refusing an oversize map were our fault rather than the
 * point.
 *
 * `20260901150000_a_map_is_a_summary_and_the_table_says_so_too.sql` put the
 * size bound (and a JSON-object bound) on the table, in Postgres's own unit
 * (`octet_length`), which is always >= the handler's `TextEncoder` byte count
 * (`repo-scan.ts:228-280`). That makes the constraint SOUND — it can never
 * admit a map the handler would refuse — and INCOMPLETE: it can refuse a map
 * `checkCompanyMap` already accepted, once compact size passes ~242726 bytes.
 * That gap used to reach the caller as a raw Postgres 500.
 *
 * `mapStoreRefusal` (`_shared/repo-scan.ts`) is the translator: a pure
 * function from `{ message, code, details, hint }` to a 400 the caller
 * already understands, or `null` when it does not recognise the error — and
 * `null` must never become a guess. This file grades that function and the
 * one call site that uses it (`report/index.ts`'s map-insert 500).
 *
 * Refusal codes named (already on the enumerator's covered side via
 * a-company-map-carries-paths-and-counts-never-code.test.mjs): map_too_large,
 * map_not_object. No new refusal code is introduced here.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const rs = await import(pathToFileURL(join(ROOT, "functions/_shared/repo-scan.ts")).href);
const { mapStoreRefusal, COMPANY_MAP_SIZE_CONSTRAINT, COMPANY_MAP_OBJECT_CONSTRAINT, COMPANY_MAP_MAX_BYTES } = rs;

const report = read("functions/report/index.ts");

/* Postgres's two wordings for a CHECK violation, verbatim shape, so a matcher
 * keyed on only one of them is caught by this file rather than by a customer. */
const insertTimeWording = (constraint, relation = "company_maps") =>
  `new row for relation "${relation}" violates check constraint "${constraint}"`;
const alterTimeWording = (constraint, relation = "company_maps") =>
  `check constraint "${constraint}" of relation "${relation}" is violated by some row`;

describe("mapStoreRefusal — the size constraint, both Postgres wordings", () => {
  it("recognises the INSERT-time wording", () => {
    const out = mapStoreRefusal({ code: "23514", message: insertTimeWording(COMPANY_MAP_SIZE_CONSTRAINT) });
    assert.ok(out && !out.ok, "expected a refusal, not null");
    assert.equal(out.reason, "map_too_large");
  });

  it("recognises the ALTER-TABLE-time wording too — a matcher keyed on the INSERT phrase alone would miss this", () => {
    const out = mapStoreRefusal({ code: "23514", message: alterTimeWording(COMPANY_MAP_SIZE_CONSTRAINT) });
    assert.ok(out && !out.ok, "expected a refusal, not null — the ALTER wording was not recognised");
    assert.equal(out.reason, "map_too_large");
  });

  it("a missing `code` field still gets recognised from the sentence alone — failing open here re-opens the leak", () => {
    const out = mapStoreRefusal({ message: insertTimeWording(COMPANY_MAP_SIZE_CONSTRAINT) });
    assert.ok(out && !out.ok, "a guard that requires `code` when the sentence alone proves the violation fails open");
    assert.equal(out.reason, "map_too_large");
  });

  it("the constraint name arriving in `details` rather than `message` is still found", () => {
    // A generic message (no constraint name in it at all) plus the SQLSTATE
    // class, with the name only in `details` — exactly how a client that
    // assembles PostgREST's payload differently could hand it over.
    const out = mapStoreRefusal({
      code: "23514",
      message: "new row violates a row-level check",
      details: `Failing row contains a value that violates constraint "${COMPANY_MAP_SIZE_CONSTRAINT}".`,
    });
    assert.ok(out && !out.ok, "the constraint name in `details` must be searched, not only `message`");
    assert.equal(out.reason, "map_too_large");
  });

  it("its own refusal, not a size claim: the json-object constraint maps to map_not_object", () => {
    const out = mapStoreRefusal({ code: "23514", message: insertTimeWording(COMPANY_MAP_OBJECT_CONSTRAINT) });
    assert.ok(out && !out.ok);
    assert.equal(out.reason, "map_not_object");
    assert.notEqual(out.reason, "map_too_large", "the object constraint must not be reported as a size problem");
  });
});

describe("no database string survives the translation", () => {
  const cases = [
    ["map_too_large", { code: "23514", message: insertTimeWording(COMPANY_MAP_SIZE_CONSTRAINT) }],
    ["map_not_object", { code: "23514", message: insertTimeWording(COMPANY_MAP_OBJECT_CONSTRAINT) }],
  ];

  for (const [label, err] of cases) {
    it(`${label}: no relation, constraint or SQL vocabulary leaks into the refusal text`, () => {
      const out = mapStoreRefusal(err);
      assert.ok(out && !out.ok);
      const text = out.error.toLowerCase();
      for (const banned of ["company_maps", COMPANY_MAP_SIZE_CONSTRAINT, COMPANY_MAP_OBJECT_CONSTRAINT, "constraint", "relation", "octet_length"]) {
        assert.ok(!text.includes(banned.toLowerCase()), `refusal text leaked "${banned}": ${out.error}`);
      }
    });
  }

  it("the refusal quotes no measured byte count — only the bound itself", () => {
    // `checkCompanyMap` already said the map fits under COMPANY_MAP_MAX_BYTES.
    // The database's actual (larger) size is not in the error object at all,
    // so a message that quoted a number here would have to be inventing one —
    // and worse, it would print a number BELOW the limit as the reason the
    // map is OVER it. Only the bound itself may appear.
    const out = mapStoreRefusal({ code: "23514", message: insertTimeWording(COMPANY_MAP_SIZE_CONSTRAINT) });
    const digitGroups = out.error.match(/\d+/g) || [];
    assert.deepEqual(digitGroups, [String(COMPANY_MAP_MAX_BYTES)],
      `expected the only number in the refusal to be the bound (${COMPANY_MAP_MAX_BYTES}); found: ${digitGroups.join(", ")}`);
  });
});

describe("THE TWO KILLERS — what mapStoreRefusal must refuse to translate", () => {
  it("an unrecognised 23514 on this table is NOT map_too_large — that would be a size claim nothing measured", () => {
    // Same SQLSTATE class, same relation, but a constraint name this module
    // has never seen (a hypothetical third CHECK on company_maps).
    const out = mapStoreRefusal({
      code: "23514",
      message: insertTimeWording("company_maps_some_future_check_nobody_wrote_yet"),
    });
    assert.equal(out, null, "an unrecognised 23514 must fall through to the generic 500, not become map_too_large");
  });

  it("a constraint NAME carried by a non-23514 message is not translated either", () => {
    // 42710 = duplicate_object ("constraint already exists"), thrown by a
    // migration re-run, not a row insert. It happens to carry the exact
    // constraint name this module matches on, and that must not be enough.
    const out = mapStoreRefusal({
      code: "42710",
      message: `constraint "${COMPANY_MAP_SIZE_CONSTRAINT}" for relation "company_maps" already exists`,
    });
    assert.equal(out, null, "a constraint name in a non-check-violation error must not be translated");
  });
});

describe("other SQLSTATEs and absent errors are left alone", () => {
  const untranslated = [
    ["23505 unique_violation", { code: "23505", message: 'duplicate key value violates unique constraint "company_maps_repo_mission_uidx"' }],
    ["23502 not_null_violation", { code: "23502", message: 'null value in column "map" violates not-null constraint' }],
    ["42P01 undefined_table", { code: "42P01", message: 'relation "company_maps" does not exist' }],
    ["null error", null],
    ["undefined error", undefined],
  ];

  for (const [label, err] of untranslated) {
    it(`${label} is not translated`, () => {
      assert.equal(mapStoreRefusal(err), null);
    });
  }
});

describe("report/index.ts — the call site", () => {
  const block = report.slice(
    report.indexOf('from("company_maps").insert('),
    report.indexOf('return json({ ok: true, map_id: inserted.id'),
  );

  it("calls mapStoreRefusal on the insert failure", () => {
    assert.match(block, /mapStoreRefusal\(insErr\)/);
  });

  it("answers 400, not 500, when it recognises the refusal", () => {
    const stored = block.indexOf("mapStoreRefusal(insErr)");
    const four00 = block.indexOf("400)", stored);
    assert.ok(stored > 0 && four00 > stored,
      "a 400 must follow the mapStoreRefusal call in source order");
    assert.match(block.slice(stored, four00 + 4), /error:\s*stored\.error,\s*reason:\s*stored\.reason/);
  });

  it("its map-insert 500 no longer returns insErr.message", () => {
    // The duplicate-detection regex above (`insErr?.message || ""`) is a
    // classification test, not a value returned to the caller — it must stay.
    // What must be gone is a *response body* built from insErr.message.
    const fiveHundred = block.slice(block.lastIndexOf("500)") - 80, block.lastIndexOf("500)") + 4);
    assert.doesNotMatch(fiveHundred, /insErr(\?\.|\.)message/,
      `the terminal 500 still carries the raw Postgres message: ${fiveHundred}`);
    assert.match(fiveHundred, /error:\s*"map insert failed"/);
  });

  it("imports mapStoreRefusal from repo-scan.ts", () => {
    assert.match(report, /import\s*\{[^}]*mapStoreRefusal[^}]*\}\s*from\s*"\.\.\/_shared\/repo-scan\.ts"/s);
  });
});
