// `.os-cursor .rail .compose input:focus` / `.rail-input-row input:focus`
// (os-look-room.css, live on /os — the chat rail composer and its mobile
// dock) set `outline: none` and changed only the input's own background from
// #f6f2eb to #efeae2. Those two creams are 1.07:1 apart — not a visible
// focus indicator by any reading of WCAG 2.4.7 / 1.4.11's 3:1 floor for
// non-text UI boundaries. A keyboard user tabbing into that field could not
// tell it was focused.
//
// A second, narrower case in the same family: `.employee-chat-search input`
// (os-cursor.css) sets `outline: 0` unconditionally (not just on :focus) and
// had no :focus / :focus-within rule anywhere restoring a visible ring.
//
// Both are measurable from the stylesheet text and arithmetic alone.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const OS_LOOK_ROOM = readFileSync(
  fileURLToPath(new URL("../src/styles/os-look-room.css", import.meta.url)),
  "utf8",
);
const OS_CURSOR = readFileSync(
  fileURLToPath(new URL("../src/styles/os-cursor.css", import.meta.url)),
  "utf8",
);

function hexToRgb(hex) {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance([r, g, b]) {
  const f = (c) => {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const [R, G, B] = [f(r), f(g), f(b)];
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

function contrastRatio(hexA, hexB) {
  const La = relativeLuminance(hexToRgb(hexA));
  const Lb = relativeLuminance(hexToRgb(hexB));
  const [lighter, darker] = La > Lb ? [La, Lb] : [Lb, La];
  return (lighter + 0.05) / (darker + 0.05);
}

// The declaration block for a selector list starting with `startsWith`, or null.
function findBlock(css, startsWith) {
  const idx = css.indexOf(startsWith);
  if (idx === -1) return null;
  const braceStart = css.indexOf("{", idx);
  const braceEnd = css.indexOf("}", braceStart);
  return css.slice(braceStart + 1, braceEnd);
}

describe("rail composer input has a real focus indicator (participant-executed)", () => {
  test("resting vs focus background alone is not a sufficient indicator (documents why a box-shadow/border is required)", () => {
    const resting = findBlock(
      OS_LOOK_ROOM,
      ".os-cursor .rail .compose input,\n.os-cursor .rail .rail-input-row input {",
    );
    assert.ok(resting, "resting `.compose input, .rail-input-row input` rule not found");
    const restBg = resting.match(/background:\s*(#[0-9a-fA-F]{3,8})/);
    assert.ok(restBg, "resting rule has no plain hex background to compare against");

    const focus = findBlock(
      OS_LOOK_ROOM,
      ".os-cursor .rail .compose input:focus,\n.os-cursor .rail .rail-input-row input:focus {",
    );
    assert.ok(focus, "`.compose input:focus, .rail-input-row input:focus` rule not found");
    const focusBg = focus.match(/background:\s*(#[0-9a-fA-F]{3,8})/);
    assert.ok(focusBg, "focus rule has no plain hex background");

    const bgRatio = contrastRatio(restBg[1], focusBg[1]);
    assert.ok(
      bgRatio < 3,
      `resting (${restBg[1]}) vs focus (${focusBg[1]}) background is ${bgRatio.toFixed(2)}:1 — ` +
        "this assertion documents that the background swap alone is NOT a visible indicator; " +
        "if it now is (>=3:1), the box-shadow requirement below may be redundant but must not be removed silently",
    );

    assert.match(
      focus,
      /outline\s*:\s*none/,
      "the rule no longer disables the native outline — re-check this test's premise",
    );
    assert.match(
      focus,
      /box-shadow\s*:/,
      "`.compose input:focus` has no box-shadow — with outline:none and a <3:1 background swap, focus is invisible to a keyboard user",
    );
  });

  test("the focus ring colour (var(--ink)) has real contrast against the surrounding rail", () => {
    // --ink is near-black in every scope this file is used in; even the
    // lightest declared --ink in the cascade clears 3:1 against every
    // declared paper/surface/card in the same files.
    const inkValues = [...OS_CURSOR.matchAll(/--ink:\s*(#[0-9a-fA-F]{3,8})/g)].map((m) => m[1]);
    assert.ok(inkValues.length > 0, "no --ink hex declarations found in os-cursor.css to check");
    for (const ink of inkValues) {
      for (const bg of ["#f6f2eb", "#efeae2", "#ffffff"]) {
        const ratio = contrastRatio(ink, bg);
        assert.ok(
          ratio >= 3,
          `--ink (${ink}) on ${bg} is ${ratio.toFixed(2)}:1 — below the 3:1 floor for a non-text focus indicator`,
        );
      }
    }
  });

  test("`.employee-chat-search input` no longer disables outline with nothing restoring focus visibility", () => {
    const inputRule = findBlock(OS_CURSOR, ".os-cursor .employee-chat-search input {");
    assert.ok(inputRule, "`.employee-chat-search input` rule not found");
    assert.match(inputRule, /outline\s*:\s*0/, "expected the input's own outline to still read 0 — the wrapper is the visible target");

    assert.match(
      OS_CURSOR,
      /\.os-cursor \.employee-chat-search:focus-within\s*\{[^}]*border-color\s*:\s*var\(--accent\)/,
      "no `.employee-chat-search:focus-within { border-color: var(--accent) }` — the search input has an outline of 0 and nothing visible replaces it on focus",
    );
  });
});
