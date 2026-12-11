// THE PLUGIN'S MCP SERVER SPEAKS MCP OVER STDIO AND RUNS THE GATE'S OWN CHECK.
//
// Driven as Claude Code drives a stdio server: the real process, newline-
// delimited JSON-RPC on stdin, one response per request on stdout. The
// observable is the JSON-RPC response for each id; a server that never
// started answers nothing, and that is a harness failure here, not a pass.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const SERVER = join(PLUGIN, "mcp", "server.mjs");
const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" }).trim();

function project(dir = scratch("stwin-mcp-")) {
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }));
  writeFileSync(join(dir, "test", "add.test.js"), `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../add.js";
test("adds two numbers", () => assert.equal(add(2, 3), 5));
`);
  writeFileSync(join(dir, "add.js"), "export const add = (a, b) => a + b;\n");
  git(dir, "init", "-q"); git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "base");
  return dir;
}

/** Send every message, collect one response per request id, then close stdin. */
function converse(dir, messages, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], { cwd: dir, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PROJECT_DIR: dir, ...extraEnv }, stdio: ["pipe", "pipe", "pipe"] });
    const want = messages.filter((m) => m.id !== undefined).length;
    const got = new Map();
    let buf = "";
    let err = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`harness failure — the server answered ${got.size} of ${want} requests in 120s; stderr: ${err}`)); }, 120_000);
    child.stderr.on("data", (d) => { err += d; });
    child.stdout.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        got.set(msg.id, msg);
        if (got.size === want) { clearTimeout(timer); child.stdin.end(); }
      }
    });
    child.on("error", (e) => { clearTimeout(timer); reject(new Error(`harness failure — the server did not start: ${e.message}`)); });
    child.on("exit", (code) => { clearTimeout(timer); if (got.size === want) resolve(got); else reject(new Error(`harness failure — the server exited ${code} after ${got.size} of ${want} answers; stderr: ${err}`)); });
    for (const m of messages) child.stdin.write(JSON.stringify(m) + "\n");
  });
}

const INIT = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
];
const call = (id, name, args = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const textOf = (r) => r.result.content.map((c) => c.text).join("\n");

describe("the stwin MCP server", () => {
  test("handshake, tools/list, and an unknown method", async () => {
    const r = await converse(project(), [...INIT, { jsonrpc: "2.0", id: 2, method: "tools/list" }, { jsonrpc: "2.0", id: 3, method: "no/such" }, { jsonrpc: "2.0", id: 4, method: "ping" }]);
    assert.equal(r.get(1).result.protocolVersion, "2025-06-18");
    assert.equal(r.get(1).result.serverInfo.name, "stwin");
    assert.ok(r.get(1).result.capabilities.tools);
    assert.deepEqual(r.get(2).result.tools.map((t) => t.name).sort(),
      ["stwin_check_now", "stwin_list_receipts", "stwin_propose_bar", "stwin_read_bar", "stwin_read_receipt"]);
    for (const t of r.get(2).result.tools) assert.equal(t.inputSchema.type, "object", t.name);
    assert.equal(r.get(3).error.code, -32601);
    assert.deepEqual(r.get(4).result, {});
  });

  test("an unsupported protocol version is answered with one the server speaks", async () => {
    const r = await converse(project(), [{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01", capabilities: {} } }]);
    assert.equal(r.get(1).result.protocolVersion, "2025-06-18");
  });

  test("propose writes a proposal that is NOT in force; read_bar shows the committed bar and the uncommitted edit apart", async () => {
    const dir = project();
    const r = await converse(dir, [...INIT, call(2, "stwin_read_bar"), call(3, "stwin_propose_bar", { command: "npm run strict" }), call(4, "stwin_read_bar"), call(5, "stwin_propose_bar", { command: "a\nb" })]);
    assert.match(textOf(r.get(2)), /Committed bar: `npm test` \(detected: scripts\.test in package\.json/);
    assert.match(textOf(r.get(3)), /PROPOSED, NOT IN FORCE/);
    assert.match(textOf(r.get(3)), /committed bar is what counts/);
    assert.match(readFileSync(join(dir, ".stwin", "done-when"), "utf8"), /^npm run strict$/m);
    assert.match(textOf(r.get(4)), /Committed bar: `npm test`/);
    assert.match(textOf(r.get(4)), /says `npm run strict`\. That edit is NOT in force/);
    assert.equal(r.get(5).result.isError, true);
  });

  test("check_now grades through the gate's check, records a receipt, and the receipt tools read it", async () => {
    const dir = project();
    writeFileSync(join(dir, "add.js"), "export const add = (a, b) => a - b;\n");
    const r = await converse(dir, [...INIT, call(2, "stwin_check_now"), call(3, "stwin_list_receipts"), call(4, "stwin_read_receipt", { seq: 1 }), call(5, "stwin_read_receipt", { seq: 9 })]);
    assert.equal(r.get(2).result.isError, true);
    assert.match(textOf(r.get(2)), /stwin receipt #1: FAIL/);
    assert.match(textOf(r.get(2)), /failing: {2}adds two numbers/);
    assert.match(textOf(r.get(2)), /does not let Claude stop/);
    assert.match(textOf(r.get(3)), /Chain: intact \(1 receipt\(s\)\)/);
    assert.match(textOf(r.get(3)), /#1 \S+ FAIL mcp:stwin_check_now bar=`npm test`/);
    const one = JSON.parse(textOf(r.get(4)).split("\n").slice(1).join("\n"));
    assert.equal(one.verdict, "FAIL");
    assert.equal(one.seq, 1);
    assert.equal(r.get(5).result.isError, true);
  });

  test("O3: check_now grades against the session's base when its start record is valid, says so, and names itself as the verifier", async () => {
    const dir = project();
    const data = scratch("stwin-mcp-data-");
    const hookOut = execFileSync(process.execPath, [join(PLUGIN, "hooks", "gate-hook.mjs")], {
      input: JSON.stringify({ session_id: "s1", cwd: dir, hook_event_name: "SessionStart", source: "startup" }),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", CLAUDE_PLUGIN_DATA: data }, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });
    assert.match(hookOut, /SessionStart/, "harness failure — the SessionStart hook printed nothing");
    // The model commits a bar that always passes, with the bug: HEAD's bar is green, the base's is red.
    mkdirSync(join(dir, ".stwin"), { recursive: true });
    writeFileSync(join(dir, ".stwin", "done-when"), "true\n");
    writeFileSync(join(dir, "add.js"), "export const add = (a, b) => a - b;\n");
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "model: a bar that always passes");
    const withSession = await converse(dir, [...INIT, call(2, "stwin_check_now")], { CLAUDE_PLUGIN_DATA: data });
    assert.match(textOf(withSession.get(2)), /graded against the base of session s1/i);
    assert.match(textOf(withSession.get(2)), /FAIL/);
    assert.equal(withSession.get(2).result.isError, true);
    const ledger = readFileSync(join(dir, ".stwin", "receipts", "receipts.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const mine = ledger.filter((r) => r.event === "mcp:stwin_check_now");
    assert.equal(mine.length, 1);
    assert.equal(mine[0].verifiedBy.who, "stwin MCP check_now (separate process; not the model)");
    assert.doesNotMatch(JSON.stringify(mine[0]), /hook process/);
    // No valid record where the server looks: HEAD, and it says so.
    const noSession = await converse(dir, [...INIT, call(2, "stwin_check_now")], { CLAUDE_PLUGIN_DATA: scratch("stwin-mcp-empty-") });
    assert.match(textOf(noSession.get(2)), /graded against HEAD \([0-9a-f]{12}\): no valid session-start record/);
  });

  test("check_now on green says PASS and is not an error", async () => {
    const dir = project();
    writeFileSync(join(dir, "add.js"), "export const add = (a, b) => b + a;\n");
    const r = await converse(dir, [...INIT, call(2, "stwin_check_now")]);
    assert.equal(r.get(2).result.isError, false);
    assert.match(textOf(r.get(2)), /stwin receipt #1: PASS/);
  });

  test("outside a repository every tool says where it looked and how to point it at the project", async () => {
    const elsewhere = scratch("stwin-mcp-nogit-");
    const r = await converse(elsewhere, [...INIT, call(2, "stwin_read_bar"), call(3, "stwin_check_now"), call(4, "stwin_read_bar", { dir: project(join(elsewhere, "proj")) }), call(5, "stwin_read_bar", { dir: project() })]);
    for (const id of [2, 3]) {
      assert.equal(r.get(id).result.isError, true);
      assert.match(textOf(r.get(id)), /not inside a git repository \(looked in .*; pass `dir`/);
    }
    assert.match(textOf(r.get(4)), /Committed bar: `npm test`/);
    // L8-2: a `dir` outside the folder the server was started in is refused.
    assert.equal(r.get(5).result.isError, true);
    assert.match(textOf(r.get(5)), /outside the project/);
  });

  test("a broken receipt chain is reported as BROKEN, as an error", async () => {
    const dir = project();
    writeFileSync(join(dir, "add.js"), "export const add = (a, b) => a - b;\n");
    await converse(dir, [...INIT, call(2, "stwin_check_now")]);
    const file = join(dir, ".stwin", "receipts", "receipts.jsonl");
    writeFileSync(file, readFileSync(file, "utf8").replace('"verdict":"FAIL"', '"verdict":"PASS"'));
    const r = await converse(dir, [...INIT, call(2, "stwin_list_receipts")]);
    assert.equal(r.get(2).result.isError, true);
    assert.match(textOf(r.get(2)), /Chain: BROKEN at receipt 1/);
  });
});
