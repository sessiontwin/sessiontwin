/**
 * A LINK THAT NAMES NO PLANE SENDS NOTHING — THE FUNNEL REFUSES, NOT ONLY THE DOORS.
 *
 * Every cloud call this machine makes (report, verify, start, steps, close,
 * pending, claim, …) goes through ONE function in lib/cloud.js, `cloudPost`,
 * and `morning doctor`'s probe goes through `probeCloud`. Each resolves the
 * plane with `planeBaseFor(cfg)`: the link's own `api_base`, else the
 * configuration (lib/plane.js). A link written by an older morning, or by hand,
 * can carry a credential and no `api_base`; with nothing configured there is
 * then no plane, and the call must be refused by name before any request.
 *
 * The verifier of 2026-10-24 planted
 *
 *     planeBaseFor(cfg) || "https://prod-plane.example.com/functions/v1"
 *
 * in `cloudPost` and ran the whole suite: nothing went red. The doors (`link`,
 * `connect`, `companion`, hosted bootstrap) were guarded; the funnel behind
 * them was not (rule 6: the guard belongs at the layer the defect lives at).
 *
 * THE OBSERVABLE, healthy vs broken: with a credential, no `api_base` and no
 * configuration, `report()` and `cloudPending()` answer
 * `reason: "plane_not_configured"` with the fix named, and the stubbed fetch is
 * called ZERO times. A fallback sends a request (calls ≥ 1) or answers some
 * other reason. The CONTROL gives the same link an `api_base` and must see the
 * call made — so a zero above is the refusal, not a stub that never fires.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLOUD = pathToFileURL(join(ROOT, "lib", "cloud.js")).href;
const PLANE_KEYS = ["MORNING_SUPABASE_REF", "MORNING_API_BASE", "SESSIONTWIN_API_BASE", "MORNING_OFFICE_URL",
  "MORNING_HOSTED", "SESSIONTWIN_WORKER_TOKEN", "MORNING_DOCTOR_NO_NETWORK"];
// A fake CLI credential; the name keeps the public tree's secret-shape scan quiet.
const FAKE_CLI = "stwin_test_token_value_padding_1234567890";

/**
 * Link this HOME (credential + cloud.json, with `apiBase` or none), stub fetch,
 * make three calls through the funnel and the probe, and say what happened.
 */
function runLinked(apiBase) {
  const home = mkdtempSync(join(tmpdir(), "morning-noplane-link-"));
  try {
    const env = { ...process.env };
    for (const k of PLANE_KEYS) delete env[k];
    Object.assign(env, {
      HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file",
      MORNING_CLOUD_TIMEOUT_MS: "2000", NO_COLOR: "1",
    });
    const script = `
      const cloud = await import(${JSON.stringify(CLOUD)});
      cloud.saveCloudConfig({ token: ${JSON.stringify(FAKE_CLI)}, workspace_id: "ws-old-link"
        ${apiBase ? `, api_base: ${JSON.stringify(apiBase)}` : ""} });
      const urls = [];
      const fake = async (url) => {
        urls.push(String(url));
        return new Response(JSON.stringify({ ok: true, missions: [] }), { status: 200, headers: { "content-type": "application/json" } });
      };
      globalThis.fetch = fake;
      const report = await cloud.report("heartbeat", {});
      const pending = await cloud.cloudPending({ repo: "/tmp/r", machineId: "m1", tools: [] });
      const probe = await cloud.probeCloud({ fetchImpl: fake, timeoutMs: 2000 });
      process.stdout.write(JSON.stringify({ linked: cloud.isLinked(), report, pending, probe, urls }));`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script],
      { cwd: ROOT, env, encoding: "utf8", timeout: 60_000 });
    assert.equal(r.signal, null, `HARNESS FAILURE: the child was killed (${r.signal}):\n${r.stderr}`);
    assert.equal(r.status, 0, `HARNESS FAILURE: the child did not run to the end:\n${r.stderr}`);
    const out = JSON.parse(r.stdout);
    assert.equal(out.linked, true, `HARNESS FAILURE: the link was not written, so nothing below measures a linked call: ${r.stdout}`);
    return out;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("a link that names no plane sends nothing", () => {
  it("cloudPost (report, pending) and probeCloud refuse by name, with zero requests", () => {
    const out = runLinked("");
    for (const [name, r] of [["report", out.report], ["cloudPending", out.pending]]) {
      assert.equal(r?.ok, false, `${name} did not refuse: ${JSON.stringify(r)}`);
      assert.equal(r?.reason, "plane_not_configured", `${name}: ${JSON.stringify(r)}`);
      assert.match(String(r?.error), /no plane is configured for this link/, `${name}: ${JSON.stringify(r)}`);
      assert.match(String(r?.error), /MORNING_SUPABASE_REF=<project-ref>/, `${name} does not name the fix: ${JSON.stringify(r)}`);
    }
    assert.equal(out.probe?.state, "skipped", JSON.stringify(out.probe));
    assert.equal(out.probe?.reason, "plane_not_configured", JSON.stringify(out.probe));
    assert.deepEqual(out.urls, [], `a link with no plane sent requests to: ${out.urls.join(", ")}`);
  });

  it("CONTROL: the same link with an api_base makes the calls, so the zero above is a refusal", () => {
    const base = "http://127.0.0.1:9/functions/v1";
    const out = runLinked(base);
    assert.ok(out.urls.length >= 3, `the stub saw ${out.urls.length} request(s): ${out.urls.join(", ")}`);
    for (const u of out.urls) assert.ok(u.startsWith(`${base}/`), `a request left for another plane: ${u}`);
    assert.notEqual(out.report?.reason, "plane_not_configured", JSON.stringify(out.report));
  });
});
