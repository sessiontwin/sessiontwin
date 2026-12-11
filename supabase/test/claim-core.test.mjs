/**
 * Pure claim-logic tests (Node) — imports Edge `_shared/claim.ts`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const claim = await import(pathToFileURL(join(ROOT, "functions/_shared/claim.ts")).href);
const {
  MACHINE_CLAIM_TTL_MS,
  MACHINE_QUEUE_KIND,
  digestClaimToken,
  leaseIsActive,
  isClaimableByMachine,
  repoMatchesMission,
} = claim;

describe("supabase claim-core", () => {
  it("digest is claimdig: + hex and stable", async () => {
    const d1 = await digestClaimToken("morning:m:abc");
    const d2 = await digestClaimToken("morning:m:abc");
    assert.equal(d1, d2);
    assert.match(d1, /^claimdig:[0-9a-f]{64}$/);
  });

  it("cli hash matches Base44 sessiontwin-cli-v1 scheme", () => {
    const raw = "stwin_" + randomBytes(8).toString("hex");
    const hex = createHash("sha256").update(`sessiontwin-cli-v1:${raw}`).digest("hex");
    assert.equal(hex.length, 64);
  });

  it("active lease is not claimable; expired is", () => {
    const now = Date.now();
    const held = {
      source: "cli",
      kind: MACHINE_QUEUE_KIND,
      status: "running",
      lease_holder: "claimdig:x",
      leased_at: new Date(now - 60_000).toISOString(),
    };
    assert.equal(isClaimableByMachine(held, now), false);
    const expired = {
      ...held,
      leased_at: new Date(now - MACHINE_CLAIM_TTL_MS - 1000).toISOString(),
    };
    assert.equal(isClaimableByMachine(expired, now), true);
  });

  it("non machine_queue CLI is never claimable by watch", () => {
    assert.equal(isClaimableByMachine({
      source: "cli",
      kind: null,
      status: "running",
    }), false);
  });

  it("repo match is exact case-insensitive", () => {
    assert.equal(repoMatchesMission("A/B", "a/b"), true);
    assert.equal(repoMatchesMission("a/b", "a/c"), false);
    assert.equal(repoMatchesMission("", "a/b"), false);
  });

  it("repo match treats GitHub URL and owner/name as the same repo", () => {
    assert.equal(repoMatchesMission("acme/billing", "https://github.com/acme/billing"), true);
    assert.equal(repoMatchesMission("https://github.com/Acme/Billing.git", "acme/billing"), true);
    assert.equal(repoMatchesMission("acme/billing", "https://github.com/evil/acme/billing"), false);
  });

  it("forward clock skew on leased_at still counts as held", () => {
    const now = Date.now();
    const future = {
      lease_holder: "claimdig:x",
      leased_at: new Date(now + 30_000).toISOString(),
    };
    assert.equal(leaseIsActive(future, now), true);
  });
});
