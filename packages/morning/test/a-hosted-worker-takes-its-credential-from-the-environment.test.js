/**
 * A HOSTED WORKER TAKES ITS CREDENTIAL FROM THE ENVIRONMENT — AND FROM NOWHERE ELSE.
 *
 * `morning watch --hosted` (or MORNING_HOSTED=1) is the worker on a box that
 * never sleeps: no founder Mac, no Keychain, no launchd, no companion. Its plane
 * credential is SESSIONTWIN_WORKER_TOKEN (stsa_… or stwin_…), its state lives in
 * MORNING_HOME, and it registers with the plane as a hosted machine.
 *
 * Every observable here is something a mistake would change:
 *   · the poll the fake plane RECEIVED carries machine_label "Hosted worker"
 *     and a machine_id, and a second process with the same MORNING_HOME sends
 *     the same id — a restart is the same machine;
 *   · no file under HOME, MORNING_HOME or the repo holds the token's bytes;
 *     hosted.json holds its prefix only;
 *   · a fake `security` and a fake `launchctl` on PATH record any call, and
 *     neither is ever called; no LaunchAgents or systemd directory appears;
 *   · four refusals exit 2 with a sentence that names what to set, never
 *     `morning connect`, and none of them reaches the plane;
 *   · two credential refusals stop the worker with 78 and latch the token's
 *     digest, so a restart with the same token stops at once without asking the
 *     plane, while a different token is accepted;
 *   · with no executor credential, a cli://claude-code mission is refused
 *     before `claim` — and the CONTROL arm, the same mission with
 *     ANTHROPIC_API_KEY set, does reach `claim`, so the refusal is the
 *     variable and not something else in the fixture. A RESUME (a restart
 *     holding a stored claim) is held to the same rule;
 *   · no child process the worker starts inherits SESSIONTWIN_WORKER_TOKEN —
 *     it is this worker's own /report bearer, and an agent that could read it
 *     could report on its own mission. Fake `git` and `claude` on PATH record
 *     whether they saw it; the control is that `claude` does see
 *     ANTHROPIC_API_KEY, so the observation channel works;
 *   · each of the two "never revoke in hosted mode" guards is pinned alone.
 *
 * Nothing real is touched: HOME and MORNING_HOME are temp dirs, the credential
 * store is the file store, the plane is a loopback server in this process, and
 * every spawned process is killed after a deadline.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MORNING = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "morning.js");
const WORKSPACE = "ws-hosted-fixture";
const SPAWN_DEADLINE_MS = 60_000;

const fakeToken = (kind) => `${kind}_${randomBytes(20).toString("hex")}`;
/** Accepted by the fake plane for every action. */
const ACCEPTED = fakeToken("stsa");
/** A second accepted token: proves a NEW token clears the latch. */
const ACCEPTED_2 = fakeToken("stwin");
/** Refused (401) for every action. */
const REFUSED = fakeToken("stsa");
/** Accepted for `status` (bootstrap), refused for everything else. */
const REFUSED_AFTER_BOOT = fakeToken("stsa");
/** The one mission id the fake plane grants on `claim` (a resume with no recorded executor). */
const GRANTED_RESUME = "m-hosted-resume-unrecorded";

let root;
let fakeBin;
let securityLog;
let launchctlLog;
/** One line per child the worker spawned through a recording fake: `<name> token=<0|1> key=<0|1>`. */
let childLog;
let repo;
let plane;
let apiBase;
/** Every request the fake plane received: { action, token, body }. */
const asked = [];
/** What `pending` lists, per test. */
let pendingMissions = [];

function tokenOf(req) {
  const h = String(req.headers.authorization || "");
  return h.startsWith("Bearer ") ? h.slice(7) : "";
}

function answer(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
  res.end(payload);
}

before(async () => {
  root = mkdtempSync(join(tmpdir(), "morning-hosted-"));
  fakeBin = join(root, "bin");
  mkdirSync(fakeBin);
  securityLog = join(root, "security.calls");
  launchctlLog = join(root, "launchctl.calls");
  childLog = join(root, "children.env");
  // Records whether the plane bearer (and, as the control, the executor key)
  // reached this child's environment. `+x` sees a variable set even to "".
  const sawEnv = (name) => `t=0; [ -n "\${SESSIONTWIN_WORKER_TOKEN+x}" ] && t=1; `
    + `k=0; [ -n "\${ANTHROPIC_API_KEY+x}" ] && k=1; echo "${name} token=$t key=$k" >> "${childLog}"\n`;
  const realGit = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  assert.ok(realGit && !realGit.startsWith(root), "harness: no real git on PATH");
  // Any call to these is the defect; the log is the observable.
  writeFileSync(join(fakeBin, "security"), `#!/bin/sh\necho "security $*" >> "${securityLog}"\nexit 44\n`);
  writeFileSync(join(fakeBin, "launchctl"), `#!/bin/sh\necho "launchctl $*" >> "${launchctlLog}"\nexit 1\n`);
  // A claude that starts, so doctor and the executor start probe pass and the
  // only thing between a mission and `claim` is the hosted executor rule.
  writeFileSync(
    join(fakeBin, "claude"),
    "#!/bin/sh\n"
      + sawEnv("claude")
      + "if [ \"$1\" = \"--version\" ]; then echo '2.0.0 (Claude Code)'; exit 0; fi\n"
      + "if [ \"$1\" = \"auth\" ]; then echo '{\"loggedIn\":true,\"authMethod\":\"api_key\"}'; exit 0; fi\n"
      + "exit 0\n",
  );
  // The worker's git (repo identity, status) goes through this recorder to the real one.
  writeFileSync(join(fakeBin, "git"), `#!/bin/sh\n${sawEnv("git")}exec "${realGit}" "$@"\n`);
  for (const f of ["security", "launchctl", "claude", "git"]) chmodSync(join(fakeBin, f), 0o755);

  repo = join(root, "repo");
  mkdirSync(repo);
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" });
    assert.equal(r.status, 0, `harness: git ${a.join(" ")} failed: ${r.stderr}`);
  };
  g("init", "-q");
  g("config", "user.email", "hosted@example.invalid");
  g("config", "user.name", "Hosted Fixture");
  g("remote", "add", "origin", "https://github.com/example-org/hosted-fixture.git");
  writeFileSync(join(repo, "README.md"), "fixture\n");
  g("add", "-A");
  g("commit", "-q", "-m", "fixture");

  plane = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* recorded as empty */ }
      const token = tokenOf(req);
      const action = String(body.action || req.url || "unknown");
      asked.push({ action, token, body, url: req.url });
      const refuse = token === REFUSED || (token === REFUSED_AFTER_BOOT && action !== "status")
        || ![ACCEPTED, ACCEPTED_2, REFUSED_AFTER_BOOT].includes(token);
      if (refuse) return answer(res, 401, { error: "Unauthorized — service-account token rejected" });
      if (action === "status") {
        return answer(res, 200, { ok: true, workspace_id: WORKSPACE, plan: "free", linked: true, platform: "supabase" });
      }
      if (action === "pending") {
        return answer(res, 200, { ok: true, count: pendingMissions.length, missions: pendingMissions });
      }
      if (action === "claim" && body.mission_id === GRANTED_RESUME) {
        // A resume the plane honours: the mission, its executor, the same lease.
        return answer(res, 200, {
          ok: true,
          mission_id: GRANTED_RESUME,
          goal: "fix the fixture",
          executor: "cli://claude-code",
          claim_token: "ct-granted-fixture",
          already_claimed: true,
        });
      }
      if (action === "claim") return answer(res, 200, { ok: true, empty: true });
      return answer(res, 200, { ok: true });
    });
  });
  await new Promise((r) => plane.listen(0, "127.0.0.1", r));
  apiBase = `http://127.0.0.1:${plane.address().port}/functions/v1`;
});

after(async () => {
  plane?.closeAllConnections?.();
  await new Promise((r) => (plane ? plane.close(r) : r()));
  if (root) rmSync(root, { recursive: true, force: true });
});

/** A fresh HOME and MORNING_HOME, both under the one temp root `after` removes. */
function freshHomes(name) {
  const base = join(root, `${name}-${randomBytes(3).toString("hex")}`);
  const home = join(base, "home");
  const mh = join(base, "morning-home");
  mkdirSync(home, { recursive: true });
  mkdirSync(mh, { recursive: true, mode: 0o700 });
  return { home, mh };
}

function childEnv({ home, mh }, { token, extra = {} } = {}) {
  const env = {
    HOME: home,
    MORNING_HOME: mh,
    PATH: `${fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    USER: process.env.USER || "",
    TMPDIR: process.env.TMPDIR || "/tmp",
    MORNING_CREDENTIAL_STORE: "file",
    MORNING_API_BASE: apiBase,
    MORNING_CLOUD_TIMEOUT_MS: "5000",
    MORNING_HOSTED_RETRY_MS: "50",
    MORNING_PLAN: "0",
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    ...(token ? { SESSIONTWIN_WORKER_TOKEN: token } : {}),
    ...extra,
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  return env;
}

/** Spawn morning ASYNC (the fake plane lives in this process) with a hard deadline. */
function morning(args, env, deadlineMs = SPAWN_DEADLINE_MS) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MORNING, ...args], { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), deadlineMs);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr, out: `${stdout}\n${stderr}` });
    });
  });
}

function asksSince(mark) {
  return asked.slice(mark);
}

function allFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...allFiles(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

const digest16 = (t) => createHash("sha256").update(t).digest("hex").slice(0, 16);

const homesA = { value: null };

test("watch --once --hosted polls the plane as a 'Hosted worker' with a machine id, from the environment alone", async () => {
  homesA.value = freshHomes("a");
  const mark = asked.length;
  const r = await morning(["watch", "--once", "--hosted", "--repo", repo, "--interval", "1"], childEnv(homesA.value, { token: ACCEPTED }));
  assert.equal(r.status, 0, `exit ${r.status}/${r.signal}\n${r.out}`);
  assert.match(r.out, /hosted worker — no companion, no launchd/);

  const mine = asksSince(mark);
  const status = mine.find((a) => a.action === "status");
  assert.ok(status, `the worker never bootstrapped with report status: ${JSON.stringify(mine.map((a) => a.action))}`);
  assert.equal(status.token, ACCEPTED, "bootstrap did not carry the env token as its bearer");
  assert.equal(status.body.workspace_id, undefined, "bootstrap sent a workspace_id it cannot know yet");

  const pending = mine.filter((a) => a.action === "pending");
  assert.equal(pending.length, 1, `expected one pending poll, saw ${pending.length}`);
  assert.equal(pending[0].body.machine_label, "Hosted worker");
  assert.match(String(pending[0].body.machine_id), /^[a-z]+-[a-f0-9]{8}:/, "pending carried no machine_id");
  assert.equal(pending[0].body.workspace_id, WORKSPACE, "pending did not use the bootstrapped workspace");
  homesA.machineId = pending[0].body.machine_id;

  const recPath = join(homesA.value.mh, "hosted.json");
  assert.ok(existsSync(recPath), "hosted.json was not written in MORNING_HOME");
  assert.equal(statSync(recPath).mode & 0o777, 0o600, "hosted.json is not 0600");
  const rec = JSON.parse(readFileSync(recPath, "utf8"));
  assert.equal(rec.workspace_id, WORKSPACE);
  assert.equal(rec.api_base, apiBase);
  assert.equal(rec.token_prefix, ACCEPTED.slice(0, 12));
  assert.ok(!Number.isNaN(Date.parse(rec.bootstrapped_at)), "bootstrapped_at is not a timestamp");
  assert.ok(!existsSync(join(homesA.value.mh, "cloud.json")), "a hosted worker wrote a Mac link (cloud.json)");
});

test("a second process with the same MORNING_HOME is the same machine — and MORNING_MACHINE_LABEL names it", async () => {
  assert.ok(homesA.machineId, "harness: the first test did not record a machine id");
  const mark = asked.length;
  const r = await morning(
    ["watch", "--once", "--repo", repo, "--interval", "1"],
    // MORNING_HOSTED=1 means the same thing as --hosted.
    childEnv(homesA.value, { token: ACCEPTED, extra: { MORNING_HOSTED: "1", MORNING_MACHINE_LABEL: "Rack box 7" } }),
  );
  assert.equal(r.status, 0, r.out);
  const pending = asksSince(mark).filter((a) => a.action === "pending");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].body.machine_id, homesA.machineId, "a restart minted a new machine identity");
  assert.equal(pending[0].body.machine_label, "Rack box 7");
});

test("no file anywhere holds the token; no Keychain, launchd or systemd was touched", () => {
  const { home, mh } = homesA.value;
  for (const f of [...allFiles(home), ...allFiles(mh), ...allFiles(repo)]) {
    const bytes = readFileSync(f, "latin1");
    assert.ok(!bytes.includes(ACCEPTED.slice(12)), `${f} holds the token's secret part`);
  }
  const rec = readFileSync(join(mh, "hosted.json"), "utf8");
  assert.ok(rec.includes(ACCEPTED.slice(0, 12)), "hosted.json does not even hold the prefix (harness)");
  assert.ok(!existsSync(securityLog), `security was called: ${existsSync(securityLog) ? readFileSync(securityLog, "utf8") : ""}`);
  assert.ok(!existsSync(launchctlLog), `launchctl was called: ${existsSync(launchctlLog) ? readFileSync(launchctlLog, "utf8") : ""}`);
  assert.ok(!existsSync(join(home, "Library", "LaunchAgents")), "a LaunchAgents directory appeared under HOME");
  assert.ok(!existsSync(join(home, ".config", "systemd")), "a systemd directory appeared under HOME");
});

test("the four refusals exit 2, each naming what to set — never `morning connect`, never the plane", async () => {
  const cases = [
    {
      name: "no token",
      args: ["watch", "--once", "--hosted", "--repo", repo],
      env: (h) => childEnv(h, {}),
      sentence: /SESSIONTWIN_WORKER_TOKEN/,
    },
    {
      name: "a token that is neither stsa_ nor stwin_",
      args: ["watch", "--once", "--hosted", "--repo", repo],
      env: (h) => childEnv(h, { token: "sk-not-a-plane-token-0000000000" }),
      sentence: /SESSIONTWIN_WORKER_TOKEN[^\n]*(stsa_|stwin_)/,
      secret: "sk-not-a-plane-token-0000000000",
    },
    {
      name: "keychain forced",
      args: ["watch", "--once", "--hosted", "--repo", repo],
      env: (h) => childEnv(h, { token: ACCEPTED, extra: { MORNING_CREDENTIAL_STORE: "keychain" } }),
      sentence: /MORNING_CREDENTIAL_STORE/,
    },
    {
      name: "a MORNING_HOME holding a Mac link",
      args: ["watch", "--once", "--hosted", "--repo", repo],
      env: (h) => {
        writeFileSync(join(h.mh, "cloud.json"), `${JSON.stringify({
          workspace_id: "ws-founders-mac",
          token_prefix: "stwin_abcdef…",
          credential_store: "keychain",
        })}\n`, { mode: 0o600 });
        return childEnv(h, { token: ACCEPTED });
      },
      sentence: /MORNING_HOME[\s\S]*fresh/,
      after: (h) => {
        const kept = JSON.parse(readFileSync(join(h.mh, "cloud.json"), "utf8"));
        assert.equal(kept.workspace_id, "ws-founders-mac", "the Mac link was overwritten");
        assert.ok(!existsSync(join(h.mh, "hosted.json")), "a hosted record was written beside a Mac link");
      },
    },
    {
      name: "watch install --hosted",
      args: ["watch", "install", "--hosted", "--repo", repo],
      env: (h) => childEnv(h, { token: ACCEPTED }),
      sentence: /supervised by its host/,
      after: (h) => {
        assert.ok(!existsSync(join(h.home, "Library", "LaunchAgents")), "install wrote a LaunchAgent");
        assert.ok(!existsSync(join(h.home, ".config", "systemd")), "install wrote a systemd unit");
      },
    },
  ];
  for (const c of cases) {
    const h = freshHomes("refuse");
    const mark = asked.length;
    const r = await morning(c.args, c.env(h));
    assert.equal(r.status, 2, `${c.name}: exit ${r.status}/${r.signal}\n${r.out}`);
    assert.match(r.out, c.sentence, `${c.name}: the refusal does not name what to set\n${r.out}`);
    assert.doesNotMatch(r.out, /morning connect/, `${c.name}: a hosted refusal sent them to \`morning connect\``);
    if (c.secret) assert.ok(!r.out.includes(c.secret), `${c.name}: the refusal printed the token`);
    assert.deepEqual(asksSince(mark).map((a) => a.action), [], `${c.name}: a refused start still called the plane`);
    c.after?.(h);
  }
  assert.ok(!existsSync(securityLog), "a refusal reached `security`");
  assert.ok(!existsSync(launchctlLog), "a refusal reached `launchctl`");
});

test("two credential refusals stop the worker with 78 and latch the token; a restart stops at once; a new token is accepted", async () => {
  const h = freshHomes("latch");
  let mark = asked.length;
  const first = await morning(["watch", "--once", "--hosted", "--repo", repo], childEnv(h, { token: REFUSED }));
  assert.equal(first.status, 78, `exit ${first.status}/${first.signal}\n${first.out}`);
  assert.match(first.out, /hosted worker token was refused/);
  assert.match(first.out, /Settings/);
  assert.equal(asksSince(mark).filter((a) => a.token === REFUSED).length, 2, "78 before the refusal was confirmed twice");
  assert.ok(!first.out.includes(REFUSED), "the refusal printed the token");
  const rec = JSON.parse(readFileSync(join(h.mh, "hosted.json"), "utf8"));
  assert.equal(rec.refused_digest, digest16(REFUSED), "refused_digest is not the token's sha256 prefix");
  assert.ok(!Number.isNaN(Date.parse(rec.refused_at)), "refused_at missing");
  assert.ok(!JSON.stringify(rec).includes(REFUSED.slice(12)), "hosted.json holds the refused token");

  mark = asked.length;
  const restart = await morning(["watch", "--once", "--hosted", "--repo", repo], childEnv(h, { token: REFUSED }));
  assert.equal(restart.status, 78, restart.out);
  assert.deepEqual(asksSince(mark).map((a) => a.action), [], "a latched token still asked the plane");

  mark = asked.length;
  const fresh = await morning(["watch", "--once", "--hosted", "--repo", repo], childEnv(h, { token: ACCEPTED_2 }));
  assert.equal(fresh.status, 0, fresh.out);
  assert.equal(asksSince(mark).filter((a) => a.action === "pending").length, 1, "the new token never polled");
  const cleared = JSON.parse(readFileSync(join(h.mh, "hosted.json"), "utf8"));
  assert.equal(cleared.refused_digest, undefined, "a new token did not clear the latch");
  assert.ok(!existsSync(securityLog), "the refusal path reached `security`");
});

test("a refusal confirmed mid-shift (by the poll, not the bootstrap) also stops with 78 and never revokes anything", async () => {
  const h = freshHomes("midshift");
  const mark = asked.length;
  const r = await morning(["watch", "--hosted", "--repo", repo, "--interval", "1"], childEnv(h, { token: REFUSED_AFTER_BOOT }), 45_000);
  assert.equal(r.status, 78, `exit ${r.status}/${r.signal}\n${r.out}`);
  assert.match(r.out, /hosted worker token was refused/);
  const mine = asksSince(mark).filter((a) => a.token === REFUSED_AFTER_BOOT);
  assert.ok(mine.some((a) => a.action === "status"), "never bootstrapped");
  assert.ok(mine.filter((a) => a.action !== "status").length >= 2, "78 before a second refusal");
  const rec = JSON.parse(readFileSync(join(h.mh, "hosted.json"), "utf8"));
  assert.equal(rec.refused_digest, digest16(REFUSED_AFTER_BOOT));
  assert.ok(!existsSync(join(h.mh, "cloud.json")), "the refusal path wrote a cloud.json (revokeLocalCredential ran)");
  assert.ok(!readdirSync(h.mh).some((f) => f.startsWith("cli.token")), "the refusal path wrote a token slot");
});

test("non-demo hosted mode refuses a cli://claude-code mission before `claim` when no executor credential is set", async () => {
  const h = freshHomes("executor");
  pendingMissions = [{ mission_id: "m-hosted-exec-1", executor: "cli://claude-code", goal: "fix the fixture", repo: "example-org/hosted-fixture" }];
  try {
    let mark = asked.length;
    const r = await morning(["watch", "--once", "--hosted", "--repo", repo], childEnv(h, { token: ACCEPTED }));
    const mine = asksSince(mark).map((a) => a.action);
    assert.ok(mine.includes("pending"), `the refusal came before the queue was read: ${JSON.stringify(mine)}\n${r.out}`);
    assert.ok(!mine.includes("claim"), `claim was called with no executor credential: ${JSON.stringify(mine)}`);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /ANTHROPIC_API_KEY/);
    assert.match(r.out, /CLAUDE_CODE_OAUTH_TOKEN/);

    // CONTROL: the same mission with a (fake) key reaches claim — the refusal is the variable.
    const fakeKey = `sk-ant-fake-${randomBytes(8).toString("hex")}`;
    mark = asked.length;
    const ok = await morning(
      ["watch", "--once", "--hosted", "--repo", repo],
      childEnv(h, { token: ACCEPTED, extra: { ANTHROPIC_API_KEY: fakeKey } }),
    );
    assert.ok(asksSince(mark).some((a) => a.action === "claim"), `the control arm never reached claim\n${ok.out}`);
    assert.ok(!ok.out.includes(fakeKey), "the executor key was printed");
  } finally {
    pendingMissions = [];
  }
});

test("doctor --hosted names the plane credential by prefix and the executor credential by name only", async () => {
  const h = freshHomes("doctor");
  const fakeKey = `sk-ant-fake-${randomBytes(8).toString("hex")}`;
  const absent = await morning(["doctor", "--hosted", "--repo", repo], childEnv(h, { token: ACCEPTED }));
  assert.match(absent.out, /Plane credential/);
  assert.ok(absent.out.includes(ACCEPTED.slice(0, 12)), "the prefix is not shown");
  assert.ok(!absent.out.includes(ACCEPTED.slice(12)), "doctor printed the token");
  assert.match(absent.out, /Hosted bootstrap[^\n]*ws-hosted-fixture/);
  assert.match(absent.out, /Executor credential[^\n]*ANTHROPIC_API_KEY[^\n]*CLAUDE_CODE_OAUTH_TOKEN/);
  assert.match(absent.out, /Participant isolation/);
  assert.match(absent.out, /Execution tools/);

  const present = await morning(
    ["doctor", "--hosted", "--repo", repo],
    childEnv(h, { token: ACCEPTED, extra: { ANTHROPIC_API_KEY: fakeKey } }),
  );
  assert.match(present.out, /Executor credential[^\n]*ANTHROPIC_API_KEY present/);
  assert.ok(!present.out.includes(fakeKey), "doctor printed the executor key");
  assert.ok(!existsSync(securityLog), "doctor --hosted reached `security`");
});

/** Run an ESM snippet in a child with `env` (async: the fake plane lives here), killed at a deadline. */
function nodeSnippet(code, env, deadlineMs = SPAWN_DEADLINE_MS) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), deadlineMs);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr, out: `${stdout}\n${stderr}` });
    });
  });
}

const LIB = join(dirname(MORNING), "..", "lib");
const libUrl = (f) => JSON.stringify(pathToFileURL(join(LIB, f)).href);

function childLines() {
  return existsSync(childLog) ? readFileSync(childLog, "utf8").split("\n").filter(Boolean) : [];
}

test("no child process a hosted worker starts inherits SESSIONTWIN_WORKER_TOKEN (the executor key still reaches the executor)", async () => {
  const h = freshHomes("children");
  const fakeKey = `sk-ant-fake-${randomBytes(8).toString("hex")}`;
  // A claude-code mission with a key set: the worker runs git (repo identity)
  // and the executor start probe (`claude`) before it reaches `claim`.
  pendingMissions = [{ mission_id: "m-hosted-children-1", executor: "cli://claude-code", goal: "fix the fixture", repo: "example-org/hosted-fixture" }];
  const before = childLines().length;
  try {
    const r = await morning(
      ["watch", "--once", "--hosted", "--repo", repo],
      childEnv(h, { token: ACCEPTED, extra: { ANTHROPIC_API_KEY: fakeKey } }),
    );
    assert.equal(r.signal, null, r.out);
  } finally {
    pendingMissions = [];
  }
  const mine = childLines().slice(before);
  const git = mine.filter((l) => l.startsWith("git "));
  const claude = mine.filter((l) => l.startsWith("claude "));
  assert.ok(git.length > 0, `harness: the worker never ran git through the recorder: ${JSON.stringify(mine)}`);
  assert.ok(claude.length > 0, `harness: the worker never ran the executor probe: ${JSON.stringify(mine)}`);
  // CONTROL: the executor key DOES reach the executor — the channel observes env.
  assert.ok(claude.every((l) => l.includes("key=1")), `the executor did not receive ANTHROPIC_API_KEY: ${JSON.stringify(claude)}`);
  const leaked = mine.filter((l) => l.includes("token=1"));
  assert.deepEqual(leaked, [], "a child of the hosted worker inherited the plane bearer SESSIONTWIN_WORKER_TOKEN");
});

test("the participant's and `claude -p`'s environments never carry the held plane bearer — and the worker still has it", async () => {
  const h = freshHomes("participant-env");
  const code = `
    import { holdHostedToken, hostedToken, hostedTokenDigest } from ${libUrl("hosted.js")};
    import { stwinChildEnv } from ${libUrl("stwin.js")};
    import { claudePrintEnv } from ${libUrl("claude-print.js")};
    import { scrubParticipantEnv } from ${JSON.stringify(import.meta.resolve("stwin/participant-isolate"))};
    holdHostedToken(process.env);
    const name = "SESSIONTWIN_WORKER_TOKEN";
    console.log(JSON.stringify({
      processEnv: name in process.env,
      stwinChild: name in stwinChildEnv(${JSON.stringify(repo)}),
      participant: name in scrubParticipantEnv(stwinChildEnv(${JSON.stringify(repo)})),
      claudePrint: name in claudePrintEnv(process.env),
      held: hostedTokenDigest(hostedToken()),
    }));
  `;
  const r = await nodeSnippet(code, childEnv(h, { token: ACCEPTED, extra: { MORNING_HOSTED: "1" } }));
  assert.equal(r.status, 0, r.out);
  const seen = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.equal(seen.held, digest16(ACCEPTED), "the worker lost its own plane credential");
  assert.deepEqual(
    { processEnv: seen.processEnv, stwinChild: seen.stwinChild, participant: seen.participant, claudePrint: seen.claudePrint },
    { processEnv: false, stwinChild: false, participant: false, claudePrint: false },
    "the plane bearer reaches a child environment",
  );
});

test("a RESUME is held to the executor rule: a restart with no executor credential does not re-claim the cli://claude-code mission it held", async () => {
  const h = freshHomes("resume");
  const env = childEnv(h, { token: ACCEPTED });
  // Seed the claim a previous run of this worker stored (this MORNING_HOME, this repo).
  const seed = await nodeSnippet(`
    import { cloudStatePath } from ${libUrl("run.js")};
    import { mkdirSync, writeFileSync } from "node:fs";
    import { dirname } from "node:path";
    const p = cloudStatePath(${JSON.stringify(repo)});
    mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
    writeFileSync(p, JSON.stringify({
      mission_id: "m-hosted-resume-1", goal: "fix the fixture", claim_token: "ct-resume-fixture",
      claimed: true, closed: false, executor: "cli://claude-code", claimed_at: new Date().toISOString(),
    }), { mode: 0o600 });
  `, env);
  assert.equal(seed.status, 0, seed.out);

  let mark = asked.length;
  const r = await morning(["watch", "--once", "--hosted", "--repo", repo], env);
  const mine = asksSince(mark);
  assert.ok(mine.some((a) => a.action === "status"), `never bootstrapped: ${JSON.stringify(mine.map((a) => a.action))}\n${r.out}`);
  assert.ok(!mine.some((a) => a.action === "claim"), `a resume re-claimed with no executor credential: ${JSON.stringify(mine.map((a) => a.action))}`);
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /ANTHROPIC_API_KEY/);
  assert.match(r.out, /CLAUDE_CODE_OAUTH_TOKEN/);

  // A stored claim with NO recorded executor cannot be judged before the
  // re-claim; the plane names cli://claude-code, and the claim is handed back
  // at once — `release`, and nothing after it.
  const seed2 = await nodeSnippet(`
    import { cloudStatePath } from ${libUrl("run.js")};
    import { writeFileSync } from "node:fs";
    writeFileSync(cloudStatePath(${JSON.stringify(repo)}), JSON.stringify({
      mission_id: ${JSON.stringify(GRANTED_RESUME)}, goal: "fix the fixture", claim_token: "ct-granted-fixture",
      claimed: true, closed: false, claimed_at: new Date().toISOString(),
    }), { mode: 0o600 });
  `, env);
  assert.equal(seed2.status, 0, seed2.out);
  mark = asked.length;
  const unrecorded = await morning(["watch", "--once", "--hosted", "--repo", repo], env);
  const unrecordedAsks = asksSince(mark);
  const after = unrecordedAsks.map((a) => a.action);
  assert.ok(after.includes("claim"), `harness: the unrecorded resume never re-claimed: ${JSON.stringify(after)}\n${unrecorded.out}`);
  assert.ok(after.includes("release"), `a claimed cli://claude-code mission with no executor credential was not handed back: ${JSON.stringify(after)}\n${unrecorded.out}`);
  const onMissionAfterRelease = unrecordedAsks.slice(after.indexOf("release") + 1)
    .filter((a) => a.body?.mission_id === GRANTED_RESUME).map((a) => a.action);
  assert.deepEqual(onMissionAfterRelease, [], `the worker went on with the mission after the release: ${JSON.stringify(after)}`);
  assert.match(unrecorded.out, /ANTHROPIC_API_KEY[\s\S]*CLAUDE_CODE_OAUTH_TOKEN/);

  // Back to the recorded-executor claim for the control arm.
  const seed3 = await nodeSnippet(`
    import { cloudStatePath } from ${libUrl("run.js")};
    import { writeFileSync } from "node:fs";
    writeFileSync(cloudStatePath(${JSON.stringify(repo)}), JSON.stringify({
      mission_id: "m-hosted-resume-1", goal: "fix the fixture", claim_token: "ct-resume-fixture",
      claimed: true, closed: false, executor: "cli://claude-code", claimed_at: new Date().toISOString(),
    }), { mode: 0o600 });
  `, env);
  assert.equal(seed3.status, 0, seed3.out);

  // CONTROL: the same stored claim with a key set IS resumed — the claim names the seeded mission.
  mark = asked.length;
  const ok = await morning(
    ["watch", "--once", "--hosted", "--repo", repo],
    { ...env, ANTHROPIC_API_KEY: `sk-ant-fake-${randomBytes(8).toString("hex")}` },
  );
  const claims = asksSince(mark).filter((a) => a.action === "claim");
  assert.ok(claims.some((a) => a.body.mission_id === "m-hosted-resume-1"), `the control arm never resumed the seeded claim\n${ok.out}`);
});

test("guard pinned alone: revokeLocalCredential in hosted mode leaves cloud.json and every stored token exactly as they were", async () => {
  const h = freshHomes("revoke-guard");
  const code = `
    import { saveCloudConfig, revokeLocalCredential } from ${libUrl("cloud.js")};
    import { readFileSync, readdirSync, statSync } from "node:fs";
    import { join } from "node:path";
    const home = process.env.MORNING_HOME;
    const snap = () => {
      const out = {};
      const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p); else out[p.slice(home.length)] = readFileSync(p, "utf8");
      } };
      walk(home);
      return out;
    };
    saveCloudConfig({ token: "stwin_" + "ab".repeat(20), workspace_id: "ws-somebodys-mac", api_base: "http://127.0.0.1:9" });
    const before = snap();
    process.env.MORNING_HOSTED = "1";
    revokeLocalCredential("http_401");
    console.log(JSON.stringify({ before, after: snap() }));
  `;
  const env = childEnv(h, {});
  const r = await nodeSnippet(code, env);
  assert.equal(r.status, 0, r.out);
  const { before, after } = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.ok(Object.keys(before).some((k) => k.includes("cloud.json")), `harness: no cloud.json was written: ${Object.keys(before)}`);
  assert.ok(Object.keys(before).length >= 2, `harness: no token slot was written: ${Object.keys(before)}`);
  assert.deepEqual(after, before, "revokeLocalCredential changed local credential state in hosted mode");
  assert.ok(!existsSync(securityLog), "the revoke guard test reached `security`");
});

test("guard pinned alone: cloudPost itself answers a confirmed hosted refusal with exit 78, not a revocation", async () => {
  const h = freshHomes("cloudpost-guard");
  const code = `
    import { holdHostedToken, hostedBootstrap } from ${libUrl("hosted.js")};
    import { cloudPending } from ${libUrl("cloud.js")};
    holdHostedToken(process.env);
    const boot = await hostedBootstrap();
    const pick = (r) => ({ ok: r.ok, reason: r.reason ?? null, exit: r.exit ?? null });
    const first = pick(await cloudPending({ machineId: "m-guard" }));
    const second = pick(await cloudPending({ machineId: "m-guard" }));
    console.log(JSON.stringify({ boot: boot.ok, first, second }));
  `;
  const r = await nodeSnippet(code, childEnv(h, { token: REFUSED_AFTER_BOOT, extra: { MORNING_HOSTED: "1" } }));
  assert.equal(r.status, 0, r.out);
  const seen = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.equal(seen.boot, true, `harness: bootstrap failed\n${r.out}`);
  assert.equal(seen.first.reason, "auth_unconfirmed", "one 401 was treated as confirmed");
  assert.deepEqual(seen.second, { ok: false, reason: "hosted_token_refused", exit: 78 },
    "a confirmed hosted refusal did not come back from cloudPost as exit 78");
});
