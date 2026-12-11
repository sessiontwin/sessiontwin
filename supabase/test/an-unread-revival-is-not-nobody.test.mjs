/**
 * AN UNREAD REVIVAL IS NOT "NOBODY CARRIES IT". Audit 2026-09-29, wave 2
 * (F205).
 *
 * Re-creating a retired skill revives the bindings `skill_retire` never cut.
 * When the read that counts them fails, `grants_revived` is rightly omitted —
 * but `next` treated the unread count like zero and told the founder "Grant
 * it to an employee — a skill nobody carries reaches nobody", about a skill
 * three employees pick up on their next claim. The one consequence this block
 * exists to announce was announced as its opposite.
 *
 * Three arms now: read and some → back in force; read and none, or a new
 * slug → grant it; unread → say it could not be read. Executed through the
 * real handler (test/harness/supabase-plane/skill-revive-unread-probe.mjs).
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test/harness/supabase-plane/skill-revive-unread-probe.mjs");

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

describe("skill_create on a retired slug", () => {
  it("read: three former carriers are named as back in force", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    assert.equal(probe.read.status, 200);
    assert.equal(probe.read.grants_revived, 3);
    assert.match(probe.read.next, /^Back in force/);
  });

  it("unread: the count is omitted and the sentence does not say nobody carries it", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.unread;
    assert.equal(r.status, 200);
    assert.equal(r.has_grants_revived, false, "an unread count must be omitted, never 0");
    assert.doesNotMatch(r.next, /nobody carries/, `an unread count was told as nobody: ${r.next}`);
    assert.match(r.next, /could not be read/);
  });

  it("a slug that never existed: grant it — nobody carries it yet", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    assert.equal(probe.fresh.created, true);
    assert.equal(probe.fresh.has_grants_revived, false);
    assert.match(probe.fresh.next, /^Grant it to an employee/);
  });
});
