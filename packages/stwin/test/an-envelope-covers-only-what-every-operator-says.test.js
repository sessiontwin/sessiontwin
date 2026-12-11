// AN ENVELOPE COVERS ONLY WHAT EVERY OPERATOR SAYS.
//
// An envelope's `covers` is evaluated by the policy matcher, and the matcher
// evaluates ONE operator per condition, in fixed precedence. A policy rule is
// refused at load (validateBundle) when a condition carries two operators or
// hands a list to `glob`. An envelope's `covers` went through the same matcher
// and through no validator at all:
//
//   --covers '{"kind":{"eq":"shell.run"},"target.command":{"prefix":"git ","contains":" status"}}'
//
// minted, and evaluated `prefix` alone — so `git push --force origin main` was
// pre-authorised, consulted at bin/stwin.js ahead of the Twin, R1 and the human.
// `{"exists":true,"atMost":"REVERSIBLE"}` covered a COMPENSABLE production
// deploy. `{"glob":["ls *"]}` threw a TypeError out of coveredBy at the choke
// point, after EffectProposed had been appended.
//
// Pinned three ways: the mint refuses in words and appends nothing; an envelope
// already in a ledger (minted before this guard) covers nothing, is not `live`,
// and is not offered in the brief as "needs no approval"; coveredBy never throws.
// CONTROLS: a single-operator envelope still covers its effect, and still mints.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran, must } from "./helpers/spawn.js";
import { scrubbedStwinEnv } from "./helpers/env.js";
import { matches } from "../src/policy.js";
import { coveredBy, envelopeState } from "../src/decisions.js";
import { compileBrief } from "../src/brief.js";
import { declareBudget } from "../src/budget.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const ANSI = /\x1b\[[0-9;]*m/g;
const HOUR = 3600_000;

const TWO_OPS_SHELL = { kind: { eq: "shell.run" }, "target.command": { prefix: "git ", contains: " status" } };
const TWO_OPS_DEPLOY = { kind: { eq: "deploy" }, reversibility: { exists: true, atMost: "REVERSIBLE" } };
const LIST_GLOB = { kind: { eq: "shell.run" }, "target.command": { glob: ["ls *"] } };

const push = { kind: "shell.run", reversibility: "IRREVERSIBLE", target: { command: "git push --force origin main" } };
const prodDeploy = { kind: "deploy", reversibility: "COMPENSABLE", target: { env: "production" } };
const ls = { kind: "shell.run", target: { command: "ls x" } };

const live = (covers) => ({ id: "env_x", covers, expiresAt: new Date(Date.now() + HOUR).toISOString(), maxUses: 20, uses: 0, revoked: false });

describe("an envelope whose covers the policy validator refuses covers nothing", () => {
  test("two operators in one condition do not cover the effect the second excluded", () => {
    assert.equal(coveredBy(live(TWO_OPS_SHELL), push, Date.now(), matches), false,
      "an envelope written for `git … status` pre-authorised `git push --force origin main`");
    assert.equal(coveredBy(live(TWO_OPS_DEPLOY), prodDeploy, Date.now(), matches), false,
      "an envelope written for deploys at most REVERSIBLE pre-authorised a COMPENSABLE production deploy");
  });

  test("a list-valued glob fails closed instead of throwing at the choke point", () => {
    let got;
    assert.doesNotThrow(() => { got = coveredBy(live(LIST_GLOB), ls, Date.now(), matches); });
    assert.equal(got, false);
  });

  test("such an envelope is not `live`, so no surface shows it as in force", () => {
    for (const c of [TWO_OPS_SHELL, TWO_OPS_DEPLOY, LIST_GLOB]) {
      assert.equal(envelopeState(live(c)), "invalid", `envelopeState(${JSON.stringify(c)})`);
    }
  });

  test("the brief does not tell the agent an invalid envelope needs no approval", () => {
    const ev = (type, payload) => ({ type, payload, ts: new Date().toISOString() });
    const expiresAt = new Date(Date.now() + HOUR).toISOString();
    const brief = compileBrief([
      ev("MissionCreated", { id: "m", goal: "g", contract: { outcomes: [{ id: "ok", run: "true" }] }, policy: { rules: [] }, budget: declareBudget() }),
      ev("PreauthorizationIssued", { id: "env_bad", covers: TWO_OPS_SHELL, expiresAt, maxUses: 20 }),
      ev("PreauthorizationIssued", { id: "env_ok", covers: { kind: { eq: "file.write" } }, expiresAt, maxUses: 3 }),
    ]);
    assert.ok(brief.includes("## PRE-AUTHORISED"), `CONTROL: the valid envelope's block is missing:\n${brief}`);
    const block = brief.slice(brief.indexOf("## PRE-AUTHORISED")).split("\n## ")[0];
    assert.match(block, /file\.write/, "CONTROL: the valid envelope is not in the brief");
    assert.doesNotMatch(block, /shell\.run/, "the brief lists an envelope that covers nothing as needing no approval");
  });

  test("CONTROL: a single-operator envelope still covers its effect, and only it", () => {
    const exact = { kind: { eq: "shell.run" }, "target.command": { in: ["git status"] } };
    assert.equal(envelopeState(live(exact)), "live");
    assert.equal(coveredBy(live(exact), { kind: "shell.run", target: { command: "git status" } }, Date.now(), matches), true);
    assert.equal(coveredBy(live(exact), push, Date.now(), matches), false);
  });
});

/** A temp git repo with a started mission, and a temp HOME so nothing reaches the operator's. */
function scaffold() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-preauth-ops-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-preauth-ops-keys-"));
  const home = mkdtempSync(join(tmpdir(), "stwin-preauth-ops-home-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }],
    independence: "required", maxRepairs: 3,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys, HOME: home, NO_COLOR: "1" });
  const opts = { cwd: repo, encoding: "utf8", env };
  must("node", [CLI, "start", "make done.txt exist"], opts, { what: "stwin start" });
  return {
    cli: (...args) => ran("node", [CLI, ...args], opts, `stwin ${args.join(" ")}`),
    issued: () => {
      const p = join(repo, ".stwin", "events.jsonl");
      if (!existsSync(p)) return 0;
      return readFileSync(p, "utf8").split("\n").filter(Boolean)
        .map((l) => JSON.parse(l)).filter((e) => e.type === "PreauthorizationIssued").length;
    },
    cleanup: () => { for (const d of [repo, keys, home]) rmSync(d, { recursive: true, force: true }); },
  };
}

test("`stwin preauth` refuses a covers the policy validator refuses, in words, and mints nothing", () => {
  const m = scaffold();
  try {
    for (const [c, path] of [[TWO_OPS_SHELL, "covers.target.command"], [TWO_OPS_DEPLOY, "covers.reversibility"], [LIST_GLOB, "covers.target.command"]]) {
      const r = m.cli("preauth", "--covers", JSON.stringify(c), "--ttl", "1h", "--max-uses", "5");
      const err = (r.stderr || "").replace(ANSI, "");
      assert.notEqual(r.status, 0, `--covers ${JSON.stringify(c)} was minted:\n${r.stdout}${r.stderr}`);
      assert.match(err.trimStart(), /^✗/, `the refusal is not in words:\n${err}`);
      assert.doesNotMatch(err, /\n\s+at /, `a stack trace reached the operator:\n${err}`);
      assert.ok(err.includes(path), `the refusal does not name ${path}:\n${err}`);
    }
    assert.equal(m.issued(), 0, "an envelope the matcher would only partly obey was minted");

    const ok = m.cli("preauth", "--covers", JSON.stringify({ kind: { eq: "shell.run" }, "target.command": { in: ["git status"] } }), "--ttl", "1h");
    assert.equal(ok.status, 0, `CONTROL: a valid exact-set envelope was refused:\n${ok.stdout}${ok.stderr}`);
    assert.equal(m.issued(), 1, "CONTROL: a valid preauth did not mint exactly one envelope");
  } finally { m.cleanup(); }
});
