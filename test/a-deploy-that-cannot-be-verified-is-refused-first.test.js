/**
 * A deploy that cannot be verified is refused first, not last.
 *
 * THE DEFECT (measured 2026-09-05, by an adversarial review of this session's
 * own commits — the session had been both author and verifier all night).
 *
 * `npm run deploy` ends in `deploy:cf`, which is
 *
 *     wrangler pages deploy … && sleep 25 && npm run live-assets-check
 *
 * and `live-assets-check` answers NOT_MEASURED (exit 3) whenever it cannot
 * reach through the site gate — which is every environment where
 * SITE_GATE_PASSWORD is unset. Measured on this machine: exit 3. So a deploy
 * that fully succeeded reported failure, AFTER wrangler had already published.
 * The operator was left with a non-zero exit, a live change, and no way to read
 * from the exit code which of the two had happened.
 *
 * The check is not weakened. Its own header states the rule this repository
 * lives by — "A gate that cannot fail is worse than no gate, because it
 * licenses the action it guards" — and NOT_MEASURED there is "the correct
 * output, not a workaround". What was wrong was the ORDER: the requirement is
 * knowable before anything ships, so it is now checked before anything ships.
 *
 * WHAT THIS PROVES: the preflight refuses without SITE_GATE_PASSWORD or without
 * a usable LIVE_BASE (P3, 2026-10-28), passes with both, and runs ahead of
 * every publishing step in both deploy scripts.
 * WHAT IT DOES NOT PROVE: that a deploy succeeds, or that the password is
 * correct. A wrong password still reaches live-assets-check and still gets
 * NOT_MEASURED, which remains the honest verdict.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PREFLIGHT = join(ROOT, "bin/deploy-preflight.js");
const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;

/** A deploy environment in which every value the preflight requires is set. */
const READY = { SITE_GATE_PASSWORD: "any-non-empty-value", LIVE_BASE: "https://office.example.com" };

/** Runs the preflight and returns its exit code, never throwing on non-zero. */
function run(env) {
  return runFull(env).status;
}

/** Runs the preflight and returns { status, stdout, stderr }. */
function runFull(env) {
  try {
    const stdout = execFileSync(process.execPath, [PREFLIGHT], {
      env: { ...process.env, ...env },
      stdio: "pipe",
      encoding: "utf8",
    });
    return { status: 0, stdout, stderr: "" };
  } catch (e) {
    /* A spawn that never started reports null, which is not a refusal. Rule 5:
     * "the CLI never started" and "the CLI refused" leave the same empty
     * stdout, so the harness must be able to tell them apart. */
    assert.notEqual(e.status, null, `the preflight did not run at all: ${e.message}`);
    return { status: e.status, stdout: String(e.stdout || ""), stderr: String(e.stderr || "") };
  }
}

describe("a deploy that cannot be verified is refused first", () => {
  it("both publishing scripts exist and are the ones that publish", () => {
    for (const name of ["deploy", "deploy:ci"]) {
      assert.ok(scripts[name], `package.json has no "${name}" script — this suite is grading nothing`);
      assert.match(scripts[name], /deploy:cf|wrangler/,
        `"${name}" no longer reaches a publishing step; re-derive what needs guarding before editing this test`);
    }
  });

  it("the preflight runs before anything publishes", () => {
    for (const name of ["deploy", "deploy:ci"]) {
      const cmd = scripts[name];
      const pre = cmd.indexOf("deploy-preflight");
      assert.notEqual(pre, -1, `"${name}" does not run the preflight`);
      /* Position, not presence. A preflight appended after the publish is the
       * exact defect this closes, and it would satisfy a bare grep. */
      for (const publisher of ["deploy:supabase", "deploy:cf", "wrangler", "prepare.js"]) {
        const at = cmd.indexOf(publisher);
        if (at === -1) continue;
        assert.ok(pre < at,
          `"${name}" runs ${publisher} before the preflight. The whole repair is that the refusal ` +
          "lands while nothing has been published yet.");
      }
    }
  });

  it("it refuses when the variable the deploy verifies itself with is absent", () => {
    assert.equal(run({ ...READY, SITE_GATE_PASSWORD: "" }), 1,
      "the preflight allowed a deploy whose final verification cannot run. That deploy publishes, then " +
      "exits 3, and the exit code cannot then say whether the site changed.");
  });

  it("it passes when every required variable is present — the direction that matters more", () => {
    /* A preflight that refused everything would satisfy the assertion above and
     * make deploying impossible, which is the failure mode that gets a guard
     * deleted rather than fixed. */
    const r = runFull(READY);
    assert.equal(r.status, 0,
      `the preflight refuses even with every required variable set — nothing could deploy:\n${r.stderr}`);
    assert.match(r.stdout, /preflight: ok/, "exit 0 without the preflight's own pass line — something else answered");
  });

  it("whitespace is not a password", () => {
    assert.equal(run({ ...READY, SITE_GATE_PASSWORD: "   " }), 1,
      "a blank string satisfied the preflight; live-assets-check would still answer NOT_MEASURED");
  });

  /* P3 (production blocker, measured 2026-10-28 on a local replica): with
   * SITE_GATE_PASSWORD set and LIVE_BASE unset, the preflight exited 0,
   * `npm run deploy` published to Pages, and only then did live-assets-check
   * exit 3 — "no origin to check". The origin is as knowable before the push as
   * the password is, so it is refused at the same place. */
  it("it refuses when LIVE_BASE is absent, even with the password set", () => {
    const r = runFull({ ...READY, LIVE_BASE: "" });
    assert.equal(r.status, 1,
      "the preflight allowed a deploy with no LIVE_BASE. deploy:cf runs live-assets-check with no " +
      "argument, so that deploy publishes and then exits 3 (NOT_MEASURED, no origin to check).");
    assert.match(r.stderr, /LIVE_BASE is not set/, `the refusal does not name LIVE_BASE:\n${r.stderr}`);
  });

  it("a blank LIVE_BASE is not an origin", () => {
    assert.equal(run({ ...READY, LIVE_BASE: "   " }), 1,
      "a whitespace LIVE_BASE satisfied the preflight; live-assets-check trims it to nothing and exits 3");
  });

  it("a LIVE_BASE that is not an http(s) URL is refused, not passed along", () => {
    /* Rule 11: the input that turns a presence check into no check is a value
     * that is present and useless. Without a scheme, `${BASE}/` is not a URL
     * fetch can request, and the verification after the publish cannot run. */
    for (const bad of ["office.example.com", "ftp://office.example.com", "not a url"]) {
      const r = runFull({ ...READY, LIVE_BASE: bad });
      assert.equal(r.status, 1, `LIVE_BASE=${JSON.stringify(bad)} satisfied the preflight`);
      assert.match(r.stderr, /LIVE_BASE/, `the refusal for ${JSON.stringify(bad)} does not name LIVE_BASE`);
    }
    assert.equal(run({ ...READY, LIVE_BASE: "http://localhost:8788/" }), 0,
      "a plain http origin with a trailing slash was refused; live-assets-check accepts it");
  });

  it("LIVE_BASE is the only way deploy:cf names its origin, so it is the value to require", () => {
    /* If deploy:cf ever passes the origin as an argument, this requirement is
     * guarding a value nothing reads; re-derive it rather than keep it. */
    assert.match(scripts["deploy:cf"], /npm run live-assets-check\s*$/,
      "deploy:cf no longer ends in a bare `npm run live-assets-check`; re-derive what the preflight must require");
    const src = readFileSync(join(ROOT, "bin/live-assets-check.js"), "utf8");
    assert.match(src, /process\.env\.LIVE_BASE/, "live-assets-check no longer reads LIVE_BASE");
  });

  it("live-assets-check still owns the verdict, and still has one that is not a pass", () => {
    /* If NOT_MEASURED ever stops existing, this preflight is guarding nothing
     * and should be reconsidered rather than left in place. */
    const src = readFileSync(join(ROOT, "bin/live-assets-check.js"), "utf8");
    assert.match(src, /process\.exit\(3\)/,
      "live-assets-check no longer exits 3. This preflight exists because it does; re-derive the deploy contract.");
    assert.match(src, /NOT_MEASURED/,
      "live-assets-check no longer reports NOT_MEASURED — the state this preflight makes knowable in advance");
  });
});
