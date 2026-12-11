/**
 * The download a stranger gets from "Connect this Mac": one zipped folder
 * holding the helper and the worker it installs.
 *
 *     SessionTwin Connect/
 *       Connect This Mac.command     public/helper/, with the worker's sha256
 *                                    written into its EXPECTED_WORKER_SHA256 line
 *       sessiontwin-worker.tgz       `npm pack` of packages/morning, stwin bundled
 *
 * Until 2026-09-23 the helper could only start a worker already on the Mac,
 * so no Mac but the founder's could ever connect. The helper now installs the
 * tarball beside it into ~/.sessiontwin/worker, offline.
 *
 * The worker's source is packages/morning (its own repository until 2026-10-30). `npm pack` runs its
 * `prepack`, which is `vendor-stwin.js --check`: a tarball carrying a stale
 * stwin is refused there rather than shipped here.
 *
 * `required` is true on a deploy. A deploy without the worker would publish an
 * Install link that 404s, so it stops instead; a plain build only warns.
 *
 * THE WORKER'S PLANE TRAVELS IN THE DOWNLOAD, NOT IN EITHER SOURCE (2026-10-24).
 * morning has no default plane any more (morning/lib/plane.js): with nothing
 * configured, `morning companion` — what the helper starts — refuses by name.
 * A downloaded worker has nothing in its environment, so the download names its
 * plane in `plane.json` beside the worker's package.json. It is the plane THIS
 * office build talks to, resolved the way the office resolves it
 * (src/lib/supabase-os-client.js `supabaseFunctionsBase`): an absolute
 * VITE_SUPABASE_FUNCTIONS_URL, else VITE_SUPABASE_URL + /functions/v1, from the
 * environment or the build's .env files. So the companion is pinned to the very
 * base the connect page sends as `api_base`, and the ref lives in the build's
 * configuration only. No plane: a deploy refuses, a plain build warns and ships
 * no Install link (a worker that connects no Mac is not a download).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, copyFileSync, chmodSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageDir } from "./packages.mjs";

export const BUNDLE_DIR = "SessionTwin Connect";
export const BUNDLE_ZIP = "SessionTwin-Connect.zip";
export const WORKER_TGZ = "sessiontwin-worker.tgz";
export const HELPER_NAME = "Connect This Mac.command";

/** The .env files a production Vite build reads, lowest precedence first (the environment beats all). */
const ENV_FILES = [".env", ".env.production", ".env.local", ".env.production.local"];

function readEnvFiles(root) {
  const out = {};
  for (const name of ENV_FILES) {
    let text;
    try { text = readFileSync(join(root, name), "utf8"); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m) continue;
      out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  return out;
}

/**
 * One build setting as a production Vite build would see it: the environment
 * first, then the .env files. `{ v, from }` names the value and where it came
 * from, or null when it is unset. Shared with bin/build-env-check.js, so a
 * refusal there can say what the build was given (K2, 2026-10-29).
 */
export function buildSetting({ root, env = process.env } = {}, key) {
  const v = String(env?.[key] ?? "").trim();
  if (v) return { v, from: `${key} (environment)` };
  const files = root ? readEnvFiles(root) : {};
  const f = String(files[key] ?? "").trim();
  return f ? { v: f, from: `${key} (.env file)` } : null;
}

/** https anywhere, or http on this machine (a self-hosted plane). The base without a trailing slash, or "". */
function planeAddress(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  let u;
  try { u = new URL(s); } catch { return ""; }
  if (u.protocol === "https:" || (u.protocol === "http:" && /^(localhost|127\.0\.0\.1)$/i.test(u.hostname))) {
    return s.replace(/\/+$/, "");
  }
  return "";
}

/**
 * The plane this office build talks to, as the worker in its download must name it.
 * @returns {{ api_base: string, source: string } | { error: string }}
 */
export function workerPlane({ root, env = process.env } = {}) {
  const files = root ? readEnvFiles(root) : {};
  const pick = (k) => {
    const v = String(env?.[k] ?? "").trim();
    return v ? { v, from: `${k} (environment)` } : (String(files[k] ?? "").trim() ? { v: String(files[k]).trim(), from: `${k} (.env file)` } : null);
  };
  const explicit = pick("VITE_SUPABASE_FUNCTIONS_URL");
  if (explicit && /^https?:\/\//i.test(explicit.v)) {
    const base = planeAddress(explicit.v);
    return base ? { api_base: base, source: explicit.from } : { error: `${explicit.from} = ${JSON.stringify(explicit.v)} is not a plane address (https, or http on this machine)` };
  }
  const url = pick("VITE_SUPABASE_URL");
  if (url) {
    const base = planeAddress(`${url.v.replace(/\/+$/, "")}/functions/v1`);
    return base ? { api_base: base, source: url.from } : { error: `${url.from} = ${JSON.stringify(url.v)} is not a plane address (https, or http on this machine)` };
  }
  return { error: "this build names no plane: set VITE_SUPABASE_URL=https://<project-ref>.supabase.co "
    + "(or VITE_SUPABASE_FUNCTIONS_URL) in the build environment or .env.local — the same setting the office itself is built with" };
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1)$/i;

/**
 * The office the worker's plane.json names beside the plane (2026-10-25).
 * No Mac linked before 2026-10-24 recorded its office, and morning does not
 * guess that a Supabase plane is the hosted one (morning/lib/office-link.js),
 * so an upgraded worker learns its office from here or not at all. It is the
 * origin of SITE_URL — the office's own address, the value the plane's
 * SITE_URL secret holds (docs/DEPLOY-CONFIG.md) — from the environment or the
 * build's .env files, and of the plane's own kind: a loopback office for a
 * loopback plane, https otherwise.
 * @returns {{ office_url: string, source: string } | { error: string }}
 */
export function workerOffice({ root, env = process.env, plane } = {}) {
  const files = root ? readEnvFiles(root) : {};
  const v = String(env?.SITE_URL ?? "").trim();
  const picked = v ? { v, from: "SITE_URL (environment)" }
    : (String(files.SITE_URL ?? "").trim() ? { v: String(files.SITE_URL).trim(), from: "SITE_URL (.env file)" } : null);
  if (!picked) {
    return { error: "this build names no office: set SITE_URL=https://<your-site> in the build environment or .env.local "
      + "— the office's own address, the same value as the plane's SITE_URL secret" };
  }
  let o;
  let p;
  try { o = new URL(picked.v); } catch { o = null; }
  try { p = new URL(String(plane || "")); } catch { p = null; }
  const local = Boolean(p && LOOPBACK_HOST.test(p.hostname));
  const ok = o && (o.protocol === "https:" || o.protocol === "http:")
    && LOOPBACK_HOST.test(o.hostname) === local
    && (local || o.protocol === "https:");
  if (!ok) return { error: `${picked.from} = ${JSON.stringify(picked.v)} is not an office for the plane ${plane} (https, or loopback for a loopback plane)` };
  return { office_url: o.origin, source: picked.from };
}

/** Put `plane.json` into an npm tarball's package/, in place. */
function addPlaneToTarball(tgz, plane, stage) {
  const x = join(stage, "repack");
  mkdirSync(x);
  execFileSync("tar", ["-xzf", tgz, "-C", x]);
  if (!existsSync(join(x, "package", "package.json"))) throw new Error("the tarball has no package/package.json");
  if (existsSync(join(x, "package", "plane.json"))) throw new Error("the packed worker already carries a plane.json (a stray one in the morning checkout?)");
  const body = { api_base: plane.api_base, ...(plane.office_url ? { office_url: plane.office_url } : {}) };
  writeFileSync(join(x, "package", "plane.json"), `${JSON.stringify(body, null, 2)}\n`);
  rmSync(tgz);
  // COPYFILE_DISABLE: macOS tar would otherwise add ._ AppleDouble entries.
  execFileSync("tar", ["-czf", tgz, "-C", x, "package"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  rmSync(x, { recursive: true, force: true });
}

/** The placeholder line in public/helper/Connect This Mac.command that the bundle fills (SEC-08). */
export const CHECKSUM_PLACEHOLDER = 'EXPECTED_WORKER_SHA256=""';

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * The helper's text with the worker's sha256 written into its one placeholder
 * line. Throws when the placeholder is not there exactly once — a helper that
 * would install an unchecked tarball is not shipped.
 */
export function withWorkerChecksum(helperText, sha256) {
  if (!/^[0-9a-f]{64}$/.test(String(sha256))) throw new Error(`not a sha256: ${JSON.stringify(sha256)}`);
  const lines = String(helperText).split("\n");
  const at = lines.flatMap((l, i) => (l === CHECKSUM_PLACEHOLDER ? [i] : []));
  if (at.length !== 1) {
    throw new Error(`the helper must carry the line ${CHECKSUM_PLACEHOLDER} exactly once (found ${at.length}) — refusing to ship a helper that installs an unchecked worker`);
  }
  lines[at[0]] = `EXPECTED_WORKER_SHA256="${sha256}"`;
  return lines.join("\n");
}

export function bundleWorker({ root, dist, morningDir = packageDir("morning", root), required = false, plane = undefined, office = undefined }) {
  const refuse = (why) => {
    if (required) throw new Error(`worker bundle: ${why} — refusing to deploy an Install link that cannot install`);
    console.warn(`tip: worker bundle NOT built — ${why}. The Install link will 404 in this dist/.`);
    return null;
  };
  // The plane first: a download whose worker names none connects no Mac.
  const named = plane === undefined ? workerPlane({ root }) : (planeAddress(plane) ? { api_base: planeAddress(plane), source: "the caller" } : { error: `plane ${JSON.stringify(plane)} is not a plane address` });
  if (named.error) return refuse(`no plane for the worker — ${named.error}`);
  // The office beside it: a deploy without one refuses; a plain build warns and
  // ships a plane.json that names no office.
  const officed = office === undefined
    ? workerOffice({ root, plane: named.api_base })
    : workerOffice({ env: { SITE_URL: office }, plane: named.api_base });
  if (officed.error) {
    if (required) return refuse(`no office for the worker — ${officed.error}`);
    console.warn(`tip: the worker's plane.json names NO office — ${officed.error}. A Mac linked before 2026-10-24 that installs this download prints its plane instead of its dashboard, and \`morning upgrade\` refuses.`);
  } else {
    named.office_url = officed.office_url;
  }

  const helper = join(root, "public", "helper", HELPER_NAME);
  if (!existsSync(helper)) return refuse(`${helper} is missing`);
  if (!existsSync(join(morningDir, "package.json"))) return refuse(`no morning package at ${morningDir}`);

  const stage = mkdtempSync(join(tmpdir(), "sessiontwin-bundle-"));
  try {
    let packed;
    try {
      packed = execFileSync("npm", ["pack", "--silent", "--pack-destination", stage], {
        cwd: morningDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim().split("\n").pop();
    } catch (e) {
      // A stale vendored stwin (prepack), no node_modules, no npm: a build
      // warns, a deploy refuses — never an unexplained crash of prepare.js.
      const why = String(e?.stderr || e?.message || e).trim().split("\n").slice(-3).join(" ").slice(0, 300);
      return refuse(`npm pack in ${morningDir} failed: ${why}`);
    }
    const tgz = join(stage, packed);
    if (!packed || !existsSync(tgz)) return refuse(`npm pack printed "${packed}" and produced no tarball`);
    try {
      addPlaneToTarball(tgz, named, stage);
    } catch (e) {
      return refuse(`naming the worker's plane in its tarball failed: ${String(e?.message || e).slice(0, 200)}`);
    }

    const folder = join(stage, BUNDLE_DIR);
    mkdirSync(folder);
    // SEC-08: the download's helper carries the sha256 of THIS tarball, and
    // installs nothing else. The source helper's placeholder is filled here.
    let helperText;
    try {
      helperText = withWorkerChecksum(readFileSync(helper, "utf8"), sha256File(tgz));
    } catch (e) {
      return refuse(String(e?.message || e).slice(0, 300));
    }
    writeFileSync(join(folder, HELPER_NAME), helperText);
    chmodSync(join(folder, HELPER_NAME), 0o755);
    copyFileSync(tgz, join(folder, WORKER_TGZ));

    const outDir = join(dist, "helper");
    mkdirSync(outDir, { recursive: true });
    const zip = join(outDir, BUNDLE_ZIP);
    rmSync(zip, { force: true });
    // ditto keeps the execute bit the way Finder's Archive Utility expects;
    // zip is the fallback where ditto does not exist (Linux CI).
    try {
      if (existsSync("/usr/bin/ditto")) {
        execFileSync("/usr/bin/ditto", ["-c", "-k", "--norsrc", "--noextattr", "--keepParent", folder, zip]);
      } else {
        execFileSync("zip", ["-q", "-r", zip, BUNDLE_DIR], { cwd: stage });
      }
    } catch (e) {
      return refuse(`zipping the bundle failed: ${String(e?.message || e).slice(0, 200)}`);
    }
    if (!existsSync(zip)) return refuse("the zip was not written");
    console.log(`tip: worker bundle ${join("dist", "helper", BUNDLE_ZIP)} (${readdirSync(folder).join(" + ")}; worker plane ${named.api_base}, from ${named.source}; office ${named.office_url || "none"})`);
    return zip;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
