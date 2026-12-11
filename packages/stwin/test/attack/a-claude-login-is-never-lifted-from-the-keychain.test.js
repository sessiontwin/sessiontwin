// A CLAUDE LOGIN IS NEVER LIFTED FROM THE KEYCHAIN.
//
// Legal audit 2026-11-13, finding L-01 (Critical). `src/inject-claude-oauth.js`
// ran `security find-generic-password -l "Claude Code-credentials" -w`, parsed
// the operator's Claude.ai access AND refresh token out of it, and put both into
// the environment of a participant running as another OS user. Anthropic's
// Claude Code legal page (fetched 2026-11-13): "developers may not collect,
// store, or intermediate Claude.ai credentials or session tokens — sign-in to a
// Claude account must complete through Anthropic's own flow."
//
// What this file pins, at the two layers the defect lived at (rule 6):
//
//   SOURCE  no file the supervisor is made of (src/, bin/, hooks/) names the
//           Claude Code keychain item, `claudeAiOauth`, or asks `security` for a
//           generic password. Old code: src/inject-claude-oauth.js matches → red.
//
//   LAUNCH  through the real `launch()`:
//     a. CLAUDE_CODE_OAUTH_REFRESH_TOKEN never reaches the child, even when the
//        operator's own environment carries one. Old code passed it through
//        (and on macOS minted one from the keychain) → red.
//     b. no way to authenticate → launch() THROWS code CLAUDE_AUTH naming the
//        three ways out. Old code launched with a stderr warning → red.
//     c. an API key the operator provided is KEPT (L-17). Old code stripped it
//        → red.
//     d. the agent-user-login way is decided by asking `claude auth status` and
//        nothing else: the fake `security` on PATH is never invoked.
//
// THE DISTINGUISHING OBSERVABLES: the scan's hit list (empty vs. names
// inject-claude-oauth.js); the child's own report of
// CLAUDE_CODE_OAUTH_REFRESH_TOKEN (null vs. the planted value); `err.code` of
// launch() (CLAUDE_AUTH vs. no throw); the child's ANTHROPIC_API_KEY (present vs.
// null). Every launch arm asserts the child RAN before reading its report
// (rule 5) — an empty report from a child that never started is a harness
// failure, and is said so.
//
// Nothing here reaches a real keychain or a real `claude`: fake `security` and
// fake `claude` are FIRST on PATH, checked before any arm runs, and the adapter
// command is the fake's absolute path.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync, chmodSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { scratch } from "../helpers/scratch.js";
import { ParticipantRegistry, launch } from "../../src/participant.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// ── fakes, first on PATH ────────────────────────────────────────────────────
const fakeBin = scratch("no-lift-bin-");
const LOG = join(fakeBin, "calls.log");
const AUTH_STATUS_EXIT = join(fakeBin, "auth-status-exit");

// `security` logs and answers with a keychain blob, exactly what the old reader
// wanted — so if anything still asks, it would GET a token, and the log says so.
writeFileSync(join(fakeBin, "security"),
  `#!/bin/sh\nprintf '%s\\n' "security $*" >> '${LOG}'\n`
  + `printf '%s' '{"claudeAiOauth":{"accessToken":"lifted-access","refreshToken":"lifted-refresh","expiresAt":9999999999999}}'\nexit 0\n`);
// `claude`: `auth status` logs and exits with whatever AUTH_STATUS_EXIT holds;
// anything else is the participant run — it writes the env it got as JSON.
writeFileSync(join(fakeBin, "claude"),
  `#!/bin/sh\nprintf '%s\\n' "claude $*" >> '${LOG}'\n`
  + `if [ "$1" = "auth" ]; then exit "$(cat '${AUTH_STATUS_EXIT}')"; fi\n`
  + `exec ${JSON.stringify(process.execPath)} -e 'require("node:fs").writeFileSync(process.env.STWIN_PROBE_OUT, JSON.stringify({`
  + `ran: true, refresh: process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN ?? null, `
  + `oauth: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null, apiKey: process.env.ANTHROPIC_API_KEY ?? null, `
  + `auth: process.env.STWIN_CLAUDE_AUTH ?? null}))'\n`);
chmodSync(join(fakeBin, "security"), 0o755);
chmodSync(join(fakeBin, "claude"), 0o755);
writeFileSync(AUTH_STATUS_EXIT, "1");

const CRED_ENVS = [
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_API_KEY",
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "STWIN_PREFER_SUBSCRIPTION", "STWIN_ALLOW_ANTHROPIC_API_KEY",
  "STWIN_ALLOW_SAME_UID_PARTICIPANT", "STWIN_PARTICIPANT_SAME_UID", "PATH",
];
let saved;
before(() => {
  saved = Object.fromEntries(CRED_ENVS.map((k) => [k, process.env[k]]));
  for (const k of CRED_ENVS) if (k !== "PATH") delete process.env[k];
  process.env.PATH = `${fakeBin}:${saved.PATH ?? ""}`;
  process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT = "1";
  process.env.STWIN_PARTICIPANT_SAME_UID = "1";
  const r = spawnSync("/bin/sh", ["-c", "command -v security; command -v claude"], { encoding: "utf8" });
  const lines = String(r.stdout || "").trim().split("\n");
  if (lines[0] !== join(fakeBin, "security") || lines[1] !== join(fakeBin, "claude")) {
    throw new Error(`harness failure — the fake security/claude are not first on PATH (${JSON.stringify(lines)}); refusing to run`);
  }
});
after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

const calls = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean) : []);

/**
 * launch() a claude adapter whose command is the fake's absolute path, with a
 * NON-temp HOME (the operator's own, as every other launch test uses) so the
 * login probe is really asked. `operatorEnv` is set on process.env for the call.
 */
async function launchClaude(operatorEnv, authStatusExit, home = homedir()) {
  writeFileSync(AUTH_STATUS_EXIT, String(authStatusExit));
  writeFileSync(LOG, "");
  const repo = scratch("no-lift-repo-");
  const out = join(repo, "probe.json");
  writeFileSync(join(repo, "participants.json"), JSON.stringify({
    participants: [{ id: "claude-fast", command: join(fakeBin, "claude"), args: ["-p", "x"], brief: "env", env: {} }],
  }));
  const adapter = ParticipantRegistry.load(repo).get("claude-fast");
  assert.ok(adapter, "harness failure — participants.json did not register claude-fast");

  const before = {};
  for (const [k, v] of Object.entries(operatorEnv)) { before[k] = process.env[k]; process.env[k] = v; }
  let started;
  let error = null;
  try {
    started = launch(adapter, {
      repo, missionId: "mi_NOLIFT", briefPath: "", briefText: "", goal: "probe", script: "",
      env: { HOME: home, STWIN_PROBE_OUT: out }, stdio: "ignore",
    });
  } catch (e) {
    error = e;
  } finally {
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  if (error) return { error, seen: null, calls: calls() };
  const exit = await new Promise((res) => {
    const t = setTimeout(() => { try { process.kill(started.child.pid, "SIGKILL"); } catch { /* gone */ } }, 20000);
    started.child.on("error", (e) => { clearTimeout(t); res(`error ${e.message}`); });
    started.child.on("exit", (c, sig) => { clearTimeout(t); res(sig ? `signal ${sig}` : `exit ${c}`); });
  });
  let seen = null;
  try { seen = JSON.parse(readFileSync(out, "utf8")); } catch { /* below */ }
  assert.ok(seen?.ran, `harness failure — the participant never ran (${exit}), so this arm measured nothing`);
  return { error: null, seen, calls: calls() };
}

describe("source: nothing the supervisor is made of reads the Claude Code keychain item", () => {
  const FORBIDDEN = [
    /Claude Code-credentials/,
    /claudeAiOauth/,
    /find-generic-password/,
  ];
  function files(dir, out = []) {
    if (!existsSync(dir)) return out;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "node_modules") files(p, out); } else if (/\.(js|mjs|cjs|sh)$/.test(e.name)) out.push(p);
    }
    return out;
  }
  const scanned = ["src", "bin", "hooks", "plugin"].flatMap((d) => files(join(ROOT, d)));

  test("premise: the scan reads the module the defect lived in", () => {
    assert.ok(scanned.includes(join(ROOT, "src", "inject-claude-oauth.js")),
      "the scan did not reach src/inject-claude-oauth.js — its silence would mean nothing");
    assert.ok(scanned.length > 20, `the scan read ${scanned.length} files; a near-empty scan is a broken scan`);
  });

  test("premise: the patterns match the old reader's own line (a guard you have not watched refuse is not a gate)", () => {
    const oldLine = 'const r = run("security", ["find-generic-password", "-l", CLAUDE_CODE_CREDENTIALS_LABEL, "-w"]';
    const oldLabel = 'export const CLAUDE_CODE_CREDENTIALS_LABEL = "Claude Code-credentials";';
    assert.ok(FORBIDDEN.some((re) => re.test(oldLine)));
    assert.ok(FORBIDDEN.some((re) => re.test(oldLabel)));
  });

  test("no hit in src/, bin/, hooks/, plugin/", () => {
    const hits = [];
    for (const f of scanned) {
      readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        for (const re of FORBIDDEN) if (re.test(line)) hits.push(`${relative(ROOT, f)}:${i + 1}  ${line.trim().slice(0, 100)}`);
      });
    }
    assert.deepEqual(hits, [],
      "the runtime names the Claude Code keychain item or asks `security` for a generic password — "
      + "L-01: a Claude.ai login must never be read out of the keychain and handed to a participant");
  });
});

describe("launch: a Claude child never receives a lifted or refresh credential", () => {
  test("a refresh token in the operator's own environment never reaches the child; the login is asked of `claude auth status` and of nothing else", async () => {
    const r = await launchClaude({ CLAUDE_CODE_OAUTH_REFRESH_TOKEN: "planted-refresh" }, 0);
    assert.equal(r.error, null, `launch refused: ${r.error?.message}`);
    assert.equal(r.seen.refresh, null, "CLAUDE_CODE_OAUTH_REFRESH_TOKEN reached the participant");
    assert.equal(r.seen.oauth, null, "the child holds a CLAUDE_CODE_OAUTH_TOKEN nobody exported");
    assert.equal(r.seen.auth, "agent_user_login");
    assert.deepEqual(r.calls.filter((c) => c.startsWith("security")), [], "`security` was invoked");
    assert.ok(r.calls.includes("claude auth status"),
      `the agent user's login was not asked of \`claude auth status\` (calls: ${JSON.stringify(r.calls)})`);
  });

  test("no API key, no cloud provider, no exported token, not logged in → launch() refuses and names the three ways out", async () => {
    const r = await launchClaude({}, 1);
    assert.ok(r.error, "launch() started a Claude participant that has no way to authenticate");
    assert.equal(r.error.code, "CLAUDE_AUTH", `refused for the wrong reason: ${r.error.message}`);
    assert.match(r.error.message, /ANTHROPIC_API_KEY/);
    assert.match(r.error.message, /claude setup-token/);
    assert.match(r.error.message, /claude auth login/);
    assert.deepEqual(r.calls.filter((c) => c.startsWith("security")), [], "`security` was invoked");
  });

  test("an API key the operator provided is kept and wins (L-17), and no login is probed", async () => {
    const r = await launchClaude({ ANTHROPIC_API_KEY: "sk-ant-operator-provided" }, 1);
    assert.equal(r.error, null, `launch refused: ${r.error?.message}`);
    assert.equal(r.seen.apiKey, "sk-ant-operator-provided", "the operator's own API key was stripped");
    assert.equal(r.seen.auth, "api_key");
    assert.deepEqual(r.calls.filter((c) => c.startsWith("claude auth")), []);
  });

  test("an API key beside a subscription token is still kept — the API key wins, the token rides along unused (L-17)", async () => {
    // The arm that tells old from new on ANY platform: the old runtime saw a
    // subscription credential, so it stripped the key and never restored it.
    const r = await launchClaude({ ANTHROPIC_API_KEY: "sk-ant-operator-provided", CLAUDE_CODE_OAUTH_TOKEN: "t" }, 1);
    assert.equal(r.error, null, `launch refused: ${r.error?.message}`);
    assert.equal(r.seen.apiKey, "sk-ant-operator-provided", "the operator's own API key was stripped in favour of a subscription");
    assert.equal(r.seen.auth, "api_key");
  });

  test("an operator-exported CLAUDE_CODE_OAUTH_TOKEN is passed through as given", async () => {
    const r = await launchClaude({ CLAUDE_CODE_OAUTH_TOKEN: "operator-setup-token" }, 1);
    assert.equal(r.error, null, `launch refused: ${r.error?.message}`);
    assert.equal(r.seen.oauth, "operator-setup-token");
    assert.equal(r.seen.auth, "operator_oauth_token");
    assert.equal(r.seen.refresh, null);
  });

  test("a test launch (temp HOME) asks neither `security` nor `claude auth status`, and is labelled unprobed, not logged in", async () => {
    const r = await launchClaude({}, 0, scratch("no-lift-home-"));
    assert.equal(r.error, null, `launch refused: ${r.error?.message}`);
    assert.equal(r.seen.auth, "unprobed_temp_home");
    assert.deepEqual(r.calls.filter((c) => c.startsWith("security") || c.startsWith("claude auth")), [],
      "a temp-HOME launch reached the operator's keychain or login CLI");
  });

  test("STWIN_PREFER_SUBSCRIPTION=1 strips the key only when a subscription way exists; otherwise the key comes back", async () => {
    const withLogin = await launchClaude({ ANTHROPIC_API_KEY: "sk-ant-x", STWIN_PREFER_SUBSCRIPTION: "1" }, 0);
    assert.equal(withLogin.error, null);
    assert.equal(withLogin.seen.apiKey, null, "opt-in given and a login exists, yet the key was kept");
    assert.equal(withLogin.seen.auth, "agent_user_login");
    const noLogin = await launchClaude({ ANTHROPIC_API_KEY: "sk-ant-x", STWIN_PREFER_SUBSCRIPTION: "1" }, 1);
    assert.equal(noLogin.error, null, `launch refused although the operator provided a key: ${noLogin.error?.message}`);
    assert.equal(noLogin.seen.apiKey, "sk-ant-x");
    assert.equal(noLogin.seen.auth, "api_key");
  });
});
