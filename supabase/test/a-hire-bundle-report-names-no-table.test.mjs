/**
 * A HIRE'S BUNDLE REPORT NAMES NO TABLE. Audit 2026-09-29, wave 2 (F5).
 *
 * `a-server-failure-names-no-table.test.mjs` removed the database's sentence
 * from every `error` / `note` / `*_error` key in the workspace handler. One
 * site carried it under a shape that guard cannot see: `hire_agent` pushed
 * `existingSkillsErr.message` into `skills_failed`, a list that /formation
 * prints to the founder line by line ("· Not carried — …"). A failed skills
 * read therefore showed them "permission denied for table skills
 * (public.skills, role authenticator)" on a 200.
 *
 * Executed through the real handler (test/harness/supabase-plane/
 * hire-bundle-read-failure-probe.mjs): the database's sentence goes to the
 * log, the list says what happened in this repository's words.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test/harness/supabase-plane/hire-bundle-read-failure-probe.mjs");

let probe = null;
let denoAvailable = true;
before(() => {
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    probe = JSON.parse(out.trim().split("\n").pop());
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
    else throw err; // a throw inside the probe is a HARNESS defect, not a measurement
  }
});

describe("hire_agent with a template, when the company's skills cannot be read", () => {
  it("the control hire grants the bundle, so the failure below is the only difference", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    assert.equal(probe.control.status, 200);
    assert.ok(probe.control.skills_granted > 0);
    assert.deepEqual(probe.control.skills_failed, []);
  });

  it("the employee is hired and the report says nothing was granted — in words, not the database's", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.failed;
    assert.equal(r.status, 200);
    assert.equal(r.hired, true);
    assert.equal(r.skills_granted, 0);
    assert.equal(r.skills_failed.length, 1);
    const [line] = r.skills_failed;
    assert.match(line, /could not be read — none were granted/);
    assert.doesNotMatch(line, /permission denied|public\.skills|role authenticator/);
    assert.equal(r.marker_in_body, false, "the database's sentence reached the response");
    assert.equal(r.marker_in_log, true, "the database's sentence never reached the function log");
  });
});

describe("the source: nothing pushed into skills_failed is built from .message", () => {
  it("every skillsFailed.push argument is free of .message", () => {
    const code = blankComments(readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8"));
    const pushes = [...code.matchAll(/skillsFailed\.push\(([\s\S]*?)\);/g)].map((m) => m[1]);
    assert.ok(pushes.length >= 5, `only ${pushes.length} skillsFailed.push calls found — the scan lost its subject`);
    for (const arg of pushes) assert.doesNotMatch(arg, /\.message\b/, `skills_failed carries a database sentence: ${arg.trim()}`);
  });
});
