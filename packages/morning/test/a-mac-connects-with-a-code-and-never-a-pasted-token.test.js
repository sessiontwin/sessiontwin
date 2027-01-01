/**
 * `morning connect` — A MAC CONNECTS WITH A CODE THE USER APPROVES, NEVER A PASTED TOKEN.
 *
 * PLAN-TO-100 A2. Until this suite the terminal path was `morning link --token
 * stwin_… --workspace <id>`, and its usage line sent them to a Settings button
 * the Supabase plane deliberately does not render — the only token-free path
 * was the browser↔127.0.0.1 companion.
 *
 * These tests drive `lib/device-connect.js` and the real CLI against a fake
 * plane on 127.0.0.1 that speaks the same five answers the real
 * `device_code_poll` gives (sessiontwin/supabase/functions/workspace/index.ts;
 * graded there by supabase/test/a-mac-is-connected-by-a-code-the-user-approves.test.mjs).
 * The fake is a stand-in for the wire contract, not for the plane's guards —
 * owner-only approval, single use and expiry are the plane's, and are graded
 * against the real handler on that side.
 *
 * NOT MEASURED HERE: a real browser, a real Keychain (the file store is
 * forced), and the live plane.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { connectWithDeviceCode, defaultMachineLabel, explicitMachineLabel } from "../lib/device-connect.js";
import { cloudConfigPath, loadCloudConfig, isLinked } from "../lib/cloud.js";
import { fileSecretPath } from "../lib/credential-store.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING_BIN = join(HERE, "..", "bin", "morning.js");
const TOKEN = `stwin_${"ab".repeat(24)}`;
const DEVICE_CODE = `stpair_${"cd".repeat(24)}`;
const WS = "0a0a0a0a-1111-2222-3333-444444444444";

/**
 * A plane that answers `script` in order, one entry per poll. Every request is
 * recorded. An entry is {status, body}; after the script runs out it answers
 * 410 device_code_used, which is what the real plane says to a replay.
 */
function fakePlane(script, { interval = 1, expiresIn = 600, startStatus = 200 } = {}) {
  const requests = [];
  let polls = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { /* keep {} */ }
    requests.push({ url: req.url, body });
    const send = (status, obj) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (req.url.endsWith("/workspace") && body.action === "device_code_start") {
      if (startStatus !== 200) return send(startStatus, { error: "device pairing could not start", reason: "device_code_start_failed" });
      return send(200, {
        ok: true,
        device_code: DEVICE_CODE,
        user_code: "BCDF-GHJK",
        verification_uri: "https://sessiontwin.example/settings",
        verification_uri_complete: "https://sessiontwin.example/settings?pair=BCDF-GHJK",
        expires_in: expiresIn,
        interval,
        machine_label: body.machine_label,
      });
    }
    if (req.url.endsWith("/workspace") && body.action === "device_code_poll") {
      if (body.device_code !== DEVICE_CODE) return send(404, { error: "unknown device code", reason: "device_code_unknown" });
      const step = script[polls++];
      if (!step) return send(410, { error: "this pairing was already used", reason: "device_code_used" });
      return send(step.status, step.body);
    }
    if (req.url.endsWith("/report") && body.action === "status") {
      return send(200, { ok: true, plan: "free" });
    }
    return send(404, { error: "no such door" });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        api: `http://127.0.0.1:${port}/functions/v1`,
        requests,
        polls: () => polls,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

const PENDING = { status: 400, body: { error: "authorization_pending", reason: "authorization_pending", interval: 1 } };
const SLOW = { status: 400, body: { error: "slow_down", reason: "slow_down", interval: 7 } };
const APPROVED = { status: 200, body: { ok: true, token: TOKEN, workspace_id: WS, hint: "shown once" } };
const DENIED = { status: 403, body: { error: "access_denied", reason: "access_denied" } };
const EXPIRED = { status: 410, body: { error: "expired_token", reason: "expired_token" } };

const dirs = [];
function home() {
  const d = mkdtempSync(join(tmpdir(), "morning-connect-home-"));
  dirs.push(d);
  return d;
}

let prevHome;
let prevStore;
before(() => {
  prevHome = process.env.HOME;
  prevStore = process.env.MORNING_CREDENTIAL_STORE;
  process.env.MORNING_CREDENTIAL_STORE = "file";
});
after(() => {
  process.env.HOME = prevHome;
  if (prevStore === undefined) delete process.env.MORNING_CREDENTIAL_STORE;
  else process.env.MORNING_CREDENTIAL_STORE = prevStore;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The loop with no real waiting: the clock advances by whatever it sleeps. */
function harness(plane) {
  let t = 1_000_000;
  const slept = [];
  const lines = [];
  const opened = [];
  return {
    slept,
    lines,
    opened,
    run: () => connectWithDeviceCode({
      apiBase: plane.api,
      machineLabel: "Maya's MacBook",
      now: () => t,
      sleep: async (ms) => { slept.push(ms); t += ms; },
      log: (l) => lines.push(l),
      openBrowser: (url) => { opened.push(url); return true; },
    }),
  };
}

describe("the happy path", () => {
  it("prints the address and code, waits while pending, and stores the credential where `morning link` does", async () => {
    process.env.HOME = home();
    const plane = await fakePlane([PENDING, PENDING, APPROVED]);
    try {
      const h = harness(plane);
      const r = await h.run();
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.workspace_id, WS);
      assert.equal(r.token_prefix, `${TOKEN.slice(0, 12)}…`);
      assert.equal(plane.polls(), 3, "it stopped polling before the plane said yes, or polled after");

      const said = h.lines.join("\n");
      assert.match(said, /https:\/\/sessiontwin\.example\/settings\?pair=BCDF-GHJK/);
      assert.match(said, /BCDF-GHJK/);
      assert.match(said, /signed in as your company's owner/);
      assert.deepEqual(h.opened, ["https://sessiontwin.example/settings?pair=BCDF-GHJK"]);

      // The same store `morning link` writes: cloud.json holds metadata, the
      // secret lives in the 0600 file (Keychain on macOS; forced to file here).
      const meta = JSON.parse(readFileSync(cloudConfigPath(), "utf8"));
      assert.equal(meta.workspace_id, WS);
      assert.equal(meta.api_base, plane.api);
      assert.equal(meta.linked_via, "device_code");
      assert.equal(meta.token, undefined, "the raw token was written into cloud.json");
      const secret = fileSecretPath(WS);
      assert.equal(readFileSync(secret, "utf8").trim(), TOKEN);
      assert.equal(statSync(secret).mode & 0o777, 0o600);
      assert.equal(isLinked(), true);
      assert.equal(loadCloudConfig().token, TOKEN);
    } finally {
      await plane.close();
    }
  });

  it("the machine names itself, and asks with no credential at all", async () => {
    process.env.HOME = home();
    const plane = await fakePlane([APPROVED]);
    try {
      await harness(plane).run();
      const start = plane.requests.find((q) => q.body.action === "device_code_start");
      assert.equal(start.body.machine_label, "Maya's MacBook");
      assert.equal(Object.keys(start.body).sort().join(","), "action,machine_label",
        "start sent something other than its name — it has no credential to send");
      // The default is Mac-XXXX from the pick it is given — no argument
      // reaches it from the machine (the hostname test is below).
      assert.equal(defaultMachineLabel({ pick: () => 0, platform: "darwin" }), "Mac-BBBB");
      assert.match(defaultMachineLabel(), HERE_LABEL);
    } finally {
      await plane.close();
    }
  });

  it("never prints the token or the device code", async () => {
    process.env.HOME = home();
    const plane = await fakePlane([PENDING, APPROVED]);
    try {
      const h = harness(plane);
      await h.run();
      const said = h.lines.join("\n");
      assert.equal(said.includes(TOKEN), false, "the credential was printed");
      assert.equal(said.includes(DEVICE_CODE), false, "the device code — the pairing secret — was printed");
    } finally {
      await plane.close();
    }
  });
});

/* ── the label is not their name ───────────────────────────────────────────
 * A Mac's hostname is usually its owner's name, and the start request is
 * stored on the plane before anyone approves anything. Every test here stubs
 * os.hostname() to a name-bearing value and asserts it never leaves.
 */
const NAMED_HOST = "Jordans-MacBook-Pro";
const nameIn = (body) => /jordan/i.test(JSON.stringify(body));
/* The default label names THIS machine's platform (E5, 2026-10-29): Mac-XXXX
 * on darwin, Linux-XXXX on linux — test/a-linux-machine-is-not-called-a-mac.test.js. */
const HERE_LABEL = new RegExp(`^${({ darwin: "Mac", linux: "Linux", win32: "Windows" })[process.platform] || "Machine"}-[BCDFGHJKLMNPQRSTVWXZ]{4}$`);

describe("the default label never carries the hostname", () => {
  let realHostname;
  before(() => {
    realHostname = os.hostname;
    os.hostname = () => `${NAMED_HOST}.local`;
    syncBuiltinESMExports();
  });
  after(() => {
    os.hostname = realHostname;
    syncBuiltinESMExports();
  });

  it("with no label given, the start request says <platform>-XXXX and nothing of the hostname", async () => {
    assert.equal((await import("node:os")).hostname(), `${NAMED_HOST}.local`, "the stub did not take");
    process.env.HOME = home();
    const plane = await fakePlane([APPROVED]);
    const lines = [];
    try {
      let t = 1_000_000;
      const r = await connectWithDeviceCode({
        apiBase: plane.api,
        now: () => t,
        sleep: async (ms) => { t += ms; },
        log: (l) => lines.push(l),
        openBrowser: () => false,
      });
      assert.equal(r.ok, true, JSON.stringify(r));
      const start = plane.requests.find((q) => q.body.action === "device_code_start");
      assert.match(start.body.machine_label, HERE_LABEL);
      for (const q of plane.requests) {
        assert.equal(nameIn(q.body), false, `the hostname was sent: ${JSON.stringify(q.body)}`);
      }
      // The user can still match the page to the terminal: the same label is printed.
      assert.ok(lines.join("\n").includes(`"${start.body.machine_label}"`));
    } finally {
      await plane.close();
    }
  });

  it("an explicit label is theirs to choose, cleaned and capped at the plane's 64", () => {
    assert.equal(explicitMachineLabel("Studio Mac"), "Studio Mac");
    assert.equal(explicitMachineLabel("a\u0000b\u001bc"), "abc");
    assert.equal(explicitMachineLabel("x".repeat(200)).length, 64);
    const fallback = explicitMachineLabel("  ");
    assert.match(fallback, HERE_LABEL);
    assert.equal(nameIn(fallback), false);
  });
});

describe("pending, slow_down: the interval is the plane's", () => {
  it("waits the plane's interval, and waits longer when told to slow down", async () => {
    process.env.HOME = home();
    const plane = await fakePlane([PENDING, SLOW, APPROVED], { interval: 2 });
    try {
      const h = harness(plane);
      const r = await h.run();
      assert.equal(r.ok, true);
      // 2 s before the first poll; pending answers interval 1; slow_down answers 7.
      assert.deepEqual(h.slept, [2000, 1000, 7000]);
    } finally {
      await plane.close();
    }
  });
});

describe("every answer that is not a yes stores nothing", () => {
  const nothingStored = () => {
    assert.equal(existsSync(cloudConfigPath()), false, "cloud.json was written");
    assert.equal(existsSync(fileSecretPath(WS)), false, "a credential file was written");
    assert.equal(isLinked(), false);
  };

  it("denied", async () => {
    process.env.HOME = home();
    const plane = await fakePlane([PENDING, DENIED, APPROVED]);
    try {
      const r = await harness(plane).run();
      assert.equal(r.ok, false);
      assert.equal(r.reason, "denied");
      assert.equal(plane.polls(), 2, "it kept polling after the user said no");
      nothingStored();
    } finally {
      await plane.close();
    }
  });

  it("expired, as the plane says it", async () => {
    process.env.HOME = home();
    const plane = await fakePlane([PENDING, EXPIRED]);
    try {
      const r = await harness(plane).run();
      assert.equal(r.reason, "expired");
      nothingStored();
    } finally {
      await plane.close();
    }
  });

  it("expired by this Mac's own clock, when the plane never answers yes", async () => {
    process.env.HOME = home();
    const pending5 = { status: 400, body: { ...PENDING.body, interval: 5 } };
    const plane = await fakePlane(Array.from({ length: 50 }, () => pending5), { interval: 5, expiresIn: 20 });
    try {
      const r = await harness(plane).run();
      assert.equal(r.reason, "expired");
      assert.ok(plane.polls() <= 4, `polled ${plane.polls()} times inside a 20 s code`);
      nothingStored();
    } finally {
      await plane.close();
    }
  });

  it("a code already used (the replay answer) is not a yes", async () => {
    process.env.HOME = home();
    const plane = await fakePlane([]); // first poll answers 410 device_code_used
    try {
      const r = await harness(plane).run();
      assert.equal(r.ok, false);
      nothingStored();
    } finally {
      await plane.close();
    }
  });

  it("a 200 with no usable credential is not a yes", async () => {
    process.env.HOME = home();
    const plane = await fakePlane([{ status: 200, body: { ok: true, workspace_id: WS, token: "not-a-cli-token" } }]);
    try {
      const r = await harness(plane).run();
      assert.equal(r.reason, "no_credential_in_answer");
      nothingStored();
    } finally {
      await plane.close();
    }
  });

  it("a refused start is reported and never polled", async () => {
    process.env.HOME = home();
    const plane = await fakePlane([APPROVED], { startStatus: 503 });
    try {
      const r = await harness(plane).run();
      assert.equal(r.reason, "start_failed");
      assert.equal(plane.polls(), 0);
      nothingStored();
    } finally {
      await plane.close();
    }
  });
});

/* ── the real CLI, end to end ─────────────────────────────────────────── */

/* A fake `claude`, first on PATH. `doctor`'s executor-start probe runs `claude
 * auth status`, and the real CLI reads the founder's own Claude credential out of
 * the login keychain whatever HOME says — loop round 4 measured this file doing
 * it. Signed out, the way a fresh machine is. */
let fakeClaudeDir = null;
function fakeClaudePath() {
  if (!fakeClaudeDir) {
    fakeClaudeDir = home();
    writeFileSync(join(fakeClaudeDir, "claude"), `#!/bin/sh
[ "$1" = "--version" ] && { echo "0.0.0 (fake claude)"; exit 0; }
[ "$1" = "auth" ] && { echo '{"loggedIn":false}'; exit 1; }
exit 1
`, { mode: 0o755 });
  }
  return `${fakeClaudeDir}:${process.env.PATH}`;
}

function morning(args, { homeDir, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MORNING_BIN, ...args], {
      env: { ...process.env, PATH: fakeClaudePath(), HOME: homeDir, MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const kill = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("close", (code) => { clearTimeout(kill); resolve({ code, out }); });
  });
}

describe("`morning connect`, the command", () => {
  it("links the machine with no token typed, and `morning doctor` then shows the link", async () => {
    const homeDir = home();
    const plane = await fakePlane([PENDING, APPROVED], { interval: 1 });
    try {
      const r = await morning(["connect", "--no-tty", "--no-browser", "--api", plane.api], { homeDir });
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /BCDF-GHJK/);
      assert.match(r.out, new RegExp(`Linked to workspace ${WS}`));
      assert.equal(r.out.includes(TOKEN), false, "the CLI printed the credential");

      const d = await morning(["doctor"], { homeDir });
      assert.match(d.out, new RegExp(`✓ Cloud link — workspace ${WS}`), d.out);
      assert.match(d.out, /✓ [^\n]*127\.0\.0\.1/, `doctor did not reach the plane it was linked to:\n${d.out}`);
    } finally {
      await plane.close();
    }
  });

  it("the command sends no hostname by default, and sends --label when the user gives one", async () => {
    const homeDir = home();
    // Preload that makes os.hostname() answer their name inside the CLI process.
    const stub = join(homeDir, "hostname-stub.mjs");
    writeFileSync(stub, `import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
os.hostname = () => ${JSON.stringify(`${NAMED_HOST}.local`)};
syncBuiltinESMExports();
`);
    const env = { NODE_OPTIONS: `--import ${pathToFileURL(stub).href}` };

    const plane = await fakePlane([APPROVED], { interval: 1 });
    try {
      const r = await morning(["connect", "--no-tty", "--no-browser", "--api", plane.api], { homeDir, env });
      assert.equal(r.code, 0, r.out);
      const start = plane.requests.find((q) => q.body.action === "device_code_start");
      assert.match(start.body.machine_label, HERE_LABEL);
      for (const q of plane.requests) {
        assert.equal(nameIn(q.body), false, `the CLI sent the hostname: ${JSON.stringify(q.body)}`);
      }
      assert.equal(/jordan/i.test(r.out), false, "the CLI printed the hostname as this Mac's name");
    } finally {
      await plane.close();
    }

    const plane2 = await fakePlane([APPROVED], { interval: 1 });
    try {
      const r = await morning(["connect", "--no-tty", "--no-browser", "--api", plane2.api, "--label", "Studio Mac"], { homeDir: home(), env });
      assert.equal(r.code, 0, r.out);
      const start = plane2.requests.find((q) => q.body.action === "device_code_start");
      assert.equal(start.body.machine_label, "Studio Mac");
    } finally {
      await plane2.close();
    }
  });

  it("without a terminal and without --no-tty it prints the code to the redirected output, warns that it is there, and links (#32)", async () => {
    const homeDir = home();
    const plane = await fakePlane([PENDING, APPROVED], { interval: 1 });
    try {
      // The child's stdout is a pipe, so there is no terminal — and no
      // --no-tty is passed. Before #32 this refused before asking the plane
      // for anything; now the pairing runs, because scripts, CI and
      // redirected output are real ways to connect a worker.
      const r = await morning(["connect", "--no-browser", "--api", plane.api], { homeDir });
      assert.equal(r.code, 0, r.out);
      assert.ok(plane.requests.length > 0, "no pairing was opened");
      assert.match(r.out, /BCDF-GHJK/, "the code was not printed to the redirected output");
      assert.match(r.out, /https:\/\/sessiontwin\.example\/settings\?pair=BCDF-GHJK/, "the approval link was not printed");
      assert.match(r.out, /No terminal: the code and the link above are written to redirected output/,
        "no warning that the code now sits in redirected output");
      assert.match(r.out, /No credential is printed/, "the warning did not say the credential itself is never printed");
      assert.match(r.out, new RegExp(`Linked to workspace ${WS}`));
      assert.equal(r.out.includes(TOKEN), false, "the CLI printed the credential");
      assert.equal(r.out.includes(DEVICE_CODE), false, "the CLI printed the device code");
    } finally {
      await plane.close();
    }
  });

  it("the redirected-output warning is the loop's, only when it is told the output is redirected", async () => {
    process.env.HOME = home();
    const plane = await fakePlane([APPROVED]);
    try {
      let t = 1_000_000;
      const lines = [];
      const r = await connectWithDeviceCode({
        apiBase: plane.api,
        machineLabel: "Maya's MacBook",
        now: () => t,
        sleep: async (ms) => { t += ms; },
        log: (l) => lines.push(l),
        openBrowser: () => false,
        redirectedOutput: true,
      });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.match(lines.join("\n"), /No terminal: the code and the link above are written to redirected output/);

      const plane2 = await fakePlane([APPROVED]);
      try {
        const lines2 = [];
        const r2 = await connectWithDeviceCode({
          apiBase: plane2.api,
          machineLabel: "Maya's MacBook",
          now: () => t,
          sleep: async (ms) => { t += ms; },
          log: (l) => lines2.push(l),
          openBrowser: () => false,
        });
        assert.equal(r2.ok, true, JSON.stringify(r2));
        assert.doesNotMatch(lines2.join("\n"), /redirected output/,
          "an interactive run was warned about redirected output it does not have");
      } finally {
        await plane2.close();
      }
    } finally {
      await plane.close();
    }
  });

  it("will not send a pairing to a plane that is not SessionTwin's", async () => {
    const homeDir = home();
    const r = await morning(["connect", "--no-tty", "--api", "https://evil.example/functions/v1"], { homeDir });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /not a SessionTwin plane/);
  });

  it("is in the help, and the unlinked hints name it", async () => {
    const homeDir = home();
    const h = await morning(["help"], { homeDir });
    // "Mac" only on darwin (E5): both lines name the platform this runs on.
    const noun = process.platform === "darwin" ? "Mac" : "machine";
    assert.match(h.out, new RegExp(`morning connect\\s+link this ${noun} to your company — no token to paste`));
    const l = await morning(["link"], { homeDir });
    assert.match(l.out, new RegExp(`morning connect links this ${noun} with a code you approve`));
    assert.doesNotMatch(l.out, /Create a token at https:\/\/sessiontwin\.ai\/settings/,
      "the usage line still sends them to a Settings button this plane does not render");
  });
});
