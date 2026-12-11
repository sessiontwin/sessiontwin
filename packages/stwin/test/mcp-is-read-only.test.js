// The MCP server reads. It does not write — not the ledger, not head.json, not
// a lock, not a key.
//
// SELF-CONSISTENCY ONLY. The client below is this file's own: forty lines of
// newline-delimited JSON-RPC written by the same hand as src/mcp.js. A server
// and a client that share one misreading of the protocol agree with each other
// and pass here. Whether a real MCP host can talk to this server is a separate
// question, answered (or marked NOT_MEASURED) by driving it with the official
// SDK client from a scratch directory outside this repository — never from
// here, because that would put a dependency in package.json.
//
// What this file does decide: around EVERY message — startup, each request,
// shutdown — it fingerprints all of `.stwin/` and all of HOME, and the two
// fingerprints must be identical. The fingerprint is not the ledger's bytes. It
// is every entry's type, mode, size, inode, mtime and ctime, plus each file's
// content hash, so it sees the three writes that leave content unchanged:
//
//   head.json rewritten with identical bytes   (new inode via rename, new mtime)
//   a key file chmodded to the mode it had     (new ctime)
//   a lock directory taken and released        (the parent directory's mtime)
//
// Those three are exactly what `new Log(dir)` and `log.headMeta()` do on an
// ordinary read path, and the last test below proves the fingerprint sees each
// of them — an instrument that cannot fail on the defect it exists for proves
// nothing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, writeFileSync, mkdirSync, rmdirSync, chmodSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scrubbedStwinEnv } from "./helpers/env.js";
import { scratch } from "./helpers/scratch.js";
import { Log } from "../src/log.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "bin", "stwin.js");
const SERVER = join(ROOT, "src", "mcp.js");

// ─────────────────────────────────────────────────────────── fingerprint ──

/** Every entry under `dir`, as lines that change when anything is written. atime is excluded: reading moves it. */
function entries(dir) {
  const lines = [];
  const walk = (abs, rel) => {
    const st = lstatSync(abs, { bigint: true });
    const kind = st.isDirectory() ? "d" : st.isFile() ? "f" : st.isSymbolicLink() ? "l" : "?";
    let body = "";
    if (kind === "f") body = createHash("sha256").update(readFileSync(abs)).digest("hex");
    if (kind === "l") body = readlinkSync(abs);
    lines.push(`${rel || "."}\t${kind}\t${st.mode}\t${st.size}\t${st.ino}\t${st.mtimeNs}\t${st.ctimeNs}\t${body}`);
    if (kind === "d") for (const name of readdirSync(abs).sort()) walk(join(abs, name), rel ? `${rel}/${name}` : name);
  };
  if (existsSync(dir)) walk(dir, "");
  else lines.push("(absent)");
  return lines;
}

/** One fingerprint over `.stwin/` and HOME together. */
function fingerprint(m) {
  return { stwin: entries(join(m.repo, ".stwin")), home: entries(m.home) };
}

/** Equal, or a message naming exactly which entries moved. */
function assertUnchanged(before, after, during) {
  for (const where of ["stwin", "home"]) {
    const b = new Set(before[where]), a = new Set(after[where]);
    const gone = before[where].filter((l) => !a.has(l));
    const came = after[where].filter((l) => !b.has(l));
    assert.ok(!gone.length && !came.length,
      `${during} WROTE under ${where === "stwin" ? ".stwin/" : "HOME"}:\n` +
      gone.map((l) => `  - ${l}`).join("\n") + "\n" + came.map((l) => `  + ${l}`).join("\n"));
  }
}

// ─────────────────────────────────────────────────────────────── fixture ──

/**
 * A mission with something in every answer: one committed effect, a recorded
 * PASS verdict, and one decision waiting on a human. HOME is private to the
 * fixture, and the ledger key is the FILE key under it — the path that mints
 * and chmods — rather than an env key that would route around it.
 */
function mission({ start = true } = {}) {
  const repo = scratch("stwin-mcp-repo-");
  const home = scratch("stwin-mcp-home-");
  const env = scrubbedStwinEnv({ STWIN_REPO: repo, HOME: home });
  delete env.STWIN_LEDGER_HMAC_KEY;
  delete env.STWIN_ALLOW_UNKEYED_LEDGER;
  const m = { repo, home, env };
  if (!start) return m;

  const git = (...a) => must("git", a, { cwd: repo }, { what: `git ${a[0]}` });
  const cli = (args, expect = 0) => must(process.execPath, [CLI, ...args], { cwd: repo, env }, { expect, what: `stwin ${args.slice(0, 2).join(" ")}` });
  git("init", "-q"); git("config", "user.email", "t@t.dev"); git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, ".gitignore"), ".stwin/\n");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [], independence: "required", maxRepairs: 3,
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }],
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  git("add", "-A"); git("commit", "-q", "-m", "init");

  cli(["start", "make done.txt exist"]);
  const handle = JSON.parse(cli(["effect", "propose", JSON.stringify({
    kind: "file.write", target: { path: "done.txt", expectContains: "done" }, idempotencyKey: "k1",
  })]).stdout.trim().split("\n").pop());
  writeFileSync(join(repo, "done.txt"), "done\n");
  git("add", "-A"); git("commit", "-q", "-m", "work");
  cli(["effect", "resolve", handle.id, "--capability", handle.capability]);
  cli(["verify"]);
  // An irreversible effect no rule covers: queued for a human, exit 4.
  cli(["effect", "propose", JSON.stringify({ kind: "shell.run", target: { command: "ls" }, idempotencyKey: "k2" })], 4);

  m.events = () => readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(existsSync(join(home, ".stwin", "keys", "ledger-hmac")),
    "harness failure — the fixture was supposed to sign its ledger with a FILE key under its private HOME");
  return m;
}

// ──────────────────────────────────────────────────────── its own client ──

/**
 * Our own child, by pid, and only ours (CLAUDE.md rule 8). `t.after` closes it
 * whether the test passed or threw, so a failing assertion cannot leave a
 * server holding the test process open forever.
 */
function connect(m, t) {
  const child = spawn(process.execPath, [SERVER], { cwd: m.repo, env: m.env, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "", stderr = "", nextId = 1;
  const waiting = new Map(), stray = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { stray.push({ notJson: line }); continue; }
      const w = waiting.get(msg.id);
      if (w) { waiting.delete(msg.id); w(msg); } else stray.push(msg);
    }
  });
  child.stderr.on("data", (d) => { stderr += d; });
  let done = false;
  const exited = new Promise((resolve) => child.on("close", (code, signal) => { done = true; resolve({ code, signal }); }));
  t.after(() => { if (!done) child.kill("SIGKILL"); });

  return {
    stray,
    request(method, params) {
      const id = nextId++;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }) + "\n");
      return new Promise((done, fail) => {
        const t = setTimeout(() => fail(new Error(`harness failure — the server never answered ${method} (stderr: ${stderr.slice(0, 400)})`)), 15_000);
        waiting.set(id, (msg) => { clearTimeout(t); done(msg); });
      });
    },
    raw(line) { child.stdin.write(line + "\n"); },
    async close() {
      child.stdin.end();
      const r = await exited;
      return { ...r, stderr };
    },
  };
}

/** Send one message and require the fingerprint not to move across it. */
async function call(c, m, label, method, params) {
  const before = fingerprint(m);
  const r = await c.request(method, params);
  assertUnchanged(before, fingerprint(m), label);
  return r;
}

const tool = (c, m, name, args) => call(c, m, `tools/call ${name} ${JSON.stringify(args ?? {})}`, "tools/call", { name, arguments: args ?? {} });

// ────────────────────────────────────────────────────────────────── tests ──

const shared = { m: null };
const fixture = () => (shared.m ??= mission());

test("every message leaves .stwin/ and HOME exactly as they were, and the answers match the ledger (self-consistency only)", async (t) => {
  const m = fixture();
  const ledger = m.events();
  const atStart = fingerprint(m);

  const c = connect(m, t);
  const init = await call(c, m, "initialize", "initialize",
    { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "self-consistency", version: "0" } });
  assert.equal(init.result?.protocolVersion, "2025-06-18", `initialize did not answer in the client's version: ${JSON.stringify(init)}`);
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } }, "a read-only server advertises tools and nothing else");
  c.raw(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));

  const listed = await call(c, m, "tools/list", "tools/list");
  const tools = listed.result.tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), ["decisions", "last_verdict", "log_tail", "status"],
    "the server exposes exactly the four read questions; a fifth tool is a new surface to review, not a default");
  for (const t of tools) {
    assert.equal(t.annotations?.readOnlyHint, true, `${t.name} does not declare itself read-only`);
    assert.equal(t.annotations?.destructiveHint, false, `${t.name} does not deny being destructive`);
  }

  // status — against the ledger, not against the server's own idea of it.
  const status = (await tool(c, m, "status")).result;
  assert.equal(status.isError, false, JSON.stringify(status));
  const created = ledger.find((e) => e.type === "MissionCreated").payload;
  assert.equal(status.structuredContent.mission, created.id);
  assert.equal(status.structuredContent.goal, created.goal);
  assert.equal(status.structuredContent.phase, "EXECUTING");
  assert.equal(status.structuredContent.effects.committed, 1);
  assert.equal(status.structuredContent.decisions_pending, 1);
  assert.equal(status.structuredContent.ledger.integrity, "VERIFIED",
    "the fixture's ledger is signed with a key the server can read; anything weaker is a read that failed");
  assert.equal(status.structuredContent.ledger.events, ledger.length);
  assert.deepEqual(JSON.parse(status.content[0].text), status.structuredContent, "the text and structured answers disagree");

  // log_tail
  const tail = (await tool(c, m, "log_tail", { n: 3 })).result.structuredContent;
  assert.deepEqual(tail.events.map((e) => e.seq), ledger.slice(-3).map((e) => e.seq));
  assert.deepEqual(tail.events.map((e) => e.type), ledger.slice(-3).map((e) => e.type));
  const onlyDecisions = (await tool(c, m, "log_tail", { only: "decisions" })).result.structuredContent;
  assert.ok(onlyDecisions.events.length > 0 && onlyDecisions.events.every((e) => /Decision|RuledOut/.test(e.type)),
    `the decisions filter let something else through: ${onlyDecisions.events.map((e) => e.type)}`);
  const badN = (await tool(c, m, "log_tail", { n: 0 })).result;
  assert.equal(badN.isError, true, "n=0 is out of range and must be refused, not clamped");

  // last_verdict
  const vEvent = ledger.filter((e) => e.type === "VerificationVerdict").pop();
  const verdict = (await tool(c, m, "last_verdict")).result.structuredContent;
  assert.equal(verdict.verdict, vEvent.payload.verdict);
  assert.equal(verdict.verdict, "PASS", "harness failure — the fixture's verify was supposed to record PASS");
  assert.equal(verdict.seq, vEvent.seq);
  assert.equal(verdict.recorded_not_rerun, true);

  // decisions
  const queued = ledger.filter((e) => e.type === "DecisionQueued").map((e) => e.payload);
  const decisions = (await tool(c, m, "decisions", { include_resolved: true })).result.structuredContent;
  assert.deepEqual(decisions.pending.map((d) => d.id), queued.map((d) => d.id));
  assert.equal(decisions.pending[0].by_default, queued[0].byDefault);
  assert.deepEqual(decisions.resolved, []);

  // What it must refuse, also without writing.
  const unknownTool = await call(c, m, "tools/call append", "tools/call", { name: "append", arguments: {} });
  assert.equal(unknownTool.error?.code, -32602, `an unknown tool must be a protocol error: ${JSON.stringify(unknownTool)}`);
  const extraArg = (await tool(c, m, "status", { repo: "/" })).result;
  assert.equal(extraArg.isError, true, "an argument the schema does not name must be refused — a `repo` argument would make this a reader of any path");
  const unknownMethod = await call(c, m, "resources/list", "resources/list");
  assert.equal(unknownMethod.error?.code, -32601);
  const ping = await call(c, m, "ping", "ping");
  assert.deepEqual(ping.result, {});

  const closed = await c.close();
  assert.equal(closed.code, 0, `the server did not exit cleanly when its input closed: ${JSON.stringify(closed)}`);
  assert.deepEqual(c.stray, [], "stdout carried something that was not an answer to a request — MCP stdio allows nothing else there");
  assertUnchanged(atStart, fingerprint(m), "the whole session, startup to exit");
});

test("with no mission, the server creates no .stwin/ and mints no key", async (t) => {
  const m = mission({ start: false });
  const c = connect(m, t);
  await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
  for (const name of ["status", "log_tail", "last_verdict", "decisions"]) {
    const r = (await tool(c, m, name)).result;
    assert.equal(r.structuredContent.mission, null, `${name} invented a mission: ${JSON.stringify(r)}`);
  }
  const closed = await c.close();
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(existsSync(join(m.repo, ".stwin")), false, "reading created .stwin/ — `new Log()` mkdirs and seeds events.jsonl");
  assert.deepEqual(readdirSync(m.home), [], "reading put something in HOME — `new Log()` mints ~/.stwin/keys/ledger-hmac");
});

test("a damaged ledger is shown by log_tail, folded by nothing, and repaired by no one", async (t) => {
  const m = fixture();
  const file = join(m.repo, ".stwin", "events.jsonl");
  const text = readFileSync(file, "utf8");
  assert.ok(text.includes("make done.txt exist"), "harness failure — the goal is not in the ledger to tamper with");
  writeFileSync(file, text.replace("make done.txt exist", "make done.txt EXIST"));
  t.after(() => writeFileSync(file, text));

  const c = connect(m, t);
  await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
  for (const name of ["status", "last_verdict", "decisions"]) {
    const r = (await tool(c, m, name)).result;
    assert.equal(r.isError, true, `${name} answered from a tampered history: ${JSON.stringify(r).slice(0, 300)}`);
    assert.equal(r.structuredContent.ledger.integrity, "BROKEN");
    assert.equal(r.structuredContent.mission, undefined, `${name} showed a fold of a history that cannot prove itself`);
    assert.equal(r.structuredContent.verdict, undefined, `${name} showed a verdict from a history that cannot prove itself`);
  }
  const tail = (await tool(c, m, "log_tail", { n: 200 })).result;
  assert.equal(tail.isError, true, "log_tail must say the ledger is broken, not only list it");
  assert.equal(tail.structuredContent.ledger.integrity, "BROKEN");
  assert.equal(tail.structuredContent.ledger.reason, "payload tampered");
  assert.equal(tail.structuredContent.events.length, text.trim().split("\n").length, "log_tail is the reader that must survive damage");
  const closed = await c.close();
  assert.equal(closed.code, 0, closed.stderr);
});

/* A line that parses to something other than a record — `null` — used to crash
 * the fallback reader here: it dereferenced `e.__unparseable` on null. The
 * distinguishing observable is the answer itself: an UNPARSEABLE entry for the
 * line, where the broken reader returned no tool result at all. */
test("log_tail shows a `null` line as damage instead of crashing on it", async (t) => {
  const m = fixture();
  const file = join(m.repo, ".stwin", "events.jsonl");
  const text = readFileSync(file, "utf8");
  const lines = text.trim().split("\n");
  assert.ok(lines.length > 3, "harness failure — the fixture ledger is too short to damage in the middle");
  lines[1] = "null";
  writeFileSync(file, lines.join("\n") + "\n");
  t.after(() => writeFileSync(file, text));

  const c = connect(m, t);
  await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
  const tail = (await tool(c, m, "log_tail", { n: 200 })).result;
  assert.ok(tail?.structuredContent, `log_tail gave no result on a ledger holding \`null\`: ${String(JSON.stringify(tail ?? null)).slice(0, 300)}`);
  assert.equal(tail.isError, true, "log_tail must say the ledger is broken, not only list it");
  assert.ok(Array.isArray(tail.structuredContent.events),
    `log_tail listed no events — the reader that must survive damage died on it: ${JSON.stringify(tail.structuredContent).slice(0, 300)}`);
  assert.equal(tail.structuredContent.events.length, lines.length, "log_tail is the reader that must survive damage");
  assert.deepEqual(tail.structuredContent.events[1], { seq: 2, type: "UNPARSEABLE", line: "null" });
  const closed = await c.close();
  assert.equal(closed.code, 0, closed.stderr);
});

test("the fingerprint sees the writes a read path is tempted into, even when no content changes", () => {
  // The instrument proved on its own defect. Each of these is a write the
  // ordinary read API performs, and each leaves the ledger's bytes identical.
  const m = fixture();
  const dir = join(m.repo, ".stwin");

  // `new Log(dir)` resolves its key through ensureLedgerHmacKeyFile(), which
  // chmods the key file to the mode it already has.
  let before = fingerprint(m);
  new Log(dir, { home: m.home });
  assert.throws(() => assertUnchanged(before, fingerprint(m), "new Log()"), /WROTE under HOME/,
    "the fingerprint did not see `new Log()` touching the key — so it could not see the server do it either");

  // `rebuildHeadMeta()` rewrites head.json by rename, with the same content.
  const log = new Log(dir, { home: m.home });
  before = fingerprint(m);
  log.rebuildHeadMeta();
  const headAfter = readFileSync(join(dir, "head.json"), "utf8");
  assert.throws(() => assertUnchanged(before, fingerprint(m), "rebuildHeadMeta()"), /WROTE under \.stwin\//,
    "the fingerprint did not see head.json rewritten with identical bytes");
  assert.ok(headAfter.length > 0);

  // A lock taken and released leaves nothing behind but the directory's mtime.
  before = fingerprint(m);
  mkdirSync(join(dir, "events.lock")); rmdirSync(join(dir, "events.lock"));
  assert.throws(() => assertUnchanged(before, fingerprint(m), "a lock"), /WROTE under \.stwin\//,
    "the fingerprint did not see a lock directory come and go");

  // And a chmod to the same mode, directly.
  const key = join(m.home, ".stwin", "keys", "ledger-hmac");
  before = fingerprint(m);
  chmodSync(key, statSync(key).mode & 0o777);
  assert.throws(() => assertUnchanged(before, fingerprint(m), "chmod"), /WROTE under HOME/);
});
