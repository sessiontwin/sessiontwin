/**
 * THE DOOR SAYS WHAT IT IS BEFORE THE USER KNOCKS.
 *
 * AUDIT row 1 ("Get in"), scored 0 on 2026-09-17: "the landing's Sign in CTA
 * never says invite-only before the user types". Public signup is closed — the login
 * page reads `signup_status` and says so — but a stranger learnt that only
 * after clicking a button that looked like every other product's front door.
 * Being told "no" after arriving is the shape of a waitlist that wasted your
 * time; being told at the door is a fact you can act on.
 *
 * WHAT THIS PROVES: both landing CTAs name the door's kind beside the verb,
 * the page says in one sentence how an account is opened, and the built
 * artifact carries it too — the source is not the thing that ships.
 *
 * WHAT IT DOES NOT PROVE: that the plane is actually invite-only. That is
 * `signup_status` on the live plane, which this container cannot reach
 * (NOT_MEASURED), and the login door's own five states grade the answer it
 * gets.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readBuilt, LANDING_SETTLED } from "./built-dist.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "public/clearline-landing-v4.html"), "utf8");

const CTAS = ["header-cta", "hero-cta-primary"];

describe("the landing's front door", () => {
  it("every Sign in CTA says the door is invite-only, right there", () => {
    for (const id of CTAS) {
      const at = SRC.indexOf(`id="${id}"`);
      assert.ok(at > 0, `${id} is gone from the landing`);
      const cta = SRC.slice(at, at + 220);
      assert.match(cta, /Sign in/, `${id} no longer offers the door at all`);
      assert.match(cta, /invite&nbsp;only/i, `${id} invites a stranger to click without saying what kind of door it is`);
    }
  });

  it("and one sentence says how an account is actually opened", () => {
    assert.match(SRC, /Accounts are opened by us, one at a time/);
    assert.match(SRC, /this door will say so rather than take your details/);
  });

  it("the BUILT landing carries it — the source is not what ships", () => {
    const built = readBuilt("index.html", { settled: LANDING_SETTLED });
    for (const id of CTAS) {
      const at = built.indexOf(`id="${id}"`);
      assert.ok(at > 0, `${id} is not in the built landing`);
      assert.match(built.slice(at, at + 220), /invite&nbsp;only/i,
        `${id} says invite-only in the source and not in the artifact`);
    }
    assert.match(built, /Accounts are opened by us, one at a time/);
  });

  it("it does not promise a waitlist, a queue or a date — none of those exist", () => {
    /* §38: the honest sentence is "we open them one at a time". A "join the
     * waitlist" would be a mechanism nobody built, and "soon" is a date. */
    const at = SRC.indexOf("Accounts are opened by us");
    const block = SRC.slice(at - 200, at + 400);
    assert.doesNotMatch(block, /waitlist|join the queue|coming soon|early access/i);
  });
});
