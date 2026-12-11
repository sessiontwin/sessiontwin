/**
 * THE COMPANION SURVIVES A BROKEN REQUEST.
 *
 * The connect page depends on one long-lived process answering
 * 127.0.0.1:19234. Its request handler is async and awaited `readJson`
 * (`for await (const c of req)`) and `new URL(req.url, …)` with no try, so a
 * POST whose client hangs up mid-body (ECONNRESET) or a request line whose
 * target is not a URL (`GET http://[ HTTP/1.1`) became an unhandled rejection
 * — and Node exits the process on one. One bad request from anything on this
 * Mac, and the page's "Connect this Mac" stops answering.
 *
 * The companion runs in a CHILD process so this suite survives the red run and
 * can say what happened. Temp HOME and MORNING_HOME, file credential store,
 * stubbed spawn/connect: nothing real is reached.
 */
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { describe } from "./loud-describe.js";
import net from "node:net";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const COMPANION = new URL("../lib/companion.js", import.meta.url).href;

const children = [];
let home;

before(() => {
  home = mkdtempSync(join(tmpdir(), "morning-broken-request-home-"));
});

after(() => {
  for (const c of children) if (c.exited === null) c.proc.kill("SIGKILL");
  rmSync(home, { recursive: true, force: true });
});

async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  assert.notEqual(p, 19234);
  return p;
}

const CHILD = `
const { startCompanionServer } = await import(process.env.COMPANION_URL);
await startCompanionServer({
  port: Number(process.env.COMPANION_TEST_PORT),
  repo: process.env.COMPANION_TEST_REPO,
  onLog: () => {},
  spawnFn: () => ({ pid: null, unref() {} }),
  connectFn: () => new Promise(() => {}),
  openBrowser: () => {},
});
process.stdout.write("READY\\n");
`;

/** One companion per case, in its own process, so one crash cannot hide another. */
async function companion(name) {
  const dir = join(home, name);
  const repo = join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const port = await freePort();
  const env = { ...process.env };
  delete env.MORNING_API_BASE;
  delete env.STWIN_ALLOW_SAME_UID_PARTICIPANT;
  delete env.STWIN_PARTICIPANT_SAME_UID;
  Object.assign(env, {
    HOME: dir,
    MORNING_HOME: join(dir, "morning-state"),
    MORNING_CREDENTIAL_STORE: "file",
    COMPANION_URL: COMPANION,
    COMPANION_TEST_PORT: String(port),
    COMPANION_TEST_REPO: repo,
  });
  const c = { port, exited: null, stderr: "" };
  c.proc = spawn(process.execPath, ["--input-type=module", "-e", CHILD], { env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(c);
  c.proc.stderr.on("data", (d) => { c.stderr += d; });
  c.proc.on("exit", (code, signal) => { c.exited = { code, signal }; });
  await new Promise((resolve, reject) => {
    let out = "";
    const t = setTimeout(() => reject(new Error(`harness failure — companion never started: ${c.stderr}`)), 20_000);
    c.proc.stdout.on("data", (d) => {
      out += d;
      if (out.includes("READY")) { clearTimeout(t); resolve(); }
    });
    c.proc.once("exit", () => { clearTimeout(t); reject(new Error(`harness failure — companion exited at start: ${c.stderr}`)); });
  });

  /** Write raw bytes, then either hang up mid-request or wait for the answer. */
  c.raw = (bytes, { hangUp = false } = {}) => new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1", () => {
      s.write(bytes);
      if (hangUp) setTimeout(() => { s.destroy(); resolve(null); }, 50);
    });
    let data = "";
    s.on("data", (d) => { data += d; });
    s.on("error", () => resolve(data || null));
    s.on("close", () => resolve(data || null));
    setTimeout(() => { s.destroy(); resolve(data || null); }, 2_000);
  });

  c.alive = async (label) => {
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(c.exited, null, `${label}: the companion process EXITED (${JSON.stringify(c.exited)}): ${c.stderr.slice(-600)}`);
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200, `${label}: /health answered ${res.status}`);
    assert.equal((await res.json()).service, "morning-companion");
  };
  return c;
}

describe("the companion survives a broken request", () => {
  it("a /pair POST whose client hangs up mid-body does not kill it", async () => {
    const c = await companion("truncated");
    await c.alive("before");
    await c.raw(
      `POST /pair HTTP/1.1\r\nHost: 127.0.0.1:${c.port}\r\nContent-Type: application/json\r\n`
        + "Content-Length: 400\r\n\r\n{\"workspace_id\":\"ws",
      { hangUp: true },
    );
    await c.alive("after a truncated /pair body");
  });

  it("a request line whose target is not a URL is answered 400, and it lives", async () => {
    const c = await companion("bad-url");
    const answer = await c.raw(`GET http://[ HTTP/1.1\r\nHost: 127.0.0.1:${c.port}\r\nConnection: close\r\n\r\n`);
    await c.alive("after GET http://[");
    assert.match(String(answer || ""), /^HTTP\/1\.1 400 /, `expected a 400 answer, got ${JSON.stringify(answer)}`);
  });
});
