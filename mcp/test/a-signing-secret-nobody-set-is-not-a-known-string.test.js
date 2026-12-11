/**
 * A SIGNING SECRET NOBODY SET IS NOT A STRING EVERYONE KNOWS (SEC-27).
 *
 * `oauthConfig()` used to answer `jwtSecret: "dev-only-change-me"` whenever
 * OAUTH_JWT_SECRET was unset and NODE_ENV was not exactly "production". A
 * deploy that forgot NODE_ENV therefore signed client_ids, access tokens and
 * sealed refresh tokens with a secret printed in this repository: anyone could
 * forge all three.
 *
 * Now:
 *   - production refuses (at boot and per request) unless the secret is at
 *     least 32 bytes;
 *   - outside production an unset secret is a random per-process value, so a
 *     token signed by one process is not accepted by another and the string in
 *     the source signs nothing.
 *
 * Distinguishing observables: the jwtSecret value (equal to the old constant
 * on the broken code), the byte length of what production accepts, and two
 * separate processes answering different secrets.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertServableInProduction, oauthConfig } from "../src/config.js";

const CONFIG = fileURLToPath(new URL("../src/config.js", import.meta.url));

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

/** The jwtSecret a fresh node process answers with no secret configured. */
function secretOfAFreshProcess() {
  const r = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    `const { oauthConfig } = await import(${JSON.stringify(CONFIG)});
     process.stdout.write(JSON.stringify({ s: oauthConfig().jwtSecret }));`,
  ], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "development" },
    encoding: "utf8",
    timeout: 15000,
  });
  // A child that never ran is a harness failure, not a verdict on the product.
  assert.equal(r.status, 0, `harness failure: the child process did not run: ${r.stderr}`);
  return JSON.parse(r.stdout).s;
}

describe("outside production an unset secret is random, never the string in the source", () => {
  test("the dev secret is not 'dev-only-change-me' and is at least 32 bytes", () => {
    withEnv({ NODE_ENV: "development", OAUTH_JWT_SECRET: undefined }, () => {
      const s = oauthConfig().jwtSecret;
      assert.equal(typeof s, "string");
      assert.notEqual(s, "dev-only-change-me", "a forgeable, published signing secret is still the fallback");
      assert.ok(Buffer.byteLength(s, "utf8") >= 32, `dev secret is ${Buffer.byteLength(s)} bytes`);
    });
  });

  test("it is stable within one process — tokens signed a moment ago still verify", () => {
    withEnv({ NODE_ENV: "test", OAUTH_JWT_SECRET: undefined }, () => {
      assert.equal(oauthConfig().jwtSecret, oauthConfig().jwtSecret);
    });
  });

  test("two processes do not share it — the secret is per process, not a constant", () => {
    const a = secretOfAFreshProcess();
    const b = secretOfAFreshProcess();
    assert.notEqual(a, "dev-only-change-me");
    assert.notEqual(a, b, "two separate processes signed with the same secret");
  });

  test("whitespace is not a secret either", () => {
    withEnv({ NODE_ENV: "development", OAUTH_JWT_SECRET: "   " }, () => {
      assert.notEqual(oauthConfig().jwtSecret.trim(), "");
      assert.ok(Buffer.byteLength(oauthConfig().jwtSecret) >= 32);
    });
  });
});

describe("production refuses a secret shorter than 32 bytes", () => {
  const SERVABLE = Object.freeze({
    NODE_ENV: "production",
    MCP_PUBLIC_URL: "https://mcp.sessiontwin.ai",
    MCP_SUPABASE_ANON_KEY: "anon",
    MCP_SUPABASE_PROVIDER: "github",
    STWIN_SUPABASE_REF: "exampleprojectref000",
  });

  test("boot guard: 31 bytes refuses and names the setting", () => {
    assert.throws(
      () => assertServableInProduction({ ...SERVABLE, OAUTH_JWT_SECRET: "x".repeat(31) }),
      (err) => {
        assert.match(err.message, /OAUTH_JWT_SECRET/);
        assert.match(err.message, /32 bytes/);
        return true;
      },
    );
  });

  test("boot guard: 32 bytes boots — the guard is not 'always refuse'", () => {
    assert.doesNotThrow(() => assertServableInProduction({ ...SERVABLE, OAUTH_JWT_SECRET: "x".repeat(32) }));
  });

  test("per request: a short secret in production throws instead of signing", () => {
    withEnv({ NODE_ENV: "production", OAUTH_JWT_SECRET: "short-secret" }, () => {
      assert.throws(() => oauthConfig(), /OAUTH_JWT_SECRET/);
    });
    withEnv({ NODE_ENV: "production", OAUTH_JWT_SECRET: undefined }, () => {
      assert.throws(() => oauthConfig(), /OAUTH_JWT_SECRET/);
    });
    withEnv({ NODE_ENV: "production", OAUTH_JWT_SECRET: "y".repeat(32) }, () => {
      assert.equal(oauthConfig().jwtSecret, "y".repeat(32));
    });
  });
});
