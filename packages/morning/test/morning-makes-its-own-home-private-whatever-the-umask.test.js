/**
 * MORNING MAKES ITS OWN STATE DIRECTORIES PRIVATE, WHATEVER THE UMASK.
 *
 * Found 2026-11-16 by running the whole tree as an ordinary user whose umask is
 * 0002 (the Debian/Ubuntu per-user-group default). The repo lock, the watch
 * state and the management lease created `~/.morning`, `~/.morning/locks` and
 * `~/.morning/watch` with `mkdirSync({ recursive: true })` and no mode, so they
 * came out 0775 — writable by the user's group — until the first `morning link`
 * happened to chmod `~/.morning` to 0700. Everything morning keeps there
 * (claims, leases, heartbeats, the companion's log) was writable by another
 * account in between, and the credential store (SEC-30) rightly refuses a home
 * in that state.
 *
 * The observable: the mode bits of the directories morning itself created,
 * under umask 0002. Broken: 0775. Healthy: 0700.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, "..", "lib");

function mode(p) {
  return statSync(p).mode & 0o777;
}

/** Run `fn` with a fresh MORNING_HOME that does not exist yet, under umask 0002. */
async function underGroupUmask(fn) {
  const root = mkdtempSync(join(tmpdir(), "morning-umask-"));
  const home = join(root, "state", ".morning");
  const prevHome = process.env.MORNING_HOME;
  const prevMask = process.umask(0o002);
  process.env.MORNING_HOME = home;
  try {
    assert.equal(existsSync(home), false, "HARNESS: the morning home already exists, so nothing here creates it");
    await fn(home);
  } finally {
    process.umask(prevMask);
    if (prevHome === undefined) delete process.env.MORNING_HOME;
    else process.env.MORNING_HOME = prevHome;
  }
}

describe("morning makes its own state directories private, whatever the umask", () => {
  it("HARNESS: umask 0002 really makes a mode-less mkdir group-writable here", async () => {
    const { mkdirSync } = await import("node:fs");
    await underGroupUmask(async (home) => {
      mkdirSync(join(home, "probe"), { recursive: true });
      assert.equal(mode(join(home, "probe")), 0o775, "this host's umask does not apply, so the cases below would prove nothing");
    });
  });

  it("the repo lock creates ~/.morning and ~/.morning/locks 0700", async () => {
    const { acquireRepoLock, releaseRepoLock } = await import(join(LIB, "repo-lock.js"));
    const repo = mkdtempSync(join(tmpdir(), "morning-umask-repo-"));
    await underGroupUmask(async (home) => {
      const got = acquireRepoLock(repo);
      assert.ok(got, "HARNESS: acquireRepoLock returned nothing, so no directory was created by it");
      try {
        assert.equal(mode(home).toString(8), "700", "~/.morning was created group-writable");
        assert.equal(mode(join(home, "locks")).toString(8), "700", "~/.morning/locks was created group-writable");
      } finally {
        releaseRepoLock(repo);
      }
    });
  });

  it("the management lease creates ~/.morning/locks 0700", async () => {
    const { acquireManagementLease, releaseManagementLease } = await import(join(LIB, "watch.js"));
    await underGroupUmask(async (home) => {
      acquireManagementLease("ws-umask-probe");
      try {
        assert.equal(mode(home).toString(8), "700", "~/.morning was created group-writable");
        assert.equal(mode(join(home, "locks")).toString(8), "700", "~/.morning/locks was created group-writable");
      } finally {
        releaseManagementLease("ws-umask-probe");
      }
    });
  });

  it("every mkdir of a morning state directory in lib/ names mode 0o700", () => {
    const sites = [
      ["repo-lock.js", /mkdirSync\(repoLockDir\(\), \{ recursive: true, mode: 0o700 \}\)/g, 1],
      ["companion.js", /mkdirSync\(watchStateDir\(\), \{ recursive: true, mode: 0o700 \}\)/g, 3],
      ["watch.js", /mkdirSync\(watchStateDir\(\), \{ recursive: true, mode: 0o700 \}\)/g, 1],
    ];
    for (const [file, re, want] of sites) {
      const src = readFileSync(join(LIB, file), "utf8");
      assert.equal((src.match(re) || []).length, want, `${file}: a watch/lock state mkdir lost its 0o700`);
      const bare = src.match(/mkdirSync\((?:repoLockDir|watchStateDir)\(\), \{ recursive: true \}\)/g) || [];
      assert.deepEqual(bare, [], `${file}: a state mkdir with no mode`);
    }
  });
});
