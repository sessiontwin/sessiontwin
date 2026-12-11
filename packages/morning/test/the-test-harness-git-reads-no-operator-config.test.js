/**
 * THE HARNESS'S hermeticGit() KEEPS THE MACHINE'S GIT CONFIG OUT OF A TEST.
 *
 * test/helpers/hermetic-git.mjs is a gate in the harness (CLAUDE.md rule 13),
 * so it is watched refusing here rather than trusted. R1 and D4 run the demo
 * participant, whose `git commit` inherits the test's environment, as a real
 * participant's does. On the machine this was written on those tests move HOME
 * to a scratch directory, so ~/.gitconfig is never read, and what they lacked
 * was an identity — `Author identity unknown` — which hermeticGit's GIT_AUTHOR_*
 * and GIT_COMMITTER_* variables supply (verifier, 2026-10-21: with them and
 * without GIT_CONFIG_GLOBAL=/dev/null, R1 and D4 pass 50/50 here).
 *
 * Moving HOME does not reach every global config git reads: GIT_CONFIG_GLOBAL
 * in the operator's own environment, and $XDG_CONFIG_HOME/git/config, are
 * still read. With one of those turning signing on, the participant's commit
 * runs their signer — which fails outside their session — and the run reads as a
 * product FAILED. GIT_CONFIG_GLOBAL=/dev/null is what closes that, and the
 * verifier's mutation removing it survived every test until this file.
 *
 * Each arm plants a hostile global config — signing on, a signer that records
 * that it ran and then fails — by one route, proves a bare commit under it runs
 * the signer and fails (the control), then requires that a commit made under
 * hermeticGit() lands and that the signer never ran. The distinguishing
 * observable is the marker file, and whether the commit landed.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hermeticGit } from "./helpers/hermetic-git.mjs";

const made = [];
after(() => { for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } } });

const ROUTED = ["GIT_CONFIG_GLOBAL", "XDG_CONFIG_HOME", "HOME", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"];

/** Runs fn with `env` laid over process.env (undefined deletes), restoring every routed variable after. */
function withEnv(env, fn) {
  const saved = Object.fromEntries(ROUTED.map((k) => [k, process.env[k]]));
  for (const k of ["GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"]) delete process.env[k];
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

/** A child git with the inherited environment and no -c of its own — the participant's shape. */
function childGit(cwd, ...args) {
  return spawnSync("git", args, { cwd, env: process.env, encoding: "utf8" });
}

function plant() {
  const root = mkdtempSync(join(tmpdir(), "mhermetic-"));
  made.push(root);
  const marker = join(root, "signer-ran.log");
  writeFileSync(marker, "");
  const signer = join(root, "signer");
  writeFileSync(signer, `#!/bin/sh\necho "signer $*" >> '${marker}'\nexit 1\n`);
  chmodSync(signer, 0o755);
  const hostile = `[user]\n\tname = operator\n\temail = operator@example.invalid\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = ${signer}\n`;
  const home = join(root, "home");
  mkdirSync(home);
  const repo = join(root, "repo");
  mkdirSync(repo);
  const init = spawnSync("git", ["init", "-q"], { cwd: repo, encoding: "utf8" });
  assert.equal(init.status, 0, `HARNESS: git init failed: ${init.stderr}`);
  return { root, marker, hostile, home, repo };
}

const ROUTES = [
  ["GIT_CONFIG_GLOBAL in the operator's environment", (P) => {
    const f = join(P.root, "operator.gitconfig");
    writeFileSync(f, P.hostile);
    return { GIT_CONFIG_GLOBAL: f, HOME: P.home, XDG_CONFIG_HOME: undefined };
  }],
  ["$XDG_CONFIG_HOME/git/config, with HOME moved to an empty directory", (P) => {
    const xdg = join(P.root, "xdg");
    mkdirSync(join(xdg, "git"), { recursive: true });
    writeFileSync(join(xdg, "git", "config"), P.hostile);
    return { GIT_CONFIG_GLOBAL: undefined, HOME: P.home, XDG_CONFIG_HOME: xdg };
  }],
  ["~/.gitconfig, with HOME left where it points", (P) => {
    writeFileSync(join(P.home, ".gitconfig"), P.hostile);
    return { GIT_CONFIG_GLOBAL: undefined, HOME: P.home, XDG_CONFIG_HOME: undefined };
  }],
];

describe("hermeticGit(): a hostile global git config cannot reach a test's child git (rule 13)", () => {
  for (const [label, route] of ROUTES) {
    it(`${label}: a bare commit runs the signer and fails; under hermeticGit the commit lands and the signer never ran`, () => {
      const P = plant();
      const env = route(P);
      writeFileSync(join(P.repo, "f.txt"), "1\n");

      const control = withEnv(env, () => {
        assert.equal(childGit(P.repo, "add", "f.txt").status, 0, "HARNESS: git add failed");
        return childGit(P.repo, "commit", "-qm", "control");
      });
      assert.notEqual(control.status, 0, `HARNESS: a bare commit under the hostile config landed, so the route is not live and the pass below proves nothing: ${control.stdout}`);
      assert.match(readFileSync(P.marker, "utf8"), /^signer /m, `HARNESS: a bare commit under the hostile config never ran its signer: ${control.stderr}`);

      writeFileSync(P.marker, "");
      const landed = withEnv(env, () => {
        const restore = hermeticGit();
        try {
          const c = childGit(P.repo, "commit", "-qm", "hermetic");
          return { c, log: childGit(P.repo, "log", "-1", "--format=%s%x00%an") };
        } finally { restore(); }
      });
      assert.equal(landed.c.status, 0, `a commit under hermeticGit() failed with the operator's global config live: ${landed.c.stderr}`);
      assert.equal(readFileSync(P.marker, "utf8"), "", "a commit under hermeticGit() ran the signer the operator's global config names");
      assert.equal(landed.log.stdout.trim(), "hermetic\0morning test", `HARNESS: the commit that landed is not the hermetic one: ${JSON.stringify(landed.log.stdout)}`);
    });
  }

  it("restores what it replaced", () => {
    withEnv({ GIT_CONFIG_GLOBAL: "/some/where", HOME: "/h", XDG_CONFIG_HOME: undefined }, () => {
      const before = { g: process.env.GIT_CONFIG_GLOBAL, a: process.env.GIT_AUTHOR_NAME };
      const restore = hermeticGit();
      assert.equal(process.env.GIT_CONFIG_GLOBAL, "/dev/null");
      restore();
      assert.deepEqual({ g: process.env.GIT_CONFIG_GLOBAL, a: process.env.GIT_AUTHOR_NAME }, before);
    });
  });
});
