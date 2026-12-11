/**
 * A COMPLETED leftover must not block the next claim. Distinguishing pair:
 * COMPLETED → rename. EXECUTING → leave it.
 *
 * And WHERE it is renamed to is part of the contract, not an implementation
 * detail: an archive left in the working tree is read by everything that walks
 * the working tree, which is how mission one's brief became a code-context line
 * on mission two's cloud row (see `archiveTerminalLedger`'s comment).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { archiveTerminalLedger, ledgerArchiveRoot } from "../lib/run.js";

test("COMPLETED leftover is archived; EXECUTING is not", () => {
  const moves = [];
  const completed = archiveTerminalLedger("/repo", { phase: "COMPLETED", id: "mi_X" }, {
    now: new Date("2026-08-14T06:22:53.000Z"),
    exists: () => true,
    archiveRoot: () => "/repo/.git/morning/archives",
    mkdir: () => {},
    listDir: () => [],
    rename: (src, dest) => { moves.push([src, dest]); },
  });
  assert.equal(completed.archived, true);
  assert.equal(completed.in_tree, false, "the archive must not be left in the working tree");
  assert.equal(completed.dest, "/repo/.git/morning/archives/completed-mi_X-20260814T062253Z");
  assert.deepEqual(moves[0], ["/repo/.stwin", completed.dest]);

  const live = archiveTerminalLedger("/repo", { phase: "EXECUTING", id: "mi_Y" }, {
    exists: () => true,
    archiveRoot: () => "/repo/.git/morning/archives",
    listDir: () => [],
    rename: () => { throw new Error("must not rename a live ledger"); },
  });
  assert.equal(live.archived, false);
  assert.equal(live.phase, "EXECUTING");
});

test("a repo with no git directory still archives — in the tree, and it says so", () => {
  /* The fallback exists because a leftover ledger blocking every later mission
   * is worse than an archive in the wrong place. It is reported rather than
   * silent, so nobody reads `archived: true` as "out of the tree". */
  const moves = [];
  const out = archiveTerminalLedger("/repo", { phase: "ABANDONED", id: "mi_Z" }, {
    now: new Date("2026-08-14T06:22:53.000Z"),
    exists: () => true,
    archiveRoot: () => null,
    listDir: () => [],
    rename: (src, dest) => { moves.push([src, dest]); },
  });
  assert.equal(out.archived, true);
  assert.equal(out.in_tree, true);
  assert.equal(out.dest, "/repo/.stwin.abandoned-mi_Z-20260814T062253Z");
  assert.deepEqual(moves[0], ["/repo/.stwin", out.dest]);
});

test("archives an older morning left in the working tree are swept out of it", () => {
  /* Without this, the fix only helps repos that have never run a mission: every
   * repo that already has `.stwin.completed-…` beside `.stwin` keeps bleeding
   * it into every later mission's code context. */
  const moves = [];
  const out = archiveTerminalLedger("/repo", { phase: "EXECUTING", id: "mi_L" }, {
    exists: () => true,
    archiveRoot: () => "/repo/.git/morning/archives",
    mkdir: () => {},
    listDir: () => [
      ".stwin",                                   // the LIVE ledger — never moved
      ".stwin-precedents.jsonl",                  // not an archive either
      ".stwin.completed-mi_OLD-20260101T000000Z",
      ".stwin.abandoned-mi_OLDER-20251231T000000Z",
      "src",
    ],
    rename: (src, dest) => { moves.push([src, dest]); },
  });
  // The sweep happens whatever the phase is: a live ledger still gets one
  // mission per call, and the stale archives bleed on every one of them.
  assert.equal(out.archived, false, "an EXECUTING ledger is still untouched");
  assert.equal(out.swept, 2);
  assert.deepEqual(moves, [
    ["/repo/.stwin.completed-mi_OLD-20260101T000000Z",
     "/repo/.git/morning/archives/completed-mi_OLD-20260101T000000Z"],
    ["/repo/.stwin.abandoned-mi_OLDER-20251231T000000Z",
     "/repo/.git/morning/archives/abandoned-mi_OLDER-20251231T000000Z"],
  ]);
});

test("ledgerArchiveRoot resolves a plain repo, a linked worktree, and neither", () => {
  assert.equal(
    ledgerArchiveRoot("/repo", { stat: () => ({ isDirectory: () => true }) }),
    "/repo/.git/morning/archives",
  );
  // A linked worktree's `.git` is a FILE naming the real git directory. Each
  // worktree keeps its own archives, which is what that path already means.
  assert.equal(
    ledgerArchiveRoot("/repo", {
      stat: () => ({ isDirectory: () => false }),
      readFile: () => "gitdir: /main/.git/worktrees/wt\n",
    }),
    "/main/.git/worktrees/wt/morning/archives",
  );
  assert.equal(
    ledgerArchiveRoot("/repo", { stat: () => { throw new Error("ENOENT"); } }),
    null,
    "no git directory — the caller must fall back rather than invent a path",
  );
});
