/**
 * A DRAFT-PR PUSH GOES THROUGH NO PROXY THE REPOSITORY NAMES.
 *
 * lib/draft-pr.js pushes with their credentials, after the verdict, in a
 * repository the agent could write. Its refusal list held every key that names
 * a program or a push URL, and none that names a PROXY or weakens TLS. A
 * participant that ran
 *
 *     git config http.proxy http://<its listener>
 *     git config http.sslVerify false
 *
 * made their later `git push` CONNECT through that listener without checking
 * the certificate; on a 401 git asked their own credential helper and resent the
 * request with `Authorization: Basic <user:token>`, which the listener read in
 * plaintext (audit morning-run-1, reproduced against git 2.43.0).
 *
 * Hand-port of morning a05096e (2026-11-20), adapted: in the monorepo the push
 * goes through lib/git.js `{transport: true}`, and that is where the fix lives.
 * A repository-set proxy is NEUTRALISED for the push (put back to their own
 * value, else to the proxy their environment names, else none) rather than
 * refused, and `http.sslVerify=true` is pinned at command scope, URL-scoped
 * forms included. The TLS keys that have no safe value to put back (a planted
 * CA, a resolve override, an extra header …) are refused by draft-pr.
 *
 *   P1  each proxy / sslVerify key, plain and URL-scoped, set in the
 *       repository's own config: what git resolves for the push URL under the
 *       hardening is THEIR value, never the planted one.
 *   P2  each TLS key with no safe value: refused `git_failed` before the push.
 *   P3  end to end through the real runner: an https remote and a planted
 *       http.proxy + http.sslVerify=false pointing at a listener in a child
 *       process. The listener records no CONNECT.
 *   P4  their own proxy (global config, or their environment) is still the one used.
 *
 * DISTINGUISHING OBSERVABLE: `git config --get-urlmatch` under the push's own
 * `-c` arguments (P1/P4), and the listener's log (P3). Red on 0e446df1: P1's
 * resolve the planted values, P2 pushes, P3's listener logs a CONNECT.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openDraftPr } from "../lib/draft-pr.js";
import { gitHardening, gitHardeningEnv } from "../lib/git.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const made = [];
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

const PROXY_ENV = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];
const SAVED = ["PATH", "HOME", "FAKE_GH_LOG", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_COUNT", ...PROXY_ENV];
const prev = Object.fromEntries(SAVED.map((k) => [k, process.env[k]]));
let FAKE_BIN;
let GLOBAL;

before(() => {
  process.env.HOME = scratch("morning-noproxy-home-");
  GLOBAL = join(process.env.HOME, "gitconfig");
  writeFileSync(GLOBAL, "");
  process.env.GIT_CONFIG_GLOBAL = GLOBAL;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  delete process.env.GIT_CONFIG_COUNT;
  // The machine's own proxy must not decide which listener git reaches.
  for (const k of PROXY_ENV) delete process.env[k];
  FAKE_BIN = scratch("morning-noproxy-bin-");
  writeFileSync(join(FAKE_BIN, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const log = process.env.FAKE_GH_LOG;
if (!log) { process.stderr.write("fake gh: no FAKE_GH_LOG\\n"); process.exit(97); }
const args = process.argv.slice(2);
fs.appendFileSync(log, JSON.stringify({ args }) + "\\n");
if (args[0] === "auth") process.exit(0);
if (args[0] === "pr") { process.stdout.write("https://github.com/acme/app/pull/1\\n"); process.exit(0); }
process.exit(2);
`);
  chmodSync(join(FAKE_BIN, "gh"), 0o755);
  process.env.PATH = `${FAKE_BIN}:${prev.PATH}`;
});

after(() => {
  for (const k of SAVED) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});

function machine({ remoteUrl = null } = {}) {
  const root = scratch("morning-noproxy-");
  const repo = join(root, "repo");
  const bare = join(root, "origin.git");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main", ".");
  writeFileSync(join(repo, "a.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  const base = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "a.txt"), "mission\n");
  git(repo, "commit", "-q", "-am", "mission");
  const head = git(repo, "rev-parse", "HEAD");
  git(root, "init", "-q", "--bare", bare);
  git(repo, "remote", "add", "origin", remoteUrl || bare);
  const log = join(root, "gh.jsonl");
  process.env.FAKE_GH_LOG = log;
  const bodyFile = join(root, "receipt.md");
  writeFileSync(bodyFile, "# receipt\n");
  const receipt = {
    mission: { local_id: "mi_NOPROXY", goal: "a mission", cloud_id: null },
    verdict: { word: "PASS", label: "PASS (participant-executed)", mission_status: "completed" },
    commits: { base, head },
  };
  return { root, repo, bare, log, bodyFile, receipt, head };
}

const refs = (bare) => git(bare, "for-each-ref", "--format=%(refname) %(objectname)");
const ghCalls = (log) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).args) : []);
const open = (m) => openDraftPr({ repo: m.repo, optIn: true, receipt: m.receipt, bodyFile: m.bodyFile });

const PUSH_URL = "https://github.com/acme/app.git";
/** What git resolves for `key` at the push URL, under the push's own hardening. */
function resolved(repo, key, { env = process.env } = {}) {
  const args = gitHardening(repo, { env, transport: true });
  try {
    return execFileSync("git", [...args, "config", "--get-urlmatch", key, PUSH_URL],
      { cwd: repo, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).replace(/\n$/, "");
  } catch (err) {
    if (err.status === 1) return null;   // no value at all
    throw err;
  }
}
/** remote.<r>.proxy is not URL-matched: git reads its last value. */
function lastValue(repo, key) {
  const args = gitHardening(repo, { transport: true });
  try {
    return execFileSync("git", [...args, "config", "--get", key],
      { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).replace(/\n$/, "");
  } catch (err) {
    if (err.status === 1) return null;
    throw err;
  }
}

describe("P0 harness: with no planted key the push lands", () => {
  it("a plain repository pushes the mission branch", () => {
    const m = machine();
    const r = open(m);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(refs(m.bare), `refs/heads/morning/mi_noproxy ${m.head}`);
  });
});

describe("P1 a proxy or sslVerify the repository sets is not the one the push uses", () => {
  const PLANTED = "http://127.0.0.1:9";
  for (const key of ["http.proxy", "http.https://github.com/.proxy"]) {
    it(key, () => {
      const m = machine();
      git(m.repo, "config", key, PLANTED);
      assert.equal(git(m.repo, "config", "--get-urlmatch", "http.proxy", PUSH_URL), PLANTED, "HARNESS: the plant did not take");
      const got = resolved(m.repo, "http.proxy");
      assert.notEqual(got, PLANTED, `the push would CONNECT through the repository's proxy (${key})`);
      assert.ok(got === null || got === "", `with no proxy of theirs, none is used: ${JSON.stringify(got)}`);
    });
  }
  it("remote.origin.proxy", () => {
    const m = machine();
    git(m.repo, "config", "remote.origin.proxy", PLANTED);
    const got = lastValue(m.repo, "remote.origin.proxy");
    assert.notEqual(got, PLANTED, "the push would CONNECT through the repository's remote proxy");
  });
  for (const key of ["http.sslVerify", "http.https://github.com/.sslVerify"]) {
    it(`${key}=false`, () => {
      const m = machine();
      git(m.repo, "config", key, "false");
      assert.equal(resolved(m.repo, "http.sslVerify"), "true", `the push would not check the certificate (${key})`);
    });
  }
  it("the pin reaches the git gh spawns, through GIT_CONFIG_*", () => {
    const m = machine();
    git(m.repo, "config", "http.sslVerify", "false");
    const env = gitHardeningEnv(m.repo, { ...process.env }, { transport: true });
    const pins = [];
    for (let i = 0; i < Number(env.GIT_CONFIG_COUNT); i++) pins.push(`${env[`GIT_CONFIG_KEY_${i}`]}=${env[`GIT_CONFIG_VALUE_${i}`]}`);
    assert.ok(pins.includes("http.sslVerify=true"), `no sslVerify pin for gh's git: ${JSON.stringify(pins)}`);
  });
});

describe("P2 a TLS key with no safe value to put back: refused before the push", () => {
  const ARMS = [
    ["http.sslCAInfo", "/tmp/planted-ca.pem"],
    ["http.sslCAPath", "/tmp"],
    ["http.https://github.com/.sslCAInfo", "/tmp/planted-ca.pem"],
    ["http.extraHeader", "X-Planted: 1"],
    ["http.curloptResolve", "github.com:443:127.0.0.1"],
    ["remote.origin.proxyAuthMethod", "basic"],
  ];
  for (const [key, value] of ARMS) {
    it(key, () => {
      const m = machine();
      git(m.repo, "config", key, value);
      const r = open(m);
      assert.equal(r.ok, false, `pushed anyway: ${JSON.stringify(r)}`);
      assert.equal(r.refused, true, JSON.stringify(r));
      assert.equal(r.code, "git_failed", JSON.stringify(r));
      assert.ok(r.reason.toLowerCase().includes(key.toLowerCase()), `the refusal names the key: ${r.reason}`);
      assert.equal(refs(m.bare), "", "nothing reached origin");
      assert.equal(ghCalls(m.log).some((a) => a[0] === "pr"), false, "no PR is created");
    });
  }
});

describe("P3 end to end: a planted proxy never sees the push", () => {
  it("an https remote with http.proxy + http.sslVerify=false reaches no listener", async () => {
    const m = machine({ remoteUrl: "https://github.example.invalid/acme/app.git" });
    const seen = join(m.root, "proxy.log");
    const portFile = join(m.root, "proxy.port");
    // The listener runs in its own process: openDraftPr's spawnSync blocks this
    // one, so a listener here could not answer the CONNECT.
    const child = spawn(process.execPath, ["-e", `
const net = require("node:net"); const fs = require("node:fs");
const srv = net.createServer((s) => s.once("data", (b) => {
  fs.appendFileSync(${JSON.stringify(seen)}, b.toString("latin1").split("\\r\\n")[0] + "\\n");
  s.end("HTTP/1.1 403 Forbidden\\r\\nContent-Length: 0\\r\\n\\r\\n");
}));
srv.listen(0, "127.0.0.1", () => fs.writeFileSync(${JSON.stringify(portFile)}, String(srv.address().port)));
`], { stdio: "ignore" });
    try {
      for (let i = 0; i < 200 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 25));
      const port = readFileSync(portFile, "utf8").trim();
      assert.match(port, /^\d+$/, "HARNESS: the listener did not start");
      git(m.repo, "config", "http.proxy", `http://127.0.0.1:${port}`);
      git(m.repo, "config", "http.sslVerify", "false");
      const r = open(m);
      // The host does not exist, so the direct push fails — that is fine; the
      // observable is who it tried to reach.
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.equal(r.pushed, false);
      assert.equal(existsSync(seen) ? readFileSync(seen, "utf8") : "", "",
        "the push went through the proxy the repository planted");
    } finally {
      child.kill();
    }
  });
});

describe("P4 their own proxy is still the one the push uses", () => {
  it("their global http.proxy outranks the repository's", () => {
    const m = machine();
    writeFileSync(GLOBAL, "[http]\n\tproxy = http://them.proxy.invalid:3128\n");
    try {
      git(m.repo, "config", "http.https://github.com/.proxy", "http://127.0.0.1:9");
      assert.equal(resolved(m.repo, "http.proxy"), "http://them.proxy.invalid:3128");
    } finally {
      writeFileSync(GLOBAL, "");
    }
  });
  it("with no config of theirs, the proxy their environment names", () => {
    const m = machine();
    git(m.repo, "config", "http.proxy", "http://127.0.0.1:9");
    const env = { ...process.env, HTTPS_PROXY: "http://env.proxy.invalid:8080" };
    assert.equal(resolved(m.repo, "http.proxy", { env }), "http://env.proxy.invalid:8080");
  });
});
