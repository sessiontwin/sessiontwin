// `.char-state` is a 9px label rendered under every portrait on /os and
// /formation ("waiting on you", "typing…", role text). `.character` sets its
// own `--text-faint` right on the element that uses it, which shadows the
// `.os-cursor { --text-faint: var(--faint); }` fix in os-cursor.css for the
// whole subtree — a fix at one scope silently undone by a component's own
// re-declaration one level down.
//
// oklch(0.65 0.01 270), the value this file carried until 2026-09-18,
// resolves to rgb(141,143,149): 2.79:1 on the paper (#f3eee3) and 3.23:1 on
// white. WCAG AA requires 4.5:1 for text this small. Measured arithmetically
// from the token values — no screenshot, no browser, no oracle.
//
// This is exactly the shape of the already-fixed --mute regression recorded
// in brand-tokens.css (#8a8174 -> #6b645c), but in a different token
// (--text-faint) that the earlier wave's fix did not reach because it lives
// in a different file and is re-declared per-component.

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CHARACTERS_CSS = readFileSync(
  fileURLToPath(new URL("../src/styles/characters.css", import.meta.url)),
  "utf8",
);
const BRAND_TOKENS_CSS = readFileSync(
  fileURLToPath(new URL("../src/styles/brand-tokens.css", import.meta.url)),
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

// `.character{--text-faint:<value>}` — the exact declaration this test pins.
function readCharacterTextFaint(css) {
  const m = css.match(/\.character\s*\{\s*--text-faint\s*:\s*([^;}]+)[;}]/);
  assert.ok(m, "`.character{--text-faint:...}` not found in characters.css — selector or declaration moved");
  return m[1].trim();
}

function readToken(css, name) {
  const re = new RegExp(`${name}\\s*:\\s*(#[0-9a-fA-F]{3,8})\\s*;`);
  const m = css.match(re);
  assert.ok(m, `${name} not found as a hex value in brand-tokens.css`);
  return m[1];
}

const AA_SMALL_TEXT = 4.5;

describe("`.character`'s --text-faint meets AA on both live surfaces (participant-executed)", () => {
  const paper = readToken(BRAND_TOKENS_CSS, "--paper");
  const value = readCharacterTextFaint(CHARACTERS_CSS);

  test("the declared value is a plain hex colour, not an unmeasured oklch() the earlier fix bypassed", () => {
    assert.match(
      value,
      /^#[0-9a-fA-F]{3,8}$/,
      `--text-faint is "${value}" — this suite computes sRGB hex contrast; an oklch() value here is exactly the class of bug this test exists to catch`,
    );
  });

  test("contrast against the paper (#f3eee3) clears 4.5:1 for 9px .char-state text", () => {
    const ratio = contrastRatio(value, paper);
    assert.ok(
      ratio >= AA_SMALL_TEXT,
      `${value} on ${paper} is ${ratio.toFixed(2)}:1 — below the ${AA_SMALL_TEXT}:1 AA floor for small text`,
    );
  });

  test("contrast against white (#ffffff) clears 4.5:1", () => {
    const ratio = contrastRatio(value, "#ffffff");
    assert.ok(
      ratio >= AA_SMALL_TEXT,
      `${value} on #ffffff is ${ratio.toFixed(2)}:1 — below the ${AA_SMALL_TEXT}:1 AA floor for small text`,
    );
  });

  test("os-cursor.css's own fix (--text-faint: var(--faint)) is still in place, so this is not the only guard", () => {
    const OS_CURSOR_CSS = readFileSync(
      fileURLToPath(new URL("../src/styles/os-cursor.css", import.meta.url)),
      "utf8",
    );
    assert.match(
      OS_CURSOR_CSS,
      /\.os-cursor\s*\{[^}]*--text-faint\s*:\s*var\(--faint\)/,
      "os-cursor.css no longer maps --text-faint to --faint — the ancestor-scope fix this file's comment describes has moved or been removed",
    );
  });
});
