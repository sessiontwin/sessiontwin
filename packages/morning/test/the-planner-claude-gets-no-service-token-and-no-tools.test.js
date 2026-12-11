/**
 * An idle `morning watch` runs the objective planner: it reads an objective
 * statement off the plane and hands it, as a prompt, to the founder's own
 * `claude -p`. `applyMorningServiceEnv` has already loaded the stsa_ service
 * token (workspace:read + mission:enqueue) into that same env. Before
 * lib/claude-print.js, the child got the token, Claude Code's default tools,
 * and the directory `morning watch` was started in — an ungoverned agent,
 * prompted with plane text, holding a credential that can enqueue missions.
 *
 * The same spawn shape lived in runExtractor (session-learnings) and
 * runNarrator (brief-narrative). All three are driven here against a fake
 * `claude` first on PATH that records argv, env, cwd (and its contents) and
 * stdin. No real claude, no network, no real HOME or ~/.morning.
 *
 * What this proves: what morning PASSES to the binary. What the real CLI does
 * with those flags is not observed here (no live prompt is sent) — UNVERIFIED
 * beyond `claude --help`.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PARTICIPANT_FORBIDDEN_ENV } from "stwin/participant-isolate";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING_ROOT = realpathSync(join(HERE, ".."));

const FAKE_SERVICE_TOKEN = "stsa_fake_for_the_planner_test_0123456789";
const STATEMENT = "Make the login page show the error message the server returned";

/* Read MORNING_ONLY_ENV out of lib/stwin.js rather than restating it, so a key
 * added there without being stripped by claude-print fails this file. */
function morningOnlyEnv() {
  const src = readFileSync(join(MORNING_ROOT, "lib", "stwin.js"), "utf8");
  const m = src.match(/const MORNING_ONLY_ENV = Object\.freeze\(\[([^\]]*)\]\)/);
  assert.ok(m, "lib/stwin.js no longer declares MORNING_ONLY_ENV in the shape this test reads");
  const keys = [...m[1].matchAll(/"([A-Z0-9_]+)"/g)].map((x) => x[1]);
  assert.ok(keys.length > 0, "MORNING_ONLY_ENV read as empty — the reader is broken, not the list");
  return keys;
}

let root;
let home;
let mhome;
let fakeBin;
let records;
const saved = {};

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "morning-claude-print-test-")));
  home = join(root, "home");
  mhome = join(root, "morning-home");
  fakeBin = join(root, "bin");
  records = join(root, "records.jsonl");
  mkdirSync(home, { recursive: true });
  mkdirSync(mhome, { recursive: true, mode: 0o700 });
  mkdirSync(fakeBin, { recursive: true });

  for (const k of ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE", "SESSIONTWIN_SERVICE_TOKEN"]) saved[k] = process.env[k];
  process.env.HOME = home;
  process.env.MORNING_HOME = mhome;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  delete process.env.SESSIONTWIN_SERVICE_TOKEN;

  // The recorder's paths are baked in: the env is the thing under test, so
  // nothing it needs may travel through it.
  const recorder = join(root, "record.mjs");
  writeFileSync(
    recorder,
    `import { appendFileSync, readdirSync, readFileSync } from "node:fs";
let stdin = "";
try { stdin = readFileSync(0, "utf8"); } catch {}
const cwd = process.cwd();
appendFileSync(${JSON.stringify(records)}, JSON.stringify({
  argv: process.argv.slice(2), env: process.env, cwd, entries: readdirSync(cwd), stdin,
}) + "\\n");
process.stdout.write("no plan here\\n");
`,
  );
  const claude = join(fakeBin, "claude");
  writeFileSync(claude, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(recorder)} "$@"\n`);
  chmodSync(claude, 0o755);
});

after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

function takeRecords() {
  if (!existsSync(records)) return [];
  const rows = readFileSync(records, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  rmSync(records, { force: true });
  return rows;
}

/** The env `morning watch` has on an idle cycle: service env applied, plus other credentials. */
function watchEnv() {
  writeFileSync(
    join(mhome, "sessiontwin-service.env"),
    `SESSIONTWIN_SERVICE_TOKEN=${FAKE_SERVICE_TOKEN}\nSESSIONTWIN_WORKSPACE_ID=ws-fake\n`,
    { mode: 0o600 },
  );
  const env = {
    PATH: `${fakeBin}:${process.env.PATH || ""}`,
    HOME: home,
    MORNING_HOME: mhome,
    MORNING_CREDENTIAL_STORE: "file",
  };
  return env;
}

function withEveryForbiddenKey(env) {
  const planted = {};
  for (const key of [...PARTICIPANT_FORBIDDEN_ENV, ...morningOnlyEnv()]) {
    if (key === "SESSIONTWIN_SERVICE_TOKEN") continue; // filled by applyMorningServiceEnv
    planted[key] = `fake-${key.toLowerCase()}`;
  }
  return { ...env, ...planted };
}

function assertSandboxed(rec, { prompt }) {
  // ENV — the service token, under its name or any other.
  assert.equal(rec.env.SESSIONTWIN_SERVICE_TOKEN, undefined, "the stsa_ service token reached the claude child");
  for (const [k, v] of Object.entries(rec.env)) {
    assert.ok(!String(v).includes(FAKE_SERVICE_TOKEN), `the service token reached the claude child under ${k}`);
  }
  for (const key of [...PARTICIPANT_FORBIDDEN_ENV, ...morningOnlyEnv()]) {
    assert.equal(rec.env[key], undefined, `${key} reached the claude child`);
  }

  // FLAGS — print mode, no tools, no bypass, no MCP servers.
  const argv = rec.argv;
  assert.equal(argv[0], "-p", `argv: ${JSON.stringify(argv)}`);
  const ti = argv.indexOf("--tools");
  assert.ok(ti >= 0, `no --tools flag: ${JSON.stringify(argv)}`);
  assert.equal(argv[ti + 1], "", `--tools must be "" (no tools): ${JSON.stringify(argv)}`);
  const pi = argv.indexOf("--permission-mode");
  assert.ok(pi >= 0, `no --permission-mode flag: ${JSON.stringify(argv)}`);
  assert.ok(
    !["bypassPermissions", "acceptEdits", "auto", undefined].includes(argv[pi + 1]),
    `--permission-mode ${argv[pi + 1]} is not a non-bypass mode`,
  );
  assert.ok(argv.includes("--strict-mcp-config"), `no --strict-mcp-config: ${JSON.stringify(argv)}`);
  for (const bad of [
    "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions",
    "--allowedTools", "--allowed-tools", "--add-dir", "--mcp-config",
  ]) {
    assert.ok(!argv.includes(bad), `${bad} in argv: ${JSON.stringify(argv)}`);
  }
  assert.ok(!argv.some((a) => a.includes(prompt.slice(0, 40))), "the prompt travelled in argv, not stdin");
  assert.equal(rec.stdin, prompt);

  // CWD — not the repository, not this process's cwd, empty, and gone after.
  const cwd = rec.cwd;
  assert.notEqual(cwd, process.cwd());
  assert.notEqual(cwd, realpathSync(process.cwd()));
  assert.ok(!(cwd + sep).startsWith(MORNING_ROOT + sep), `claude ran inside the morning repo: ${cwd}`);
  assert.ok(!(realpathSync(process.cwd()) + sep).startsWith(cwd + sep), `claude ran in an ancestor of the cwd: ${cwd}`);
  assert.deepEqual(rec.entries, [], `claude's cwd was not empty: ${JSON.stringify(rec.entries)}`);
  assert.equal(existsSync(cwd), false, `claude's temp cwd was left behind: ${cwd}`);
}

test("an idle planTick's claude gets no service token, no tools, and an empty throwaway cwd", async () => {
  const { applyMorningServiceEnv } = await import("../lib/watch.js");
  const { planTick } = await import("../lib/plan-tick.js");
  takeRecords();

  const env = withEveryForbiddenKey(watchEnv());
  const filled = applyMorningServiceEnv(env, { home });
  // Precondition, or the test passes vacuously: the token IS in the watch env.
  assert.equal(filled.applied, true, `service env not applied: ${JSON.stringify(filled)}`);
  assert.equal(env.SESSIONTWIN_SERVICE_TOKEN, FAKE_SERVICE_TOKEN);

  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.action);
    const data = body.action === "objectives_to_plan"
      ? { objectives: [{ id: "obj-fake-1", statement: STATEMENT }] }
      : { approval_id: "appr-fake", steps: 1 };
    return { ok: true, status: 200, json: async () => data };
  };

  const r = await planTick({
    idle: true,
    env,
    credential: { token: "cli-fake", workspaceId: "ws-fake", url: "https://plane.invalid/workspace" },
    fetchImpl,
    journalPath: join(root, "plans.json"),
    nowMs: Date.now(),
  });
  assert.equal(r.ran, true, JSON.stringify(r));
  assert.deepEqual(calls[0], "objectives_to_plan");

  const recs = takeRecords();
  assert.equal(recs.length, 1, `expected one claude spawn from the planner, got ${recs.length}: ${JSON.stringify(r)}`);
  assert.ok(recs[0].stdin.includes(STATEMENT), "the planner prompt did not carry the plane's statement");
  assertSandboxed(recs[0], { prompt: recs[0].stdin });

  // morning's own clock still needs the token: the caller's env is not mutated.
  assert.equal(env.SESSIONTWIN_SERVICE_TOKEN, FAKE_SERVICE_TOKEN);
});

test("runExtractor's claude gets no service token, no tools, and an empty throwaway cwd", async () => {
  const { applyMorningServiceEnv } = await import("../lib/watch.js");
  const { runExtractor } = await import("../lib/session-learnings.js");
  takeRecords();

  const env = withEveryForbiddenKey(watchEnv());
  applyMorningServiceEnv(env, { home });
  assert.equal(env.SESSIONTWIN_SERVICE_TOKEN, FAKE_SERVICE_TOKEN);

  const prompt = "Extract learnings from this session text: the build failed twice before the cache was cleared.";
  const r = runExtractor(prompt, { env, timeoutMs: 20_000 });
  assert.equal(r.ok, true, JSON.stringify(r));

  const recs = takeRecords();
  assert.equal(recs.length, 1);
  assertSandboxed(recs[0], { prompt });
});

test("runNarrator's claude gets no service token, no tools, and an empty throwaway cwd", async () => {
  const { applyMorningServiceEnv } = await import("../lib/watch.js");
  const { runNarrator } = await import("../lib/brief-narrative.js");
  takeRecords();

  const env = withEveryForbiddenKey(watchEnv());
  applyMorningServiceEnv(env, { home });
  assert.equal(env.SESSIONTWIN_SERVICE_TOKEN, FAKE_SERVICE_TOKEN);

  const prompt = "Write two sentences about last night: one mission PASS, one UNKNOWN.";
  const r = runNarrator(prompt, { env, timeoutMs: 20_000 });
  assert.equal(r.ok, true, JSON.stringify(r));

  const recs = takeRecords();
  assert.equal(recs.length, 1);
  assertSandboxed(recs[0], { prompt });
});
