/**
 * THE COMPANY OS ON A PHONE — AND THE ONE THING IT MAY NEVER DO THERE.
 *
 * The founder's success test is "I can take control of everything, even from my
 * phone, from the app." The mobile layout already existed and was good; what did
 * not exist was any of what makes a web page an app — no manifest, no icons, no
 * service worker anywhere in the repo. This file pins the installable half.
 *
 * It also pins the half that could quietly destroy the product. A service worker
 * is a cache that answers on the app's behalf. If it ever answers for the Brief,
 * the Needs You count, a mission status or a health probe, the founder is shown
 * a company that no longer exists — the exact failure THE-COMPANY.md §38 and
 * docs/NOW.md §3 forbid, from the one component whose whole nature is to serve
 * yesterday. So the cache policy is not read here, it is EXECUTED here: the
 * block is lifted out of public/sw.js and run against real URLs.
 *
 * Nothing in this slice may claim offline capability, background sync or
 * notifications. None of those exist. That is asserted too.
 *
 * Mutation: point start_url away from /os, delete an icon, drop the manifest
 * link from the shell, let `/functions/` or the Supabase host become cacheable,
 * cache a navigation, or add a `push` / `sync` listener to sw.js → red.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = join(ROOT, "public");
const DIST = join(ROOT, "dist");

const MANIFEST_PATH = join(PUBLIC, "manifest.webmanifest");
const SW_PATH = join(PUBLIC, "sw.js");

const manifestSrc = readFileSync(MANIFEST_PATH, "utf8");
const swSrc = readFileSync(SW_PATH, "utf8");
const shellHtml = readFileSync(join(ROOT, "index.html"), "utf8");
const mainJsx = readFileSync(join(ROOT, "src", "main.jsx"), "utf8");
const pwaSrc = readFileSync(join(ROOT, "src", "lib", "pwa.js"), "utf8");

/** The project host the SPA talks to — see vite.config.js. */
const SUPABASE_HOST = "exampleprojectref000.supabase.co"; // any project host; the SPA's is configuration
const APP_ORIGIN = "https://sessiontwin.ai";

/* ------------------------------------------------------------------ manifest */

describe("the manifest is real and points at the Company OS", () => {
  it("is valid JSON", () => {
    assert.doesNotThrow(() => JSON.parse(manifestSrc), "manifest.webmanifest is not valid JSON");
  });

  const manifest = JSON.parse(manifestSrc);

  it("carries every field an install needs", () => {
    for (const field of [
      "name", "short_name", "start_url", "scope", "display",
      "background_color", "theme_color", "icons",
    ]) {
      assert.ok(
        manifest[field] !== undefined && manifest[field] !== "",
        `manifest is missing ${field}`,
      );
    }
    assert.equal(manifest.name, "SessionTwin");
    assert.equal(manifest.display, "standalone");
  });

  it("opens the Company OS, not the marketing landing", () => {
    // A home-screen tap that lands on / is a brochure, not the company.
    assert.equal(manifest.start_url, "/os");
    assert.equal(manifest.scope, "/");
  });

  it("uses the app's own colours, not an invented palette", () => {
    const osCss = readFileSync(join(ROOT, "src", "styles", "os-cursor.css"), "utf8");
    for (const colour of [manifest.background_color, manifest.theme_color]) {
      assert.match(colour, /^#[0-9a-f]{6}$/i, `${colour} is not a hex colour`);
      assert.ok(
        osCss.toLowerCase().includes(colour.toLowerCase()),
        `${colour} appears nowhere in os-cursor.css — the manifest invented a palette`,
      );
    }
  });

  it("makes no claim the product has not earned", () => {
    const words = JSON.stringify(manifest).toLowerCase();
    for (const banned of [
      "offline", "background sync", "notification", "push",
      "close your laptop", "overnight", "walk away",
    ]) {
      assert.ok(!words.includes(banned), `manifest claims "${banned}"`);
    }
  });
});

/* --------------------------------------------------------------------- icons */

/** Read width/height straight out of a PNG IHDR — proves it is a real raster. */
function readPngSize(path) {
  const buf = readFileSync(path);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.subarray(0, 8).equals(signature), `${path} is not a PNG`);
  assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR", `${path} has no IHDR`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("the icons the manifest promises exist on disk", () => {
  const manifest = JSON.parse(manifestSrc);

  it("every declared icon is a file", () => {
    assert.ok(manifest.icons.length > 0, "manifest declares no icons");
    for (const icon of manifest.icons) {
      assert.ok(icon.src.startsWith("/"), `${icon.src} is not an absolute path`);
      const onDisk = join(PUBLIC, icon.src.replace(/^\//, ""));
      assert.ok(existsSync(onDisk), `manifest promises ${icon.src} and it is not on disk`);
    }
  });

  it("every declared PNG really is that many pixels", () => {
    for (const icon of manifest.icons) {
      if (icon.type !== "image/png") continue;
      const onDisk = join(PUBLIC, icon.src.replace(/^\//, ""));
      const [w, h] = icon.sizes.split("x").map(Number);
      const actual = readPngSize(onDisk);
      assert.deepEqual(
        actual, { width: w, height: h },
        `${icon.src} declares ${icon.sizes} but is ${actual.width}x${actual.height}`,
      );
    }
  });

  it("ships 192 and 512 in both any and maskable", () => {
    const byPurpose = (purpose) => manifest.icons
      .filter((i) => String(i.purpose || "any").split(/\s+/).includes(purpose))
      .map((i) => i.sizes);
    for (const purpose of ["any", "maskable"]) {
      for (const size of ["192x192", "512x512"]) {
        assert.ok(
          byPurpose(purpose).includes(size),
          `no ${size} icon with purpose ${purpose} — installs fall back to a screenshot`,
        );
      }
    }
  });

  it("ships the 180px apple-touch-icon iOS needs", () => {
    const apple = join(PUBLIC, "icons", "apple-touch-icon-180.png");
    assert.ok(existsSync(apple), "no apple-touch-icon-180.png");
    assert.deepEqual(readPngSize(apple), { width: 180, height: 180 });
  });
});

/* ---------------------------------------------------------------- the shell */

describe("every SPA shell offers the install", () => {
  it("links the manifest and the apple-touch-icon", () => {
    assert.match(shellHtml, /<link[^>]+rel="manifest"[^>]+href="\/manifest\.webmanifest"/);
    assert.match(shellHtml, /<link[^>]+rel="apple-touch-icon"[^>]+href="(\/icons\/[^"]+)"/);
    const href = shellHtml.match(/rel="apple-touch-icon"[^>]+href="(\/icons\/[^"]+)"/)[1];
    assert.ok(
      existsSync(join(PUBLIC, href.replace(/^\//, ""))),
      `index.html links ${href} and it is not on disk`,
    );
  });

  it("carries the meta iOS needs to open standalone", () => {
    assert.match(shellHtml, /name="apple-mobile-web-app-capable"\s+content="yes"/);
    assert.match(shellHtml, /name="apple-mobile-web-app-status-bar-style"/);
    assert.match(shellHtml, /name="theme-color"/);
  });
});

/* ------------------------------------------------- the honesty bound, executed */

/**
 * Lift the cache-policy block out of sw.js and run it. Importing the worker is
 * not possible in Node (it is a classic worker script that reaches for `self`
 * and `caches` at top level), and grepping a comment proves nothing — so the
 * decision function itself is executed against real URLs.
 */
function loadCachePolicy() {
  const begin = swSrc.indexOf("/* --- BEGIN cache policy");
  const end = swSrc.indexOf("/* --- END cache policy");
  assert.ok(begin >= 0, "sw.js has no BEGIN cache policy marker");
  assert.ok(end > begin, "sw.js cache policy block is unterminated");
  const body = swSrc.slice(begin, end);
  assert.match(body, /function isCompanyState/, "policy block does not define isCompanyState");
  assert.match(body, /function isShellAsset/, "policy block does not define isShellAsset");
  // eslint-disable-next-line no-new-func
  return new Function("self", `${body}\nreturn { isCompanyState, isShellAsset };`)({
    location: { origin: APP_ORIGIN },
  });
}

describe("the worker refuses to cache the company", () => {
  const { isCompanyState, isShellAsset } = loadCachePolicy();
  const url = (href) => new URL(href, APP_ORIGIN);

  it("treats every /functions/ path as company state", () => {
    for (const path of [
      "/functions/v1/os-state",
      "/functions/v1/brief",
      "/functions/v1/needs-you?workspace=1",
      "/functions/v1/health",
      "/functions",
    ]) {
      assert.equal(isCompanyState(url(path)), true, `${path} is not treated as company state`);
      assert.equal(isShellAsset(url(path)), false, `${path} would be cached`);
    }
  });

  it("treats the Supabase host as company state", () => {
    for (const href of [
      `https://${SUPABASE_HOST}/functions/v1/os-state`,
      `https://${SUPABASE_HOST}/rest/v1/missions`,
      `https://${SUPABASE_HOST}/auth/v1/token`,
    ]) {
      assert.equal(isCompanyState(url(href)), true, `${href} is not treated as company state`);
      assert.equal(isShellAsset(url(href)), false, `${href} would be cached`);
    }
  });

  it("treats every other origin as company state too", () => {
    // Default-deny: a host nobody thought about must not become cacheable.
    assert.equal(isCompanyState(url("https://example.invalid/assets/index-abc.js")), true);
    assert.equal(isShellAsset(url("https://example.invalid/assets/index-abc.js")), false);
  });

  it("caches only immutable build output", () => {
    for (const path of [
      "/assets/index-B7kd9f.js",
      "/assets/index-9a1c2d.css",
      "/fonts/Inter-Regular.woff2",
      "/icons/icon-512.png",
      "/manifest.webmanifest",
    ]) {
      assert.equal(isShellAsset(url(path)), true, `${path} should be a cacheable shell asset`);
    }
  });

  it("never caches an HTML shell, so a deploy is always picked up", () => {
    for (const path of ["/", "/os", "/os/index.html", "/settings/", "/index.html"]) {
      assert.equal(isShellAsset(url(path)), false, `${path} would be served stale after a deploy`);
    }
  });
});

describe("the worker's structure matches its policy", () => {
  it("bails out on company state before it can respond", () => {
    const fetchHandler = swSrc.slice(swSrc.indexOf('addEventListener("fetch"'));
    const bail = fetchHandler.indexOf("if (isCompanyState(url)) return;");
    const firstRespond = fetchHandler.indexOf("respondWith");
    assert.ok(bail > 0, "the fetch handler has no company-state bail-out");
    assert.ok(
      firstRespond > bail,
      "the fetch handler can respond before it checks for company state",
    );
  });

  it("guards its one and only cache write", () => {
    const writes = swSrc.match(/cache\.put\(/g) || [];
    assert.equal(writes.length, 1, `sw.js has ${writes.length} cache writes; expected exactly 1`);
    assert.ok(
      swSrc.indexOf("if (!isShellAsset(url)) return;") < swSrc.indexOf("cache.put("),
      "the cache write is not behind the isShellAsset gate",
    );
  });

  it("declares no capability the product does not have", () => {
    // `sync` / `periodicsync` remain unclaimed: nothing in this product does
    // work while the app is closed, and a listener is a claim.
    for (const listener of ["sync", "periodicsync"]) {
      assert.ok(
        !new RegExp(`addEventListener\\(\\s*["']${listener}["']`).test(swSrc),
        `sw.js registers a "${listener}" listener — that capability is not proven`,
      );
    }
    // No offline fallback page: an offline phone gets the browser's honest error.
    assert.ok(
      !/caches\.match\(\s*["']\/(index\.html)?["']/.test(swSrc),
      "sw.js has an offline shell fallback — that is an offline claim",
    );
  });

  /* Push IS claimed now — the Edge function, the VAPID keys and the
   * subscription table exist (supabase/test/push.test.mjs proves the crypto by
   * decrypting what it sends). So the assertion flips from "this must not
   * exist" to "this exists and does exactly this, and no more". */
  it("the buzz opens the app and never answers for them", () => {
    for (const listener of ["push", "notificationclick"]) {
      assert.ok(
        new RegExp(`addEventListener\\(\\s*["']${listener}["']`).test(swSrc),
        `sw.js is missing its "${listener}" listener`,
      );
    }
    // §7: there is ONE door onto the founder's judgement. A notification action
    // button would be a second one — tapping it would answer an approval from
    // the lock screen, with no mission, no evidence, and no way to review.
    assert.ok(!/\bactions\s*:/.test(swSrc),
      "sw.js declares notification actions — a notification may open, never decide");
    for (const verb of ["approve", "deny", "fetch(", "cache.put"]) {
      const pushBlock = swSrc.slice(swSrc.indexOf('addEventListener("push"'));
      assert.ok(!pushBlock.includes(verb),
        `the push handler reaches for "${verb}" — it may only render what it was sent`);
    }
    // A notification is not a Verdict (§21). The only string this file mints is
    // the fallback, and it may not congratulate anyone.
    const minted = swSrc.slice(swSrc.indexOf("PUSH_FALLBACK"), swSrc.indexOf("addEventListener(\"push\""));
    assert.doesNotMatch(minted, /\b(pass|passed|verified|done|complete|success)\b/i,
      "the fallback notification claims an outcome");
  });

  it("fetches nothing from a CDN and imports no dependency", () => {
    assert.ok(!/importScripts/.test(swSrc), "sw.js pulls in an external script");
    assert.ok(!/https?:\/\//.test(swSrc.replace(/^\s*\*.*$/gm, "")), "sw.js references a URL");
    assert.ok(!/^import\s/m.test(swSrc), "sw.js imports a module");
  });
});

/* ------------------------------------------------------------------- wiring */

describe("registration is wired, and only where it is safe", () => {
  it("main.jsx boots the PWA", () => {
    assert.match(mainJsx, /from "\.\/lib\/pwa\.js"/);
    assert.match(mainJsx, /initPwa\(\)/);
  });

  it("pwa.js exports the surface the OS needs", () => {
    for (const name of [
      "registerServiceWorker", "unregisterServiceWorkers", "isStandalone",
      "captureInstallPrompt", "promptInstall", "canPromptInstall", "initPwa",
    ]) {
      assert.match(pwaSrc, new RegExp(`export (async )?function ${name}\\b`), `pwa.js has no ${name}`);
    }
  });

  it("registers only on a production build", () => {
    assert.match(pwaSrc, /import\.meta\.env\?\.PROD/);
    assert.match(pwaSrc, /if \(!isProductionBuild\(\)\) return null;/);
  });

  it("clears a leftover worker in dev, so dev never serves a stale bundle", () => {
    assert.match(pwaSrc, /unregisterServiceWorkers/);
    const init = pwaSrc.slice(pwaSrc.indexOf("export async function initPwa"));
    assert.match(init, /!isProductionBuild\(\)[\s\S]*unregisterServiceWorkers\(\)/);
  });

  it("is importable with no DOM and does nothing there", async () => {
    const pwa = await import("../src/lib/pwa.js");
    assert.equal(pwa.isStandalone(), false);
    assert.equal(pwa.canPromptInstall(), false);
    assert.equal(await pwa.registerServiceWorker(), null);
    assert.deepEqual(await pwa.initPwa(), { registered: false, unregistered: 0 });
  });

  it("adds no runtime dependency", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    for (const name of Object.keys(pkg.dependencies)) {
      assert.ok(
        !/workbox|pwa|manifest/i.test(name),
        `${name} looks like a PWA dependency; this slice must add none`,
      );
    }
    assert.ok(!/from ["'][^.\/]/.test(pwaSrc), "pwa.js imports a bare specifier");
  });
});

/* --------------------------------------------------------------------- dist */

describe("the build still ships all of it", () => {
  // `npm test` runs bin/prepare.js first, so dist/ is this commit's build.
  it("copies the manifest, the worker and the icons into dist/", () => {
    for (const rel of [
      "manifest.webmanifest",
      "sw.js",
      "icons/icon-192.png",
      "icons/icon-512.png",
      "icons/maskable-192.png",
      "icons/maskable-512.png",
      "icons/apple-touch-icon-180.png",
    ]) {
      assert.ok(existsSync(join(DIST, rel)), `dist/${rel} is missing after the build`);
    }
  });

  it("serves the worker from the root, so its scope covers /os", () => {
    assert.ok(existsSync(join(DIST, "sw.js")), "sw.js is not at the dist root");
    assert.ok(!existsSync(join(DIST, "assets", "sw.js")), "the worker was hashed into /assets");
  });

  it("keeps the manifest link in the built /os shell", () => {
    const osShell = join(DIST, "os", "index.html");
    assert.ok(existsSync(osShell), "no dist/os/index.html");
    const html = readFileSync(osShell, "utf8");
    assert.match(html, /rel="manifest"/);
    assert.match(html, /rel="apple-touch-icon"/);
    assert.match(html, /name="apple-mobile-web-app-capable"/);
  });
});
