// 5-a / 5-b — every effect of a kind shared one identity.
//
// `effectId(kind, idempotencyKey)` hashed only those two, and the CLI neither
// supplied nor required the key, so `undefined` was hashed for every proposal.
// Two genuinely different effects — a staging deploy and a production deploy —
// landed under one id. The human was shown "deploy on {env: staging}", approved
// it, and the approval was recorded against the identity of the production
// deploy; the ledger then held one id that was both denied and approved, and
// could no longer answer what happened to it.
//
// Ids were also a pure function of the spec, so the same decision id named the
// same question in every repository on the machine.
//
// DISTINGUISHING OBSERVABLE (R4): the id strings themselves. Two effects with
// different targets produce equal ids on the broken build and different ids on
// the fixed one; a proposal with no idempotency key exits 0 on the broken build
// and non-zero on the fixed one. Neither value can arise by accident.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { effectId } from "../../src/effects.js";
import { must } from "../helpers/spawn.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

describe("two different effects never share an identity", () => {
  test("the same kind and key against different targets are different effects", () => {
    const staging = effectId("deploy", "k1", { env: "staging", service: "docs" });
    const production = effectId("deploy", "k1", { env: "production", service: "payments" });
    assert.notEqual(staging, production,
      "a human approving a staging deploy must not be approving the production one");
  });

  test("identity is stable for the same effect, so retries stay idempotent", () => {
    const a = effectId("deploy", "k1", { env: "staging" });
    const b = effectId("deploy", "k1", { env: "staging" });
    assert.equal(a, b, "the same effect proposed twice is one effect — that is what the key is for");
  });

  test("key order in the target does not change identity", () => {
    assert.equal(
      effectId("deploy", "k1", { env: "staging", service: "docs" }),
      effectId("deploy", "k1", { service: "docs", env: "staging" }),
      "identity must follow the target's content, not the order it was written in");
  });

  test("different keys against the same target are different effects", () => {
    assert.notEqual(effectId("deploy", "a", { env: "staging" }), effectId("deploy", "b", { env: "staging" }));
  });
});

describe("a proposal without an idempotency key is refused", () => {
  function mission() {
    const repo = mkdtempSync(join(tmpdir(), "stwin-eid-"));
    const keys = mkdtempSync(join(tmpdir(), "stwin-eid-keys-"));
    for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                     ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });
    writeFileSync(join(repo, "contract.json"), JSON.stringify({ version: 1, constraints: [], invariants: [], outcomes: [{ id: "ok", run: "test -f done.txt" }], independence: "required", maxRepairs: 3 }));
    writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
    must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
    const env = { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys };
    must("node", [CLI, "start", "a goal"], { cwd: repo, env }, { what: "stwin start" });
    return { repo, env, cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); } };
  }

  test("propose with no idempotencyKey exits non-zero and names the field", () => {
    const m = mission();
    try {
      const r = spawnSync("node", [CLI, "effect", "propose",
        JSON.stringify({ kind: "deploy", target: { env: "staging" } })],
        { cwd: m.repo, encoding: "utf8", env: m.env });
      assert.notEqual(r.status, 0,
        "without a key every effect of a kind collides; refuse rather than mint a shared identity");
      assert.match((r.stdout || "") + (r.stderr || ""), /idempotencyKey/,
        "and the refusal must name the field that is missing");
    } finally { m.cleanup(); }
  });
});
