/**
 * AN INVITE DOES NOT PROMISE A SHARED SUBSCRIPTION (legal audit 2026-11-13,
 * L-17, the copy half).
 *
 * Settings and COMPANY_INVITE said "Invite someone who already pays Claude or
 * Cursor. They bring their subscription; we are the company." Two defects:
 * it is untrue (a member cannot hire, start work or answer Needs You —
 * OWNER_ONLY_WORKSPACE_ACTIONS in supabase/functions/_shared/iam.ts, and
 * answer/index.ts refuses a member), and it reads as an invitation to route
 * work through someone else's consumer plan. COMPANY_LANDING_SUB and the SPA
 * shell's meta description said "on your subscription … not another model
 * bill"; they now say "Works with your own Claude Code account or API key."
 *
 * THE OBSERVABLE: the strings the product ships — the constants as imported,
 * the Settings JSX text, and index.html's meta description. Broken: each
 * matches SHARED_PLAN. Fixed: none does, and the invite sentence names the
 * owner-only limit, which this file also checks still holds in iam.ts — if a
 * member is ever allowed to start work, the sentence must change, and this
 * goes red to say so.
 *
 * NOT changed, NOT covered: the landing (public/clearline-landing-v4.html,
 * live `/`, lock-sensitive) still says "You already pay them" and carries
 * the Claude and Cursor names in its title; wording proposed to the founder.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import * as client from "../src/lib/customer-company.js";
import * as base44 from "../base44/shared/customer-company.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const flat = (s) => String(s).replace(/\s+/g, " ");

const SHARED_PLAN = /bring\w*\s+(their|your)\s+subscription|already\s+pays?\s+(for\s+)?(Claude|Cursor)|on\s+(your|their)\s+subscription|model\s+bill/i;

describe("the invite and subscription copy says only what is true", () => {
  it("HARNESS: the matcher catches the old sentences, re-wrapped", () => {
    for (const s of [
      "Invite someone who already pays Claude or Cursor. They bring their subscription; we are the company.",
      "They bring\n   their   subscription",
      "on your subscription. SessionTwin is the office — not another model bill.",
    ]) assert.match(flat(s), SHARED_PLAN, s);
  });

  for (const [name, mod] of [["src/lib", client], ["base44/shared", base44]]) {
    it(`${name}: COMPANY_INVITE and COMPANY_LANDING_SUB carry no shared-plan promise`, () => {
      for (const key of ["COMPANY_INVITE", "COMPANY_LANDING_SUB", "COMPANY_LANDING_TITLE"]) {
        assert.equal(typeof mod[key], "string", `HARNESS: ${key} is not exported`);
        assert.doesNotMatch(mod[key], SHARED_PLAN, `${name} ${key}: ${mod[key]}`);
      }
      assert.match(mod.COMPANY_LANDING_SUB, /your own Claude Code account or API key/);
    });
  }

  it("Settings says the invite sentence, and no shared-plan promise", () => {
    const settings = read("src/pages/Settings.jsx");
    assert.ok(settings.includes(client.COMPANY_INVITE), "Settings no longer says COMPANY_INVITE");
    assert.doesNotMatch(flat(settings), SHARED_PLAN);
  });

  it("the SPA shell's meta description says what it works with", () => {
    const meta = read("index.html").match(/<meta name="description" content="([^"]*)"/)?.[1];
    assert.ok(meta, "HARNESS: index.html has no meta description");
    assert.doesNotMatch(meta, SHARED_PLAN);
    assert.doesNotMatch(meta, /you already pay/i);
    assert.match(meta, /your own Claude Code account or API key/);
  });

  it("the invite's owner-only limit is still what the plane enforces", () => {
    const iam = read("supabase/functions/_shared/iam.ts");
    const list = iam.slice(iam.indexOf("OWNER_ONLY_WORKSPACE_ACTIONS = Object.freeze(["));
    assert.ok(list.length < iam.length, "HARNESS: OWNER_ONLY_WORKSPACE_ACTIONS moved");
    const block = list.slice(0, list.indexOf("]);"));
    for (const action of ["hire_agent", "create_objective", "start_machine_mission"]) {
      assert.match(block, new RegExp(`"${action}"`), `${action} is no longer owner-only — the invite sentence is now untrue`);
    }
    assert.match(read("supabase/functions/answer/index.ts"), /members cannot answer an approval/,
      "a member can now answer Needs You — the invite sentence is now untrue");
  });
});
