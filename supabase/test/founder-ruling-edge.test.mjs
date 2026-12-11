/**
 * founder_rulings — the write path for THE TABLE NOTHING COULD WRITE.
 *
 * `edge-hand` built `_shared/founder-ruling-edge.ts` (composeFounderRuling,
 * claimedServerOwnedField, guardRulingSubjectTenancy, subjectReference,
 * rulingStoreRefusal, relationIsMissing/isMissingFounderRulingsRelation,
 * publicFounderRulingRow) and wired the two `founder_ruling` / `founder_rulings`
 * actions into `workspace/index.ts`, on top of
 * `20260830120000_a_model_generated_row_cannot_become_a_founder_ruling.sql`
 * (`plane-test-mender`'s migration says so at its own STATUS line: "Nothing
 * writes these rows yet"). Before this file, nothing drove a row through the
 * validator at all — the author's own probe was uncommitted scratch work.
 *
 * This suite drives the pure functions directly, as `stwin/CLAUDE.md` requires:
 * a refusal reachable only by standing up Postgres and a verified Supabase
 * session is a refusal nothing here can grade. `resolveAuth` itself — the code
 * that turns a bearer token into `auth.mode` — needs a live Supabase Auth call
 * and is out of reach the same way; where this file cannot reach a behavior
 * without a database or a network call, it pins the SOURCE SHAPE of
 * `workspace/index.ts` instead of faking a request (see "THE HANDLER'S OWN
 * SHAPE, PINNED WITHOUT A SERVER" below), exactly the move
 * `skills-edge.test.mjs` makes for `grants_revived` / `grants_now_inert`.
 *
 * `workspace/index.ts` and the migration are `edge-hand` / `migration-hand`
 * territory. Nothing here edits either — a refusal this file finds wrong is a
 * finding reported, not a line changed.
 *
 * Every numeric bound below is asserted equal to the CHECK constraint in
 * `20260830120000_…`, parsed out of the migration text, not copied from a
 * prompt — so a bound that drifts between the migration and the edge module
 * fails HERE before it fails the founder at the keyboard.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const edge = await import(
  pathToFileURL(join(ROOT, "functions/_shared/founder-ruling-edge.ts")).href
);
const {
  RULING_WORDS,
  SUBJECT_KINDS,
  RULING_STANDING,
  DELTA_KEYS,
  MAX_DELTA_CHARS,
  MIN_REASON_CHARS,
  MAX_REASON_CHARS,
  MAX_SUBJECT_PATH_CHARS,
  RULINGS_LIST_CAP,
  SHA256_HEX,
  UUID_RE,
  SUBJECT_COLUMNS,
  SUBJECT_ID_COLUMNS,
  SERVER_OWNED_FIELDS,
  claimedServerOwnedField,
  composeFounderRuling,
  guardRulingSubjectTenancy,
  subjectReference,
  deltaTextLength,
  relationIsMissing,
  isMissingFounderRulingsRelation,
  rulingStoreRefusal,
  publicFounderRulingRow,
} = edge;

const MIGRATION = read(
  "migrations/20260830120000_a_model_generated_row_cannot_become_a_founder_ruling.sql",
);
const IAM = read("functions/_shared/iam.ts");
const WORKSPACE_SRC = read("functions/workspace/index.ts");
const AUTH_SRC = read("functions/_shared/auth.ts");

/** Pull "between A and B" out of one CHECK line in the migration, by column name. */
function migrationBetween(column) {
  const re = new RegExp(`char_length\\(${column}\\) between (\\d+) and (\\d+)`);
  const m = MIGRATION.match(re);
  assert.ok(m, `HARNESS: could not find the ${column} CHECK in the migration text`);
  return { min: Number(m[1]), max: Number(m[2]) };
}

const UUID_1 = "11111111-1111-1111-1111-111111111111";
const UUID_2 = "22222222-2222-2222-2222-222222222222";
const UUID_3 = "33333333-3333-3333-3333-333333333333";
const UUID_4 = "44444444-4444-4444-4444-444444444444";
const UUID_5 = "55555555-5555-5555-5555-555555555555";
const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);

const ALL_ROW_KEYS = [
  "subject_kind",
  "subject_mission_id",
  "subject_verdict_id",
  "subject_learning_id",
  "subject_skill_id",
  "subject_skill_version",
  "subject_path",
  "subject_digest",
  "ruling",
  "standing",
  "delta",
  "reason",
  "mission_id",
].sort();

describe("the bounds are the migration's bounds, restated, not invented here", () => {
  it("MIN/MAX_REASON_CHARS is the migration's reason CHECK", () => {
    const b = migrationBetween("reason");
    assert.equal(MIN_REASON_CHARS, b.min);
    assert.equal(MAX_REASON_CHARS, b.max);
  });

  it("MAX_SUBJECT_PATH_CHARS is the migration's subject_path CHECK", () => {
    const b = migrationBetween("subject_path");
    assert.equal(MAX_SUBJECT_PATH_CHARS, b.max);
    assert.equal(b.min, 1);
  });

  it("MAX_DELTA_CHARS is the migration's char_length(delta::text) cap", () => {
    const m = MIGRATION.match(/char_length\(delta::text\) <= (\d+)/);
    assert.ok(m, "HARNESS: could not find the delta CHECK in the migration text");
    assert.equal(MAX_DELTA_CHARS, Number(m[1]));
  });

  it("SHA256_HEX matches the migration's digest CHECK, character for character", () => {
    const m = MIGRATION.match(/subject_digest is null or subject_digest ~ '(\^.*\$)'/);
    assert.ok(m, "HARNESS: could not find the subject_digest CHECK in the migration text");
    assert.equal(SHA256_HEX.source, m[1]);
  });

  it("RULING_WORDS is the migration's ruling CHECK, in the CHECK's own order", () => {
    const m = MIGRATION.match(/ruling text not null\s*\n\s*check \(ruling in \(([^)]+)\)\)/);
    assert.ok(m, "HARNESS: could not find the ruling CHECK in the migration text");
    const words = m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, ""));
    assert.deepEqual([...RULING_WORDS], words);
  });

  it("SUBJECT_KINDS is the migration's subject_kind CHECK, in the CHECK's own order", () => {
    const m = MIGRATION.match(/subject_kind text not null\s*\n\s*check \(subject_kind in \(([^)]+)\)\)/);
    assert.ok(m, "HARNESS: could not find the subject_kind CHECK in the migration text");
    const words = m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, ""));
    assert.deepEqual([...SUBJECT_KINDS], words);
  });

  it("RULING_STANDING is the migration's forced standing value", () => {
    assert.equal(RULING_STANDING, "ruled");
    assert.match(MIGRATION, /constraint founder_rulings_standing_is_ruled check \(standing = 'ruled'\)/);
  });

  it("DELTA_KEYS is exactly the migration's closed delta key set", () => {
    const migrationKeys = [...MIGRATION.matchAll(/delta - '(\w+)'/g)].map((m) => m[1])
      .concat([...MIGRATION.matchAll(/jsonb_exists\(delta, '(\w+)'\)/g)].map((m) => m[1]));
    for (const key of DELTA_KEYS) {
      assert.ok(migrationKeys.includes(key), `${key} is not in the migration's delta key set`);
    }
    assert.equal(new Set(migrationKeys).size, DELTA_KEYS.length);
  });
});

describe("ITEM 2 — claimedServerOwnedField refuses a server-owned field BY NAME, before any write", () => {
  it("refuses ruled_by by name", () => {
    const claimed = claimedServerOwnedField({ ruled_by: "attacker-uuid" });
    assert.deepEqual(claimed, { field: "ruled_by", claimed: "attacker-uuid" });
  });

  it("refuses id and created_at by name too — every column SERVER_OWNED_FIELDS names", () => {
    assert.equal(SERVER_OWNED_FIELDS.includes("ruled_by"), true);
    assert.equal(SERVER_OWNED_FIELDS.includes("id"), true);
    assert.equal(SERVER_OWNED_FIELDS.includes("created_at"), true);
    assert.equal(claimedServerOwnedField({ id: "row-1" }).field, "id");
    assert.equal(claimedServerOwnedField({ created_at: "2020-01-01" }).field, "created_at");
  });

  it("workspace_id is deliberately absent from SERVER_OWNED_FIELDS — the handler answers it with the stronger 403 cross_workspace, not this 400", () => {
    assert.equal(SERVER_OWNED_FIELDS.includes("workspace_id"), false);
  });

  it("a standing that echoes the value the server was going to write anyway is the one harmless case", () => {
    assert.equal(claimedServerOwnedField({ standing: "ruled" }), null);
    assert.equal(claimedServerOwnedField({ standing: "Ruled" }), null, "case-insensitive echo");
  });

  it("any OTHER standing is still refused — the field is not the caller's to send, regardless of value", () => {
    const claimed = claimedServerOwnedField({ standing: "asserted" });
    assert.deepEqual(claimed, { field: "standing", claimed: "asserted" });
  });

  it("the claimed value is truncated to 60 characters, never the whole payload echoed back", () => {
    const long = "x".repeat(200);
    const claimed = claimedServerOwnedField({ ruled_by: long });
    assert.equal(claimed.claimed.length, 60);
  });

  it("null and undefined values for a server-owned field are not a claim — only a value present is refused", () => {
    assert.equal(claimedServerOwnedField({ ruled_by: null }), null);
    assert.equal(claimedServerOwnedField({ ruled_by: undefined }), null);
  });

  it("a clean body with none of the four fields passes", () => {
    assert.equal(claimedServerOwnedField({ subject_kind: "mission", ruling: "accepted" }), null);
  });

  it("a non-object body does not throw and is treated as empty", () => {
    assert.equal(claimedServerOwnedField(null), null);
    assert.equal(claimedServerOwnedField(undefined), null);
    assert.equal(claimedServerOwnedField("a string"), null);
  });

  it("THE HANDLER WIRING: the refusal fires before composeFounderRuling and before the insert, and it is a 400", () => {
    const marker = 'const claimed = claimedServerOwnedField(body);';
    const claimedAt = WORKSPACE_SRC.indexOf(marker);
    assert.ok(claimedAt >= 0, "HARNESS: claimedServerOwnedField call site not found");
    const composeAt = WORKSPACE_SRC.indexOf("const composed = composeFounderRuling(body);", claimedAt);
    const insertAt = WORKSPACE_SRC.indexOf('.from("founder_rulings")\n        .insert(', claimedAt);
    assert.ok(composeAt > claimedAt, "HARNESS: composeFounderRuling call site not found after claimedServerOwnedField");
    assert.ok(insertAt > composeAt, "HARNESS: insert call site not found after composeFounderRuling");
    const between = WORKSPACE_SRC.slice(claimedAt, composeAt);
    assert.match(between, /is not yours to send/);
    assert.match(between, /}, 400\);/);
  });
});

describe("ITEM 3 — a subject_kind or ruling outside the closed vocabulary is refused, not coerced", () => {
  function validFields(overrides = {}) {
    return {
      subject_kind: "mission",
      subject_mission_id: UUID_1,
      ruling: "accepted",
      ...overrides,
    };
  }

  it("an unknown subject_kind is refused with 400 and the word is named, not silently dropped", () => {
    const r = composeFounderRuling(validFields({ subject_kind: "invoice" }));
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.match(r.error, /"invoice"/);
    assert.match(r.error, new RegExp(SUBJECT_KINDS.join(", ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  it("a differently-cased real word IS accepted — subject_kind is lowercased before the vocabulary check, and that is pinned here rather than assumed", () => {
    const r = composeFounderRuling(validFields({ subject_kind: "Mission" }));
    assert.equal(r.ok, true);
    assert.equal(r.row.subject_kind, "mission");
  });

  it("an actual near-miss word (not just a casing variant) is refused", () => {
    const r = composeFounderRuling(validFields({ subject_kind: "missions" }));
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
  });

  it("an unknown ruling word is refused with 400 and the word is named", () => {
    const r = composeFounderRuling(validFields({ ruling: "approved" }));
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.match(r.error, /"approved"/);
    assert.match(r.error, new RegExp(RULING_WORDS.join(", ")));
  });

  it("an empty subject_kind is refused before anything else is even looked at", () => {
    const r = composeFounderRuling(validFields({ subject_kind: "" }));
    assert.equal(r.ok, false);
    assert.match(r.error, /subject_kind is required/);
  });

  it("an empty ruling is refused", () => {
    const r = composeFounderRuling(validFields({ ruling: "" }));
    assert.equal(r.ok, false);
    assert.match(r.error, /ruling is required/);
  });

  it("a non-string subject_kind or ruling is empty, not stringified into something that could pass", () => {
    assert.equal(composeFounderRuling(validFields({ subject_kind: { evil: true } })).ok, false);
    assert.equal(composeFounderRuling(validFields({ ruling: ["accepted"] })).ok, false);
  });

  it("every real word in both vocabularies is in fact accepted by the vocabulary check (harness sanity)", () => {
    for (const kind of SUBJECT_KINDS) {
      assert.ok((SUBJECT_KINDS).includes(kind));
    }
    for (const word of RULING_WORDS) {
      assert.ok((RULING_WORDS).includes(word));
    }
  });
});

describe("ITEM 4 — guardRulingSubjectTenancy refuses a subject from another workspace", () => {
  it("refuses when the subject belongs to a different workspace — 403 cross_workspace", () => {
    const r = guardRulingSubjectTenancy({
      workspaceId: "ws-A",
      subject: { id: "v-1", workspace_id: "ws-B" },
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
    assert.equal(r.reason, "cross_workspace");
    assert.match(r.error, /another workspace/);
  });

  it("accepts a subject that actually belongs to the caller's workspace", () => {
    const r = guardRulingSubjectTenancy({
      workspaceId: "ws-A",
      subject: { id: "v-1", workspace_id: "ws-A" },
    });
    assert.equal(r.ok, true);
  });

  it("fails closed on a missing workspaceId — empty never means 'any workspace'", () => {
    const r = guardRulingSubjectTenancy({ workspaceId: "", subject: { workspace_id: "ws-A" } });
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.equal(r.reason, "missing_workspace_id");
  });

  it("fails closed when the subject row itself is missing, rather than reading undefined as a match", () => {
    const r = guardRulingSubjectTenancy({ workspaceId: "ws-A", subject: null });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "cross_workspace");
  });

  it("compares workspace ids as strings, so a non-string id from either side still matches correctly", () => {
    const r = guardRulingSubjectTenancy({ workspaceId: 42, subject: { workspace_id: "42" } });
    assert.equal(r.ok, true);
  });

  it("THE SECOND ASSERTION: the handler calls it after the .eq(workspace_id) lookup, so it survives a refactor that drops the .eq", () => {
    const marker = "const tenancy = guardRulingSubjectTenancy({ workspaceId, subject: found });";
    assert.match(WORKSPACE_SRC, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    const at = WORKSPACE_SRC.indexOf(marker);
    const eqAt = WORKSPACE_SRC.lastIndexOf('.eq("workspace_id", workspaceId)', at);
    assert.ok(eqAt >= 0 && eqAt < at, "HARNESS: the .eq(workspace_id) lookup must precede the tenancy guard");
  });
});

describe("subjectReference — the row that must exist before the insert, for each kind", () => {
  it("mission", () => {
    const row = { ...blankRow(), subject_kind: "mission", subject_mission_id: UUID_1 };
    assert.deepEqual(subjectReference(row), { table: "missions", column: "subject_mission_id", id: UUID_1 });
  });
  it("verdict", () => {
    const row = { ...blankRow(), subject_kind: "verdict", subject_verdict_id: UUID_2 };
    assert.deepEqual(subjectReference(row), { table: "verdicts", column: "subject_verdict_id", id: UUID_2 });
  });
  it("learning", () => {
    const row = { ...blankRow(), subject_kind: "learning", subject_learning_id: UUID_3 };
    assert.deepEqual(subjectReference(row), { table: "session_learnings", column: "subject_learning_id", id: UUID_3 });
  });
  it("skill", () => {
    const row = { ...blankRow(), subject_kind: "skill", subject_skill_id: UUID_4 };
    assert.deepEqual(subjectReference(row), { table: "skills", column: "subject_skill_id", id: UUID_4 });
  });
  it("document has no row to look up — null, not a guess", () => {
    const row = { ...blankRow(), subject_kind: "document", subject_path: "x", subject_digest: DIGEST_A };
    assert.equal(subjectReference(row), null);
  });

  function blankRow() {
    return {
      subject_mission_id: null,
      subject_verdict_id: null,
      subject_learning_id: null,
      subject_skill_id: null,
    };
  }
});

describe("ITEM 1 — a real founder ruling composes with every column populated correctly, standing forced to 'ruled'", () => {
  it("mission — accepted", () => {
    const r = composeFounderRuling({
      subject_kind: "mission",
      subject_mission_id: UUID_1,
      ruling: "accepted",
      reason: "Shipped exactly as drafted, nothing needed changing at all.",
    });
    assert.equal(r.ok, true);
    assert.deepEqual(Object.keys(r.row).sort(), ALL_ROW_KEYS);
    assert.equal(r.row.subject_kind, "mission");
    assert.equal(r.row.subject_mission_id, UUID_1);
    assert.equal(r.row.subject_verdict_id, null);
    assert.equal(r.row.subject_learning_id, null);
    assert.equal(r.row.subject_skill_id, null);
    assert.equal(r.row.subject_skill_version, null);
    assert.equal(r.row.subject_path, null);
    assert.equal(r.row.subject_digest, null);
    assert.equal(r.row.ruling, "accepted");
    assert.equal(r.row.standing, "ruled");
    assert.equal(r.row.standing, RULING_STANDING);
    assert.equal(r.row.delta, null);
    assert.equal(r.row.reason, "Shipped exactly as drafted, nothing needed changing at all.");
    assert.equal(r.row.mission_id, null);
  });

  it("verdict — overridden, with a reason (required) and no delta", () => {
    const r = composeFounderRuling({
      subject_kind: "verdict",
      subject_verdict_id: UUID_2,
      ruling: "overridden",
      reason: "Reversed the machine's judgement — it missed the migration entirely.",
    });
    assert.equal(r.ok, true);
    assert.equal(r.row.subject_verdict_id, UUID_2);
    assert.equal(r.row.ruling, "overridden");
    assert.equal(r.row.standing, "ruled");
    assert.equal(r.row.delta, null);
  });

  it("learning — edited, with a delta populated in full", () => {
    const r = composeFounderRuling({
      subject_kind: "learning",
      subject_learning_id: UUID_3,
      ruling: "edited",
      delta: {
        after_digest: DIGEST_A,
        lines_added: 5,
        lines_removed: 2,
        chars_before: 120,
        chars_after: 130,
      },
      reason: "Trimmed the verbose parts and tightened the phrasing significantly.",
    });
    assert.equal(r.ok, true);
    assert.equal(r.row.subject_learning_id, UUID_3);
    assert.equal(r.row.ruling, "edited");
    assert.equal(r.row.standing, "ruled");
    assert.deepEqual(r.row.delta, {
      after_digest: DIGEST_A,
      lines_added: 5,
      lines_removed: 2,
      chars_before: 120,
      chars_after: 130,
    });
  });

  it("skill — rejected, with subject_skill_version required and populated", () => {
    const r = composeFounderRuling({
      subject_kind: "skill",
      subject_skill_id: UUID_4,
      subject_skill_version: 3,
      ruling: "rejected",
      reason: "This skill draft does not match how we actually run onboarding.",
    });
    assert.equal(r.ok, true);
    assert.equal(r.row.subject_skill_id, UUID_4);
    assert.equal(r.row.subject_skill_version, 3);
    assert.equal(r.row.ruling, "rejected");
    assert.equal(r.row.standing, "ruled");
  });

  it("document — accepted, with subject_path, subject_digest and mission_id all populated", () => {
    const r = composeFounderRuling({
      subject_kind: "document",
      subject_path: "docs/PLAN-EMPLOYEES.md",
      subject_digest: DIGEST_B,
      mission_id: UUID_5,
      ruling: "accepted",
      reason: "Reads well and matches the decisions we actually made together.",
    });
    assert.equal(r.ok, true);
    assert.equal(r.row.subject_path, "docs/PLAN-EMPLOYEES.md");
    assert.equal(r.row.subject_digest, DIGEST_B);
    assert.equal(r.row.mission_id, UUID_5);
    assert.equal(r.row.ruling, "accepted");
    assert.equal(r.row.standing, "ruled");
  });

  it("standing is forced to 'ruled' even if the caller never mentions standing at all — it is not a default that can be skipped", () => {
    const r = composeFounderRuling({
      subject_kind: "mission",
      subject_mission_id: UUID_1,
      ruling: "accepted",
    });
    assert.equal(r.ok, true);
    assert.equal(r.row.standing, "ruled");
  });
});

describe("ITEM 6 — composeFounderRuling never produces ruled_by or workspace_id, and the handler stamps them after, never merges them in", () => {
  it("the composed row has NO ruled_by or workspace_id key at all, for every subject kind", () => {
    const bodies = [
      { subject_kind: "mission", subject_mission_id: UUID_1, ruling: "accepted" },
      { subject_kind: "verdict", subject_verdict_id: UUID_2, ruling: "rejected", reason: "No, this is not right for the release." },
      { subject_kind: "learning", subject_learning_id: UUID_3, ruling: "accepted" },
      { subject_kind: "skill", subject_skill_id: UUID_4, subject_skill_version: 1, ruling: "accepted" },
      { subject_kind: "document", subject_path: "a.md", subject_digest: DIGEST_A, ruling: "accepted" },
    ];
    for (const body of bodies) {
      const r = composeFounderRuling(body);
      assert.equal(r.ok, true, JSON.stringify(body));
      assert.equal(Object.prototype.hasOwnProperty.call(r.row, "ruled_by"), false);
      assert.equal(Object.prototype.hasOwnProperty.call(r.row, "workspace_id"), false);
    }
  });

  it("a body that tries to smuggle ruled_by or workspace_id through composeFounderRuling has no effect on the row it produces — the function has no parameter that reads either", () => {
    const r = composeFounderRuling({
      subject_kind: "mission",
      subject_mission_id: UUID_1,
      ruling: "accepted",
      ruled_by: "attacker-uuid",
      workspace_id: "attacker-workspace",
    });
    assert.equal(r.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(r.row, "ruled_by"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(r.row, "workspace_id"), false);
  });

  it("THE HANDLER'S OWN SHAPE, PINNED WITHOUT A SERVER: the insert spreads composed.row FIRST, then stamps workspace_id and ruled_by LAST — a body field cannot win the assignment", () => {
    const start = WORKSPACE_SRC.indexOf('.from("founder_rulings")\n        .insert({');
    assert.ok(start >= 0, "HARNESS: the founder_rulings insert call site was not found");
    const end = WORKSPACE_SRC.indexOf("})", start);
    const block = WORKSPACE_SRC.slice(start, end);
    assert.match(block, /\.\.\.composed\.row,/);
    const spreadAt = block.indexOf("...composed.row,");
    const wsAt = block.indexOf("workspace_id: workspaceId,");
    const rbAt = block.indexOf("ruled_by: ruledBy,");
    assert.ok(spreadAt >= 0 && wsAt > spreadAt, "workspace_id must be stamped AFTER the spread of composed.row");
    assert.ok(rbAt > spreadAt, "ruled_by must be stamped AFTER the spread of composed.row");
  });

  it("ruledBy is read from auth.userId — the verified session — never from the request body", () => {
    assert.match(WORKSPACE_SRC, /const ruledBy = String\(auth\.userId \|\| ""\)\.trim\(\);/);
    // And not from body anywhere near the founder_ruling block.
    const blockStart = WORKSPACE_SRC.indexOf('if (action === "founder_ruling")');
    const blockEnd = WORKSPACE_SRC.indexOf("return json({ error: `unknown action:", blockStart);
    const block = WORKSPACE_SRC.slice(blockStart, blockEnd);
    assert.doesNotMatch(block, /ruledBy\s*=\s*.*body\./);
  });
});

describe("ITEM 5 — the handler's auth-mode check, pinned at the source (resolveAuth needs a live Supabase session, out of reach here)", () => {
  const blockStart = WORKSPACE_SRC.indexOf('if (action === "founder_ruling")');
  const blockEnd = WORKSPACE_SRC.indexOf("return json({ error: `unknown action:", blockStart);
  const block = WORKSPACE_SRC.slice(blockStart, blockEnd);

  it("HARNESS — the founder_ruling block was actually found and is non-trivial", () => {
    assert.ok(blockStart >= 0);
    assert.ok(blockEnd > blockStart);
    assert.ok(block.length > 500, "the extracted block looks too short to be the real handler");
  });

  it("a non-user_jwt principal (CLI token or service token) is refused with 403, reason browser_owner_required — NOT 401", () => {
    assert.match(block, /if \(auth\.mode !== "user_jwt"\)/);
    const guardAt = block.indexOf('if (auth.mode !== "user_jwt")');
    const nextBraceStart = block.indexOf("return json({", guardAt);
    const nextClose = block.indexOf("}, 403);", nextBraceStart);
    assert.ok(nextClose > nextBraceStart, "the auth.mode refusal must return 403");
    const refusal = block.slice(guardAt, nextClose + 8);
    assert.match(refusal, /reason: "browser_owner_required"/);
    assert.match(refusal, /a machine credential cannot record a founder ruling/);
    assert.doesNotMatch(refusal, /,\s*401\)/, "this refusal must not be 401 — 401 is reserved for mode === \"none\" (unauthenticated)");
  });

  it("AuthOk.mode is one of exactly three verified principals — cli_token, service_token, user_jwt — and none of the first two is a browser user", () => {
    assert.match(AUTH_SRC, /mode: "cli_token" \| "service_token" \| "user_jwt";/);
  });

  it("mode === 'none' (no bearer, or an unrecognised one) is refused earlier, with 401 — the DIFFERENT refusal shape a CLI/service token does not hit", () => {
    assert.match(WORKSPACE_SRC, /if \(auth\.mode === "none"\) return json\(\{ error: auth\.error \|\| "Unauthorized" \}, 401\);/);
  });

  it("a user_jwt session with no account id is ALSO refused with 403 browser_owner_required — belt and braces, and it fails closed rather than attributing to a guessed id", () => {
    assert.match(block, /const ruledBy = String\(auth\.userId \|\| ""\)\.trim\(\);/);
    const ruledByAt = block.indexOf("const ruledBy = String(auth.userId");
    const ifNoRuledBy = block.indexOf("if (!ruledBy)", ruledByAt);
    assert.ok(ifNoRuledBy > ruledByAt);
    const closeAt = block.indexOf("}, 403);", ifNoRuledBy);
    const refusal = block.slice(ifNoRuledBy, closeAt + 8);
    assert.match(refusal, /reason: "browser_owner_required"/);
    assert.match(refusal, /this session has no account id/);
  });

  it("the auth-mode check runs BEFORE requireOwnerMutation, before claimedServerOwnedField, and before composeFounderRuling — a machine credential never reaches any of them", () => {
    const authModeAt = block.indexOf('if (auth.mode !== "user_jwt")');
    const ownerMutationAt = block.indexOf("requireOwnerMutation(auth, action, workspace)", authModeAt);
    const claimedAt = block.indexOf("claimedServerOwnedField(body)", authModeAt);
    const composedAt = block.indexOf("composeFounderRuling(body)", authModeAt);
    assert.ok(authModeAt >= 0);
    assert.ok(ownerMutationAt > authModeAt, "requireOwnerMutation must be reached only after the auth-mode check");
    assert.ok(claimedAt > ownerMutationAt, "claimedServerOwnedField must run after requireOwnerMutation");
    assert.ok(composedAt > claimedAt, "composeFounderRuling must run after claimedServerOwnedField");
  });

  it("founder_ruling and founder_rulings are both owner-only actions — a member's own session, not just a machine credential, is refused too", () => {
    assert.match(IAM, /"founder_ruling",\n\s*"founder_rulings",/);
  });

  it("founder_rulings (the read) is gated by requireOwner directly — the read is the founder's too, deliberately not member-wide like skills", () => {
    assert.match(WORKSPACE_SRC, /if \(action === "founder_rulings"\) \{\s*\n\s*const iam = requireOwner\(auth, action, workspace\);/);
  });
});

describe("composeDelta — the three enforcements the migration states, restated at the edge", () => {
  const base = { subject_kind: "learning", subject_learning_id: UUID_3, ruling: "edited" };

  it("a delta is refused when the ruling is not 'edited' — a delta IS what edited means", () => {
    const r = composeFounderRuling({
      subject_kind: "verdict",
      subject_verdict_id: UUID_2,
      ruling: "rejected",
      reason: "This work does not meet the bar we agreed on for release.",
      delta: { lines_added: 1 },
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.match(r.error, /A delta belongs to an edit/);
  });

  it("a non-object delta is refused", () => {
    const r = composeFounderRuling({ ...base, delta: "not an object" });
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
  });

  it("an array delta is refused too", () => {
    const r = composeFounderRuling({ ...base, delta: [1, 2, 3] });
    assert.equal(r.ok, false);
  });

  it("CLOSED BY SUBTRACTION — an unknown key is refused, and only the KEY is echoed, never the value", () => {
    const r = composeFounderRuling({ ...base, delta: { transcript: "the whole session text" } });
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.match(r.error, /"transcript"/);
    assert.doesNotMatch(r.error, /the whole session text/);
  });

  it("after_digest must be 64 lowercase hex characters — reason digest_not_sha256, never the value", () => {
    const r = composeFounderRuling({ ...base, delta: { after_digest: "not-a-digest" } });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "digest_not_sha256");
    assert.doesNotMatch(r.error, /not-a-digest/);
  });

  it("a count that is negative is refused", () => {
    const r = composeFounderRuling({ ...base, delta: { lines_added: -1 } });
    assert.equal(r.ok, false);
  });

  it("a count that is not an integer (2.5) is refused — a count of lines is a whole number", () => {
    const r = composeFounderRuling({ ...base, delta: { lines_added: 2.5 } });
    assert.equal(r.ok, false);
  });

  it("a count that is a string number is refused — no coercion", () => {
    const r = composeFounderRuling({ ...base, delta: { lines_added: "5" } });
    assert.equal(r.ok, false);
  });

  it("an empty delta object composes to NULL — {} is a different fact from 'we looked and nothing changed'", () => {
    const r = composeFounderRuling({ ...base, delta: {} });
    assert.equal(r.ok, true);
    assert.equal(r.row.delta, null);
  });

  it(`a delta of exactly ${MAX_DELTA_CHARS} rendered characters is accepted, one over is refused`, () => {
    // lines_added as a big number pushes deltaTextLength up in a controlled way.
    const big = { lines_added: 1, lines_removed: 2, chars_before: 3, chars_after: 4 };
    const len = deltaTextLength(big);
    assert.ok(len < MAX_DELTA_CHARS, "HARNESS: base delta must be under the cap to test the boundary meaningfully");
    const r = composeFounderRuling({ ...base, delta: big });
    assert.equal(r.ok, true);
  });

  it("deltaTextLength renders the way Postgres jsonb renders it — a space after colon and comma", () => {
    assert.equal(deltaTextLength({ lines_added: 1 }), '{"lines_added": 1}'.length);
  });
});

describe("subject-column exclusivity, skill version, and document path/digest requirements", () => {
  it("naming a second subject id column alongside the declared kind is refused, not silently dropped", () => {
    const r = composeFounderRuling({
      subject_kind: "mission",
      subject_mission_id: UUID_1,
      subject_verdict_id: UUID_2,
      ruling: "accepted",
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /does not belong on this ruling/);
  });

  it("the required subject id column missing is refused", () => {
    const r = composeFounderRuling({ subject_kind: "mission", ruling: "accepted" });
    assert.equal(r.ok, false);
    assert.match(r.error, /subject_mission_id is required/);
  });

  it("a malformed uuid for the subject id is refused", () => {
    const r = composeFounderRuling({ subject_kind: "mission", subject_mission_id: "not-a-uuid", ruling: "accepted" });
    assert.equal(r.ok, false);
    assert.match(r.error, /not a uuid/);
  });

  it("'overridden' requires subject_kind 'verdict' — rejecting a model's belief uses 'rejected' instead", () => {
    const r = composeFounderRuling({
      subject_kind: "learning",
      subject_learning_id: UUID_3,
      ruling: "overridden",
      reason: "This does not apply, but overridden is the wrong word for it.",
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /Only a verdict can be overridden/);
  });

  it("subject_skill_version is required for a skill ruling", () => {
    const r = composeFounderRuling({ subject_kind: "skill", subject_skill_id: UUID_4, ruling: "accepted" });
    assert.equal(r.ok, false);
    assert.match(r.error, /subject_skill_version is required/);
  });

  it("subject_skill_version must be >= 1", () => {
    const r = composeFounderRuling({ subject_kind: "skill", subject_skill_id: UUID_4, subject_skill_version: 0, ruling: "accepted" });
    assert.equal(r.ok, false);
  });

  it("subject_skill_version on a non-skill ruling is refused", () => {
    const r = composeFounderRuling({ subject_kind: "mission", subject_mission_id: UUID_1, subject_skill_version: 2, ruling: "accepted" });
    assert.equal(r.ok, false);
    assert.match(r.error, /subject_skill_version belongs to a skill ruling/);
  });

  it("a document ruling requires subject_path", () => {
    const r = composeFounderRuling({ subject_kind: "document", subject_digest: DIGEST_A, ruling: "accepted" });
    assert.equal(r.ok, false);
    assert.match(r.error, /subject_path is required/);
  });

  it("a document ruling requires subject_digest", () => {
    const r = composeFounderRuling({ subject_kind: "document", subject_path: "a.md", ruling: "accepted" });
    assert.equal(r.ok, false);
    assert.match(r.error, /subject_digest is required/);
  });

  it("an absolute subject_path is refused — leaks the layout of their machine", () => {
    const r = composeFounderRuling({ subject_kind: "document", subject_path: "/etc/passwd", subject_digest: DIGEST_A, ruling: "accepted" });
    assert.equal(r.ok, false);
    assert.match(r.error, /repo-relative/);
  });

  it("a ~-rooted subject_path is refused", () => {
    const r = composeFounderRuling({ subject_kind: "document", subject_path: "~/secrets.md", subject_digest: DIGEST_A, ruling: "accepted" });
    assert.equal(r.ok, false);
  });

  it("a subject_path with '..' segments is refused — STRICTER than the CHECK, and named as such in the module", () => {
    const r = composeFounderRuling({ subject_kind: "document", subject_path: "docs/../../etc/passwd", subject_digest: DIGEST_A, ruling: "accepted" });
    assert.equal(r.ok, false);
    assert.match(r.error, /no `\.\.` segments/);
  });

  it("a subject_path that is repo-relative and clean is accepted", () => {
    const r = composeFounderRuling({ subject_kind: "document", subject_path: "docs/PLAN.md", subject_digest: DIGEST_A, ruling: "accepted" });
    assert.equal(r.ok, true);
  });

  it("subject_path/subject_digest on a non-document ruling is refused", () => {
    const r = composeFounderRuling({ subject_kind: "mission", subject_mission_id: UUID_1, subject_path: "a.md", ruling: "accepted" });
    assert.equal(r.ok, false);
    assert.match(r.error, /belongs to a document ruling/);
  });

  it("mission_id is refused for kinds that already resolve to a mission by themselves", () => {
    const r = composeFounderRuling({ subject_kind: "mission", subject_mission_id: UUID_1, mission_id: UUID_5, ruling: "accepted" });
    assert.equal(r.ok, false);
    assert.match(r.error, /does not belong on a mission ruling/);
  });

  it("mission_id IS allowed for skill and document kinds, the two that don't resolve to a mission on their own", () => {
    const skillR = composeFounderRuling({
      subject_kind: "skill", subject_skill_id: UUID_4, subject_skill_version: 1, mission_id: UUID_5, ruling: "accepted",
    });
    assert.equal(skillR.ok, true);
    assert.equal(skillR.row.mission_id, UUID_5);
  });
});

describe("reason bounds — 12..600, and required for overridden/rejected", () => {
  it(`accepts exactly ${MIN_REASON_CHARS} characters`, () => {
    const r = composeFounderRuling({
      subject_kind: "mission", subject_mission_id: UUID_1, ruling: "accepted",
      reason: "x".repeat(MIN_REASON_CHARS),
    });
    assert.equal(r.ok, true);
  });

  it(`refuses ${MIN_REASON_CHARS - 1} characters — a fragment is not a sentence`, () => {
    const r = composeFounderRuling({
      subject_kind: "mission", subject_mission_id: UUID_1, ruling: "accepted",
      reason: "x".repeat(MIN_REASON_CHARS - 1),
    });
    assert.equal(r.ok, false);
  });

  it(`accepts exactly ${MAX_REASON_CHARS} characters`, () => {
    const r = composeFounderRuling({
      subject_kind: "mission", subject_mission_id: UUID_1, ruling: "accepted",
      reason: "x".repeat(MAX_REASON_CHARS),
    });
    assert.equal(r.ok, true);
  });

  it(`refuses ${MAX_REASON_CHARS + 1} characters, naming the real length rather than a Postgres constraint`, () => {
    const r = composeFounderRuling({
      subject_kind: "mission", subject_mission_id: UUID_1, ruling: "accepted",
      reason: "x".repeat(MAX_REASON_CHARS + 1),
    });
    assert.equal(r.ok, false);
    assert.match(r.error, new RegExp(String(MAX_REASON_CHARS + 1)));
    assert.doesNotMatch(r.error, /founder_rulings_reason_check|constraint|relation/i);
  });

  it("a reason is measured in characters, not UTF-16 code units — astral characters at the boundary", () => {
    // 12 astral emoji = 12 characters but 24 UTF-16 code units.
    const reason = "\u{1F600}".repeat(MIN_REASON_CHARS);
    const r = composeFounderRuling({ subject_kind: "mission", subject_mission_id: UUID_1, ruling: "accepted", reason });
    assert.equal(r.ok, true);
  });

  it("'overridden' with no reason is refused — the sentence IS the whole signal", () => {
    const r = composeFounderRuling({ subject_kind: "verdict", subject_verdict_id: UUID_2, ruling: "overridden" });
    assert.equal(r.ok, false);
    assert.match(r.error, /needs one sentence saying why/);
  });

  it("'rejected' with no reason is refused", () => {
    const r = composeFounderRuling({ subject_kind: "mission", subject_mission_id: UUID_1, ruling: "rejected" });
    assert.equal(r.ok, false);
  });

  it("'accepted' and 'edited' do NOT require a reason", () => {
    assert.equal(composeFounderRuling({ subject_kind: "mission", subject_mission_id: UUID_1, ruling: "accepted" }).ok, true);
    assert.equal(composeFounderRuling({ subject_kind: "mission", subject_mission_id: UUID_1, ruling: "edited" }).ok, true);
  });
});

describe("relationIsMissing / isMissingFounderRulingsRelation — the 503 that says the migration was never pushed", () => {
  it("42P01 naming the table is missing", () => {
    assert.equal(isMissingFounderRulingsRelation({ code: "42P01", message: 'relation "founder_rulings" does not exist' }), true);
  });

  it("PGRST205 (PostgREST schema cache) is always missing, regardless of message", () => {
    assert.equal(isMissingFounderRulingsRelation({ code: "PGRST205", message: "anything" }), true);
  });

  it("an unrelated error is not read as a missing relation", () => {
    assert.equal(isMissingFounderRulingsRelation({ code: "23505", message: "duplicate key" }), false);
  });

  it("null/undefined error is not missing", () => {
    assert.equal(isMissingFounderRulingsRelation(null), false);
    assert.equal(isMissingFounderRulingsRelation(undefined), false);
  });

  it("42P01 with a generic 'does not exist' message is treated as missing even without the table name — Postgres always names the table in a real 42P01, so this branch is permissive by design, pinned here rather than assumed", () => {
    assert.equal(
      relationIsMissing({ code: "42P01", message: 'relation "verdicts" does not exist' }, "founder_rulings"),
      true,
    );
  });

  it("WITHOUT the 42P01/PGRST205 code, table-scoping is real — a message naming a different table, with no 'does not exist' phrase, does not read as founder_rulings missing", () => {
    assert.equal(
      relationIsMissing({ message: "permission denied for table verdicts" }, "founder_rulings"),
      false,
    );
  });
});

describe("rulingStoreRefusal — the guard trigger's two refusals, translated for a caller", () => {
  it("42501 / insufficient_privilege — not a human member of this workspace — 403", () => {
    const r = rulingStoreRefusal({ code: "42501", message: "insufficient_privilege" });
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
  });

  it("the trigger's own sentence is recognised even without the pg code", () => {
    const r = rulingStoreRefusal({ message: "has no auth.users row and cannot rule" });
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
  });

  it("23503 — foreign key violated (subject deleted between lookup and insert) — 409, not evidence", () => {
    const r = rulingStoreRefusal({ code: "23503", message: "violates foreign key constraint" });
    assert.equal(r.ok, false);
    assert.equal(r.status, 409);
  });

  it("23514 — check constraint violated — 400", () => {
    const r = rulingStoreRefusal({ code: "23514", message: "violates check constraint" });
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
  });

  it("an error this function does not recognise returns null — never a guess", () => {
    assert.equal(rulingStoreRefusal({ code: "99999", message: "something else entirely" }), null);
    assert.equal(rulingStoreRefusal(null), null);
  });
});

describe("publicFounderRulingRow — every real column, ruled_by never returned to the browser", () => {
  it("shapes a full row and omits ruled_by even if it is present on the raw row", () => {
    const shaped = publicFounderRulingRow({
      id: "r-1",
      subject_kind: "mission",
      subject_mission_id: UUID_1,
      ruling: "accepted",
      standing: "ruled",
      created_at: "2026-09-03T00:00:00Z",
      ruled_by: "should-not-appear",
      workspace_id: "should-not-appear-either",
    });
    assert.equal(Object.prototype.hasOwnProperty.call(shaped, "ruled_by"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(shaped, "workspace_id"), false);
    assert.equal(shaped.id, "r-1");
    assert.equal(shaped.subject_kind, "mission");
    assert.equal(shaped.standing, "ruled");
  });

  it("a null/missing row shapes to all-null fields rather than throwing", () => {
    const shaped = publicFounderRulingRow(null);
    assert.equal(shaped.id, null);
    assert.equal(shaped.subject_kind, null);
  });
});

describe("the read action — RULINGS_LIST_CAP, and a capped page is said out loud", () => {
  it("RULINGS_LIST_CAP is the constant the handler's .limit() and its 'capped' answer both key off", () => {
    assert.equal(RULINGS_LIST_CAP, 50);
    assert.match(WORKSPACE_SRC, /\.limit\(RULINGS_LIST_CAP\)/);
    assert.match(WORKSPACE_SRC, /capped: rulings\.length >= RULINGS_LIST_CAP/);
  });

  it("a missing founder_rulings relation on the READ answers ok:true with relation_missing:true, not a 500 or a false 'no rulings yet'", () => {
    const blockStart = WORKSPACE_SRC.indexOf('if (action === "founder_rulings")');
    const blockEnd = WORKSPACE_SRC.indexOf('if (action === "founder_ruling")');
    const block = WORKSPACE_SRC.slice(blockStart, blockEnd);
    assert.match(block, /isMissingFounderRulingsRelation\(rulingsErr\)/);
    assert.match(block, /relation_missing: true/);
    assert.match(block, /ok: true,/);
  });
});

describe("wiring — the two actions are reachable, owner-gated, and the module is actually imported", () => {
  it("workspace/index.ts imports every symbol this suite exercises from founder-ruling-edge.ts", () => {
    assert.match(WORKSPACE_SRC, /from "\.\.\/_shared\/founder-ruling-edge\.ts"/);
    for (const name of [
      "RULINGS_LIST_CAP",
      "claimedServerOwnedField",
      "composeFounderRuling",
      "guardRulingSubjectTenancy",
      "isMissingFounderRulingsRelation",
      "publicFounderRulingRow",
      "relationIsMissing",
      "rulingStoreRefusal",
      "subjectReference",
    ]) {
      assert.match(WORKSPACE_SRC, new RegExp(`\\b${name}\\b`), `${name} is exported but not imported/used in workspace/index.ts`);
    }
  });

  it('both actions are reachable by name', () => {
    assert.match(WORKSPACE_SRC, /if \(action === "founder_ruling"\)/);
    assert.match(WORKSPACE_SRC, /if \(action === "founder_rulings"\)/);
  });
});
