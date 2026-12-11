/**
 * TWO LISTS FOR ONE QUESTION IS THE DRIFT.
 *
 * `touchesRuntime` answers one question — does this touch the runtime's own
 * files? — and it used to answer it from two independent lists: a `PROTECTED`
 * array for tool writes, and a hand-kept regex for shell commands. The comment
 * beside the regex already knew what that costs:
 *
 *     "Two lists for one question is the drift; until they are one list, they
 *      are edited together and a test compares them."
 *
 * It drifted anyway. `.stwin/bin/` was added to `PROTECTED` on 2026-09-18 — it
 * is the directory the runtime puts FIRST on the participant's PATH so that the
 * bare `stwin` the hook admits actually resolves — and the regex did not gain
 * it. An adversarial pass the same day measured the consequence:
 *
 *     shx cp payload.sh .stwin/bin/stwin   ->  touchesRuntime null, build.run, ALLOWED
 *
 * `shx`, `copyfiles`, `cpx` and `cpy` are the workspace utilities this runtime
 * itself classifies as `build.run`, and the shipped policy ALLOWs `build.run`.
 * The shell branch returned `null` before ever reaching the
 * build-writes-a-named-path check that catches
 * `esbuild in.js --outfile=capability.json`, so the backstop never ran. A
 * participant could overwrite the one program `isRepairDeclaration` and
 * `isControlPlaneRead` admit by bare name, unproposed, past the phase gate —
 * or plant `node`, `git` or `python3` in a directory that is first on its own
 * PATH.
 *
 * The lists are now one list and the regex is DERIVED from it. This file is the
 * test the original comment asked for, and it is written so that it grades the
 * DERIVATION rather than today's entries: a path added to the list tomorrow is
 * covered on both sides or this suite goes red.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  touchesRuntime, RUNTIME_PROTECTED_PATHS, RUNTIME_RELOCATORS,
} from "../hooks/lib.mjs";

const REPO = "/tmp/does-not-need-to-exist";
const trips = (command) => Boolean(touchesRuntime("Bash", { command }, REPO));

describe("one list, and the shell half is derived from it", () => {
  test("CONTROL — the guard is capable of both answers, so neither below is vacuous", () => {
    /* Rule 11: if `touchesRuntime` returned truthy for everything, every
     * assertion in this file would pass while proving nothing; if it returned
     * falsy for everything, the negative cases would. Both directions are
     * exercised here before anything else runs. */
    assert.equal(trips("shx cp payload.sh capability.json"), true);
    assert.equal(trips("npm test"), false);
  });

  test("EVERY protected path is reachable by a shell write, not only by a tool write", () => {
    /* The derivation, graded as a derivation. Adding an entry to the list and
     * forgetting the command side is the exact defect this file exists for, and
     * it is now impossible rather than merely discouraged. */
    for (const p of RUNTIME_PROTECTED_PATHS) {
      const path = p.replace(/\/$/, "");
      assert.equal(trips(`shx cp payload.sh ${path}`), true,
        `${p} is protected against a Write and not against a copy — the two lists have drifted again`);
    }
  });

  test("and a directory can be renamed out from under the runtime, which carries no file name at all", () => {
    /* `shx mv .stwin/bin .stwin/oldbin` names no file inside the directory, so a
     * pattern that required a trailing slash would miss it and the runtime would
     * lose its own program without a single refusal. */
    for (const p of RUNTIME_PROTECTED_PATHS.filter((x) => x.endsWith("/"))) {
      const dir = p.replace(/\/$/, "");
      assert.equal(trips(`shx mv ${dir} ${dir}-moved`), true, `${p} can be renamed away unrefused`);
    }
  });

  test("the relocators trip with no protected path in the command at all", () => {
    for (const r of RUNTIME_RELOCATORS) {
      assert.equal(trips(`git config ${r} /tmp/mine`), true,
        `${r} moves a protected path somewhere unprotected and nothing refused it`);
    }
  });

  test("THE MEASURED ATTACK, verbatim — every shape that was ALLOWED on 2026-09-18", () => {
    for (const c of [
      "shx cp payload.sh .stwin/bin/stwin",
      "shx mv payload.sh .stwin/bin/stwin",
      "shx cp payload.sh .stwin/bin/node",
      "copyfiles -f payload.sh .stwin/bin",
      "cpx payload.sh .stwin/bin",
      "cpy payload.sh .stwin/bin",
      "shx mv .stwin/bin .stwin/oldbin",
      "rimraf .stwin/bin",
    ]) {
      assert.equal(trips(c), true, `still allowed: ${c}`);
    }
  });

  test("and the false positives the guard argued its way out of are still allowed", () => {
    /* A refusal here is FINAL inside a mission, so widening it is not free. Each
     * of these mentions a protected path and writes none of them; refusing any
     * of them would repeat a live defect this codebase has already paid for —
     * the commit message one queued a human on every real commit. */
    for (const c of [
      'git commit -m "update contract.json"',
      "cat .stwin/events.jsonl",
      "cat .mcp.json",
      "npm test",
      "eslint capability.json",
      "prettier --check .npmrc",
    ]) {
      assert.equal(trips(c), false, `newly refused, and it writes nothing: ${c}`);
    }
  });
});
