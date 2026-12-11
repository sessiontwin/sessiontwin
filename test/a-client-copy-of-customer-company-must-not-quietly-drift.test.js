/**
 * THE SAME-NAMED TRAP, one more instance: `src/lib/customer-company.js` IS A
 * COPY — its own header says so ("First-class SPA copy (2026-08-30, base44
 * cutover step 1)... Keep the two in sync until every importer is
 * repointed here"). `src/pages/OnboardingSetup.jsx` and
 * `src/components/MachineToolConnectors.jsx` both import `../lib/
 * customer-company.js` — the src/lib copy — TODAY (confirmed below by
 * resolving the specifier from the page source itself, not by assuming the
 * header's own claim still holds; the header's "this file is not yet
 * referenced" is already stale evidence of exactly the drift this file
 * guards against, one layer up, in prose rather than code).
 *
 * Meanwhile `test/customer-company-copy.test.js` — the only existing suite
 * that exercises `COMPANY_ONE_SENTENCE` / `COMPANY_WHO_PAYS` /
 * `COMPANY_LANDING_TITLE` as values, not just as substrings referenced by
 * name in page source — imports every one of them from
 * `base44/shared/customer-company.js`. Zero test in this repository, before
 * this file, ever imported a value out of `src/lib/customer-company.js`. The
 * two files are byte-identical (comments aside) today, which is exactly what
 * makes the gap invisible: every one of those assertions currently happens to
 * hold for the copy that ships too, by coincidence of the two files agreeing,
 * not because anything pins them together or grades the shipped one directly.
 * A wording fix landed in `base44/shared/customer-company.js` alone — the
 * same shape `the-badge-is-graded-on-the-copy-the-page-imports.test.js`
 * documents actually happening to `formation-recommend.js` on 2026-09-04 —
 * would leave the live `/onboarding-setup` and `/os` MachineToolConnectors
 * panel showing the old sentence while every existing suite stayed green.
 *
 * THIS FILE DOES TWO THINGS, deliberately kept in one file because they are
 * the same defect seen from two sides:
 *
 *   1. Resolves the specifier `OnboardingSetup.jsx` and
 *      `MachineToolConnectors.jsx` actually import (not a hardcoded path —
 *      see `the-badge-is-graded-on-the-copy-the-page-imports.test.js`'s own
 *      reasoning for why a constant path would not follow a future
 *      re-point), loads THAT module, and grades the copy's values directly:
 *      the honesty rules `customer-company-copy.test.js` already enforces on
 *      the base44 copy, restated here against the copy the page loads.
 *   2. A body-equality drift guard, identical in construction to
 *      `a-client-copy-of-machine-tools-must-not-quietly-drift.test.js`, so a
 *      future edit to either file alone is caught even before it reaches a
 *      wording assertion this file happens to check.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE44_PATH = join(ROOT, "base44/shared/customer-company.js");
const CLIENT_PATH = join(ROOT, "src/lib/customer-company.js");
const ONBOARDING_SETUP_PAGE = join(ROOT, "src/pages/OnboardingSetup.jsx");
const MACHINE_TOOL_CONNECTORS = join(ROOT, "src/components/MachineToolConnectors.jsx");

/** Same construction as a-client-copy-of-machine-tools-must-not-quietly-drift.test.js. */
function stripLeadingBlockComment(source) {
  if (!source.startsWith("/**")) return source;
  const end = source.indexOf("*/");
  if (end === -1) return source;
  return source.slice(end + 2).replace(/^\n/, "");
}

/** Resolve the specifier a page's own source actually names for a given import. */
function resolveImportedModule(pageSource, pagePath, importedName) {
  const re = new RegExp(`import\\s*\\{[^}]*\\b${importedName}\\b[^}]*\\}\\s*from\\s*["']([^"']+)["']`, "s");
  const m = pageSource.match(re);
  assert.ok(m, `${pagePath} no longer imports ${importedName} by that name — this suite is grading nothing until it is repointed`);
  return m[1];
}

describe("the copy the pages actually import — resolved, not assumed", () => {
  let onboardingModuleUrl;
  let connectorsModuleUrl;
  let onboardingMod;
  let connectorsMod;

  before(async () => {
    const onboardingSrc = readFileSync(ONBOARDING_SETUP_PAGE, "utf8");
    const connectorsSrc = readFileSync(MACHINE_TOOL_CONNECTORS, "utf8");
    const onboardingSpecifier = resolveImportedModule(onboardingSrc, "OnboardingSetup.jsx", "COMPANY_ONE_SENTENCE");
    const connectorsSpecifier = resolveImportedModule(connectorsSrc, "MachineToolConnectors.jsx", "COMPANY_ONE_SENTENCE");
    onboardingModuleUrl = new URL(onboardingSpecifier, `file://${ONBOARDING_SETUP_PAGE}`).href;
    connectorsModuleUrl = new URL(connectorsSpecifier, `file://${MACHINE_TOOL_CONNECTORS}`).href;
    onboardingMod = await import(onboardingModuleUrl);
    connectorsMod = await import(connectorsModuleUrl);
  });

  it("both pages resolve to src/lib/customer-company.js today — the file this suite must grade to grade the shipped copy", () => {
    // Compare paths, not URL strings: a resolved URL percent-encodes a space
    // ("Mobile%20Documents") and a hand-built `file://${path}` does not, so the
    // string form was red on any checkout whose path has a space.
    assert.equal(fileURLToPath(onboardingModuleUrl), CLIENT_PATH,
      "OnboardingSetup.jsx no longer imports src/lib/customer-company.js — if it was repointed to base44/shared "
      + "deliberately, that is a real reversal of the 2026-08-30 cutover and worth its own note, not a silent pass here");
    assert.equal(fileURLToPath(connectorsModuleUrl), CLIENT_PATH,
      "MachineToolConnectors.jsx no longer imports src/lib/customer-company.js — same caveat as above");
  });

  it("the copy the pages import does not claim overnight or walk-away, and does not say we include the AI", () => {
    const { COMPANY_ONE_SENTENCE, COMPANY_WHO_PAYS, COMPANY_LANDING_TITLE } = onboardingMod;
    const blob = [COMPANY_ONE_SENTENCE, COMPANY_WHO_PAYS, COMPANY_LANDING_TITLE].join("\n");
    assert.match(blob, /You already pay them/);
    assert.match(blob, /not the model/);
    assert.doesNotMatch(blob, /walk away|close (your )?laptop|works while you sleep/i);
    assert.doesNotMatch(blob, /we include the AI/i);
  });

  it("both pages' own copy of the module export byte-identical strings — one module, not two agreeing by luck", () => {
    for (const key of ["COMPANY_ONE_SENTENCE", "COMPANY_WHO_PAYS", "COMPANY_OFFICE", "COMPANY_INVITE", "COMPANY_LANDING_TITLE", "COMPANY_LANDING_SUB"]) {
      assert.equal(connectorsMod[key], onboardingMod[key], `${key} differs between the two pages' resolved modules`);
    }
  });
});

describe("src/lib/customer-company.js must not quietly drift from base44/shared/customer-company.js", () => {
  it("base44/shared/customer-company.js is on disk — this guard fails rather than skips if it is gone", () => {
    assert.ok(existsSync(BASE44_PATH), `${BASE44_PATH} not found`);
  });

  it("src/lib/customer-company.js is on disk — the first-class SPA copy exists", () => {
    assert.ok(existsSync(CLIENT_PATH), `${CLIENT_PATH} not found. The SPA copy created on 2026-08-30 (base44 cutover step 1) is missing.`);
  });

  it("src/lib/customer-company.js body matches base44/shared/customer-company.js body (header comment excluded)", () => {
    const base44Source = readFileSync(BASE44_PATH, "utf8");
    const clientSource = readFileSync(CLIENT_PATH, "utf8");
    const base44Body = stripLeadingBlockComment(base44Source);
    const clientBody = stripLeadingBlockComment(clientSource);
    assert.ok(base44Body !== base44Source || !base44Source.startsWith("/**"), "header-stripping left base44 source unchanged but it begins with /** — update the parser in this file");
    assert.ok(clientBody !== clientSource || !clientSource.startsWith("/**"), "header-stripping left client source unchanged but it begins with /** — update the parser in this file");
    assert.equal(
      clientBody,
      base44Body,
      "src/lib/customer-company.js has drifted from base44/shared/customer-company.js (header comments "
      + "excluded from comparison). OnboardingSetup.jsx and MachineToolConnectors.jsx import the src/lib "
      + "copy — a wording fix landed only in base44/shared never reaches either screen.",
    );
  });

  it("guards the guard: a one-line body difference is caught by the same string comparison", () => {
    const base44Source = readFileSync(BASE44_PATH, "utf8");
    const base44Body = stripLeadingBlockComment(base44Source);
    const driftedBody = base44Body + "\n// planted drift — not in base44\n";
    assert.notEqual(driftedBody, base44Body, "the string comparison did not notice a planted body difference — this guard would be decorative");
  });
});
