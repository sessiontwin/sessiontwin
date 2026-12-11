/**
 * A USED-UP ENVELOPE IS NOT LIVE.
 *
 * `coveredBy()` refuses an envelope on three grounds: revoked, expired (or an
 * expiry it cannot read), and `uses >= maxUses`. The two places that SHOW an
 * envelope checked only the first two:
 *
 *   - `stwin preauth list` printed `live` beside `1/1 used` — the founder was
 *     told a pre-authorisation was still in force when no effect would ever be
 *     covered by it again;
 *   - the brief's `PRE-AUTHORISED — these need no approval` block listed it, so
 *     the agent was told an effect needed no approval that the runtime would
 *     then queue for a human.
 *
 * Both now ask one function, `envelopeState(e, now)`, exported from
 * src/decisions.js and built from the same checks as `coveredBy` — which itself
 * now answers through it, so the shown state and the enforced state cannot
 * drift. Asserted in-process (the function and the brief) and through the real
 * CLI (preauth list), in a temp repository with a temp HOME and STWIN_KEY_HOME.
 * CONTROL: a live envelope with uses left still shows `live` and is still in the
 * brief, so neither surface can pass by hiding every envelope.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";
import * as decisions from "../src/decisions.js";
import { compileBrief } from "../src/brief.js";
import { declareBudget } from "../src/budget.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");
const ev = (type, payload) => ({ type, payload, ts: new Date().toISOString() });
const HOUR = 3600_000;

const envelopeState = (...a) => {
  assert.equal(typeof decisions.envelopeState, "function", "src/decisions.js does not export envelopeState");
  return decisions.envelopeState(...a);
};

describe("a used-up envelope is not live", () => {
  const now = Date.parse("2026-10-08T12:00:00.000Z");
  const later = new Date(now + HOUR).toISOString();
  const earlier = new Date(now - HOUR).toISOString();
  const cases = [
    ["live", { expiresAt: later, uses: 0, maxUses: 2, revoked: false }],
    ["live", { expiresAt: later, uses: 5, revoked: false }],               // no cap
    ["exhausted", { expiresAt: later, uses: 2, maxUses: 2, revoked: false }],
    ["expired", { expiresAt: earlier, uses: 0, maxUses: 2, revoked: false }],
    ["expired", { expiresAt: "not a date", uses: 0, revoked: false }],     // fails closed, as coveredBy does
    ["revoked", { expiresAt: later, uses: 0, maxUses: 2, revoked: true }],
    ["revoked", { expiresAt: earlier, uses: 9, maxUses: 1, revoked: true }], // revocation is named first
  ];

  test("envelopeState names each state, and only `live` is one coveredBy honours", () => {
    for (const [want, e] of cases) {
      const got = envelopeState(e, now);
      assert.equal(got, want, `envelopeState(${JSON.stringify(e)}) = ${got}, want ${want}`);
      assert.equal(decisions.coveredBy(e, {}, now, () => true), want === "live",
        `coveredBy and envelopeState disagree on ${JSON.stringify(e)}`);
    }
  });

  test("an unreadable use limit is not shown as unbounded beside `used up`", () => {
    assert.equal(typeof decisions.envelopeUses, "function", "src/decisions.js does not export envelopeUses");
    // `maxUses: null` is what an unreadable --max-uses once serialised to;
    // envelopeState reads it as exhausted, so the count must not say ∞.
    const legacy = { expiresAt: later, uses: 0, maxUses: null, revoked: false };
    assert.equal(envelopeState(legacy, now), "exhausted");
    assert.doesNotMatch(decisions.envelopeUses(legacy), /∞/, "an exhausted envelope is shown with an unbounded limit");
    assert.equal(decisions.envelopeUses(legacy), "0/unreadable used");
    // CONTROLS: an absent limit is unbounded; a numeric one is printed as is.
    assert.equal(decisions.envelopeUses({ uses: 5 }), "5/∞ used");
    assert.equal(decisions.envelopeUses({ uses: 1, maxUses: 1 }), "1/1 used");
  });

  test("the brief does not tell the agent a used-up envelope needs no approval", () => {
    const issued = (id, covers, maxUses) => ev("PreauthorizationIssued",
      { id, covers, expiresAt: new Date(Date.now() + HOUR).toISOString(), maxUses });
    const events = [
      ev("MissionCreated", { id: "m", goal: "g", contract: { outcomes: [{ id: "ok", run: "true" }] }, policy: { rules: [] }, budget: declareBudget() }),
      issued("env_used", { kind: { eq: "deploy" } }, 1),
      ev("PreauthorizationUsed", { id: "env_used", effectId: "eff_1" }),
      issued("env_left", { kind: { eq: "file.write" } }, 3),
    ];
    const brief = compileBrief(events);
    const block = brief.slice(brief.indexOf("## PRE-AUTHORISED"));
    assert.ok(brief.includes("## PRE-AUTHORISED"), `CONTROL: the live envelope's block is missing:\n${brief}`);
    assert.match(block.split("\n## ")[0], /file\.write/, "CONTROL: the envelope with uses left is not in the brief");
    assert.doesNotMatch(block.split("\n## ")[0], /deploy/,
      "the brief lists a used-up envelope under PRE-AUTHORISED — these need no approval");
  });

  test("`stwin preauth list` shows a used-up envelope as used up, not live", () => {
    const dir = scratch("stwin-preauth-used-");
    const home = scratch("stwin-preauth-used-home-");
    const keys = scratch("stwin-preauth-used-keys-");
    const g = (...a) => {
      const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
      assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
    };
    g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
    g("config", "commit.gpgsign", "false");
    writeFileSync(join(dir, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [], outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3,
    }));
    writeFileSync(join(dir, "stwin.policy.json"),
      JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
    g("add", "-A"); g("commit", "-q", "-m", "init");
    const env = scrubbedStwinEnv({
      HOME: home, STWIN_KEY_HOME: keys, STWIN_REPO: dir, NO_COLOR: "1",
      MORNING_HOME: join(home, ".morning"),
    });
    const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env });
    const must = (what, ...args) => {
      const r = cli(...args);
      assert.equal(r.status, 0, `harness failure — ${what} exited ${r.status}\n${plain(r.stdout)}\n${plain(r.stderr)}`);
      return r;
    };
    must("stwin start", "start", "make done.txt");
    must("stwin preauth (one use)", "preauth", "--covers", JSON.stringify({ kind: { eq: "file.write" }, "target.path": { eq: "done.txt" } }), "--ttl", "1h", "--max-uses", "1");
    must("stwin preauth (control)", "preauth", "--covers", JSON.stringify({ kind: { eq: "file.write" }, "target.path": { eq: "other.txt" } }), "--ttl", "1h", "--max-uses", "5");
    // One covered effect spends the one use.
    must("stwin effect propose", "effect", "propose",
      JSON.stringify({ kind: "file.write", target: { path: "done.txt" }, idempotencyKey: "done-1" }));

    const list = plain(must("stwin preauth list", "preauth", "list").stdout);
    const used = list.split("\n").find((l) => l.includes("done.txt"));
    const left = list.split("\n").find((l) => l.includes("other.txt"));
    assert.ok(used && left, `harness failure — preauth list did not show both envelopes:\n${list}`);
    assert.match(used, /1\/1 used/, `harness failure — the covered effect did not spend the envelope's one use:\n${list}`);
    assert.doesNotMatch(used, /\blive\b/, `preauth list calls a used-up envelope live:\n${used}`);
    assert.match(used, /used up/, `preauth list does not say the envelope is used up:\n${used}`);
    assert.match(left, /\blive\b/, `CONTROL: an envelope with uses left is not shown live:\n${left}`);
  });
});
