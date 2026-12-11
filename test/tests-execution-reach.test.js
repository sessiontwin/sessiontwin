/**
 * The reader that tells an executed command from a mentioned one.
 *
 * `test/a-harness-nobody-runs-is-not-a-gate.test.js` now measures how many
 * harnesses an unattended runner reaches. That measurement is only worth
 * anything if the reader underneath it is right about the one case that
 * actually occurs in this repository: `.github/workflows/ci.yml:128` mentions
 * "npm run check" inside a comment, in a sentence explaining that nothing runs
 * it. A grep-shaped reader concludes CI runs the whole gate.
 *
 * Every case below is a fixture string. Nothing here reads `.github/`, so the
 * guard above can be mutation-proved by feeding it a changed workflow rather
 * than by editing a workflow four other people are also editing.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { harnessesReachedBy, yamlCode } from "./tests-execution-reach.js";

const SCRIPTS = new Map([
  ["e2e", "run.js"],
  ["e2e:os", "os-run.js"],
  ["e2e:hub", "hub-run.js"],
  ["e2e:auth", "auth-run.js"],
]);
const LINKS = ["test", "e2e", "e2e:os", "e2e:hub", "e2e:auth"];

const reach = (workflows) =>
  harnessesReachedBy({ workflows, scriptToHarness: SCRIPTS, gateLinks: LINKS });

describe("a mention is not an execution", () => {
  it("blanks a whole-line YAML comment and keeps the line count", () => {
    const y = "jobs:\n  # npm run check is not run here\n  a: b\n";
    assert.equal(yamlCode(y).split("\n").length, y.split("\n").length);
    assert.doesNotMatch(yamlCode(y), /npm run check/);
    assert.match(yamlCode(y), /a: b/);
  });

  it("the shape that is actually in ci.yml does not count as reach", () => {
    /* Copied in shape, not in bytes, from ci.yml:128 — a comment saying that
     * nothing runs the gate. A grep-shaped reader reads this as CI running
     * every link, which would make every harness look gated. */
    const wf = [
      "jobs:",
      "  # was written 2026-08-22 — and then nothing ran it. Not `npm run check`,",
      "  # not any workflow, not any git hook.",
      "  test:",
      "    steps:",
      "      - run: npm test",
    ].join("\n");
    const r = reach(wf);
    assert.equal(r.viaGate, false, "a comment armed the whole gate");
    assert.equal(r.harnesses.size, 0);
  });

  it("does not cut a shell line at a '#', which would blank a real command", () => {
    // `run: |` bodies are shell. Blanking from the first `#` on the line would
    // delete the command beside it and under-report reach — a guard reporting
    // a defect that is not there costs the same trust as missing one.
    const wf = 'jobs:\n  e:\n    steps:\n      - run: deno run -A test/harness/os-run.js # the OS door\n';
    assert.ok(reach(wf).harnesses.has("os-run.js"));
  });
});

describe("the three ways a workflow reaches a harness", () => {
  it("directly, by path", () => {
    const r = reach("      - run: deno run -A test/harness/run.js\n");
    assert.deepEqual([...r.harnesses], ["run.js"]);
    assert.equal(r.viaGate, false);
  });

  it("through its npm script", () => {
    const r = reach("      - run: npm run e2e:os\n");
    assert.deepEqual([...r.harnesses], ["os-run.js"]);
  });

  it("through the gate, which reaches every link", () => {
    for (const line of ["      - run: npm run check\n", "      - run: node bin/check-all.js\n"]) {
      const r = reach(line);
      assert.equal(r.viaGate, true, line);
      assert.deepEqual([...r.harnesses].sort(), ["auth-run.js", "hub-run.js", "os-run.js", "run.js"], line);
    }
  });

  it("a nested harness is not confused with the base one", () => {
    // `e2e:supabase-plane` runs test/harness/supabase-plane/run.js. Reduced to
    // a basename it would read as the base `run.js` and report the one harness
    // CI does run as covering a harness it does not.
    const r = reach("      - run: deno run -A test/harness/supabase-plane/run.js\n");
    assert.deepEqual([...r.harnesses], ["supabase-plane/run.js"]);
    assert.ok(!r.harnesses.has("run.js"));
  });
});

describe("rule 11 — what makes this stop being a reader", () => {
  it("empty input reports no reach, never total reach", () => {
    // The safe direction: an unreadable workflow set must make the guard above
    // fail, not pass. `harnesses` empty fails it; `viaGate` true would pass it.
    const r = reach("");
    assert.equal(r.harnesses.size, 0);
    assert.equal(r.viaGate, false);
  });

  it("a script with no harness adds nothing", () => {
    const r = reach("      - run: npm run deploy:ci\n");
    assert.equal(r.harnesses.size, 0);
  });
});
