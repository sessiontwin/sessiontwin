/**
 * A RETIRED EMPLOYEE'S CHAT STAYS ON THE RECORD.
 *
 * Audit F14 (2026-09-29): `retire_agent` tells them "the row, its missions,
 * chat and grants stay on the record", but `resolveWorkspaceAgent` refused
 * every chat call for an archived agent — `employee_chat_list` answered 400
 * "agent is not active", and the Verdict line for a mission that finished
 * after the retire was refused and silently dropped (verify ignores it).
 *
 * Reads and the system Verdict line now accept a retired employee; a founder
 * APPEND still requires a live one (nobody is there to read it).
 * Through `test/harness/supabase-plane/retired-employee-chat-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO, "test", "harness", "supabase-plane", "retired-employee-chat-probe.mjs");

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

describe("employee chat — a retired employee", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — every assertion below is NOT_MEASURED");
    assert.ok(r, "the probe printed nothing");
  });

  it("CONTROL — an active employee: list, append and the Verdict line all land", () => {
    assert.equal(r.active.list.status, 200);
    assert.equal(r.active.list.messages, 1);
    assert.equal(r.active.append.status, 200);
    assert.equal(r.active.verdictLine.ok, true);
    assert.equal(r.active.verdictLine.systemRows, 1);
  });

  it("their chat history is still readable after the user is retired", () => {
    assert.equal(r.archived.list.status, 200, `retired chat unreadable: ${JSON.stringify(r.archived.list)}`);
    assert.equal(r.archived.list.messages, 1);
  });

  it("a Verdict for their mission still reaches their thread", () => {
    assert.equal(r.archived.verdictLine.ok, true, `the Verdict line was refused: ${r.archived.verdictLine.error}`);
    assert.equal(r.archived.verdictLine.systemRows, 1);
  });

  it("a founder message to a retired employee is still refused — nobody is there to read it", () => {
    assert.equal(r.archived.append.status, 400);
    assert.match(r.archived.append.error, /not active/);
  });
});
