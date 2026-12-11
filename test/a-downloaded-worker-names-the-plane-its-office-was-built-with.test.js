/**
 * A DOWNLOADED WORKER NAMES THE PLANE ITS OFFICE WAS BUILT WITH.
 *
 * 2026-10-24 morning stopped defaulting to the production plane: with nothing
 * configured, `morning companion` refuses by name. The Connect download's helper
 * starts exactly that companion on a fresh Mac with nothing in its environment,
 * so a download that does not name its plane connects no Mac at all (the
 * verifier of 2026-10-24 found the hosted path refused this way).
 *
 * bin/bundle-worker.js now writes `plane.json` into the worker tarball: the
 * plane THIS office build talks to, resolved as the office resolves it
 * (VITE_SUPABASE_FUNCTIONS_URL if absolute, else VITE_SUPABASE_URL +
 * /functions/v1), so the companion is pinned to the base the connect page sends.
 *
 * THE OFFICE TRAVELS WITH IT (verifier, 2026-10-25). No Mac linked before
 * 2026-10-24 recorded its office, and morning (lib/office-link.js) does not
 * guess that a Supabase plane is the hosted one — so after the upgrade every
 * such Mac printed the plane instead of its dashboard and `morning upgrade`
 * refused. plane.json now also names `office_url`: the origin of SITE_URL —
 * the office's own address, the same value as the plane's SITE_URL secret —
 * from the environment or the build's .env files. A deploy without it refuses
 * by name; a plain build warns and ships a plane.json with no office.
 *
 * THE OBSERVABLES: the zip's worker tarball holds package/plane.json naming that
 * base (broken: no plane.json, and the helper's companion refuses); with no
 * plane a deploy THROWS naming VITE_SUPABASE_URL and a plain build returns null
 * (broken: a zip whose worker connects nothing). The executed half needs the
 * sibling morning checkout (what gets packed) and `zip`/`unzip`; without them it
 * is skipped and says which.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleWorker, workerPlane, workerOffice, BUNDLE_DIR, WORKER_TGZ } from "../bin/bundle-worker.js";
import { packageDir } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MORNING = packageDir("morning", ROOT);
const has = (cmd) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;
const canRun = existsSync(join(MORNING, "package.json")) && (existsSync("/usr/bin/ditto") || (has("zip") && has("unzip")));

describe("the worker's plane, as the office build names it", () => {
  it("an absolute VITE_SUPABASE_FUNCTIONS_URL wins, else VITE_SUPABASE_URL + /functions/v1, else a refusal naming the setting", () => {
    const none = mkdtempSync(join(tmpdir(), "worker-plane-"));
    try {
      assert.deepEqual(workerPlane({ root: none, env: { VITE_SUPABASE_URL: "https://example-ref.supabase.co/" } }),
        { api_base: "https://example-ref.supabase.co/functions/v1", source: "VITE_SUPABASE_URL (environment)" });
      assert.equal(workerPlane({ root: none, env: { VITE_SUPABASE_URL: "https://a.supabase.co", VITE_SUPABASE_FUNCTIONS_URL: "https://fn.example.com/functions/v1/" } }).api_base,
        "https://fn.example.com/functions/v1");
      // A relative functions URL is the dev proxy's, never the download's: the URL decides.
      assert.equal(workerPlane({ root: none, env: { VITE_SUPABASE_URL: "https://a.supabase.co", VITE_SUPABASE_FUNCTIONS_URL: "/functions/v1" } }).api_base,
        "https://a.supabase.co/functions/v1");
      // The build's .env files, as Vite reads them; the environment beats them.
      writeFileSync(join(none, ".env.local"), "VITE_SUPABASE_URL=\"https://from-file.supabase.co\"\n");
      assert.equal(workerPlane({ root: none, env: {} }).api_base, "https://from-file.supabase.co/functions/v1");
      assert.equal(workerPlane({ root: none, env: { VITE_SUPABASE_URL: "https://from-env.supabase.co" } }).api_base, "https://from-env.supabase.co/functions/v1");
      rmSync(join(none, ".env.local"));
      // Rule 11: missing, empty and malformed are refusals, never a different plane.
      for (const env of [{}, { VITE_SUPABASE_URL: "" }, { VITE_SUPABASE_URL: "   " }]) {
        assert.match(String(workerPlane({ root: none, env }).error), /names no plane: set VITE_SUPABASE_URL=/, JSON.stringify(env));
      }
      for (const bad of ["http://evil.example", "ftp://x.supabase.co", "not a url"]) {
        assert.match(String(workerPlane({ root: none, env: { VITE_SUPABASE_URL: bad } }).error), /is not a plane address/, bad);
      }
    } finally { rmSync(none, { recursive: true, force: true }); }
  });

  it("the office is SITE_URL's origin, of the plane's own kind, else a refusal naming SITE_URL", () => {
    const none = mkdtempSync(join(tmpdir(), "worker-office-"));
    const https = "https://example-ref.supabase.co/functions/v1";
    const loop = "http://127.0.0.1:54321/functions/v1";
    try {
      assert.deepEqual(workerOffice({ root: none, env: { SITE_URL: "https://office.example.com/os?x=1" }, plane: https }),
        { office_url: "https://office.example.com", source: "SITE_URL (environment)" });
      writeFileSync(join(none, ".env.production"), "SITE_URL=https://from-file.example.com\n");
      assert.equal(workerOffice({ root: none, env: {}, plane: https }).office_url, "https://from-file.example.com");
      assert.equal(workerOffice({ root: none, env: { SITE_URL: "https://from-env.example.com" }, plane: https }).office_url, "https://from-env.example.com");
      rmSync(join(none, ".env.production"));
      assert.equal(workerOffice({ root: none, env: { SITE_URL: "http://localhost:5173" }, plane: loop }).office_url, "http://localhost:5173");
      // Rule 11: missing, empty, malformed or of the other kind is a refusal, never an office.
      for (const env of [{}, { SITE_URL: "" }, { SITE_URL: "  " }]) {
        assert.match(String(workerOffice({ root: none, env, plane: https }).error), /names no office: set SITE_URL=/, JSON.stringify(env));
      }
      for (const [bad, plane] of [["http://office.example.com", https], ["not a url", https], ["http://localhost:5173", https], ["https://office.example.com", loop]]) {
        assert.match(String(workerOffice({ root: none, env: { SITE_URL: bad }, plane }).error), /is not an office for the plane/, `${bad} for ${plane}`);
      }
    } finally { rmSync(none, { recursive: true, force: true }); }
  });

  it("with a plane but no office, a deploy refuses by name before anything is packed", () => {
    const T = mkdtempSync(join(tmpdir(), "worker-nooffice-"));
    const saved = process.env.SITE_URL;
    delete process.env.SITE_URL;
    try {
      assert.throws(() => bundleWorker({ root: T, dist: join(T, "dist"), morningDir: MORNING, required: true, plane: "https://example-ref.supabase.co/functions/v1" }),
        /no office for the worker — this build names no office: set SITE_URL=.*refusing to deploy/);
      assert.equal(existsSync(join(T, "dist", "helper")), false, "a download was written with no office");
    } finally {
      if (saved !== undefined) process.env.SITE_URL = saved;
      rmSync(T, { recursive: true, force: true });
    }
  });

  it("with no plane, a deploy refuses by name and a plain build ships no download", () => {
    const T = mkdtempSync(join(tmpdir(), "worker-noplane-"));
    const saved = { u: process.env.VITE_SUPABASE_URL, f: process.env.VITE_SUPABASE_FUNCTIONS_URL };
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.VITE_SUPABASE_FUNCTIONS_URL;
    try {
      // root: T has no .env files, so nothing names a plane. Refused BEFORE any npm pack.
      assert.throws(() => bundleWorker({ root: T, dist: join(T, "dist"), morningDir: MORNING, required: true }),
        /no plane for the worker — this build names no plane: set VITE_SUPABASE_URL=.*refusing to deploy/);
      assert.equal(bundleWorker({ root: T, dist: join(T, "dist"), morningDir: MORNING, required: false }), null);
      assert.equal(existsSync(join(T, "dist", "helper")), false, "a download was written with no plane");
    } finally {
      if (saved.u !== undefined) process.env.VITE_SUPABASE_URL = saved.u;
      if (saved.f !== undefined) process.env.VITE_SUPABASE_FUNCTIONS_URL = saved.f;
      rmSync(T, { recursive: true, force: true });
    }
  });
});

describe("executed: the real zip's worker carries plane.json", { skip: canRun ? false : `needs ${MORNING} and zip/unzip (or ditto)` }, () => {
  it("the worker tarball in the download names exactly the build's plane", () => {
    const T = mkdtempSync(join(tmpdir(), "worker-plane-zip-"));
    try {
      const base = "https://example-ref.supabase.co/functions/v1";
      const office = "https://office.example.com";
      const zip = bundleWorker({ root: ROOT, dist: join(T, "dist"), morningDir: MORNING, required: true, plane: base, office });
      assert.ok(zip && existsSync(zip), "HARNESS FAILURE: no zip was built");
      const dl = join(T, "dl");
      mkdirSync(dl);
      if (existsSync("/usr/bin/ditto")) execFileSync("/usr/bin/ditto", ["-x", "-k", zip, dl]);
      else execFileSync("unzip", ["-q", zip, "-d", dl]);
      const tgz = join(dl, BUNDLE_DIR, WORKER_TGZ);
      assert.ok(existsSync(tgz), "the zip carries no worker");
      const x = join(T, "x");
      mkdirSync(x);
      execFileSync("tar", ["-xzf", tgz, "-C", x]);
      assert.ok(existsSync(join(x, "package", "bin", "morning.js")), "HARNESS FAILURE: the worker tarball has no morning");
      const plane = JSON.parse(readFileSync(join(x, "package", "plane.json"), "utf8"));
      assert.deepEqual(plane, { api_base: base, office_url: office });
      const listing = execFileSync("tar", ["-tzf", tgz], { encoding: "utf8" });
      assert.doesNotMatch(listing, /(^|\/)\._/m, "AppleDouble entries in the worker tarball");
    } finally { rmSync(T, { recursive: true, force: true }); }
  });
});
