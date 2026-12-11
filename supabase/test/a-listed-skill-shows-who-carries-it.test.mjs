/**
 * A LISTED SKILL SHOWS WHO CARRIES IT. Audit 2026-09-29, wave 2 (F40).
 *
 * The `skills` action reads one page of skills and then the grants beside
 * them — but the grants read was the whole company's, unordered, cut at 500
 * and never said so. With 500 grant rows on skills that are not on the page,
 * a listed skill that IS carried rendered `granted_to: []` — "a skill nobody
 * carries reaches nobody" — while `capped` stayed about the skills page only.
 * That is the lie the handler's own comment names: an empty roster presented
 * as a measured fact.
 *
 * Now the grants read asks only for the listed skills, and a cut that bit is
 * said out loud as `grants_capped`. Executed through the real handler
 * (test/harness/supabase-plane/skills-granted-to-probe.mjs).
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test/harness/supabase-plane/skills-granted-to-probe.mjs");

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

describe("the skills list's granted_to", () => {
  it("grants on skills off the page cannot hide the carrier of a listed one", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.offpage;
    assert.equal(r.status, 200);
    assert.equal(r.listed, 50);
    assert.equal(r.old_on_page, false, "the fixture's old skill landed on the page — the probe measures nothing");
    assert.deepEqual(r.granted_to, [r.carrier], "a carried skill was shown as carried by nobody");
    assert.equal(r.grants_capped, false);
  });

  it("when the grants beside the page are more than one read returns, the cut is said", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.crowded;
    assert.equal(r.status, 200);
    assert.ok(r.grants_shown < r.grants_seeded, "the fixture did not exceed the read — the probe measures nothing");
    assert.equal(r.grants_capped, true, `${r.grants_shown} of ${r.grants_seeded} grants shown and nothing said so`);
  });
});
