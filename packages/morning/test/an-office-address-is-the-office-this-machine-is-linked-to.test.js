/**
 * EVERY OFFICE ADDRESS MORNING PRINTS IS THE OFFICE OF ITS OWN PLANE.
 *
 * Until 2026-10-24 four user-facing lines hard-coded the hosted product:
 *   `morning upgrade`          Open billing: https://sessiontwin.ai/settings
 *   `morning link` (linked)    Create a token: https://sessiontwin.ai/settings → CLI
 *   `morning doctor` (refused) confirm on sessiontwin.ai/settings → CLI …
 *   after a mission            Dashboard: https://sessiontwin.ai/app?mission=…
 *                              (for any plane that was not loopback, or no link)
 * A self-hoster — or anyone on a plane that is not the hosted one — was sent
 * to someone else's sign-in page for their own billing, token and work.
 *
 * THE RULE (lib/office-link.js `officeFor`). The office is the one recorded
 * with the link (cloud.json `office_url`, which `morning connect` takes from
 * the plane's own approval page), else MORNING_OFFICE_URL, else the office a
 * distribution's plane.json names for that same plane; a loopback plane only
 * ever has a loopback office and the reverse. The hosted office is used ONLY
 * when the plane is the hosted one (its recorded office is the hosted origin,
 * or the plane lives on the hosted domain). Otherwise no URL is printed — a
 * sentence says where to look, and `upgrade` refuses by name.
 *
 * THE OBSERVABLE: the printed address, for a self-hosted link, a hosted link,
 * and no link — at the CLI (spawned, and checked to have run) and in doctor.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { officeFor, missionLinkLine, HOSTED_OFFICE } from "../lib/office-link.js";
import { cloudChecks } from "../lib/doctor.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const BIN = join(ROOT, "bin", "morning.js");
const ID = "5abba715-997e-47b7-b0a9-9815010ce942";
const SELF_API = "https://plane.office.example.com/functions/v1";
const SELF_OFFICE = "https://office.example.com";
const SUPA_API = "https://test-plane-ref.supabase.co/functions/v1";
const PLANE_KEYS = ["MORNING_SUPABASE_REF", "MORNING_API_BASE", "SESSIONTWIN_API_BASE", "MORNING_OFFICE_URL", "MORNING_HOSTED"];

function linkHome(home, cfg) {
  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
    workspace_id: "ws-office", credential_store: "file", linked_at: new Date().toISOString(),
    token_expires_at: new Date(Date.now() + 20 * 864e5).toISOString(), ...cfg,
  }, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(home, ".morning", "cli.token.ws-office"), "stwin_office_probe_token_1234567890\n", { mode: 0o600 });
}

function morning(args, home) {
  const env = { ...process.env };
  for (const k of PLANE_KEYS) delete env[k];
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd: home, encoding: "utf8", timeout: 60_000,
    env: { ...env, HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1", MORNING_CLOUD_TIMEOUT_MS: "1" },
  });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  assert.equal(r.signal, null, `HARNESS FAILURE: morning ${args[0]} was killed:\n${out}`);
  assert.equal(typeof r.status, "number", `HARNESS FAILURE: no exit status:\n${out}`);
  assert.doesNotMatch(out, /SyntaxError|ERR_MODULE_NOT_FOUND|does not provide an export/, `HARNESS FAILURE:\n${out}`);
  return { status: r.status, out };
}

describe("an office address is the office this machine is linked to", () => {
  let home;
  const saved = {};
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "morning-office-"));
    for (const k of [...PLANE_KEYS, "HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE"]) saved[k] = process.env[k];
    for (const k of PLANE_KEYS) delete process.env[k];
    process.env.HOME = home;
    process.env.MORNING_HOME = join(home, ".morning");
    process.env.MORNING_CREDENTIAL_STORE = "file";
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(home, { recursive: true, force: true });
  });

  it("officeFor: recorded office, hosted only for the hosted plane, nothing for an unknown one", () => {
    assert.deepEqual(officeFor({ api_base: SELF_API, office_url: SELF_OFFICE }, {}), { url: SELF_OFFICE, hosted: false });
    assert.deepEqual(officeFor({ api_base: SUPA_API, office_url: HOSTED_OFFICE }, {}), { url: HOSTED_OFFICE, hosted: true });
    assert.deepEqual(officeFor({ api_base: "https://api.sessiontwin.ai/functions/v1" }, {}), { url: HOSTED_OFFICE, hosted: true });
    assert.equal(officeFor({ api_base: SUPA_API }, {}), null, "a Supabase plane with no recorded office is not assumed hosted");
    assert.equal(officeFor(null, {}), null, "no link and no configuration: no office");
    assert.deepEqual(officeFor({ api_base: SUPA_API }, { MORNING_OFFICE_URL: `${SELF_OFFICE}/` }), { url: SELF_OFFICE, hosted: false });
    assert.equal(officeFor({ api_base: SUPA_API, office_url: "http://localhost:8787" }, {}), null, "a hosted-shaped plane never gets a loopback office");
    assert.equal(officeFor({ api_base: "http://127.0.0.1:54321/functions/v1", office_url: HOSTED_OFFICE }, {}), null);
  });

  it("the mission link names the plane's own office, and the hosted dashboard only for the hosted plane", () => {
    assert.equal(missionLinkLine(ID, { api_base: SELF_API, office_url: SELF_OFFICE }, {}), `Office: ${SELF_OFFICE}/os?view=mission&id=${ID}`);
    assert.equal(missionLinkLine(ID, { api_base: SUPA_API, office_url: HOSTED_OFFICE }, {}), `Dashboard: ${HOSTED_OFFICE}/app?mission=${ID}`);
    for (const cfg of [{ api_base: SUPA_API }, null]) {
      const line = missionLinkLine(ID, cfg, {});
      assert.doesNotMatch(line, /sessiontwin\.ai/, `no hosted link for ${JSON.stringify(cfg)}: ${line}`);
      assert.match(line, new RegExp(ID), line);
    }
  });

  it("`morning upgrade` opens the self-hosted office's billing, never the hosted one", () => {
    linkHome(home, { api_base: SELF_API, office_url: SELF_OFFICE });
    const r = morning(["upgrade"], home);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Open billing: https:\/\/office\.example\.com\/settings/, r.out);
    assert.doesNotMatch(r.out, /sessiontwin\.ai/, r.out);
  });

  it("CONTROL: `morning upgrade` on the hosted plane still opens the hosted billing page", () => {
    linkHome(home, { api_base: SUPA_API, office_url: HOSTED_OFFICE });
    const r = morning(["upgrade"], home);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Open billing: https:\/\/sessiontwin\.ai\/settings/, r.out);
  });

  it("`morning upgrade` with no known office refuses by name instead of guessing the hosted one", () => {
    const r = morning(["upgrade"], home);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /no office is known/, r.out);
    assert.match(r.out, /MORNING_OFFICE_URL/, r.out);
    assert.doesNotMatch(r.out, /sessiontwin\.ai/, r.out);
    // No plane either: it names the plane's fix, not `morning connect`, which would refuse the same way.
    assert.match(r.out, /no plane is configured for this machine/, r.out);
    assert.match(r.out, /MORNING_SUPABASE_REF=<project-ref>/, r.out);
    assert.doesNotMatch(r.out, /link with: morning connect/, r.out);
  });

  it("`morning link` on a linked machine sends them to their own office for a token", () => {
    linkHome(home, { api_base: SELF_API, office_url: SELF_OFFICE });
    const r = morning(["link"], home);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Already linked/, `HARNESS: not the linked branch:\n${r.out}`);
    assert.match(r.out, /Create a token: https:\/\/office\.example\.com\/settings → CLI/, r.out);
    assert.doesNotMatch(r.out, /sessiontwin\.ai/, r.out);
  });

  it("doctor's refused-credential fix names their office's Settings page, and no hosted one", async () => {
    linkHome(home, { api_base: SELF_API, office_url: SELF_OFFICE, last_success_at: new Date().toISOString() });
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      return new Response(JSON.stringify({ error: "Unauthorized — invalid token" }), { status: 401, headers: { "content-type": "application/json" } });
    };
    const checks = await cloudChecks({ env: process.env, fetchImpl, timeoutMs: 1000 });
    assert.equal(calls.length, 1, `HARNESS FAILURE: the probe asked ${calls.length} times`);
    const row = checks.find((c) => /THE CLOUD REFUSED/.test(String(c.detail)));
    assert.ok(row, `no refused row: ${JSON.stringify(checks.map((c) => c.detail))}`);
    assert.match(String(row.fix), /https:\/\/office\.example\.com\/settings → CLI/, row.fix);
    assert.doesNotMatch(String(row.fix), /sessiontwin\.ai/, row.fix);
  });

  it("a loopback (npm run selfhost) office: upgrade, link and doctor's fix name it, and no hosted one", async () => {
    const LOCAL_API = "http://127.0.0.1:54321/functions/v1";
    const LOCAL_OFFICE = "http://127.0.0.1:8787";
    linkHome(home, { api_base: LOCAL_API, office_url: LOCAL_OFFICE, last_success_at: new Date().toISOString() });
    const up = morning(["upgrade"], home);
    assert.equal(up.status, 0, up.out);
    assert.match(up.out, /Open billing: http:\/\/127\.0\.0\.1:8787\/settings/, up.out);
    assert.doesNotMatch(up.out, /sessiontwin\.ai|local mirror/, up.out);
    const ln = morning(["link"], home);
    assert.match(ln.out, /Create a token: http:\/\/127\.0\.0\.1:8787\/settings → CLI/, ln.out);
    assert.doesNotMatch(ln.out, /sessiontwin\.ai/, ln.out);
    const fetchImpl = async () => new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "content-type": "application/json" } });
    const checks = await cloudChecks({ env: process.env, fetchImpl, timeoutMs: 1000 });
    const row = checks.find((c) => /THE CLOUD REFUSED/.test(String(c.detail)));
    assert.ok(row, `no refused row: ${JSON.stringify(checks.map((c) => c.detail))}`);
    assert.match(String(row.fix), /http:\/\/127\.0\.0\.1:8787\/settings → CLI/, row.fix);
    assert.doesNotMatch(String(row.fix), /sessiontwin\.ai/, row.fix);
  });

  it("bin/morning.js and lib/doctor.js hard-code no hosted settings address", () => {
    for (const f of ["bin/morning.js", "lib/doctor.js"]) {
      const src = readFileSync(join(ROOT, f), "utf8");
      assert.doesNotMatch(src, /sessiontwin\.ai\/settings/, `${f} still hard-codes the hosted settings page`);
    }
  });
});
