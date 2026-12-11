/**
 * AN OFFICE A DOWNLOAD NAMED OUTLIVES THE DOWNLOAD.
 *
 * PROD-GATES-2026-10-28 §5, case A, measured as `stwintest`: a Mac linked
 * before 2026-10-24 has a cloud.json with `api_base` and no `office_url`. With
 * a worker from a Connect download for that plane (its plane.json names the
 * same `api_base` and an `office_url`), `morning upgrade` printed
 *
 *     Open billing: https://office.example.com/settings
 *
 * and wrote nothing. The Mac knew its office only while that worker, with its
 * plane.json, stayed installed: the next `npm link`, or a worker built without
 * plane.json, and `upgrade` refused again (§5 case B, exit 1). Open item K3.
 *
 * Now `upgrade` records the office it just used in cloud.json `office_url`,
 * when that office came from the distribution's plane.json for the SAME plane
 * the link names. It never records:
 *   - an office for another plane (plane.json naming a different api_base);
 *   - MORNING_OFFICE_URL — an environment value is theirs to change, and once
 *     recorded the link's office would outrank it (lib/office-link.js order);
 *   - over an office the link already recorded.
 *
 * THE OBSERVABLE: cloud.json `office_url` after the first `upgrade`, and the
 * exit code of a second `upgrade` from a worker with NO plane.json. Broken:
 * office_url absent, second upgrade exits 1 "no office is known". Fixed:
 * office_url is the plane.json office, second upgrade exits 0 and prints it.
 *
 * The worker is a copy of this package's bin/ and lib/ (plane.json is read
 * from beside package.json, lib/plane.js PACKAGED_PLANE_FILE), with
 * node_modules linked to this checkout's. The plane is `.invalid`: `upgrade`
 * makes no request, and none could reach anything.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync, cpSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLANE_KEYS = ["MORNING_SUPABASE_REF", "MORNING_API_BASE", "SESSIONTWIN_API_BASE", "MORNING_OFFICE_URL",
  "MORNING_HOSTED", "SESSIONTWIN_WORKER_TOKEN", "STWIN_ROOT", "MORNING_HOME", "MORNING_CREDENTIAL_STORE"];
const PLANE = "https://plane.example.invalid/functions/v1";
const OFFICE = "https://office.example.com";
const OTHER_OFFICE = "https://elsewhere.example.com";
// A fake CLI credential; the name keeps the public tree's secret-shape scan quiet.
const FAKE_CLI = "stwin_test_token_value_padding_1234567890";

let T;
let pkg;

before(() => {
  T = mkdtempSync(join(tmpdir(), "morning-office-outlives-"));
  pkg = join(T, "worker");
  mkdirSync(pkg);
  for (const d of ["bin", "lib", "demo"]) cpSync(join(ROOT, d), join(pkg, d), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(pkg, "package.json"));
  symlinkSync(join(ROOT, "node_modules"), join(pkg, "node_modules"), "dir");
  assert.equal(existsSync(join(pkg, "plane.json")), false, "HARNESS FAILURE: the worker copy already has a plane.json");
});

after(() => { if (T) rmSync(T, { recursive: true, force: true }); });

function writePlane(obj) { writeFileSync(join(pkg, "plane.json"), JSON.stringify(obj)); }
function removePlane() { rmSync(join(pkg, "plane.json"), { force: true }); }

/** A home holding a pre-2026-10-24 link: workspace, plane, plaintext token, no office_url. */
function oldLink(name, extra = {}) {
  const home = join(T, name);
  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".morning", "cloud.json"),
    JSON.stringify({ workspace_id: "ws-old", api_base: PLANE, token: FAKE_CLI, ...extra }), { mode: 0o600 });
  return home;
}
const cloud = (home) => JSON.parse(readFileSync(join(home, ".morning", "cloud.json"), "utf8"));

function upgrade(home, env = {}) {
  const base = { ...process.env };
  for (const k of PLANE_KEYS) delete base[k];
  const r = spawnSync(process.execPath, [join(pkg, "bin", "morning.js"), "upgrade"], {
    cwd: home, encoding: "utf8", timeout: 30_000,
    env: { ...base, HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1", ...env },
  });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  // The CLI ran and finished: a signal or a missing status is the harness, not the product.
  assert.equal(r.signal, null, `HARNESS FAILURE: morning upgrade was killed (${r.signal}):\n${out}`);
  assert.equal(typeof r.status, "number", `HARNESS FAILURE: morning upgrade has no exit status:\n${out}`);
  assert.ok(out.trim(), "HARNESS FAILURE: morning upgrade printed nothing");
  return { code: r.status, out };
}

describe("an office a download named outlives the download", () => {
  it("upgrade records the plane.json office for the linked plane, and a worker without plane.json still knows it", () => {
    const home = oldLink("same-plane");
    writePlane({ api_base: PLANE, office_url: OFFICE });
    try {
      const first = upgrade(home);
      assert.equal(first.code, 0, first.out);
      assert.match(first.out, /Open billing: https:\/\/office\.example\.com\/settings/, first.out);
      const cfg = cloud(home);
      assert.equal(cfg.office_url, OFFICE, `upgrade used the download's office and did not record it: ${JSON.stringify(cfg)}`);
      // Nothing else of the link moved.
      assert.equal(cfg.workspace_id, "ws-old");
      assert.equal(cfg.api_base, PLANE);
    } finally { removePlane(); }
    // The download is gone: an `npm link`, or a worker built without plane.json.
    const second = upgrade(home);
    assert.equal(second.code, 0, `the office was forgotten with the download:\n${second.out}`);
    assert.match(second.out, /Open billing: https:\/\/office\.example\.com\/settings/, second.out);
  });

  it("CONTROL: with no plane.json and no office anywhere, upgrade refuses by name and records nothing", () => {
    const home = oldLink("nothing");
    const r = upgrade(home);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /no office is known for the plane https:\/\/plane\.example\.invalid\/functions\/v1/, r.out);
    assert.equal(cloud(home).office_url, undefined);
  });

  it("a plane.json for another plane is not this link's office: nothing is recorded", () => {
    const home = oldLink("other-plane");
    writePlane({ api_base: "https://another.example.invalid/functions/v1", office_url: OTHER_OFFICE });
    try {
      const r = upgrade(home);
      assert.equal(r.code, 1, r.out);
      assert.equal(cloud(home).office_url, undefined, "an office for another plane was recorded with this link");
    } finally { removePlane(); }
  });

  it("MORNING_OFFICE_URL is used but never recorded — it is theirs to change", () => {
    const home = oldLink("env-only");
    const r = upgrade(home, { MORNING_OFFICE_URL: OTHER_OFFICE });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Open billing: https:\/\/elsewhere\.example\.com\/settings/, r.out);
    assert.equal(cloud(home).office_url, undefined, "the environment's office was written into the link");
  });

  it("with MORNING_OFFICE_URL outranking plane.json, the office upgrade did NOT use is not recorded", () => {
    const home = oldLink("env-and-plane");
    writePlane({ api_base: PLANE, office_url: OFFICE });
    try {
      const r = upgrade(home, { MORNING_OFFICE_URL: OTHER_OFFICE });
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /elsewhere\.example\.com/, r.out);
      assert.equal(cloud(home).office_url, undefined,
        "plane.json's office was recorded while the environment's was in use — next run it would outrank their setting");
    } finally { removePlane(); }
  });

  it("an office the link already recorded is never replaced", () => {
    const home = oldLink("recorded", { office_url: OTHER_OFFICE });
    writePlane({ api_base: PLANE, office_url: OFFICE });
    try {
      const r = upgrade(home);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /elsewhere\.example\.com/, r.out);
      assert.equal(cloud(home).office_url, OTHER_OFFICE);
    } finally { removePlane(); }
  });
});
