/**
 * SEC-21 — a `file:` URI handed to an MCP read tool is a path, and is bounded.
 *
 * `isReadOnlyMcpTool` lets a tool named like a read through without a proposal,
 * and `readLeavesWorkspace` was the only thing standing between that and a read
 * of anything on disk. It checked five field names (`file_path`, `path`, …). An
 * MCP resource reader takes `uri`; others take `file`, `filename` or `url`. So
 * `{"uri":"file:///…/.stwin/keys/x.key"}` was inert — no proposal, no ledger
 * line — while the same path under `path` was gated.
 *
 * The observable: `effectSpecForTool` returns `null` (inert, unrecorded) on
 * base and a `shell.run` spec (gated by `defaults.unclassified`) after.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { effectSpecForTool } from "../../hooks/lib.mjs";

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });
const dir = (p) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); scratch.push(d); return d; };

const REPO = dir("stwin-uri-repo-");
const OUTSIDE = dir("stwin-uri-secret-");
const SECRET = join(OUTSIDE, "ledger-hmac");
writeFileSync(SECRET, "k");
writeFileSync(join(REPO, "notes.md"), "n");

const READ = "mcp__fs__read_resource";
const gated = (input, tool = READ) => effectSpecForTool(tool, input, REPO)?.kind === "shell.run";

describe("a file URI is a path", () => {
  test("CONTROL: the same secret under `path` is gated, and an in-tree read is inert", () => {
    assert.equal(gated({ path: SECRET }), true);
    assert.equal(effectSpecForTool(READ, { path: join(REPO, "notes.md") }, REPO), null);
  });

  const url = pathToFileURL(SECRET).href;
  for (const [label, input] of [
    ["uri: file:///…", { uri: url }],
    ["uri: FILE:///… (scheme case)", { uri: url.replace(/^file/, "FILE") }],
    ["url: file:///…", { url }],
    ["resource: file:///…", { resource: url }],
    ["uri: a bare absolute path", { uri: SECRET }],
    ["file", { file: SECRET }],
    ["filename", { filename: SECRET }],
    ["uri: a file URI with a host nobody resolved", { uri: "file://elsewhere/etc/x" }],
  ]) {
    test(`an MCP read with ${label} outside the workspace is gated, not inert`, () => {
      assert.equal(gated(input), true, JSON.stringify(input));
    });
  }

  test("an in-tree file URI stays inert, and a non-file URL is not this bound's question", () => {
    assert.equal(effectSpecForTool(READ, { uri: pathToFileURL(join(REPO, "notes.md")).href }, REPO), null);
    assert.equal(effectSpecForTool(READ, { url: "https://example.com/etc/passwd" }, REPO), null);
    assert.equal(effectSpecForTool(READ, { uri: "repo://issues/1" }, REPO), null);
  });

  test("the built-in Read tool is bounded the same way on the new names", () => {
    assert.equal(gated({ file: SECRET }, "Read"), true);
  });
});
