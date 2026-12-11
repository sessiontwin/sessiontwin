/**
 * THE TWO MODULES THAT MINT MACHINE CREDENTIALS HAD NO TEST ON THIS PLANE.
 *
 * Measured by name across `supabase/test/` before this file existed: of the
 * shared modules under `supabase/functions/_shared/`, `service-token.ts` and
 * `cli-token.ts` were named by nothing here. They mint and hash the two
 * credentials that let a machine reach the Company OS at all, and they were
 * graded only through their base44 twins — `test/service-account-door.test.js`
 * imports `../base44/shared/cli-token.js`, i.e. the LEGACY copy, not the code
 * the live plane runs. A divergence between the two would have been invisible
 * in exactly the place it matters: `resolveAuth` picks which credential a
 * bearer IS by prefix, and then trusts the digest.
 *
 * So the properties are pinned here against the LIVE `.ts`, executed, and the
 * legacy `.js` is brought in only to prove the two still agree.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { webcrypto } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");

const live = await import(
  pathToFileURL(join(ROOT, "functions/_shared/service-token.ts")).href
);
const liveCli = await import(
  pathToFileURL(join(ROOT, "functions/_shared/cli-token.ts")).href
);
const legacy = await import(
  pathToFileURL(join(REPO, "base44/shared/service-token.js")).href
);
const legacyCli = await import(
  pathToFileURL(join(REPO, "base44/shared/cli-token.js")).href
);

const HEX64 = /^[0-9a-f]{64}$/;

describe("a minted service token is shaped the way resolveAuth dispatches on", () => {
  it("carries the prefix auth.ts matches, and 32 bytes behind it", () => {
    const raw = live.mintServiceToken();
    assert.equal(live.SERVICE_TOKEN_PREFIX, "stsa_");
    assert.ok(raw.startsWith(live.SERVICE_TOKEN_PREFIX));
    const body = raw.slice(live.SERVICE_TOKEN_PREFIX.length);
    assert.match(body, HEX64, "32 CSPRNG bytes, hex — not a shorter secret");
  });

  it("two mints never collide", () => {
    const seen = new Set();
    for (let i = 0; i < 500; i++) seen.add(live.mintServiceToken());
    assert.equal(seen.size, 500);
  });

  it("the prefixes of the two credentials are disjoint, neither a prefix of the other", () => {
    const a = live.SERVICE_TOKEN_PREFIX;
    const b = liveCli.CLI_TOKEN_PREFIX;
    assert.notEqual(a, b);
    assert.ok(
      !a.startsWith(b) && !b.startsWith(a),
      "resolveAuth dispatches with startsWith — an overlapping prefix would send "
        + "one credential down the other's lookup",
    );
  });
});

describe("the hash is domain-separated, which is the whole security property", () => {
  it("is a 64-hex digest and is deterministic", async () => {
    const raw = live.mintServiceToken();
    const a = await live.hashServiceToken(raw);
    const b = await live.hashServiceToken(raw);
    assert.match(a, HEX64);
    assert.equal(a, b);
  });

  it("the SAME bytes hash differently as a service token and as a CLI token", async () => {
    const raw = "stsa_deadbeef";
    const asService = await live.hashServiceToken(raw);
    const asCli = await liveCli.hashCliToken(raw);
    assert.notEqual(
      asService,
      asCli,
      "without domain separation a stolen digest from one table would authenticate "
        + "against the other",
    );
  });

  it("and it is NOT the bare SHA-256 of the token — the domain really is prefixed", async () => {
    const raw = "stsa_deadbeef";
    const bare = [...new Uint8Array(
      await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(raw)),
    )].map((b) => b.toString(16).padStart(2, "0")).join("");
    assert.notEqual(await live.hashServiceToken(raw), bare);
    assert.notEqual(await liveCli.hashCliToken(raw), bare);
  });

  it("surrounding whitespace is trimmed, so a copy-pasted token still matches", async () => {
    const raw = live.mintServiceToken();
    assert.equal(await live.hashServiceToken(`  ${raw}\n`), await live.hashServiceToken(raw));
  });

  it("a different token hashes differently (the digest is not a constant)", async () => {
    const a = await live.hashServiceToken(live.mintServiceToken());
    const b = await live.hashServiceToken(live.mintServiceToken());
    assert.notEqual(a, b);
  });
});

describe("the live plane and the legacy copy have not drifted apart", () => {
  it("same service-token prefix", () => {
    assert.equal(live.SERVICE_TOKEN_PREFIX, legacy.SERVICE_TOKEN_PREFIX);
  });

  it("same service-token digest for the same raw string", async () => {
    const raw = "stsa_0123456789abcdef";
    assert.equal(await live.hashServiceToken(raw), await legacy.hashServiceToken(raw));
  });

  it("same CLI-token prefix and digest", async () => {
    const raw = "stwin_0123456789abcdef";
    assert.equal(liveCli.CLI_TOKEN_PREFIX, legacyCli.CLI_TOKEN_PREFIX);
    assert.equal(await liveCli.hashCliToken(raw), await legacyCli.hashCliToken(raw));
  });

  it("a token minted on either plane is recognised by the other's prefix test", () => {
    assert.equal(legacy.isServiceToken(live.mintServiceToken()), true);
    assert.equal(legacy.isServiceToken(legacy.mintServiceToken()), true);
    assert.equal(legacy.isServiceToken(liveCli.mintCliToken()), false);
    assert.equal(legacy.isServiceToken(live.SERVICE_TOKEN_PREFIX), false, "prefix alone is not a token");
  });
});
