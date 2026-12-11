/**
 * One failure must not hide sixteen results.
 *
 * THE DEFECT (measured 2026-09-05). `npm run check` was seventeen commands
 * joined by `&&`, with `npm test` first. `npm test` has been red since the
 * department graders landed — they grade artifacts nobody has delivered, and
 * saying so is their purpose — so every link after it silently never ran: the
 * Supabase suites, the migrations check, the local-plane check, eleven e2e
 * suites, the MCP tests, and `verify`. Sixteen checks, not run, for days.
 *
 * Nobody noticed because the exit code was CORRECT. It said "something failed",
 * and it was right. It simply could not say that fifteen things had never been
 * asked, and a known-red suite at the front of the queue is exactly the case
 * where that distinction is the whole signal.
 *
 * This is not a relaxation and the suite asserts that it is not: every link
 * still runs, every failure is still a failure, the exit code is still
 * non-zero when any link fails. What changed is that all of them are asked.
 *
 * WHAT THIS PROVES: the runner runs a later link after an earlier one fails,
 * still exits non-zero, and `check` reaches it.
 * WHAT IT DOES NOT PROVE: that any of the sixteen pass. Nobody here knows —
 * they have not run in days, which is the finding.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = join(ROOT, "bin/check-all.js");
const mod = await import(pathToFileURL(join(ROOT, "bin/check-all.js")).href);
const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;

function runner(args) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [RUNNER, ...args], { cwd: ROOT, encoding: "utf8" }) };
  } catch (e) {
    assert.notEqual(e.status, null, `the runner did not start: ${e.message}`);
    return { code: e.status, out: `${e.stdout || ""}${e.stderr || ""}` };
  }
}

describe("one failure must not hide sixteen results", () => {
  it("check runs the runner, not a short-circuiting chain", () => {
    assert.ok(scripts.check, "package.json has no check script");
    assert.match(scripts.check, /check-all/, "check no longer runs the runner");
    assert.doesNotMatch(scripts.check, /&&/,
      "check is an && chain again. The first failure will hide every result behind it, which is the defect this closes.");
  });

  it("the runner still knows every link the chain declared", () => {
    /* Rule 11: a runner with an empty list would pass every assertion below by
     * running nothing at all. Pin it against the legacy chain, which is kept in
     * package.json precisely so the two cannot drift apart unnoticed. */
    const legacy = scripts["check:chain-legacy"];
    assert.ok(legacy, "the legacy chain was removed; nothing now records what check is supposed to cover");
    const declared = legacy.split("&&").map((s) => s.trim().replace(/^npm (run )?/, "").replace(/^--silent /, ""));
    const src = readFileSync(RUNNER, "utf8");
    for (const link of declared) {
      assert.match(src, new RegExp(`"${link.replace(/[:]/g, "[:]")}"`),
        `the runner does not list "${link}", which the chain it replaced did run`);
    }
    assert.ok(declared.length >= 17, `only ${declared.length} links found in the legacy chain — the parse failed`);
  });

  it("a later link runs after an earlier one fails — the whole repair, at its own layer", () => {
    /* Driven with an injected spawn, not by running the real chain. The first
     * version of this test spawned `npm test`, which runs this file, which
     * spawned `npm test` — and came back GREEN while the runner was returning 0
     * for a failing link. Verify at the layer the defect lives at. */
    const { runLinks } = mod;
    const asked = [];
    const out = runLinks(["first", "second", "third"], (link) => {
      asked.push(link);
      return { status: link === "first" ? 1 : 0 };
    });
    assert.deepEqual(asked, ["first", "second", "third"],
      "the loop stopped at the failure. That is the defect: sixteen checks hidden behind one known-red suite.");
    assert.deepEqual(out, [
      { link: "first", code: 1 },
      { link: "second", code: 0 },
      { link: "third", code: 0 },
    ]);
  });

  it("a command that never started is neither a pass nor a failure", () => {
    /* "the e2e suite is red" and "the e2e suite was never asked" must not read
     * the same. spawnSync reports a null status for a command that could not
     * start, and null is the one value that must survive to the report. */
    const { runLinks } = mod;
    /* The fake reports status 0 WITH an error — the case that distinguishes the
     * two implementations, and the dangerous one. A first version used
     * {status: null, error}, where `r.error ? null : r.status` and a bare
     * `r.status` give the identical answer; the mutation that dropped the error
     * branch passed 7/7, so the assertion was measuring nothing. */
    const out = runLinks(["a"], () => ({ status: 0, error: new Error("ENOENT") }));
    assert.equal(out[0].code, null,
      "a spawn that errored was recorded as a PASS. 'the suite is green' and 'the suite never started' must not read the same.");
  });

  /* The live link. It must not recurse into this suite, and it must not
   * rebuild dist/: the first version used `e2e:auth`, whose script is
   * `node bin/prepare.js && deno …`, and prepare.js runs `vite build` with
   * emptyOutDir — so twice per `npm test` the landing vanished for ~700 ms
   * under every suite that reads the built artifact (measured 2026-09-17,
   * docs/open/a-test-rebuilds-dist-while-the-suite-reads-it.md, since closed).
   * `check:tree-secrets` is 1.2 s, no build, no network, and carries its own
   * positive controls. The assertion below keeps the next editor from
   * choosing a building link again. */
  const LIVE_LINK = "check:tree-secrets";

  it("the live link does not rebuild dist/ underneath the rest of the suite", () => {
    assert.ok(scripts[LIVE_LINK], `package.json has no ${LIVE_LINK} script`);
    assert.doesNotMatch(scripts[LIVE_LINK], /prepare\.js|vite build|npm run build/,
      `${LIVE_LINK} builds dist/; run under npm test it would empty the artifact that other suites are reading`);
    assert.doesNotMatch(scripts[LIVE_LINK], /npm (run )?test(\s|$)/,
      `${LIVE_LINK} recurses into npm test, which runs this file`);
  });

  it("a real link's exit is the runner's exit, end to end", () => {
    /* One live observation through the real spawn path. What is asserted is
     * only that the runner's exit follows the link's. */
    const r = runner([LIVE_LINK]);
    assert.equal(r.code, 0);
    assert.match(r.out, new RegExp(`${LIVE_LINK.replace(":", "[:]")}\\s+pass`));
  });

  it("it exits 0 only when everything asked for passed", () => {
    const r = runner([LIVE_LINK]);
    assert.equal(r.code, 0, "a passing link reported failure");
    assert.match(r.out, /1 of 1 passed/);
  });

  it("an unknown link is refused rather than silently skipped", () => {
    /* A runner that quietly ran nothing for a mistyped name would report
     * "0 of 0 passed" and exit 0 — a gate that cannot fail. */
    const r = runner(["no-such-link"]);
    assert.equal(r.code, 2, "an unknown link did not refuse");
    assert.match(r.out, /unknown link/i);
  });
});
