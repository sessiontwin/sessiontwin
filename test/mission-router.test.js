import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMissionRoute,
  missionFieldsFromRoute,
  resolveSource,
  resolveVerifier,
  EXECUTORS,
} from "../base44/shared/mission-router.js";

test("resolveSource distinguishes cli and cloud", () => {
  assert.equal(resolveSource(EXECUTORS.CLAUDE_CODE), "cli");
  assert.equal(resolveSource(EXECUTORS.CURSOR), "cli");
  assert.equal(resolveSource(EXECUTORS.CLOUD_WORKER), "cloud");
});

test("resolveVerifier never equals executor", () => {
  assert.equal(resolveVerifier({ source: "cli", executor: EXECUTORS.CLAUDE_CODE, repo: "a/b", path: "x" }), "cli://local");
  assert.equal(resolveVerifier({ source: "cloud", executor: EXECUTORS.CLOUD_WORKER, repo: "a/b", path: "f.js" }), "ci://github");
  assert.equal(resolveVerifier({ source: "cloud", executor: EXECUTORS.CLOUD_WORKER, repo: null, path: null }), "fn://verify");
});

test("buildMissionRoute links registered repo", async () => {
  const sr = {
    entities: {
      Repository: {
        async filter(q) {
          if (q.full_name === "acme/app" && q.status === "active") {
            return [{ id: "repo-1", full_name: "acme/app", workspace_id: "ws1", status: "active" }];
          }
          return [];
        },
        async get() {
          return null;
        },
      },
    },
  };
  process.env.ALLOW_ANY_GITHUB_REPO = "1";
  const route = await buildMissionRoute(sr, {
    goal: "fix tests",
    workspace_id: "ws1",
    repo: "acme/app",
    path: "src/index.js",
    executor: EXECUTORS.CLOUD_WORKER,
  });
  assert.equal(route.ok, true);
  assert.equal(route.repository_id, "repo-1");
  assert.equal(route.verifier, "ci://github");
  assert.equal(route.source, "cloud");
  delete process.env.ALLOW_ANY_GITHUB_REPO;
});

test("buildMissionRoute rejects cloud repo without path", async () => {
  const route = await buildMissionRoute(null, {
    goal: "fix",
    workspace_id: "ws1",
    repo: "acme/app",
    executor: EXECUTORS.CLOUD_WORKER,
  });
  assert.equal(route.ok, false);
  assert.match(route.error, /path is required/i);
});

test("missionFieldsFromRoute maps fleet parent", () => {
  const fields = missionFieldsFromRoute({
    source: "cli",
    executor: EXECUTORS.MORNING_FLEET,
    verifier: "cli://local",
    fleet: true,
    max_streams: 3,
  });
  assert.equal(fields.fleet_role, "parent");
  assert.equal(fields.max_streams, 3);
  assert.equal(fields.verifier, "cli://local");
});
