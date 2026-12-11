/**
 * AN INVITE LINK STAYS ON THE SITE. Audit 2026-09-28.
 *
 * `invite` and `invite_signup` passed `body.redirect_to` verbatim to
 * `sr.auth.admin.inviteUserByEmail(…, { redirectTo })`. A real Supabase invite,
 * from the product's own sender, could land the invitee — with the auth tokens
 * Supabase appends to the link — on any origin the request named.
 *
 * The rule executed here (`_shared/invite-redirect.ts`), then the wiring read
 * off the handler: the check runs before either handler writes anything, and
 * no `body.redirect_to` reaches `redirectTo` except through it.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

let mod;
let CODE;
const blockOf = (name) => {
  const at = CODE.indexOf(`if (action === "${name}") {`);
  assert.ok(at > 0, `workspace has no ${name} action`);
  const next = CODE.indexOf("if (action === ", at + 30);
  return CODE.slice(at, next);
};

before(async () => {
  mod = await import(pathToFileURL(join(ROOT, "functions/_shared/invite-redirect.ts")).href);
  CODE = stripComments(read("functions/workspace/index.ts"));
});

describe("inviteRedirect — the rule", () => {
  const SITE = "https://sessiontwin.ai";

  it("no redirect_to lands on /login at the site's origin", () => {
    assert.deepEqual(mod.inviteRedirect(undefined, SITE), { ok: true, redirectTo: "https://sessiontwin.ai/login" });
    /* CHANGED 2026-09-29 (audit F214), to the correct behaviour: this pinned
     * the bare SITE_URL, which with the documented value is `/` — the static
     * landing, which reads no session hash. See
     * test/an-invite-link-signs-the-invitee-in.test.js. */
    assert.deepEqual(mod.inviteRedirect("", SITE), { ok: true, redirectTo: `${SITE}/login` });
    assert.deepEqual(mod.inviteRedirect(null, "https://staging.example.test/login"),
      { ok: true, redirectTo: "https://staging.example.test/login" });
  });

  it("a page on the site's own origin is accepted, absolute or as a path", () => {
    assert.equal(mod.inviteRedirect("https://sessiontwin.ai/login", SITE).redirectTo, "https://sessiontwin.ai/login");
    assert.equal(mod.inviteRedirect("/login?next=/os", SITE).redirectTo, "https://sessiontwin.ai/login?next=/os");
    assert.equal(mod.inviteRedirect("http://localhost:5173/login", "http://localhost:5173").ok, true,
      "a local plane whose SITE_URL is localhost accepts its own origin");
  });

  it("with SITE_URL unset there is no site: every invite is refused by name, not sent to a built-in origin", () => {
    /* CHANGED 2026-10-24: this pinned the fallback to the hosted product's
     * origin. On anybody else's plane that mailed the invitee's auth tokens
     * to somebody else's office (`_shared/site-origin.ts`). */
    for (const siteUrl of [undefined, "", "   ", "not a url", "javascript:alert(1)"]) {
      for (const requested of [undefined, "", "/login", "https://sessiontwin.ai/login"]) {
        const r = mod.inviteRedirect(requested, siteUrl);
        assert.equal(r.ok, false, `SITE_URL=${JSON.stringify(siteUrl)} redirect_to=${JSON.stringify(requested)} → ${r.redirectTo}`);
        assert.equal(r.status, 503);
        assert.equal(r.reason, "site_url_not_configured");
        assert.match(r.error, /SITE_URL/);
      }
    }
  });

  it("another origin is refused by name, whatever shape it arrives in", () => {
    for (const hostile of [
      "https://evil.example/login",
      "https://sessiontwin.ai.evil.example/login",
      "https://evil.example@sessiontwin.ai/login",
      "https://user:pw@sessiontwin.ai/login",
      "http://sessiontwin.ai/login",
      "//evil.example/login",
      "/\\evil.example",
      "\\\\evil.example",
      "/\tevil",
      "javascript:alert(1)",
      "data:text/html,hi",
      "https://sessiontwin.ai:8443/login",
    ]) {
      const r = mod.inviteRedirect(hostile, SITE);
      assert.equal(r.ok, false, `${JSON.stringify(hostile)} was accepted as ${r.redirectTo}`);
      assert.equal(r.status, 400);
      assert.equal(r.reason, "redirect_not_allowed");
    }
  });

  it("the site origin is SITE_URL's, not a prefix of it", () => {
    const r = mod.inviteRedirect("https://sessiontwin.ai/login", "https://staging.sessiontwin.ai/login");
    assert.equal(r.ok, false, "the production origin passed on a plane whose site is staging");
  });
});

describe("both invite handlers go through the rule, before any write", () => {
  for (const name of ["invite", "invite_signup"]) {
    it(`${name}: checks redirect_to before its first write, and refuses with the rule's status`, () => {
      const block = blockOf(name);
      const check = block.indexOf("inviteRedirect(body.redirect_to");
      assert.ok(check > 0, `${name} does not run inviteRedirect on body.redirect_to`);
      assert.match(block.slice(check, check + 300), /if \(!inviteTo\.ok\) return json\(\{ error: inviteTo\.error, reason: inviteTo\.reason \}, inviteTo\.status\)/);
      for (const write of [".update(", ".insert(", "grantSignupInvite(", "inviteUserByEmail("]) {
        const at = block.indexOf(write);
        if (at > 0) assert.ok(at > check, `${name}: ${write} runs before the redirect check`);
      }
    });

    it(`${name}: the invite email's redirectTo is the checked value, never the raw body field`, () => {
      const block = blockOf(name);
      assert.match(block, /redirectTo:\s*inviteTo\.redirectTo/);
      assert.doesNotMatch(block, /redirectTo:[^\n]*body\.redirect_to/, `${name} still hands body.redirect_to to Supabase Auth`);
    });
  }

  it("no other call in the file hands Supabase Auth a redirect from the request body", () => {
    assert.doesNotMatch(CODE, /redirectTo:\s*String\(\s*body\./);
  });
});
