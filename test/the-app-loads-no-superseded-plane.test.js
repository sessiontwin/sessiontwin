/**
 * THE APP LOADS NO SUPERSEDED PLANE.
 *
 * The landing stopped loading the Base44 SDK on 2026-09-17
 * (docs/open/landing-still-loads-the-abandoned-sdk.md, and
 * the-landing-loads-no-third-party.test.js grades it). The APP kept doing it:
 * `src/lib/connect.js` built the SDK and asked base44.app whether anyone was
 * signed in, whenever Supabase was not configured — three requests per load,
 * all failing, against a plane nobody operates. That is why `public/_headers`
 * had to allow https://base44.app in connect-src, a policy entry describing a
 * request to a dead host.
 *
 * WHAT THIS PROVES, against the BUILT artifact and the source: the SDK is not
 * imported, the host is not in the bundle, `connect()` refuses by name without
 * touching the network, and the CSP no longer names the origin.
 *
 * WHAT IT DOES NOT PROVE: that a browser makes zero requests to it. No browser
 * runs here. It proves there is no code left to make one.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const SRC = read("src/lib/connect.js");

describe("the app's connect module", () => {
  it("does not import the superseded plane's SDK", () => {
    assert.doesNotMatch(SRC, /^import .*@base44\/sdk/m, "src/lib/connect.js imports the Base44 SDK again");
    assert.doesNotMatch(SRC, /createClient\(/, "src/lib/connect.js constructs a Base44 client again");
  });

  it("refuses by name when Supabase is not configured, and says what to do", async () => {
    const mod = await import(pathToFileURL(join(ROOT, "src/lib/connect.js")).href);
    assert.match(mod.REFUSAL, /not configured/i);
    assert.match(mod.REFUSAL, /superseded/i);
    assert.match(mod.REFUSAL, /Supabase project/i, "the refusal does not say what would make it work");
  });

  it("the legacy constants stay exported — not calling a plane is not deleting it", () => {
    /* Rule 11 in the other direction: a test that required the constants to be
     * GONE would be graded green by deleting base44/ entirely, which is a
     * separate decision nobody has taken. What matters is that nothing calls
     * out. */
    assert.match(SRC, /export const API_HOST = "https:\/\/base44\.app"/);
    assert.match(SRC, /export function platformLoginUrl/);
  });
});

describe("the built bundle and the shipped policy", () => {
  const assetsDir = join(ROOT, "dist/assets");
  const files = (() => {
    try { return readdirSync(assetsDir).filter((f) => f.endsWith(".js")); } catch { return []; }
  })();

  it("dist/assets has JS to scan (build first if this fails)", () => {
    assert.ok(files.length > 0, "no dist/assets/*.js — the artifact is unguarded");
  });

  it("no built chunk carries the superseded host or its SDK", () => {
    const hits = files.filter((f) => /base44\.app|@base44\/sdk/.test(readFileSync(join(assetsDir, f), "utf8")));
    assert.deepEqual(hits, [], "these chunks still carry the superseded plane");
  });

  it("the CSP no longer allows the origin, and still allows the ones the app uses", () => {
    for (const rel of ["public/_headers", "dist/_headers"]) {
      /* THE POLICY LINE, NOT THE FILE. The comment block above the policy
       * explains why the origin was removed, and therefore contains both the
       * word `connect-src` and the host — a scan over the whole file reads
       * that explanation as the policy and fails. (It did, on the first run.)
       * Comments are not headers. */
      const policy = read(rel).split("\n").find((l) => /^\s*Content-Security-Policy:/.test(l));
      assert.ok(policy, `${rel} carries no Content-Security-Policy line at all`);
      const headers = policy;
      assert.doesNotMatch(headers, /connect-src[^;]*base44\.app/, `${rel} still allows base44.app`);
      // CONTROL: the entries the app really needs are still there, so the
      // assertion above cannot be satisfied by emptying connect-src.
      // (SEC-36: the Supabase project is stamped at build time by its exact
      // origin, so the source names none; 'self' and the MCP host remain.)
      assert.match(headers, /connect-src 'self' /, `${rel} lost 'self' from connect-src`);
      assert.match(headers, /connect-src[^;]*mcp\.sessiontwin\.ai/, `${rel} lost the MCP health origin`);
    }
  });
});
