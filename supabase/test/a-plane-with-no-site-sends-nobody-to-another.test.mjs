/**
 * A PLANE WITH NO SITE SENDS NOBODY TO ANOTHER.
 *
 * Until 2026-10-24 four links built from SITE_URL — the Mac-pairing approval
 * page, the invite landing page, the GitHub callback and Stripe's return URLs
 * — fell back to the hosted product's own origin when SITE_URL was unset or
 * unparseable. The code is open source, so on a self-hoster's plane that was
 * a silent default sending their founder, invitee or paying customer to
 * somebody else's office, with a pairing code, an auth token or a checkout
 * session in the URL. Now each door refuses as `site_url_not_configured`
 * before it writes anything or asks Stripe.
 *
 * Two layers (CLAUDE.md rule 6):
 *   - the REAL handlers, through `a-plane-with-no-site-probe.mjs` under deno:
 *     the reply's reason, and what did not happen (no pairing row, no member,
 *     no sign-in state, no Stripe checkout POST). A self-hoster's SITE_URL is
 *     the control: the same doors go through, so the refusal rows can fail.
 *   - the source: no `https://<hosted site>` literal survives in
 *     supabase/functions code, comments aside.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import { blankComments } from "../../test/tests-source-block.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const FUNCTIONS = join(REPO_ROOT, "supabase", "functions");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "a-plane-with-no-site-probe.mjs");

const site = await import(pathToFileURL(join(FUNCTIONS, "_shared", "site-origin.ts")).href);

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 180_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never "refused"
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(r && r.unset && r.garbage && r.selfHost, "HARNESS: the probe printed no results");
  });
});

for (const kind of ["unset", "garbage"]) {
  describe(`SITE_URL ${kind === "unset" ? "unset" : "not a URL"}: every door refuses by name`, () => {
    const s = () => r[kind];
    const REFUSED = (x, label) => {
      assert.equal(x.reason, "site_url_not_configured", `${label}: ${x.status} ${x.reason} ${x.error}`);
      assert.equal(x.namesSiteUrl, true, `${label}: the refusal does not name SITE_URL`);
      assert.equal(x.namesHostedSite, false, `${label}: the reply names the hosted site`);
    };

    it("device_code_start: 503, and no pairing row", () => {
      REFUSED(s().deviceStart, "device_code_start");
      assert.equal(s().deviceStart.status, 503);
      assert.equal(s().pairingRows, 0);
    });

    it("invite and invite_signup: 503, and nobody added", () => {
      REFUSED(s().invite, "invite");
      REFUSED(s().inviteSignup, "invite_signup");
      assert.equal(s().invite.status, 503);
      assert.equal(s().membersAfter, 1, "a member was added by an invite that had nowhere to land");
    });

    it("github_oauth_status says not configured, with no callback; start refuses and keeps no state", () => {
      assert.equal(s().githubStatus.configured, false);
      assert.equal(s().githubStatus.redirect_uri, null);
      REFUSED(s().githubStatus, "github_oauth_status");
      REFUSED(s().githubStart, "github_oauth_start");
      assert.equal(s().githubStart.status, 503);
      assert.equal(s().githubStates, 0);
    });

    it("billing status says so by name; create_checkout refuses before Stripe is asked", () => {
      assert.equal(s().billingStatus.status, 200);
      assert.equal(s().billingStatus.site_url_configured, false);
      assert.equal(s().billingStatus.success_url, null);
      REFUSED(s().checkout, "create_checkout");
      assert.equal(s().checkout.status, 503);
      assert.equal(s().stripeCheckoutPosts, 0, "a checkout was started with no site to return the customer to");
    });
  });
}

describe("the control: a self-hoster's SITE_URL goes through the same doors (the rows above can fail)", () => {
  const s = () => r.selfHost;
  it("no door answers site_url_not_configured", () => {
    for (const k of ["deviceStart", "invite", "inviteSignup", "githubStatus", "githubStart", "checkout"]) {
      assert.notEqual(s()[k].reason, "site_url_not_configured", k);
    }
  });
  it("the links are on the self-hoster's origin", () => {
    assert.equal(s().githubStatus.redirect_uri, "https://self-host.example/github/callback");
    assert.equal(s().billingStatus.success_url, "https://self-host.example/billing-success");
    assert.equal(s().billingStatus.site_url_configured, true);
    assert.equal(s().membersAfter, 2, "the invite with a site did not go through");
    assert.equal(s().githubStates, 1);
    assert.equal(s().stripeCheckoutPosts, 1, "the checkout with a site never reached Stripe");
  });
});

describe("configuredSiteOrigin", () => {
  it("is SITE_URL's origin, or null — there is no third answer", () => {
    assert.equal(site.configuredSiteOrigin("https://office.example.com/login"), "https://office.example.com");
    assert.equal(site.configuredSiteOrigin("http://localhost:5173"), "http://localhost:5173");
    for (const v of [undefined, null, "", "  ", "not a url", "javascript:alert(1)", "ftp://office.example.com"]) {
      assert.equal(site.configuredSiteOrigin(v), null, JSON.stringify(v));
    }
  });
});

describe("no built-in site origin in supabase/functions", () => {
  it("no code line names the hosted site with a scheme", () => {
    const hits = [];
    for (const f of readdirSync(FUNCTIONS, { recursive: true })) {
      if (!/\.(?:ts|js|mjs)$/.test(String(f))) continue;
      const code = blankComments(readFileSync(join(FUNCTIONS, String(f)), "utf8"));
      code.split("\n").forEach((line, i) => {
        if (/https?:\/\/(?:www\.)?sessiontwin\.ai\b/.test(line)) hits.push(`${f}:${i + 1}`);
      });
    }
    assert.deepEqual(hits, []);
  });
});
