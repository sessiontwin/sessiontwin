/**
 * THE-COMPANY §38.1: no surface advertises a price we do not charge.
 *
 * Until 2026-09-17 the landing carried "$29" in its nav and "Claude is yours.
 * The office is $29." as its closing headline. The checkout reads its amount
 * from Stripe at runtime and production Stripe is unconfigured, so the page
 * named a number nothing charges. The law prescribes the anchor sentence with
 * no figure. Same section: the seven named portraits are an example office,
 * not a headcount, and engineering words stay off the happy path.
 *
 * Pinned in the source AND in dist/ — the artifact — because a guard on the
 * component alone is how a banned claim reached production before.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT, readBuilt, LANDING_SETTLED } from "./built-dist.js";

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const SOURCE = read("public/clearline-landing-v4.html");
const PRICE_FIGURE = /\$\s?\d|\d+\s?(?:USD|usd|dollars)\b|\/mo\b|per month/i;

describe("the landing advertises no price", () => {
  let built;
  before(() => {
    readBuilt("index.html", { settled: LANDING_SETTLED }); // waits out a mid-suite rebuild; fails loudly if dist/ never settles
    built = readBuilt("index.html", { settled: LANDING_SETTLED });
  });

  it("names no figure, in the source or in the shipped page", () => {
    assert.doesNotMatch(SOURCE, PRICE_FIGURE);
    assert.doesNotMatch(built, PRICE_FIGURE);
  });

  it("carries the §38.1 anchor sentence verbatim where the price used to be", () => {
    const anchor = "The user pays for the workers already. This is the company they work in.";
    assert.ok(SOURCE.includes(`<h2 class="t">${anchor}</h2>`), "the anchor is the closing headline");
    assert.ok(built.includes(anchor), `dist/index.html lacks the anchor — its head reads: ${JSON.stringify(built.slice(0, 160))} (${built.length} bytes)`);
    assert.match(SOURCE, /<a href="#bill">Plan<\/a>/, "the nav item is Plan, not a number");
  });

  it("the cast strip says it is an example office, before the seven names", () => {
    const strip = SOURCE.indexOf('id="floor"');
    const example = SOURCE.indexOf("Example office", strip);
    const firstName = SOURCE.indexOf("I'm Elena.", strip);
    assert.ok(strip > 0 && example > strip && example < firstName, "'Example office' must head the strip, above the first portrait");
    assert.match(SOURCE, /not your live headcount/);
  });

  it("the FAQ speaks the founder's words — no 'worker' on the happy path — while every honest answer stays", () => {
    const faq = SOURCE.slice(SOURCE.indexOf('id="defeats"'), SOURCE.indexOf('class="cta-band'));
    assert.doesNotMatch(faq, /\bworker\b/i, "AUDIT.md §8: worker -> this Mac");
    assert.doesNotMatch(faq, /\bexecutor\b|cli:\/\//i);
    // The honest answers other suites pin, restated here so a copy pass that
    // "cleans up" the vocabulary cannot take a disclosure with it.
    for (const kept of [
      /Not yet\./, /Once is not a night/, /invents no customer count/, /lease, not a lock/,
      /evidence bundle is not on this plane/, /Cursor stays Blocked until LIVE-PROVEN/,
      /needs Node already on this Mac[^<]*<\/strong> The helper is unsigned, so macOS warns/, /Green is the floor, not the ceiling/,
    ]) assert.match(faq, kept);
  });

  it("bin/product-check.js guards the same thing", () => {
    const check = read("bin/product-check.js");
    assert.match(check, /§38\.1/);
    assert.match(check, /landing advertises no price figure/);
    assert.match(check, /dist\/index\.html/);
  });
});
