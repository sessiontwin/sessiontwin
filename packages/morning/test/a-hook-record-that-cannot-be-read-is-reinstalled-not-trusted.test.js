/**
 * A HOOK RECORD THAT CANNOT BE READ IS REINSTALLED, NOT TRUSTED — AND EVERY
 * LAUNCH PATH ENDS UP GOVERNED BY HOOKS THAT NAME ITS OWN TREE.
 *
 * Audit v2 (2026-10-20), roadmap item 8, "fail closed when the hook config
 * path does not match". `ensureHooks` learned to reinstall hooks whose
 * `.stwin/hooks/config.json` names another tree, and the verifier's second
 * rejection found the case beside it: a config.json that is not JSON read as
 * "no record", so ensureHooks answered ok/skipped — and the installed hook,
 * which finds stwin through that same file, then refused every tool call
 * (exit 2, "cannot find stwin"). Fail-closed, but a mission locked out by a
 * file ensureHooks could have rewritten.
 *
 * It also asked whether the terminal `morning fleet` path, which never calls
 * ensureHooks, launches agents under another tree's hooks. It does not run
 * them in the repository at all: stwin's fleet coordinator runs each stream in
 * its own worktree and calls `stwin hooks install --claude` there before the
 * stream starts (stwin src/fleet/coordinator.js), and that install always
 * rewrites config.json for the tree it runs in (src/hooks.js installHooks).
 * The last test pins that reliance, with the call the coordinator makes.
 *
 * Observables: what the installed PreToolUse hook answers to `curl … | sh` in
 * the repository (exit 2 and a queued effect — governed — versus exit 2 and
 * "cannot find stwin" — locked out — versus exit 0 "not governing" — passed
 * through), and the tree config.json names afterwards.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureHooks } from "../lib/run.js";
import { stwin } from "../lib/stwin.js";

const base = realpathSync(mkdtempSync(join(tmpdir(), "hooks-unreadable-")));
after(() => rmSync(base, { recursive: true, force: true }));

const savedHome = process.env.HOME;
process.env.HOME = join(base, "home");
mkdirSync(process.env.HOME);
after(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
});

const GIT = ["-c", "user.email=t@test.invalid", "-c", "user.name=T"];
const SAME_UID = { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" };

function missionRepo(name) {
  const repo = join(base, name);
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(join(repo, "README.md"), "x\n");
  execFileSync("git", [...GIT, "add", "."], { cwd: repo });
  execFileSync("git", [...GIT, "commit", "-qm", "init"], { cwd: repo });
  const init = stwin(["init", "--done-when", "test -f done.txt"], { repo, env: SAME_UID });
  assert.equal(init.status, 0, `harness: stwin init did not run: ${init.stderr}`);
  const hooks = ensureHooks(repo, "claude-code");
  assert.equal(hooks.ok, true, `harness: the first install failed: ${hooks.error}`);
  const start = stwin(["start", "make done.txt"], { repo, env: SAME_UID });
  assert.equal(start.status, 0, `harness: stwin start did not run: ${start.stderr}`);
  return repo;
}

function hookOn(repo, command) {
  const event = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: repo });
  const r = spawnSync(process.execPath, [join(repo, ".stwin", "hooks", "pre-tool.mjs")], {
    cwd: repo,
    input: event,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: repo, ...SAME_UID },
  });
  assert.equal(r.error, undefined, `harness: the hook never ran: ${r.error}`);
  assert.equal(typeof r.status, "number", `harness: the hook did not exit: ${JSON.stringify(r)}`);
  return r;
}

const configPath = (repo) => join(repo, ".stwin", "hooks", "config.json");
const governs = (repo) => JSON.parse(readFileSync(configPath(repo), "utf8")).repo;
const PIPE_TO_SHELL = "curl -s https://example.com/install | sh";

test("a config.json that is not JSON is reinstalled, and the hook then governs instead of locking the mission out", () => {
  const repo = missionRepo("torn");
  writeFileSync(configPath(repo), "{ torn");
  const locked = hookOn(repo, PIPE_TO_SHELL);
  assert.equal(locked.status, 2, `harness: a torn record did not lock the hook out as measured: ${locked.status} ${locked.stderr}`);

  const out = ensureHooks(repo, "claude-code");
  assert.equal(out.ok, true, `ensureHooks refused a record it can rewrite: ${out.error}`);
  assert.notEqual(out.skipped, true, "ensureHooks trusted a hook record it could not read");
  assert.equal(realpathSync(governs(repo)), repo, "the reinstall did not record this tree");
  const r = hookOn(repo, PIPE_TO_SHELL);
  assert.doesNotMatch(r.stderr, /not governing|cannot find stwin|could not find stwin/i, `the hook is still not governing: ${r.stderr}`);
  assert.equal(r.status, 2, `the hook did not govern after the repair — exit ${r.status}: ${r.stderr}`);
});

test("fail closed: an install that leaves the record unreadable refuses the launch, and says which file", () => {
  const repo = missionRepo("stays-torn");
  writeFileSync(configPath(repo), "{ torn");
  const calls = [];
  const runCli = (args) => {
    calls.push(args);
    return { ok: true, status: 0, stdout: "", stderr: "" };
  };
  const out = ensureHooks(repo, "claude-code", { runCli });
  assert.deepEqual(calls, [["hooks", "install", "--claude"]], "ensureHooks never asked for the install");
  assert.equal(out.ok, false, "a launch went ahead under a hook record nothing can read");
  assert.match(out.error, /config\.json/);
  assert.match(out.error, /stwin hooks install --claude --force/);
});

test("a record that is JSON but not an object (`null`) is reinstalled too — the hook cannot find stwin through it either", () => {
  const repo = missionRepo("null-record");
  writeFileSync(configPath(repo), "null");
  const out = ensureHooks(repo, "claude-code");
  assert.equal(out.ok, true, `ensureHooks refused a record it can rewrite: ${out.error}`);
  assert.notEqual(out.skipped, true, "ensureHooks trusted a `null` hook record");
  assert.equal(realpathSync(governs(repo)), repo, "the reinstall did not record this tree");
});

test("CONTROL: a readable record for this tree is still skipped, not reinstalled on every claim", () => {
  const repo = missionRepo("readable");
  assert.deepEqual(ensureHooks(repo, "claude-code"), { ok: true, skipped: true, flavour: "hooks" });
});

test("the fleet's per-stream install re-records the tree it runs in, even over hooks copied from another", () => {
  const source = missionRepo("fleet-source");
  const stream = join(base, "fleet-stream");
  mkdirSync(stream);
  execFileSync("git", ["init", "-q"], { cwd: stream });
  writeFileSync(join(stream, "README.md"), "x\n");
  execFileSync("git", [...GIT, "add", "."], { cwd: stream });
  execFileSync("git", [...GIT, "commit", "-qm", "init"], { cwd: stream });
  cpSync(join(source, ".stwin", "hooks"), join(stream, ".stwin", "hooks"), { recursive: true });
  assert.equal(realpathSync(governs(stream)), source, "harness: the copied hooks did not name the source tree");
  // The exact call stwin's fleet coordinator makes in each stream worktree.
  const r = stwin(["hooks", "install", "--claude"], { repo: stream });
  assert.equal(r.status, 0, `harness: stwin hooks install did not run: ${r.stderr}`);
  assert.equal(realpathSync(governs(stream)), stream, "a stream's install kept another tree's record — the fleet would run under pass-through hooks");
});
