/**
 * A POST AN EMPLOYEE PUT INTO THEIR HOUR CAN GO OUT — AND ONLY THEIR HOUR.
 *
 * THE DEFECT (audit F46). The 2026-09-06 FOUNDER RULING lets a machine carrying
 * `social:fill_slot` write a post into an hour the founder declared. A service
 * token carries no user, so `social_post_create` wrote `created_by: null`, and
 * when the hour arrived `decidePublish` blocked the post for ever — "No founder
 * approval on record for this post — it was not scheduled by a person" — after
 * the create had answered "Scheduled.". Dead the day the mint lands.
 *
 * CTO DECISION: a post a machine produced from a slot the founder created is
 * attributed to the person who created that slot (the slot is their standing
 * instruction), so the clock treats it as scheduled by a person. A post with no
 * human-created slot behind it stays blocked.
 *
 * EXECUTED through the real handler: test/harness/supabase-plane/social-slot-fill-probe.mjs.
 * The unit half pins `nextSlot`, the function that names WHICH slot an instant
 * came from.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test", "harness", "supabase-plane", "social-slot-fill-probe.mjs");

let probe = null;
let denoAvailable = true;
before(() => {
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
    });
    probe = JSON.parse(out.trim().split("\n").pop());
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
    else throw err; // a throw inside the probe is a HARNESS defect, not a measurement
  }
});

describe("the clock and a slot-filled post", () => {
  it("a post filled into a slot the founder created is theirs, and the clock does not block it", (t) => {
    if (!denoAvailable) { t.skip("deno is not installed — NOT_MEASURED"); return; }
    const r = probe.founder_slot;
    assert.equal(r.create_status, 200, r.create_error || "");
    assert.equal(r.created_by, "u-founder@example.com", "attributed to the person who created the slot");
    /* Past the policy: the clock went on to publish it. (The fixture's account
     * holds no real sealed token, so the publish itself fails "reconnect" —
     * that is the credential's verdict, not the policy's.) */
    assert.notEqual(r.post_status, "blocked", `blocked: ${JSON.stringify(r.tick_results)}`);
    assert.ok(r.tick_results.every((x) => x.status !== "blocked"), JSON.stringify(r.tick_results));
  });

  it("a post with no human-created slot behind it stays blocked", (t) => {
    if (!denoAvailable) { t.skip("deno is not installed — NOT_MEASURED"); return; }
    const r = probe.no_person;
    assert.equal(r.create_status, 200, r.create_error || "");
    assert.equal(r.created_by, null);
    assert.equal(r.post_status, "blocked");
    assert.equal(r.publishes, 0);
  });
});

describe("nextSlot names the slot an instant came from", () => {
  it("returns the next instant, and the slot that produced it", async () => {
    const slot = await import(pathToFileURL(join(ROOT, "functions/_shared/social-slot-edge.ts")).href);
    const mine = { id: "s-mine", weekday: 1, hour: 9, minute: 0, timezone: "UTC", active: true, created_by: "u-1" };
    const other = { id: "s-other", weekday: 2, hour: 9, minute: 0, timezone: "UTC", active: true, created_by: null };
    const after = "2026-08-24T12:00:00Z"; // a Monday; weekday 1 is Tuesday
    const next = slot.nextSlot([mine, other], after);
    /* Debt D2 (2026-09-29): this line compared `.at` with the removed
     * `nextSlotTime` wrapper — which returned `nextSlot(...).at`, i.e. itself.
     * The instant is pinned outright below. */
    assert.equal(typeof next.at, "string");
    assert.equal(next.at, "2026-08-25T09:00:00.000Z");
    assert.equal(next.slot.id, "s-mine");
    assert.equal(slot.nextSlot([], after), null);
  });

  it("when two slots name one instant, the one a person created is the one cited", async () => {
    const slot = await import(pathToFileURL(join(ROOT, "functions/_shared/social-slot-edge.ts")).href);
    const orphan = { id: "s-orphan", weekday: 1, hour: 9, minute: 0, timezone: "UTC", active: true, created_by: null };
    const theirs = { id: "s-theirs", weekday: 1, hour: 9, minute: 0, timezone: "UTC", active: true, created_by: "u-1" };
    assert.equal(slot.nextSlot([orphan, theirs], "2026-08-23T12:00:00Z").slot.id, "s-theirs");
  });
});
