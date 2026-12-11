/**
 * EVERY DEV SERVER OF THIS CHECKOUT AGREES ON ITS DEPENDENCY CACHE.
 *
 * Vite keeps its pre-bundled dependencies in ONE directory per checkout
 * (node_modules/.vite/deps) and stamps it with a `configHash`. A dev server
 * whose own hash differs from the stamp throws the cache away and re-bundles —
 * and a browser already holding the other server's bundles is then answered
 * HTTP 504 "Outdated Optimize Dep" for react and friends, and draws a blank
 * page. Vite 8 computes that hash over, among other things, the NAMES of the
 * registered plugins.
 *
 * Measured 2026-10-29 (FIX-door, rejected by the independent verifier): E1 made
 * vite.config.js register the `local-live-inject` plugin only when
 * SESSIONTWIN_LOCAL_LIVE=1. So the opted-in dev server and the office
 * `npm run selfhost` starts computed different hashes (13a57eb5 vs f17baba5 in
 * the verifier's run; ad8c5ddf vs 1dfb171c here), and
 * test/the-self-host-door-closes-behind-them.test.js — which starts both at once
 * over one node_modules — saw a blank /os instead of /login in 2 of 2 full
 * suites and ~3 of 13 standalone runs. The fix is that the plugin is always
 * registered and REFUSES inside unless opted in, so the plugin list — and the
 * hash — is the same whatever the environment says.
 *
 * DISTINGUISHING OBSERVABLE (rule 4): the `configHash` vite itself writes into
 * the dependency cache's _metadata.json, for the three environments that test
 * starts at once. Healthy: one value. Broken: two. A POSITIVE CONTROL proves the
 * probe sees a plugin-list difference (an extra plugin moves the hash), so
 * "equal" cannot mean "the probe is blind"; and an unreadable hash is a HARNESS
 * FAILURE, never equality.
 */
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { officeEnv } from "../scripts/selfhost/lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = mkdtempSync(join(tmpdir(), "dep-hash-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

/* Runs in a child, so vite.config.js reads THIS environment at module load,
 * exactly as `npx vite` would. cwd is the checkout, so `vite` resolves from its
 * node_modules. The cache goes to a throwaway directory, never the shared one. */
const PROBE = `
import { resolveConfig, optimizeDeps } from "vite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const [root, cacheDir, extra] = process.argv.slice(-3);
const config = await resolveConfig({
  root, configFile: join(root, "vite.config.js"), cacheDir, logLevel: "silent",
  ...(extra === "control" ? { plugins: [{ name: "dep-hash-positive-control" }] } : {}),
}, "serve", "development");
await optimizeDeps(config, true);
const meta = JSON.parse(readFileSync(join(cacheDir, "deps", "_metadata.json"), "utf8"));
process.stdout.write(JSON.stringify({ configHash: meta.configHash, plugins: config.plugins.map((p) => p.name) }));
`;

let n = 0;
function depHash(label, env, extra = "none") {
  const cacheDir = join(scratch, `${++n}-${label}`);
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", PROBE, ROOT, cacheDir, extra], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 90_000,
  });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { /* reported below */ }
  assert.ok(r.status === 0 && out && /^[0-9a-f]{8}$/.test(String(out.configHash)),
    `HARNESS FAILURE — the ${label} probe did not report vite's dependency hash (exit ${r.status}${r.signal ? `, ${r.signal}` : ""}), so nothing was compared:\n${String(r.stderr).slice(-800)}\n${String(r.stdout).slice(-300)}`);
  return out;
}

const NO_PLANE = { VITE_SUPABASE_URL: "", VITE_SUPABASE_ANON_KEY: "", VITE_SUPABASE_FUNCTIONS_URL: "", SESSIONTWIN_DEV_PLANE_URL: "" };
/* The three environments test/the-self-host-door-closes-behind-them.test.js starts at once. */
const ENVS = {
  "self-host office (operator shell opted in)": {
    ...officeEnv({ apiUrl: "http://127.0.0.1:54321", functionsUrl: "http://127.0.0.1:54321/functions/v1", anonKey: "anon-dep-hash-test" }),
    SESSIONTWIN_LOCAL_LIVE: "1",
  },
  "plain npm run dev": { ...NO_PLANE, SESSIONTWIN_LOCAL_LIVE: "", SESSIONTWIN_SELFHOST_OFFICE: "" },
  "npm run dev with SESSIONTWIN_LOCAL_LIVE=1": { ...NO_PLANE, SESSIONTWIN_LOCAL_LIVE: "1", SESSIONTWIN_SELFHOST_OFFICE: "" },
};

describe("every dev server of this checkout agrees on vite's dependency cache", () => {
  it("the office, a plain dev server and an opted-in one compute one configHash", { timeout: 300_000 }, () => {
    const seen = Object.entries(ENVS).map(([label, env]) => ({ label, ...depHash(label.replace(/\W+/g, "-"), env) }));
    const hashes = new Set(seen.map((s) => s.configHash));
    const names = (s) => s.plugins.filter((p) => !p.startsWith("vite:") && !p.startsWith("builtin:")).join(",");
    assert.equal(hashes.size, 1,
      "dev servers started from one checkout disagree on the dependency cache, so started together they invalidate each other (504 Outdated Optimize Dep):\n"
        + seen.map((s) => `  ${s.configHash}  ${s.label}  [${names(s)}]`).join("\n"));
  });

  it("POSITIVE CONTROL: one extra plugin moves the hash (so 'one hash' above is not a blind probe)", { timeout: 200_000 }, () => {
    const env = ENVS["plain npm run dev"];
    const plain = depHash("control-base", env);
    const more = depHash("control-extra", env, "control");
    assert.ok(more.plugins.includes("dep-hash-positive-control"), "HARNESS FAILURE — the control plugin was not registered");
    assert.notEqual(more.configHash, plain.configHash, "an extra plugin did not change vite's dependency hash — the probe cannot see the defect it guards");
  });
});
