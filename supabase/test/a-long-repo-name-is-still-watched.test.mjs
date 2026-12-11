/**
 * A worker on a long repo name is still a worker on that repo.
 *
 * `machineIdFor` in morning/lib/watch.js writes the environment fingerprint as
 * `<host>:<owner/repo>` with the repo part cut to 40 characters. Before this
 * test, connection_health compared that cut id to the mission's full repo with
 * exact equality, so a stranger whose repo is `acme-corporation/customer-portal-frontend`
 * (41 characters — not an unusual length) ran `morning watch` correctly and was
 * told `unclaimable_waiting: 1`, `work_claimable: false`, and "no worker can
 * claim them — run morning watch", while the claim path (claim.ts, which is sent
 * the full repo) would in fact have matched. The door said a correctly set-up
 * Mac was broken.
 *
 * The fix treats a watched id of exactly the cap's length as a prefix. A short
 * id is never a prefix: a different short repo must still be flagged.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const health = await import(
  pathToFileURL(join(ROOT, "functions/_shared/connection-health-edge.ts")).href
);

const NOW = Date.parse("2026-10-08T10:00:00.000Z");
const fresh = new Date(NOW - 20_000).toISOString();
const LINKED = { cli_token_hash: "h", cli_token_prefix: "stw_live" };

const LONG_REPO = "acme-corporation/customer-portal-frontend";
// Exactly what machineIdFor writes: the repo part sliced to 40 characters.
const CUT = LONG_REPO.slice(0, 40);

const env = (fingerprint) => ({
  label: "mac",
  machine_fingerprint: fingerprint,
  last_seen_at: fresh,
  tools: ["claude-code"],
});

const waiting = (repo) => ({
  kind: "machine_queue",
  status: "running",
  repo,
  lease_holder: null,
  leased_at: null,
});

describe("a fingerprint cut at the cap still names the repo it watches", () => {
  it("the fixture is the real shape: the repo is longer than the cap and the cut is exactly the cap", () => {
    assert.equal(health.FINGERPRINT_REPO_CAP, 40);
    assert.ok(LONG_REPO.length > health.FINGERPRINT_REPO_CAP);
    assert.equal(CUT, "acme-corporation/customer-portal-fronten");
    assert.equal(health.repoFromFingerprint(`mac-00000000:${CUT}`), CUT);
  });

  it("an online worker on the cut fingerprint can claim the long repo's mission — no blocker", () => {
    const h = health.buildSupabaseWorkspaceHealth(
      LINKED,
      [env(`mac-00000000:${CUT}`)],
      1,
      NOW,
      { missions: [waiting(LONG_REPO)] },
    );
    assert.equal(h.worker_online, true);
    assert.equal(h.queue_waiting, 1);
    assert.equal(h.unclaimable_waiting, 0, "the watcher's cut id is a prefix of the mission repo");
    assert.equal(h.work_claimable, true);
    assert.deepEqual(h.blocking_failures, []);
  });

  it("a genuinely different short repo is still flagged, and the long repo is not named as unwatched", () => {
    const h = health.buildSupabaseWorkspaceHealth(
      LINKED,
      [env(`mac-00000000:${CUT}`)],
      1,
      NOW,
      { missions: [waiting(LONG_REPO), waiting("acme/other")] },
    );
    assert.equal(h.queue_waiting, 2);
    assert.equal(h.unclaimable_waiting, 1);
    assert.equal(h.work_claimable, true, "one of two waiting missions is claimable");
    const blocker = h.blocking_failures.find((b) => b.id === "worker_online_with_unclaimable_work");
    assert.ok(blocker, "the short repo nobody watches still raises the blocker");
    assert.deepEqual(blocker.unwatched_repos, ["acme/other"]);
    assert.doesNotMatch(blocker.message, /customer-portal-frontend/);
  });

  it("a short watched id is never treated as a prefix", () => {
    const h = health.buildSupabaseWorkspaceHealth(
      LINKED,
      [env("mac-00000000:acme/app")],
      1,
      NOW,
      { missions: [waiting("acme/app-two")] },
    );
    assert.equal(h.unclaimable_waiting, 1);
    assert.equal(h.work_claimable, false);
    const blocker = h.blocking_failures.find((b) => b.id === "worker_online_with_unclaimable_work");
    assert.ok(blocker);
    assert.deepEqual(blocker.unwatched_repos, ["acme/app-two"]);
  });

  it("a cut id does not cover a repo it is not a prefix of", () => {
    const h = health.buildSupabaseWorkspaceHealth(
      LINKED,
      [env(`mac-00000000:${CUT}`)],
      1,
      NOW,
      { missions: [waiting("acme-corporation/customer-portal-backend-services")] },
    );
    assert.equal(h.unclaimable_waiting, 1);
    assert.equal(h.work_claimable, false);
  });
});
