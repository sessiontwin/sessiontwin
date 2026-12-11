/**
 * A LINK RECORDS THE OFFICE THAT MADE IT.
 *
 * Verifier, 2026-10-25: since 2026-10-24 morning prints an office address only
 * when it knows the office (lib/office-link.js `officeFor`) — and a Supabase
 * plane with no recorded office is, correctly, not assumed to be the hosted
 * one. But only `morning connect` recorded `office_url`. The companion's
 * `/pair` and `morning link` wrote cloud.json with `api_base` alone, so a Mac
 * paired from the hosted office page, or linked by token, printed
 *
 *     Office: open mission m1 in the office of the plane https://….supabase.co/functions/v1
 *
 * where it used to print the hosted dashboard, and `morning upgrade` refused.
 *
 * Now:
 *   - `/pair` recorded the office that paired it (the request's Origin) until
 *     2026-11-13, when it was removed (SEC-05). The companion's office now
 *     comes from /connect's approval page (lib/device-connect.js);
 *   - `morning link` records the office the configuration names for that plane
 *     (MORNING_OFFICE_URL, or a distribution's plane.json), so it outlives the
 *     shell that set it — launchd starts the watch with no shell profile;
 *   - neither forgets an office already recorded for the same plane.
 *
 * THE OBSERVABLE: cloud.json `office_url` after the link, and the address the
 * next `morning upgrade` prints with nothing in its environment.
 */
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { describe } from "./loud-describe.js";
import http from "node:http";
import { freePort } from "./helpers/free-port.mjs";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "morning.js");
const PLANE_KEYS = ["MORNING_SUPABASE_REF", "MORNING_API_BASE", "SESSIONTWIN_API_BASE", "MORNING_OFFICE_URL", "MORNING_HOSTED"];

const home = mkdtempSync(join(tmpdir(), "morning-office-record-"));
const SAVED = {};
for (const k of [...PLANE_KEYS, "HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE"]) SAVED[k] = process.env[k];
for (const k of PLANE_KEYS) delete process.env[k];
process.env.HOME = home;
process.env.MORNING_HOME = join(home, ".morning");
process.env.MORNING_CREDENTIAL_STORE = "file";

const { startCompanionServer } = await import("../lib/companion.js");
const cloudPath = join(home, ".morning", "cloud.json");

// A fake CLI credential; the name keeps the public tree's secret-shape scan quiet.
const FAKE_PAIRED = "stwin_paired_token_value_1234567890";

let fake;
let fakeBase;
let fakeHits = 0;

before(async () => {
  fake = http.createServer((req, res) => {
    fakeHits += 1;
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ token: FAKE_PAIRED, workspace_id: "ws-paired" }));
    });
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  fakeBase = `http://127.0.0.1:${fake.address().port}/functions/v1`;
});

after(async () => {
  fake.closeAllConnections?.();
  await new Promise((r) => fake.close(r));
  for (const [k, v] of Object.entries(SAVED)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(home, { recursive: true, force: true });
});

function unlink() {
  rmSync(join(home, ".morning"), { recursive: true, force: true });
}

/**
 * A dev companion started against the loopback fake plane; /pair from `origin`
 * (or none). SEC-05 (2026-11-13): /pair is removed — the office a Mac records
 * now comes from /connect's device-code approval page (lib/device-connect.js
 * `officeOriginOf`). Every /pair is refused 410 and writes no link, so it can
 * record no office either; returns cloud.json as it is afterwards (or null).
 */
async function pairFrom(origin) {
  const port = await freePort();
  const server = await startCompanionServer({ port, repo: process.cwd(), onLog: () => {}, apiBase: fakeBase });
  try {
    const headers = origin ? { Origin: origin } : {};
    const health = await (await fetch(`http://127.0.0.1:${port}/health`, { headers })).json();
    assert.ok(health.companion_nonce, `HARNESS FAILURE: /health gave no nonce: ${JSON.stringify(health)}`);
    const hits = fakeHits;
    const res = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({
        workspace_id: "ws-paired", pair_id: "p", exchange_token: "stpair_x",
        companion_nonce: health.companion_nonce, api_base: fakeBase, start_watch: false,
      }),
    });
    const body = await res.json().catch(() => ({}));
    assert.equal(res.status, 410, `/pair is answering again: ${res.status} ${JSON.stringify(body)}`);
    assert.equal(body.reason, "pair_removed");
    assert.equal(fakeHits, hits, "/pair reached the plane");
    return existsSync(cloudPath) ? JSON.parse(readFileSync(cloudPath, "utf8")) : null;
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

function morning(args, extraEnv = {}) {
  const env = { ...process.env };
  for (const k of PLANE_KEYS) delete env[k];
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd: home, encoding: "utf8", timeout: 60_000,
    env: { ...env, HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1", MORNING_CLOUD_TIMEOUT_MS: "1", ...extraEnv },
  });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  assert.equal(r.signal, null, `HARNESS FAILURE: morning ${args[0]} was killed:\n${out}`);
  assert.equal(typeof r.status, "number", `HARNESS FAILURE: no exit status:\n${out}`);
  assert.doesNotMatch(out, /SyntaxError|ERR_MODULE_NOT_FOUND|does not provide an export/, `HARNESS FAILURE:\n${out}`);
  return { status: r.status, out };
}

describe("a link records the office that made it", () => {
  /* SEC-05 (2026-11-13): the three cases below used to prove /pair recorded
   * the connect page's Origin as the office. /pair is removed (it linked an
   * unlinked Mac for any local caller), so they now prove it records nothing,
   * from any origin, and forgets nothing already recorded. */
  it("/pair from the connect page is refused and writes no link, so records no office (SEC-05)", async () => {
    unlink();
    const cfg = await pairFrom("http://localhost:5173");
    assert.equal(cfg, null, `a removed /pair wrote a link: ${JSON.stringify(cfg)}`);
  });

  it("/pair from a hosted origin or with no Origin is refused and writes no link (SEC-05)", async () => {
    unlink();
    assert.equal(await pairFrom("https://sessiontwin.ai"), null, "a removed /pair wrote a link");
    unlink();
    assert.equal(await pairFrom(null), null, "a removed /pair wrote a link");
  });

  it("a /pair over a recorded office leaves that link and office exactly as they were (SEC-05)", async () => {
    unlink();
    mkdirSync(dirname(cloudPath), { recursive: true });
    const seeded = { workspace_id: "ws-kept", api_base: fakeBase, office_url: "http://localhost:5173" };
    writeFileSync(cloudPath, JSON.stringify(seeded));
    const again = await pairFrom(null);
    assert.deepEqual(again, seeded, `the refused /pair changed the link: ${JSON.stringify(again)}`);
  });

  it("`morning link` records the office its configuration names, so a later run without it still knows", () => {
    unlink();
    const api = "http://127.0.0.1:9/functions/v1";
    const linked = morning(["link", "--token", "stwin_linked_token_value_1234567890", "--workspace", "ws-linked", "--api", api],
      { MORNING_OFFICE_URL: "http://localhost:5174" });
    assert.ok(existsSync(cloudPath), `HARNESS FAILURE: morning link wrote no link:\n${linked.out}`);
    const cfg = JSON.parse(readFileSync(cloudPath, "utf8"));
    assert.equal(cfg.api_base, api, `HARNESS FAILURE: the link names another plane:\n${linked.out}`);
    assert.equal(cfg.office_url, "http://localhost:5174", `morning link did not record the configured office: ${JSON.stringify(cfg)}`);
    const r = morning(["upgrade"]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Open billing: http:\/\/localhost:5174\/settings/, r.out);
  });

  it("CONTROL: `morning link` with no office configured records none (and upgrade refuses by name)", () => {
    unlink();
    const api = "https://plane.example.org/functions/v1";
    const linked = morning(["link", "--token", "stwin_linked_token_value_1234567890", "--workspace", "ws-linked", "--api", api]);
    assert.ok(existsSync(cloudPath), `HARNESS FAILURE: morning link wrote no link:\n${linked.out}`);
    const cfg = JSON.parse(readFileSync(cloudPath, "utf8"));
    assert.equal(cfg.office_url, undefined, `an office was invented: ${JSON.stringify(cfg)}`);
    const r = morning(["upgrade"]);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /no office is known/, r.out);
  });
});
