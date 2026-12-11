/**
 * THE DEV PROXY FORWARDS TO THE PROJECT THE OPERATOR NAMED, OR TO NOTHING.
 *
 * Until 2026-10-24 `vite.config.js` proxied `/functions/v1` to the hosted
 * product's own Supabase project, written into the file. A clone's
 * `npm run dev` sent its edge calls to that project whoever ran it. The target
 * is now VITE_SUPABASE_URL, the variable the SPA itself reads.
 *
 * The observable is the `server.proxy` object Vite would use, read by loading
 * the real config in a child process with a controlled environment:
 *
 *   VITE_SUPABASE_URL set   -> { "/functions/v1": { target: <that origin> } }
 *   VITE_SUPABASE_URL unset -> {}   (no proxy; never a built-in project)
 *
 * Since the self-host merge (2026-10-24) the decision itself is
 * scripts/dev-plane.mjs, pure, and its refusals are tested directly below;
 * the child-process tests are the wiring: vite.config.js hands that function
 * what this machine really says, and uses what it answers.
 *
 * The child runs with a scrubbed environment. The config also reads its
 * root's .env files (Vite's loadEnv) and .selfhost/plane.json, which an
 * operator's checkout may legitimately hold; the "unset" case therefore runs
 * a copy of the config in a scratch root that holds neither, and expects the
 * constant {} (never a value computed by the function under test). A child
 * that never started prints no marker line, and that is reported as a harness
 * failure, not as a verdict.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { devPlaneTarget } from "../scripts/dev-plane.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = pathToFileURL(join(ROOT, "vite.config.js")).href;
const MARK = "PROXY_JSON=";

/* A scratch root's node_modules is a REAL directory of links to this
 * checkout's packages, never a link to the checkout's node_modules itself.
 *
 * Measured 2026-10-24: with root/node_modules -> <checkout>/node_modules, the
 * dev-server probe below ran Vite with its default cacheDir
 * (<root>/node_modules/.vite), which was the checkout's own dep-optimizer
 * cache. It raced the browser door test's dev server for that cache
 * (test/the-door-says-invite-only-before-the-user-types.test.js went red in 3 of 3
 * full runs, green with this file left out) and left deps_temp_* directories
 * in the checkout — a test reaching outside its own tree (rule 8). With a real
 * directory, everything Vite writes under node_modules (.vite, .vite-temp)
 * lands in the scratch root and is deleted with it. */
function linkModules(root) {
  const mods = join(root, "node_modules");
  mkdirSync(mods);
  for (const name of readdirSync(join(ROOT, "node_modules"))) {
    if (name.startsWith(".")) continue;
    symlinkSync(join(ROOT, "node_modules", name), join(mods, name), "dir");
  }
  assert.equal(lstatSync(mods).isSymbolicLink(), false, "the scratch root's node_modules must not be the checkout's");
}

function proxyWith(env) {
  const cwd = mkdtempSync(join(tmpdir(), "dev-proxy-"));
  try {
    const clean = { PATH: process.env.PATH, HOME: cwd, TMPDIR: process.env.TMPDIR || tmpdir() };
    const r = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", `const m = await import(${JSON.stringify(CONFIG)}); console.log(${JSON.stringify(MARK)} + JSON.stringify(m.default.server.proxy));`],
      { cwd, env: { ...clean, ...env }, encoding: "utf8", timeout: 60_000 },
    );
    const line = String(r.stdout || "").split("\n").find((l) => l.startsWith(MARK));
    assert.ok(line, `harness failure: the config loader never printed its marker (exit ${r.status}, signal ${r.signal}).\n${r.stderr}`);
    return JSON.parse(line.slice(MARK.length));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("with VITE_SUPABASE_URL set, /functions/v1 is proxied to exactly that origin", () => {
  const origin = "https://exampleprojectref000.supabase.co";
  const proxy = proxyWith({ VITE_SUPABASE_URL: `${origin}/` });
  assert.deepEqual(Object.keys(proxy), ["/functions/v1"]);
  assert.equal(proxy["/functions/v1"].target, origin);
  assert.equal(proxy["/functions/v1"].changeOrigin, true);
});

/* A copy of the config's own files in a scratch root: no .env files and no
 * .selfhost/ unless a test plants them, so what the config answers is a fact
 * of the root, not of this checkout (rule 8). */
function scratchConfigRoot(extra = []) {
  const root = mkdtempSync(join(tmpdir(), "dev-proxy-root-"));
  for (const f of ["vite.config.js", "scripts/dev-plane.mjs", "scripts/selfhost/lib.mjs", ...extra]) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    cpSync(join(ROOT, f), join(root, f));
  }
  cpSync(join(ROOT, "src", "lib"), join(root, "src", "lib"), { recursive: true });
  linkModules(root);
  return root;
}

function proxyIn(root, env = {}) {
  const cfg = pathToFileURL(join(root, "vite.config.js")).href;
  const r = spawnSync(process.execPath,
    ["--input-type=module", "-e", `const m = await import(${JSON.stringify(cfg)}); console.log(${JSON.stringify(MARK)} + JSON.stringify(m.default.server.proxy));`],
    { cwd: root, env: { PATH: process.env.PATH, HOME: root, TMPDIR: process.env.TMPDIR || tmpdir(), ...env }, encoding: "utf8", timeout: 60_000 });
  const line = String(r.stdout || "").split("\n").find((l) => l.startsWith(MARK));
  assert.ok(line, `harness failure: the copied config never printed its marker (exit ${r.status}, signal ${r.signal}).\n${r.stderr}`);
  return JSON.parse(line.slice(MARK.length));
}

/* The expected value is a constant. Until 2026-10-25 it was built from
 * devPlaneTarget(), the function under test, so a devPlaneTarget that fell
 * back to a built-in project made the expectation fall back with it and the
 * test stayed green (measured by the COB-OS verifier). Here: no variable, no
 * .env file and no .selfhost/ in the root, so the real config must proxy
 * nothing; and the same root with the variable set proxies, so {} is the
 * variable's absence, not a config that never proxies. */
test("with VITE_SUPABASE_URL unset, nothing is proxied — there is no built-in project", () => {
  const root = scratchConfigRoot();
  try {
    assert.equal(existsSync(join(root, ".env")) || existsSync(join(root, ".selfhost")), false, "harness failure: the scratch root holds an .env or a .selfhost/");
    assert.deepEqual(proxyIn(root), {}, "no plane named anywhere, yet something is proxied");
    const origin = "https://exampleprojectref000.supabase.co";
    assert.deepEqual(proxyIn(root, { VITE_SUPABASE_URL: origin }), { "/functions/v1": { target: origin, changeOrigin: true, secure: true } },
      "control: the same root with VITE_SUPABASE_URL set must proxy to it");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a non-https value is not used as a proxy target", () => {
  const proxy = proxyWith({ VITE_SUPABASE_URL: "http://plain.example.test" });
  assert.notEqual(proxy["/functions/v1"]?.target, "http://plain.example.test");
});

test("the config names no concrete Supabase project host", () => {
  for (const f of ["vite.config.js", "scripts/dev-plane.mjs"]) {
    const src = readFileSync(join(ROOT, f), "utf8");
    assert.doesNotMatch(src, /[a-z0-9]{20}\.supabase\.(?:co|in)/, `${f} names a concrete project again`);
  }
});

test("SESSIONTWIN_DEV_PLANE_URL wins and is loopback or a thrown refusal naming it — never quietly ignored", () => {
  assert.deepEqual(devPlaneTarget({ devPlaneUrl: "http://127.0.0.1:54321/", viteSupabaseUrl: "https://hosted-plane.example.com" }),
    { target: "http://127.0.0.1:54321", secure: false, source: "SESSIONTWIN_DEV_PLANE_URL" });
  for (const bad of ["https://hosted-plane.example.com", "http://127.0.0.1.example.com", "http://127.0.0.1:54321/functions/v1", "file:///tmp/x", "localhost:54321"]) {
    assert.throws(() => devPlaneTarget({ devPlaneUrl: bad }), /SESSIONTWIN_DEV_PLANE_URL is .* not a loopback origin/, bad);
  }
  // Empty and whitespace are "unset", not a plane: the next rule decides.
  for (const unset of ["", "   ", undefined, null]) {
    assert.equal(devPlaneTarget({ devPlaneUrl: unset }).target, null, String(unset));
  }
});

test("VITE_SUPABASE_URL: an https origin or a loopback origin; anything else is refused by name", () => {
  assert.deepEqual(devPlaneTarget({ viteSupabaseUrl: "https://hosted-plane.example.com/" }),
    { target: "https://hosted-plane.example.com", secure: true, source: "VITE_SUPABASE_URL" });
  assert.deepEqual(devPlaneTarget({ viteSupabaseUrl: "http://127.0.0.1:55321" }),
    { target: "http://127.0.0.1:55321", secure: false, source: "VITE_SUPABASE_URL" });
  for (const bad of ["http://plain.example.test", "https://hosted-plane.example.com/rest/v1", "ftp://x.example", "not a url"]) {
    const d = devPlaneTarget({ viteSupabaseUrl: bad });
    assert.equal(d.target, null, bad);
    assert.match(d.refusal, /VITE_SUPABASE_URL is/, bad);
  }
});

test("a self-host is the default only while it RUNS here; a stale or non-loopback plane.json is refused by name", () => {
  const plane = { api_url: "http://127.0.0.1:54321", office_pid: 4242, started_at: "2026-10-24T21:12:30Z" };
  assert.deepEqual(devPlaneTarget({ selfhostPlane: plane, officeAlive: true }),
    { target: "http://127.0.0.1:54321", secure: false, source: ".selfhost/plane.json" });
  // NaN-shaped liveness (anything but true) is not "running" (rule 11).
  for (const alive of [false, undefined, null, 1, "true"]) {
    const d = devPlaneTarget({ selfhostPlane: plane, officeAlive: alive });
    assert.equal(d.target, null, String(alive));
    assert.match(d.refusal, /not running .*2026-10-24T21:12:30Z.*npm run selfhost/, String(alive));
  }
  const far = devPlaneTarget({ selfhostPlane: { ...plane, api_url: "https://hosted-plane.example.com" }, officeAlive: true });
  assert.equal(far.target, null);
  assert.match(far.refusal, /plane\.json names api_url .*not a loopback origin/);
  // An operator who named a project keeps it even while a self-host runs.
  assert.equal(devPlaneTarget({ viteSupabaseUrl: "https://hosted-plane.example.com", selfhostPlane: plane, officeAlive: true }).target,
    "https://hosted-plane.example.com");
});

test("with nothing named, the refusal names both variables and the self-host command", () => {
  const d = devPlaneTarget({});
  assert.equal(d.target, null);
  assert.match(d.refusal, /VITE_SUPABASE_URL/);
  assert.match(d.refusal, /npm run selfhost/);
});

test("a non-loopback SESSIONTWIN_DEV_PLANE_URL stops the real config from loading, by name", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dev-proxy-"));
  try {
    const r = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", `await import(${JSON.stringify(CONFIG)}); console.log(${JSON.stringify(MARK)} + "loaded");`],
      { cwd, env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: process.env.TMPDIR || tmpdir(), SESSIONTWIN_DEV_PLANE_URL: "https://hosted-plane.example.com" }, encoding: "utf8", timeout: 60_000 },
    );
    assert.ok(r.status !== null, `harness failure: the config loader did not exit (signal ${r.signal})`);
    assert.notEqual(r.status, 0, "the config loaded with a hosted SESSIONTWIN_DEV_PLANE_URL");
    assert.doesNotMatch(String(r.stdout), new RegExp(MARK));
    assert.match(String(r.stderr), /SESSIONTWIN_DEV_PLANE_URL is "https:\/\/hosted-plane\.example\.com", which is not a loopback origin/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("the real config reads a RUNNING self-host's plane.json, and a stale one is not a target", () => {
  // A copy of the config's own files in a scratch root, so a plane.json can be
  // planted without touching this checkout's .selfhost/ (rule 8).
  const root = mkdtempSync(join(tmpdir(), "dev-proxy-root-"));
  try {
    for (const f of ["vite.config.js", "scripts/dev-plane.mjs", "scripts/selfhost/lib.mjs"]) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      cpSync(join(ROOT, f), join(root, f));
    }
    cpSync(join(ROOT, "src", "lib"), join(root, "src", "lib"), { recursive: true });
    linkModules(root);
    mkdirSync(join(root, ".selfhost"));
    const cfg = pathToFileURL(join(root, "vite.config.js")).href;
    const read = () => {
      const r = spawnSync(process.execPath,
        ["--input-type=module", "-e", `const m = await import(${JSON.stringify(cfg)}); console.log(${JSON.stringify(MARK)} + JSON.stringify(m.default.server.proxy));`],
        { cwd: root, env: { PATH: process.env.PATH, HOME: root, TMPDIR: process.env.TMPDIR || tmpdir() }, encoding: "utf8", timeout: 60_000 });
      const line = String(r.stdout || "").split("\n").find((l) => l.startsWith(MARK));
      assert.ok(line, `harness failure: the copied config never printed its marker (exit ${r.status}, signal ${r.signal}).\n${r.stderr}`);
      return JSON.parse(line.slice(MARK.length));
    };
    assert.deepEqual(read(), {}, "control: the copied config with no plane.json proxies nothing");
    const plane = { api_url: "http://127.0.0.1:55321", started_at: "2026-10-24T21:12:30Z" };
    // This test process is alive for as long as the probe runs: a running office.
    writeFileSync(join(root, ".selfhost", "plane.json"), JSON.stringify({ ...plane, office_pid: process.pid }));
    assert.deepEqual(read(), { "/functions/v1": { target: "http://127.0.0.1:55321", changeOrigin: true, secure: false } });
    // A pid that cannot be alive: the self-host is not running, so nothing.
    writeFileSync(join(root, ".selfhost", "plane.json"), JSON.stringify({ ...plane, office_pid: 2 ** 22 + 7 }));
    assert.deepEqual(read(), {});
    // No pid, or one that is not a positive integer, proves nothing is running:
    // a plane.json alone is never a target (rule 11 — absent is not "alive").
    for (const office_pid of [undefined, null, "", "abc", 0, -1, 1.5, String(process.pid) + "x"]) {
      writeFileSync(join(root, ".selfhost", "plane.json"), JSON.stringify({ ...plane, office_pid }));
      assert.deepEqual(read(), {}, `office_pid ${JSON.stringify(office_pid)} was taken for a running self-host`);
    }
    writeFileSync(join(root, ".selfhost", "plane.json"), "{ not json");
    assert.deepEqual(read(), {}, "an unreadable plane.json was taken for a running self-host");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("with no plane, the running dev server answers /functions/v1 with 503 naming the fix — not index.html at 200", () => {
  const root = mkdtempSync(join(tmpdir(), "dev-proxy-root-"));
  try {
    for (const f of ["vite.config.js", "scripts/dev-plane.mjs", "scripts/selfhost/lib.mjs", "index.html"]) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      cpSync(join(ROOT, f), join(root, f));
    }
    cpSync(join(ROOT, "src", "lib"), join(root, "src", "lib"), { recursive: true });
    linkModules(root);
    const vite = pathToFileURL(join(ROOT, "node_modules", "vite", "dist", "node", "index.js")).href;
    const probe = `const { createServer } = await import(${JSON.stringify(vite)});
const s = await createServer({ root: ${JSON.stringify(root)}, configFile: ${JSON.stringify(join(root, "vite.config.js"))}, cacheDir: ${JSON.stringify(join(root, ".vite-cache"))}, optimizeDeps: { noDiscovery: true, include: [] }, server: { port: 0, host: "127.0.0.1" }, logLevel: "silent" });
await s.listen();
const port = s.httpServer.address().port;
const r = await fetch("http://127.0.0.1:" + port + "/functions/v1/health");
console.log(${JSON.stringify(MARK)} + JSON.stringify({ status: r.status, body: await r.text(), cacheDir: s.config.cacheDir }));
await s.close();`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe],
      { cwd: root, env: { PATH: process.env.PATH, HOME: root, TMPDIR: process.env.TMPDIR || tmpdir() }, encoding: "utf8", timeout: 90_000 });
    const line = String(r.stdout || "").split("\n").find((l) => l.startsWith(MARK));
    assert.ok(line, `harness failure: the dev server never answered (exit ${r.status}, signal ${r.signal}).\n${r.stderr}`);
    const { status, body, cacheDir } = JSON.parse(line.slice(MARK.length));
    // The probe's dep cache is its own, inside the scratch root — not the
    // checkout's node_modules/.vite, which the browser tests' dev server uses.
    assert.ok(String(cacheDir).startsWith(root), `the probe's Vite cacheDir is outside its scratch root: ${cacheDir}`);
    assert.equal(status, 503);
    assert.match(body, /\/functions\/v1 is not proxied — no plane is named: set VITE_SUPABASE_URL .*`npm run selfhost`/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
