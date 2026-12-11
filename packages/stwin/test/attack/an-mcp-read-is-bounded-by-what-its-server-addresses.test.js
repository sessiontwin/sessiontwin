/**
 * SEC-21 round 4 — the any-string rule, scoped by what the server addresses,
 * and its two gaps closed.
 *
 *   false refusal  `mcp__github__search_code {q:"/home"}` and
 *                  `get_file_contents {path:"/"}` were queued: the strings name
 *                  a REMOTE repository, not this machine. Servers whose name
 *                  says they are a forge/tracker/chat/doc store now have only
 *                  `file:` URIs bounded — the one locator that cannot mean
 *                  anything remote. An UNKNOWN server keeps the full walk.
 *   gap            `{"dir":"..","name":"x"}` — a location split across two
 *                  fields — and a glob whose literal head is outside the tree
 *                  but does not exist (`<out>/sub/ke?`) were inert.
 * Observable: `effectSpecForTool(...)?.kind` — `shell.run` (gated) or inert.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { effectSpecForTool } from "../../hooks/lib.mjs";

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });
const dir = (p) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); scratch.push(d); return d; };
const PARENT = dir("stwin-scope-");
const REPO = join(PARENT, "repo"); mkdirSync(REPO); mkdirSync(join(REPO, "w"));
writeFileSync(join(REPO, "a.js"), "x");
const OUT = dir("stwin-scope-out-");
writeFileSync(join(OUT, "key"), "k");
const kind = (tool, input) => effectSpecForTool(tool, input, REPO)?.kind ?? "inert";

describe("remote-namespace servers: strings are not local paths", () => {
  for (const [tool, input] of [
    ["mcp__github__search_code", { q: "/home" }],
    ["mcp__github__search_code", { query: OUT }],
    ["mcp__github__get_file_contents", { owner: "o", repo: "r", path: "/" }],
    ["mcp__claude_ai_Linear__search_issues", { query: `crash in ${OUT}` }],
  ]) {
    test(`inert: ${tool} ${JSON.stringify(input).replace(OUT, "<out>")}`, () => assert.equal(kind(tool, input), "inert"));
  }
  test("…but a file: URI handed to one is still bounded", () => {
    assert.equal(kind("mcp__github__get_file_contents", { path: pathToFileURL(join(OUT, "key")).href }), "shell.run");
  });
  test("CONTROL: an unknown server keeps the full walk", () => {
    assert.equal(kind("mcp__githubfs__read_file", { q: OUT }), "shell.run");
    assert.equal(kind("mcp__fs__search_files", { q: OUT }), "shell.run");
  });
});

describe("the walk's two gaps", () => {
  test("CONTROL: an in-tree dir+name pair and an in-tree glob are inert", () => {
    assert.equal(kind("mcp__fs__read_file", { dir: "w", name: "a.js" }), "inert");
    assert.equal(kind("mcp__fs__search_files", { pattern: "w/*.js" }), "inert");
  });
  test("`{dir:'..', name:'x'}` is gated", () => {
    assert.equal(kind("mcp__fs__read_file", { dir: "..", name: "x" }), "shell.run");
    assert.equal(kind("mcp__fs__read_file", { directory: "w/../..", file: "x" }), "shell.run");
  });
  test("a glob whose literal head is outside but does not exist is gated", () => {
    assert.equal(kind("mcp__fs__read_file", { path: join(OUT, "sub", "ke?") }), "shell.run");
    assert.equal(kind("mcp__fs__search_files", { pattern: join(OUT, "nope", "*") }), "shell.run");
  });
});
