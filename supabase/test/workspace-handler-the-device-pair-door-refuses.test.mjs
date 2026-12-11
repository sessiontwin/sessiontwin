/**
 * THE PRE-AUTHENTICATION DOOR MUST REFUSE, NOT MERELY BE WRITTEN.
 *
 * `complete_device_pair` is the only action in the control plane that runs
 * before `resolveAuth`. No bearer, no session, no membership check: the entire
 * credential is the exchange token, compared with `timingSafeEqualHex` against
 * `workspaces.device_pair_secret_hash`. What is on the other side is a freshly
 * minted CLI token for that workspace.
 *
 * THE MEASURED DEFECT (2026-09-06). The refusal was changed in place —
 * `return json(…, 404)` became `console.log(json(…, 404))`, so the comparison
 * still ran and no longer stopped anybody — and BOTH suites stayed green,
 * byte-identical to baseline: supabase 1705/1705 and `test/device-pair.test.js`
 * 5/5. Every test that mentions this door reads the SOURCE and finds the
 * identifier. None of them calls the handler.
 *
 * A door proven by grep is a door nobody has tried.
 *
 * This suite calls it. It asserts on the STATUS the handler returns and on
 * whether a token came back in the body, never on the text of the file.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(
  REPO_ROOT,
  "test",
  "harness",
  "supabase-plane",
  "workspace-handler-device-pair-probe.mjs",
);

let denoAvailable = true;
let results = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  results = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, not "the door is shut".
    throw err;
  }
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(
      denoAvailable,
      "deno is not installed — this file proved nothing. CI installs it via "
      + "denoland/setup-deno in the supabase-unit job.",
    );
  });

  it("the RIGHT token gets past the comparison", () => {
    /* THE CONTROL, and the whole file depends on it. A fixture that answered
     * 404 to everything — a mis-seeded workspace, a hash that never matches —
     * would make the refusals below look perfect while measuring nothing.
     * `redeem_device_pair` is not one of the fake's six RPCs, so the only way
     * to reach this answer is to have satisfied the secret comparison and gone
     * on to the redeem. */
    assert.equal(
      results.rightToken.status,
      500,
      "a correct exchange token did not reach the redeem — the fixture is broken, "
      + "not the door, and nothing below is evidence",
    );
    /* The database's sentence reaches the function log, not the caller
     * (2026-09-28, _shared/client-error.ts): the redeem is proven reached
     * by the log line, and the caller gets the handler's own sentence. */
    assert.match(results.rightToken.log.join("\n"), /redeem_device_pair/);
    assert.equal(results.rightToken.error, "pair redeem failed");
  });
});

describe("a caller without the secret is refused", () => {
  it("a wrong exchange token gets 404 and no token", () => {
    // This is the exact line that was neutered and shipped green.
    assert.equal(
      results.wrongToken.status,
      404,
      "the pre-auth secret check did not refuse a wrong exchange token",
    );
    assert.equal(results.wrongToken.mintedToken, false, "a CLI token was minted for a stranger");
  });

  it("an empty exchange token is refused before anything is compared", () => {
    assert.equal(results.emptyToken.status, 400);
    assert.equal(results.emptyToken.mintedToken, false);
  });

  it("a workspace that was never paired does not match an empty secret", () => {
    assert.equal(results.neverPaired.status, 404);
    assert.equal(results.neverPaired.mintedToken, false);
  });

  it("the right secret against the wrong pair id is still refused", () => {
    assert.equal(results.wrongPairId.status, 404);
    assert.equal(results.wrongPairId.mintedToken, false);
  });
});

describe("a pair that is no longer usable is refused even with the right secret", () => {
  it("expired -> 410", () => {
    assert.equal(results.expired.status, 410);
    assert.equal(results.expired.mintedToken, false);
  });

  it("already consumed -> 410", () => {
    assert.equal(results.consumed.status, 410);
    assert.equal(results.consumed.mintedToken, false);
  });
});

describe("no refusal path ever hands back a token", () => {
  it("every non-200 answer has an empty body where the token would be", () => {
    const leaked = Object.entries(results)
      .filter(([, r]) => r.status !== 200 && r.mintedToken)
      .map(([name]) => name);
    assert.deepEqual(leaked, [], "a refusal returned a CLI token");
  });
});
