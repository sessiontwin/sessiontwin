/**
 * A mission run against a self-hosted plane links to THAT plane's office.
 *
 * MEASURED 2026-10-24 (sessiontwin `npm run selfhost`, mission 5abba715): a
 * mission claimed from http://127.0.0.1:54321/functions/v1 ended with
 * "Dashboard: https://sessiontwin.ai/app?mission=…" — the hosted product, where
 * the mission does not exist. lib/office-link.js has the rule.
 *
 * THE OBSERVABLE. The line printed after a mission, for three links:
 *   loopback plane + loopback office (from `morning connect`) → that office's /os mission page;
 *   loopback plane, no office recorded (`morning link --api`) → names the local plane, no URL;
 *   hosted plane → the hosted dashboard; not linked → no hosted guess (2026-10-24).
 * And `morning connect` records the office from the verification_uri the plane
 * sent — the step that makes the first row reachable at all (two layers, two
 * guards: the decision, and the wire that feeds it).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { missionLinkLine, officeOriginOf, isLoopbackHttp } from "../lib/office-link.js";
import { connectWithDeviceCode } from "../lib/device-connect.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOCAL_API = "http://127.0.0.1:54321/functions/v1";
const ID = "5abba715-997e-47b7-b0a9-9815010ce942";

test("a loopback plane with its office recorded links to that office's mission page", () => {
  assert.equal(missionLinkLine(ID, { api_base: LOCAL_API, office_url: "http://localhost:8787" }),
    `Office: http://localhost:8787/os?view=mission&id=${ID}`);
});

test("a loopback plane never yields a hosted link, even with no office or a hosted office recorded", () => {
  for (const office of [undefined, "", "https://sessiontwin.ai", "https://evil.example"]) {
    const line = missionLinkLine(ID, { api_base: LOCAL_API, office_url: office });
    assert.doesNotMatch(line, /sessiontwin\.ai|evil\.example/, `office_url ${office}`);
    assert.match(line, /linked to a local plane \(http:\/\/127\.0\.0\.1:54321\/functions\/v1\)/);
  }
});

test("the hosted plane keeps the hosted dashboard, and never a loopback office; no link guesses no office", () => {
  // 2026-10-24: "the hosted plane (or no link) keeps the hosted dashboard" used
  // to be tested with the production project's base. There is no default plane
  // now, so the hosted plane is the one whose office is the hosted origin (what
  // `morning connect` records from its approval page); and a plane with no
  // known office — or no link at all — is not assumed to be the hosted one
  // (an-office-address-is-the-office-this-machine-is-linked-to.test.js).
  const hosted = `Dashboard: https://sessiontwin.ai/app?mission=${ID}`;
  const SUPA = "https://test-plane-ref.supabase.co/functions/v1";
  assert.equal(missionLinkLine(ID, { api_base: SUPA, office_url: "https://sessiontwin.ai" }, {}), hosted);
  assert.doesNotMatch(missionLinkLine(ID, { api_base: SUPA, office_url: "http://localhost:8787" }, {}), /localhost|sessiontwin\.ai/);
  assert.doesNotMatch(missionLinkLine(ID, null, {}), /sessiontwin\.ai/);
  assert.equal(isLoopbackHttp("http://127.0.0.1.example.com"), false);
  assert.equal(officeOriginOf("http://localhost:8787/settings?pair=AB"), "http://localhost:8787");
  assert.equal(officeOriginOf("not a url"), null);
});

test("`morning connect` records the office origin the plane's approval link named", async () => {
  const saved = [];
  const answers = {
    device_code_start: { ok: true, device_code: "d".repeat(43), user_code: "BCDF-GHJK",
      verification_uri: "http://localhost:8787/settings", verification_uri_complete: "http://localhost:8787/settings?pair=BCDF-GHJK",
      expires_in: 600, interval: 1 },
    device_code_poll: { ok: true, token: `stwin_${"a".repeat(40)}`, workspace_id: "ws-local" },
  };
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify(answers[body.action]), { status: 200, headers: { "content-type": "application/json" } });
  };
  const r = await connectWithDeviceCode({
    apiBase: LOCAL_API, fetchImpl, sleep: async () => {}, openBrowser: () => false, log: () => {},
    save: (cfg) => saved.push(cfg),
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].api_base, LOCAL_API);
  assert.equal(saved[0].office_url, "http://localhost:8787");
  assert.equal(missionLinkLine(ID, saved[0]), `Office: http://localhost:8787/os?view=mission&id=${ID}`);
});

test("bin/morning.js prints the mission link through missionLink at every site, and hard-codes no hosted dashboard", () => {
  // Source-level, and said so: the three sites end `run`, `watch` and `report`
  // after a real mission, which no unit test here can reach cheaply. This pins
  // the wiring; the behaviour is pinned above.
  const src = readFileSync(join(ROOT, "bin", "morning.js"), "utf8");
  assert.doesNotMatch(src, /Dashboard: https:\/\/sessiontwin\.ai\/app\?mission=/);
  assert.equal((src.match(/\$\{missionLink\((out|r)\.mission_id\)\}/g) || []).length, 3);
});
