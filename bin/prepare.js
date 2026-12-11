#!/usr/bin/env node
/**
 * 1) Copy base44/shared into each function that imports it (deploy constraint).
 * 2) Vite-build the React app into dist/.
 * 3) SPA shells for product routes (/login, /app, …).
 * 4) Overwrite / with the live v4 landing (film + hire cards). The old Base44
 *    landing stays on disk as archive (`legacy/html/index.landing.html`).
 * 5) Copy legal + /web assets.
 * 6) Zip the Connect download: helper + worker tarball (bin/bundle-worker.js).
 *
 * / must be the original landing — not the Vite shell. Product routes get their
 * own index.html shells so Base44/CF never fall back to the marketing page.
 */
import { readdir, mkdir, copyFile, readFile, writeFile, rm } from "node:fs/promises";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync, execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHARED = join(ROOT, "base44", "shared");
const FUNCTIONS = join(ROOT, "base44", "functions");
const DIST = join(ROOT, "dist");
const STEALTH = process.env.STEALTH === "1" || existsSync(join(ROOT, ".stealth"));

const files = (await readdir(SHARED)).filter((f) => f.endsWith(".js"));
const fns = (await readdir(FUNCTIONS, { withFileTypes: true })).filter((d) => d.isDirectory());

let copied = 0;
for (const fn of fns) {
  const dir = join(FUNCTIONS, fn.name);
  const sources = (await readdir(dir)).filter((f) => f.endsWith(".js"));

  let needs = false;
  for (const s of sources) {
    if ((await readFile(join(dir, s), "utf8")).includes('from "./shared/')) needs = true;
  }

  const dest = join(dir, "shared");
  if (!needs) {
    if (existsSync(dest)) await rm(dest, { recursive: true });
    continue;
  }

  await mkdir(dest, { recursive: true });
  for (const f of files) {
    await copyFile(join(SHARED, f), join(dest, f));
    copied++;
  }
}
console.log(`prepared: ${copied} file copies across ${fns.length} functions`);

/* Phase 5 — tip includes the unsigned helper. Vite copies public/ into dist/.
 *
 * THE BUILD RUNS NO GENERATOR THIS REPOSITORY DOES NOT CONTAIN.
 *
 * `public/helper/Connect This Mac.command` is tracked, is published to
 * dist/, and is the file a customer downloads and runs on their own machine.
 * The script that wrote it was `../scripts/build-macos-helper.sh` — the
 * PARENT of the checkout. Measured 2026-09-06: `ls scripts/build-macos-helper.sh`
 * → no such file; `ls ../scripts/build-macos-helper.sh` → present, 6668 bytes,
 * dated Aug 22.
 *
 * Until 2026-10-28 this step RAN that file whenever it existed, and announced
 * it. The deploy is built on the founder's Mac, where it exists, so the shipped
 * Connect script could be rewritten by code in no commit: hosted users would
 * download a file nobody can reproduce, review or roll back (production
 * blocker P6). Announcing it did not stop it.
 *
 * Now the only generator that runs is `scripts/build-macos-helper.sh` when it
 * is a regular file, resolves inside this checkout, is tracked by git and is
 * unmodified since HEAD. Anything else — the copy beside the checkout, a
 * symlink to it, an untracked or edited copy — is named and NOT run, and the
 * build ships the Connect script exactly as committed. A missing git, or a
 * tree that is not a git checkout, also means NOT run: every unknown answer
 * here falls to "not run", never to "run". Guarded by
 * test/the-build-never-runs-a-generator-from-outside-the-repository.test.js,
 * which runs this file. */
const helperInRepo = join(ROOT, "scripts", "build-macos-helper.sh");
const helperOutOfRepo = join(ROOT, "..", "scripts", "build-macos-helper.sh");
const helperCommand = join(ROOT, "public", "helper", "Connect This Mac.command");
/** Why the in-repo generator may not run, or "" when it may. */
function inRepoGeneratorRefusal() {
  const rel = "scripts/build-macos-helper.sh";
  try {
    if (lstatSync(helperInRepo).isSymbolicLink()) return "a symlink";
    if (!realpathSync(helperInRepo).startsWith(realpathSync(ROOT) + sep)) return "outside this checkout once resolved";
  } catch {
    return "unreadable";
  }
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", "--", rel], { cwd: ROOT, stdio: "ignore" });
  } catch {
    return "not tracked by git (or git could not say)";
  }
  try {
    execFileSync("git", ["diff", "--quiet", "HEAD", "--", rel], { cwd: ROOT, stdio: "ignore" });
  } catch {
    return "modified since HEAD (or git could not say)";
  }
  return "";
}
let helperRebuilt = false;
if (existsSync(helperInRepo)) {
  const refusal = inRepoGeneratorRefusal();
  if (refusal) {
    console.warn(
      `tip: scripts/build-macos-helper.sh is ${refusal}, and was NOT run.\n` +
        "     Only a tracked, unmodified generator inside this repository may rewrite the\n" +
        "     shipped 'Connect This Mac.command'. It ships exactly as committed.",
    );
  } else {
    execSync("bash scripts/build-macos-helper.sh", { cwd: ROOT, stdio: "inherit" });
    helperRebuilt = true;
    console.log("tip: helper generator scripts/build-macos-helper.sh (tracked, in this repository)");
  }
}
if (!helperRebuilt && existsSync(helperOutOfRepo)) {
  console.warn(
    "tip: a helper generator exists OUTSIDE this repository (../scripts/build-macos-helper.sh)\n" +
      "     and was NOT run. It is in no commit, so nothing it writes may reach customers.\n" +
      "     'Connect This Mac.command' ships exactly as committed. To regenerate it, move\n" +
      "     that script to scripts/build-macos-helper.sh and commit it.",
  );
}
if (!helperRebuilt) {
  console.warn(
    "tip: helper generator NOT run — 'Connect This Mac.command' ships as committed. The\n" +
      "     generator that produced that commit is not in this repository, so how the file\n" +
      "     was made before it was committed is Unknown.",
  );
}
if (!existsSync(helperCommand)) {
  console.warn("tip: helper command missing — Install will 404 until the helper is assembled");
} else {
  console.log("tip: helper command present");
}

/* Stamp the build so `health` can say which commit is running.
 *
 * Until 2026-09-04 there was no way to learn what production was serving.
 * An investigator had to guess action names and read the difference between
 * `400 unknown action` and `403 service token cannot X` — which works only
 * while the interesting change happens to add an action name, and could not
 * answer whether a specific security fix had shipped.
 *
 * Baked into the bundle rather than set as a project secret, because
 * `supabase functions deploy` and `supabase secrets set` are two independent
 * commands: deploy without re-setting the secret and `health` reports, with
 * total confidence, the commit that USED to be running. A literal compiled
 * into the bundle cannot drift from the bundle, because it is the bundle.
 *
 * Never invents a value. A SHA that does not match the hex shape leaves the
 * stamp empty, and `health` then reports `never_stamped` — which is true.
 * The checked-in value is empty and must stay empty: a commit cannot contain
 * its own hash, so any SHA committed here is the hash of an earlier commit,
 * and a lie from the next commit onward. `supabase/test/` pins that. */
const STAMP = join(ROOT, "supabase", "functions", "_shared", "build-stamp.ts");
/* Only a deploy stamps. `npm test` and `npm run build` run this same file, and
 * an unconditional stamp left the tree dirty on every run — which turns one
 * careless `git commit -a` into a committed SHA, and a SHA committed here is
 * the hash of an EARLIER commit: exactly the lie the stamp exists to prevent.
 * Guarding that with a test catches it after the fact; not writing it outside
 * a deploy means there is nothing to catch. */
const STAMPING = process.argv.includes("--stamp");
const STAMP_DIRTY = process.argv.includes("--stamp-dirty");
let buildSha = "";
if (!STAMPING) {
  console.log("build stamp: skipped — not a deploy (pass --stamp to stamp)");
} else {
/* A stamp taken from a dirty tree names a commit the plane is not running.
 *
 * Measured 2026-09-04, on this very mechanism, hours after it landed: a deploy
 * went out from a tree carrying uncommitted work, `--stamp` wrote HEAD, and
 * `health` then reported {"commit":"af0930c","stamped":true} while the plane
 * was actually serving af0930c PLUS that work — later committed as af3c0b6.
 * The marker exists to end "production cannot say what it is running". Without
 * this check it ends it the wrong way: production says a commit, `stamped:true`
 * asserts the answer is known, and the answer is wrong. Honest absence, which
 * is what it did before, was strictly better than a confident lie.
 *
 * The deeper problem the marker only made visible: a deploy from a dirty tree
 * puts code into production that exists in no commit, so nobody can check out
 * what is running. Refusing is the fix; the marker was the symptom.
 *
 * The stamp file itself is excluded — `--stamp` is about to write it, and its
 * own edit must not count as the dirt that blocks the deploy. */
const stampRel = "supabase/functions/_shared/build-stamp.ts";
let dirty = [];
try {
  dirty = execSync("git status --porcelain", { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !l.endsWith(stampRel));
} catch {
  dirty = ["(git status failed — treating the tree as dirty)"];
}
if (dirty.length && !STAMP_DIRTY) {
  console.error("");
  console.error("REFUSING TO STAMP: the tree has uncommitted work.");
  console.error("");
  for (const line of dirty.slice(0, 12)) console.error(`    ${line}`);
  if (dirty.length > 12) console.error(`    …and ${dirty.length - 12} more`);
  console.error("");
  console.error("  Deploying this puts code in production that exists in no commit,");
  console.error("  and the build marker would name a commit the plane is not running.");
  console.error("  Commit the work, or re-run with --stamp-dirty to deploy anyway —");
  console.error("  which leaves the marker ABSENT rather than wrong.");
  console.error("");
  process.exit(1);
}
if (dirty.length && STAMP_DIRTY) {
  console.log(`build stamp: NONE — ${dirty.length} uncommitted path(s), --stamp-dirty given.`);
  console.log("             health will report the marker absent, which is true:");
  console.log("             no commit describes what is being deployed.");
}
try {
  buildSha = execSync("git rev-parse --short HEAD", { cwd: ROOT, encoding: "utf8" }).trim();
} catch {
  buildSha = "";
}
if (dirty.length) buildSha = "";
if (!/^[0-9a-f]{7,40}$/.test(buildSha)) buildSha = "";
const buildAt = buildSha ? new Date().toISOString() : "";
/* All three literals are written on EVERY stamp, including the empty ones.
 *
 * The trap, named by the module's own author before this was written: a flag
 * set by one dirty deploy outlives it. Write only the two that changed, and a
 * later CLEAN deploy carrying a perfectly good sha still reports `dirty_tree`,
 * because the flag from the previous run is still sitting in the file. That is
 * the stale-marker defect this whole mechanism exists to prevent, wearing a new
 * face — so the clean arm writes "" to the dirty flag rather than leaving it
 * alone, and the dirty arm writes "" to both the sha and the time.
 *
 * `"1"` is the only spelling `build-stamp.ts` accepts as set. Anything else
 * falls back to `never_stamped`, which stays literally true: no stamp was
 * written. An unrecognised flag never upgrades a claim. */
const stampedDirty = dirty.length ? "1" : "";
await writeFile(
  STAMP,
  (await readFile(STAMP, "utf8"))
    .replace(/^const STAMPED_COMMIT = "[^"]*";$/m, `const STAMPED_COMMIT = "${buildSha}";`)
    .replace(/^const STAMPED_AT = "[^"]*";$/m, `const STAMPED_AT = "${buildAt}";`)
    .replace(/^const STAMPED_DIRTY = "[^"]*";$/m, `const STAMPED_DIRTY = "${stampedDirty}";`),
);
console.log(
  buildSha
    ? `build stamp: ${buildSha}`
    : dirty.length
      ? "build stamp: left absent — the tree was dirty, so no commit describes this deploy"
      : "build stamp: none — git gave no usable sha, health will say never_stamped",
);
}

console.log("vite build…");
execSync("npx vite build", { cwd: ROOT, stdio: "inherit" });

const spaRoutes = [
  "app", "login", "magic", "onboarding", "dashboard", "os",
  "settings", "billing-success", "reset-password", "gmail/callback", "github/callback",
  "formation",
];
const spaShell = await readFile(join(DIST, "index.html"), "utf8");
const STEALTH_STUB = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex, nofollow">
<meta http-equiv="refresh" content="0;url=/">
<title>sessiontwin</title>
<script>location.replace("/");</script>
</head>
<body></body>
</html>
`;
for (const route of spaRoutes) {
  await mkdir(join(DIST, route), { recursive: true });
  await writeFile(join(DIST, route, "index.html"), STEALTH ? STEALTH_STUB : spaShell);
}
await mkdir(join(DIST, "onboarding", "setup"), { recursive: true });
await writeFile(join(DIST, "onboarding", "setup", "index.html"), STEALTH ? STEALTH_STUB : spaShell);
console.log(`spa shells: ${spaRoutes.map((r) => "/" + r).join(" ")}${STEALTH ? " (stealth → /)" : ""}`);

// Landing at / — v4 look, or stealth placeholder when STEALTH=1.
const legacyLanding = join(
  ROOT,
  STEALTH ? join("legacy", "html", "index.stealth.html") : join("public", "clearline-landing-v4.html"),
);
if (!existsSync(legacyLanding)) {
  throw new Error(`missing ${legacyLanding}`);
}
let landing = await readFile(legacyLanding, "utf8");
if (!STEALTH) {
  landing = landing
    .replaceAll('href="./web/fonts.css"', 'href="/fonts.css"')
    .replaceAll('href="./login.html', 'href="/login')
    .replaceAll('href="./dashboard.html"', 'href="/os"')
    .replaceAll('href="./app.html"', 'href="/os"')
    .replaceAll('href="./web/ledger.html"', 'href="/web/ledger"')
    .replaceAll('href="./legal/', 'href="/legal/')
    .replaceAll('src="./marketing/', 'src="/marketing/')
    .replaceAll('from "./web/session.js"', 'from "/web/session.js"')
    .replaceAll("?next=./dashboard.html", "?next=/os")
    .replaceAll("?next=./app.html", "?next=/os");
}
// Base44 site hosting ignores Cloudflare `_redirects` and falls unknown paths
// (including /login) back to `/index.html`. Bounce to the real SPA shell so
// registration is reachable. CF still uses `_redirects` below.
const spaFallbackPaths = [...spaRoutes, "onboarding/setup"];
const spaFallbackBoot = `<script>(function(){var r=${JSON.stringify(spaFallbackPaths)};var p=location.pathname.replace(/\\/+$/,"")||"/";if(p==="/")return;var rel=p.replace(/^\\//,"");if(/\\/index\\.html$/i.test(rel))return;if(r.indexOf(rel)<0)return;location.replace("/"+rel+"/index.html"+location.search+location.hash);})();</script>`;
if (!STEALTH && !landing.includes("location.replace(\"/"+spaFallbackPaths[0]+"/index.html\"")) {
  // legacy landing has no <head> — inject right after charset
  if (landing.includes('<meta charset="utf-8">')) {
    landing = landing.replace(
      '<meta charset="utf-8">',
      `<meta charset="utf-8">\n${spaFallbackBoot}`,
    );
  } else {
    landing = spaFallbackBoot + landing;
  }
}
await writeFile(join(DIST, "index.html"), landing);
console.log(STEALTH ? "landing: STEALTH — minimal page at /" : "landing: v4 look at / (+ SPA fallback boot for Base44)");

/* Design archives do not ship.
 *
 * `public/*-look*.html` and `public/soft-look*.html` are the reference comps
 * the product's look was built from (src/styles/os-cursor.css names
 * soft-look-os.html as its source); the arcade, floor-game and the three
 * superseded landings are prototypes of the same kind. Vite copies public/
 * wholesale, so until 2026-09-17 sixteen of them were served live from dist/ —
 * full pages of invented company (two carrying the "$29" §38.1 forbids) that
 * only `/vision/*` had been bounced from. They stay on disk and
 * reachable under `npm run dev` (vite serves public/ directly); in dist/ each
 * becomes the same SIMULATED stub as the vision pages and gets a 302 in
 * `_redirects`, so Cloudflare never serves it and a host that ignores
 * `_redirects` still cannot show it as the company. The list is derived from
 * the directory, not written by hand — a new comp cannot slip past by being new.
 * test/design-archives-do-not-ship.test.js derives the same list and checks dist/. */
const DESIGN_ARCHIVE_HTML = (name) =>
  /\.html$/i.test(name) && (
    /(^|-)look(-|\.)/i.test(name) ||            // the look comps
    /^clearline-arcade-/i.test(name) ||           // arcade prototypes
    name === "floor-game.html" ||               // game prototype
    (/^clearline-landing(-v\d+)?\.html$/i.test(name) && name !== "clearline-landing-v4.html") // superseded landings
  );
const designArchives = (await readdir(join(ROOT, "public"))).filter(DESIGN_ARCHIVE_HTML).sort();

const stealthRedirects = [
  ...spaRoutes.flatMap((r) => [`/${r}    /    302`, `/${r}/   /    302`]),
  `/onboarding/setup    /    302`,
  `/onboarding/setup/   /    302`,
  `/web/ledger    /    302`,
  `/web/ledger/   /    302`,
  `/legal/*    /    302`,
  `/vision/*    /    302`,
  `/company-os-cursor-grade.html    /    302`,
  `/formation-v4.html    /    302`,
].join("\n") + "\n";

// Explicit route maps first — never send /login or /app to the marketing page.
const redirects = STEALTH ? stealthRedirects : [
  ...spaRoutes.flatMap((r) => [
    `/${r}    /${r}/index.html   200`,
    `/${r}/   /${r}/index.html   200`,
  ]),
  `/onboarding/setup    /onboarding/setup/index.html   200`,
  `/onboarding/setup/   /onboarding/setup/index.html   200`,
  `/web/ledger    /web/ledger/index.html   200`,
  `/web/ledger/   /web/ledger/index.html   200`,
  `/vision/*    /os    302`,
  `/company-os-cursor-grade.html    /os    302`,
  `/formation-v4.html    /os    302`,
  ...designArchives.map((name) => `/${name}    /os    302`),
].join("\n") + "\n";
await writeFile(join(DIST, "_redirects"), redirects);

// D5.5 — do not ship vision HQ / orphan HTML as the company. Source files stay
// on disk (labelled fiction, git history intact). Dist gets a redirect stub so
// Cloudflare serving the file still cannot look like a live company.
const FICTION_STUB = STEALTH ? STEALTH_STUB : `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0;url=/os">
<title>SIMULATED — not your company</title>
<script>location.replace("/os");</script>
</head>
<body>
<p role="alert" style="font:600 18px/1.4 system-ui;padding:24px;background:#8a5a00;color:#fff">
SIMULATED / FICTION — this was a design prototype, not your company.
<a href="/os" style="color:#fff">Open Company OS →</a>
</p>
</body>
</html>
`;
const { FICTION_HTML_PATHS } = await import("../src/lib/founder-home.js");
for (const urlPath of FICTION_HTML_PATHS) {
  const dest = join(DIST, urlPath.replace(/^\//, ""));
  if (existsSync(dest)) await writeFile(dest, FICTION_STUB);
}
console.log(`fiction stubs: ${FICTION_HTML_PATHS.length} vision/orphan HTML → /os`);

for (const name of designArchives) {
  const dest = join(DIST, name);
  if (existsSync(dest)) await writeFile(dest, FICTION_STUB);
}
console.log(`design archives: ${designArchives.length} look comps / prototypes → /os`);


async function copyTree(from, to, accept = () => true) {
  await mkdir(to, { recursive: true });
  for (const e of await readdir(from, { withFileTypes: true })) {
    if (e.isDirectory()) await copyTree(join(from, e.name), join(to, e.name), accept);
    else if (accept(e.name)) await copyFile(join(from, e.name), join(to, e.name));
  }
}

if (existsSync(join(ROOT, "legal"))) {
  await copyTree(join(ROOT, "legal"), join(DIST, "legal"),
    (name) => !STEALTH && (name.endsWith(".html") || name.endsWith(".css")));
}
if (existsSync(join(ROOT, "public", "legal"))) {
  await copyTree(join(ROOT, "public", "legal"), join(DIST, "legal"),
    (name) => !STEALTH && (name.endsWith(".html") || name.endsWith(".css")));
}

await mkdir(join(DIST, "base44", "shared"), { recursive: true });
for (const f of files) {
  await copyFile(join(SHARED, f), join(DIST, "base44", "shared", f));
}

await mkdir(join(DIST, "web"), { recursive: true });
for (const name of [
  "store.js", "connect.js", "session.js", "api.js", "safe-url.js",
  "public-read.js", "demo-script.js", "shell-header.js", "fonts.css", "shell.css",
]) {
  const src = join(ROOT, "web", name);
  if (!existsSync(src)) continue;
  let body = await readFile(src, "utf8");
  if (name === "fonts.css") body = body.replaceAll("url(./fonts/", "url(/fonts/");
  await writeFile(join(DIST, "web", name), body);
  if (name === "fonts.css") await writeFile(join(DIST, "fonts.css"), body);
}

if (!STEALTH && existsSync(join(ROOT, "web", "ledger.html"))) {
  await mkdir(join(DIST, "web", "ledger"), { recursive: true });
  let ledger = await readFile(join(ROOT, "web", "ledger.html"), "utf8");
  ledger = ledger
    .replaceAll('href="./fonts.css"', 'href="/fonts.css"')
    .replaceAll("from \"../base44/shared/", "from \"/base44/shared/")
    .replaceAll("from './", "from '/web/")
    .replaceAll('href="../index.html"', 'href="/"')
    .replaceAll('href="/index.html"', 'href="/"');
  await writeFile(join(DIST, "web", "ledger", "index.html"), ledger);
}

/* 6) The Connect download: helper + worker tarball in one zipped folder.
 * A deploy (--stamp) refuses to go out without it; see bin/bundle-worker.js. */
const { bundleWorker } = await import("./bundle-worker.js");
// Every script that publishes dist/ must carry the bundle, or its Install link
// 404s: `--stamp` (deploy, deploy:ci) and `--require-worker-bundle` (the two
// deploy scripts that do not stamp). A plain build or test run only warns.
bundleWorker({ root: ROOT, dist: DIST, required: STAMPING || process.argv.includes("--require-worker-bundle") });

/* 7) The sign-in plane is baked in at build time. A deploy build without it
 * signs nobody in (2026-09-29); see bin/build-env-check.js. */
const { checkBuiltSupabaseConfig } = await import("./build-env-check.js");
const { stampDeployedHeaders } = await import("./deployed-csp.js");
try {
  const plane = checkBuiltSupabaseConfig({ dist: DIST, required: STAMPING || process.argv.includes("--require-worker-bundle"), root: ROOT });
  console.log(plane.ok
    ? `sign-in plane: ${plane.chunk} names the Supabase project`
    : "sign-in plane: NOT configured in this build (fine for tests; a deploy build refuses)");
  /* 7b) The deployed CSP's connect-src names that plane's exact origin — never
   * `https://*.supabase.co` (SEC-36); see bin/deployed-csp.js. */
  const csp = stampDeployedHeaders({ dist: DIST, root: ROOT, required: STAMPING || process.argv.includes("--require-worker-bundle") });
  for (const w of csp.warnings) console.warn(`csp: ${w}`);
  console.log(csp.origins.length
    ? `csp: dist/_headers connect-src names ${csp.origins.join(" ")}`
    : "csp: dist/_headers connect-src names no sign-in plane (the safe default; no wildcard)");
} catch (e) {
  console.error(`\n${e.message}\n`);
  process.exit(1);
}

if (STEALTH) {
  await writeFile(join(DIST, "robots.txt"), "User-agent: *\nDisallow: /\n");
  console.log("stealth: robots.txt → Disallow all");
}

console.log(STEALTH
  ? "site: dist/ — STEALTH mode (public routes blocked)"
  : "site: dist/ — original landing at / + React SPA shells for product routes");
