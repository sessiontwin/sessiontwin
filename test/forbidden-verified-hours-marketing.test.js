/**
 * D5.2 — product/billing copy must not market “verified hours” as the plan
 * meter, invent customer counts, or sell $9/VUH in the UI.
 *
 * VUH measurement is already guarded in `vuh.js` / `billingTruth()`. This file
 * closes the remaining *copy* holes: Settings, BillingSuccess, Runtime, and
 * honest-display summaries.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

/** Strip comments so citations of banned phrases do not trip the scan. */
function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const SURFACES = [
  "src/pages/Settings.jsx",
  "src/pages/BillingSuccess.jsx",
  "src/pages/Runtime.jsx",
  "src/lib/honest-display.js",
];

const FORBIDDEN = [
  {
    id: "pay-per-vuh",
    re: /\$9\s*\/?\s*VUH|pay per verified|priced? per verified hour/i,
    why: "VUH is not customer pricing; $9/VUH must not appear as a product price",
  },
  {
    id: "unlimited-verified",
    re: /unlimited verified/i,
    why: "Plan meter is started runs, not verified runs",
  },
  {
    id: "verified-runs-cap",
    re: /verified runs per month/i,
    why: "Free cap is started runs at enqueue — never 'verified runs'",
  },
  {
    id: "fake-customers-n",
    re: /customers:\s*\d+|Customers:\s*\d+/,
    why: "No fake customers: N counters in product surfaces",
  },
  {
    id: "wall-clock-as-verified",
    re: /verified hours?\s+(from|via|using)\s+(wall[- ]?clock|timestamps?|status)/i,
    why: "Must not claim verified hours from wall-clock or status",
  },
];

describe("forbidden verified-hours marketing strings", () => {
  for (const rel of SURFACES) {
    it(`${rel} has no forbidden metering/pricing marketing`, () => {
      const src = codeOnly(read(rel));
      for (const rule of FORBIDDEN) {
        assert.doesNotMatch(src, rule.re, `${rel}: ${rule.why}`);
      }
    });
  }

  it("Settings Plan copy names started runs and refuses VUH-as-price", () => {
    const src = read("src/pages/Settings.jsx");
    // Founder vocabulary (2026-09-17): "runs when they start" is the same
    // meter "started runs at enqueue" named; "bill verified hours" is what
    // "invoice VUH" meant. The claims pinned are unchanged.
    assert.match(src, /runs when they start/i);
    assert.match(src, /not verified hours/i);
    assert.match(src, /never from wall-clock or mission status/i);
    assert.match(src, /do not bill verified hours today/i);
    assert.doesNotMatch(src, /\bVUH\b|at enqueue/, "engineering words are back on the Plan pane");
    assert.doesNotMatch(src, /Unlimited verified/i);
    assert.doesNotMatch(src, /customers:\s*\d+/i);
  });

  it("honest-display usage summary says started runs", () => {
    const src = codeOnly(read("src/lib/honest-display.js"));
    assert.match(src, /started runs/);
    assert.doesNotMatch(src, /\/ \$\{limit\} free runs/);
  });

  it("Runtime does not invent a paying-customer population", () => {
    const src = codeOnly(read("src/pages/Runtime.jsx"));
    assert.doesNotMatch(src, /Paying customers get/i);
  });

  it("BillingSuccess keeps verifier honesty", () => {
    const src = read("src/pages/BillingSuccess.jsx");
    assert.match(src, /Started runs are metered/i);
    // Until 2026-11-13 this asserted /independent verifier/ — it pinned the
    // overstatement legal audit L-20 found (the verifier runs participant-
    // authored tests and was escaped 2026-08-25). It now pins the limit.
    assert.match(src, /verifier's recorded verdict/i);
    assert.match(src, /only as honest as those tests/i);
    assert.doesNotMatch(codeOnly(src), /independent verifier/i);
    assert.doesNotMatch(src, /Unlimited verified/i);
  });
});
