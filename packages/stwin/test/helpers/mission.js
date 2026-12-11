// A mission that really did work.
//
// Not a test file — `test/*.test.js` does not match it.
//
// Several scaffolds needed a COMPLETED mission and reached one the cheap way:
// a contract of `{ "run": "true" }`, `stwin start`, `stwin complete`, zero
// participant turns. That is the defect `1-b`/`1-d` names — a contract already
// satisfied at second zero, completed by a mission in which nothing happened —
// and using it as a fixture meant the suite's own scaffolding depended on the
// behaviour under review. Those tests were not testing zero-turn completion;
// they were testing `resume` and double-`complete`, and they only needed *a*
// completed mission.
//
// This builds one honestly:
//
//   contract   `test -f done.txt`  — false at HEAD when the mission starts
//   work       an effect proposed, authorised, performed and resolved COMMITTED
//   commit     the work is committed, because verification runs on a clean
//              worktree at HEAD and not on the participant's workspace
//   complete   the contract is now true *because of the mission*
//
// Every downstream assertion about a settled mission keeps its meaning, and the
// fixture no longer asserts the thing the product is being fixed for.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "./spawn.js";
import { scrubbedStwinEnv } from "./env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** The file the contract is about. Absent at HEAD, present once work lands. */
export const MARKER = "done.txt";

const CONTRACT = {
  version: 1,
  constraints: [],
  invariants: [],
  // False when the mission starts, and only a real effect can make it true.
  outcomes: [{ id: "ok", run: `test -f ${MARKER}`, expect: { exit: 0 } }],
  independence: "required",
  maxRepairs: 3,
};

const POLICY = {
  defaults: { unclassified: "REQUIRE_APPROVAL" },
  rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
};

/**
 * A repository with a mission started and nothing done yet.
 *
 * Ambient `STWIN_*` is stripped rather than inherited: an inherited
 * `STWIN_REPO` reaches an `rm -rf` in the demo bootstrap (N5) and an inherited
 * `STWIN_KEY_HOME` mints into the operator's real key store (N6).
 *
 * @param {{prefix?: string, goal?: string}} [opts]
 */
export function startedMission({ prefix = "stwin-mission-", goal = "make done.txt exist" } = {}) {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  const keys = mkdtempSync(join(tmpdir(), prefix + "keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");

  writeFileSync(join(repo, "contract.json"), JSON.stringify(CONTRACT));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify(POLICY));
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys });

  const m = {
    repo, env, git: g,
    /** Run the CLI and let the caller inspect a failure. */
    cli: (...args) => ran("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args.join(" ")}`),
    /** Run the CLI and insist it succeeded. */
    must: (args, about = {}) => must("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env },
      { what: `stwin ${args.join(" ")}`, ...about }),
    events: () => (existsSync(join(repo, ".stwin", "events.jsonl"))
      ? readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
        .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : []),
    count: (type) => m.events().filter((e) => e.type === type).length,
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };

  m.must(["start", goal], { what: "stwin start" });
  return m;
}

/**
 * Do one real unit of work: propose an effect, perform it, commit it, resolve it.
 *
 * Returns the effect id. Asserts loudly on a harness failure rather than
 * leaving a mission that quietly did nothing — which is the exact confusion
 * this helper exists to remove.
 *
 * @param {ReturnType<typeof startedMission>} m
 * @param {{key?: string, path?: string, body?: string}} [opts]
 */
export function doWork(m, { key = "k1", path = MARKER, body = "done\n" } = {}) {
  const spec = {
    kind: "file.write",
    target: { path, expectContains: body.trim() },
    idempotencyKey: key,
  };
  const proposed = m.must(["effect", "propose", JSON.stringify(spec)], { what: "stwin effect propose" });

  let handle;
  try { handle = JSON.parse(proposed.stdout.trim().split("\n").pop()); }
  catch { assert.fail(`harness failure — effect propose printed no handle:\n${proposed.stdout}`); }
  assert.ok(handle.id && handle.capability,
    `harness failure — effect propose returned no capability: ${proposed.stdout}`);

  // Perform the effect, then commit it: verification runs on a clean worktree
  // at HEAD, so uncommitted work is invisible to the contract by design.
  writeFileSync(join(m.repo, path), body);
  m.git("add", "-A");
  m.git("commit", "-q", "-m", `work: ${path}`);

  const resolved = m.must(["effect", "resolve", handle.id, "--capability", handle.capability],
    { what: "stwin effect resolve" });
  assert.match(resolved.stdout, /COMMITTED/,
    `harness failure — the effect did not commit, so this mission did no work:\n${resolved.stdout}`);
  return handle.id;
}

/**
 * A mission that did real work and completed on it.
 *
 * @param {{prefix?: string, goal?: string}} [opts]
 */
export function completedMission(opts = {}) {
  const m = startedMission(opts);
  doWork(m);
  m.must(["complete"], { what: "stwin complete" });

  assert.equal(m.count("MissionCompleted"), 1,
    "harness failure — the fixture is supposed to be a completed mission");
  return m;
}
