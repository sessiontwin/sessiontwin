/**
 * THE DEPLOYED-COMMIT CHECK ASKS THE PLANE IT WAS TOLD TO, OR NONE.
 *
 * bin/deployed-is-this-commit.js used to fall back to the hosted product's own
 * health URL, written in the file, so a stranger's `npm run check:deployed`
 * asked somebody else's plane which commit it runs. Since 2026-10-24 the URL is
 * ST_HEALTH_URL, SUPABASE_PROJECT_REF, or VITE_SUPABASE_URL (environment, then
 * the checkout's .env.local / .env); with none of them the answer is NOT
 * MEASURED, exit 3, and no request is made.
 *
 * The script is run as a COPY under bin/ of an empty temporary root, so its
 * ROOT has no .env files (this checkout's own .env.local, on an operator's
 * machine, must not decide the "nothing configured" case). The observables are
 * the exit code and the printed line, and — for the configured case — the
 * request a local stub server actually received.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function run(env, files = {}) {
  const root = mkdtempSync(join(tmpdir(), "deployed-check-"));
  mkdirSync(join(root, "bin"));
  copyFileSync(join(ROOT, "bin", "deployed-is-this-commit.js"), join(root, "bin", "deployed-is-this-commit.js"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(root, name), body);
  /* The check compares the plane's stamp with this checkout's HEAD, so the
   * copy needs a HEAD of its own. */
  for (const args of [["init", "-q"], ["-c", "user.email=t@invalid", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "x"]]) {
    const g = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(g.status, 0, `harness failure: git ${args.join(" ")}: ${g.stderr}`);
  }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(root, "bin", "deployed-is-this-commit.js")], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: root, ST_HEALTH_TIMEOUT_MS: "4000", ...env },
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("close", (code, signal) => {
      rmSync(root, { recursive: true, force: true });
      resolve({ code, signal, out });
    });
  });
}

test("nothing configured: NOT MEASURED, exit 3, naming what to set", async () => {
  const r = await run({});
  assert.equal(r.signal, null, `harness failure: the check was killed (${r.signal})`);
  assert.match(r.out, /NOT MEASURED — no plane is named/, r.out);
  assert.match(r.out, /ST_HEALTH_URL, SUPABASE_PROJECT_REF, or VITE_SUPABASE_URL/, r.out);
  assert.equal(r.code, 3, r.out);
});

test("ST_HEALTH_URL is the plane asked — the request reaches exactly that URL", async () => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, build: { stamped: false, absent_because: "stub" } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/functions/v1/health`;
    const r = await run({ ST_HEALTH_URL: url });
    assert.deepEqual(seen, ["/functions/v1/health"], `the check did not ask the configured plane:\n${r.out}`);
    assert.match(r.out, /NOT MEASURED — the deployed bundle carries no build stamp/, r.out);
  } finally {
    server.close();
  }
});

test("the source names no concrete project as a fallback", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(join(ROOT, "bin", "deployed-is-this-commit.js"), "utf8");
  assert.doesNotMatch(src, /[a-z0-9]{20}\.supabase\.(?:co|in)/);
});
