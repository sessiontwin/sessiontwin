/**
 * A DELETE REFUSAL SPEAKS THE FOUNDER'S WORDS, NOT THE API'S.
 *
 * Settings → Delete company shows `${error} — ${do}` from `delete_workspace`
 * verbatim (`src/lib/os-api.js` deleteCompany). Until this file, a typo in the
 * company name read:
 *
 *     confirm must be the company name, typed exactly as Settings shows it —
 *     Send the company name as `confirm` — character for character
 *
 * and a running mission read "… — cancel_mission (or let it finish), then
 * delete". A field name in backticks and a function name the user has no button
 * for are the plane talking to a client, on the one screen where a founder is
 * about to do the most destructive thing the product allows.
 *
 * WHAT IS GRADED, ON THE REAL HANDLER: `workspace-deletion-probe.mjs` drives
 * `workspace/index.ts` under Deno against the fake plane (same probe as
 * a-deleted-company-leaves-one-row-saying-so.test.mjs). The refusal bodies are
 * the handler's own output, not a fixture of what it is believed to say.
 *
 *   · the typo refusal says exactly what the founder asked for;
 *   · the running-mission refusal NAMES the mission (its title, seeded
 *     "still running") and links it (built from mission_id), and says where
 *     the stop is: Work → Stop this mission, or let it finish;
 *   · neither carries a backtick, the `confirm` field name, or cancel_mission;
 *   · the reason codes and status codes are unchanged — clients branch on them.
 *
 * CONTROL: the refusals still REFUSE. A copy change that turned a 409 into a
 * 200 would make every word assertion here vacuous, so status and reason are
 * pinned first, and nothing moved (asserted again in the sibling file).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { workspaceDeletionProbeResults } from "./lib/workspace-deletion-probe.mjs";

const { denoAvailable, results } = workspaceDeletionProbeResults();

const TYPO_ERROR = "That doesn't match the company name — type it exactly as shown above.";

/** What the user reads: deleteCompany joins them as `${error} — ${do}`. */
const shown = (body) => [body?.error, body?.do].filter((s) => typeof s === "string").join(" — ");

function assertFounderWords(text, who) {
  assert.ok(text.length > 0, `${who}: the refusal said nothing`);
  assert.doesNotMatch(text, /`/, `${who}: a backtick reached them — ${text}`);
  assert.doesNotMatch(text, /\bconfirm\b/i, `${who}: the API field name reached them — ${text}`);
  assert.doesNotMatch(text, /cancel_mission/, `${who}: a function name reached them — ${text}`);
  assert.doesNotMatch(text, /\b[a-z]+_[a-z_]+\b/, `${who}: a snake_case identifier reached them — ${text}`);
}

describe("the probe ran", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — every executed assertion below is NOT_MEASURED, not passing.");
  });
});

describe("a typo in the company name", () => {
  it("still refuses: 400 confirm_mismatch, for a wrong name and for no name", () => {
    for (const who of ["wrongConfirm", "noConfirm"]) {
      assert.equal(results[who].status, 400, who);
      assert.equal(results[who].body.reason, "confirm_mismatch", who);
    }
  });

  it("says, in their words, that the name does not match", () => {
    for (const who of ["wrongConfirm", "noConfirm"]) {
      assert.equal(results[who].body.error, TYPO_ERROR, who);
    }
  });

  it("carries no backtick, no `confirm` field name, no function name — error and do both", () => {
    for (const who of ["wrongConfirm", "noConfirm"]) {
      assertFounderWords(shown(results[who].body), who);
    }
  });
});

describe("a mission is running", () => {
  const body = () => results.runningMission.body;

  it("still refuses: 409 mission_running, with the mission_id", () => {
    assert.equal(results.runningMission.status, 409);
    assert.equal(body().reason, "mission_running");
    assert.ok(body().mission_id, "the refusal no longer carries mission_id");
  });

  it("names the mission that blocks it, by its title", () => {
    // The seeded title is "still running", which is ALSO a phrase of the
    // handler's own sentence ("… is still running"), so a bare /still running/
    // passes whether or not the title is read (planted 2026-10-10: label
    // hard-coded to "A mission", this test stayed green). The title is
    // therefore asserted QUOTED and as the subject of the sentence — the one
    // place only the title can put it.
    assert.match(
      String(body().error),
      /^"still running" is still running\b/,
      `the blocking mission is not named by its title — the user reads: ${shown(body())}`,
    );
    assert.doesNotMatch(String(body().error), /^A mission\b/, "the generic label was used although the mission has a title");
    // The seeded title is "still running"; the OTHER company's running
    // mission is "other's work" and must never be named here.
    assert.doesNotMatch(shown(body()), /other's work/, "another company's mission was named");
  });

  it("links it, built from mission_id", () => {
    const id = String(body().mission_id);
    assert.ok(
      shown(body()).includes(`/os?view=missions&id=${encodeURIComponent(id)}`),
      `no link to the mission ${id}: ${shown(body())}`,
    );
  });

  it("says where the stop is: Work, Stop this mission, or let it finish", () => {
    const text = shown(body());
    assert.match(text, /\bWork\b/, text);
    assert.match(text, /Stop this mission/, text);
    assert.match(text, /let it finish/, text);
  });

  it("carries no backtick, no `confirm` field name, no cancel_mission", () => {
    assertFounderWords(shown(body()), "runningMission");
  });
});
