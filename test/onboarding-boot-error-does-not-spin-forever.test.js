/**
 * A LOADING SPINNER THAT NEVER RESOLVES IS A DEFECT, NOT A WAIT.
 *
 * `Onboarding` (`src/pages/Onboarding.jsx`) is the first screen a founder
 * lands on after signing up. Its boot effect called `requireAuth`, which
 * throws "redirecting to sign in" ON PURPOSE — that throw IS the navigation,
 * and the catch around it has to stay silent for it, or the console would log
 * a "crash" for a page that is working exactly as designed.
 *
 * But two ordinary backend calls sit inside the SAME try: `invoke(...,
 * "list")` and `invoke(..., "connection_health")`. Either can throw for a
 * perfectly ordinary reason — a network blip, a 500, a mis-scoped workspace —
 * that has nothing to do with authentication. The catch used to be a bare
 * `catch { /* redirecting *\/ }` with no parameter, so it swallowed those too.
 * `ready` never became `true`, the render branch `if (!ready) return <div
 * aria-busy="true" />` never changed, and the founder was left on an
 * unlabelled spinner forever: no message, no retry, nothing the user could act on.
 *
 * This test reads the source (this repo's own convention for these pages —
 * see onboardings-last-step-can-actually-be-finished.test.js) and pins three
 * things: the catch now inspects what it caught, a non-redirect failure is
 * named in a piece of state the render actually reads, and the render offers
 * a way out of that state that does not require a blind reload.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "src/pages/Onboarding.jsx"), "utf8");

/** Code with the prose removed, so a comment quoting the defect cannot make
 * an assertion about the fix pass by accident. */
const codeOf = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** The boot effect, bounded by the closing of its own dependency array. */
function bootEffect() {
  const at = SRC.indexOf("useEffect(() => {");
  assert.ok(at > 0, "HARNESS: could not find the boot useEffect");
  const end = SRC.indexOf("}, [navigate, params, isAddAnother", at);
  assert.ok(end > at, "HARNESS: could not bound the boot useEffect");
  return codeOf(SRC.slice(at, end));
}

/** The `if (!ready)` render branch, bounded by its own closing brace. */
function notReadyBranch() {
  const at = SRC.indexOf("if (!ready) {");
  assert.ok(at > 0, "HARNESS: could not find the not-ready render branch");
  const end = SRC.indexOf("\n  }\n", at);
  assert.ok(end > at, "HARNESS: could not bound the not-ready render branch");
  return codeOf(SRC.slice(at, end));
}

describe("THE DEFECT — an ordinary backend failure was swallowed as if it were a redirect", () => {
  it("the catch inspects the error instead of discarding it blind", () => {
    const fn = bootEffect();
    assert.match(
      fn,
      /catch \(e\) \{/,
      "the catch must bind the error to tell a redirect from a real failure",
    );
  });

  it("only the two known redirect throws are treated as silent", () => {
    const fn = bootEffect();
    assert.match(fn, /redirecting to sign in/);
    assert.match(fn, /redirecting to local live inject/);
  });

  it("any other failure is named in state the render can read", () => {
    const fn = bootEffect();
    assert.match(
      fn,
      /if \(!redirecting\)\s*\{\s*setBootErr\(/,
      "a non-redirect failure must reach setBootErr, not vanish",
    );
  });

  it("the effect can be told to try again — a retry needs a dependency to hang on", () => {
    assert.match(SRC, /\[navigate, params, isAddAnother, bootTick\]/);
    assert.match(SRC, /setBootTick\(\(t\) => t \+ 1\)/);
  });
});

describe("THE FIX — the not-ready screen is never a bare spinner with no way out", () => {
  it("a boot error renders before the unlabelled skeleton does", () => {
    const branch = notReadyBranch();
    const errAt = branch.indexOf("bootErr");
    const skeletonAt = branch.indexOf('aria-busy="true"');
    assert.ok(errAt >= 0, "HARNESS: bootErr not referenced in the render branch");
    assert.ok(skeletonAt >= 0, "HARNESS: the aria-busy skeleton is gone entirely");
    assert.ok(errAt < skeletonAt, "the error branch must be checked before falling back to the spinner");
  });

  it("the error state says what happened and offers a retry, not just a message", () => {
    const branch = notReadyBranch();
    assert.match(branch, /\{bootErr\}/, "the caught message must actually be shown");
    assert.match(branch, /onClick=\{\(\) => setBootTick/, "a Retry button must exist and drive the retry");
  });

  it("the skeleton still exists for the ordinary case — waiting is not itself the defect", () => {
    assert.match(SRC, /<div className="f4 connect-on" aria-busy="true" \/>/);
  });
});
