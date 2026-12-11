/**
 * AN OWNER CANNOT PULL ANOTHER COMPANY'S TEAMMATE INTO THEIR OWN (F84, 2026-09-29).
 *
 * `invite` is gated only by `requireOwnerMutation` — the caller owns THEM
 * company — and then wrote any address into that company's `member_emails`.
 * Nobody asked the invited person. A browser session lands on
 * `workspacesForEmail(email)[0]` (owned first, then membered by `created_at`
 * ascending) and any other `body.workspace_id` is 403
 * ("workspace_id does not match token"). So the owner of an OLDER company who
 * invited a teammate of a younger one moved that teammate's whole session into
 * their company, and no door on the plane lets the teammate leave.
 *
 * Measured before the fix: `teammateBefore: "Probe Co"`,
 * `teammateAfter: "Stranger Co"`, their own company 403.
 *
 * The rule now: a person already reachable in ANOTHER company is not added.
 * One company per person is what the plane already assumes
 * (`src/pages/Onboarding.jsx` — "a session resolves to it by email").
 *
 * EXPECTATION CHANGED 2026-10-07, said explicitly: this file pinned the
 * refusal as 409 `already_in_another_company`. That refusal was itself a
 * cross-tenant existence oracle — any owner could type any address and learn
 * whether that person is in some company — found at runtime by
 * `test/harness/supabase-plane/every-function-across-two-tenants-probe.mjs`.
 * The address is now left out SILENTLY and the reply is the fresh-address
 * reply (byte-compared in
 * `test/a-team-invite-does-not-say-the-user-belongs-to-another-company.test.js`).
 * What this file pins about F84 itself is unchanged and not loosened: nothing
 * is written into the stranger's list, their session stays home, the other
 * owner is not added, the fresh and re-invite controls still hold. The two
 * status assertions now demand the reply NOT differ from a fresh address's —
 * a stricter statement than the 409 was.
 *
 * The probe drives the real handler; nothing below reads source text. The
 * subject is computed at module scope, outside describe(), so a probe that
 * throws fails this file instead of printing `not ok` and exiting 0.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "invite-another-companys-person-probe.mjs");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, not "the door is shut".
    throw err;
  }
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
  });

  it("PREMISE — before any invite the teammate lands on their own company", () => {
    assert.equal(r.teammateBefore, "Probe Co", "the fixture is broken, not the door");
  });
});

describe("a stranger's invite does not move a teammate", () => {
  it("the invite for another company's teammate answers exactly what a fresh address gets — no refusal names them", () => {
    assert.deepEqual(
      { status: r.captureTry.status, error: r.captureTry.error, reason: r.captureTry.reason, already_member: r.captureTry.already_member },
      { status: r.fresh.status, error: r.fresh.error, reason: r.fresh.reason, already_member: r.fresh.already_member },
      `the stranger can tell this address belongs to a company: ${JSON.stringify(r.captureTry)} vs fresh ${JSON.stringify(r.fresh)}`,
    );
  });

  it("and writes nothing into the stranger's member list", () => {
    assert.equal(r.strangerCoHoldsTeammate, false, "the teammate was written into Stranger Co");
  });

  it("so their session still lands on the company the user works in", () => {
    assert.equal(
      r.teammateAfter,
      "Probe Co",
      "a stranger's invite moved an existing teammate's session into the stranger's company",
    );
    assert.equal(r.teammateReadsHerRealCompany.status, 200, JSON.stringify(r.teammateReadsHerRealCompany));
  });

  it("the owner of another company is not added either — and is not named as one", () => {
    assert.deepEqual(r.ownerTry, r.fresh, `${JSON.stringify(r.ownerTry)} vs fresh ${JSON.stringify(r.fresh)}`);
    assert.equal(r.strangerCoHoldsOtherOwner, false);
  });
});

describe("CONTROLS — the invite door still opens", () => {
  it("an address that belongs to no company is added", () => {
    assert.equal(r.fresh.status, 200, JSON.stringify(r.fresh));
    assert.equal(r.fresh.already_member, false);
    assert.equal(r.strangerCoHoldsFresh, true, "a fresh address was not written — the fix refuses everything");
  });

  it("re-inviting their own teammate is still the idempotent 200", () => {
    assert.equal(r.reinvite.status, 200, JSON.stringify(r.reinvite));
    assert.equal(r.reinvite.already_member, true);
    assert.ok(r.probeCoMembers.includes("teammate@example.com"));
  });
});
