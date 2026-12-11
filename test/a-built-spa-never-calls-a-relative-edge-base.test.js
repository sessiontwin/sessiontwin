/**
 * A BUILT SPA NEVER CALLS A RELATIVE EDGE BASE.
 *
 * Measured live on 2026-08-16, minutes after a deploy that reported success:
 *
 *     POST https://sessiontwin.ai/functions/v1/workspace  → 405
 *
 * `VITE_SUPABASE_FUNCTIONS_URL` is `/functions/v1`, which is correct for
 * `npm run dev` — vite.config.js proxies that path to the Supabase project. A
 * build has no proxy, so the same value resolved against Cloudflare Pages,
 * which does not accept POST. Every API call in production failed while the
 * deploy, product-check and 2505 tests were all green: nothing measured the
 * base as it exists AFTER bundling.
 *
 * The resolver is pure and takes its environment, so it can be asked the
 * production question directly.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "src/lib/supabase-os-client.js"), "utf8");

/**
 * `import.meta.env` is replaced at build time, so the module cannot simply be
 * imported with a fake env. Evaluate the resolver's body against a supplied
 * env instead — the same source that ships, not a restatement of it.
 */
function resolveWith(env) {
  const body = SRC.slice(
    SRC.indexOf("export function supabaseFunctionsBase()"),
    SRC.indexOf("/** Legacy paste-bearer path"),
  );
  assert.ok(body.includes("VITE_SUPABASE_FUNCTIONS_URL"), "HARNESS: resolver body not found");
  const fn = new Function("META_ENV", `${body.replace(/export function/, "function")}
    ; return supabaseFunctionsBase();`.replace(/import\.meta\.env/g, "META_ENV"));
  return fn(env);
}

const PROJECT = "https://proj.supabase.co";

describe("a built SPA never calls a relative edge base", () => {
  it("HARNESS — the resolver is reachable and answers at all", () => {
    // Rule 5: without this, every assertion below could pass on "" for the
    // wrong reason (a resolver that was never evaluated returns nothing).
    const dev = resolveWith({ DEV: true, VITE_SUPABASE_FUNCTIONS_URL: "/functions/v1" });
    assert.equal(typeof dev, "string");
    assert.ok(dev.length, "resolver produced nothing at all");
  });

  it("dev keeps the same-origin proxy path — vite.config.js proxies it", () => {
    assert.equal(
      resolveWith({ DEV: true, VITE_SUPABASE_FUNCTIONS_URL: "/functions/v1", VITE_SUPABASE_URL: PROJECT }),
      "/functions/v1",
    );
  });

  it("THE DEFECT: a build ignores a relative override and uses the project URL", () => {
    const built = resolveWith({
      DEV: false,
      VITE_SUPABASE_FUNCTIONS_URL: "/functions/v1",
      VITE_SUPABASE_URL: PROJECT,
    });
    assert.equal(built, `${PROJECT}/functions/v1`);
    assert.ok(/^https?:\/\//.test(built), `a built SPA would POST to a relative path: ${built}`);
  });

  it("an absolute override is honoured in a build — this is not a ban on overrides", () => {
    const custom = "https://edge.example.test/fn";
    assert.equal(
      resolveWith({ DEV: false, VITE_SUPABASE_FUNCTIONS_URL: custom, VITE_SUPABASE_URL: PROJECT }),
      custom,
    );
  });

  it("no project URL and no absolute override is empty, never a relative guess", () => {
    // Empty is honest: callers fail closed. A relative string would look
    // configured and 405 at runtime, which is the defect this file exists for.
    assert.equal(resolveWith({ DEV: false, VITE_SUPABASE_FUNCTIONS_URL: "/functions/v1" }), "");
  });

  it("the vite dev proxy that makes the relative path legal still exists", () => {
    // If this proxy is ever removed, `/functions/v1` stops working in dev too
    // and the dev branch above becomes a lie.
    const cfg = readFileSync(join(ROOT, "vite.config.js"), "utf8");
    assert.match(cfg, /["']\/functions\/v1["']\s*:/, "the dev proxy for /functions/v1 is gone");
  });
});
