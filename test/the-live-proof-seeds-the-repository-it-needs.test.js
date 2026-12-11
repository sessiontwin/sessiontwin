/**
 * THE LIVE PROOF SEEDS THE REPOSITORY IT NEEDS.
 *
 * THE DEFECT (docs/open/DECISIONS-2026-09-06.md #5). `test/harness/live-super-
 * agent.js` — the only harness that drives a REAL `claude` session through
 * `morning` — had 13 failures cascading from one refusal:
 *
 *     {"type":"delegate","ok":false,"reason":"no_repo"}
 *
 * The product binds a delegation to the workspace's one active Repository row
 * and refuses before spending a run when there is none; the harness never
 * seeded one. So the refusal was STRUCTURAL: no live run could have passed no
 * matter what the worker did, and every token it spent proved nothing.
 *
 * WHAT THIS FILE PROVES, AGAINST THE FAKE PLANE ONLY. It runs the harness's
 * dry run — everything up to and including the delegate, no `claude`, no
 * tokens, no ~/.morning — and requires the delegate to succeed with the seeded
 * repository bound to the mission. Then it runs the UNSEEDED control and
 * requires the `no_repo` refusal back: the seeding is load-bearing in both
 * directions, or this file is decoration (rule 2). A third case proves the
 * control cannot be reached outside a dry run, so nobody spends tokens on a
 * run that was built to be refused.
 *
 * WHAT IT DOES NOT PROVE, deliberately: that a real `morning watch` claims and
 * completes the mission. The harness stays EXCLUDED from the gate for the
 * reasons that were always true — real tokens, a real `claude` process, a
 * borrowed `~/.morning/cloud.json` — and this file pins that the exclusion
 * still names all three.
 *
 * `deno` is required, not skipped around: a dry run that silently did not run
 * would be exactly the green-about-nothing this repository keeps finding.
 */
import { test, before } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageDir } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HARNESS = "test/harness/live-super-agent.js";
const read = (p) => readFileSync(join(ROOT, p), "utf8");

/**
 * The runner's own context must not leak into the harness. Under `node --test`
 * the environment carries NODE_TEST_CONTEXT, and the harness's scratch repo
 * runs `npm test` → `node --test`, which then behaves as a CHILD of this
 * runner and exits 0 on a failing test — measured: "the test really fails
 * before the agent touches it — exit 0". A precondition that cannot fail is
 * not a precondition, so the variable is dropped for the spawn.
 */
function harnessEnv(extraEnv = {}) {
  const env = { ...process.env, LIVE_SUPER_AGENT_DRY_RUN: "1", ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function dryRun(extraEnv = {}) {
  return spawnSync("deno", ["run", "-A", HARNESS], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 180_000,
    env: harnessEnv(extraEnv),
  });
}

describe("the live proof seeds the repository it needs", () => {
  before(() => {
    /* The build the harness imports (`base44/functions/<name>/entry.js` with their
     * generated shared/ copies) is what `npm test` and `test:ci` run
     * bin/prepare.js for. Missing here means the suite was started bare. */
    assert.ok(existsSync(join(ROOT, "base44/functions/workspace/shared")),
      "base44/functions/workspace/shared is missing — run `node bin/prepare.js` first (rule 8)");
    const deno = spawnSync("deno", ["--version"], { encoding: "utf8" });
    assert.equal(deno.status, 0, "deno is required: without it the dry run below cannot execute and this file proves nothing");
  });

  test("the dry run delegates: the seeded row binds, nothing is refused for no_repo", { timeout: 200_000 }, () => {
    const r = dryRun();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /✓ it delegated/);
    assert.match(r.stdout, /✓ not refused for no_repo/);
    assert.match(r.stdout, /✓ the mission names the repository morning will poll as — "origin\/rounding"/);
    assert.match(r.stdout, /DRY RUN OK/);
    assert.doesNotMatch(r.stdout, /"reason":"no_repo"/);
    /* And it really stopped before the worker: no borrowing, no claude. */
    assert.doesNotMatch(r.stdout, /borrowed|morning claims it|LIVE-PROVEN/);
  });

  test("the UNSEEDED control refuses with no_repo — the seeding is load-bearing", { timeout: 200_000 }, () => {
    const r = dryRun({ LIVE_SUPER_AGENT_DRY_RUN_UNSEEDED: "1" });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /✓ UNSEEDED control: the delegate refused with no_repo/);
    assert.match(r.stdout, /✓ UNSEEDED control: no mission was created for the objective/);
    assert.match(r.stdout, /CONTROL HELD/);
    assert.doesNotMatch(r.stdout, /✓ it delegated/);
  });

  test("the control cannot be reached outside a dry run", { timeout: 60_000 }, () => {
    const r = spawnSync("deno", ["run", "-A", HARNESS], {
      cwd: ROOT, encoding: "utf8", timeout: 60_000,
      env: harnessEnv({ LIVE_SUPER_AGENT_DRY_RUN: "", LIVE_SUPER_AGENT_DRY_RUN_UNSEEDED: "1" }),
    });
    assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /dry-run control only/);
  });
});

describe("the string seeded is the string morning polls with", () => {
  /* The harness seeds `origin/rounding` because morning's resolver reads the
   * last two path segments of `git remote get-url origin`. This checks that
   * claim against morning's OWN resolver on the same repo shape the harness
   * builds — when morning is checked out beside this repository, as the live
   * harness itself requires. */
  const MORNING_REPO = join(packageDir("morning", ROOT), "lib", "repo.js");
  const skip = existsSync(MORNING_REPO)
    ? false
    : `NOT_MEASURED — ${MORNING_REPO} is not in this checkout (packages/morning); the live harness needs it there too`;

  test("morning names a repo with a bare local origin as origin/<name>", { skip }, () => {
    const scratch = mkdtempSync(join(tmpdir(), "live-proof-shape-"));
    const originDir = join(scratch, "origin", "rounding.git");
    const git = (args, cwd = scratch) => spawnSync("git", args, { cwd, encoding: "utf8" });
    writeFileSync(join(scratch, "x"), "x\n");
    git(["init", "-q"]);
    git(["init", "-q", "--bare", originDir]);
    git(["remote", "add", "origin", originDir]);
    const r = spawnSync("node", [
      "--input-type=module", "-e",
      "const m = await import(process.argv[1]); console.log(m.resolveRepoIdentity(process.argv[2]));",
      `file://${MORNING_REPO}`, scratch,
    ], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "origin/rounding");
  });
});

describe("and it stays out of the gate, for the reasons that remain", () => {
  test("EXCLUDED still names tokens, a real claude process and the borrowed credential", () => {
    const guard = read("test/a-harness-nobody-runs-is-not-a-gate.test.js");
    const entry = /"live-super-agent\.js":\s*((?:"[^"]*"\s*\+?\s*)+)/.exec(guard);
    assert.ok(entry, "live-super-agent.js is no longer in EXCLUDED — it costs money and must not be in an unattended gate");
    const reason = entry[1];
    assert.match(reason, /real model tokens/);
    assert.match(reason, /`claude` process/);
    assert.match(reason, /cloud\.json/);
  });

  test("the harness header says what the dry run does and does not prove", () => {
    const src = read(HARNESS);
    assert.match(src, /seedRepository\(wsId, REPO_ID\)/, "the harness no longer seeds the repository row");
    assert.match(src, /LIVE_SUPER_AGENT_DRY_RUN=1/);
    assert.match(src, /NOT VERIFIED LIVE/);
    assert.match(src, /no_repo/);
  });
});
