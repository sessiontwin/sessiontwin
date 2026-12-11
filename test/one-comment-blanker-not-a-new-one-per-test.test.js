/**
 * ONE COMMENT BLANKER, NOT A NEW ONE PER TEST (TECH-DEBT T8).
 *
 * `blankComments` in `test/tests-source-block.js` exists because the naive
 * stripper has already cost this repository three guards: it runs its comment
 * regex INSIDE string literals, so `const open = "/*"` … `const close = "*\/"`
 * around a live call blanked the call and left `the-model-drafts-and-never-
 * decides` green with the founder's mission rows one prompt away from a
 * third-party model (see that file's header). It also drops the characters it
 * strips, so every index into the result points at the wrong line.
 *
 * The naive form is the regex literal `/\/\*[\s\S]*?\*\//`. The audit of
 * 2026-09-28 wrote it four more times, after `blankComments` existed. This file
 * holds the line: a test file may not carry that literal unless it is one of
 * the files that already did on 2026-09-30, named below. The list may only
 * shrink — a listed file that no longer carries it must leave the list, so a
 * fixed file cannot quietly be re-broken under cover of its old entry.
 *
 * WHAT THIS DOES NOT CATCH: a naive stripper spelled differently (another regex
 * for the same thing). It pins the one spelling that has been copied, which is
 * the failure that was measured. Reported, not hidden.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const SELF = relative(ROOT, fileURLToPath(import.meta.url));
const NAIVE = String.raw`/\/\*[\s\S]*?\*\//`;

/** Every .js / .mjs under test/ and supabase/test/, never node_modules. */
function testSources() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === "node_modules") continue;
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else if (/\.m?js$/.test(name)) out.push(relative(ROOT, abs));
    }
  };
  walk(join(ROOT, "test"));
  walk(join(ROOT, "supabase", "test"));
  return out;
}

/** The files that carried the naive stripper on 2026-09-30. Shrink only. */
const LEGACY = new Set([
  "supabase/test/a-by-id-scan-claim-is-not-refused-at-claim-count-zero.test.mjs",
  "supabase/test/a-denial-that-needs-their-reaches-them.test.mjs",
  "supabase/test/a-finished-mission-leaves-exactly-one-outcome-row.test.mjs",
  "supabase/test/a-fixture-machine-can-be-archived-and-brought-back.test.mjs",
  "supabase/test/a-hand-copied-list-that-nothing-compares-is-drift.test.mjs",
  "supabase/test/a-learning-is-asserted-and-never-the-transcript.test.mjs",
  "supabase/test/a-plane-that-cannot-see-its-own-requests.test.mjs",
  "supabase/test/a-refusal-the-founder-cannot-act-on-is-not-a-refusal.test.mjs",
  "supabase/test/a-retention-period-nobody-set-deletes-nothing.test.mjs",
  "supabase/test/a-retired-employee-can-come-back.test.mjs",
  "supabase/test/a-retired-employee-does-not-use-up-the-brief.test.mjs",
  "supabase/test/a-scan-lease-lost-mid-write-gets-409-and-written.test.mjs",
  "supabase/test/an-achieved-objective-tells-them.test.mjs",
  "supabase/test/an-employee-can-be-retired-not-deleted.test.mjs",
  "supabase/test/an-evidence-table-nothing-guards-is-a-draft.test.mjs",
  "supabase/test/an-invite-link-stays-on-the-site.test.mjs",
  "supabase/test/an-invited-teammate-can-reach-the-company.test.mjs",
  "supabase/test/approval-buzz-kind-gate.test.mjs",
  "supabase/test/bounded-claims.test.mjs",
  "supabase/test/every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs",
  "supabase/test/every-twin-refusal-says-what-would-have-happened.test.mjs",
  "supabase/test/fleet-parent-done-when.test.mjs",
  "supabase/test/fleet-queue.test.mjs",
  "supabase/test/objective-achieved-notification.test.mjs",
  "supabase/test/one-allowance-object-not-four.test.mjs",
  "supabase/test/other-edge-a-liveness-answer-is-not-a-diagnostic-channel.test.mjs",
  "supabase/test/push.test.mjs",
  "supabase/test/retire-repo.test.mjs",
  "supabase/test/social-calendar.test.mjs",
  "supabase/test/stripe-checkout.test.mjs",
  "supabase/test/stripe-webhook.test.mjs",
  "supabase/test/the-ask-their-once-guard-cannot-fail-open.test.mjs",
  "supabase/test/verdict-evidence-columns-get-a-writer.test.mjs",
  "supabase/test/wave1-advance-answer.test.mjs",
  "test/a-company-can-be-deleted-from-the-screen-that-says-so.test.js",
  "test/a-failed-health-call-is-not-silence.test.js",
  "test/a-forged-snapshot-without-a-matching-head-is-not-a-close.test.js",
  "test/a-gate-may-fail-but-may-not-die.test.js",
  "test/a-heading-reads-its-own-evidence.test.js",
  "test/a-mac-is-approved-by-its-owner-not-by-a-pasted-token.test.js",
  "test/a-pasted-token-picker-fills-the-name-and-registers-nothing.test.js",
  "test/a-read-that-failed-is-not-a-measurement.test.js",
  "test/a-read-that-never-answered-is-not-a-company-at-rest.test.js",
  "test/a-refused-create-is-not-a-recorded-objective.test.js",
  "test/a-strip-nobody-measured-is-not-off.test.js",
  "test/a-sweep-says-whether-it-saw-everything.test.js",
  "test/an-hour-is-not-verified-without-a-verdict.test.js",
  "test/an-objective-closed-on-verdicts-shows-them.test.js",
  "test/an-overdue-post-does-not-say-nothing-else-to-do.test.js",
  "test/an-uncounted-field-is-not-zero.test.js",
  "test/clicking-a-mission-opens-it.test.js",
  "test/config-docs-the-shipped-helper-names-its-provenance.test.js",
  "test/connections-view-honesty.test.js",
  "test/connector-expiry-honesty.test.js",
  "test/customer-ops-panel-honesty.test.js",
  "test/customer-ops-super-agent.test.js",
  "test/daily-brief-one-number.test.js",
  "test/decisions-brain-options.test.js",
  "test/employees-view-headcount.test.js",
  "test/evidence-is-not-promised-before-it-can-be-given.test.js",
  "test/forbidden-verified-hours-marketing.test.js",
  "test/formation-org-honesty.test.js",
  "test/memory-view-honesty.test.js",
  "test/mission-cost-truth.test.js",
  "test/no-fabricated-metrics.test.js",
  "test/onboarding-boot-error-does-not-spin-forever.test.js",
  "test/onboardings-last-step-can-actually-be-finished.test.js",
  "test/one-needs-you-count.test.js",
  "test/one-secret-one-policy.test.js",
  "test/origin-is-not-caller-controlled.test.js",
  "test/policies-view-memory-honesty.test.js",
  "test/settings-connection-health-failure-is-not-empty.test.js",
  "test/settings-stripe-honesty.test.js",
  "test/social-calendar-view.test.js",
  "test/social-status-pills-are-not-a-connect-button.test.js",
  "test/stranger-path-15min.test.js",
  "test/super-agents-stale-tick.test.js",
  "test/the-billing-endpoint-answers-with-the-reconciliation.test.js",
  "test/the-grader-sees-the-rows-that-exist.test.js",
  "test/the-home-screen-does-not-say-null.test.js",
  "test/the-journey-names-what-it-could-not-cover.test.js",
  "test/the-live-plane-does-not-propose-a-field-it-cannot-store.test.js",
  "test/the-manager-grades-on-the-standing-verdict.test.js",
  "test/the-meter-that-charges-is-not-the-meter-that-verifies.test.js",
  "test/the-onboarding-header-fits-in-a-phone.test.js",
  "test/two-planes-do-not-drift-silently.test.js",
  "test/vuh.test.js",
  "test/wave2-brief-honesty.test.js",
  "test/worker-shift-banner.test.js",
]);

let scanned = null;
/** Computed inside the tests, never in the describe body (a throw there is not a failure on Node 22). */
function scan() {
  if (!scanned) {
    const files = testSources();
    const carrying = files.filter((f) => f !== SELF && readFileSync(join(ROOT, f), "utf8").includes(NAIVE));
    scanned = { files, carrying };
  }
  return scanned;
}

describe("the naive comment stripper is not written again", () => {
  it("HARNESS — the walk found the test tree, and the needle finds what it is for", () => {
    const { files, carrying } = scan();
    assert.ok(files.length >= 400, `HARNESS: only ${files.length} test sources found under test/ and supabase/test/`);
    assert.ok(carrying.length > 0, "HARNESS: the needle matches nothing — it has stopped searching, not started passing");
    assert.ok(files.includes("test/tests-source-block.js"), "HARNESS: the shared blanker is not where the tests import it from");
  });

  it("no file outside the legacy list carries it — import blankComments from test/tests-source-block.js", () => {
    const { carrying } = scan();
    const fresh = carrying.filter((f) => !LEGACY.has(f));
    assert.deepEqual(fresh, [], `new naive comment strippers:\n  ${fresh.join("\n  ")}`);
  });

  it("the legacy list only shrinks: every listed file still carries it", () => {
    const { carrying } = scan();
    const stale = [...LEGACY].filter((f) => !carrying.includes(f));
    assert.deepEqual(stale, [], `these no longer carry the naive stripper — remove them from LEGACY:\n  ${stale.join("\n  ")}`);
  });

  it("the shared blanker is the one that keeps offsets and does not open a comment inside a string", async () => {
    const { blankComments } = await import("./tests-source-block.js");
    const src = 'const open = "/*"; live(); const close = "*/";\n/* gone */ kept(); // gone\n';
    const out = blankComments(src);
    assert.equal(out.length, src.length, "offsets moved");
    assert.match(out, /live\(\)/, "a call between two quoted fences was blanked");
    assert.match(out, /kept\(\)/);
    assert.doesNotMatch(out, /gone/);
    const naive = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
    assert.doesNotMatch(naive, /live\(\)/, "PREMISE: the naive form eats the live call — if this ever passes, the reason for this file is gone");
  });
});
