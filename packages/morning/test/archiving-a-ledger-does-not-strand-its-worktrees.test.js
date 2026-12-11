/**
 * Archiving `.stwin` moves a fleet's git worktrees with it.
 *
 * `.stwin/fleet/worktrees/<stream>` is a REGISTERED git worktree, and git keeps
 * that registration under `.git/worktrees/` — not in the directory itself. So
 * `archiveTerminalLedger`, whose whole job is to stop one finished mission from
 * blocking the next, renamed the directory and left the registry pointing at a
 * path that no longer existed. The next fleet then died on
 *
 *   fatal: '…/.stwin/fleet/worktrees/alpha' is a missing but already
 *   registered worktree
 *
 * which is the same permanent lane-closure, one layer down.
 *
 * THE INGREDIENT THAT MAKES IT REPRODUCE, and the reason a first attempt at
 * this test was green in both directions: the next fleet RECREATES
 * `.stwin/fleet/worktrees/` before it calls `git worktree add`
 * (`ensureStreamWorktree`). Without that mkdir git tolerates the stale
 * registration and quietly re-registers; with it, git refuses. A test that
 * skips the mkdir proves nothing and says it proved something.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveTerminalLedger } from "../lib/run.js";

const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/**
 * Build a repo with a live fleet worktree inside `.stwin`, archive the ledger,
 * then have the "next fleet" try to claim the same path.
 * @param {{prune: boolean}} opts
 */
function nextFleetAfterArchive({ prune }) {
  const repo = mkdtempSync(join(tmpdir(), "stranded-worktree-"));
  dirs.push(repo);
  const g = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "t@test.invalid");
  g("config", "user.name", "T");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "README.md"), "seed\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");

  const wt = join(repo, ".stwin", "fleet", "worktrees", "alpha");
  mkdirSync(join(repo, ".stwin", "fleet", "worktrees"), { recursive: true });
  writeFileSync(join(repo, ".stwin", "events.jsonl"), "{}\n");
  g("worktree", "add", "-b", "fleet/fi_A/alpha", wt, "HEAD");

  archiveTerminalLedger(repo, { phase: "ABANDONED", id: "mi_X" }, {
    now: new Date(0),
    ...(prune ? {} : { prune: () => {} }),
  });

  // What `ensureStreamWorktree` does first, and what makes git refuse.
  mkdirSync(join(repo, ".stwin", "fleet", "worktrees"), { recursive: true });

  try {
    g("worktree", "add", "-b", "fleet/fi_B/alpha", wt, "HEAD");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.stderr || err.message) };
  }
}

test("after archiving, the next fleet can still check out its worktree", () => {
  const out = nextFleetAfterArchive({ prune: true });
  assert.equal(out.ok, true,
    `archiving stranded the worktree registration: ${out.error}`);
});

test("without the prune, the archive strands the registration and blocks the next fleet", () => {
  /* The mutation, kept as a test rather than as a comment: this is the exact
   * failure the prune exists to prevent, and if it ever stops reproducing the
   * guard above has stopped proving anything and should be re-derived. */
  const out = nextFleetAfterArchive({ prune: false });
  assert.equal(out.ok, false,
    "git tolerated the stale registration — this test no longer reproduces the "
    + "defect, so the prune above is unproven and must not be trusted");
});

// ─────────────────────────────────────────────────────────────────────────────
// The archive keeps the evidence. It does not keep `node_modules`.
//
// The rename moves `.stwin/` whole, so every archived stream carried a full
// `node_modules` with it. Measured on the founder's workspace 2026-08-21: 13
// archives holding 982 MB, of which 473 MB was `node_modules`, 506 MB
// working-tree source, and 3 MB the ledgers this function exists to preserve —
// on a synced-drive path, so half a gigabyte of reinstallable packages syncing.
//
// Only `node_modules` is dropped. The working tree stays, because after the
// prune an archived worktree can no longer answer `git status` at all, so
// nothing here can tell uncommitted work from an older base commit — and the
// premise of this whole function is that an abandoned ledger is somebody's
// unreviewed work.
// ─────────────────────────────────────────────────────────────────────────────
test("archiving reclaims node_modules and keeps everything else", () => {
  const repo = mkdtempSync(join(tmpdir(), "archive-reclaim-"));
  dirs.push(repo);

  const stream = join(repo, ".stwin", "fleet", "worktrees", "alpha");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(stream, "node_modules", "left-pad"), { recursive: true });
  writeFileSync(join(stream, "node_modules", "left-pad", "index.js"), "module.exports=1\n");
  writeFileSync(join(stream, "draft.js"), "// work nobody has reviewed yet\n");
  writeFileSync(join(repo, ".stwin", "events.jsonl"), '{"seq":1}\n');

  const out = archiveTerminalLedger(repo, { phase: "ABANDONED", id: "mi_R" }, {
    now: new Date(0),
    prune: () => {},
  });

  assert.equal(out.archived, true);
  assert.equal(out.modulesReclaimed, 1, "the stream's node_modules was not reclaimed");

  const archived = out.dest;
  assert.equal(existsSync(join(archived, "fleet", "worktrees", "alpha", "node_modules")), false,
    "node_modules survived the archive — it is reinstallable and must not be kept");
  assert.equal(existsSync(join(archived, "fleet", "worktrees", "alpha", "draft.js")), true,
    "unreviewed work was destroyed; only node_modules may be reclaimed");
  assert.equal(existsSync(join(archived, "events.jsonl")), true,
    "the ledger was destroyed — the one thing this archive exists to keep");
});

test("an archive with no worktrees is not an error", () => {
  const repo = mkdtempSync(join(tmpdir(), "archive-plain-"));
  dirs.push(repo);
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  writeFileSync(join(repo, ".stwin", "events.jsonl"), '{"seq":1}\n');

  const out = archiveTerminalLedger(repo, { phase: "COMPLETED", id: "mi_P" }, {
    now: new Date(0), prune: () => {},
  });
  assert.equal(out.archived, true);
  assert.equal(out.modulesReclaimed, 0);
  assert.equal(existsSync(join(out.dest, "events.jsonl")), true);
});

test("a failure to reclaim does not turn a successful archive into a failure", () => {
  const repo = mkdtempSync(join(tmpdir(), "archive-rmfail-"));
  dirs.push(repo);
  const stream = join(repo, ".stwin", "fleet", "worktrees", "alpha");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(stream, "node_modules"), { recursive: true });
  writeFileSync(join(repo, ".stwin", "events.jsonl"), '{"seq":1}\n');

  const out = archiveTerminalLedger(repo, { phase: "ABANDONED", id: "mi_F" }, {
    now: new Date(0),
    prune: () => {},
    remove: () => { throw new Error("EPERM, operation not permitted"); },
  });

  assert.equal(out.archived, true,
    "a failed reclaim must not lose the archive — the rename already succeeded");
  assert.equal(existsSync(join(out.dest, "events.jsonl")), true);
});
