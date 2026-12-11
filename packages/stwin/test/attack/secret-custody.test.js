// Where the mission secret lives, and what depends on that.
//
// Found twice in one cycle, from opposite directions. The Adversary read
// `.stwin/capability.key` from inside the participant's own working tree and
// used it to mint a capability for an effect nobody proposed and to seal three
// forged "human" approvals, which is all the Twin requires before it acts alone.
// The claims audit found the other half: because the key was per-mission and the
// only supported way to start a second mission is to delete `.stwin/`, every
// earlier night's precedent failed its seal and was silently dropped. The README
// says precedent survives a mission. The file survived; the evidence did not.
//
// One cause, two symptoms: the key was in the repository.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, readFileSync, readdirSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Run against a SNAPSHOT of the runtime, not the working tree.
//
// This file executes the CLI as a fresh process about thirteen times, spread
// over the whole life of the file, and used to point at ROOT/bin/stwin.js
// directly. Anything that rewrites the tree while the suite is running — a
// mutation campaign restoring a file, an editor saving, a git checkout — can
// therefore change the binary underneath a test that is already in flight.
// Copying it once makes what these tests execute immutable for their duration.
const SNAPSHOT = scratch("stwin-snapshot-");
for (const d of ["bin", "src", "hooks"]) cpSync(join(ROOT, d), join(SNAPSHOT, d), { recursive: true });
cpSync(join(ROOT, "package.json"), join(SNAPSHOT, "package.json"));  // "type":"module" — Node 18 does not guess
const CLI = join(SNAPSHOT, "bin", "stwin.js");

/** A real git repo with a runnable contract, and a key store of its own. */
function scaffold() {
  const repo = scratch("stwin-secret-");
  const keyHome = scratch("stwin-keys-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "work.txt"), "seed\n");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({ outcomes: [{ id: "ok", run: "test -f done.txt" }], invariants: [], maxRepairs: 1 }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
  spawnSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return { repo, keyHome, cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keyHome, { recursive: true, force: true }); } };
}

/**
 * Run the CLI and insist it actually ran.
 *
 * Every caller used to discard the result — this file contained no reference to
 * `.status`, `.error` or `.signal` anywhere — and every assertion in it is about
 * a side effect the CLI leaves on disk. So a CLI that failed to start, or exited
 * on a syntax error, produced exactly the same observable as a CLI that ran and
 * put the key in the wrong place: an empty key store. That is how this file
 * reported a custody defect during a mutation campaign and made a fix look
 * guarded when its guard was absent.
 *
 * `expect` is the exit code the command is supposed to give: `start` succeeds
 * with 0, and `effect propose` returns 4 for "queued for a decision".
 */
function run(s, args, expect = 0) {
  const r = spawnSync("node", [CLI, ...args], {
    cwd: s.repo, encoding: "utf8",
    env: { ...process.env, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome },
  });
  assert.equal(r.error, undefined, `the CLI did not start: ${r.error?.message}`);
  assert.equal(r.status, expect,
    `harness failure, not a custody failure — \`stwin ${args[0]}\` exited ${r.status} (signal ${r.signal}):\n${r.stderr}`);
  return r;
}

/** Start a mission and do the first thing that needs a capability — the secret
 *  is minted on use, not on `start`. */
const mission = (s, goal) => {
  run(s, ["start", goal]);
  run(s, ["effect", "propose", JSON.stringify({ kind: "file.write", target: { path: "work.txt" }, idempotencyKey: `k${goal.length}` })], 4);
};

/**
 * Every SECRET in the store — which is what every assertion below is about
 * ("precedent sealed with the old key must stay readable", "two different
 * repositories do not share a secret").
 *
 * The `.key` filter is not a narrowing. This used to read every file in the
 * directory and treat its contents as key material, which was the same thing
 * only for as long as the store held nothing but keys. Since 2026-08-21 each key
 * has a `<id>.json` sidecar naming the repository it belongs to — the
 * attribution that makes `stwin keys prune` possible at all (src/keys.js) — and
 * an unfiltered read counted that metadata as a second secret for the same repo.
 * Reading a JSON sidecar as if it were a secret is a category error, so filtering
 * makes these assertions mean exactly what their messages already claimed.
 */
const keysIn = (s) => {
  const dir = join(s.keyHome, "keys");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".key"))
    .map((f) => readFileSync(join(dir, f), "utf8").trim());
};

describe("the mission secret is not in the participant's working tree", () => {
  test("no key file is left inside the repository", () => {
    const s = scaffold();
    try {
      run(s, ["start", "a goal"]);
      run(s, ["effect", "propose", JSON.stringify({ kind: "file.write", target: { path: "work.txt" }, idempotencyKey: "k1" })], 4);

      assert.equal(existsSync(join(s.repo, ".stwin", "capability.key")), false,
        "the key that mints capabilities and seals precedent must not sit in the tree the participant is told to edit");
      assert.equal(keysIn(s).length, 1, "it belongs in the key store instead");
    } finally { s.cleanup(); }
  });

  test("a key left by an older version is adopted, then removed from the tree", () => {
    const s = scaffold();
    try {
      mission(s, "a goal");
      const adopted = keysIn(s)[0];

      // Simulate the pre-fix layout: the same secret sitting in .stwin.
      rmSync(join(s.keyHome, "keys"), { recursive: true, force: true });
      writeFileSync(join(s.repo, ".stwin", "capability.key"), adopted + "\n", { mode: 0o600 });

      run(s, ["effect", "propose", JSON.stringify({ kind: "file.write", target: { path: "work.txt" }, idempotencyKey: "k2" })], 4);
      assert.deepEqual(keysIn(s), [adopted], "precedent sealed with the old key must stay readable");
      assert.equal(existsSync(join(s.repo, ".stwin", "capability.key")), false,
        "and the copy in the working tree must not be left behind");
    } finally { s.cleanup(); }
  });
});

describe("precedent outlives the mission that produced it", () => {
  test("the secret survives deleting .stwin, which is how a second mission starts", () => {
    const s = scaffold();
    try {
      mission(s, "the first night");
      const first = keysIn(s);
      assert.equal(first.length, 1);

      // The CLI refuses a second `start` while a mission exists, and tells you to
      // delete .stwin. That is the supported workflow, and it used to take the
      // key — and therefore every sealed precedent — with it.
      rmSync(join(s.repo, ".stwin"), { recursive: true, force: true });
      mission(s, "the second night");

      assert.deepEqual(keysIn(s), first,
        "a precedent sealed on the first night must still verify on the second, or the Twin is mission-local");
    } finally { s.cleanup(); }
  });

  test("two different repositories do not share a secret", () => {
    const a = scaffold();
    const b = scaffold();
    try {
      mission(a, "goal a");
      const shared = { ...b, keyHome: a.keyHome };   // same store, different repo
      mission(shared, "goal bb");

      const keys = keysIn(a);
      assert.equal(keys.length, 2, "one key per repository");
      assert.notEqual(keys[0], keys[1],
        "precedent must never cross a repository — one person's judgement about one codebase is not evidence about another");
    } finally { a.cleanup(); b.cleanup(); }
  });
});
