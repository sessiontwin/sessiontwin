/**
 * TWO OVERLAPPING CLOCK TICKS COULD PUBLISH THE SAME POST TWICE.
 *
 * `social_publish_due` selects `status = 'scheduled'` rows, re-checks `isDue`
 * against the row FROM THAT SELECT rather than a re-read, and then marked the
 * post in flight with
 *
 *     .update({ status: "publishing", updated_at: nowIso })
 *     .eq("id", post.id).eq("workspace_id", workspaceId)
 *
 * — no `.eq("status", "scheduled")`, no `.select()`, and no check of how many
 * rows that matched. An unconditional write cannot lose a race, so it cannot
 * detect one either: both ticks "claimed" the post and both published it.
 *
 * The race window is not a few milliseconds. Everything between the select and
 * that update is inside it: the accounts read, the agents read, `decidePublish`,
 * the social_media read, one signed-URL round trip PER attachment, and — for the
 * Nth post of a batch of SOCIAL_PUBLISH_CAP — every network publish for posts
 * 1..N-1. The pg_cron clock fires `net.http_post` every five minutes and returns
 * immediately, so a run still inside that window when the next tick lands has
 * its rows re-selected as `scheduled` and published a second time.
 *
 * The post-publish paths were clearly reasoned about — status never returns to
 * `scheduled` on failed or unknown, so a dead isolate cannot cause a re-pick.
 * It is only the claim itself that was not a claim.
 *
 * WHY THIS IS THE MOST EXPENSIVE ITEM IN THE FILE even though it is latent: the
 * same post goes out twice under the company's brand, and this is the one effect
 * class the file's own header singles out as unrecallable. Bounded today only
 * because the migration ships disarmed and `resolveAdapter` returns null without
 * an API key — which is a reason to fix it before the clock is armed, not after.
 *
 * The fix is the CAS the rest of this codebase already uses: the claim carries
 * the state it expects, asks what it matched, and a claim that matched nothing
 * is reported rather than assumed. Same shape as `claim_mission_first` and
 * `failClaimCapExhausted`, and it must ALSO answer on the identity rather than
 * on truthiness — an UPDATE that matched no row hands back a row of nulls
 * (20260824090000).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const WORKSPACE = read("functions/workspace/index.ts");

/** The publish loop, bounded by its own action. */
function publishBlock() {
  const at = WORKSPACE.indexOf('action === "social_publish_due"');
  assert.ok(at > 0, "HARNESS: social_publish_due was not found");
  const next = WORKSPACE.indexOf("if (action ===", at + 40);
  assert.ok(next > at, "HARNESS: social_publish_due is no longer followed by another action");
  return WORKSPACE.slice(at, next);
}

/** The one statement that takes the post. */
function claimStatement() {
  const block = publishBlock();
  const at = block.indexOf('status: "publishing"');
  assert.ok(at > 0, "HARNESS: the publish loop no longer marks a post in flight");
  const start = block.lastIndexOf("await sr", at);
  const end = block.indexOf(";", at);
  assert.ok(start >= 0 && end > at, "HARNESS: could not bound the claim statement");
  return block.slice(start, end);
}

describe("PREMISE — the window between selecting a post and publishing it is wide", () => {
  it("the loop selects scheduled rows once and works them in order", () => {
    const block = publishBlock();
    assert.match(block, /\.eq\("status", "scheduled"\)/, "the due-post select changed shape");
    assert.match(block, /SOCIAL_PUBLISH_CAP/, "the batch cap is gone");
  });

  it("and the clock fires on a fixed interval regardless of the previous run", () => {
    const sql = read("migrations/20260822120000_pg_cron_social_publish.sql");
    assert.match(sql, /net\.http_post/, "the social clock no longer posts");
    assert.match(sql, /cron\.schedule/);
  });

  it("a published or failed post never returns to scheduled — only the claim was open", () => {
    const block = publishBlock();
    // The states written after publishing. None of them is `scheduled`, which is
    // why a dead isolate cannot cause a re-pick and the claim is the only hole.
    assert.doesNotMatch(
      block.slice(block.indexOf("const outcome = await publishPost")),
      /status: "scheduled"/,
      "a post-publish path puts a row back to scheduled",
    );
  });
});

describe("THE DEFECT — the claim was unconditional, so it could not lose", () => {
  it("the claim names the state it expects", () => {
    assert.match(
      claimStatement(),
      /\.eq\("status", "scheduled"\)/,
      "an unconditional UPDATE cannot lose a race, so it cannot detect one — both"
        + " ticks claim the post and both publish it",
    );
  });

  it("it asks what it matched", () => {
    const stmt = claimStatement();
    assert.match(stmt, /\.select\(/, "the claim does not read back, so nothing can tell it lost");
    assert.match(stmt, /maybeSingle\(\)/);
  });

  it("and it answers on the identity, not on truthiness", () => {
    const block = publishBlock();
    const at = block.indexOf('status: "publishing"');
    const after = block.slice(at, at + 900);
    assert.match(
      after,
      /\?\.id/,
      "an UPDATE that matched nothing hands back a row of nulls, which is truthy"
        + " (20260824090000) — the claim must ask for the id",
    );
  });

  it("a lost claim is reported, never silently skipped", () => {
    const block = publishBlock();
    const at = block.indexOf('status: "publishing"');
    const after = block.slice(at, at + 900);
    assert.match(after, /results\.push/, "the post vanishes from the run's own report");
    assert.match(
      after,
      /already_claimed|claimed_by_another_tick|another tick/i,
      "the reason a post was passed over must be nameable, not inferred from absence",
    );
    assert.match(after, /continue;/);
  });
});
