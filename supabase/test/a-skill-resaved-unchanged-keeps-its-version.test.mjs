/**
 * A SKILL RE-SAVED UNCHANGED KEEPS ITS VERSION.
 *
 * `skill_create` upserts on (workspace_id, slug) and used to write every time,
 * with `version = existing.version + 1` — so re-saving identical bytes minted
 * version N+1 over identical text. The column comment on `skills.version`
 * promises a bump "when the instruction bytes change", and ACCEPTANCE-23
 * criterion 22's L3 ("the skill's version rose after the ruling") would pass on
 * that nothing. The SPA refuses unchanged saves client-side; any other caller
 * could still do it.
 *
 * Executed through the real handler
 * (test/harness/supabase-plane/skill-resave-unchanged-probe.mjs); the stored
 * row is read back from the fake's tables, not taken from the response.
 *
 * What is NOT an unchanged save, and must still write: a changed body, title or
 * trigger, a RETIRED row re-created with identical bytes (it comes back to
 * "active" — skill-revive-unread-probe relies on that), and a fresh slug.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test/harness/supabase-plane/skill-resave-unchanged-probe.mjs");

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

/** The fixture must be able to tell a bump from no bump, or it measures nothing. */
function seededProperly(r, name) {
  assert.equal(r.status, 200, `${name}: status ${r.status}`);
  assert.ok(r.before && r.before.version >= 1, `${name}: the seeded row has no version — the probe measures nothing`);
  assert.equal(r.before.updated_at, "2020-01-01T00:00:00.000Z", `${name}: the seeded updated_at moved — the probe measures nothing`);
  assert.equal(r.rows, 1, `${name}: ${r.rows} skill rows — an upsert became an insert`);
}

describe("skill_create on an existing slug", () => {
  for (const name of ["same", "same_padded"]) {
    it(`${name}: identical bytes${name === "same_padded" ? " (modulo surrounding whitespace)" : ""} are reported unchanged and write nothing`, (t) => {
      if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
      const r = probe[name];
      seededProperly(r, name);
      assert.equal(r.before.status, "active");
      assert.equal(r.ok, true);
      assert.equal(r.created, false);
      assert.equal(r.after.version, r.before.version, `version ${r.before.version} -> ${r.after.version} over identical text`);
      assert.equal(r.unchanged, true, "an identical re-save was not reported as unchanged");
      assert.equal(r.response_version, r.before.version, "the response carries a version that was not the stored one");
      assert.equal(r.after.updated_at, r.before.updated_at, "updated_at moved — the row was written");
      assert.equal(r.after.body, r.before.body);
      assert.equal(r.after.title, r.before.title);
      assert.equal(r.after.trigger, r.before.trigger);
    });
  }

  it("a changed body is written and the version rises by exactly one", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.body;
    seededProperly(r, "body");
    assert.notEqual(r.after.body, r.before.body, "the changed case did not differ — the probe measures nothing");
    assert.equal(r.after.body, "Short sentences. No adverbs.");
    assert.equal(r.after.version, r.before.version + 1);
    assert.equal(r.response_version, r.before.version + 1);
    assert.equal(r.created, false);
    assert.notEqual(r.unchanged, true);
  });

  for (const [name, field] of [["title", "title"], ["trigger", "trigger"]]) {
    it(`a changed ${field} alone counts as a change`, (t) => {
      if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
      const r = probe[name];
      seededProperly(r, name);
      assert.notEqual(r.after[field], r.before[field], "the changed case did not differ — the probe measures nothing");
      assert.equal(r.after.body, r.before.body, `only the ${field} should differ`);
      assert.equal(r.after.version, r.before.version + 1);
      assert.notEqual(r.unchanged, true);
    });
  }

  it("a RETIRED slug re-created with identical bytes is a real write: back to active, version up", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.retired_same;
    seededProperly(r, "retired_same");
    assert.equal(r.before.status, "retired", "the fixture row was not retired — the probe measures nothing");
    assert.equal(r.after.body, r.before.body, "the bytes must be identical for this case to mean anything");
    assert.equal(r.after.status, "active");
    assert.equal(r.after.retired_at, null);
    assert.equal(r.after.version, r.before.version + 1);
    assert.notEqual(r.unchanged, true, "a revival was called unchanged and wrote nothing");
    assert.equal(r.created, false);
  });
});

describe("skill_create on a fresh slug", () => {
  it("still creates, at version 1", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.fresh;
    assert.equal(r.status, 200);
    assert.equal(r.before, null, "the fixture was not fresh — the probe measures nothing");
    assert.equal(r.created, true);
    assert.notEqual(r.unchanged, true);
    assert.equal(r.after.version, 1);
    assert.equal(r.after.status, "active");
    assert.equal(r.response_version, 1);
  });
});
