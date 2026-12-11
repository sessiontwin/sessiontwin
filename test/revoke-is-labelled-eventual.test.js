/**
 * Wave 6 P2 — revoke labelling honesty.
 *
 * Membership remove / role change bump live Workspace + acl_epoch, but
 * denormalized row ACLs heal eventually under Base44 LWW. API responses and
 * the Settings copy must say "eventual", never "immediate".
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = readFileSync(join(ROOT, "base44/functions/workspace/entry.js"), "utf8");
const SETTINGS = readFileSync(join(ROOT, "src/pages/Settings.jsx"), "utf8");

const EVENTUAL =
  /revoke:\s*"eventual — denormalized row ACLs heal on the next load \(Base44 LWW\)"/;

describe("revoke labelling — eventual where LWW", () => {
  it("remove_member returns the eventual revoke label", () => {
    const idx = ENTRY.indexOf('action === "remove_member"');
    assert.ok(idx > 0, "remove_member handler missing");
    const block = ENTRY.slice(idx, idx + 1800);
    assert.match(block, EVENTUAL);
    assert.equal(/\bimmediately revoke\b|\binstant revoke\b|\bimmediate-revoke guarantee\b/i.test(block), false);
  });

  it("assign_role returns the eventual revoke label", () => {
    const idx = ENTRY.indexOf('action === "assign_role"');
    assert.ok(idx > 0, "assign_role handler missing");
    // Comment documenting non-immediate revoke sits just above the action.
    const block = ENTRY.slice(Math.max(0, idx - 500), idx + 2200);
    assert.match(block, EVENTUAL);
    assert.match(block, /not an immediate-revoke guarantee/);
  });

  it("Settings Members copy names eventual heal, not immediate revoke", () => {
    assert.match(SETTINGS, /heal eventually/i);
    assert.match(SETTINGS, /last-write-wins|Base44/i);
    assert.match(SETTINGS, /revoke=<code>eventual<\/code>|revoke=eventual|Label: revoke/);
    assert.equal(/\bimmediately revoke\b|\binstant revoke\b/i.test(SETTINGS), false);
  });
});
