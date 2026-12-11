// AN EFFECT OUTSIDE THE DECLARED REPOS IS NOT AFFORDABLE.
//
// A budget declares a blast radius of two parts: `envs` and `repos`.
// `stwin start` fills `repos` with the repository's own name. `check()` compared
// only `effect.target.env` against `envs`; nothing anywhere read `repos`, so an
// effect whose target named `someone-elses-repo` was reported affordable with
// nothing exhausted — a declared cap that was only ever data (audit
// stwin-governance-5).
//
// Two layers, two guards (rule 6): `check()` itself, and the real
// `stwin effect propose` choke point, which must hand the effect to `check()`
// and refuse to authorise it.
//
// Distinguishing observable: with the guard reverted, `check(...).affordable`
// is `true` for `target.repo: "someone-elses-repo"` and the CLI appends
// EffectAuthorized; with it, `affordable` is `false`, the exhausted entry names
// the repo, and the ledger holds EffectDenied{rule:"budget"} and no
// EffectAuthorized for that effect.
// CONTROLS: an effect that carries no repo, and one that names the declared
// repo, are still affordable and still authorised.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran, must } from "./helpers/spawn.js";
import { scrubbedStwinEnv } from "./helpers/env.js";
import { check, declareBudget } from "../src/budget.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");

const state = (budget) => ({ budget, effects: new Map(), startedAt: new Date().toISOString(), spendUsd: 0 });

describe("budget.check enforces blastRadius.repos", () => {
  const b = declareBudget({ repos: ["my-repo"], envs: ["staging"] });

  test("an effect naming a repo outside the declared repos is not affordable", () => {
    const r = check(state(b), { kind: "git.push", target: { env: "staging", repo: "someone-elses-repo" } });
    assert.equal(r.affordable, false, `an out-of-radius repo was affordable: ${JSON.stringify(r.exhausted)}`);
    assert.ok(r.exhausted.some((x) => x.includes("someone-elses-repo") && /outside declared blast radius/.test(x)),
      `the refusal does not name the repo: ${JSON.stringify(r.exhausted)}`);
  });

  test("a repo value that is not a non-empty string fails closed, not open", () => {
    for (const repo of ["", 0, false, ["my-repo"], { name: "my-repo" }]) {
      const r = check(state(b), { kind: "git.push", target: { repo } });
      assert.equal(r.affordable, false, `target.repo ${JSON.stringify(repo)} stopped being a check`);
    }
  });

  test("an unreadable declared repos list fails closed for an effect that names a repo", () => {
    const broken = { ...b, blastRadius: { envs: ["staging"] } };
    let r;
    assert.doesNotThrow(() => { r = check(state(broken), { kind: "git.push", target: { repo: "my-repo" } }); });
    assert.equal(r.affordable, false);
  });

  test("CONTROL: the declared repo, and an effect with no repo, are affordable", () => {
    assert.equal(check(state(b), { kind: "git.push", target: { env: "staging", repo: "my-repo" } }).affordable, true);
    assert.equal(check(state(b), { kind: "file.write", target: { path: "a.txt" } }).affordable, true);
    assert.equal(check(state(b), { kind: "file.write", target: { path: "a.txt", repo: null } }).affordable, true);
    const noRepos = { ...b, blastRadius: { envs: ["staging"] } };
    assert.equal(check(state(noRepos), { kind: "file.write", target: { path: "a.txt" } }).affordable, true,
      "CONTROL: an old budget with no repos refused an effect that names no repo");
  });
});

test("`stwin effect propose` refuses an effect whose target names a repo outside the mission's", () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "stwin-repo-radius-")));
  const keys = mkdtempSync(join(tmpdir(), "stwin-repo-radius-keys-"));
  const home = mkdtempSync(join(tmpdir(), "stwin-repo-radius-home-"));
  try {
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

    const events = () => {
      const p = join(repo, ".stwin", "events.jsonl");
      return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    };
    const declared = events().find((e) => e.type === "MissionCreated")?.payload?.budget?.blastRadius?.repos;
    assert.deepEqual(declared, [basename(repo)], `harness failure — stwin start did not declare this repo: ${JSON.stringify(declared)}`);

    const propose = (target, key) => ran("node", [CLI, "effect", "propose",
      JSON.stringify({ kind: "file.write", target, idempotencyKey: key })], opts, `stwin effect propose ${key}`);
    const fate = (key) => {
      const ev = events();
      const id = ev.find((e) => e.type === "EffectProposed" && e.payload?.idempotencyKey === key)?.payload?.id;
      assert.ok(id, `harness failure — no EffectProposed for ${key}; the CLI did not reach the choke point`);
      return {
        authorized: ev.some((e) => e.type === "EffectAuthorized" && e.payload?.id === id),
        denied: ev.find((e) => e.type === "EffectDenied" && e.payload?.id === id)?.payload,
      };
    };

    const out = propose({ path: "done.txt", repo: "someone-elses-repo" }, "foreign");
    const f = fate("foreign");
    assert.equal(f.authorized, false, `an effect on someone-elses-repo was authorised:\n${out.stdout}${out.stderr}`);
    assert.equal(f.denied?.rule, "budget", `the refusal is not the budget's: ${JSON.stringify(f.denied)}`);
    assert.match(f.denied.reason, /someone-elses-repo/, "the recorded refusal does not name the repo");
    assert.notEqual(out.status, 0, "the CLI exited 0 on a refused effect");

    // CONTROLS: the same kind, inside the radius and with no repo, still authorises.
    propose({ path: "done.txt", repo: basename(repo) }, "own");
    assert.equal(fate("own").authorized, true, "CONTROL: an effect naming the mission's own repo was not authorised");
    propose({ path: "other.txt" }, "none");
    assert.equal(fate("none").authorized, true, "CONTROL: an effect carrying no repo was not authorised");
  } finally {
    for (const d of [repo, keys, home]) rmSync(d, { recursive: true, force: true });
  }
});
