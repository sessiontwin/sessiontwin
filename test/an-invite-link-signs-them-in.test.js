/**
 * AN INVITE LINK SIGNS THEM IN.
 *
 * `inviteUserByEmail` (workspace/index.ts) sends a link whose redirect carries
 * the session in the URL hash, and this app's PKCE client refused that shape
 * ("Not a valid PKCE flow url." — auth-js 2.116.0). The invite was the one door
 * a stranger has, and it landed them on /login signed out.
 *
 * The client now reads the hash itself and hands it to `setSession`. This pins
 * the parser in both directions, the premise in the installed library, and
 * that the client waits for the adoption before answering "signed in?".
 * The live email was NOT sent; that half is UNVERIFIED until an invite is.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionFromImplicitHash, IMPLICIT_LINK_TYPES } from "../src/lib/supabase-os-client.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("sessionFromImplicitHash", () => {
  it("takes an invite link's tokens", () => {
    assert.deepEqual(
      sessionFromImplicitHash("#access_token=a.b.c&expires_in=3600&refresh_token=r1&token_type=bearer&type=invite"),
      { access_token: "a.b.c", refresh_token: "r1", type: "invite" },
    );
  });
  it("does not adopt a recovery link — nothing here offers the reset it exists for", () => {
    assert.equal(sessionFromImplicitHash("#access_token=a&refresh_token=r&type=recovery"), null);
  });
  it("takes the other emailed link types", () => {
    for (const type of IMPLICIT_LINK_TYPES) {
      assert.equal(sessionFromImplicitHash(`access_token=a&refresh_token=r&type=${type}`)?.type, type);
    }
  });
  it("refuses a hash missing either token, or of any other type", () => {
    assert.equal(sessionFromImplicitHash(""), null);
    assert.equal(sessionFromImplicitHash("#access_token=a&type=invite"), null);
    assert.equal(sessionFromImplicitHash("#refresh_token=r&type=invite"), null);
    assert.equal(sessionFromImplicitHash("#access_token=a&refresh_token=r"), null);
    assert.equal(sessionFromImplicitHash("#access_token=a&refresh_token=r&type=anything"), null);
    assert.equal(sessionFromImplicitHash("#error=access_denied&error_code=otp_expired"), null);
  });
});

describe("the premise, and the wiring", () => {
  it("the installed auth-js really refuses an implicit callback on a PKCE client", () => {
    const lib = readFileSync(join(ROOT, "node_modules/@supabase/auth-js/dist/module/GoTrueClient.js"), "utf8");
    assert.match(lib, /case 'implicit':\s*if \(this\.flowType === 'pkce'\) \{\s*throw new AuthPKCEGrantCodeExchangeError\('Not a valid PKCE flow url\.'\)/);
  });
  it("the client is PKCE, adopts the hash with setSession, and waits for it before answering", () => {
    const src = readFileSync(join(ROOT, "src/lib/supabase-os-client.js"), "utf8");
    assert.match(src, /flowType: "pkce"/);
    assert.match(src, /sessionFromImplicitHash\(window\.location\?\.hash\)/);
    assert.match(src, /sb\.auth\.setSession\(\{ access_token: implicit\.access_token, refresh_token: implicit\.refresh_token \}\)/);
    assert.match(src, /async function accessToken\(\) \{\s*await adoptedFromLink;/);
  });
  it("never replaces a session already in this browser (login CSRF, review 2026-09-24)", () => {
    const src = readFileSync(join(ROOT, "src/lib/supabase-os-client.js"), "utf8");
    assert.match(src, /\? sb\.auth\.getSession\(\)\s*\.then\(\(\{ data \}\) => \(data\?\.session\s*\? \{ error: new Error\("a session is already present/);
  });
});
