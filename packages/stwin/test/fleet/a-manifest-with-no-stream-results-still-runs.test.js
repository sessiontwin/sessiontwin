/**
 * A MANIFEST WITH NO `stream_results` STILL RUNS, AND ITS RESULTS ARE RECORDED.
 *
 * `fleetRun` in `src/fleet/coordinator.js` read the field tolerantly —
 *
 *     const priorResults = manifest.stream_results || {};
 *
 * — and then `worker()` wrote `manifest.stream_results[key] = result`
 * unguarded. On a manifest with no such field (an older one, a hand-edited one,
 * one written before the field existed) the write threw a TypeError. That is not
 * ENOSPC, so it escaped the worker, and the fleet was recorded ABANDONED for a
 * reason that had nothing to do with the work. Fixed in 91f1d5d by assigning the
 * default back onto the manifest (`manifest.stream_results ||= {}`).
 *
 * That commit added no test, and no other suite builds a manifest without the
 * field, so reverting the fix left every suite green. This file is the input the
 * defect needs: a real `fleet init`, the field deleted from the saved manifest on
 * disk, a real `fleet run` over one stream whose work passes.
 *
 * Proved by mutation: with the line restored to the old
 * `const priorResults = manifest.stream_results || {};` this file goes red —
 * the run exits non-zero, the ledger ends ABANDONED, and no result is recorded.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { Log } from "../../src/log.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

const ONE_STREAM = {
  parent: { goal: "one-stream fleet on an old manifest", done_when: "test -f alpha.txt" },
  streams: [
    {
      id: "alpha",
      goal: "create alpha.txt",
      path_prefix: "alpha.txt",
      done_when: "test -f alpha.txt",
      worker: { file: "alpha.txt", content: "alpha\n", message: "fleet stream alpha" },
    },
  ],
};

function scaffold() {
  const repo = mkdtempSync(join(tmpdir(), "fleet-no-results-"));
  const keys = mkdtempSync(join(tmpdir(), "fleet-no-results-keys-"));
  const streams = mkdtempSync(join(tmpdir(), "fleet-no-results-streams-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "fleet");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "fleet\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  const streamsFile = join(streams, "streams.json");
  writeFileSync(streamsFile, JSON.stringify(ONE_STREAM, null, 2));
  const cleanup = () => {
    const wtRoot = join(repo, ".stwin", "fleet", "worktrees");
    if (existsSync(wtRoot)) {
      for (const name of readdirSync(wtRoot)) {
        spawnSync("git", ["worktree", "remove", "--force", join(wtRoot, name)], { cwd: repo, stdio: "ignore" });
      }
    }
    spawnSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
    for (const d of [repo, keys, streams]) rmSync(d, { recursive: true, force: true });
  };
  return { repo, keys, streamsFile, cleanup };
}

function stwin(args, repo, keys) {
  return spawnSync("node", [CLI, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys, STWIN_FORCE_SCRIPT: "1" },
  });
}

describe("a fleet manifest written without stream_results", () => {
  it("runs to COMPLETED and records the stream's result on the manifest", { timeout: 120000 }, () => {
    const { repo, keys, streamsFile, cleanup } = scaffold();
    try {
      const init = stwin(["fleet", "init", "--streams-file", streamsFile], repo, keys);
      assert.equal(init.status, 0, init.stderr + init.stdout);

      // THE INPUT THE DEFECT NEEDS: the field is absent on disk, as it is in a
      // manifest written before it existed or edited by hand.
      const manifestFile = join(repo, ".stwin", "fleet", "manifest.json");
      const onDisk = JSON.parse(readFileSync(manifestFile, "utf8"));
      assert.ok("stream_results" in onDisk, "HARNESS: fleet init no longer writes stream_results — this premise moved");
      delete onDisk.stream_results;
      writeFileSync(manifestFile, JSON.stringify(onDisk, null, 2) + "\n");
      assert.ok(!("stream_results" in JSON.parse(readFileSync(manifestFile, "utf8"))),
        "HARNESS: the field is still on disk, so nothing below exercises the defect");

      const run = stwin(["fleet", "run"], repo, keys);
      assert.equal(run.status, 0,
        "a fleet whose one stream passed did not exit 0 on a manifest with no stream_results:\n" +
        run.stderr + run.stdout);
      assert.doesNotMatch(run.stderr, /TypeError/,
        "the worker threw a TypeError writing into a stream_results the reader had defaulted only locally");

      const after = JSON.parse(readFileSync(manifestFile, "utf8"));
      assert.equal(after.stream_results?.alpha?.status, "completed",
        `the stream's result was not recorded on the manifest: ${JSON.stringify(after.stream_results)}`);

      const events = new Log(join(repo, ".stwin")).read();
      const phase = events.filter((e) => e.type === "MissionPhaseChanged").at(-1)?.payload?.to ?? null;
      assert.equal(phase, "COMPLETED",
        "the fleet was recorded " + phase + " for a reason that had nothing to do with the run");
      const rollup = events.find((e) => e.type === "FleetRollup");
      assert.ok(rollup, "no FleetRollup — the run never reached grading");
      assert.equal(rollup.payload.parent_verdict, "PASS");
    } finally {
      cleanup();
    }
  });
});
