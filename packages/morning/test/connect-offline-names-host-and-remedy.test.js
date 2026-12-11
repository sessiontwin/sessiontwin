/**
 * `morning connect` OFFLINE NAMES THE HOST IT TRIED AND WHAT TO DO NEXT.
 *
 * `morning connect` is the second command a stranger runs. Measured on main
 * 2026-10-10 against a plane that is not listening, the whole answer was:
 *
 *     ✗ Not linked — fetch failed
 *
 * `fetch failed` is undici's message for every network refusal; the reason
 * (`ECONNREFUSED`, `ENOTFOUND`, a TLS code) is on `err.cause.code`, and
 * `lib/device-connect.js` threw it away. The user was told neither which address
 * this Mac tried nor what to do about it. And a plane that stopped answering
 * mid-poll was reported as "lost the plane" — this repository's word for the
 * server, not theirs.
 *
 * The failure here is real, not mocked at the CLI: a port this test opened and
 * closed, so Node's own fetch throws the exact shape a stranger's offline Mac
 * gets — `TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })`. The
 * harness asserts that shape before it trusts the CLI's answer.
 *
 * `morning doctor` is named as a next step ONLY where it is true. Doctor probes
 * the plane only with a credential (lib/cloud.js `probeCloud` → "not probed —
 * this machine is not linked"), so on a never-linked Mac pointing them at doctor
 * would send them to a row that says nothing about the network. The last test
 * runs doctor and reads the row the hint promises.
 *
 * NOT MEASURED HERE: DNS failure, a proxy, a VPN, TLS — only connection refused.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { connectWithDeviceCode } from "../lib/device-connect.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING_BIN = join(HERE, "..", "bin", "morning.js");
const TOKEN = `stwin_${"ab".repeat(24)}`;
const DEVICE_CODE = `stpair_${"cd".repeat(24)}`;
const WS = "0a0a0a0a-1111-2222-3333-444444444444";

const dirs = [];
function tempDir() {
  const d = mkdtempSync(join(tmpdir(), "morning-connect-offline-"));
  dirs.push(d);
  return d;
}
after(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function refused() {
  return new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
}

function jsonRes(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** A loopback port that was just open and is now closed: connection refused. */
function closedPort() {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** A plane that starts a pairing and approves it on the first poll. */
function approvingPlane() {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { /* keep {} */ }
    const send = (status, obj) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (req.url.endsWith("/workspace") && body.action === "device_code_start") {
      return send(200, {
        ok: true, device_code: DEVICE_CODE, user_code: "BCDF-GHJK",
        verification_uri: "https://sessiontwin.example/settings", expires_in: 600, interval: 1,
        machine_label: body.machine_label,
      });
    }
    if (req.url.endsWith("/workspace") && body.action === "device_code_poll") {
      return send(200, { ok: true, token: TOKEN, workspace_id: WS });
    }
    if (req.url.endsWith("/report")) return send(200, { ok: true, plan: "free" });
    return send(404, { error: "no such door" });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        port,
        api: `http://127.0.0.1:${port}/functions/v1`,
        close: () => new Promise((r) => {
          server.closeAllConnections?.();
          server.close(() => r());
        }),
      });
    });
  });
}

/* A fake `claude`, first on PATH: doctor's executor probe runs `claude auth
 * status`, and the real CLI reads the login keychain whatever HOME says. */
let fakeClaudeDir = null;
function fakeClaudePath() {
  if (!fakeClaudeDir) {
    fakeClaudeDir = tempDir();
    writeFileSync(join(fakeClaudeDir, "claude"), `#!/bin/sh
[ "$1" = "--version" ] && { echo "0.0.0 (fake claude)"; exit 0; }
[ "$1" = "auth" ] && { echo '{"loggedIn":false}'; exit 1; }
exit 1
`, { mode: 0o755 });
  }
  return `${fakeClaudeDir}:${process.env.PATH}`;
}

function morning(args, homeDir) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      PATH: fakeClaudePath(),
      HOME: homeDir,
      MORNING_HOME: join(homeDir, ".morning"),
      MORNING_CREDENTIAL_STORE: "file",
      NO_COLOR: "1",
    };
    delete env.MORNING_API_BASE;
    delete env.MORNING_DOCTOR_NO_NETWORK;
    const child = spawn(process.execPath, [MORNING_BIN, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const kill = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("close", (code) => { clearTimeout(kill); resolve({ code, out }); });
  });
}

// "Mac" only on darwin (E5): the remedy names the platform this runs on.
const NOUN = process.platform === "darwin" ? "Mac" : "machine";
const REMEDY = new RegExp(`check this ${NOUN}'s network, VPN or proxy, then run \`morning connect\` again`);
const DOCTOR_HINT = /morning doctor/;

describe("connectWithDeviceCode keeps the network's own reason", () => {
  it("a refused start is reason 'network', with the host and the code", async () => {
    const saved = [];
    const r = await connectWithDeviceCode({
      apiBase: "https://abc.example.co/functions/v1",
      fetchImpl: async () => { throw refused(); },
      sleep: async () => {},
      openBrowser: () => false,
      save: (c) => saved.push(c),
      log: () => {},
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "network", `reason=${r.reason} ('${r.error}')`);
    assert.equal(r.code, "ECONNREFUSED");
    assert.equal(r.host, "abc.example.co");
    assert.match(r.error, /SessionTwin at abc\.example\.co/);
    assert.match(r.error, /ECONNREFUSED/);
    assert.notEqual(r.error.trim(), "fetch failed");
    assert.equal(saved.length, 0);
  });

  it("a plane that stops answering mid-poll is 'lost contact with SessionTwin', never 'lost the plane'", async () => {
    let t = 1_000_000;
    let polls = 0;
    const r = await connectWithDeviceCode({
      apiBase: "https://abc.example.co/functions/v1",
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        if (body.action === "device_code_start") {
          return jsonRes(200, {
            ok: true, device_code: "dc", user_code: "BCDF-GHJK",
            verification_uri: "https://x/connect", expires_in: 600, interval: 5,
          });
        }
        polls += 1;
        throw refused();
      },
      sleep: async (ms) => { t += ms; },
      now: () => t,
      openBrowser: () => false,
      save: () => { throw new Error("nothing may be stored"); },
      log: () => {},
      maxConsecutiveNetworkErrors: 3,
    });
    assert.equal(polls, 3, "HARNESS: exactly the configured number of failed polls");
    assert.equal(r.reason, "network", `reason=${r.reason} ('${r.error}')`);
    assert.equal(r.code, "ECONNREFUSED");
    assert.equal(r.host, "abc.example.co");
    assert.match(r.error, /lost contact with SessionTwin at abc\.example\.co/);
    assert.match(r.error, /ECONNREFUSED/);
    assert.doesNotMatch(r.error, /lost the plane/);
  });
});

describe("`morning connect` with no network, the command", () => {
  it("names the host it tried and the next step — not a bare 'fetch failed'", async () => {
    const port = await closedPort();
    const api = `http://127.0.0.1:${port}/functions/v1`;
    // HARNESS: this is the exact throw the task is about, from Node's own fetch.
    const e = await fetch(`${api}/workspace`, { method: "POST" }).then(() => null, (x) => x);
    assert.ok(e, "HARNESS: the closed port answered — cannot measure an offline connect");
    assert.equal(e.message, "fetch failed");
    assert.equal(e.cause?.code, "ECONNREFUSED");

    const r = await morning(["connect", "--no-tty", "--no-browser", "--api", api], tempDir());
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /Not linked/, r.out);
    assert.match(r.out, new RegExp(`127\\.0\\.0\\.1:${port}`), `the host is not named:\n${r.out}`);
    assert.match(r.out, /ECONNREFUSED/, r.out);
    assert.match(r.out, REMEDY, `no next step:\n${r.out}`);
    assert.doesNotMatch(r.out, /Not linked — fetch failed\s*$/m, r.out);
    // Never linked: doctor would print "not probed — this machine is not
    // linked", so naming it as the reachability check would be false here.
    assert.doesNotMatch(r.out, DOCTOR_HINT, `doctor cannot probe an unlinked Mac:\n${r.out}`);
  });

  it("on a linked Mac it names `morning doctor`, and doctor's reachability row does name that host", async () => {
    const homeDir = tempDir();
    const plane = await approvingPlane();
    let first;
    try {
      first = await morning(["connect", "--no-tty", "--no-browser", "--api", plane.api], homeDir);
    } finally {
      await plane.close();
    }
    assert.equal(first.code, 0, `HARNESS: the first connect did not link:\n${first.out}`);

    const r = await morning(["connect", "--no-tty", "--no-browser", "--api", plane.api], homeDir);
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`127\\.0\\.0\\.1:${plane.port}`), r.out);
    assert.match(r.out, REMEDY, r.out);
    assert.match(r.out, DOCTOR_HINT, r.out);
    assert.match(r.out, new RegExp(`this ${NOUN}'s link to workspace ${WS} is unchanged`), r.out);
    assert.match(r.out, new RegExp(`with this ${NOUN}'s link and says whether it can reach it`), r.out);
    assert.doesNotMatch(r.out, /Not linked/, `the Mac is still linked:\n${r.out}`);

    // Both are claims; read the rows they point at.
    const d = await morning(["doctor"], homeDir);
    assert.match(d.out, new RegExp(`Cloud link — workspace ${WS}`), d.out);
    assert.match(d.out, new RegExp(`Cloud reachability[^\\n]*CANNOT REACH THE CLOUD[^\\n]*127\\.0\\.0\\.1:${plane.port}`), d.out);
  });
});
