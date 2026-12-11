/**
 * THE PROPOSAL WAS WRONG, AND THIS IS THE CORRECTED VERSION, NOT THE FIRST ONE.
 *
 * The naive invariant: "for any mission whose `SkillsGranted` step lists N
 * skills, `skill_carries` must have N rows." `edge-hand` showed that is FALSE
 * AS STATED and named exactly why, twice over:
 *
 *   1. `grantedSkillPairs` (`verdict-evidence-write.ts:176`) records a pair
 *      whose `version` MAY BE NULL — a deployment can lack `skills.version`,
 *      or a row can simply have none. `skillCarryRows` (`skill-carriage.ts:187`)
 *      REFUSES a row whose version is not an integer >= 1, deliberately, so
 *      that a deployment without `skills.version` records UNKNOWN rather than
 *      a fabricated `1`. So N granted is not N carried whenever a version is
 *      missing or malformed, BY DESIGN — that gap is not a bug this suite may
 *      report.
 *
 *   2. `versionText` (stored into the payload the founder reads back) and
 *      `skillVersion` (checked before a row may be written) are NOT the same
 *      predicate. `versionText` passes `"v3"` and `"0"` through as non-null
 *      strings — a version is present, just not integer-shaped or not >= 1.
 *      `skillVersion` refuses both. A naive "non-null version" filter over the
 *      stored grant would therefore overcount against the real carriage rows.
 *      The predicate below is `skillVersion`'s own gate, restated against the
 *      STRING the payload actually stores: non-null, `/^\d+$/`, `>= 1`.
 *
 * THE CORRECTED INVARIANT, DRIVEN OVER ONE SHARED `(carried, grantRows)`
 * FIXTURE so both halves see the exact same raw data a single claim would
 * have read:
 *
 *   expected = entries of `grantedSkillPairs(carried, grantRows)` whose
 *              `version` is non-null, matches `/^\d+$/`, and
 *              `Number(version) >= 1`
 *   actual   = `skillCarryRows(carried, grantRows, keys)`
 *   assert actual.length === expected.length (and the same set of skills)
 *
 * `expected > 0 && actual === 0` means THE WRITER IS BROKEN, not that nothing
 * was carried — Job 1 in this same session reproduced exactly that: a claim
 * granting one skill, `skill_carries` staying empty, `npm run e2e:supabase-plane`
 * reading "ALL PASSED" because the missing writer threw into a `catch {}`. A
 * reconciliation that only checked "some rows exist" could not have told that
 * apart from "nothing was ever granted". This one can, because it knows what
 * COUNT to expect from the same rows the claim itself read.
 *
 * THE SECOND HALF OF THE CORRECTION: greatest `seq`, never summed.
 * `skillsGrantedFromSteps` (`verdict-evidence-write.ts:241`) already takes the
 * LAST cloud-written `SkillsGranted` step, not the sum — because a
 * `machine_queue` mission gets up to 3 leases and a `fleet_queue` mission is
 * uncapped, so an honest re-claim writes a SECOND step carrying the SAME N
 * entries while `skill_carries_mission_skill_uidx` adds ZERO new rows. Summing
 * across steps would multiply `expected` by the claim count and fail on every
 * honest second claim; this file proves the "sum" reading is the wrong one
 * before ever proposing the "last" reading as the fix.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");

const ev = await import(pathToFileURL(join(SUPA, "functions/_shared/verdict-evidence-write.ts")).href);
const sc = await import(pathToFileURL(join(SUPA, "functions/_shared/skill-carriage.ts")).href);

const WORKSPACE_ID = "11111111-1111-1111-1111-111111111111";
const MISSION_ID = "22222222-2222-2222-2222-222222222222";

/**
 * THE EXPECTED-COUNT PREDICATE, restated here rather than imported, on
 * purpose: it is the oracle for this test and must be auditable in place, not
 * hidden behind a shared implementation the test would then only be checking
 * against itself. It is exactly `skillVersion`'s own gate
 * (`skill-carriage.ts:162`), applied to the STRING `grantedSkillPairs` stores.
 */
function expectedFromGrant(pairs) {
  return pairs.filter((p) => p.version !== null && /^\d+$/.test(p.version) && Number(p.version) >= 1);
}

/** One fixture, read by BOTH halves — the same raw rows one claim would see. */
function sharedFixture() {
  const carried = [
    { slug: "release-notes" },
    { slug: "triage" },
    { slug: "no-version-column" },
    { slug: "non-integer-version" },
    { slug: "version-zero" },
  ];
  const grantRows = [
    { id: "aaaaaaaa-0000-0000-0000-000000000001", slug: "release-notes", version: 3 },
    { id: "aaaaaaaa-0000-0000-0000-000000000002", slug: "triage", version: "5" }, // a digit STRING, same as a driver that returns text
    { id: "aaaaaaaa-0000-0000-0000-000000000003", slug: "no-version-column", version: null },
    { id: "aaaaaaaa-0000-0000-0000-000000000004", slug: "non-integer-version", version: "v3" },
    { id: "aaaaaaaa-0000-0000-0000-000000000005", slug: "version-zero", version: 0 },
  ];
  return { carried, grantRows };
}

describe("skill_carries count reconciles with what grantedSkillPairs recorded — the CORRECTED invariant", () => {
  it("HARNESS: the fixture exercises all three version shapes the predicate must tell apart", () => {
    const { grantRows } = sharedFixture();
    const versions = grantRows.map((r) => r.version);
    assert.ok(versions.includes(null), "HARNESS: no missing-version row in the fixture");
    assert.ok(versions.some((v) => typeof v === "string" && !/^\d+$/.test(v)), "HARNESS: no non-integer string version");
    assert.ok(versions.includes(0), "HARNESS: no version-zero row — the >= 1 boundary is untested without it");
  });

  it("the naive invariant (N granted === N carried) is FALSE on this fixture — reported, not silently patched over", () => {
    const { carried, grantRows } = sharedFixture();
    const pairs = ev.grantedSkillPairs(carried, grantRows);
    const carries = sc.skillCarryRows(carried, grantRows, { workspace_id: WORKSPACE_ID, mission_id: MISSION_ID });
    assert.equal(pairs.length, 5, "HARNESS: grantedSkillPairs dropped an entry the fixture carried");
    assert.notEqual(
      carries.length, pairs.length,
      "the naive invariant would pass by accident if this ever became true — the fixture must keep at least one " +
      "entry whose version cannot become a carriage row",
    );
  });

  it("the CORRECTED invariant holds: actual carriage rows === grant entries whose version passes skillVersion's gate", () => {
    const { carried, grantRows } = sharedFixture();
    const pairs = ev.grantedSkillPairs(carried, grantRows);
    const carries = sc.skillCarryRows(carried, grantRows, { workspace_id: WORKSPACE_ID, mission_id: MISSION_ID });
    const expected = expectedFromGrant(pairs);

    assert.deepEqual(
      expected.map((p) => p.slug).sort(),
      ["release-notes", "triage"],
      "HARNESS: the expected-predicate's own selection drifted from what this fixture was built to prove",
    );
    assert.equal(
      carries.length, expected.length,
      `actual (${carries.length}) must equal expected (${expected.length}). Entries that failed the version ` +
      `predicate: ${pairs.filter((p) => !expected.includes(p)).map((p) => p.slug).join(", ")}`,
    );
    // Not just the COUNT — the same SKILLS, by id.
    const expectedIds = expected
      .map((p) => grantRows.find((r) => r.slug === p.slug)?.id)
      .sort();
    const actualIds = carries.map((c) => c.skill_id).sort();
    assert.deepEqual(actualIds, expectedIds);
  });

  it("expected > 0 and actual === 0 means the WRITER IS BROKEN, not that nothing was carried", () => {
    // The exact shape Job 1 in this session found: a real grant, an empty
    // carriage table, because the write threw and was swallowed — not
    // because nothing was ever granted. This reconciliation is what tells
    // the two apart: it has an independent EXPECTED count to compare against.
    const { carried, grantRows } = sharedFixture();
    const pairs = ev.grantedSkillPairs(carried, grantRows);
    const expected = expectedFromGrant(pairs);
    const actualFromABrokenWriter = []; // what `dump("skill_carries")` read before Job 1's fix
    assert.ok(expected.length > 0, "HARNESS: the fixture must have a nonzero expectation for this case to mean anything");
    assert.notEqual(
      actualFromABrokenWriter.length, expected.length,
      "a broken writer must be DISTINGUISHABLE from a mission that legitimately carried nothing — " +
      "this is the whole point of computing `expected` independently rather than trusting the empty table",
    );
  });

  it("a null version records UNKNOWN and is correctly excluded from BOTH the grant record and the count — not coerced to 1", () => {
    const { carried, grantRows } = sharedFixture();
    const pairs = ev.grantedSkillPairs(carried, grantRows);
    const noVersion = pairs.find((p) => p.slug === "no-version-column");
    assert.equal(noVersion.version, null, "a missing version must read back as null, never a fabricated string");
    const carries = sc.skillCarryRows(carried, grantRows, { workspace_id: WORKSPACE_ID, mission_id: MISSION_ID });
    assert.ok(!carries.some((c) => c.skill_id === "aaaaaaaa-0000-0000-0000-000000000003"),
      "no-version-column must never get a carriage row");
  });

  it("a non-integer version string (\"v3\") is stored as a non-null grant but STILL yields no carriage row — " +
    "\"non-null\" alone is not the predicate", () => {
    const { carried, grantRows } = sharedFixture();
    const pairs = ev.grantedSkillPairs(carried, grantRows);
    const nonInt = pairs.find((p) => p.slug === "non-integer-version");
    assert.notEqual(nonInt.version, null, "HARNESS: versionText must pass a non-numeric string through as non-null " +
      "for this case to test anything — that is the exact gap the corrected predicate closes");
    const naiveExpected = pairs.filter((p) => p.version !== null); // the WRONG predicate, non-null only
    assert.ok(naiveExpected.some((p) => p.slug === "non-integer-version"),
      "HARNESS: the naive non-null filter must include this entry, or the next assertion proves nothing");
    const carries = sc.skillCarryRows(carried, grantRows, { workspace_id: WORKSPACE_ID, mission_id: MISSION_ID });
    assert.ok(!carries.some((c) => c.skill_id === "aaaaaaaa-0000-0000-0000-000000000004"),
      "a version that is present but not integer-shaped must never become a carriage row");
  });

  it("version 0 is present, digit-shaped, and STILL below the >= 1 floor — no carriage row", () => {
    const { carried, grantRows } = sharedFixture();
    const pairs = ev.grantedSkillPairs(carried, grantRows);
    const zero = pairs.find((p) => p.slug === "version-zero");
    assert.equal(zero.version, "0", "versionText(0) must be the string \"0\", not null — 0 is a value, not absence");
    assert.match(zero.version, /^\d+$/, "HARNESS: \"0\" must pass the digit-shape check for this case to test the >= 1 floor");
    const carries = sc.skillCarryRows(carried, grantRows, { workspace_id: WORKSPACE_ID, mission_id: MISSION_ID });
    assert.ok(!carries.some((c) => c.skill_id === "aaaaaaaa-0000-0000-0000-000000000005"),
      "skills.version = 0 must never produce a carriage row — skillVersion's own floor is n >= 1");
  });
});

/* ───────────────── the greatest-seq rule: never summed across re-claims ───────────────── */

describe("an honest re-claim writes a SECOND SkillsGranted step with the SAME N entries — read the LAST, never the sum", () => {
  const pairs = [
    { slug: "release-notes", version: "3" },
    { slug: "triage", version: "5" },
  ];

  it("HARNESS: a re-claim really does write a second cloud_claim step carrying the identical grant", () => {
    const first = { id: "s1", seq: 1, kind: "note", payload: ev.grantStepPayload(pairs) };
    const second = { id: "s2", seq: 4, kind: "note", payload: ev.grantStepPayload(pairs) }; // seq gap: a step/heartbeat sits between
    assert.deepEqual(first.payload.skills, second.payload.skills, "HARNESS: the two claims must carry identical grants for a sum-vs-last test to mean anything");
  });

  it("summed across both steps would double-count — 2N, not N — and that is the WRONG reading", () => {
    const first = { id: "s1", seq: 1, kind: "note", payload: ev.grantStepPayload(pairs) };
    const second = { id: "s2", seq: 4, kind: "note", payload: ev.grantStepPayload(pairs) };
    const summed = first.payload.skills.length + second.payload.skills.length;
    assert.equal(summed, pairs.length * 2, "HARNESS: the naive sum must double the true grant count for this test to prove anything");
    assert.notEqual(
      summed, pairs.length,
      "a reconciliation that summed step payloads would fail on every honest second claim — this is exactly why it is wrong",
    );
  });

  it("skillsGrantedFromSteps reads the LAST step's list — exactly N, not 2N, order of insertion irrelevant", () => {
    const first = { id: "s1", seq: 1, kind: "note", payload: ev.grantStepPayload(pairs) };
    const second = { id: "s2", seq: 4, kind: "note", payload: ev.grantStepPayload(pairs) };
    // Pushed out of seq order, on purpose — "last cloud-written wins" must be
    // decided by `seq`, not by array position.
    const granted = ev.skillsGrantedFromSteps([second, first]);
    assert.equal(granted.length, pairs.length, "must read exactly N — the greatest-seq step's own list, never a sum");
    assert.deepEqual(granted, pairs);
  });

  it("and the carriage rows a re-claim would write agree with N, never 2N — the unique index's own guarantee, " +
    "modelled here by asking skillCarryRows for the SAME (mission, skill) pair twice", () => {
    const grantRows = [
      { id: "bbbbbbbb-0000-0000-0000-000000000001", slug: "release-notes", version: 3 },
      { id: "bbbbbbbb-0000-0000-0000-000000000002", slug: "triage", version: 5 },
    ];
    const firstClaimRows = sc.skillCarryRows(pairs, grantRows, { workspace_id: WORKSPACE_ID, mission_id: MISSION_ID });
    const secondClaimRows = sc.skillCarryRows(pairs, grantRows, { workspace_id: WORKSPACE_ID, mission_id: MISSION_ID });
    assert.equal(firstClaimRows.length, pairs.length);
    // Byte-for-byte the same shaped rows — this is exactly what
    // `skill_carries_mission_skill_uidx` + `ignoreDuplicates` (DO NOTHING) is
    // relied on to collapse to ONE stored row per (mission_id, skill_id): the
    // shaper itself does not know about re-claims, the unique index does.
    assert.deepEqual(secondClaimRows, firstClaimRows);
    const summedAcrossClaims = firstClaimRows.length + secondClaimRows.length;
    assert.notEqual(
      summedAcrossClaims, pairs.length,
      "HARNESS: if this ever became equal the case above would no longer demonstrate why the DB-side unique index, " +
      "not JS-side summing, is what keeps a re-claim from double-counting",
    );
  });
});
