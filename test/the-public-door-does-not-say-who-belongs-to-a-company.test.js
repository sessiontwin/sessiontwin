/**
 * THE PUBLIC DOOR DOES NOT SAY WHO BELONGS TO WHICH COMPANY.
 *
 * THE DEFECT (supabase/functions/workspace/index.ts `signup_status`, before
 * 2026-10-07): a public action — no credential needed, the Login banner calls
 * it with the anon key — that answered `canAdmitSignup` for whatever address
 * the body named. `reason: "workspace_member"` for someone in a company,
 * `"signup_invite"` for someone invited, `"admin"` for a platform admin,
 * `"invite_required"` for a stranger. Anyone could ask it whether an address
 * belongs to a company on SessionTwin. Pinned as an existence oracle by wave 2
 * (`two-companies-cannot-reach-each-other-through-any-other-function.test.js`
 * KNOWN_ORACLES); that probe could only show it under company B's three
 * credentials. This file asks with NO credential at all.
 *
 * NOW: an anonymous caller learns whether the plane is invite-only and nothing
 * else, in one reply identical for every address; a signed-in caller learns
 * their OWN admission, for the address Auth verified, never for a typed one.
 *
 * EXECUTED: `test/harness/supabase-plane/public-signup-door-probe.mjs` runs
 * the real handler on the supabase-fake. NOT SIMULATED: the real gateway and
 * the real Auth (the fake verifies a bearer that is an address, and cannot
 * verify the anon key — the real Auth's answer for both).
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED (each run 2026-10-07):
 *   · the handler before this change (judges `body.email` for anyone);
 *   · judge `body.email` only when no bearer is sent (the anon-key caller is
 *     then the oracle);
 *   · answer a signed-in caller about the typed address instead of themselves;
 *   · drop `admission` from the anonymous reply (Login cannot tell "decided
 *     after verification" from an answer that says nothing).
 * WHAT MAKES THIS STOP BEING A CHECK (rule 11): every reply equal because
 * every call failed — refused below by demanding 200 everywhere and by the
 * signed-in arm, which must still tell a member from a stranger; and the
 * probe silently asking about fewer people — refused by counting them.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "public-signup-door-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: ROOT, encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never "held"
}

const PEOPLE = ["owner", "member", "invited", "revoked", "admin", "stranger"];
const ANONYMOUS = ["no header", "anon key", "service token", "cli token"];
const MODES = ["invite_only", "open"];

describe("the probe ran", () => {
  test("deno is installed and the probe printed a result — otherwise NOT_MEASURED", () => {
    assert.ok(denoAvailable, "NOT_MEASURED: deno is not installed, so the door was never called — this file proved nothing");
    assert.ok(r?.modes?.invite_only && r?.modes?.open, "NOT_MEASURED: the probe printed no result");
  });

  test("every anonymous caller asked about every person, in every spelling, in both modes", () => {
    for (const mode of MODES) {
      for (const cred of ANONYMOUS) {
        const asked = Object.keys(r?.modes?.[mode]?.anonymous?.[cred] || {});
        assert.equal(asked.length, PEOPLE.length + 2, `${mode} / ${cred} asked about ${asked}`);
        for (const who of PEOPLE) assert.ok(asked.includes(who), `${mode} / ${cred} never asked about the ${who}`);
      }
    }
  });
});

describe("before the user has signed in, the door says the same thing about every address", () => {
  for (const mode of MODES) {
    test(`${mode}: one reply, 200, for a member, an invited address, an admin and a stranger — under every anonymous caller`, () => {
      const replies = new Set();
      for (const cred of ANONYMOUS) {
        for (const [who, v] of Object.entries(r.modes[mode].anonymous[cred])) {
          assert.equal(v.status, 200, `${mode} / ${cred} / ${who} answered ${v.status}: ${v.text}`);
          replies.add(v.text);
        }
      }
      assert.equal(replies.size, 1,
        `the public door told addresses apart (${mode}):\n${[...replies].join("\n")}`);
    });

    test(`${mode}: that reply names no person's standing — no admitted, no reason`, () => {
      const said = JSON.parse(r.modes[mode].anonymous["anon key"].member.text);
      assert.equal("admitted" in said, false, `an anonymous reply carries admitted: ${JSON.stringify(said)}`);
      assert.equal("reason" in said, false, `an anonymous reply carries reason: ${JSON.stringify(said)}`);
      assert.equal(said.address_judged, false, "a client that sent an address is not told it was not judged");
      assert.equal(said.invite_only, mode === "invite_only");
    });
  }

  test("invite-only: the anonymous reply says admission is decided after the user verifies their email", () => {
    for (const cred of ANONYMOUS) {
      const bare = JSON.parse(r.modes.invite_only.noEmail[cred].text);
      assert.deepEqual(bare, { ok: true, invite_only: true, admission: "after_verification" }, cred);
    }
  });

  test("open: the anonymous reply says sign-up is open, and nothing else", () => {
    for (const cred of ANONYMOUS) {
      assert.deepEqual(JSON.parse(r.modes.open.noEmail[cred].text), { ok: true, invite_only: false, admission: "open" }, cred);
    }
  });

  test("the door writes nothing", () => {
    for (const mode of MODES) assert.equal(r.modes[mode].unchanged, true, `${mode}: signup_status changed a row`);
  });
});

describe("after the user has verified their email, the door answers about them — and only them", () => {
  const expected = {
    owner: [true, "workspace_member"],
    member: [true, "workspace_member"],
    invited: [true, "signup_invite"],
    revoked: [false, "invite_required"],
    admin: [true, "admin"],
    stranger: [false, "invite_required"],
  };

  test("invite-only: a member, an invited address and an admin are admitted; a stranger and a revoked invite are not", () => {
    for (const [who, [admitted, reason]] of Object.entries(expected)) {
      const said = r.modes.invite_only.signedIn[who];
      assert.equal(said.status, 200, who);
      assert.equal(said.body.admission, "decided", who);
      assert.equal(said.body.admitted, admitted, `${who}: ${JSON.stringify(said.body)}`);
      assert.equal(said.body.reason, reason, who);
      assert.deepEqual(said.typedOwn, said.body, `${who} typing their own address got a different answer`);
    }
  });

  test("open: every verified address is admitted", () => {
    for (const who of PEOPLE) assert.equal(r.modes.open.signedIn[who].body.admitted, true, who);
  });

  test("a signed-in caller who names somebody else is answered about themselves, and told the address was not judged", () => {
    for (const mode of MODES) {
      for (const [who, others] of Object.entries(r.modes[mode].signedInAboutOthers)) {
        const own = r.modes[mode].signedIn[who].body;
        for (const [other, v] of Object.entries(others)) {
          assert.equal(v.status, 200);
          assert.equal(v.body.address_judged, false, `${mode}: ${who} asking about ${other}`);
          const { address_judged: _, ...rest } = v.body;
          assert.deepEqual(rest, own, `${mode}: ${who} asking about ${other} learned something about ${other}`);
        }
      }
    }
  });
});
