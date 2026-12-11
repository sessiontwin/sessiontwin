/**
 * THE WEBHOOK IS DEPLOYED WITH THE FLAG IT NEEDS.
 *
 * THE LANDMINE (found by a chief review 2026-09-06, confirmed by command).
 * `supabase/functions/stripe-webhook/index.ts` documents its own requirement:
 * Stripe sends no Supabase JWT, so without `--no-verify-jwt` the platform gate
 * rejects every delivery before a byte of that handler runs. `config.toml` has
 * no `[functions.*]` section to carve it out — the section list is api, db,
 * db.pooler, realtime, studio, inbucket, storage, auth, auth.email, analytics.
 *
 * And `deploy:supabase` shipped it in one flagless batch with seven others. So
 * the documented remedy for a billing problem — "run npm run deploy" — was the
 * command that would cause one, silently: deliveries stop, no error surfaces in
 * this repository, and the failure appears in Stripe's dashboard days later as
 * unexplained retries.
 *
 * A remedy that breaks the thing it repairs is worse than no remedy, because it
 * is reached exactly when someone is already debugging.
 *
 * CORRECTED 2026-09-24 — THE OTHER HALF OF THE PREMISE WAS WRONG. This file used
 * to require that NO other function carry the flag, on the reasoning that
 * "--no-verify-jwt disables auth for whatever carries it". The gateway JWT check
 * is not this plane's auth. Every function authenticates the request itself:
 * six call `resolveAuth` on a `stwin_`/service bearer that is not a Supabase
 * JWT, `stripe-webhook` verifies Stripe's signature, and `health` is public by
 * design. With the gateway check ON, those bearers are refused before the code
 * runs. Measured on the live plane 2026-09-24 (`supabase functions list -o json`):
 * all eight functions run with verify_jwt=false, and `notify/index.ts` and
 * `.github/workflows/advance-live.yml` document the flag for their own
 * functions. So the flag belongs on every function, and what must never happen
 * is the flag on a function that relies on the gateway — asserted below.
 *
 * WHAT MAKES THIS CHECK STOP CHECKING: it reads the script text, so it cannot
 * see whether the founder typed the flag by hand, and it cannot see a
 * `config.toml` carve-out arriving later and making the flag redundant. Both are
 * asserted below rather than assumed, so the day either changes this goes red
 * and is re-read by a human instead of drifting.
 *
 * 2026-10-28: the carve-out arrived (P2-verify-jwt-in-config) and was re-read;
 * see the last case below. The flag stays; config.toml now says the same thing,
 * so a deploy by hand without the flag no longer turns the gateway check on.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const DEPLOY = String(pkg.scripts["deploy:supabase"] || "");
const TOML = readFileSync(join(ROOT, "supabase/config.toml"), "utf8");

describe("the webhook is deployed with the flag it needs", () => {
  it("stripe-webhook is deployed with --no-verify-jwt", () => {
    const m = DEPLOY.match(/deploy[^&|]*\bstripe-webhook\b[^&|]*/);
    assert.ok(m, "deploy:supabase no longer deploys stripe-webhook at all");
    assert.match(m[0], /--no-verify-jwt/,
      "stripe-webhook is deployed WITHOUT --no-verify-jwt. Stripe sends no Supabase "
      + "JWT, so the platform gate will reject every delivery before the handler runs. "
      + "See the DEPLOY block in supabase/functions/stripe-webhook/index.ts.");
  });

  it("every function carries the flag, and each one authenticates the request itself", () => {
    /* The flag turns the gateway's JWT check off. That is only safe on a
     * function whose own code is the gate — so each flagged function must show
     * one: a resolveAuth call, a Stripe signature check, or health's documented
     * "no auth" contract. A function added here that leans on the gateway fails. */
    const segs = DEPLOY.split(/&&|\|\|/).filter((seg) => /functions deploy/.test(seg));
    const deployed = segs.flatMap((seg) => seg.replace(/^.*functions deploy/, "").trim().split(/\s+/))
      .filter((w) => w && !w.startsWith("-"));
    const unflagged = segs.filter((seg) => !/--no-verify-jwt/.test(seg))
      .flatMap((seg) => seg.replace(/^.*functions deploy/, "").trim().split(/\s+/))
      .filter((w) => w && !w.startsWith("-"));
    assert.deepEqual(unflagged, [],
      `deployed with the gateway JWT check ON: ${JSON.stringify(unflagged)} — their bearers are not JWTs`);
    for (const fn of deployed) {
      const src = readFileSync(join(ROOT, "supabase/functions", fn, "index.ts"), "utf8");
      const ownGate = /\bresolveAuth\(/.test(src)
        || /constructEvent|stripe-signature/i.test(src)
        || (fn === "health" && /THIS FUNCTION HAS NO AUTH/.test(src));
      assert.ok(ownGate, `${fn} is deployed with --no-verify-jwt but shows no gate of its own`);
    }
  });

  it("every function the plane serves is still deployed by this script", () => {
    /* Splitting the command must not drop one. */
    for (const fn of ["workspace", "report", "verify", "answer", "health", "notify", "billing", "stripe-webhook"]) {
      assert.match(DEPLOY, new RegExp(`\\b${fn}\\b`), `deploy:supabase stopped deploying ${fn}`);
    }
  });

  it("deploy:plane publishes the edge half and PROVES it, with no gate password", () => {
    /* THE HALF THAT NEEDED NO SECRET, and did not exist until 2026-09-06.
     *
     * `npm run deploy` refuses without SITE_GATE_PASSWORD, correctly: its final
     * step is `live-assets-check`, which reads the SITE's assets from behind the
     * password gate and cannot see them without it. But that is the Cloudflare
     * half. The Supabase half is verifiable by anyone — `health` is public, and
     * `check:deployed` compares its build stamp to HEAD with no credential at
     * all. Refusing the whole deploy because one half is unverifiable left 58
     * commits of server work unpublished with no way to publish it and know.
     *
     * The ordering is the assertion: stamp, then publish, then VERIFY. A
     * deploy that publishes and does not check is the thing the preflight exists
     * to prevent, and this must not become that. */
    const plane = String(pkg.scripts["deploy:plane"] || "");
    assert.ok(plane, "deploy:plane is gone — the edge half is unpublishable again");
    const stamp = plane.indexOf("prepare.js --stamp");
    const publish = plane.indexOf("deploy:supabase");
    const verify = plane.indexOf("deployed-is-this-commit");
    assert.ok(stamp !== -1 && publish !== -1 && verify !== -1,
      `deploy:plane is missing a step: ${plane}`);
    assert.ok(stamp < publish, "it publishes before stamping — the marker would name the wrong commit");
    assert.ok(publish < verify, "it verifies before publishing, which proves nothing");
    assert.doesNotMatch(plane, /SITE_GATE_PASSWORD/,
      "deploy:plane requires the gate password — then it is not the half that needs no secret");
  });

  it("config.toml's carve-out for stripe-webhook says what the flag says", () => {
    /* RE-READ 2026-10-28, as the tripwire that stood here asked. This used to
     * assert config.toml had NO [functions.*] section, so that the day one
     * arrived a human would re-read whether it agreed with the flag. One arrived
     * on purpose (production blocker P2-verify-jwt-in-config): with the setting
     * only in the flag, a bare `supabase functions deploy stripe-webhook` for a
     * hotfix or rollback turned the gateway JWT check back on. The re-read's
     * answer is enforced, not remembered: the full set, both directions, lives
     * in test/a-bare-functions-deploy-keeps-the-gateway-jwt-check-off.test.js;
     * this keeps the one function this file is about. */
    const m = TOML.match(/^\[functions\.stripe-webhook\][ \t]*\r?\n((?:(?!\[).*\r?\n?)*)/m);
    assert.ok(m, "config.toml has no [functions.stripe-webhook] — a bare deploy turns the gateway JWT check ON");
    assert.match(m[1], /^verify_jwt[ \t]*=[ \t]*false[ \t]*(#.*)?$/m,
      "[functions.stripe-webhook] does not set verify_jwt = false — the config and the flag disagree");
    assert.doesNotMatch(m[1], /^verify_jwt[ \t]*=[ \t]*true\b/m, "[functions.stripe-webhook] also sets verify_jwt = true");
  });
});
