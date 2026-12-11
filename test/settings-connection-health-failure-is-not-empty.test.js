/**
 * A FAILED READ AND AN UNREAD ONE LOOKED IDENTICAL ON /settings.
 *
 * `src/lib/use-workspace-health.js` already solved this exact question for
 * `/os` (see `test/a-failed-read-is-not-a-progress-state.test.js`): a read
 * that has not happened and a read that happened and failed are two
 * different facts, and it keeps `HEALTH_ABSENT` / `HEALTH_OK` / `HEALTH_FAILED`
 * apart on purpose so no caller can fold a failure back into "nothing to see".
 *
 * `Settings.jsx` never adopted that distinction for its own connection_health
 * fetch. Both branches of its bespoke fetch (`onSupabase` and legacy) wrapped
 * — or, on the legacy branch, did not even wrap — the call in a bare
 * `catch { /* tip may be mid-deploy *\/ }`, leaving `health` at `null` on
 * failure exactly as it starts on mount. The only render guard on the whole
 * Connections tab was `{health && isConnectionSetupIncomplete(health) &&
 * (...)}` — truthy, so a null from failure and a null from "hasn't answered
 * yet" produced the same nothing. A founder whose connection_health call
 * failed never saw the checklist card at all; the user read that as "nothing left
 * to do", not "we could not check".
 *
 * This test reads the source (this repo's convention for these large pages —
 * see onboarding-boot-error-does-not-spin-forever.test.js) and pins that the
 * fetch now grades its own outcome with the SAME vocabulary `/os` already
 * uses, and that the render shows an honest, actionable FAILED state that
 * does not depend on `health` being truthy.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "src/pages/Settings.jsx"), "utf8");

const codeOf = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** The workspace-detail effect, bounded by its own dependency array. */
function loadEffect() {
  const at = SRC.indexOf("useEffect(() => {\n    if (!client || !activeWsId) return undefined;");
  assert.ok(at > 0, "HARNESS: could not find the workspace-detail effect");
  const end = SRC.indexOf("}, [client, activeWsId, healthRetryTick]);", at);
  assert.ok(end > at, "HARNESS: could not bound the effect by its own retry-aware deps array");
  return codeOf(SRC.slice(at, end));
}

/** The Connections tab's render body, bounded by the next tab's guard. */
function connectionsTab() {
  const at = SRC.indexOf('tab === "connections" && (');
  assert.ok(at > 0, "HARNESS: could not find the Connections tab");
  const end = SRC.indexOf('{tab === "plan" && (', at);
  assert.ok(end > at, "HARNESS: could not bound the Connections tab");
  return codeOf(SRC.slice(at, end));
}

describe("THE FETCH — connection_health is graded, not swallowed", () => {
  it("imports the same three-state vocabulary /os already uses, instead of inventing a fourth", () => {
    assert.match(
      SRC,
      /import\s*\{[^}]*readHealthOutcome[^}]*HEALTH_ABSENT[^}]*HEALTH_OK[^}]*HEALTH_FAILED[^}]*\}\s*from\s*"\.\.\/lib\/use-workspace-health\.js"/s,
      "Settings.jsx must reuse use-workspace-health.js's states, not redefine its own",
    );
  });

  it("the connection_health read is passed through readHealthOutcome, for both platforms", () => {
    const fn = loadEffect();
    assert.match(
      fn,
      /healthOutcome = readHealthOutcome\(await invoke\(client, "workspace", \{\s*action: "connection_health"/,
      "the read must be graded through readHealthOutcome, not stored raw",
    );
    // it must not still be split one-fetch-per-platform-branch with its own
    // bare catches — that was the shape that let the legacy branch's failure
    // skip grading entirely and fall through to the outer catch.
    const onSupabaseBranch = fn.slice(fn.indexOf("if (onSupabase)"), fn.indexOf("} else {"));
    assert.doesNotMatch(onSupabaseBranch, /connection_health/,
      "connection_health must be fetched once, outside the platform branch");
  });

  it("a thrown read is recorded as FAILED, never silently discarded", () => {
    const fn = loadEffect();
    // MUTATION: reverting the wrapping try/catch to the old bare
    // `catch { /* tip may be mid-deploy */ }` with no `healthOutcome` removes
    // this line entirely, and the next two assertions go red with it.
    assert.match(fn, /catch \{\s*healthOutcome = \{ health: null, ok: false \};/);
  });

  it("the graded outcome reaches state — health AND a distinct read-state, not one field doing both jobs", () => {
    const fn = loadEffect();
    assert.match(fn, /setHealth\(healthOutcome\.health\);/);
    // MUTATION: `setHealthState(HEALTH_OK)` unconditionally, or deleting this
    // line, is exactly the regression this test exists to catch — either way
    // this line stops matching.
    assert.match(fn, /setHealthState\(healthOutcome\.ok \? HEALTH_OK : HEALTH_FAILED\);/);
  });

  it("switching workspace does not carry the old workspace's health verdict into the new one", () => {
    const fn = loadEffect();
    const reset = fn.indexOf("setHealthState(HEALTH_ABSENT);");
    const graded = fn.indexOf("setHealthState(healthOutcome.ok");
    assert.ok(reset >= 0 && reset < graded,
      "the read-state must be reset to ABSENT before the new workspace's own read lands");
  });
});

describe("THE RENDER — a failed read is a named, actionable card, never silence", () => {
  it("the Connections tab has a branch keyed on HEALTH_FAILED, independent of `health` itself", () => {
    const tab = connectionsTab();
    // MUTATION: delete the `healthState === HEALTH_FAILED` branch and this
    // reads "could not find the FAILED branch" — the exact defect reported:
    // the checklist card silently disappearing on a failed read.
    assert.match(tab, /healthState === HEALTH_FAILED &&/, "could not find the FAILED branch");
  });

  it("the failed-state card says a read failed, and does not claim there is nothing to do", () => {
    const tab = connectionsTab();
    const at = tab.indexOf("healthState === HEALTH_FAILED");
    const card = tab.slice(at, at + 900);
    assert.match(card, /Could not check|could not/i);
    assert.doesNotMatch(card, /Setup incomplete/, "the failed card must not borrow the healthy-but-incomplete copy");
  });

  it("the failed-state card carries a retry that can actually run again", () => {
    const tab = connectionsTab();
    const at = tab.indexOf("healthState === HEALTH_FAILED");
    const card = tab.slice(at, at + 900);
    assert.match(card, /onClick=\{\(\) => setHealthRetryTick/, "a Retry button must exist and drive the effect's own retry dependency");
  });

  it("the pre-existing setup-incomplete card is untouched and still requires a real `health` payload", () => {
    const tab = connectionsTab();
    assert.match(tab, /health && isConnectionSetupIncomplete\(health\) &&/);
  });
});

describe("THE OTHER READ ON THE SAME PAGE — billing's failure path is already §38-correct", () => {
  it("a billing failure is named in billingErr, distinct from silence", () => {
    const fn = loadEffect();
    assert.match(
      fn,
      /catch \(ex\) \{\s*if \(!cancelled\) setBillingErr\(ex\?\.message \|\| "billing status failed"\);/,
    );
  });

  it("planSummary/planHeading render Unknown text for a null billing, whatever the reason it is null", () => {
    assert.match(SRC, /if \(!billing\) return "Plan and limit not loaded — billing has not answered yet\.";/);
    assert.match(SRC, /export function planHeading\(billing\) \{[\s\S]{0,200}return UNKNOWN;/);
  });
});
