/**
 * A heartbeat is not a capability.
 *
 * REGRESSION SOURCE — production, 2026-08-26. A `morning watch` bound to
 * sessiontwin/sessiontwin heartbeated every 15s while three machine_queue
 * missions waited on sessiontwin/sessiontwin. The worker logged
 * "nothing here will ever match" on every poll; connection_health answered
 * worker_online: true, claude_code_connected: true, ready_for_cli: true.
 * The founder was told the company was connected while nothing could move.
 *
 * These tests fail if that combination is ever reported as healthy again.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const health = await import(
  pathToFileURL(join(ROOT, "functions/_shared/connection-health-edge.ts")).href
);

const NOW = Date.parse("2026-08-26T14:30:00.000Z");
const fresh = new Date(NOW - 20_000).toISOString();
const ancient = new Date(NOW - 60 * 60_000).toISOString();
const LINKED = { cli_token_hash: "h", cli_token_prefix: "stw_live" };

const watching = (repo, last_seen_at = fresh) => ({
  label: "Founders-MacBook-Air.local",
  machine_fingerprint: `Founders-MacBook-Air.local:${repo}`,
  last_seen_at,
  tools: ["claude-code"],
});

const waiting = (repo) => ({
  kind: "machine_queue",
  status: "running",
  repo,
  lease_holder: null,
  leased_at: null,
});

describe("machine queue is reported by capability, not liveness", () => {
  it("reads the watched repo out of the environment fingerprint", () => {
    assert.equal(
      health.repoFromFingerprint("Founders-MacBook-Air.local:sessiontwin/sessiontwin"),
      "sessiontwin/sessiontwin",
    );
    // Host segments carry dots; only the first colon separates.
    assert.equal(health.repoFromFingerprint("a.b.c:Owner/Repo.git"), "owner/repo");
    assert.equal(health.repoFromFingerprint("no-colon-here"), "");
    assert.equal(health.repoFromFingerprint(null), "");
  });

  it("THE 2026-08-26 BUG: online worker on the wrong repo is not healthy", () => {
    const h = health.buildSupabaseWorkspaceHealth(LINKED, [watching("sessiontwin/morning")], 2, NOW, {
      missions: [
        waiting("sessiontwin/sessiontwin"),
        waiting("sessiontwin/sessiontwin"),
        waiting("sessiontwin/sessiontwin-demo"),
      ],
    });

    // The heartbeat is real and must stay true — the lie was never that.
    assert.equal(h.worker_online, true);

    assert.equal(h.queue_waiting, 3);
    assert.equal(h.unclaimable_waiting, 3);
    assert.equal(h.work_waiting, true);
    assert.equal(h.work_claimable, false, "no online worker watches those repos");
    assert.deepEqual(h.watched_repos, ["sessiontwin/morning"]);

    const blocker = h.blocking_failures.find((b) => b.id === "worker_online_with_unclaimable_work");
    assert.ok(blocker, "an online worker that can claim nothing must raise a blocker");
    assert.match(blocker.message, /sessiontwin\/morning/);
    assert.match(blocker.message, /sessiontwin/);
    assert.match(blocker.message, /morning watch/);
  });

  it("a worker on the right repo clears the blocker", () => {
    const h = health.buildSupabaseWorkspaceHealth(
      LINKED,
      [watching("sessiontwin/sessiontwin"), watching("sessiontwin/sessiontwin")],
      2,
      NOW,
      { missions: [waiting("sessiontwin/sessiontwin")] },
    );
    assert.equal(h.unclaimable_waiting, 0);
    assert.equal(h.work_claimable, true);
    assert.deepEqual(h.blocking_failures, []);
  });

  it("a stale environment does not count as a watcher", () => {
    const h = health.buildSupabaseWorkspaceHealth(
      LINKED,
      [watching("sessiontwin/sessiontwin", ancient)],
      1,
      NOW,
      { missions: [waiting("sessiontwin/sessiontwin")] },
    );
    assert.equal(h.worker_online, false);
    assert.deepEqual(h.watched_repos, []);
    assert.equal(
      h.blocking_failures.find((b) => b.id === "worker_offline_with_work")?.queue_waiting,
      1,
    );
  });

  it("an expired lease is stranded work, not work in progress", () => {
    const h = health.buildSupabaseWorkspaceHealth(LINKED, [], 1, NOW, {
      missions: [{
        kind: "machine_queue",
        status: "running",
        repo: "sessiontwin/sessiontwin",
        lease_holder: "morning:dead-host",
        leased_at: new Date(NOW - 60 * 60_000).toISOString(),
      }],
    });
    assert.equal(h.stuck_leases, 1);
    assert.equal(h.queue_waiting, 0);
    assert.equal(h.work_waiting, true);
  });

  it("a live lease is neither waiting nor stranded", () => {
    const h = health.buildSupabaseWorkspaceHealth(LINKED, [watching("sessiontwin/sessiontwin")], 1, NOW, {
      missions: [{
        kind: "machine_queue",
        status: "running",
        repo: "sessiontwin/sessiontwin",
        lease_holder: "morning:live-host",
        leased_at: fresh,
      }],
    });
    assert.equal(h.queue_waiting, 0);
    assert.equal(h.stuck_leases, 0);
    assert.equal(h.work_waiting, false);
    assert.equal(h.work_claimable, true);
  });

  it("an unread queue is unknown, not empty", () => {
    const h = health.buildSupabaseWorkspaceHealth(LINKED, [watching("sessiontwin/sessiontwin")], 1, NOW, {
      missions: null,
    });
    assert.equal(h.queue_waiting, null);
    assert.equal(h.work_waiting, null);
    assert.equal(h.work_claimable, null, "a failed read must never be graded as healthy");
    assert.deepEqual(h.blocking_failures, [], "no blocker may be raised on a guess");
  });

  /* A scan or a fleet waits on the same machine as a machine_queue job — the
   * same `claim_mission_first` hands out all three kinds. Counting only
   * machine_queue told the owner who pressed Scan now with their Mac offline
   * that no work was waiting. */
  for (const kind of ["scan_queue", "fleet_queue"]) {
    it(`a queued ${kind} with the Mac offline is work waiting`, () => {
      const h = health.buildSupabaseWorkspaceHealth(LINKED, [], 1, NOW, {
        missions: [{ ...waiting("sessiontwin/sessiontwin"), kind }],
      });
      assert.equal(h.queue_waiting, 1, `work_waiting=${h.work_waiting} queue_waiting=${h.queue_waiting}`);
      assert.equal(h.work_waiting, true);
      assert.ok(
        h.blocking_failures.some((b) => b.id === "worker_offline_with_work"),
        `blocking=${JSON.stringify(h.blocking_failures.map((b) => b.id))}`,
      );
    });

    it(`a queued ${kind} on an unwatched repo is unclaimable`, () => {
      const h = health.buildSupabaseWorkspaceHealth(LINKED, [watching("sessiontwin/morning")], 1, NOW, {
        missions: [{ ...waiting("sessiontwin/sessiontwin"), kind }],
      });
      assert.equal(h.unclaimable_waiting, 1);
      assert.equal(h.work_claimable, false);
      assert.ok(h.blocking_failures.some((b) => b.id === "worker_online_with_unclaimable_work"));
    });
  }

  it("a mission of no queued kind is not queue work", () => {
    const h = health.buildSupabaseWorkspaceHealth(LINKED, [], 1, NOW, {
      missions: [{ ...waiting("sessiontwin/sessiontwin"), kind: "chat" }],
    });
    assert.equal(h.queue_waiting, 0);
    assert.equal(h.work_waiting, false);
  });

  it("an unlinked CLI outranks every queue question", () => {
    const h = health.buildSupabaseWorkspaceHealth({}, [], 0, NOW, {
      missions: [waiting("sessiontwin/sessiontwin")],
    });
    assert.deepEqual(h.blocking_failures.map((b) => b.id), ["cli_unlinked"]);
  });

  it("the connection_health handler feeds it fingerprints and missions", () => {
    const src = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
    const at = src.indexOf('action === "connection_health"');
    assert.ok(at > 0, "connection_health must exist");
    /* BOUNDED BY THE BLOCK, NOT BY A MAGIC NUMBER. This was `at + 1600`, and a
     * comment added inside the handler pushed `machine_fingerprint` past the
     * window — the suite went red against code that had just been made MORE
     * correct. A fixed-width slice grades whatever happens to fit. */
    const end = src.indexOf('if (action === "', at + 10);
    assert.ok(end > at, "HARNESS: could not find the end of the connection_health block");
    const block = src.slice(at, end);
    assert.match(block, /machine_fingerprint/, "watched repos are unknowable without it");
    assert.match(block, /from\("missions"\)/, "the queue must be read to be reported");
    assert.match(block, /healthMissionsErr \? null : /, "a failed mission read must pass null");
    /* And the reads that feed the same answer are checked too. Proven by
     * execution during the 2026-09-05 audit: with only `environments` and
     * `repositories` failing, this handler answered 200 ok:true with
     * worker_online:false and repos_registered:0 — seven measured-looking
     * facts from two reads that never happened. */
    assert.match(block, /error: envsErr/, "a failed environments read must not read as no worker");
    assert.match(block, /error: reposErr/, "a failed repositories read must not read as no repos");
    assert.match(block, /connection_health_unreadable/, "an unreadable health must refuse, not invent");
  });
});
