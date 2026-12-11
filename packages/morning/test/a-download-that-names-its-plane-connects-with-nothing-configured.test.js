/**
 * A DOWNLOAD THAT NAMES ITS PLANE CONNECTS A MAC WITH NOTHING CONFIGURED.
 *
 * 2026-10-24 the production plane stopped being a default (lib/plane.js). The
 * hosted product's Mac path is: the Connect download's helper installs the
 * worker tarball into ~/.sessiontwin/worker and runs `morning companion` with
 * nothing in its environment; the connect page then POSTs `/connect` with its
 * own plane as `api_base`; the companion runs the device-code pairing against
 * that plane and writes the link. The verifier of 2026-10-24 found that path
 * refused on a fresh Mac — every connect test set a plane in the environment
 * first, which is not what a downloaded worker has.
 *
 * What a downloaded worker can have is a `plane.json` beside its package.json,
 * written into the tarball by whoever builds the download (for SessionTwin,
 * sessiontwin's bin/bundle-worker.js, from the plane its own office build
 * names). This file packs THIS checkout the way the download does (`npm pack`),
 * unpacks it where no morning source is above it, and runs the unpacked CLI:
 *
 *   - CONTROL (no plane.json, nothing configured): `morning companion` refuses
 *     by name at start. So a pass below is the plane.json's doing.
 *   - with plane.json: `morning companion` starts; `/connect` with the page's
 *     `api_base` (the same plane) runs the pairing against THAT plane — the
 *     fake plane sees `device_code_start` and `device_code_poll` — and
 *     cloud.json ends up naming exactly that plane;
 *   - with plane.json: `morning connect` links the same way;
 *   - with an https plane.json: the companion admits the page's api_base for
 *     that one project and no other.
 *
 * THE OBSERVABLE: cloud.json's `api_base` after the pairing, and which requests
 * reached the fake plane. Broken (no plane read from the package): the
 * companion exits at start, nothing reaches the plane, no cloud.json.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import http from "node:http";
import { freePort } from "./helpers/free-port.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLANE_KEYS = ["MORNING_SUPABASE_REF", "MORNING_API_BASE", "SESSIONTWIN_API_BASE", "MORNING_OFFICE_URL",
  "MORNING_HOSTED", "SESSIONTWIN_WORKER_TOKEN", "STWIN_ROOT"];
const TEST_REF = "test-plane-ref";
// A fake CLI credential; the name keeps the public tree's secret-shape scan quiet.
const FAKE_CLI = "stwin_test_token_value_padding_1234567890";

let T;
let pkgDir;
let plane;
let planeBase;
const seen = [];

function cleanEnv(home) {
  const env = { ...process.env };
  for (const k of PLANE_KEYS) delete env[k];
  return { ...env, HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1" };
}

function freshHome(name) {
  const home = join(T, name);
  mkdirSync(home);
  const repo = join(home, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  return { home, repo };
}

function writePlane(obj) {
  writeFileSync(join(pkgDir, "plane.json"), JSON.stringify(obj));
}
function removePlane() {
  rmSync(join(pkgDir, "plane.json"), { force: true });
}

before(async () => {
  T = mkdtempSync(join(tmpdir(), "morning-download-"));
  // The download's tarball is `npm pack` of this package (sessiontwin bin/bundle-worker.js).
  // --ignore-scripts: prepack's vendor check compares with a sibling stwin source, which is
  // test/a-vendored-runtime-that-drifted-is-not-the-runtime.test.js's job, not this file's.
  const packed = execFileSync("npm", ["pack", "--silent", "--ignore-scripts", "--pack-destination", T],
    { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 }).trim().split("\n").pop();
  const tgz = join(T, packed);
  assert.ok(packed && existsSync(tgz), `HARNESS FAILURE: npm pack printed ${JSON.stringify(packed)} and left no tarball`);
  const unpack = join(T, "unpacked");
  mkdirSync(unpack);
  execFileSync("tar", ["-xzf", tgz, "-C", unpack]);
  pkgDir = join(unpack, "package");
  assert.ok(existsSync(join(pkgDir, "bin", "morning.js")), "HARNESS FAILURE: the tarball has no bin/morning.js");
  assert.ok(existsSync(join(pkgDir, "node_modules", "stwin", "package.json")), "HARNESS FAILURE: the tarball does not bundle stwin");
  // The source tree names no plane, so neither does its tarball: a plane.json is the BUILDER's to write.
  assert.equal(existsSync(join(pkgDir, "plane.json")), false,
    "the packed tarball already carries a plane.json — this checkout has one (it is .gitignored, never source); remove it and re-run");

  plane = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* recorded as {} */ }
      seen.push({ path: req.url, action: body.action });
      const json = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (req.url !== "/functions/v1/workspace") return json(404, { error: "no such function" });
      if (body.action === "device_code_start") {
        // No verification_uri: nothing for the companion to open in a browser during a test.
        return json(200, { device_code: "dc-1", user_code: "BCDF-GHJK", interval: 1, expires_in: 60, machine_label: "test-mac" });
      }
      if (body.action === "device_code_poll") return json(200, { token: FAKE_CLI, workspace_id: "ws-hosted" });
      return json(200, { ok: true });
    });
  });
  await new Promise((r) => plane.listen(0, "127.0.0.1", r));
  planeBase = `http://127.0.0.1:${plane.address().port}/functions/v1`;
});

after(async () => {
  plane?.closeAllConnections?.();
  await new Promise((r) => (plane ? plane.close(() => r()) : r()));
  if (T) rmSync(T, { recursive: true, force: true });
});

/** Start the unpacked `morning companion`; resolve once it listens, or reject with what it printed. */
function startCompanion(home, repo, port) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(pkgDir, "bin", "morning.js"), "companion", "--repo", repo, "--port", String(port)],
      { cwd: home, env: cleanEnv(home), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`HARNESS FAILURE: the companion neither listened nor exited in 30 s:\n${out}`)); }, 30_000);
    const onData = (d) => {
      out += d;
      if (/listening on http:\/\/127\.0\.0\.1/.test(out)) { clearTimeout(timer); resolve({ child, out: () => out }); }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code, signal) => { clearTimeout(timer); resolve({ exited: true, code, signal, out: () => out }); });
  });
}

async function stop(c) {
  if (!c?.child || c.child.exitCode !== null) return;
  const gone = new Promise((r) => c.child.once("exit", r));
  c.child.kill("SIGTERM"); // our own child, by handle (rule 8)
  await gone;
}

describe("a download that names its plane connects a Mac with nothing configured", () => {
  it("CONTROL: the unpacked worker with no plane.json and nothing configured refuses at start, by name", async () => {
    removePlane();
    const { home, repo } = freshHome("control");
    const c = await startCompanion(home, repo, await freePort());
    try {
      assert.equal(c.exited, true, `the companion started with no plane anywhere:\n${c.out()}`);
      assert.equal(c.signal, null, `HARNESS FAILURE: the companion was killed (${c.signal}):\n${c.out()}`);
      assert.notEqual(c.code, 0, c.out());
      assert.match(c.out(), /no plane is configured for the companion/, c.out());
    } finally { await stop(c); }
  });

  it("with plane.json, `morning companion` starts and the page's /connect links this Mac to that plane", async () => {
    writePlane({ api_base: planeBase });
    const { home, repo } = freshHome("companion");
    const port = await freePort();
    const before = seen.length;
    const c = await startCompanion(home, repo, port);
    try {
      assert.ok(!c.exited, `the companion did not start with a plane.json beside it (exit ${c.code}):\n${c.out()}`);
      const base = `http://127.0.0.1:${port}`;
      const origin = "https://sessiontwin.ai"; // the hosted connect page
      const health = await (await fetch(`${base}/health`, { headers: { Origin: origin } })).json();
      assert.ok(health.companion_nonce, `HARNESS FAILURE: /health gave no nonce: ${JSON.stringify(health)}`);
      // What the connect page sends: its own plane as api_base (src/components/ConnectWorkspacePreview.jsx).
      const res = await fetch(`${base}/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ companion_nonce: health.companion_nonce, start_watch: false, install_launchd: false, api_base: planeBase }),
      });
      assert.equal(res.status, 202, `/connect: ${res.status} ${await res.text()}\n${c.out()}`);
      let state = "waiting";
      for (let i = 0; i < 150 && state === "waiting"; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
        const h = await (await fetch(`${base}/health`, { headers: { Origin: origin } })).json();
        state = String(h?.connect?.state || "waiting");
      }
      assert.equal(state, "linked", `the pairing ended ${state}:\n${c.out()}`);
      const actions = seen.slice(before).map((s) => s.action);
      assert.ok(actions.includes("device_code_start") && actions.includes("device_code_poll"),
        `the pairing did not run against plane.json's plane: ${JSON.stringify(actions)}`);
      const cfg = JSON.parse(readFileSync(join(home, ".morning", "cloud.json"), "utf8"));
      assert.equal(cfg.api_base, planeBase, "the link names another plane than the download's");
      assert.equal(cfg.workspace_id, "ws-hosted");
    } finally {
      await stop(c);
      removePlane();
    }
  });

  it("with plane.json, `morning connect` links to that plane with nothing configured", async () => {
    writePlane({ api_base: planeBase });
    const { home } = freshHome("connect");
    const before = seen.length;
    try {
      // Asynchronous on purpose: the fake plane answers from THIS process's event loop.
      const r = await new Promise((resolve) => {
        const child = spawn(process.execPath, [join(pkgDir, "bin", "morning.js"), "connect", "--no-tty", "--no-browser"],
          { cwd: home, env: cleanEnv(home), stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        child.stdout.on("data", (d) => { out += d; });
        child.stderr.on("data", (d) => { out += d; });
        const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
        child.on("exit", (status, signal) => { clearTimeout(timer); resolve({ status, signal, out }); });
      });
      const out = r.out;
      assert.equal(r.signal, null, `HARNESS FAILURE: connect was killed (${r.signal}):\n${out}`);
      assert.equal(r.status, 0, out);
      assert.doesNotMatch(out, /no plane is configured/, out);
      assert.ok(seen.slice(before).some((s) => s.action === "device_code_poll"), `connect never polled the download's plane:\n${out}`);
      const cfg = JSON.parse(readFileSync(join(home, ".morning", "cloud.json"), "utf8"));
      assert.equal(cfg.api_base, planeBase);
    } finally { removePlane(); }
  });

  it("with an https plane.json, the companion admits the page's api_base for that project and no other", () => {
    writePlane({ api_base: `https://${TEST_REF}.supabase.co/functions/v1` });
    try {
      const script = `import { isAllowedRedeemBase, pinnedApiBase } from ${JSON.stringify(pathToFileURL(join(pkgDir, "lib", "companion.js")).href)};
        process.stdout.write(JSON.stringify({
          pinned: pinnedApiBase(),
          same: isAllowedRedeemBase("https://${TEST_REF}.supabase.co/functions/v1"),
          other: isAllowedRedeemBase("https://another-project.supabase.co/functions/v1"),
        }));`;
      const home = join(T, "https");
      mkdirSync(home);
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: home, env: cleanEnv(home), encoding: "utf8", timeout: 60_000 });
      assert.equal(r.status, 0, `HARNESS FAILURE: ${r.stderr}`);
      assert.deepEqual(JSON.parse(r.stdout), { pinned: `https://${TEST_REF}.supabase.co/functions/v1`, same: true, other: false });
    } finally { removePlane(); }
  });

  /* A MAC LINKED BEFORE 2026-10-24 (verifier, 2026-10-25). No link recorded
   * `office_url` then, so its cloud.json names the plane alone, and a Supabase
   * plane with no known office is not assumed to be the hosted one. What tells
   * the upgraded worker its office is the download's plane.json naming the
   * office beside the plane (sessiontwin bin/bundle-worker.js writes both). The
   * CONTROL is the same Mac with a plane.json that names no office: it refuses
   * by name, which is what every such Mac did before the builder wrote it. */
  function legacyHostedMac(name) {
    const home = join(T, name);
    mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
      workspace_id: "ws-legacy", api_base: `https://${TEST_REF}.supabase.co/functions/v1`, credential_store: "file",
      linked_at: "2026-09-01T00:00:00.000Z", token_expires_at: new Date(Date.now() + 20 * 864e5).toISOString(),
    })}\n`, { mode: 0o600 });
    writeFileSync(join(home, ".morning", "cli.token.ws-legacy"), `${FAKE_CLI}\n`, { mode: 0o600 });
    return home;
  }
  function upgradeOn(home) {
    const r = spawnSync(process.execPath, [join(pkgDir, "bin", "morning.js"), "upgrade"],
      { cwd: home, env: { ...cleanEnv(home), MORNING_CLOUD_TIMEOUT_MS: "1" }, encoding: "utf8", timeout: 60_000 });
    const out = `${r.stdout || ""}${r.stderr || ""}`;
    assert.equal(r.signal, null, `HARNESS FAILURE: upgrade was killed:\n${out}`);
    assert.equal(typeof r.status, "number", `HARNESS FAILURE: no exit status:\n${out}`);
    assert.doesNotMatch(out, /SyntaxError|ERR_MODULE_NOT_FOUND/, `HARNESS FAILURE:\n${out}`);
    return { status: r.status, out };
  }

  it("a Mac linked before offices were recorded keeps its hosted billing page when the download names the office", () => {
    writePlane({ api_base: `https://${TEST_REF}.supabase.co/functions/v1`, office_url: "https://sessiontwin.ai" });
    try {
      const r = upgradeOn(legacyHostedMac("legacy-with-office"));
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /Open billing: https:\/\/sessiontwin\.ai\/settings/, r.out);
    } finally { removePlane(); }
  });

  it("CONTROL: the same Mac with a plane.json that names no office refuses by name, naming the fix", () => {
    writePlane({ api_base: `https://${TEST_REF}.supabase.co/functions/v1` });
    try {
      const r = upgradeOn(legacyHostedMac("legacy-no-office"));
      assert.notEqual(r.status, 0, r.out);
      assert.match(r.out, /no office is known/, r.out);
      assert.match(r.out, /MORNING_OFFICE_URL/, r.out);
    } finally { removePlane(); }
  });
});
