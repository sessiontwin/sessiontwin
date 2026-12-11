/**
 * The local auth allowlist must contain the port `npm run dev` actually serves.
 *
 * THE DEFECT (found 2026-09-06). supabase/config.toml had
 *
 *   site_url = "http://localhost:5173"
 *   additional_redirect_urls = ["http://localhost:5173"]
 *
 * while vite.config.js sets `server: { port: 8787 }`. 5173 is Vite's default
 * and this repository has never used it, so every auth redirect a developer
 * running `npm run dev` against a local Supabase stack could produce came back
 * from an origin the stack refused.
 *
 * SCOPE, stated because config.toml's own comment states it and the comment is
 * right: this file configures the LOCAL stack. Nothing in this repository
 * pushes it, and the hosted project's allowlist lives in the Supabase dashboard,
 * outside this repository and graded by nothing here. So this fixes a local
 * developer path and does not touch production. That limit is the finding, not
 * a caveat on it.
 *
 * DERIVED: the port is read out of vite.config.js. Change the dev server's port
 * and this fails until the allowlist follows — nobody has to remember.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

test("supabase/config.toml allows the port vite.config.js serves on", () => {
  const vite = read("vite.config.js");
  /* Bounded to the `server:` block, so a `port` belonging to some other option
   * cannot be mistaken for the dev server's. */
  const serverBlock = vite.match(/\n {2}server: \{([\s\S]*?)\n {2}\},/);
  assert.ok(serverBlock, "no `server:` block in vite.config.js — re-derive what this test grades");
  const port = serverBlock[1].match(/^\s*port:\s*(\d+)/m)?.[1];
  assert.ok(port, "vite.config.js's server block declares no port — this test would grade nothing");

  const toml = read("supabase/config.toml");
  const auth = toml.slice(toml.indexOf("\n[auth]"));
  assert.ok(auth.includes("additional_redirect_urls"), "no [auth] additional_redirect_urls in supabase/config.toml");

  const allowed = [
    ...(auth.match(/^additional_redirect_urls\s*=\s*\[(.*)\]$/m)?.[1] ?? "").matchAll(/"([^"]+)"/g),
  ].map((m) => m[1]);
  const siteUrl = auth.match(/^site_url\s*=\s*"([^"]+)"/m)?.[1];
  assert.ok(allowed.length > 0, "parsed no redirect URLs out of supabase/config.toml");

  const wanted = `http://localhost:${port}`;
  assert.ok(
    allowed.includes(wanted) || siteUrl === wanted,
    `\`npm run dev\` serves on ${wanted} (vite.config.js server.port), and supabase/config.toml ` +
      `allows only ${JSON.stringify([siteUrl, ...allowed].filter(Boolean))}. A local auth redirect ` +
      "from the dev server is refused by the local stack.",
  );
});

test("the local config stays local", () => {
  /* The reason this file may safely list localhost is that nothing ships it.
   * If a command that uploads it ever appears, the reasoning above stops
   * holding and someone must look again. */
  const scripts = JSON.parse(read("package.json")).scripts ?? {};
  for (const [name, cmd] of Object.entries(scripts)) {
    assert.ok(
      !/supabase\s+(config|link|projects)\s+\S*push|supabase\s+config\s+push/.test(cmd),
      `"${name}" now pushes Supabase config (${cmd}). supabase/config.toml's localhost allowlist ` +
        "was safe only while nothing uploaded it — re-read that comment before shipping this.",
    );
  }
});
