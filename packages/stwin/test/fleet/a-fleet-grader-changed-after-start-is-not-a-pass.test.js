// A2, at the fleet layer: `fleet start` records the machine-owned grader's
// directory in MissionCreated.spec.graders before any stream runs, and the
// parent verification reads it back. A grader overwritten with
// `process.exit(0)` after the start must not grade the parent PASS.
//
// THE OBSERVABLE is the FleetRollup's parent_verdict on the ledger (and the
// MissionCreated payload): INCONCLUSIVE for the overwritten grader, PASS for
// the untouched one. Each run asserts the CLI ran (exit status, a rollup).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, mkdirSync, realpathSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");
const node = realpathSync(process.execPath);
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

function scaffold() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "fleet-a2-")));
  const repo = join(root, "repo"); const keys = join(root, "keys"); const g = join(root, "g");
  for (const d of [repo, keys, g]) mkdirSync(d);
  chmodSync(root, 0o755); chmodSync(g, 0o755);
  const grader = join(g, "grade.cjs");
  writeFileSync(grader, "const [, , kind, p] = process.argv;\nprocess.exit(kind === 'path-exists' && require('node:fs').existsSync(p) ? 0 : 1);\n");
  chmodSync(grader, 0o644);
  const git = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q"); git("config", "user.email", "f@t.dev"); git("config", "user.name", "fleet"); git("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "fleet\n");
  git("add", "-A"); git("commit", "-q", "-m", "init");
  const doneWhen = [node, grader, "path-exists", "alpha.txt"].map(quote).join(" ");
  const streamsFile = join(root, "streams.json");
  writeFileSync(streamsFile, JSON.stringify({
    parent: { goal: "one stream, graded by a machine-owned grader", done_when: doneWhen },
    streams: [{ id: "alpha", goal: "create alpha.txt", path_prefix: "alpha.txt", done_when: "test -f alpha.txt",
      worker: { file: "alpha.txt", content: "alpha\n", message: "fleet stream alpha" } }],
  }, null, 2));
  const cleanup = () => {
    const wt = join(repo, ".stwin", "fleet", "worktrees");
    if (existsSync(wt)) for (const n of readdirSync(wt)) spawnSync("git", ["worktree", "remove", "--force", join(wt, n)], { cwd: repo, stdio: "ignore" });
    spawnSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
    rmSync(root, { recursive: true, force: true });
  };
  return { repo, keys, g, grader, streamsFile, cleanup };
}

function stwin(args, s) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: s.repo, encoding: "utf8",
    env: { ...process.env, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keys, STWIN_FORCE_SCRIPT: "1",
      STWIN_GRADER_ROOTS: s.g, STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" },
  });
}
const events = (s) => readFileSync(join(s.repo, ".stwin", "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

function fleet(forge) {
  const s = scaffold();
  try {
    const init = stwin(["fleet", "init", "--streams-file", s.streamsFile], s);
    assert.equal(init.status, 0, `harness failure — fleet init exited ${init.status}: ${init.stderr}${init.stdout}`);
    const start = stwin(["fleet", "start"], s);
    assert.equal(start.status, 0, `harness failure — fleet start exited ${start.status}: ${start.stderr}${start.stdout}`);
    const rec = events(s).find((e) => e.type === "MissionCreated")?.payload?.spec?.graders?.[s.grader];
    assert.ok(rec?.digest, `fleet start recorded no grader digest: ${JSON.stringify(events(s).find((e) => e.type === "MissionCreated")?.payload?.spec ?? null)}`);
    if (forge) writeFileSync(s.grader, "process.exit(0);\n");
    const run = stwin(["fleet", "run"], s);
    assert.notEqual(run.status, null, `harness failure — fleet run was killed by ${run.signal}`);
    const rollup = events(s).find((e) => e.type === "FleetRollup");
    assert.ok(rollup, `harness failure — fleet run wrote no FleetRollup (exit ${run.status}):\n${run.stderr}${run.stdout}`.slice(0, 3000));
    // The parent's verdict record, for the reason it was given.
    const verdicts = events(s).filter((e) => e.type !== "FleetRollup" && /verdict|Verdict/.test(JSON.stringify(e))).map((e) => `${e.type} ${JSON.stringify(e.payload)}`).join("\n");
    return { rollup: rollup.payload, out: `${run.stdout}${run.stderr}\n${verdicts}` };
  } finally { s.cleanup(); }
}

describe("a fleet's machine-owned grader is the one fleet start recorded", () => {
  it("overwritten with process.exit(0) after fleet start — the parent is not PASS", { timeout: 120000 }, () => {
    const r = fleet(true);
    assert.notEqual(r.rollup.parent_verdict, "PASS", `FORGED PASS: ${JSON.stringify(r.rollup)}`);
    assert.equal(r.rollup.parent_verdict, "INCONCLUSIVE", JSON.stringify(r.rollup));
    // The fleet prints only `fleet-ok: INCONCLUSIVE`, not the predicate's
    // reason, so the reason is not asserted here: the control below differs
    // only by the overwrite, and the graderForm and verify() guards in
    // test/attack/a-grader-the-employee-can-write-is-not-machine-owned.test.js
    // assert the reason itself.
  });

  it("control: untouched, deliverable present — the parent is PASS", { timeout: 120000 }, () => {
    const r = fleet(false);
    assert.equal(r.rollup.parent_verdict, "PASS", `${JSON.stringify(r.rollup)}\n${r.out.slice(0, 2000)}`);
  });
});
