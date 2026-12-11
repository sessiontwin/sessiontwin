/**
 * MORE STREAMS THAN WRITE LEASES — AND NOBODY HAD EVER RUN ONE.
 *
 * `MAX_WRITERS` is 2. Every fleet fixture in this repository had exactly two
 * streams, so the case where a fleet asks for MORE streams than there are
 * concurrent write leases had never been executed. Two answers were possible and
 * only one of them is acceptable:
 *
 *   · the third stream WAITS for a lease and then runs   — a concurrency cap;
 *   · the third stream is refused and quietly dropped    — a silent data loss,
 *     with the parent contract failing for a reason nobody would look for.
 *
 * `acquireWriteLease` returns `{ok:false, code:"cap"}` for the third caller, and
 * `test/fleet/fleet.test.js` asserts exactly that at the lease layer. What it
 * does not say is what the COORDINATOR does with that refusal — and the audit of
 * 2026-08-24 recorded "no 3-stream fleet has ever run" as an open item for that
 * reason.
 *
 * This runs one, end to end, in script mode. The claim being pinned is narrow
 * and worth stating: the CAP is on concurrency, not on how many streams a fleet
 * may contain.
 *
 * NOT CLAIMED: that a three-stream LIVE-MODEL fleet has run. It has not. That
 * needs a model key and real tokens, and it stays the founder's to spend. The
 * two-stream live-model run of 2026-08-19 (fi_MSZNRUI1) remains the only
 * live-model fleet evidence there is.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { MAX_WRITERS } from "../../src/fleet/leases.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "..", "fixtures", "fleet", "three-streams.json");
const CLI = join(HERE, "..", "..", "bin", "stwin.js");

function hardCleanup(repo, keys) {
  const wtRoot = join(repo, ".stwin", "fleet", "worktrees");
  if (existsSync(wtRoot)) {
    for (const name of readdirSync(wtRoot)) {
      spawnSync("git", ["worktree", "remove", "--force", join(wtRoot, name)], { cwd: repo, stdio: "ignore" });
    }
  }
  spawnSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
  rmSync(repo, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
}

function scaffoldRepo() {
  const repo = mkdtempSync(join(tmpdir(), "fleet3-"));
  const keys = mkdtempSync(join(tmpdir(), "fleet3-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "fleet");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "fleet\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  return { repo, keys, cleanup: () => hardCleanup(repo, keys) };
}

const stwin = (args, repo, keys) => spawnSync("node", [CLI, ...args], {
  cwd: repo,
  encoding: "utf8",
  env: { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys, STWIN_FORCE_SCRIPT: "1" },
});

describe("PREMISE — the fixture asks for more than the cap allows at once", () => {
  it("three streams, disjoint prefixes, against a cap of two", () => {
    const spec = JSON.parse(readFileSync(FIXTURE, "utf8"));
    assert.equal(spec.streams.length, 3);
    assert.equal(MAX_WRITERS, 2, "the cap moved — this test's whole premise is that 3 > MAX_WRITERS");
    assert.equal(new Set(spec.streams.map((s) => s.path_prefix)).size, 3,
      "the prefixes must be disjoint or this measures conflict, not capacity");
  });
});

describe("a third stream waits for a lease — it is not dropped", () => {
  it("all three verify and the parent contract passes", { timeout: 240000 }, () => {
    const { repo, keys, cleanup } = scaffoldRepo();
    try {
      const init = stwin(["fleet", "init", "--streams-file", FIXTURE], repo, keys);
      assert.equal(init.status, 0, init.stderr + init.stdout);

      const run = stwin(["fleet", "run"], repo, keys);
      assert.equal(run.status, 0, run.stderr + run.stdout);

      assert.match(
        run.stdout, /3\/3 streams verified/,
        "a stream was lost between init and the report — the cap dropped work instead of queuing it",
      );
      assert.match(run.stdout, /Parent contract: PASS/);

      /* The evidence that each stream did its work, not just that a counter
       * reached three — read off the INTEGRATION BRANCH.
       *
       * The first draft of this looked for the files in the repo's working
       * tree and failed on `alpha.txt was never written`. That was the test
       * being wrong, not the fleet: streams commit to `fleet/<id>/<stream>`
       * branches and merge into `fleet/<id>/integration`, and the working tree
       * deliberately stays where the operator left it. Asserting on the
       * working tree would have demanded the fleet check out over their HEAD. */
      const branches = spawnSync("git", ["branch", "--format=%(refname:short)"], { cwd: repo, encoding: "utf8" }).stdout;
      const integration = branches.split("\n").map((b) => b.trim()).find((b) => b.endsWith("/integration"));
      assert.ok(integration, `no integration branch was produced. branches:\n${branches}`);

      const merged = spawnSync("git", ["ls-tree", "--name-only", integration], { cwd: repo, encoding: "utf8" }).stdout;
      for (const f of ["alpha.txt", "beta.txt", "gamma.txt"]) {
        assert.match(
          merged, new RegExp(`^${f}$`, "m"),
          `${f} is not on the integration branch — that stream's work did not survive the merge.`
          + ` merged tree:\n${merged}`,
        );
      }
      assert.ok(existsSync(join(repo, ".stwin", "fleet", "manifest.json")));
    } finally {
      cleanup();
    }
  });

  it("and the leases were released, so the repo is usable afterwards", { timeout: 240000 }, () => {
    const { repo, keys, cleanup } = scaffoldRepo();
    try {
      stwin(["fleet", "init", "--streams-file", FIXTURE], repo, keys);
      stwin(["fleet", "run"], repo, keys);
      const leases = join(repo, ".stwin", "fleet", "leases.json");
      if (!existsSync(leases)) return; // nothing held is also nothing leaked
      const state = JSON.parse(readFileSync(leases, "utf8"));
      const active = (state.writers || []).filter((w) => !w.released);
      assert.deepEqual(
        active.map((w) => w.stream_key), [],
        "a finished fleet left write leases held — the next run starts capped",
      );
      assert.equal(state.merge?.locked ?? false, false, "the merge lane was left locked");
    } finally {
      cleanup();
    }
  });
});
