/**
 * EMPLOYEE CHAT NAMES NO TABLE.
 *
 * Audit F13 (2026-09-29): `_shared/employee-chat.ts` answered a failed chat
 * read or append with 500 `{ error: error.message }`, and a failed `agents`
 * read with a 503 whose sentence ended in the database's own words in
 * parentheses. `employee_chat_list` is readable by every member and by a
 * service token with `workspace:read`. The source guard is extended to this
 * module in `a-server-failure-names-no-table-in-any-handler.test.mjs`; this
 * file EXECUTES the three sites through the real workspace handler via
 * `test/harness/supabase-plane/employee-chat-server-error-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO, "test", "harness", "supabase-plane", "employee-chat-server-error-probe.mjs");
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

describe("employee chat — a failing table, executed", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — every assertion below is NOT_MEASURED");
    assert.ok(r, "the probe printed nothing");
  });

  /* name → [status the failing call answers, reason word it keeps (or null)] */
  const CASES = { list: [500, null], append: [500, null], agent_read: [503, "agent_read_failed"] };

  for (const [name, [status, reason]] of Object.entries(CASES)) {
    it(`${name}: ${status}, the marker in the log and nowhere in the body`, () => {
      const x = r[name];
      assert.equal(x.control.status, 200, `${name}'s control call failed — broken fixture: ${x.control.text}`);
      assert.equal(x.failed.status, status, x.failed.text);
      assert.ok(!x.failed.text.includes(r.marker), `${name} handed the database's sentence to the client: ${x.failed.text}`);
      assert.doesNotMatch(x.failed.text, DB_WORDS);
      const body = JSON.parse(x.failed.text);
      assert.equal(typeof body.error, "string");
      if (reason) assert.equal(body.reason, reason, `${name} lost its reason word`);
      assert.ok(x.failed.log.some((l) => l.includes(r.marker)), `${name}: the detail never reached the log`);
    });
  }
});
