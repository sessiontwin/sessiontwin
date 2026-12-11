/**
 * PLAN-CUSTOMER-COMPANY — the office is sold; tokens stay with the customer.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMPANY_ONE_SENTENCE,
  COMPANY_WHO_PAYS,
  COMPANY_INVITE,
  COMPANY_LANDING_TITLE,
} from "../base44/shared/customer-company.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

describe("customer company copy", () => {
  it("one sentence does not claim overnight or that we include the AI", () => {
    const blob = [COMPANY_ONE_SENTENCE, COMPANY_WHO_PAYS, COMPANY_LANDING_TITLE].join("\n");
    assert.match(blob, /You already pay them/);
    assert.match(blob, /not the model/);
    assert.doesNotMatch(blob, /walk away|close (your )?laptop|works while you sleep/i);
    assert.doesNotMatch(blob, /we include the AI/i);
  });

  it("onboarding, connect, settings, and landing reuse the sentence", () => {
    const onboard = read("src/pages/Onboarding.jsx");
    const setup = read("src/pages/OnboardingSetup.jsx");
    const tools = read("src/components/MachineToolConnectors.jsx");
    const settings = read("src/pages/Settings.jsx");
    const landing = read("public/clearline-landing-v4.html");
    assert.match(onboard, /Name the company|What's the company called/);
    assert.match(setup, /COMPANY_ONE_SENTENCE/);
    assert.match(tools, /COMPANY_ONE_SENTENCE/);
    assert.match(settings, /Claude and Cursor tokens bill your subscription/);
    // Until 2026-11-13 this pinned "Invite someone who already pays Claude or
    // Cursor" — the untrue sentence legal audit L-17 found (a member cannot
    // queue work, and it invited plan sharing). It now pins the shared constant.
    assert.ok(settings.includes(COMPANY_INVITE), "Settings does not say the invite sentence COMPANY_INVITE says");
    assert.match(landing, /Bring Claude or Cursor\. You already pay them/);
    assert.match(landing, /We sell the company/);
    assert.doesNotMatch(landing, /walk away/i);
    assert.doesNotMatch(landing, /Try it free/i);
    assert.match(landing, /Sign in/);
  });

  it("cap copy sells the company, not tokens", () => {
    const billing = read("base44/shared/billing.js");
    assert.match(billing, /Claude and Cursor tokens stay on your subscription/);
    assert.match(billing, /Upgrade to Pro for the company/);
  });
});
