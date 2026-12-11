/**
 * mcp/server.json is the official MCP Registry metadata (quickstart.mdx:
 * $schema, name, description <= 100 chars, version, repository, remotes
 * streamable-http; no packages for a remote-only server). The namespace is
 * the founder's choice, so the name carries TODO_FOUNDER and the pre-publish
 * check refuses it until it is replaced.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serverJsonProblems, REMOTE_URL } from "../bin/check-server-json.mjs";

const MCP = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => JSON.parse(readFileSync(join(MCP, f), "utf8"));

describe("the registry manifest", () => {
  it("has every field the registry quickstart lists, version from package.json", () => {
    const server = read("server.json");
    const pkg = read("package.json");
    assert.match(server.$schema, /^https:\/\/static\.modelcontextprotocol\.io\/schemas\/.+\/server\.schema\.json$/);
    assert.ok(server.description.length > 0 && server.description.length <= 100, server.description);
    assert.equal(server.version, pkg.version);
    assert.equal(server.packages, undefined);
    assert.deepEqual(server.remotes, [{ type: "streamable-http", url: REMOTE_URL }]);
    assert.equal(REMOTE_URL, "https://mcp.sessiontwin.ai/mcp");
    assert.match(server.repository.url, /^https:\/\/github\.com\//);
  });

  it("the publish check fails while the namespace is TODO_FOUNDER, and only for that", () => {
    const server = read("server.json");
    const pkg = read("package.json");
    const cli = spawnSync(process.execPath, [join(MCP, "bin/check-server-json.mjs")], { encoding: "utf8" });
    const problems = serverJsonProblems(server, pkg);
    if (server.name.includes("TODO_FOUNDER")) {
      assert.equal(cli.status, 1, "an unchosen namespace must not pass the publish check");
      assert.match(cli.stderr, /TODO_FOUNDER/);
      assert.deepEqual(problems, ["name: namespace not chosen (TODO_FOUNDER)"]);
    } else {
      assert.equal(cli.status, 0, cli.stderr);
    }
    // The check discriminates: the same file with a chosen namespace passes.
    assert.deepEqual(serverJsonProblems({ ...server, name: "ai.sessiontwin/sessiontwin" }, pkg), []);
  });

  it("the publish check refuses each broken field", () => {
    const pkg = read("package.json");
    const good = { ...read("server.json"), name: "ai.sessiontwin/sessiontwin" };
    const broken = {
      "long description": { ...good, description: "x".repeat(101) },
      "version drift": { ...good, version: "9.9.9" },
      "packages listed": { ...good, packages: [] },
      "wrong remote": { ...good, remotes: [{ type: "sse", url: REMOTE_URL }] },
      "no slash in name": { ...good, name: "sessiontwin" },
    };
    for (const [label, server] of Object.entries(broken)) {
      assert.notDeepEqual(serverJsonProblems(server, pkg), [], label);
    }
  });
});
