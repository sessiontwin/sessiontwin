// SEC-18 — the taint signal ignored two channels of external text.
//
//   (a) a mission claimed from the cloud plane: its goal/brief came off the
//       wire, but `deriveTaint` only looked at outcome provenance, so a claim
//       with no done-when (or one resolved through the operator's allowlist)
//       read as clean.
//   (b) MCP tool results: an allowlisted MCP read (a Gmail `get_message`) is
//       inert — no effect — and a non-read MCP call is `shell.run` with
//       `target.tool`, which E2 (http.request only) never looked at.
//
// The distinguishing observable is the one the sibling file uses: the
// `EffectPolicyEvaluated` decision and rule for an identical `vcs.push`
// proposal. Clean twin: ALLOW by `routine-development`. Tainted:
// REQUIRE_APPROVAL by `tainted-escalation` — i.e. the push needs a human.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { policyFor, deriveTaint, recordUntrustedContent, isUntrustedContentTool, UNTRUSTED_CONTENT_EVENT } from "../../src/init.js";
import { fold } from "../../src/state.js";
import { Log } from "../../src/log.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "bin", "stwin.js");

function mission({ intent = null } = {}) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-ext-"));
  const home = mkdtempSync(join(tmpdir(), "stwin-ext-home-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  const contract = {
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "done-when", run: "test -f done.txt", expect: { exit: 0 } }],
    independence: "required", maxRepairs: 3,
    ...(intent ? { intent_provenance: intent } : {}),
  };
  writeFileSync(join(repo, "contract.json"), JSON.stringify(contract));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify(policyFor()));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: join(home, "keys"), HOME: home });
  must("node", [CLI, "start", "ship it"], { cwd: repo, encoding: "utf8", env }, { what: "stwin start" });
  return {
    repo, env, home,
    cli: (...args) => ran("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args[0]}`),
    log: () => new Log(join(repo, ".stwin"), { home }),
    events: () => (existsSync(join(repo, ".stwin", "events.jsonl"))
      ? readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : []),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); },
  };
}

function pushVerdict(m) {
  m.cli("effect", "propose", JSON.stringify({ kind: "vcs.push", target: { remote: "origin", branch: "feature-x" }, idempotencyKey: "push-1" }));
  const evs = m.events();
  const proposed = evs.filter((e) => e.type === "EffectProposed" && e.payload.kind === "vcs.push").pop();
  const evaluated = evs.filter((e) => e.type === "EffectPolicyEvaluated").pop();
  assert.ok(proposed, "harness failure — no EffectProposed for vcs.push in the ledger");
  assert.ok(evaluated, "harness failure — the proposal was never policy-evaluated");
  return { taint: proposed.payload.taint, decision: evaluated.payload.decision, rule: evaluated.payload.rule };
}

describe("SEC-18 (a): a mission whose goal came from the cloud plane starts tainted", () => {
  test("intent_provenance remote → a push needs a human", () => {
    const m = mission({ intent: "remote" });
    try {
      const v = pushVerdict(m);
      assert.equal(v.taint.untrusted, true, "a cloud-claimed mission's intent did not taint it");
      assert.equal(v.decision, "REQUIRE_APPROVAL");
      assert.equal(v.rule, "tainted-escalation");
      assert.match(v.taint.evidence.join(" "), /goal carries provenance "remote"/);
    } finally { m.cleanup(); }
  });

  test("the twin with a locally authored intent pushes unattended", () => {
    const m = mission({ intent: null });
    try {
      const v = pushVerdict(m);
      assert.equal(v.taint.untrusted, false);
      assert.equal(v.decision, "ALLOW");
      assert.equal(v.rule, "routine-development");
    } finally { m.cleanup(); }
  });

  test("an explicitly local intent is local", () => {
    for (const intent of ["local", "operator"]) {
      assert.equal(deriveTaint({ contract: { outcomes: [], intent_provenance: intent }, effects: new Map() }).untrusted, false, intent);
    }
    for (const intent of ["remote", "machine_queue", "cloud", "typo"]) {
      assert.equal(deriveTaint({ contract: { outcomes: [], intent_provenance: intent }, effects: new Map() }).untrusted, true, intent);
    }
  });
});

describe("SEC-18 (b): an MCP tool result taints what comes after it", () => {
  test("an observed MCP read (inert to policy) → the next push needs a human", () => {
    const m = mission();
    try {
      // Before: clean. The pair is in one mission, which is the temporal claim.
      const before = pushVerdict(m);
      assert.equal(before.decision, "ALLOW", `harness: a clean mission decided ${before.decision}`);
      const log = m.log();
      recordUntrustedContent(log, { tool: "mcp__gmail__get_message", source: "post-tool" });
      assert.ok(m.events().some((e) => e.type === UNTRUSTED_CONTENT_EVENT), "the observation never reached the ledger");
      // The chain must still verify for the CLI — it refuses a broken ledger.
      m.cli("effect", "propose", JSON.stringify({ kind: "vcs.push", target: { remote: "origin", branch: "feature-y" }, idempotencyKey: "push-2" }));
      const evs = m.events();
      const proposed = evs.filter((e) => e.type === "EffectProposed" && e.payload.kind === "vcs.push").pop();
      const evaluated = evs.filter((e) => e.type === "EffectPolicyEvaluated").pop();
      assert.equal(proposed.payload.target.branch, "feature-y", "harness failure — the second proposal never landed");
      assert.equal(proposed.payload.taint.untrusted, true, "the MCP result did not taint the mission");
      assert.match(proposed.payload.taint.evidence.join(" "), /mcp__gmail__get_message/);
      assert.equal(evaluated.payload.decision, "REQUIRE_APPROVAL");
      assert.equal(evaluated.payload.rule, "tainted-escalation");
    } finally { m.cleanup(); }
  });

  test("an authorised non-read MCP call taints; a proposed or denied one does not", () => {
    const at = (status, tool = "mcp__linear__create_issue") => ({
      contract: { outcomes: [{ id: "t", run: "npm test" }] },
      effects: new Map([["ef_1", { id: "ef_1", kind: "shell.run", status, target: { tool, input: "{}" } }]]),
    });
    for (const status of ["PROPOSED", "DENIED", "DEFERRED"]) assert.equal(deriveTaint(at(status)).untrusted, false, status);
    for (const status of ["AUTHORIZED", "STARTED", "COMMITTED", "FAILED", "UNKNOWN", "NEW_STATUS"]) {
      const t = deriveTaint(at(status));
      assert.equal(t.untrusted, true, status);
      assert.match(t.evidence.join(" "), /mcp__linear__create_issue/);
    }
    // A non-MCP unnamed tool is not this channel.
    assert.equal(deriveTaint(at("COMMITTED", "Task")).untrusted, false);
  });

  test("fold carries the observation into the state deriveTaint reads", () => {
    const s = fold([
      { type: "MissionCreated", ts: "t0", payload: { id: "m", goal: "g", contract: { outcomes: [] }, policy: {} } },
      { type: UNTRUSTED_CONTENT_EVENT, ts: "t1", actor: "runtime", payload: { tool: "mcp__gdrive__read_file", source: "post-tool" } },
    ]);
    assert.equal(s.untrustedContent.length, 1);
    assert.equal(deriveTaint(s).untrusted, true);
    assert.equal(deriveTaint(fold([{ type: "MissionCreated", ts: "t0", payload: { id: "m", goal: "g", contract: { outcomes: [] }, policy: {} } }])).untrusted, false);
  });

  test("which tools count, and what makes recording stop being a record (R11)", () => {
    assert.equal(isUntrustedContentTool("mcp__gmail__get_message"), true);
    assert.equal(isUntrustedContentTool("mcp__a__b__c"), true);
    for (const t of ["Read", "WebFetch", "mcp__", "mcp__x", "", null, undefined, 42]) assert.equal(isUntrustedContentTool(t), false, String(t));
    const sink = { appended: [], append(type, payload, actor) { this.appended.push({ type, payload, actor }); return { type }; } };
    assert.throws(() => recordUntrustedContent(sink, {}), /must be named/);
    assert.throws(() => recordUntrustedContent(sink, { tool: "  " }), /must be named/);
    assert.throws(() => recordUntrustedContent(null, { tool: "mcp__a__b" }), /Log is required/);
    assert.equal(sink.appended.length, 0, "a refused record wrote something");
    recordUntrustedContent(sink, { tool: "mcp__a__b" });
    assert.deepEqual(sink.appended[0], { type: UNTRUSTED_CONTENT_EVENT, payload: { tool: "mcp__a__b", source: "tool-result" }, actor: "runtime" });
  });
});
