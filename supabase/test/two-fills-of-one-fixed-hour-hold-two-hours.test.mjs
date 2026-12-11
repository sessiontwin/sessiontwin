/**
 * TWO FILLS OF ONE FIXED HOUR HOLD TWO HOURS.
 *
 * `social_post_create` with `use_next_slot` is read-then-insert: it reads the
 * posts already booked, asks `nextSlot` for the first free declared hour,
 * and inserts. Two calls arriving together — a double-submit, two tabs, or two
 * employees holding `social:fill_slot` — both read the same booked list, both
 * get the same hour, and both insert. `social_post` had no unique index on the
 * instant (the handler's own comment said so), so two posts went out in the
 * same minute under the company's accounts: the one effect the social header
 * calls unrecallable.
 *
 * The database now arbitrates, the way `missions_dedupe_uq` does for work:
 * a slot-filled post carries the instant it filled in `slot_instant`, a partial
 * unique index holds one scheduled post per filled instant, and the loser of
 * the race takes the next free hour once. A post the user moves by hand gives its
 * filled hour back.
 *
 * EXECUTED: `test/harness/supabase-plane/social-calendar-probe.mjs` (scenario
 * `slotRace`) drives the real handler with two interleaved calls. The fake
 * client models the same partial index by the same name; the migration is
 * read below so the two cannot drift. Interleaving on a real Postgres is
 * NOT_MEASURED here — the index is what makes the answer not depend on it.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const INDEX = "social_post_slot_instant_uq";

function slotRace() {
  const { denoAvailable, results } = planeProbeResults("social-calendar");
  assert.ok(denoAvailable, NOT_MEASURED);
  return results.slotRace;
}

it("control: both fills were accepted", () => {
  assert.deepEqual(slotRace().statuses, [200, 200], JSON.stringify(slotRace()));
});

it("the two posts hold two different hours", () => {
  const R = slotRace();
  assert.equal(R.distinct, 2, "both posts written at " + JSON.stringify(R.instants));
  assert.notEqual(R.slotsUsed[0], R.slotsUsed[1], "both answers named the same hour");
});

it("a post the user moves gives its filled hour back to the calendar", () => {
  const R = slotRace();
  assert.equal(R.movedStatus, 200, JSON.stringify(R));
  assert.equal(R.thirdStatus, 200, JSON.stringify(R));
  assert.equal(R.thirdSlot, R.freedInstant,
    "the hour a moved post filled is still held by it: " + JSON.stringify(R));
  assert.equal(R.afterDistinctScheduled, R.afterScheduled, "two scheduled posts share an instant");
});

it("the database holds one scheduled post per filled instant, by the name the handler reads", () => {
  const sql = readdirSync(join(SUPA, "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .map((f) => readFileSync(join(SUPA, "migrations", f), "utf8"))
    .join("\n");
  assert.match(sql, /add column if not exists slot_instant timestamptz/);
  assert.match(sql, new RegExp(
    `create unique index if not exists ${INDEX}\\s+on public\\.social_post \\(workspace_id, slot_instant\\)\\s+`
      + "where status = 'scheduled' and slot_instant is not null",
  ));
  const ws = readFileSync(join(SUPA, "functions/workspace/index.ts"), "utf8");
  assert.ok(ws.includes(`"${INDEX}"`), "the handler does not recognise the index's violation");
  const fake = readFileSync(join(SUPA, "..", "test/harness/supabase-plane/supabase-fake.js"), "utf8");
  assert.ok(fake.includes(`"${INDEX}"`), "the fake the probe runs on does not model the index");
});
