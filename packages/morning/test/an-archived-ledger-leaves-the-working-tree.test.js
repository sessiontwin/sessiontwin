/**
 * MEASURED 2026-08-22 — mission N-1's brief in mission N's evidence.
 *
 * `archiveTerminalLedger` used to rename a finished `.stwin/` to
 * `.stwin.<phase>-<id>-<ts>` and leave it in the WORKING TREE. Everything that
 * walks the working tree then walked it too:
 *
 *   · the code-graph indexer, which ranked mission one's `brief.md` as code
 *     context for mission two and pushed it to the cloud as a step —
 *       kind=note  GraphIndexed  "- MISSION mi_… — FIRST GOAL alpha —
 *                                 .stwin.completed-…/brief.md:L1  [6 links]"
 *   · `stwin report`, whose "REVIEW THESE N HUNKS" summary counted 31 hunks
 *     where 13 were the mission's
 *   · the participant itself, which greps the tree it was handed
 *
 * The fix moves the archive out of the tree entirely (`<git-dir>/morning/
 * archives`), which is why the assertions below are about the TREE and not
 * about `.gitignore`: an ignored directory is still there for everything that
 * does not read `.gitignore`, and `git clean -fdx` deletes it.
 *
 * The end-to-end proof — mission two's cloud row carrying nothing of mission
 * one's — is OV1 in test/overnight-recovery.test.js.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { archiveTerminalLedger } from "../lib/run.js";
import { ensureGraph, graphContext, _resetGraphifyCache } from "stwin/graph";

const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const OLD_GOAL = "FIRST GOAL alpha";
const BRIEF = `# MISSION mi_OLD — ${OLD_GOAL}\n\nYesterday's brief, kept as evidence.\n`;

/** A real git repo with a real source file, and a finished ledger in `.stwin`. */
function repoWithFinishedLedger(prefix) {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(repo);
  const g = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "t@test.invalid");
  g("config", "user.name", "T");
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "math.py"), "def divide(a, b):\n    return a / b\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  writeFileSync(join(repo, ".stwin", "events.jsonl"), '{"seq":1,"type":"MissionCreated"}\n');
  writeFileSync(join(repo, ".stwin", "brief.md"), BRIEF);
  return repo;
}

/** Entries in the WORKING TREE that are an archived ledger. */
function archivesInTree(repo) {
  return readdirSync(repo).filter((n) => n.startsWith(".stwin.") && n !== ".stwin");
}

/** What `stwin report` counts as a hunk to review: the tree's own dirt. */
function untracked(repo) {
  return execFileSync("git", ["status", "--porcelain", "--untracked-files=all"],
    { cwd: repo, encoding: "utf8" }).split("\n").filter(Boolean);
}

test("an archived ledger is not left in the working tree", () => {
  const repo = repoWithFinishedLedger("archive-out-of-tree-");
  const out = archiveTerminalLedger(repo, { phase: "COMPLETED", id: "mi_OLD" });

  assert.equal(out.archived, true);
  assert.equal(out.in_tree, false, "the archive was left in the working tree");
  assert.deepEqual(archivesInTree(repo), [], "nothing that walks the tree can reach it");
  assert.equal(untracked(repo).some((l) => l.includes(".stwin")), false,
    "the archive still shows up as hunks to review");

  // …and it is KEPT. Moving it out of the tree must not become deleting it.
  assert.equal(dirname(out.dest), join(repo, ".git", "morning", "archives"));
  assert.match(basename(out.dest), /^completed-mi_OLD-\d{8}T\d{6}Z$/);
  assert.equal(readFileSync(join(out.dest, "brief.md"), "utf8"), BRIEF,
    "yesterday's evidence was destroyed, not archived");
  assert.equal(existsSync(join(out.dest, "events.jsonl")), true);
});

test("an archive an older morning left in the tree is swept out of it", () => {
  const repo = repoWithFinishedLedger("archive-sweep-");
  // What every repo that has already run a mission looks like today.
  const legacy = join(repo, ".stwin.completed-mi_ANCIENT-20260101T000000Z");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, "brief.md"), BRIEF);

  const out = archiveTerminalLedger(repo, { phase: "COMPLETED", id: "mi_OLD" });

  assert.equal(out.swept, 1, "the older archive is still in the tree");
  assert.deepEqual(archivesInTree(repo), []);
  assert.equal(
    readFileSync(join(repo, ".git", "morning", "archives",
      "completed-mi_ANCIENT-20260101T000000Z", "brief.md"), "utf8"),
    BRIEF,
    "the sweep deleted the evidence instead of moving it",
  );
});

test("the code-graph indexer cannot reach an archived ledger", (t) => {
  /* THE DEFECT ITSELF, and its distinguishing pair.
   *
   * Measured on what the INDEXER produced, not only on what the brief showed:
   * stwin has a read-side filter of its own (`notArchivedMission`, stwin
   * 26a5172, not vendored here at the time of writing) that drops archive nodes
   * out of `graphContext`. That fixes the line the participant reads; it does
   * not stop the archive being walked, indexed, counted and written into
   * `graph.json`. Asserting on the graph's own nodes keeps this test honest
   * whichever stwin is vendored underneath it.
   *
   * The `before` half is not a formality: with no `graphify` on PATH the
   * built-in indexer skips dot-directories and reads no markdown, so it never
   * saw the archive either — and a test that cannot reproduce the bleed cannot
   * prove it was fixed. It says so rather than passing green. */
  const indexed = (repo) => {
    _resetGraphifyCache();
    assert.equal(ensureGraph(repo, {}).ok, true, "HARNESS: no graph was built at all");
    const nodes = JSON.parse(readFileSync(join(repo, "graphify-out", "graph.json"), "utf8")).nodes ?? [];
    return {
      files: nodes.map((n) => String(n.source_file ?? n.file ?? "")),
      context: (graphContext(repo, OLD_GOAL)?.lines ?? []).join("\n"),
    };
  };
  const fromArchive = (files) => files.filter((f) => f.includes(".stwin."));

  const before = repoWithFinishedLedger("graph-bleed-before-");
  mkdirSync(join(before, ".stwin.completed-mi_OLD-20260101T000000Z"), { recursive: true });
  writeFileSync(join(before, ".stwin.completed-mi_OLD-20260101T000000Z", "brief.md"), BRIEF);
  const bled = indexed(before);

  if (!fromArchive(bled.files).length) {
    t.skip("this machine's indexer does not read an in-tree archive either "
      + "(no `graphify` on PATH — the native indexer skips dot-dirs and markdown), "
      + "so the fix below cannot be distinguished from it here");
    return;
  }

  const after = repoWithFinishedLedger("graph-bleed-after-");
  const out = archiveTerminalLedger(after, { phase: "COMPLETED", id: "mi_OLD" });
  assert.equal(out.in_tree, false);
  const clean = indexed(after);

  assert.deepEqual(fromArchive(clean.files), [],
    "the archived ledger is still being indexed as this repo's source");
  assert.equal(clean.context.includes(OLD_GOAL), false,
    `the archived ledger is still code context for the next mission: ${clean.context}`);
});
