// The self-critique is sent as verify evidence. Every line of it must be true
// of what the ledger and git actually recorded, not of what was proposed.
//
// Found 2026-09-28 by audit:
//   F220 — `testAndBuildCommands` was built from EffectProposed only. A
//          test.run the runtime DENIED (budget, twin, policy, a human) never
//          started, yet the document said "every contract outcome was
//          executed at least once by the participant" and counted it under
//          "commands run".
//   F221 — when `git diff <baseRev> HEAD` failed (history rewritten, shallow
//          clone, git error), the header named `<baseRev>..HEAD` and the body
//          said "no base revision recorded". The revision was recorded; the
//          diff failed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { writeSelfCritique } from "../lib/self-critique.js";

const made = [];
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function repo() {
  const d = mkdtempSync(join(tmpdir(), "sc-happened-"));
  made.push(d);
  execFileSync("git", ["init", "-q"], { cwd: d });
  execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "base"], { cwd: d });
  return d;
}

const CREATED = { type: "MissionCreated", payload: { goal: "fix it", contract: { outcomes: [{ id: "tests", run: "npm test" }] } } };
const PROPOSED = { type: "EffectProposed", payload: { id: "e1", kind: "test.run", target: { command: "npm test" } } };

test("a test.run the runtime DENIED is not reported as executed by the participant", () => {
  const out = writeSelfCritique(repo(), {
    events: [CREATED, PROPOSED, { type: "EffectDenied", payload: { id: "e1", rule: "budget", reason: "exhausted" } }],
  });
  const doc = readFileSync(out.absPath, "utf8");
  assert.doesNotMatch(doc, /every contract outcome was executed at least once/,
    "the denied `npm test` never ran, yet the document says every outcome was executed");
  const notChecked = doc.slice(doc.indexOf("## Not checked by the worker"), doc.indexOf("## Cost"));
  assert.match(notChecked, /tests: `npm test`/, "the denied outcome must be listed as not checked");
  assert.doesNotMatch(doc, /commands run:/, "a proposal is not a command run");
  assert.match(doc, /- test\.run: 1 proposed \(0 run, 1 refused\)/);
});

test("a test.run that started still counts as executed", () => {
  const out = writeSelfCritique(repo(), {
    events: [CREATED, PROPOSED, { type: "EffectStarted", payload: { id: "e1" } }],
  });
  const doc = readFileSync(out.absPath, "utf8");
  assert.match(doc, /every contract outcome was executed at least once/);
  assert.match(doc, /- test\.run: 1 proposed \(1 run, 0 refused\)/);
});

test("a recorded base revision git cannot diff is not reported as 'no base revision recorded'", () => {
  const rev = "0123456789abcdef0123456789abcdef01234567";
  const out = writeSelfCritique(repo(), {
    events: [{ type: "MissionCreated", payload: { goal: "g", baseRev: rev, contract: {} } }],
  });
  const doc = readFileSync(out.absPath, "utf8");
  assert.doesNotMatch(doc, /no base revision recorded/,
    "header names 0123…..HEAD, body says no base revision was recorded");
  assert.match(doc, new RegExp(`NOT_MEASURED — git could not diff ${rev}\\.\\.HEAD`));
});

test("a mission with no base revision still says exactly that", () => {
  const out = writeSelfCritique(repo(), {
    events: [{ type: "MissionCreated", payload: { goal: "g", contract: {} } }],
  });
  assert.match(readFileSync(out.absPath, "utf8"), /files changed \(base revision not recorded\):\n- \(not measured — no base revision recorded\)/);
});
