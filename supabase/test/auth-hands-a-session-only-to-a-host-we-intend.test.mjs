/**
 * A HOST NAMED IN `[auth]` IS NOT A MENTION — IT IS A GRANT, TO THE LOCAL STACK.
 *
 * Until commit 13a319c (2026-08-30), `supabase/config.toml`'s `[auth]` section
 * read:
 *
 *     additional_redirect_urls = ["https://sessiontwin-ai.base44.app", "http://localhost:5173"]
 *
 * `https://sessiontwin-ai.base44.app` is the plane this product migrated OFF.
 * An entry in `additional_redirect_urls` (or `site_url`) is not a stale
 * string: it is the LOCAL Supabase Auth instance this file configures
 * agreeing to complete a login by handing a session to that host — LOCAL is
 * the operative word; see SCOPE below. `grep -rln additional_redirect_urls
 * test/ supabase/test/ bin/ scripts/` returned nothing before this file — no
 * test, no gate, nothing read this file at all. The entry was removed by hand
 * in 13a319c. Nothing stopped it, or another foreign host, from coming back
 * into the local config this guard reads.
 *
 * THIS IS WRITTEN AS A PROPERTY, NOT A SPELLING. A test that greps for the
 * literal string "base44" is defeated by the next foreign host with a
 * different name. So: every host `[auth]` can hand a session to (`site_url`
 * and each entry of `additional_redirect_urls`) must be a loopback dev host or
 * on a small, explicit allowlist declared right here — and the comparison is
 * exact hostname equality after parsing with `URL`, never substring or
 * `endsWith`. `https://sessiontwin.ai@evil.example/` contains our name as text
 * and parses to hostname `evil.example`; `endsWith("localhost")` would also
 * accept `notlocalhost`. This mirrors `classifyAnthropicBaseUrl` in
 * `stwin/src/prefer-subscription-env.js` — same reasoning, same shape of
 * mistake it is built to refuse.
 *
 * SCOPE. `supabase/config.toml` is never sent to the hosted project.
 * `grep -rn "config push" sessiontwin` matches nothing but the sentence in
 * `config.toml` itself explaining that it matches nothing; `deploy:supabase`
 * (`package.json`) deploys Edge Functions only; the cloud step documented in
 * `supabase/README.md` is `supabase db push` (migrations) plus
 * `functions deploy` — never `config push`, never anything that reads
 * `[auth]` and ships it anywhere. So this guard measures exactly one thing:
 * the hosts the LOCAL dev stack's auth config will hand a session to.
 * `site_url = "http://localhost:5173"` is correct as written, not a gap.
 * `ALLOWED_AUTH_REDIRECT_HOSTS` below is EMPTY ON PURPOSE — the same shape as
 * the empty `ACCEPTED` map in `test/no-fabricated-metrics.test.js` — because
 * nothing beyond loopback belongs in a local dev redirect list. Do NOT add
 * `sessiontwin.ai`, or any other hosted-only origin, here: that is not this
 * file's decision to make, and adding it would misstate what this guard
 * covers even if the assertions kept passing.
 *
 * WHAT THIS GUARD CANNOT SEE. The allowlist that actually decides PRODUCTION
 * logins lives in the hosted Supabase project's own dashboard settings. It is
 * not checked out anywhere in this repository — config.toml's own corrected
 * NOTE says so (commit 88eedaa) — and it is `NOT_MEASURED` by this test, or by
 * anything else here. Whether the hosted project still trusts the abandoned
 * base44 plane is an open question this guard, and this repository, cannot
 * answer. Only the dashboard can. A reader who finishes this file green
 * should not walk away believing production redirects are covered by it.
 *
 * The second, smaller block below binds a related but independent fact: the
 * LOCAL dev client's `redirectTo` / `emailRedirectTo` default
 * (`src/lib/supabase-os-client.js:226,238`) still resolves to
 * `window.location.origin + "/login"`. That fact stands on its own — it does
 * not depend on config.toml's `[auth]` comment (rewritten in 88eedaa to state
 * the local/hosted scope above) and it asserts nothing about what the hosted
 * project's own redirect allowlist contains.
 */
import { before, it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(SUPA, "..");

const CONFIG_TOML_PATH = join(SUPA, "config.toml");
const SUPABASE_OS_CLIENT_PATH = join(REPO, "src", "lib", "supabase-os-client.js");

/**
 * Pull the `[auth]` table's body out of the TOML text — from the `[auth]`
 * header line (exclusive) to the next `[section]` header line (exclusive,
 * e.g. `[auth.email]`) or end of file. `[ auth ]` is the same table in TOML
 * (whitespace around a key is valid), so it matches too — a respelled header
 * must not hide the section from this guard while Supabase still reads it.
 * Throws rather than returning an empty
 * string when the header is missing, because a missing section that reads as
 * "nothing to check" is the exact defect this file exists to refuse — see
 * `.claude/skills/a-check-that-ceased-to-exist/SKILL.md`, `[].every` is true
 * on empty. Callers invoke it from `before()` or `it()`, never a `describe()`
 * body: on Node 22 a throw there is reported and the run still exits 0
 * (audit F141, guarded by the-auth-host-guard-fails-when-it-cannot-read-auth.test.mjs).
 * @param {string} tomlText
 * @returns {string}
 */
function extractAuthSection(tomlText) {
  const lines = tomlText.split(/\r?\n/);
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (start === -1 && /^\[\s*auth\s*\]\s*$/.test(lines[i])) {
      start = i;
      continue;
    }
    if (start !== -1 && i > start && /^\[[^\]]+\]\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  if (start === -1) {
    throw new Error(
      "config.toml has no `[auth]` section (matched exactly, not `[auth.email]`) — " +
        "this guard has nothing to check, which is a finding, not a pass",
    );
  }
  return lines.slice(start + 1, end).join("\n");
}

/**
 * `key = "value"` on its own (uncommented) line inside a section body.
 * Throws when the key is absent — an absent key must not read as "nothing to
 * verify" any more than an absent section does.
 * @param {string} section
 * @param {string} key
 * @returns {string}
 */
function parseSingleString(section, key) {
  const re = new RegExp(`^${key}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`, "m");
  const m = section.match(re);
  if (!m) {
    throw new Error(`[auth] has no \`${key} = "..."\` line — cannot verify what host it authorises`);
  }
  return m[1];
}

/**
 * `key = ["a", "b", ...]` on its own (uncommented) line. Throws when the key
 * is absent, for the same reason as `parseSingleString`.
 * @param {string} section
 * @param {string} key
 * @returns {string[]}
 */
function parseQuotedArray(section, key) {
  const re = new RegExp(`^${key}\\s*=\\s*\\[([^\\]]*)\\]`, "m");
  const m = section.match(re);
  if (!m) {
    throw new Error(`[auth] has no \`${key} = [...]\` line — cannot verify which hosts it authorises`);
  }
  const items = [];
  const itemRe = /"((?:[^"\\]|\\.)*)"/g;
  let mm;
  while ((mm = itemRe.exec(m[1]))) items.push(mm[1]);
  return items;
}

/** Loopback dev hosts — always fine, exact match only (never a suffix test). */
const LOOPBACK_HOSTS = Object.freeze(["localhost", "127.0.0.1"]);

/**
 * Non-loopback hosts this file is allowed to name. EMPTY ON PURPOSE — see the
 * file header. Widening it is a reviewed, deliberate edit, the same shape as
 * the empty `ACCEPTED` map in `test/no-fabricated-metrics.test.js`.
 */
const ALLOWED_AUTH_REDIRECT_HOSTS = Object.freeze([]);

/**
 * Classify a `site_url` / `additional_redirect_urls` entry by its actual
 * parsed hostname — never by substring or `endsWith`, for the reason given in
 * `stwin/src/prefer-subscription-env.js`'s `classifyAnthropicBaseUrl`:
 * `https://sessiontwin.ai@evil.example/` contains our name as text and parses
 * to hostname `evil.example`; `endsWith(...)` accepts a same-suffix
 * lookalike a real attacker would actually register.
 * @param {unknown} value
 * @returns {{status: "loopback"|"allowed"|"foreign"|"unparseable", host: string|null, url: string|null}}
 */
function classifyAuthRedirectHost(value) {
  const raw = value == null ? "" : String(value).trim();
  if (!raw) return { status: "unparseable", host: null, url: null };

  let u;
  try {
    u = new URL(raw);
  } catch {
    return { status: "unparseable", host: null, url: raw };
  }

  const host = String(u.hostname || "").toLowerCase();
  if (!host) return { status: "unparseable", host: null, url: raw };

  if (LOOPBACK_HOSTS.includes(host)) return { status: "loopback", host, url: raw };
  if (ALLOWED_AUTH_REDIRECT_HOSTS.includes(host)) return { status: "allowed", host, url: raw };
  return { status: "foreign", host, url: raw };
}

function isAuthorised(status) {
  return status === "loopback" || status === "allowed";
}

describe("hostname classification is exact, never substring or suffix", () => {
  it("a userinfo trick does not borrow our name for the host", () => {
    // The exact worked example from stwin/src/prefer-subscription-env.js's doc
    // comment, transposed to this file's own name.
    const c = classifyAuthRedirectHost("https://sessiontwin.ai@evil.example/");
    assert.equal(c.host, "evil.example", "the hostname must be evil.example, not the userinfo text");
    assert.equal(c.status, "foreign");
  });

  it("a loopback lookalike is not loopback", () => {
    const c = classifyAuthRedirectHost("http://notlocalhost:5173/");
    assert.equal(c.host, "notlocalhost");
    assert.equal(c.status, "foreign", "endsWith/startsWith-style matching would wrongly accept this");
  });

  it("an unparseable entry is never treated as fine", () => {
    const c = classifyAuthRedirectHost("not a url");
    assert.equal(c.status, "unparseable");
    assert.equal(isAuthorised(c.status), false, '"I could not tell" is not "it is fine"');
  });

  it("the abandoned plane itself classifies as foreign", () => {
    const c = classifyAuthRedirectHost("https://sessiontwin-ai.base44.app");
    assert.equal(c.host, "sessiontwin-ai.base44.app");
    assert.equal(c.status, "foreign");
  });

  it("plain loopback entries classify as loopback", () => {
    assert.equal(classifyAuthRedirectHost("http://localhost:5173").status, "loopback");
    assert.equal(classifyAuthRedirectHost("http://127.0.0.1:5173").status, "loopback");
  });
});

describe("the [auth] section actually parses — an empty result is a broken parser, not a pass", () => {
  let authSection;
  before(() => {
    authSection = extractAuthSection(readFileSync(CONFIG_TOML_PATH, "utf8"));
  });

  it("site_url is present", () => {
    assert.ok(parseSingleString(authSection, "site_url").length > 0);
  });

  it("additional_redirect_urls parsed at least one entry", () => {
    // [].every(...) is true on empty — see a-check-that-ceased-to-exist. A
    // parser that silently found zero entries must not be mistaken for a
    // file that authorises zero hosts.
    const redirects = parseQuotedArray(authSection, "additional_redirect_urls");
    assert.ok(
      redirects.length >= 1,
      "additional_redirect_urls parsed to zero entries — the parser broke, the file did not",
    );
  });
});

describe("every host [auth] can hand a session to is one we intend to authorise", () => {
  let authSection;
  before(() => {
    authSection = extractAuthSection(readFileSync(CONFIG_TOML_PATH, "utf8"));
  });

  it("site_url names a host we intend to authorise", () => {
    const siteUrl = parseSingleString(authSection, "site_url");
    const c = classifyAuthRedirectHost(siteUrl);
    assert.notEqual(c.status, "unparseable", `site_url "${siteUrl}" did not parse as a URL at all`);
    assert.ok(
      isAuthorised(c.status),
      `site_url "${siteUrl}" names host "${c.host}" for the LOCAL dev stack, which is neither a ` +
        "loopback dev host nor on ALLOWED_AUTH_REDIRECT_HOSTS in this test",
    );
  });

  it("every additional_redirect_urls entry names a host we intend to authorise", () => {
    const redirects = parseQuotedArray(authSection, "additional_redirect_urls");
    for (const entry of redirects) {
      const c = classifyAuthRedirectHost(entry);
      assert.notEqual(c.status, "unparseable", `additional_redirect_urls entry "${entry}" did not parse as a URL`);
      assert.ok(
        isAuthorised(c.status),
        `additional_redirect_urls names "${entry}" -> host "${c.host}". The LOCAL Supabase Auth ` +
          "instance this config.toml starts would complete a login by handing a session to that host " +
          "(not production — this file is never pushed to the hosted project; see SCOPE in the file " +
          "header). It is neither a loopback dev host nor on ALLOWED_AUTH_REDIRECT_HOSTS declared in " +
          "this test. If this is the abandoned plane (base44.app) or any other host nobody decided to " +
          "trust in local dev, the fix is config.toml, not this test. If it is a host we do intend to " +
          "trust locally, widen ALLOWED_AUTH_REDIRECT_HOSTS here, deliberately, in the same change.",
      );
    }
  });
});

describe(
  "the LOCAL dev client's redirect default still matches the code " +
    "(this does NOT assert anything about a hosted/production redirect allowlist)",
  () => {
    // This is the second, smaller assertion, independent of config.toml's
    // [auth] comment (which 88eedaa rewrote to state the local/hosted scope
    // in the file header above, and no longer talks about redirectTo at
    // all). It pins a real fact about the LOCAL dev client on its own merits:
    // `redirectTo` / `emailRedirectTo` resolve to
    // `window.location.origin + "/login"` (src/lib/supabase-os-client.js:226,238).
    // It does not guess a production origin and does not assert one is
    // present in additional_redirect_urls — it only checks that this fact
    // about the code stays true, so a claim about it (wherever one is made)
    // cannot go stale the way `CURSOR_LIVE_PROVEN` did before
    // test/the-landing-cannot-outrun-the-code.test.js existed.
    let clientSrc;
    before(() => {
      clientSrc = readFileSync(SUPABASE_OS_CLIENT_PATH, "utf8");
    });

    it('loginWithProvider still defaults redirectTo to window.location.origin + "/login"', () => {
      assert.match(
        clientSrc,
        /async loginWithProvider\([^)]*\)\s*\{[\s\S]{0,400}?redirectTo:\s*redirectTo\s*\|\|\s*window\.location\.origin\s*\+\s*["'`]\/login["'`]/,
        'loginWithProvider no longer defaults to window.location.origin + "/login" — this test ' +
          "pinned that fact about the LOCAL dev client on its own merits; update this assertion " +
          "deliberately if the default genuinely changed",
      );
    });

    it("requestMagicLink still defaults emailRedirectTo the same way", () => {
      assert.match(
        clientSrc,
        /async requestMagicLink\([^)]*\)\s*\{[\s\S]{0,400}?emailRedirectTo:\s*redirectTo\s*\|\|\s*`\$\{window\.location\.origin\}\/login`/,
        "requestMagicLink no longer defaults to `${window.location.origin}/login` — this test pinned " +
          "that fact about the LOCAL dev client on its own merits; update this assertion deliberately " +
          "if the default genuinely changed",
      );
    });
  },
);
