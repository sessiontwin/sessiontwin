// A button the founder cannot see is not a button.
//
// `.os-cursor button { border: 0; background: none }` is the reset for bare
// buttons — icon buttons, list rows, chips — which should look like the text they
// sit in. But its specificity is (0,1,1), and every styled button class
// (`.btn-secondary`, `.btn-danger`, and `.btn`'s own border) is (0,1,0). The reset
// won. So every secondary and danger button in the whole Company OS computed to
// `background: rgba(0,0,0,0); border: 0px none` and rendered as plain text:
// "Review", "Discuss", "View employee", the stale-data "Retry", "Stop this
// objective".
//
// This is not cosmetics. §15 makes cognitive load a product requirement and §14
// says the interface must communicate what is happening — a founder who cannot
// tell what is clickable is being asked to guess. The product's own destructive
// action ("Stop this objective") looked identical to a caption.
//
// Found 2026-08-10 while building the objective surface, in a lane whose brief
// forbade restyling — so it was reported rather than fixed, and fixed here.
//
// Pinned by parsing the stylesheet rather than by a screenshot: the defect is a
// specificity relationship, and that is a fact about the text.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CSS = readFileSync(
  fileURLToPath(new URL("../src/styles/os-cursor.css", import.meta.url)),
  "utf8",
);

/**
 * The declaration block for an exact selector, or null.
 *
 * Anchored to the start of a line on purpose: a bare `indexOf(".btn {")` also
 * matches the tail of `.os-cursor button.btn {`, so it silently read the wrong
 * rule and reported a missing border that was there all along. A lookup that can
 * match the wrong thing is the same defect class this file exists to pin.
 */
function ruleFor(selector) {
  const m = new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`, "m").exec(CSS);
  if (!m) return null;
  return CSS.slice(m.index + m[0].length, CSS.indexOf("}", m.index));
}

describe("a styled button keeps its styling", () => {
  test("the bare-button reset does not reach a .btn", () => {
    // The regression: this selector without :not(.btn) erases every styled button.
    assert.equal(
      CSS.includes(".os-cursor button {"),
      false,
      "the unscoped reset is back — it out-specifies .btn-secondary and .btn-danger, "
      + "and every secondary/danger button in the product renders as plain text",
    );
    assert.ok(
      CSS.includes(".os-cursor button:not(.btn)"),
      "the reset must exclude buttons that opted into .btn",
    );
  });

  test("the reset still applies to bare buttons — it was there for a reason", () => {
    const reset = ruleFor(".os-cursor button:not(.btn)");
    assert.ok(reset, "the bare-button reset is gone entirely");
    assert.match(reset, /border:\s*0/);
    assert.match(reset, /background:\s*none/);
  });

  test("a .btn still declares the surface that makes it visible", () => {
    const base = ruleFor(".btn");
    assert.ok(base, ".btn base rule is missing");
    assert.match(base, /border:\s*1px solid/, ".btn must own a border to be seen");

    const secondary = ruleFor(".btn-secondary");
    assert.ok(secondary, ".btn-secondary is missing");
    assert.match(secondary, /background:\s*var\(--surface\)/);
    assert.match(secondary, /border-color:/);

    const danger = ruleFor(".btn-danger");
    assert.ok(danger, ".btn-danger is missing");
    assert.match(danger, /background:\s*var\(--danger-soft\)/,
      "a destructive action must not look like a caption");
  });

  test("a .btn is still a pointer — the reset used to supply that", () => {
    // The reset carried `cursor: pointer` for every button. Excluding `.btn` from
    // it would have quietly removed the pointer from precisely the buttons most
    // likely to be clicked, which is the same class of bug one layer down.
    const styled = ruleFor(".os-cursor button.btn");
    assert.ok(styled, "nothing restores cursor:pointer to a .btn");
    assert.match(styled, /cursor:\s*pointer/);
  });
});
