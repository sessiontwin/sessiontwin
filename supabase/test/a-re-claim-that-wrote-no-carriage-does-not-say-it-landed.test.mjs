/**
 * A RE-CLAIM THAT WROTE NO CARRIAGE ROW DOES NOT SAY IT LANDED.
 *
 * Audit F250 (2026-09-29): a mission gets up to three claims. `skill_carries`
 * holds one row per (mission, skill), written with ON CONFLICT DO NOTHING, and
 * `skill_version` is immutable (the table's guard trigger). Claim 1 carried
 * release-notes v3; the founder edited the skill to v4; claim 2 was handed v4.
 * Its upsert wrote 0 rows — the v3 row stands — yet `recorded.carriage` came
 * back `true`, which the claim response hands the worker as "landed".
 *
 * What this file pins: when a row for this claim's skill already stands at a
 * DIFFERENT version, carriage is not `true` and the error names the skill and
 * both versions. It does NOT make the row say v4 — that needs a per-claim key
 * on an append-only evidence table (a migration), and is left to that lane.
 *
 * Driven through the real `recordEmployeeGrant` and the harness fake, whose
 * upsert models DO NOTHING (`test/harness/supabase-plane/supabase-fake.js`).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const grant = await import(pathToFileURL(join(ROOT, "functions/_shared/employee-grant.ts")).href);
const fake = await import(pathToFileURL(join(REPO, "test/harness/supabase-plane/supabase-fake.js")).href);

const WS = "11111111-1111-4111-8111-111111111111";
const MISSION = "22222222-2222-4222-8222-222222222222";
const SKILL = "33333333-3333-4333-8333-333333333333";

async function claimCarrying(version, { priorVersion = null } = {}) {
  fake.resetSupabaseFake();
  const sr = fake.createClient();
  if (priorVersion != null) {
    fake.seedTenantRow("skill_carries", WS, { mission_id: MISSION, skill_id: SKILL, skill_version: priorVersion });
  }
  const recorded = await grant.recordEmployeeGrant(sr, {
    workspaceId: WS,
    missionId: MISSION,
    hasEmployee: true,
    granted: [{ slug: "release-notes", version: String(version) }],
    carries: [{ workspace_id: WS, mission_id: MISSION, skill_id: SKILL, skill_version: version }],
  });
  return { recorded, rows: fake.dump("skill_carries").map((r) => r.skill_version) };
}

describe("recordEmployeeGrant — the carriage rows of a re-claim", () => {
  it("CONTROL — the first claim writes its row and says it landed", async () => {
    const { recorded, rows } = await claimCarrying(3);
    assert.equal(recorded.carriage, true);
    assert.deepEqual(rows, [3]);
    assert.deepEqual(recorded.errors, []);
  });

  it("CONTROL — a re-claim at the SAME version: the standing row is this claim's evidence too", async () => {
    const { recorded, rows } = await claimCarrying(3, { priorVersion: 3 });
    assert.equal(recorded.carriage, true);
    assert.deepEqual(rows, [3]);
  });

  it("a re-claim at a NEW version wrote nothing: carriage is not 'landed', and the error says why", async () => {
    const { recorded, rows } = await claimCarrying(4, { priorVersion: 3 });
    assert.deepEqual(rows, [3], "the fake no longer models DO NOTHING — broken fixture");
    assert.notEqual(recorded.carriage, true,
      `claim 2 carried v4, the row still says v3, and recorded.carriage said it landed: ${JSON.stringify(recorded)}`);
    assert.ok(recorded.errors.some((e) => /skill_carries/.test(e) && /3/.test(e) && /4/.test(e)),
      `the error names neither the table nor both versions: ${JSON.stringify(recorded.errors)}`);
  });
});
