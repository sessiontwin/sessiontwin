/**
 * "SCHEDULED" SAYS WHAT WILL HAPPEN TO THE POST — FROM THE ROWS, NOT A FIXED STRING.
 *
 * `social_post_create` answered every founder who had a Social lead with
 * "Scheduled. Publishing needs a connected account." — whether or not an
 * account was connected, because the handler never read `social_account` on
 * that path. With LinkedIn connected and a lead on the calendar, the SPA toast
 * (`OS.runtime.jsx` handleSchedulePost → `setToast(res.next)`) told them
 * something false about their own setup (§38).
 *
 * The sentence is now the clock's own verdict on the post the user just wrote:
 * `decidePublish` over the accounts read at that moment, the same rule
 * `social_publish_due` applies at the hour. A connected account says it goes
 * out; a missing or dead one is named; a deployment with no publisher says
 * so; an accounts read that failed says it could not tell — the post is
 * already saved, so a failed read never refuses it.
 *
 * EXECUTED: `test/harness/supabase-plane/social-calendar-probe.mjs` (scenario
 * `createNext`). `denoAvailable: false` is NOT_MEASURED, never a quiet pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";

function createNext() {
  const { denoAvailable, results } = planeProbeResults("social-calendar");
  assert.ok(denoAvailable, NOT_MEASURED);
  return results.createNext;
}

it("control: every case saved its post", () => {
  for (const [name, r] of Object.entries(createNext())) {
    assert.equal(r.status, 200, `${name}: ${JSON.stringify(r)}`);
    assert.equal(r.posts, 1, `${name}: ${JSON.stringify(r)}`);
  }
});

it("with LinkedIn connected the user is not told publishing needs a connected account", () => {
  const r = createNext().connected;
  assert.doesNotMatch(String(r.next), /needs a connected account/i, r.next);
  assert.match(String(r.next), /^Scheduled\. It goes out on linkedin at its time\.$/, r.next);
});

it("with nothing connected, the network the user must connect is named", () => {
  const r = createNext().notConnected;
  assert.match(String(r.next), /^Scheduled\./, r.next);
  assert.match(String(r.next), /connect linkedin/i, r.next);
});

it("a connected-then-expired account is named as needing reconnecting", () => {
  const r = createNext().needsReconnect;
  assert.match(String(r.next), /linkedin needs reconnecting/i, r.next);
});

it("a deployment with no publisher says nothing can go out", () => {
  const r = createNext().noPublisher;
  assert.match(String(r.next), /No publisher is configured/, r.next);
});

it("an accounts read that failed says it could not tell, and is not an account state", () => {
  const r = createNext().accountsUnread;
  assert.match(String(r.next), /could not be read/i, r.next);
  assert.doesNotMatch(String(r.next), /connect linkedin|goes out on/i, r.next);
});
