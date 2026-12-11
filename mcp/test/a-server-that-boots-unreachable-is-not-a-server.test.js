/**
 * THE CRITICAL WALKS BACK IN THROUGH AN UNSET VARIABLE.
 *
 * `app.js` was fixed on 2026-09-17 to pass an explicit `allowedHosts`, because
 * the SDK's default installed localhost-only DNS-rebinding protection and every
 * request carrying `Host: mcp.sessiontwin.ai` was answered 403 "Invalid Host" —
 * `/health` included, so the Fly health check never went green.
 *
 * The list that fix installs is DERIVED from `publicUrl()`, and `publicUrl()`
 * answers `http://127.0.0.1:<port>` when `MCP_PUBLIC_URL` is unset. Measured
 * here after the fix:
 *
 *     allowedMcpHosts()  with no env → [ '127.0.0.1', 'sessiontwin-mcp.fly.dev',
 *                                        'localhost', '[::1]' ]
 *
 * The custom domain is not in it. So a production deploy that forgets one
 * `fly secrets set` is back to the defect the fix closed — and in its worst
 * shape, because `sessiontwin-mcp.fly.dev` IS on the list: Fly's health check
 * passes on the internal name while every real client is refused. Green, and
 * serving nobody.
 *
 * `OAUTH_JWT_SECRET` has the same shape one layer along. `oauthConfig()` throws
 * without it in production, but it is called PER REQUEST, so the process boots,
 * `/health` answers 200, and every `/oauth/token` call 500s.
 *
 * So the settings are asked for at the door, and this file is the proof that
 * they are asked at all. The controls matter as much as the refusals: outside
 * production nothing may change, because the operator's own `--http` run has no
 * public URL and is not supposed to need one.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { assertServableInProduction, allowedMcpHosts } from "../src/config.js";

describe("a production server refuses to start when it could not be reached", () => {
  test("THE DEFECT ITS ABSENCE PRODUCES — with no MCP_PUBLIC_URL the allowlist holds no public name", () => {
    /* Not a test of the guard; a test of the PREMISE the guard exists for. If
     * this ever stops being true — if the allowlist gains the custom domain by
     * some other route — the refusal below becomes cargo and this row says so
     * first. */
    const env = { MCP_PORT: "8787" };
    const saved = { url: process.env.MCP_PUBLIC_URL, extra: process.env.MCP_ALLOWED_HOSTS };
    delete process.env.MCP_PUBLIC_URL;
    delete process.env.MCP_ALLOWED_HOSTS;
    try {
      const hosts = allowedMcpHosts();
      assert.ok(!hosts.includes("mcp.sessiontwin.ai"),
        `the premise has changed — the public name is now on the list without MCP_PUBLIC_URL: ${hosts.join(", ")}`);
      assert.ok(hosts.includes("sessiontwin-mcp.fly.dev"),
        "and the internal name IS on it, which is what makes the failure green");
    } finally {
      if (saved.url !== undefined) process.env.MCP_PUBLIC_URL = saved.url;
      if (saved.extra !== undefined) process.env.MCP_ALLOWED_HOSTS = saved.extra;
    }
    assert.equal(env.MCP_PORT, "8787");
  });

  test("production without MCP_PUBLIC_URL refuses, and the message names what it costs", () => {
    assert.throws(
      () => assertServableInProduction({ NODE_ENV: "production", OAUTH_JWT_SECRET: "s" }),
      (err) => {
        assert.match(err.message, /MCP_PUBLIC_URL/);
        assert.match(err.message, /403 Invalid Host/, "a refusal that does not say what breaks is not actionable");
        return true;
      },
    );
  });

  test("production without OAUTH_JWT_SECRET refuses too — the per-request throw came far too late", () => {
    assert.throws(
      () => assertServableInProduction({ NODE_ENV: "production", MCP_PUBLIC_URL: "https://mcp.example" }),
      /OAUTH_JWT_SECRET/,
    );
  });

  test("all absent — every one is named, not just the first one found", () => {
    assert.throws(
      () => assertServableInProduction({ NODE_ENV: "production" }),
      (err) => {
        assert.match(err.message, /MCP_PUBLIC_URL/);
        assert.match(err.message, /OAUTH_JWT_SECRET/);
        assert.match(err.message, /MCP_SUPABASE_ANON_KEY/);
        assert.match(err.message, /MCP_SUPABASE_PROVIDER/);
        assert.match(err.message, /STWIN_SUPABASE_REF/);
        assert.match(err.message, /5 required setting/);
        return true;
      },
    );
  });

  /* THE SUPABASE DOOR, ONE LAYER FURTHER ALONG — CTO decision 2026-10-03.
   *
   * Until this row the guard asked for two settings, and the row below read
   * "production WITH both is silent". A deploy with MCP_PUBLIC_URL and
   * OAUTH_JWT_SECRET set but either Supabase key missing booted, /health
   * answered 200, the machine went green, and every /oauth/authorize answered
   * 503 supabase_auth_not_configured — no user could ever sign in. That is the
   * exact shape this file was written against, so the two keys are now asked
   * at the door too. The row below changed from "both" to "all four": it is a
   * tightening — the set of environments the guard lets boot only shrank.
   *
   * 2026-10-24, the fifth: STWIN_SUPABASE_REF. config.js no longer falls back
   * to the hosted product's own project, so a production server without a ref
   * would boot green and refuse every tool call plane_not_configured. Same
   * shape, same tightening. */
  const SERVABLE = Object.freeze({
    NODE_ENV: "production",
    MCP_PUBLIC_URL: "https://mcp.sessiontwin.ai",
    OAUTH_JWT_SECRET: "s".repeat(32),
    MCP_SUPABASE_ANON_KEY: "anon",
    MCP_SUPABASE_PROVIDER: "github",
    STWIN_SUPABASE_REF: "exampleprojectref000",
  });

  test("production without STWIN_SUPABASE_REF refuses — with no built-in project it would boot with no plane", () => {
    const env = { ...SERVABLE };
    delete env.STWIN_SUPABASE_REF;
    assert.throws(() => assertServableInProduction(env), (err) => {
      assert.match(err.message, /STWIN_SUPABASE_REF/);
      assert.match(err.message, /plane_not_configured/);
      assert.match(err.message, /1 required setting/);
      return true;
    });
  });

  for (const key of ["MCP_SUPABASE_ANON_KEY", "MCP_SUPABASE_PROVIDER"]) {
    test(`production without ${key} refuses — it used to boot green with /oauth/authorize answering 503`, () => {
      const env = { ...SERVABLE };
      delete env[key];
      assert.throws(
        () => assertServableInProduction(env),
        (err) => {
          assert.match(err.message, new RegExp(key));
          assert.match(err.message, /503/, "a refusal that does not say what breaks is not actionable");
          assert.match(err.message, /1 required setting/, "only the absent key is named");
          return true;
        },
      );
    });

    test(`production with ${key} set to whitespace refuses — the door trims it to nothing`, () => {
      /* supabaseAuthConfig() trims both values, so "  " is as absent to the
       * door as unset. A guard that only asked "is it truthy" would boot it. */
      assert.throws(() => assertServableInProduction({ ...SERVABLE, [key]: "   " }), new RegExp(key));
    });
  }

  test("production WITH all five is silent — the guard is not 'always refuse'", () => {
    assert.doesNotThrow(() => assertServableInProduction({ ...SERVABLE }));
  });

  test("the process itself refuses: production boot without the Supabase keys exits non-zero before listening", async () => {
    /* The unit rows above prove the function; this proves the entry point
     * still calls it before the listener opens. */
    const { spawnSync } = await import("node:child_process");
    const { fileURLToPath } = await import("node:url");
    const bin = fileURLToPath(new URL("../bin/sessiontwin-mcp.js", import.meta.url));
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, ...SERVABLE, MCP_PORT: "0" };
    delete env.MCP_SUPABASE_ANON_KEY;
    delete env.MCP_SUPABASE_PROVIDER;
    const r = spawnSync(process.execPath, [bin, "--http", "--port", "0"], { env, encoding: "utf8", timeout: 15000 });
    assert.notEqual(r.status, 0, `it booted: ${r.stderr}`);
    assert.match(r.stderr, /refusing to serve/);
    assert.match(r.stderr, /MCP_SUPABASE_ANON_KEY/);
    assert.match(r.stderr, /MCP_SUPABASE_PROVIDER/);
    assert.doesNotMatch(r.stderr, /sessiontwin-mcp https?:/, "the listener line was printed — it listened first");
  });

  test("outside production nothing is required — the operator's own --http run is untouched", () => {
    /* The half that stops this guard from being a regression. The user runs it on a
     * laptop with no public URL and no secret, and that has to keep working. */
    assert.doesNotThrow(() => assertServableInProduction({}));
    assert.doesNotThrow(() => assertServableInProduction({ NODE_ENV: "development" }));
    assert.doesNotThrow(() => assertServableInProduction({ NODE_ENV: "test" }));
  });
});
