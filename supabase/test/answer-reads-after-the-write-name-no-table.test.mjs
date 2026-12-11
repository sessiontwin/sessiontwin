/**
 * THE READS `answer` MAKES AFTER THE ANSWER IS WRITTEN NAME NO TABLE.
 *
 * Audit F12 (2026-09-29): `answer` was converted to `internalError` for its
 * 500s, but two later reads still handed the client the database's sentence —
 * `twin_read_error` on a 200 (the Twin history read failed) and
 * `answer_read_error` on a 409 (the CAS lost, and the re-read failed). The
 * source guard in `a-server-failure-names-no-table-in-any-handler.test.mjs`
 * could not see either line; it is widened there. This file EXECUTES both
 * through `test/harness/supabase-plane/answer-read-failure-probe.mjs`.
 *
 * Both keys stay: a withheld Twin report and an unknown winning answer are
 * still said, in this repository's words, and the detail goes to the log.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO, "test", "harness", "supabase-plane", "answer-read-failure-probe.mjs");
const DB_WORDS = /permission denied|relation |does not exist|constraint/;

/* Computed at module top level, never inside describe(): on Node 22 a throw
 * inside a describe body prints `not ok` and still exits 0. */
let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, not a pass
}

describe("answer — a read after the write fails", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — every assertion below is NOT_MEASURED");
    assert.ok(r, "the probe printed nothing");
  });

  it("CONTROLS — nothing failing: a 200 with a Twin report; a lost CAS: 409 naming the winning answer", () => {
    assert.equal(r.control.status, 200);
    assert.ok(JSON.parse(r.control.text).twin, r.control.text);
    assert.equal(r.lost_cas_control.status, 409);
    assert.equal(JSON.parse(r.lost_cas_control.text).answer, "deny", r.lost_cas_control.text);
  });

  it("the Twin history read fails: 200, twin null, twin_read_error in this repository's words", () => {
    const x = r.twin_history_read;
    assert.equal(x.status, 200);
    const body = JSON.parse(x.text);
    assert.equal(body.twin, null);
    assert.equal(typeof body.twin_read_error, "string");
    assert.ok(!x.text.includes(r.marker), `twin_read_error carried the database's sentence: ${body.twin_read_error}`);
    assert.doesNotMatch(x.text, DB_WORDS);
    assert.ok(x.log.some((l) => l.includes(r.marker)), "the detail never reached the log");
  });

  it("the re-read after a lost CAS fails: 409, answer null, answer_read_error in this repository's words", () => {
    const x = r.lost_cas_reread;
    assert.equal(x.status, 409);
    const body = JSON.parse(x.text);
    assert.equal(body.answer, null);
    assert.equal(typeof body.answer_read_error, "string");
    assert.ok(!x.text.includes(r.marker), `answer_read_error carried the database's sentence: ${body.answer_read_error}`);
    assert.doesNotMatch(x.text, DB_WORDS);
    assert.ok(x.log.some((l) => l.includes(r.marker)), "the detail never reached the log");
  });
});
