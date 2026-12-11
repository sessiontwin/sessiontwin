/**
 * Production worker tools must not falsely green on cli://script alone,
 * and Cursor readiness must key on cursor-agent (stwin's spawn target),
 * never the GUI `cursor` IDE launcher.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  detectWorkerTools,
  checkExecutorReady,
  executorOnPath,
  PRODUCTION_TOOL_SLUGS,
  requiredBinaries,
} from "../lib/executor-ready.js";

describe("executor-ready production honesty", () => {
  it("PRODUCTION_TOOL_SLUGS excludes script", () => {
    assert.equal(PRODUCTION_TOOL_SLUGS.includes("script"), false);
    assert.ok(PRODUCTION_TOOL_SLUGS.includes("claude-code"));
  });

  it("detectWorkerTools default does not advertise cli://script", () => {
    const tools = detectWorkerTools();
    assert.equal(tools.includes("cli://script"), false);
  });

  it("detectWorkerTools can include demo script when asked", () => {
    const withDemo = detectWorkerTools({ includeDemoScript: true });
    const without = detectWorkerTools({ includeDemoScript: false });
    assert.equal(without.includes("cli://script"), false);
    assert.ok(withDemo.includes("cli://script"), "node present → demo script advertised when asked");
  });

  it("checkExecutorReady(script) is never a silent production pass without label", () => {
    const r = checkExecutorReady("cli://script");
    assert.match(r.detail, /demo/i);
  });

  it("executorOnPath is PATH-only and does not require --version", () => {
    const missing = executorOnPath("cli://gemini");
    if (!detectWorkerTools({ includeDemoScript: false }).includes("cli://gemini")) {
      assert.equal(missing.ok, false);
      assert.match(missing.detail, /not on PATH/);
    }
    const empty = executorOnPath("");
    assert.equal(empty.ok, false);
    const tools = detectWorkerTools({ includeDemoScript: false });
    if (tools.includes("cli://claude-code")) {
      const r = executorOnPath("cli://claude-code");
      assert.equal(r.ok, true);
      assert.equal(r.detail, "on PATH");
    }
  });

  it("empty executor slug fails closed (no Claude fallback)", () => {
    const r = checkExecutorReady("");
    assert.equal(r.ok, false);
    assert.equal(r.slug, "unknown");
  });

  it("unknown executor slug fails closed (no Claude fallback)", () => {
    const r = checkExecutorReady("cli://totally-fake-tool");
    assert.equal(r.ok, false);
    assert.equal(r.slug, "totally-fake-tool");
    assert.match(r.detail, /unsupported|refuse/i);
  });

  it("cli://cursor readiness probes cursor-agent from stwin, not the IDE launcher", () => {
    assert.deepEqual(requiredBinaries("cursor"), ["cursor-agent"]);
    assert.equal(requiredBinaries("cursor").includes("cursor"), false);
  });
});
