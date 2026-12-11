import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("Mission entity includes fleet fields", () => {
  const mission = JSON.parse(readFileSync(join(ROOT, "base44/entities/Mission.json"), "utf8"));
  assert.ok(mission.properties.fleet_role);
  assert.ok(mission.properties.parent_mission_id);
  assert.ok(mission.properties.stream_key);
  assert.ok(mission.properties.max_streams);
});

test("Stream entity exists with required fields", () => {
  const path = join(ROOT, "base44/entities/Stream.json");
  assert.ok(existsSync(path));
  const stream = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(stream.name, "Stream");
  assert.deepEqual(stream.required, ["fleet_id", "stream_key", "goal"]);
});

test("report ingest routes fleet through mission router", () => {
  const reportSrc = readFileSync(join(ROOT, "base44/functions/report/entry.js"), "utf8");
  const routerSrc = readFileSync(join(ROOT, "base44/shared/mission-router.js"), "utf8");
  assert.match(reportSrc, /body\.fleet/);
  assert.match(reportSrc, /buildMissionRoute/);
  assert.match(routerSrc, /fleet_role/);
  assert.match(routerSrc, /MORNING_FLEET/);
});
