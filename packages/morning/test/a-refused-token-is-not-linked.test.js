/**
 * A REFUSED TOKEN IS NOT LINKED.
 *
 * `morning link --token … --workspace …` saved the config and printed
 *
 *     ✓ Linked to SessionTwin Mission Control
 *       …
 *       overnight runs will appear on the dashboard
 *
 * BEFORE it asked the plane anything. The plan refresh came after, and a 401
 * only added "☁ plan refresh failed: unknown CLI token (link kept)" on stderr;
 * the process exited 0, and the next `morning link` said "Already linked". A
 * stranger who pasted a mistyped token was told the user was linked and waited all
 * night for runs that could never arrive.
 *
 * Now the plane is asked first, and what is printed is what it answered:
 *
 *   · it accepted the token (2xx with a readable body) → "✓ Linked", exit 0;
 *   · it refused the CREDENTIAL (401, or a 403 the shared classifier
 *     `classifyCloudRefusal` reads as credential-shaped) → "✗ the plane refused
 *     this token: <error>", exit 1, no "✓ Linked", no "overnight runs", and the
 *     machine is not linked afterwards (the token is set aside in a quarantine
 *     slot through `revokeLocalCredential`, which `morning link
 *     --restore-quarantined` can undo if the plane was wrong);
 *   · nobody answered → "saved, not yet confirmed (plane unreachable)", exit 0 —
 *     the link is kept, because an unreachable plane said nothing about the token;
 *   · it answered something that is not about the credential (a 500) → saved,
 *     not yet confirmed, exit 0, and never "✓ Linked".
 *
 * NOTHING REAL IS CALLED. The plane is a loopback server in this process; HOME
 * and MORNING_HOME are temp directories; MORNING_CREDENTIAL_STORE=file; a fake
 * `security` and `launchctl` sit first on PATH and every arm asserts they were
 * never run.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "bin", "morning.js");
const TOKEN = "stwin_typo123456";
const WS = "ws_typo";

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

let FAKEBIN;
let LOG;
before(() => {
  FAKEBIN = tempDir("morning-refused-bin-");
  LOG = join(tempDir("morning-refused-log-"), "real-tools.log");
  for (const name of ["security", "launchctl"]) {
    writeFileSync(join(FAKEBIN, name),
      `#!/bin/sh\n[ "$1" = "--whoami" ] && { echo fake-${name}; exit 0; }\nprintf '${name} %s\\n' "$*" >> "${LOG}"\nexit 1\n`,
      { mode: 0o755 });
  }
});
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** A loopback plane that answers every request with one status and body. */
async function plane(status, body) {
  const seen = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, raw });
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return {
    api: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise((r) => server.close(r)),
  };
}

/** A port nothing listens on: bind one, then close it. */
async function deadApi() {
  const server = createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  return `http://127.0.0.1:${port}`;
}

function sandbox() {
  const home = tempDir("morning-refused-home-");
  const mhome = tempDir("morning-refused-mhome-");
  const env = {
    ...process.env,
    PATH: `${FAKEBIN}:${process.env.PATH}`,
    HOME: home,
    MORNING_HOME: mhome,
    MORNING_CREDENTIAL_STORE: "file",
    MORNING_CLOUD_TIMEOUT_MS: "5000",
    NODE_TEST_CONTEXT: "",
    NO_COLOR: "1",
  };
  delete env.MORNING_TOKEN_TTL_MS;
  for (const name of ["security", "launchctl"]) {
    const r = spawnSync(name, ["--whoami"], { env, encoding: "utf8", timeout: 5_000 });
    assert.equal(String(r.stdout || "").trim(), `fake-${name}`,
      `HARNESS — \`${name}\` on this PATH is not the fake; refusing to run anything that could reach the real one`);
  }
  return { home, mhome, env };
}

/** Async spawn: the loopback plane lives in this process and must keep answering. */
function morning(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, cwd: env.HOME });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, out: `${stdout}\n${stderr}` });
    });
  });
}

const link = (api, env, token = TOKEN, ws = WS) => morning(["link", "--token", token, "--workspace", ws, "--api", api], env);

function realToolsLog() {
  return existsSync(LOG) ? readFileSync(LOG, "utf8") : "";
}

describe("a refused token is not linked", () => {
  it("401 {error:'unknown CLI token'}: exit non-zero, no '✓ Linked', no 'overnight runs', and not linked afterwards", async () => {
    const { mhome, env } = sandbox();
    const p = await plane(401, { error: "unknown CLI token" });
    try {
      const r = await link(p.api, env);
      // The plane was really asked, with the token the user typed — otherwise this arm proves nothing.
      assert.ok(p.seen.length >= 1, `HARNESS — the loopback plane was never asked:\n${r.out}`);
      assert.equal(p.seen[0].auth, `Bearer ${TOKEN}`, "HARNESS — the plane was not asked about this token");

      assert.notEqual(r.status, 0, `a token the plane refused exited 0:\n${r.out}`);
      assert.doesNotMatch(r.stdout, /✓ Linked/, `a refused token printed '✓ Linked':\n${r.out}`);
      assert.doesNotMatch(r.out, /overnight runs/, `a refused token promised overnight runs:\n${r.out}`);
      assert.match(r.out, /✗ the plane refused this token: unknown CLI token/, `the refusal is not named:\n${r.out}`);

      // Not linked afterwards: `morning link` must not say "Already linked".
      const again = await morning(["link"], env);
      assert.doesNotMatch(again.out, /Already linked/, `after a refusal, \`morning link\` says Already linked:\n${again.out}`);

      // The decision, as files: the active slot no longer holds the refused token,
      // cloud.json records the revocation, and the token is kept in a quarantine
      // slot it names (restorable if the plane was wrong), never in cloud.json.
      assert.equal(existsSync(join(mhome, `cli.token.${WS}`)), false,
        "the refused token is still in the active credential slot");
      const meta = JSON.parse(readFileSync(join(mhome, "cloud.json"), "utf8"));
      assert.ok(meta.revoked_at, `cloud.json does not record the refusal: ${JSON.stringify(meta)}`);
      assert.equal(meta.token, undefined, "cloud.json holds the token");
      assert.ok(meta.revoked_token_account, `no quarantine slot named: ${JSON.stringify(meta)}`);
      assert.equal(readFileSync(join(mhome, `cli.token.${meta.revoked_token_account}`), "utf8").trim(), TOKEN,
        "the quarantine slot does not hold the refused token");
      assert.equal(realToolsLog(), "", "a real-tool fake was run");
    } finally {
      await p.close();
    }
  });

  it("200 {plan:'free'}: exit 0, '✓ Linked', overnight runs, plan Free", async () => {
    const { env } = sandbox();
    const p = await plane(200, { plan: "free" });
    try {
      const r = await link(p.api, env);
      assert.ok(p.seen.length >= 1, `HARNESS — the loopback plane was never asked:\n${r.out}`);
      assert.equal(r.status, 0, `an accepted token exited ${r.status}:\n${r.out}`);
      assert.match(r.stdout, /✓ Linked to SessionTwin Mission Control/, `an accepted token is not called linked:\n${r.out}`);
      assert.match(r.stdout, /overnight runs will appear on the dashboard/, r.out);
      assert.match(r.stdout, /plan Free/, r.out);
      assert.match(r.stdout, /credential store · .*cli\.token\.ws_typo \(file, 0600\)/, `the store line changed:\n${r.out}`);
      const again = await morning(["link"], env);
      assert.match(again.out, /Already linked · workspace ws_typo/, again.out);
      assert.equal(realToolsLog(), "", "a real-tool fake was run");
    } finally {
      await p.close();
    }
  });

  it("403 {error:'token revoked'} is a credential refusal too: exit non-zero, never '✓ Linked'", async () => {
    const { env } = sandbox();
    const p = await plane(403, { error: "token revoked" });
    try {
      const r = await link(p.api, env);
      assert.ok(p.seen.length >= 1, `HARNESS — the loopback plane was never asked:\n${r.out}`);
      assert.notEqual(r.status, 0, `a 403 credential refusal exited 0:\n${r.out}`);
      assert.doesNotMatch(r.stdout, /✓ Linked/, r.out);
      assert.match(r.out, /✗ the plane refused this token: token revoked/, r.out);
    } finally {
      await p.close();
    }
  });

  it("a refusal does not wedge the next link: a corrected token then links", async () => {
    const { env } = sandbox();
    const bad = await plane(401, { error: "unknown CLI token" });
    const good = await plane(200, { plan: "free" });
    try {
      const r1 = await link(bad.api, env);
      assert.notEqual(r1.status, 0, r1.out);
      const r2 = await link(good.api, env, "stwin_correct1234567890");
      assert.equal(r2.status, 0, `the corrected link exited ${r2.status}:\n${r2.out}`);
      assert.match(r2.stdout, /✓ Linked/, r2.out);
      assert.equal(good.seen[0].auth, "Bearer stwin_correct1234567890");
    } finally {
      await bad.close();
      await good.close();
    }
  });

  it("nobody answers: 'saved, not yet confirmed (plane unreachable)', exit 0, the link kept, never '✓ Linked'", async () => {
    const { mhome, env } = sandbox();
    const r = await link(await deadApi(), env);
    assert.equal(r.status, 0, `an unreachable plane failed the link:\n${r.out}`);
    assert.match(r.stdout, /saved, not yet confirmed \(plane unreachable\)/, r.out);
    assert.doesNotMatch(r.stdout, /✓ Linked/, `an unconfirmed link printed '✓ Linked':\n${r.out}`);
    assert.doesNotMatch(r.out, /overnight runs will appear/, r.out);
    assert.match(r.stdout, /credential store · .*cli\.token\.ws_typo \(file, 0600\)/, `the store line changed:\n${r.out}`);
    assert.equal(readFileSync(join(mhome, `cli.token.${WS}`), "utf8").trim(), TOKEN, "an unreachable plane cost them the link");
    const again = await morning(["link"], env);
    assert.match(again.out, /Already linked · workspace ws_typo/, again.out);
  });

  it("a 500 is not about the credential: saved, not yet confirmed, exit 0, never '✓ Linked'", async () => {
    const { env } = sandbox();
    const p = await plane(500, { error: "internal" });
    try {
      const r = await link(p.api, env);
      assert.ok(p.seen.length >= 1, `HARNESS — the loopback plane was never asked:\n${r.out}`);
      assert.equal(r.status, 0, r.out);
      assert.match(r.stdout, /saved, not yet confirmed \(the plane answered 500: internal\)/, r.out);
      assert.doesNotMatch(r.stdout, /✓ Linked/, r.out);
    } finally {
      await p.close();
    }
  });
});
