// `--warn` is painted as plain text with no soft chip behind it in
// `.f4 .pill.wait { color: var(--warn); }` (formation-v4.css) — live on
// /onboarding and /onboarding/setup, where `.f4 .pill` sets `background:
// none`, so the effective background is `.f4`'s own `background: var(--paper)`.
//
// #a35c00 measured 4.44:1 against #f3eee3 — below the 4.5:1 AA floor for
// normal text, by a hair. Every other place `--warn` is read pairs it with
// `--warn-soft`, `--surface` or `--card`, where the old value already
// cleared AA; this is the one bare case, and it is measurable from the
// token values alone — no rendering required.

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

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

function readToken(css, name, file) {
  const re = new RegExp(`${name}\\s*:\\s*(#[0-9a-fA-F]{3,8})\\s*;`);
  const m = css.match(re);
  assert.ok(m, `${name} not found as a hex value in ${file}`);
  return m[1];
}

const AA_NORMAL_TEXT = 4.5;

describe("--warn meets AA where it is painted directly on paper (participant-executed)", () => {
  const BRAND_TOKENS = readFileSync(
    fileURLToPath(new URL("../src/styles/brand-tokens.css", import.meta.url)),
    "utf8",
  );
  const OS_CURSOR = readFileSync(
    fileURLToPath(new URL("../src/styles/os-cursor.css", import.meta.url)),
    "utf8",
  );
  const FORMATION_V4 = readFileSync(
    fileURLToPath(new URL("../src/styles/formation-v4.css", import.meta.url)),
    "utf8",
  );

  test("`.f4 .pill.wait` still has no background of its own, so this text really does sit on --paper", () => {
    assert.match(
      FORMATION_V4,
      /\.f4 \.(cwp-row \.)?pill,\s*\n\.f4 \.pill\s*\{[^}]*background:\s*none/,
      "`.f4 .pill` no longer sets background: none — if it now paints a soft chip behind `.wait`, this test's premise (bare text on --paper) no longer holds and should be revisited, not silently left green",
    );
    assert.match(
      FORMATION_V4,
      /\.f4 \.pill\.wait\s*\{\s*color:\s*var\(--warn\)/,
      "`.f4 .pill.wait { color: var(--warn) }` moved or was removed",
    );
  });

  test("brand-tokens.css --warn clears 4.5:1 against --paper", () => {
    const warn = readToken(BRAND_TOKENS, "--warn", "brand-tokens.css");
    const paper = readToken(BRAND_TOKENS, "--paper", "brand-tokens.css");
    const ratio = contrastRatio(warn, paper);
    assert.ok(
      ratio >= AA_NORMAL_TEXT,
      `${warn} on ${paper} is ${ratio.toFixed(2)}:1 — below the ${AA_NORMAL_TEXT}:1 AA floor`,
    );
  });

  test("brand-tokens.css --warn still clears AA against --warn-soft and white (no regression from the fix)", () => {
    const warn = readToken(BRAND_TOKENS, "--warn", "brand-tokens.css");
    const warnSoft = readToken(BRAND_TOKENS, "--warn-soft", "brand-tokens.css");
    assert.ok(contrastRatio(warn, warnSoft) >= AA_NORMAL_TEXT, "--warn on --warn-soft regressed below 4.5:1");
    assert.ok(contrastRatio(warn, "#ffffff") >= AA_NORMAL_TEXT, "--warn on white regressed below 4.5:1");
  });

  test("os-cursor.css's own --warn (the /os paper's copy of the same colour) also clears 4.5:1 on its local --paper", () => {
    const warn = readToken(OS_CURSOR, "--warn", "os-cursor.css");
    const paper = readToken(OS_CURSOR, "--paper", "os-cursor.css");
    const ratio = contrastRatio(warn, paper);
    assert.ok(
      ratio >= AA_NORMAL_TEXT,
      `${warn} on ${paper} is ${ratio.toFixed(2)}:1 — below the ${AA_NORMAL_TEXT}:1 AA floor`,
    );
  });
});
