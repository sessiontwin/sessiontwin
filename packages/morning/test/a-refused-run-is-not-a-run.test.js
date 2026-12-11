/**
 * A REFUSED RUN IS NOT A RUN.
 *
 * Measured on this machine 2026-08-11: `morning usage` printed
 *
 *     Free — 4/3 runs this month (0 left)
 *
 * while the server's own Workspace row said `runs_this_month: 2`. Two of those
 * four were attempts that were REFUSED and never started anything — because
 * `recordRun()` incremented the counter and saved it BEFORE comparing it to the
 * cap, and returned the refusal afterwards without giving it back. Every retry
 * past the limit dug deeper: 4 of 3, then 5 of 3.
 *
 * The cloud half of this system already learned the lesson —
 * `sessiontwin/test/a-run-is-charged-once-per-mission.test.js` is titled "the
 * founder is charged for missions, not for attempts to create one", and the
 * Super Agent tick releases its reservation when a delegation creates nothing.
 * The LOCAL meter never got the same treatment, and it is the one the founder
 * actually reads.
 *
 * Two properties, and the second is the one that was wrong:
 *   · a run that starts is counted, once;
 *   · a run that is refused is not counted at all.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";

const HOME = process.env.HOME;
const LICENSE = process.env.MORNING_LICENSE;
const SECRET = process.env.MORNING_LICENSE_SECRET;
let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "morning-meter-"));
  process.env.HOME = dir;
  delete process.env.MORNING_LICENSE;      // free tier, deliberately
});
afterEach(() => {
  process.env.HOME = HOME;
  if (LICENSE) process.env.MORNING_LICENSE = LICENSE;
  else delete process.env.MORNING_LICENSE;
  if (SECRET === undefined) delete process.env.MORNING_LICENSE_SECRET;
  else process.env.MORNING_LICENSE_SECRET = SECRET;
  rmSync(dir, { recursive: true, force: true });
});

async function freshLicense() {
  return import(`../lib/license.js?meter-${Math.random().toString(36).slice(2)}`);
}

function statePath() {
  return join(dir, ".morning", "state.json");
}

describe("the free meter counts work, not attempts", () => {
  it("each allowed run is counted exactly once", async () => {
    const lic = await freshLicense();
    const seen = [];
    for (let i = 0; i < lic.FREE_RUNS; i += 1) {
      const r = lic.recordRun();
      assert.equal(r.ok, true, `run ${i + 1} of the allowance was refused`);
      seen.push(r.used);
    }
    assert.deepEqual(seen, [1, 2, 3].slice(0, lic.FREE_RUNS));
    assert.equal(lic.usage().remaining, 0);
  });

  it("the refusal past the cap writes NOTHING — and repeats do not dig deeper", async () => {
    const lic = await freshLicense();
    for (let i = 0; i < lic.FREE_RUNS; i += 1) assert.equal(lic.recordRun().ok, true);

    const before = readFileSync(statePath(), "utf8");
    for (let i = 0; i < 5; i += 1) {
      const refused = lic.recordRun();
      assert.equal(refused.ok, false, "a run past the cap was allowed");
      assert.equal(refused.used, lic.FREE_RUNS, "a refused attempt was counted");
      assert.match(refused.error, /free tier/);
    }
    assert.equal(readFileSync(statePath(), "utf8"), before,
      "a refused run changed the stored count");
  });

  it("usage never reports more used than the limit it is compared against", async () => {
    const lic = await freshLicense();
    for (let i = 0; i < lic.FREE_RUNS + 4; i += 1) lic.recordRun();
    const u = lic.usage();
    assert.ok(u.used <= u.limit, `usage reported ${u.used}/${u.limit}`);
    assert.equal(u.remaining, 0);
  });

  it("a machine carrying an inflated count from BEFORE the fix stops printing it", async () => {
    // The state this machine was actually in when the defect was found: 4 of 3.
    const lic = await freshLicense();
    lic.recordRun();                       // create the file with the real shape
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(dir, ".morning"), { recursive: true });
    const s = JSON.parse(readFileSync(statePath(), "utf8"));
    const mk = Object.keys(s.runs)[0];
    s.runs[mk] = lic.FREE_RUNS + 1;
    writeFileSync(statePath(), JSON.stringify(s));

    const u = lic.usage();
    assert.equal(u.used, lic.FREE_RUNS, "the inflated count is still being asserted to the founder");
    assert.equal(u.remaining, 0);
    // The stored state is deliberately NOT rewritten: this fixes the claim, not
    // the history. Rewriting a user's usage record to make a display tidy would
    // be the product editing its own evidence.
    assert.equal(JSON.parse(readFileSync(statePath(), "utf8")).runs[mk], lic.FREE_RUNS + 1);
  });

  it("NEGATIVE CONTROL — a paid machine is never metered at all", async () => {
    const lic = await freshLicense();
    for (let i = 0; i < lic.FREE_RUNS + 3; i += 1) lic.recordRun();
    assert.equal(lic.recordRun().ok, false, "fixture is not on the free tier");

    /* A key that really validates: morn_ + 32 hex body + 16 hex HMAC under
     * the signing secret (lib/license.js validLicense). This control used to
     * pass "morn_" + 40 hex with no secret, which never validated, and then
     * returned early "key shape rejected" — so it asserted nothing on every
     * run, and deleting the paid bypass from recordRun passed it (audit F140).
     * A control that cannot run is a failure, not a skip. */
    process.env.MORNING_LICENSE_SECRET = "test-signing-secret";
    const body = "a".repeat(32);
    const mac = createHmac("sha256", "test-signing-secret").update(`morning-v1:${body}`).digest("hex").slice(0, 16);
    process.env.MORNING_LICENSE = `morn_${body}${mac}`;
    const paid = await freshLicense();
    assert.equal(paid.isPaid(), true, "HARNESS: the key did not validate — the control would not run");
    for (let i = 0; i < paid.FREE_RUNS + 3; i += 1) {
      const r = paid.recordRun();
      assert.equal(r.ok, true, `paid run ${i + 1} was refused: ${r.error}`);
      assert.equal(r.paid, true);
      assert.equal(r.remaining, Infinity);
    }
  });

  it("the cap is read before anything is written — asserted against the source", () => {
    /* The defect was an ORDER, and an order is what a later edit reverses by
     * accident. Read it out of the file rather than trusting the behaviour
     * tests above to notice a subtle reordering. */
    const src = readFileSync(new URL("../lib/license.js", import.meta.url), "utf8");
    const fn = src.slice(src.indexOf("export function recordRun"));
    const body = fn.slice(0, fn.indexOf("\n}"));
    const capCheck = body.indexOf(">= FREE_RUNS");
    const firstSave = body.indexOf("saveState(");
    assert.ok(capCheck > -1, "recordRun no longer compares against the cap");
    assert.ok(firstSave > -1, "recordRun no longer saves anything");
    assert.ok(capCheck < firstSave, "recordRun writes before it checks the cap again");
  });
});
