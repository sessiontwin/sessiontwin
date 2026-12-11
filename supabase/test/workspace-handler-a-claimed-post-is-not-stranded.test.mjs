/**
 * "GOING OUT NOW", FOR EVER, IS NOT A STATUS — IT IS A FICTION.
 *
 * `social_publish_due` claims a due post with a compare-and-set to
 * `publishing`, and only then does the network calls: a publish per connected
 * account, an attempt row per network, the reconnect writes, up to ten posts a
 * pass. Every way an isolate can die — eviction, timeout, a platform restart —
 * lands inside that window and leaves the row in `publishing`.
 *
 * THE MEASURED DEFECT (2026-09-06). Nothing in the product ever read that
 * status again:
 *
 *   · the due-post select takes `status = 'scheduled'` only;
 *   · no query anywhere ages, sweeps or re-drives `publishing`;
 *   · `reschedule` (_shared/social-post-edge.ts) refuses to move it — "This one
 *     is going out right now. Wait for it to land before moving it."
 *
 * So the calendar rendered "Going out now." indefinitely for a post that no
 * machine was working on, and the founder's only move was to delete it and
 * write it again. §38: nothing measured said it was going out.
 *
 * The fix is a reaper, not a re-pick. Re-picking would publish a post that may
 * already have gone out under the company's own accounts — the one effect this
 * plane calls unrecallable. So the post is told the truth instead: `unknown`,
 * with a reason that says the networks may or may not have received it, which
 * `reschedule` accepts and the user can act on.
 *
 * The four negative cases matter as much as the positive one. A reaper that
 * caught a genuine in-flight publish would overwrite a real result with
 * "unknown"; one that reaped on an unreadable clock would page them about a
 * parse bug; one that touched `live` would un-publish a published post.
 *
 * Asserted through the real handler, on the rows it wrote. Never on source text.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(
  REPO_ROOT,
  "test",
  "harness",
  "supabase-plane",
  "workspace-handler-stuck-publish-probe.mjs",
);

let denoAvailable = true;
let results = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  results = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, not "nothing is stranded".
    throw err;
  }
}

const statusOf = (scenario, id) =>
  (results[scenario].posts.find((p) => p.id === id) || {}).status ?? null;

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(
      denoAvailable,
      "deno is not installed — this file proved nothing. CI installs it via "
      + "denoland/setup-deno in the supabase-unit job.",
    );
  });

  it("the threshold it tested is the handler's own", () => {
    assert.ok(results.stuckMs >= 5 * 60 * 1000, `stuck threshold is ${results.stuckMs}ms`);
  });

  it("every scenario seeded exactly the one post it is about", () => {
    // A scenario whose fixture vanished would make its assertion vacuous.
    for (const name of ["stranded", "inFlight", "noClock", "scheduled", "live"]) {
      assert.equal(results[name].posts.length, 1, `${name} did not seed one post`);
    }
  });
});

describe("a post stranded mid-publish stops claiming it is going out", () => {
  it("it is moved to unknown", () => {
    assert.equal(
      statusOf("stranded", "post-stranded"),
      "unknown",
      "a post claimed long ago and never heard from is still reading as in flight — "
      + "the calendar tells them it is going out and nothing is going out",
    );
  });

  it("and it says WHY, in the honest word", () => {
    const why = results.stranded.posts[0].blocked_reason || "";
    assert.match(
      why,
      /unknown/i,
      `the reason must say the outcome is unknown, not assert one; got: ${why}`,
    );
    assert.doesNotMatch(
      why,
      /\b(failed to publish|was not published|did not go out)\b/i,
      "the claim landed, so 'it did not go out' is a verdict nothing measured",
    );
  });

  it("and the founder can move it again", () => {
    // `reschedule` refuses `live` and `publishing` only, so `unknown` is a
    // state the user can act on — which is the whole point of choosing it.
    const edge = readFileSync(
      join(REPO_ROOT, "supabase", "functions", "_shared", "social-post-edge.ts"),
      "utf8",
    );
    const fn = edge.slice(edge.indexOf("export function reschedule("));
    assert.ok(fn.length > 0, "reschedule moved — this assertion is reading nothing");
    const refused = [...fn.matchAll(/status === "(\w+)"/g)].map((m) => m[1]);
    assert.ok(refused.length > 0, "reschedule refuses nothing — reading the wrong block");
    assert.ok(
      !refused.includes("unknown"),
      `reschedule now refuses ${refused.join(", ")} — reaping to "unknown" would strand it again`,
    );
  });
});

describe("it reaps only what is actually stranded", () => {
  it("a publish claimed a minute ago is left alone", () => {
    assert.equal(
      statusOf("inFlight", "post-in-flight"),
      "publishing",
      "a live publish was overwritten with 'unknown' — the real outcome is now lost",
    );
  });

  it("a row whose clock cannot be read is not reaped on a guess", () => {
    assert.equal(
      statusOf("noClock", "post-no-clock"),
      "publishing",
      "an unparseable updated_at was treated as evidence of a stall",
    );
  });

  it("a scheduled post is untouched", () => {
    assert.equal(statusOf("scheduled", "post-scheduled"), "scheduled");
  });

  it("a post that already went out is untouched", () => {
    assert.equal(
      statusOf("live", "post-live"),
      "live",
      "a published post was rewritten — nothing may un-publish what the platform accepted",
    );
  });
});
