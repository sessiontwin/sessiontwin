/**
 * Stage 3 — the scan arm. A claimed scan runs git-derived analysis locally and
 * uploads paths, counts and digests; no file is ever opened and no participant
 * is ever launched. Patterned on a-fleet-a-worker-cannot-read-is-not-a-fleet:
 * every collaborator injected, refusal ordering proven with throwing doubles,
 * plus the structural assertion that watch.js actually takes the arm.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { claimIsScan, runClaimedScan } from "../lib/scan-claim.js";
import {
  activityByArea,
  areaOf,
  buildCompanyMap,
  deriveAreas,
  dominantLanguage,
} from "../lib/scan-map.js";
import { SCAN_EXECUTOR_URI, checkExecutorReady, scanToolReady } from "../lib/executor-ready.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const watchSrc = readFileSync(join(root, "lib/watch.js"), "utf8");
const cloudSrc = readFileSync(join(root, "lib/cloud.js"), "utf8");

const PATHS = [
  "package.json",
  "src/lib/api.js", "src/lib/state.js", "src/lib/api.test.js",
  "src/components/App.jsx",
  "docs/README.md",
  ".github/workflows/ci.yml",
  "supabase/functions/report/index.ts",
];

describe("scan-map — pure derivation, no file ever opened", () => {
  it("areas group by top level, with src opened one deeper and root as '.'", () => {
    assert.equal(areaOf("package.json"), ".");
    assert.equal(areaOf("src/lib/api.js"), "src/lib");
    assert.equal(areaOf("docs/README.md"), "docs");
    assert.equal(areaOf("supabase/functions/report/index.ts"), "supabase");
  });

  it("flags are derived from names: tests, ci, docs, manifest", () => {
    const areas = deriveAreas(PATHS);
    const srcLib = areas.find((a) => a.path === "src/lib");
    assert.equal(srcLib.tests, true);
    assert.equal(dominantLanguage(srcLib), "javascript");
    const rootArea = areas.find((a) => a.path === ".");
    assert.equal(rootArea.manifest, true);
    const gh = areas.find((a) => a.path === ".github");
    assert.equal(gh.ci, true);
  });

  it("unmeasured history is null on every area, never zero (§38)", () => {
    const map = buildCompanyMap({
      repo: "o/r", paths: PATHS, commitsFiles: null, contributors: null,
      graph: null, scannedAtIso: "2026-08-29T12:00:00.000Z",
    });
    assert.equal(map.schema, "sessiontwin.company_map.v1");
    assert.equal(map.totals.commits_window_days, null);
    for (const a of map.areas) assert.equal(a.commits_window, null);
    assert.equal(map.graph, null);
  });

  it("measured activity counts commits per area, once per commit", () => {
    const act = activityByArea([
      ["src/lib/api.js", "src/lib/state.js"],
      ["src/lib/api.js", "docs/README.md"],
    ]);
    assert.equal(act.get("src/lib"), 2);
    assert.equal(act.get("docs"), 1);
  });

  it("the map carries no content keys — the upload gate's contract, kept at the source", () => {
    const map = buildCompanyMap({
      repo: "o/r", paths: PATHS, commitsFiles: [], contributors: 2,
      graph: { digest: "abc", node_count: 10, builder: "graphify" },
      scannedAtIso: "2026-08-29T12:00:00.000Z",
    });
    const flat = JSON.stringify(map);
    for (const banned of ['"content"', '"contents"', '"source"', '"body"', '"code"']) {
      assert.equal(flat.includes(banned), false, `${banned} must not appear in a map`);
    }
  });
});

describe("runClaimedScan — refusal ordering with injected collaborators", () => {
  const claimed = { mission_id: "m-scan", claim_token: "tok", repo: "o/r", scan: true };
  const never = () => { throw new Error("must not be called"); };

  it("a claim without token or repo refuses before any collaborator runs", async () => {
    const noToken = await runClaimedScan({ repo: "/r", claimed: { mission_id: "m" }, readPaths: never });
    assert.equal(noToken.ok, false);
    assert.equal(noToken.phase, "scan-claim");
    const noRepo = await runClaimedScan({ repo: "", claimed, readPaths: never });
    assert.equal(noRepo.ok, false);
  });

  it("an unreadable repo closes failed; an empty one closes refused — both say so", async () => {
    const closes = [];
    const close = async (id, body) => { closes.push(body); return { ok: true }; };
    const broken = await runClaimedScan({
      repo: "/r", claimed, close,
      readPaths: () => { throw new Error("not a git repository"); },
    });
    assert.equal(broken.phase, "scan-read");
    assert.equal(closes[0].status, "failed");
    assert.match(closes[0].summary, /not a git repository/);

    const empty = await runClaimedScan({ repo: "/r", claimed, close, readPaths: () => [] });
    assert.equal(empty.ok, false);
    assert.equal(closes[1].status, "refused");
    assert.match(closes[1].summary, /zero files/);
  });

  it("the happy path: step → map upload → completed close, in order", async () => {
    const calls = [];
    const out = await runClaimedScan({
      repo: "/r",
      claimed,
      readPaths: () => PATHS,
      readActivity: () => [["src/lib/api.js"]],
      readContributors: () => 3,
      readGraph: async () => ({ digest: "d1", node_count: 42, builder: "graphify" }),
      pushSteps: async (id, steps) => { calls.push(["steps", steps[0].title]); return { ok: true }; },
      uploadMap: async (id, { map }) => { calls.push(["map", map.totals.files]); return { ok: true, map_id: "x" }; },
      close: async (id, body) => { calls.push(["close", body.status]); return { ok: true }; },
    });
    assert.equal(out.ok, true);
    assert.deepEqual(calls.map((c) => c[0]), ["steps", "map", "close"]);
    assert.equal(calls[1][1], PATHS.length);
    assert.equal(calls[2][1], "completed");
  });

  it("a refused upload closes failed and reports the refusal", async () => {
    const closes = [];
    const out = await runClaimedScan({
      repo: "/r", claimed,
      readPaths: () => PATHS,
      readActivity: () => null,
      readContributors: () => null,
      readGraph: async () => null,
      pushSteps: async () => ({ ok: true }),
      uploadMap: async () => ({ error: "map_carries_contents" }),
      close: async (id, body) => { closes.push(body.status); return { ok: true }; },
    });
    assert.equal(out.ok, false);
    assert.equal(out.phase, "scan-upload");
    assert.deepEqual(closes, ["failed"]);
  });
});

describe("the wiring is real", () => {
  it("watch.js takes the scan arm before the fleet arm, and never runMission", () => {
    const at = watchSrc.indexOf("const isScan = claimIsScan(claimed)");
    assert.ok(at > 0, "watch computes claimIsScan");
    const fork = watchSrc.slice(at, at + 600);
    assert.match(fork, /out = isScan\s*\?\s*await runClaimedScan\(\{ repo, claimed \}\)/);
  });

  it("claimIsScan is wire-strict, like claimIsFleet", () => {
    assert.equal(claimIsScan({ scan: true }), true);
    assert.equal(claimIsScan({ mission: { scan: true } }), true);
    assert.equal(claimIsScan({ scan: "true" }), false);
    assert.equal(claimIsScan({ scan: 1 }), false);
    assert.equal(claimIsScan(null), false);
  });

  it("the worker declares scan support on pending and claim", () => {
    assert.match(cloudSrc, /action === "scan_result"|report\("scan_result"/);
    const pendingIdx = cloudSrc.indexOf("function cloudPending");
    const claimIdx = cloudSrc.indexOf("function cloudClaim");
    assert.match(cloudSrc.slice(pendingIdx, pendingIdx + 900), /scan: true/);
    assert.match(cloudSrc.slice(claimIdx, claimIdx + 1200), /scan: true/);
  });

  it("cli://scan answers for itself — honest probe, never the participant table", () => {
    const ready = checkExecutorReady(SCAN_EXECUTOR_URI);
    const probe = scanToolReady();
    assert.deepEqual(ready, probe);
    // On any machine with git, the probe names what it found.
    if (ready.ok) assert.match(ready.detail, /git/);
    else assert.match(ready.detail, /git not on PATH/);
  });
});
