/**
 * THE ONBOARDING HEADER RAN OFF THE RIGHT EDGE OF A PHONE.
 *
 * At 375px, /onboarding/setup measured document scrollWidth 424 > 375.
 * `header.f4-chrome` (FormationChrome.jsx) is a single-line flex row holding
 * the brand, the step label and two `.f4-quiet` doors — "Classic setup
 * (Terminal)" and "Look around (no Mac)" (OnboardingSetup.jsx). The row could
 * not wrap, each quiet door carried an 18px margin, and the 900px block only
 * narrowed the padding, so the last door was cut off at the right edge: the
 * way out to "look around without a Mac" was unreachable on a phone.
 *
 * Source assertion, like the other phone suites here (there is no browser on
 * this machine to measure scrollWidth): inside the existing
 * `@media (max-width: 900px)` block the chrome must wrap, and the quiet doors
 * must drop the desktop margin so a wrapped line starts at the gutter. The
 * desktop rule itself must stay a single line — this is a phone fix, not a
 * restyle.
 *
 * Mutation: delete `flex-wrap: wrap` from the 900px `.f4-chrome` rule, or
 * move it into the desktop rule → red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

const css = read("src/styles/formation-v4.css")
  .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""));

function mediaBlock(source, maxWidthPx) {
  const re = new RegExp(`@media \\(max-width:\\s*${maxWidthPx}px\\) \\{`);
  const m = re.exec(source);
  assert.ok(m, `@media (max-width: ${maxWidthPx}px) is missing`);
  let depth = 0;
  let i = m.index + m[0].length - 1;
  const start = i;
  for (; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(start + 1, i);
    }
  }
  assert.fail(`unclosed @media (max-width: ${maxWidthPx}px)`);
}

/** Every declaration body whose selector list names `selector` exactly. */
function rulesFor(source, selector) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(source))) {
    const selectors = m[1].split(",").map((s) => s.trim());
    if (selectors.includes(selector)) out.push(m[2]);
  }
  return out.join("\n");
}

function topLevel(source) {
  // Strip every @media block so only the desktop rules remain.
  let outText = "";
  let i = 0;
  while (i < source.length) {
    const at = source.indexOf("@media", i);
    if (at < 0) { outText += source.slice(i); break; }
    outText += source.slice(i, at);
    let j = source.indexOf("{", at);
    let depth = 0;
    for (; j < source.length; j++) {
      if (source[j] === "{") depth++;
      else if (source[j] === "}") { depth--; if (depth === 0) break; }
    }
    i = j + 1;
  }
  return outText;
}

describe("the onboarding header fits in a phone", () => {
  it("the header is the chrome these rules style", () => {
    assert.match(read("src/components/FormationChrome.jsx"), /<header className="f4-chrome">/);
    const setup = read("src/pages/OnboardingSetup.jsx");
    assert.match(setup, /className="f4-quiet"[\s\S]*Classic setup \(Terminal\)/);
    assert.match(setup, /className="f4-quiet"[\s\S]*Look around \(no machine\)/);
  });

  it("at 900px and below, .f4-chrome wraps instead of running off the edge", () => {
    const phone = rulesFor(mediaBlock(css, 900), ".f4-chrome");
    assert.match(phone, /flex-wrap:\s*wrap/, "the 900px block must let .f4-chrome wrap");
  });

  it("at 900px and below, the quiet doors drop the desktop 18px margin", () => {
    const phone = rulesFor(mediaBlock(css, 900), ".f4-quiet");
    assert.match(phone, /margin-left:\s*0\b/, "a wrapped .f4-quiet must start at the gutter");
  });

  it("the desktop header is unchanged — one line, no wrap", () => {
    const desktop = rulesFor(topLevel(css), ".f4-chrome");
    assert.match(desktop, /display:\s*flex/);
    assert.doesNotMatch(desktop, /flex-wrap:\s*wrap/, "the wrap belongs to the phone block, not desktop");
    assert.match(rulesFor(topLevel(css), ".f4-quiet"), /margin-left:\s*18px/);
  });
});
