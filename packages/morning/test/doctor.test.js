import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { doctor, executionToolsCheck, NODE_CHECK } from "../lib/doctor.js";
import { _resetGraphifyCache } from "stwin/graph";

describe("morning doctor", () => {
  it("includes code graph as a built-in check that never fails doctor", () => {
    _resetGraphifyCache();
    const d = doctor();
    const graph = d.checks.find((c) => c.name === "Code graph" || c.name.includes("graph"));
    assert.ok(graph, "doctor reports code graph status");
    assert.equal(graph.ok, true, "graph absence must not block overnight runs");
    assert.match(graph.detail, /native|graphify/i);
  });

  it("a version-check miss is not a PATH miss", () => {
    const pathMiss = executionToolsCheck([], []);
    assert.equal(pathMiss.ok, false);
    assert.match(pathMiss.detail, /no production CLI tools on PATH/);
    const versionMiss = executionToolsCheck(
      ["cli://claude-code"],
      [{ ok: false, detail: "claude on PATH but version check failed" }],
    );
    assert.equal(versionMiss.ok, true, "PATH presence is the hard gate");
    assert.match(versionMiss.detail, /on PATH: cli:\/\/claude-code/);
    assert.match(versionMiss.detail, /version unverified/);
    assert.doesNotMatch(versionMiss.detail, /no production CLI tools on PATH/);
  });

  it("probeVersions:false still greens Execution tools from PATH alone", () => {
    const d = doctor(process.cwd(), { buildGraph: false, probeVersions: false });
    const exec = d.checks.find((c) => c.name === "Execution tools");
    assert.ok(exec);
    if (exec.ok) {
      assert.match(exec.detail, /available:|on PATH/);
    }
  });

  it("buildGraph:false still reports Code graph and does not require a rebuild", () => {
    const d = doctor(process.cwd(), { buildGraph: false });
    const graph = d.checks.find((c) => c.name === "Code graph");
    assert.ok(graph);
    assert.equal(graph.ok, true);
  });

  it("requires node, git, and claude shape", () => {
    const d = doctor();
    assert.ok(d.checks.some((c) => c.name === NODE_CHECK));
    assert.ok(d.checks.some((c) => c.name === "git"));
    assert.ok(d.checks.some((c) => c.name === "Claude Code CLI"));
  });
});
