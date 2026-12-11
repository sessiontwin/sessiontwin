/**
 * The invariant that would have caught it: every section in the nav is
 * reachable on a phone.
 *
 * `customers` was added to the sidebar alone once and left the ordinary case
 * unreachable; `social` was added to the sidebar alone in the very next change,
 * with the warning comment about Cases still directly above the list it should
 * have been added to. A per-instance fix repairs the instance. Only an
 * enumeration repairs the class, so the doors are DERIVED from the source
 * rather than transcribed.
 *
 * THIS FILE USED TO GRADE A NAV THAT NO LONGER RENDERED. It derived the phone
 * doors from `<nav className="mobile-tabs">`, and that element was hidden by
 * `.os-cursor .mobile-tabs { display: none }` in os-look-room.css's 980 block,
 * which loads after the os-cursor.css rule that un-hides it — measured
 * `display: none` at 1440, 1000, 900, 700 and 375, and at 375 it was not even
 * in the DOM. So the suite pinned dead markup into existence and reported a
 * phone guarantee it had stopped measuring. The bar is deleted; the doors that
 * actually render below 1100px are `.doors-m` (every NAV_GROUPS primary) and
 * `.kids` (the open group's own items), and both are built by mapping
 * NAV_GROUPS itself — which is what this file now checks. A section cannot be
 * stranded off a phone unless it is absent from NAV_GROUPS, and that is the
 * property worth pinning.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");
const roomCss = readFileSync(join(ROOT, "src/styles/os-look-room.css"), "utf8");

/** `{ id: "social", label: "Social" }` entries from the sidebar SECTIONS. */
function sidebarIds() {
  const start = src.indexOf("const NAV_GROUPS");
  const end = src.indexOf("const VALID_SECTIONS");
  assert.ok(start > -1 && end > start, "could not find NAV_GROUPS");
  return [...src.slice(start, end).matchAll(/\{ id: "([a-z]+)", label:/g)].map((m) => m[1]);
}

/**
 * The doors that actually render below 1100px: `.doors-m` maps every
 * NAV_GROUPS primary, `.kids` maps the open group's items. Both are built from
 * NAV_GROUPS, so this returns the ids those two rows can produce.
 */
function mobileIds() {
  const doorsM = src.indexOf('className="doors-m"');
  const kids = src.indexOf('className="kids"');
  assert.ok(doorsM > -1 && kids > doorsM, "doors-m and kids must both exist, doors-m first");
  const rows = src.slice(doorsM, src.indexOf("<main", kids));
  assert.match(rows, /\{NAV_GROUPS\.map/, "the phone doors must be derived from NAV_GROUPS, not transcribed");
  assert.match(rows, /g\.primary\.label/, "every group's primary becomes a door");
  assert.match(rows, /g\.items\.map/, "the open group's own items render");
  return sidebarIds();
}

describe("every sidebar door opens on a phone", () => {
  it("the scan sees both navigations at all", () => {
    // A derivation that silently found nothing would make this file vacuous.
    assert.ok(sidebarIds().length >= 8, `expected the nav, saw ${sidebarIds().length}`);
    assert.ok(mobileIds().length >= 5, `expected the phone doors, saw ${mobileIds().length}`);
  });

  it("the phone nav is not a second hand-written list", () => {
    // The defect this file was rewritten for: a tab bar transcribed by hand,
    // which then rotted out of the DOM without anything going red. A door row
    // built by mapping NAV_GROUPS cannot drift from it.
    assert.doesNotMatch(src, /className="mobile-tabs"/,
      "the hand-written tab bar is gone — it was display:none at every width; "
      + "if it comes back, this file must grade what actually renders");
  });

  /* THE OLD PAIR OF TESTS IS GONE, AND SAYING WHY IS THE POINT.
   *
   * They compared a hand-written tab list against NAV_GROUPS and carried a
   * PHONE_EXEMPT map for the difference. Now that both phone rows are BUILT by
   * mapping NAV_GROUPS, that difference is empty by construction: `stranded`
   * could never be non-empty and the exemptions exempted nothing. Keeping them
   * would be a green check that cannot fail — the exact shape that let the tab
   * bar rot out of the DOM unnoticed in the first place.
   *
   * What CAN still fail is below: a row that exists in the JSX and that CSS
   * never shows. That is what actually happened, and it is what this file
   * grades now.
   */
  it("the phone door rows are actually displayed, not just present", () => {
    // `.mobile-tabs` was in the JSX and `display: none` at every width, because
    // a later sheet re-hid what an earlier one un-hid. Both rows must turn ON
    // in os-look-room.css, which is the sheet that loads last.
    assert.match(
      roomCss,
      /\.os-cursor \.doors-m \{[^}]*display: flex;/s,
      "the primary door row must turn on below 1100px, or a phone has no doors",
    );
    assert.match(
      roomCss,
      /\.os-cursor \.kids \{[^}]*display: flex;/s,
      "the open group's items must show, or Cases and Social have no second step",
    );
    // NOT a doesNotMatch on `.doors-m { display: none }`: that base rule is
    // correct — the row is hidden above 1100px, where the real doors are in the
    // bar. What matters is that the SAME breakpoint which hides those doors
    // turns this row on, which is the test below.
  });

  it("every breakpoint that hides the desktop doors reveals the phone ones", () => {
    // `.bar nav.doors` is hidden below 1100px. If that hide ever ships without
    // `.doors-m` being shown in the same block, the founder loses every door.
    const at1100 = roomCss.slice(roomCss.indexOf("@media (max-width: 1100px)"));
    const block = at1100.slice(0, at1100.indexOf("\n}\n@media") + 1 || undefined);
    assert.match(block, /\.os-cursor \.bar nav\.doors \{ display: none; \}/);
    assert.match(block, /\.os-cursor \.doors-m \{[\s\S]*?display: flex;/);
  });

  it("Social specifically is reachable on a phone", () => {
    // Named on its own because it is the surface most likely to be used from
    // one: the user photographs something and posts it. It is a `kids` item under
    // Work, which is the second tap.
    assert.ok(mobileIds().includes("social"));
  });

  it("every phone door is a section the router accepts", () => {
    const valid = src.slice(src.indexOf("const VALID_SECTIONS"), src.indexOf("]);", src.indexOf("const VALID_SECTIONS")));
    for (const id of mobileIds()) {
      assert.ok(valid.includes(`"${id}"`), `mobile tab "${id}" is not in VALID_SECTIONS — it would dead-end`);
    }
  });
});
