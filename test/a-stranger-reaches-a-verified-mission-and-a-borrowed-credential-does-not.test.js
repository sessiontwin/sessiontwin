/**
 * Stage 0, rehearsed in code: `scripts/stranger-journey-check.sh` walks a
 * stranger from the founder's invite to a VERIFIED mission on a throwaway local
 * plane, with a real `morning watch` claiming under THEIR machine credential.
 *
 * A gate is worth only the defects it has been watched refuse, so this file
 * runs it three times:
 *
 *   clean                 must exit 0 — every one of the six steps measured
 *   founder-credential    the FOUNDER approves the stranger's Mac, so the worker
 *                         holds a credential that is the founder's company's.
 *                         The product must never hand the stranger's mission to
 *                         it: the run must go red at step 5 (the claim) and
 *                         must never print PASS
 *   founder-repo          the stranger's mission is aimed at the founder's
 *                         registered repository. The plane must refuse to
 *                         enqueue it: red at step 4, never PASS
 *
 * The clean run is here so the two refusals mean something: a script that
 * failed every time would "refuse" both defects too.
 *
 * NOT_MEASURED (exit 3 — no postgres, deno, python3 or morning worker on this
 * machine) SKIPS, loudly, and is never read as a pass. What the journey does
 * NOT prove — GoTrue, the edge runtime, the hosted plane, a real model — the
 * script prints on every run; see its header and journey.js's.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts/stranger-journey-check.sh");

function journey(plant) {
  const env = { ...process.env };
  delete env.STRANGER_JOURNEY_PLANT;
  if (plant) env.STRANGER_JOURNEY_PLANT = plant;
  const r = spawnSync("bash", [SCRIPT], { cwd: ROOT, env, encoding: "utf8", timeout: 300_000 });
  return { code: r.status, signal: r.signal, out: `${r.stdout || ""}\n${r.stderr || ""}` };
}

/** The account the script prints last: one line per step. */
function stepStates(out) {
  const states = {};
  for (const m of out.matchAll(/^ {2}step (\d) {2}(.+)$/gm)) states[m[1]] = m[2].trim();
  return states;
}

describe("a stranger reaches a verified mission, and a borrowed credential does not", () => {
  test("the gate exists and is executable", () => {
    assert.ok(existsSync(SCRIPT), `${SCRIPT} is missing — Stage 0 has no gate`);
    assert.equal(spawnSync("bash", ["-n", SCRIPT]).status, 0, "the script does not parse");
  });

  let clean = null;
  test("clean: every step is measured and the run exits 0", (t) => {
    clean = journey("");
    if (clean.code === 3) {
      t.skip(`NOT_MEASURED on this machine — ${clean.out.match(/NOT_MEASURED — (.*)/)?.[1] ?? "exit 3"}`);
      return;
    }
    const states = stepStates(clean.out);
    assert.equal(clean.code, 0, `exit ${clean.code}${clean.signal ? ` (${clean.signal})` : ""}\n${clean.out.slice(-4000)}`);
    assert.deepEqual(Object.keys(states).sort(), ["1", "2", "3", "4", "5", "6"], "the account must name all six steps");
    for (const [n, s] of Object.entries(states)) assert.equal(s, "measured, held", `step ${n}: ${s}`);
    assert.match(clean.out, /\nPASS \(local, participant-executed, scripted executor\) — every step measured\.\n/);
    // The label is the truth about what ran; it must never be dropped.
    assert.match(clean.out, /executor: scripted \(morning --demo, cli:\/\/script\)/);
    assert.match(clean.out, /VERDICT {2}PASS \(participant-executed\)/);
    assert.match(clean.out, /INTERVENTIONS {2}\d+ \(a person answered\)/);
  });

  for (const [plant, step, line] of [
    ["founder-credential", "5", /✗ 5\. the worker CLAIMED their mission/],
    ["founder-repo", "4", /✗ 4\. the user starts a machine mission on acme\/billing/],
  ]) {
    test(`planted ${plant}: refused at step ${step}, never PASS`, (t) => {
      const r = journey(plant);
      if (r.code === 3) {
        t.skip(`NOT_MEASURED on this machine — ${r.out.match(/NOT_MEASURED — (.*)/)?.[1] ?? "exit 3"}`);
        return;
      }
      assert.equal(r.code, 1, `a planted run must exit 1 — got ${r.code}\n${r.out.slice(-3000)}`);
      assert.match(r.out, line, `the refusal must be at the step the defect names\n${r.out.slice(-3000)}`);
      assert.match(r.out, new RegExp(`planted ${plant}: REFUSED at step ${step}, as it must be`));
      assert.match(stepStates(r.out)[step] || "", /^RED/, `step ${step} must be RED`);
      assert.doesNotMatch(r.out, /\nPASS \(/, "a planted run printed PASS");
      assert.doesNotMatch(r.out, /THE JOURNEY DID NOT REFUSE/);
    });
  }
});
