/**
 * SEC-21 round 3 — an MCP read is bounded on EVERY string it carries, not on a
 * list of field names.
 *
 * An MCP server chooses its own schema, so a field-name allowlist is always one
 * name short: the verifier read a file outside the workspace, inert and
 * unrecorded, through `paths`, `files`, `uris`, `filepath`, `source`, `target`,
 * `dir`, `cwd`, `name`, a nested `resource.uri`, a leading-space `uri` and a
 * glob `pattern`. For an allowlisted MCP read, any string at any depth that
 * resolves (trimmed, `file:` decoded, `~` expanded, glob cut to its literal
 * head) to an EXISTING path outside the workspace now gates. Non-path strings
 * (queries, titles, http URLs, in-tree paths) stay inert.
 *
 * Observable: `effectSpecForTool` — `null` (inert) on base, a `shell.run`
 * spec (gated by `defaults.unclassified`) after.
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

const REPO = dir("stwin-walk-repo-");
const OUT = dir("stwin-walk-secret-");
const KEY = join(OUT, "key");
writeFileSync(KEY, "k");
writeFileSync(join(REPO, "a.js"), "x");
const URL_ = pathToFileURL(KEY).href;

const READ = "mcp__fs__read_file";
const kind = (input, tool = READ) => effectSpecForTool(tool, input, REPO)?.kind ?? "inert";

describe("an MCP read is bounded on every string", () => {
  test("CONTROL: non-path strings and in-tree paths stay inert", () => {
    for (const input of [
      { path: "a.js" }, { query: "how does a/b testing work" }, { title: "Fix /help command" },
      { uri: "https://example.com/x" }, { pattern: "TODO|FIXME" }, { names: ["alpha", "beta"] },
      { resource: { uri: pathToFileURL(join(REPO, "a.js")).href } }, { path: join(OUT, "does-not-exist") },
    ]) assert.equal(kind(input), "inert", JSON.stringify(input));
  });

  for (const input of [
    { uri: ` ${URL_}` }, { filepath: KEY }, { file_name: KEY }, { paths: [KEY] }, { files: ["a.js", KEY] },
    { uris: [URL_] }, { source: KEY }, { src: KEY }, { location: KEY }, { target: KEY },
    { resource: { uri: URL_ } }, { file_uri: URL_ }, { fileUri: URL_ }, { dir: OUT }, { directory: OUT },
    { root: OUT }, { cwd: OUT }, { pathname: KEY }, { name: KEY }, { documentUri: URL_ },
    { a: { b: { c: [{ d: KEY }] } } }, { pattern: `${OUT}/*` },
  ]) {
    test(`gated: ${JSON.stringify(input).replace(OUT, "<outside>").slice(0, 80)}`, () => {
      assert.equal(kind(input), "shell.run");
    });
  }

  test("other read verbs walk the same way", () => {
    assert.equal(kind({ directory: OUT }, "mcp__fs__list_directory"), "shell.run");
    assert.equal(kind({ pattern: `${OUT}/*` }, "mcp__fs__search_files"), "shell.run");
  });

  test("an input nested deeper than the walk reads is refused, not passed (rule 11)", () => {
    let v = "harmless";
    for (let i = 0; i < 20; i++) v = { v };
    assert.equal(kind({ v }), "shell.run");
  });
});
