/**
 * A LINUX MACHINE IS NOT CALLED A MAC.
 *
 * PRODUCTION-READINESS-2026-10-28 (2026-10-29, COS-E2E), defect E5: on the
 * Linux self-host stack `morning connect` printed
 *
 *     Connect this Mac to your company
 *     This Mac is asking as "Mac-QZTB".
 *
 * and the approval page listed a "Mac-QZTB" in Settings. The worker runs on
 * Linux (systemd units, `watch install --systemd`); the owner approving a
 * code is told a Mac is asking, which is not true and is the kind of mismatch
 * an approval page exists to let their notice.
 *
 * Now the word is the platform's: "Mac" only on darwin, "machine" elsewhere;
 * the default label is Mac-XXXX on darwin, Linux-XXXX on linux,
 * Windows-XXXX on win32, Machine-XXXX otherwise. Still never the hostname.
 *
 * Two layers (rule 6): the pairing loop with the platform given, and the CLI,
 * which passes nothing and must take this machine's own platform.
 *
 * THE OBSERVABLE: the banner line and the `machine_label` the start request
 * carries. Broken on Linux: "Connect this Mac", "Mac-XXXX". Fixed:
 * "Connect this machine", "Linux-XXXX". On a Mac both runs read the same
 * (the CLI case cannot tell broken from fixed there; the loop case can).
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { connectWithDeviceCode, defaultMachineLabel } from "../lib/device-connect.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "morning.js");
const PLANE_KEYS = ["MORNING_SUPABASE_REF", "MORNING_API_BASE", "SESSIONTWIN_API_BASE", "MORNING_OFFICE_URL",
  "MORNING_HOSTED", "SESSIONTWIN_WORKER_TOKEN", "MORNING_HOME", "MORNING_CREDENTIAL_STORE"];
// A fake CLI credential; the name keeps the public tree's secret-shape scan quiet.
const FAKE_CLI = "stwin_test_token_value_padding_1234567890";
const SUFFIX = "[BCDFGHJKLMNPQRSTVWXZ]{4}";
const PREFIX = { darwin: "Mac", linux: "Linux", win32: "Windows" };
const NOUN = { darwin: "Mac" };

let T;
let server;
let api;
const starts = [];

before(async () => {
  T = mkdtempSync(join(tmpdir(), "morning-not-a-mac-"));
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* {} */ }
      const json = (s, o) => { res.writeHead(s, { "content-type": "application/json", Connection: "close" }); res.end(JSON.stringify(o)); };
      if (body.action === "device_code_start") {
        starts.push(body);
        return json(200, { device_code: "dc-1", user_code: "BCDF-GHJK", interval: 1, expires_in: 60 });
      }
      if (body.action === "device_code_poll") return json(200, { token: FAKE_CLI, workspace_id: "ws-linux" });
      return json(200, { ok: true, plan: "free" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${server.address().port}/functions/v1`;
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((r) => (server ? server.close(() => r()) : r()));
  if (T) rmSync(T, { recursive: true, force: true });
});

async function pairOn(platform) {
  const lines = [];
  const before = starts.length;
  let t = 1_000_000;
  const r = await connectWithDeviceCode({
    apiBase: api, platform,
    now: () => t, sleep: async (ms) => { t += ms; },
    log: (l) => lines.push(l), openBrowser: () => false, save: () => {},
  });
  assert.equal(r.ok, true, `HARNESS FAILURE: the pairing did not complete: ${JSON.stringify(r)}`);
  assert.equal(starts.length, before + 1, "HARNESS FAILURE: no start request reached the plane");
  return { text: lines.join("\n"), label: starts.at(-1).machine_label };
}

describe("a Linux machine is not called a Mac", () => {
  it("the default label names the platform, Mac only on darwin", () => {
    assert.equal(defaultMachineLabel({ pick: () => 0, platform: "darwin" }), "Mac-BBBB");
    assert.equal(defaultMachineLabel({ pick: () => 0, platform: "linux" }), "Linux-BBBB");
    assert.equal(defaultMachineLabel({ pick: () => 0, platform: "win32" }), "Windows-BBBB");
    assert.equal(defaultMachineLabel({ pick: () => 0, platform: "freebsd" }), "Machine-BBBB");
  });

  it("on linux the pairing says 'this machine' and asks as Linux-XXXX", async () => {
    const { text, label } = await pairOn("linux");
    assert.match(text, /Connect this machine to your company/, text);
    assert.doesNotMatch(text, /\bMac\b/, `a Linux pairing printed "Mac":\n${text}`);
    assert.match(label, new RegExp(`^Linux-${SUFFIX}$`));
    assert.ok(text.includes(`"${label}"`), "the printed label is not the one the plane was sent");
  });

  it("CONTROL: on darwin it is still a Mac", async () => {
    const { text, label } = await pairOn("darwin");
    assert.match(text, /Connect this Mac to your company/, text);
    assert.match(text, /This Mac is asking as/, text);
    assert.match(label, new RegExp(`^Mac-${SUFFIX}$`));
  });

  it("the CLI names THIS machine's platform: `morning connect` banner and label", async () => {
    const home = join(T, "cli");
    mkdirSync(home);
    const env = { ...process.env };
    for (const k of PLANE_KEYS) delete env[k];
    const before = starts.length;
    const r = await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, "connect", "--no-tty", "--no-browser", "--api", api], {
        cwd: home, stdio: ["ignore", "pipe", "pipe"],
        env: { ...env, HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1" },
      });
      let out = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { out += d; });
      const timer = setTimeout(() => child.kill("SIGKILL"), 60_000); // our own child, by handle (rule 8)
      child.on("exit", (code, signal) => { clearTimeout(timer); resolve({ code, signal, out }); });
    });
    assert.equal(r.signal, null, `HARNESS FAILURE: morning connect was killed (${r.signal}):\n${r.out}`);
    assert.equal(r.code, 0, r.out);
    assert.equal(starts.length, before + 1, `HARNESS FAILURE: the CLI never reached the plane:\n${r.out}`);
    const noun = NOUN[process.platform] || "machine";
    assert.match(r.out, new RegExp(`Connect this ${noun} to your company`), r.out);
    assert.match(starts.at(-1).machine_label, new RegExp(`^${PREFIX[process.platform] || "Machine"}-${SUFFIX}$`));
    if (process.platform !== "darwin") assert.doesNotMatch(r.out, /\bthis Mac\b|This Mac/, r.out);
  });
});
