/**
 * M0-4 — landing copy = app copy.
 *
 * The landing page already tells the truth: Cursor is Blocked, the overnight
 * night has never run, no customer count is invented. Existing tests pin those
 * as *strings*. That is not the same as pinning them to the facts.
 *
 * The gap this closes: `phase5-tip-ready` asserts the landing says "Cursor
 * stays Blocked until LIVE-PROVEN" and `machine-tools.js` separately sets
 * CURSOR_LIVE_PROVEN = false. Nothing ties the two together. Flip the flag to
 * true and every suite stays green while the page keeps telling a stranger
 * that Cursor is Blocked — the page and the code disagree and no gate notices.
 * That is the same shape as the inverted verdict gate found on 2026-08-21: a
 * claim that certifies itself because nothing checks it against the world.
 *
 * So these bind, in both directions:
 *   landing says Blocked   <->  CURSOR_LIVE_PROVEN === false
 *   landing says "Not yet" <->  no qualifying night is claimed anywhere
 *   landing invents no customer count
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CURSOR_LIVE_PROVEN } from "../base44/shared/machine-tools.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const landing = readFileSync(join(root, "public/clearline-landing-v4.html"), "utf8");

describe("the landing cannot outrun the code", () => {
  it("the Cursor sentence follows the flag, in both directions", () => {
    const saysBlocked = /Cursor stays Blocked until LIVE-PROVEN/.test(landing);

    if (CURSOR_LIVE_PROVEN === false) {
      assert.equal(
        saysBlocked,
        true,
        "CURSOR_LIVE_PROVEN is false, so the landing must still say Cursor is Blocked",
      );
    } else {
      assert.equal(
        saysBlocked,
        false,
        "CURSOR_LIVE_PROVEN was flipped to true but the landing still tells strangers " +
          "Cursor is Blocked — the page and the code disagree. Update the landing in the " +
          "same change as the flip, and only with D2.6 evidence behind it.",
      );
    }
  });

  it("the overnight answer stays 'not yet' until a night actually runs", () => {
    // The FAQ is allowed to say the loop closed once. It is not allowed to
    // promote that into a night.
    assert.match(
      landing,
      /Can I really leave it overnight\?[\s\S]{0,80}Not yet\./,
      "the overnight FAQ must open with 'Not yet.' — no qualifying night has run",
    );
    assert.match(landing, /a qualifying night has never run/);
    assert.match(landing, /[Oo]nce is not a night/);
    assert.doesNotMatch(
      landing,
      /(leave|walk away from) it overnight\.|works? (all night|while you sleep)|wake up to/i,
      "the landing may not promise a night the machine has never worked",
    );
  });

  it("no customer count is invented", () => {
    assert.match(landing, /invents no customer count/);
    assert.doesNotMatch(
      landing,
      /trusted by|join \d|\d+\+? (users|teams|companies|engineers|developers)|our customers/i,
      "no user, team, or customer count until one exists",
    );
  });
});
