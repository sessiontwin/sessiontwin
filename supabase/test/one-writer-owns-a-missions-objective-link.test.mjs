/**
 * Exactly one place may link a Mission to an Objective.
 *
 * THE UNSTATED INVARIANT. `reconstructPlanProgress` attributes missions to plan
 * steps by CREATION ORDER: the Nth mission linked to the objective belongs to
 * the step the pointer is on. That is sound only because `advance`'s enqueue is
 * the sole writer of `missions.objective_id`. Every other door that mints a
 * mission — hire-first-work, founder_instruct, start_machine_mission,
 * start_fleet_mission, and report's CLI `start` — deliberately leaves it null.
 *
 * If any of them ever sets it, nothing breaks loudly. The pointer silently
 * mis-attributes: a founder-typed mission lands in the middle of a plan, step 2
 * gets credited with step 1's verdict, and an objective can reach "achieved"
 * whose last step never succeeded. Every verdict cited would be real and
 * independent — the ATTRIBUTION would be fiction, which is the hardest kind of
 * wrong to see from the outside.
 *
 * So the invariant is pinned here rather than left as a comment. A new endpoint
 * that wants to link a mission to an objective must come and change this test,
 * and read why before it does: it also has to teach the reconstruction how to
 * tell its rows apart from the plan's (a dedupe-key prefix is the cheap way).
 *
 * This is a source-shape test on purpose. The behavior it protects lives in the
 * database, where these tests cannot reach.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FUNCTIONS = join(ROOT, "functions");

/** Every `from("missions").insert({...})` in the deployed functions. */
function missionInserts() {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      if (!entry.name.endsWith(".ts")) continue;
      const src = readFileSync(p, "utf8");
      const re = /from\("missions"\)\s*\n?\s*\.insert\(\{/g;
      let m;
      while ((m = re.exec(src))) {
        const body = src.slice(m.index, src.indexOf("})", m.index));
        found.push({
          file: p.slice(ROOT.length + 1),
          line: src.slice(0, m.index).split("\n").length,
          linksObjective: /\bobjective_id:/.test(body),
        });
      }
    }
  };
  walk(FUNCTIONS);
  return found;
}

describe("missions.objective_id has one writer", () => {
  const inserts = missionInserts();

  it("finds the mission inserts at all — a zero-result grep proves nothing", () => {
    assert.ok(inserts.length >= 5, `expected the known mission doors; found ${inserts.length}`);
  });

  it("exactly one of them links the mission to an objective", () => {
    const linking = inserts.filter((i) => i.linksObjective);
    assert.equal(
      linking.length,
      1,
      "a second writer of missions.objective_id silently corrupts the plan step pointer — "
      + "read this file's docstring before changing the number. Linking inserts: "
      + JSON.stringify(linking),
    );
  });

  it("and it is the advance enqueue, in workspace", () => {
    const [linking] = inserts.filter((i) => i.linksObjective);
    assert.equal(linking.file, "functions/workspace/index.ts");
    const src = readFileSync(join(FUNCTIONS, "workspace/index.ts"), "utf8");
    const context = src.split("\n").slice(linking.line - 40, linking.line).join("\n");
    assert.match(
      context,
      /advanceDedupeKey|dedupeKey|reserve_mission_run/,
      "the linking insert must be the advance enqueue, not some other door that grew the field",
    );
  });

  it("the reconstruction still reads creation order, which is what makes the invariant load-bearing", () => {
    const obs = readFileSync(join(FUNCTIONS, "_shared/super-agent-observe-edge.ts"), "utf8");
    const fn = obs.slice(obs.indexOf("export function reconstructPlanProgress"));
    assert.match(fn.slice(0, 1400), /for \(const m of missions \|\| \[\]\)/);
    assert.doesNotMatch(
      fn.slice(0, 1400),
      /dedupe_key/,
      "if the reconstruction learns to filter by dedupe_key, this invariant can be relaxed — "
      + "update this test deliberately rather than leaving both rules half-true",
    );
  });
});
