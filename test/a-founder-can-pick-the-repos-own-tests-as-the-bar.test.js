/**
 * A FOUNDER CAN PICK THE REPOSITORY'S OWN TESTS AS THE BAR — AND IS TOLD WHAT
 * THAT PASS IS.
 *
 * `morning` grew the strong bar on 2026-10-07: `{"verifier":"repo-tests"}`,
 * which runs the repository's own declared test command in a clean checkout
 * and FAILS a mission that added, edited or deleted a test file. The plane
 * learnt the name the same day (`TYPED_DONE_WHEN_VERIFIERS`), and this file
 * holds the founder's half: Employee Chat offers it, sends exactly the object
 * the gate accepts, and says the true thing about it — the tests run on them
 * own Mac and the PASS is those tests reporting on themselves
 * (participant-executed), guarded against rewriting, not checked by anyone
 * independent.
 *
 * WHAT IT DOES NOT PROVE: that the machine ran the guard. That is
 * `morning/lib/done-when.js` `resolveRepoTestsBar`, graded in morning.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { BAR_CHOICES, barChoice, composeDoneWhenBar } from "../src/lib/employee-chat-bar.js";
import {
  TYPED_DONE_WHEN_VERIFIERS,
  describeTypedDoneWhen,
  doneWhenGate,
  validateTypedDoneWhen,
} from "../supabase/functions/_shared/done-when.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("the choice is offered, in words that are true", () => {
  it("the plane knows repo-tests, with no parameter a founder could type", () => {
    assert.ok(Object.prototype.hasOwnProperty.call(TYPED_DONE_WHEN_VERIFIERS, "repo-tests"));
    assert.deepEqual([...TYPED_DONE_WHEN_VERIFIERS["repo-tests"].params], []);
  });

  it("Employee Chat offers it, and asks for nothing", () => {
    const c = barChoice("repo-tests");
    assert.ok(c, "the strong bar is in the plane's table and nowhere a founder can pick it");
    assert.ok(BAR_CHOICES.includes(c));
    assert.equal(c.askPath, undefined);
    assert.equal(c.askPattern, undefined);
  });

  it("the label says where the tests run and that the test files are guarded", () => {
    const { label } = barChoice("repo-tests");
    assert.match(label, /own tests/);
    assert.match(label, /your machine/, "the label hides that the PASS is produced on their own machine");
    assert.match(label, /guarded/);
  });

  it("the sentence the user reads says the pass is not an independent check", () => {
    const out = composeDoneWhenBar({ kind: "repo-tests" });
    assert.equal(out.state, "ready", out.say);
    assert.ok(out.say.includes(describeTypedDoneWhen(out.typed)), "the preview is not the plane's own sentence");
    assert.match(out.say, /no test file added, edited or deleted/);
    assert.match(out.say, /not an independent check/,
      "a participant-executed PASS is described as if someone else had checked it");
  });
});

describe("what is sent is exactly what the gate takes", () => {
  it("the bar is the name and nothing else", () => {
    const out = composeDoneWhenBar({ kind: "repo-tests" });
    assert.deepEqual(out.typed, { verifier: "repo-tests" });
    const g = doneWhenGate(out.typed);
    assert.equal(g.error, undefined);
    assert.equal(g.verifier, "repo-tests");
    assert.deepEqual(g.typed, { verifier: "repo-tests" });
  });

  it("a path left over from an earlier choice is NOT carried onto it", () => {
    /* EmployeeChatView keeps `barPath` when the user switches between two bars.
     * Carried onto repo-tests it would be refused by the plane ("does not
     * take path") — or worse, read as part of the bar. */
    const out = composeDoneWhenBar({ kind: "repo-tests", path: "src/pages/Login.jsx", pattern: "Sign in" });
    assert.equal(out.state, "ready");
    assert.deepEqual(out.typed, { verifier: "repo-tests" });
  });

  it("the plane refuses it with anything beside the name — no smuggled command", () => {
    for (const extra of [{ path: "test" }, { command: "rm -rf /" }, { pattern: "x" }]) {
      const v = validateTypedDoneWhen({ verifier: "repo-tests", ...extra });
      assert.equal(v.ok, false, JSON.stringify(extra));
      assert.match(v.reason, /no parameters/);
    }
  });
});

describe("the doors that cannot carry it say so", () => {
  const ws = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");

  it("start_fleet_mission refuses it by name (the machine refuses it on a fleet)", () => {
    const at = ws.indexOf('fleetDoneWhen.typed?.verifier === "repo-tests"');
    assert.ok(at > 0, "a fleet would queue a repo-tests bar the worker refuses on every claim");
    const block = ws.slice(at, at + 1200);
    assert.match(block, /reason: "repo_tests_bar_not_on_fleets"/);
    assert.match(block, /\}, 400\);/);
    assert.match(block, /start_machine_mission/, "the refusal does not say where the bar does work");
  });

  it("the database takes exactly {\"verifier\":\"repo-tests\"} and nothing wider", () => {
    const dir = join(ROOT, "supabase/migrations");
    const latest = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .filter((sql) => /add constraint missions_done_when_typed_shape/.test(sql))
      .pop();
    assert.ok(latest, "HARNESS: no migration defines missions_done_when_typed_shape");
    assert.match(latest, /done_when_typed = '\{"verifier": "repo-tests"\}'::jsonb/);
    assert.match(latest, /done_when_typed \? 'path'/, "path-exists and grep-q lost their path requirement");
  });
});
