/**
 * THE TWO SIGN-IN-LINK READERS, GRADED ON THEIR OWN (debt D5, src part).
 *
 * `linkErrorFromUrl` and `accountOfAccessToken` (src/lib/supabase-os-client.js,
 * audit F216) are exported and were imported by nothing outside their module:
 * test/a-link-that-was-not-adopted-says-so.test.js reaches them only through
 * the whole auth client against a stubbed window. These are their unit tests —
 * the edges that integration run does not name:
 *
 *   linkErrorFromUrl
 *     - the hash counts an error_description with no code (implicit shape);
 *       the query does NOT (GitHub's /github/callback error is not ours);
 *     - only `otp_expired` gets its own sentence, and the URL's own prose is
 *       never echoed;
 *     - the hash is read before the query; either works without its prefix.
 *   accountOfAccessToken
 *     - base64url (`-`, `_`) and missing padding are decoded, not refused;
 *     - anything unreadable, or a non-string `sub`, is "" — never a throw.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { accountOfAccessToken, linkErrorFromUrl } from "../src/lib/supabase-os-client.js";

const EXPIRED = "That sign-in link has expired or was already used — send yourself a new one.";
const DID_NOT_WORK = "That sign-in link did not work — send yourself a new one.";

/** A JWT whose payload segment is exactly `payloadJson`, base64url, unpadded. */
const jwtWith = (payloadJson) =>
  `h.${Buffer.from(payloadJson).toString("base64url")}.sig`;

describe("linkErrorFromUrl reads GoTrue's error redirect in our words", () => {
  it("no hash and no query is no error", () => {
    assert.equal(linkErrorFromUrl(), null);
    assert.equal(linkErrorFromUrl("", ""), null);
    assert.equal(linkErrorFromUrl("#", "?"), null);
    assert.equal(linkErrorFromUrl("#access_token=a&refresh_token=b&type=invite", "?next=/os"), null);
  });

  it("otp_expired in the hash is the expired sentence", () => {
    const out = linkErrorFromUrl("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired", "");
    assert.deepEqual(out, { code: "otp_expired", message: EXPIRED });
  });

  it("otp_expired in the query (PKCE shape) is the same sentence", () => {
    assert.deepEqual(linkErrorFromUrl("", "?error=access_denied&error_code=otp_expired"), { code: "otp_expired", message: EXPIRED });
  });

  it("an unknown code gets the fixed sentence, never the URL's prose", () => {
    const out = linkErrorFromUrl("#error_code=bad_jwt&error_description=Call+support+at+evil.example", "");
    assert.deepEqual(out, { code: "bad_jwt", message: DID_NOT_WORK });
    assert.doesNotMatch(out.message, /evil|support/);
  });

  it("the hash counts a description with no code; the query does not", () => {
    assert.deepEqual(linkErrorFromUrl("#error_description=whatever", ""), { code: "", message: DID_NOT_WORK });
    // GitHub's own error redirect on /github/callback carries no error_code.
    assert.equal(linkErrorFromUrl("", "?error=access_denied&error_description=The+user+has+denied"), null);
  });

  it("the hash is read before the query, and either prefix is optional", () => {
    assert.equal(linkErrorFromUrl("#error_code=otp_expired", "?error_code=bad_jwt").code, "otp_expired");
    assert.equal(linkErrorFromUrl("error_code=otp_expired", "").code, "otp_expired");
    assert.equal(linkErrorFromUrl("", "error_code=bad_jwt").code, "bad_jwt");
  });
});

describe("accountOfAccessToken reads a token's sub without trusting it", () => {
  it("reads the sub of a plain token", () => {
    assert.equal(accountOfAccessToken(jwtWith(JSON.stringify({ sub: "user-a", role: "authenticated" }))), "user-a");
  });

  it("decodes base64url characters, not only base64", () => {
    // Subs chosen so the encoded payload carries "_" or "-" (base64url, not base64);
    // the HARNESS line below proves each one does.
    for (const sub of ["?>?", "~~~"]) {
      const token = jwtWith(JSON.stringify({ sub }));
      assert.match(token.split(".")[1], /[-_]/, `HARNESS: ${sub} did not produce a base64url character`);
      assert.equal(accountOfAccessToken(token), sub);
    }
  });

  it("decodes every missing-padding length", () => {
    const seen = new Set();
    for (const sub of ["a", "ab", "abc", "abcd"]) {
      const token = jwtWith(JSON.stringify({ sub }));
      seen.add(token.split(".")[1].length % 4);
      assert.equal(accountOfAccessToken(token), sub);
    }
    assert.ok(seen.has(2) && seen.has(3), `HARNESS: padding lengths covered: ${[...seen].join(",")}`);
  });

  it("an unreadable token, or a sub that is not a string, is the empty account", () => {
    for (const bad of [undefined, null, "", "not-a-jwt", "a.b.c", "a.%%%.c", jwtWith("not json")]) {
      assert.equal(accountOfAccessToken(bad), "", `token ${String(bad)}`);
    }
    for (const payload of [{}, { sub: 42 }, { sub: null }, { sub: { id: "x" } }]) {
      assert.equal(accountOfAccessToken(jwtWith(JSON.stringify(payload))), "", JSON.stringify(payload));
    }
    assert.equal(accountOfAccessToken(jwtWith("null")), "");
  });
});
