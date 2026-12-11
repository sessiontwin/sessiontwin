/**
 * A mission for THIS repository that this worker cannot claim is named to it.
 *
 * FOUND 2026-10-01, reading the `pending` branch of functions/report/index.ts.
 * The queue was split two ways: `matched` (claimable here) and `mismatched`
 * (registered to a different repository). A third kind of row fell between
 * them — the repo MATCHES, but the mission is pinned to another worker's
 * environment, or needs a `cli://` executor this worker did not declare. It was
 * dropped from `matched` and, because its repo matched, never counted in
 * `mismatched` either. The worker's poll answered `count: 0,
 * repo_mismatched_count: 0` — exactly the reply for an empty queue — every
 * fifteen seconds, for as long as the mission waited. `morning watch` printed
 * nothing at all for it.
 *
 * That is the 2026-08-26 queue-honesty regression (a heartbeat is not a
 * capability; see queue-honesty-edge.test.mjs) in a second costume: there the
 * repo differed and nothing said so; here the tool or the machine differs and
 * nothing says so.
 *
 * What this pins:
 *   1. `partitionPendingQueue` puts every queued row in exactly one of three
 *      groups, and the `matched` group is EXACTLY the old inline rule — this is
 *      a reporting fix, not a change to who may claim what.
 *   2. Each unclaimable-here row carries the refusal the claim seam itself
 *      would give (`environmentClaimAllowed` / `executorClaimAllowed`), so the
 *      worker is told the same reason a claim would be refused with.
 *   3. report/index.ts answers `pending` through that function and returns
 *      `unclaimable_here_count` and `unclaimable_here` beside the two existing
 *      counts.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const claim = await import(pathToFileURL(join(SUPA, "functions/_shared/claim.ts")).href);

const REPO = "sessiontwin/sessiontwin-departments";
const ENV_HERE = "env-here";
const TOOLS = ["cli://claude-code", "cli://cursor", "cli://scan"];
const row = (over = {}) => ({
  id: over.id || "m",
  source: "cli",
  kind: "machine_queue",
  status: "running",
  repo: REPO,
  executor: "cli://claude-code",
  environment_id: null,
  lease_holder: null,
  leased_at: null,
  ...over,
});

/** The rule `pending` applied inline before this fix, copied verbatim. */
function oldMatched(m, machineRepo, environmentId, workerTools) {
  if (!claim.repoMatchesMission(m.repo, machineRepo)) return false;
  if (m.environment_id && environmentId && String(m.environment_id) !== String(environmentId)) return false;
  if (m.environment_id && !environmentId) return false;
  if (!claim.executorClaimAllowed(m, workerTools).ok) return false;
  return true;
}

describe("a mission this worker cannot claim is named to it", () => {
  it("exports partitionPendingQueue", () => {
    assert.equal(typeof claim.partitionPendingQueue, "function",
      "functions/_shared/claim.ts must export partitionPendingQueue");
  });

  it("a mission pinned to another worker is unclaimable HERE, not absent", () => {
    const p = claim.partitionPendingQueue(
      [row({ id: "pinned", environment_id: "env-elsewhere" })],
      { machineRepo: REPO, environmentId: ENV_HERE, workerTools: TOOLS },
    );
    assert.equal(p.matched.length, 0);
    assert.equal(p.repoMismatched.length, 0);
    assert.equal(p.unclaimableHere.length, 1, "the row fell between the two groups — the defect");
    assert.equal(p.unclaimableHere[0].mission.id, "pinned");
    assert.match(p.unclaimableHere[0].reason, /assigned to another worker/);
  });

  it("a mission needing a tool this worker did not declare names the tool", () => {
    const p = claim.partitionPendingQueue(
      [row({ id: "codex", executor: "cli://codex" })],
      { machineRepo: REPO, environmentId: ENV_HERE, workerTools: TOOLS },
    );
    assert.equal(p.matched.length, 0);
    assert.equal(p.unclaimableHere.length, 1);
    assert.match(p.unclaimableHere[0].reason, /cli:\/\/codex/);
  });

  it("a pinned mission and a worker that sent no machine id: unclaimable, with the reason", () => {
    const p = claim.partitionPendingQueue(
      [row({ id: "pinned", environment_id: "env-x" })],
      { machineRepo: REPO, environmentId: null, workerTools: TOOLS },
    );
    assert.equal(p.unclaimableHere.length, 1);
    assert.match(p.unclaimableHere[0].reason, /identify itself/);
  });

  it("another repository's mission stays in repoMismatched, never in unclaimableHere", () => {
    const p = claim.partitionPendingQueue(
      [row({ id: "other", repo: "sessiontwin/sessiontwin", executor: "cli://codex" })],
      { machineRepo: REPO, environmentId: ENV_HERE, workerTools: TOOLS },
    );
    assert.equal(p.repoMismatched.length, 1);
    assert.equal(p.unclaimableHere.length, 0);
  });

  it("a claimable mission is matched and nothing else", () => {
    const p = claim.partitionPendingQueue(
      [row({ id: "ok", environment_id: ENV_HERE })],
      { machineRepo: REPO, environmentId: ENV_HERE, workerTools: TOOLS },
    );
    assert.deepEqual(p.matched.map((m) => m.id), ["ok"]);
    assert.equal(p.repoMismatched.length + p.unclaimableHere.length, 0);
  });

  it("every row lands in exactly one group, and matched is exactly the old rule", () => {
    const repos = [REPO, "sessiontwin/sessiontwin", "", null];
    const envs = [null, ENV_HERE, "env-elsewhere"];
    const executors = [null, "cli://claude-code", "cli://codex", "cloud://agent"];
    const workerEnvs = [ENV_HERE, null];
    const toolSets = [TOOLS, [], null];
    let n = 0;
    for (const repo of repos) for (const environment_id of envs) for (const executor of executors) {
      for (const environmentId of workerEnvs) for (const workerTools of toolSets) {
        const m = row({ id: `r${n++}`, repo, environment_id, executor });
        const p = claim.partitionPendingQueue([m], { machineRepo: REPO, environmentId, workerTools });
        const groups = p.matched.length + p.repoMismatched.length + p.unclaimableHere.length;
        assert.equal(groups, 1, `row ${JSON.stringify({ repo, environment_id, executor, environmentId, workerTools })} is in ${groups} groups`);
        assert.equal(p.matched.length === 1, oldMatched(m, REPO, environmentId, workerTools),
          `matched changed for ${JSON.stringify({ repo, environment_id, executor, environmentId, workerTools })}`);
      }
    }
    assert.ok(n >= 48, `the matrix ran ${n} rows`);
  });

  it("report/index.ts answers pending through partitionPendingQueue and returns the new counts", () => {
    const src = readFileSync(join(SUPA, "functions/report/index.ts"), "utf8");
    const start = src.indexOf('if (action === "pending")');
    const end = src.indexOf('if (action === "claim")', start);
    assert.ok(start > 0 && end > start, "the pending branch was not found");
    const branch = src.slice(start, end);
    assert.match(branch, /partitionPendingQueue\(/, "pending must partition through the shared function");
    assert.match(branch, /unclaimable_here_count:/);
    assert.match(branch, /unclaimable_here:/);
    assert.match(branch, /repo_mismatched_count:/, "the existing count must survive");
  });
});
