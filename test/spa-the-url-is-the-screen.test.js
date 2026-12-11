/**
 * THE SCREEN THE USER IS LOOKING AT HAS TO BE IN THE URL, AND BACK HAS TO WALK IT.
 *
 * Two defects, one root: /os treats its query string as a place it writes
 * sometimes rather than as the address of the current screen.
 *
 *   1. THREE mission routes and both case routes set the section in state and
 *      skipped `writeDeepLink`, while every other route called it. Measured
 *      live: clicking "Auth migration" in Work rendered the mission detail
 *      while `location.search` stayed `?view=missions`, so a refresh went back
 *      to the list and the mission could not be bookmarked or sent. Clicking
 *      "Review case" from Needs You rendered Cases under `?view=needs-you`.
 *
 *   2. `writeDeepLink` always passed `{ replace: true }`, so no in-app history
 *      entry was ever created. Measured: `history.length` was 2 across
 *      Brief → Needs You → Work → People, and a single Back left Company OS
 *      entirely — landing on /onboarding/setup. On the /os deep link a push
 *      notification opens, that is one stray gesture out of the product.
 *
 * ── DERIVED, NOT LISTED ──────────────────────────────────────────────────────
 *
 * The mission check does not enumerate the handlers that were broken. It finds
 * EVERY `onOpenMission={(id) => { ... }}` block in the file by brace balancing
 * and requires each one to write the link — so a sixth handler added tomorrow
 * is covered without editing this file, which is the failure mode a
 * transcribed exemption list has twice produced in this repo.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · remove `writeDeepLink("mission", id)` from any onOpenMission handler
 *   · put `onSelect={setSelectedCaseId}` back on CustomerOpsPanel
 *   · remove `writeDeepLink("customers", ...)` from openCasesFromDecisions
 *   · restore the unconditional `setSearchParams(next, { replace: true })`
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseOsDeepLink,
  buildOsDeepLinkQuery,
  normalizeOsSection,
} from "../src/lib/os-deep-link.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME = readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");

/** Every `{`-balanced arrow body that follows `marker`, in source order. */
function handlerBodies(src, marker) {
  const out = [];
  let from = 0;
  for (;;) {
    const at = src.indexOf(marker, from);
    if (at === -1) return out;
    const open = src.indexOf("{", at + marker.length - 1);
    let depth = 0;
    let i = open;
    for (; i < src.length; i += 1) {
      if (src[i] === "{") depth += 1;
      else if (src[i] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    out.push(src.slice(open, i + 1));
    from = i + 1;
  }
}

describe("every route that opens an entity writes the URL for it", () => {
  it("PREMISE — the routes that already did it are the pattern, not the exception", () => {
    assert.match(RUNTIME, /writeDeepLink\("objective", /);
    assert.match(RUNTIME, /writeDeepLink\("chat", id\)/);
    assert.match(RUNTIME, /writeDeepLink\("employee", /);
  });

  it("PREMISE — the URL shape is honoured on the way in, so this is an inconsistency not a feature", () => {
    // ?view=mission&id=… resolves to the mission detail on mount.
    assert.match(RUNTIME, /const kind = deepLinkIdKind\(nextSection\);/);
    assert.match(RUNTIME, /kind === "mission" && id/);
    assert.match(RUNTIME, /kind === "case" && id/);
  });

  it("EVERY onOpenMission handler writes ?view=mission&id= — derived from the file, not listed here", () => {
    const bodies = handlerBodies(RUNTIME, "onOpenMission={(id) => {");
    assert.ok(bodies.length >= 5, `HARNESS: expected the five mission routes, found ${bodies.length}`);
    const silent = bodies.filter((b) => !/writeDeepLink\("mission", id\)/.test(b));
    assert.deepEqual(silent, [],
      "a mission route sets the section without writing the URL: refresh loses it and it cannot be sent");
    for (const body of bodies) {
      assert.match(body, /setSelectedMissionId\(id\)/, "HARNESS: not a mission-open handler");
    }
  });

  it("both case routes write ?view=customers&id=", () => {
    const at = RUNTIME.indexOf("const openCasesFromDecisions = useCallback(");
    assert.ok(at > -1, "HARNESS: openCasesFromDecisions not found");
    const block = RUNTIME.slice(at, RUNTIME.indexOf("}, [", at));
    assert.match(block, /writeDeepLink\("customers", /,
      "a case opened from Needs You left the URL saying ?view=needs-you");

    const panelAt = RUNTIME.indexOf("<CustomerOpsPanel");
    assert.ok(panelAt > -1, "HARNESS: CustomerOpsPanel is no longer rendered here");
    const panel = RUNTIME.slice(panelAt, RUNTIME.indexOf("/>", panelAt));
    assert.doesNotMatch(panel, /onSelect=\{setSelectedCaseId\}/,
      "a bare setter: the case the user opened is lost on refresh and cannot be linked");
    assert.match(panel, /writeDeepLink\("customers", caseId \|\| null\)/);
  });
});

/**
 * `writeDeepLink` itself, run for real. Extracted paren-balanced from its own
 * `useCallback(...)` and handed the same helpers the component hands it.
 */
function writeDeepLinkFor(currentQuery) {
  const marker = "const writeDeepLink = useCallback(";
  const at = RUNTIME.indexOf(marker);
  assert.ok(at > -1, "HARNESS: writeDeepLink not found");
  let i = at + marker.length - 1;
  let depth = 0;
  for (; i < RUNTIME.length; i += 1) {
    if (RUNTIME[i] === "(") depth += 1;
    else if (RUNTIME[i] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const inner = RUNTIME.slice(at + marker.length, i);
  const depsAt = inner.lastIndexOf("[");
  const fnText = inner.slice(0, inner.lastIndexOf(",", depsAt)).trim();

  const calls = [];
  const scope = {
    normalizeSection: normalizeOsSection,
    buildOsDeepLinkQuery,
    parseOsDeepLink,
    searchParams: new URLSearchParams(currentQuery),
    setSearchParams: (next, opts) => calls.push({ query: next.toString(), ...opts }),
  };
  // eslint-disable-next-line no-new-func
  const fn = new Function(...Object.keys(scope), `return (${fnText});`)(...Object.values(scope));
  return { fn, calls };
}

describe("Back walks the product before it leaves the product", () => {
  it("THE DEFECT: moving to a different section pushes a history entry", () => {
    const { fn, calls } = writeDeepLinkFor("view=brief");
    fn("decisions");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].replace, false,
      "every /os navigation replaced, so history.length never grew and one Back left the product");
    assert.match(calls[0].query, /view=needs-you|view=decisions/);
  });

  it("opening a different entity in the same section pushes too", () => {
    const { fn, calls } = writeDeepLinkFor("view=mission&id=m1");
    fn("mission", "m2");
    assert.equal(calls[0].replace, false, "one mission to another is a different screen");
  });

  it("rewriting the SAME screen's URL still replaces — normalisation must not spam history", () => {
    const { fn, calls } = writeDeepLinkFor("view=mission&id=m1");
    fn("mission", "m1");
    assert.equal(calls[0].replace, true);
  });

  it("a section with no entity, re-written, still replaces", () => {
    const { fn, calls } = writeDeepLinkFor("view=needs-you");
    fn("decisions");
    assert.equal(calls[0].replace, true, "?view=needs-you is already this screen");
  });

  it("shadow= survives every write, push or replace", () => {
    const { fn, calls } = writeDeepLinkFor("view=brief&shadow=1");
    fn("missions");
    assert.match(calls[0].query, /shadow=1/);
  });
});
