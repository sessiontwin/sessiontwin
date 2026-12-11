/**
 * bin/live-assets-check.js is the last step of `npm run deploy`. Until
 * 2026-09-04 it could not fail.
 *
 * sessiontwin.ai is behind SITE_GATE_PASSWORD, so every asset request from a
 * stranger returns the door's bodyless 404. The check recorded that 404 as
 * `ok`, printed "All 15 live checks passed" and exited 0 — so `npm run deploy`
 * exited 0 on a Cloudflare Pages deploy that served stale assets, every single
 * time, by construction. The gate was confirming the door was shut and calling
 * that a deploy.
 *
 * This file runs the check against a server that impersonates the door, so the
 * three states are pinned by observation rather than by reading the source:
 *
 *   PASS         exit 0   a content-addressed artifact of THIS build came back
 *                         from the origin byte-for-byte
 *   FAIL         exit 1   the origin contradicts dist/ (missing artifact,
 *                         different bytes, an asset served as HTML)
 *   NOT_MEASURED exit 3   the door prevented measurement and the check says so
 *
 * The one that matters most is the third. A test that only pinned PASS and
 * FAIL would be satisfied by the broken version of the check, because the
 * broken version's exit 0 looked exactly like a pass.
 *
 * Run: node --test bin/live-assets-check.test.js
 * (not in `npm test`'s `test/*.test.js` glob — package.json is not this
 * worker's territory; widening that glob is a handoff to build-and-deps-hand.)
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const CHECK = join(ROOT, "bin", "live-assets-check.js");
const SECRET = "not-the-real-one";

const TYPES = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8",
  json: "application/json", webmanifest: "application/manifest+json",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  webp: "image/webp", avif: "image/avif", gif: "image/gif",
  ico: "image/x-icon", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  txt: "text/plain; charset=utf-8", map: "application/json", riv: "application/octet-stream",
};

const ASSET_EXTENSIONS = new Set([
  "mp4", "webm", "mov", "m4v", "mp3", "wav", "ogg",
  "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "ico",
  "woff", "woff2", "ttf", "otf", "eot",
  "js", "mjs", "css", "map", "json", "webmanifest", "wasm",
  "txt", "xml", "pdf",
]);

/** Same recipe as functions/_middleware.js gateToken(). */
const token = (secret) =>
  createHash("sha256").update(`sessiontwin.site-gate.v1:${secret}`).digest("hex");

const GATE_PAGE = `<!doctype html><html><head><title>sessiontwin</title></head>
<body><main><h1>Come in.</h1><p>This office is closed to the street.</p>
<form method="post" action="/__gate"><input name="password"></form></main></body></html>`;

function extOf(pathname) {
  const last = pathname.slice(pathname.lastIndexOf("/") + 1);
  const dot = last.lastIndexOf(".");
  return dot > 0 ? last.slice(dot + 1).toLowerCase() : "";
}

function resolveLocal(pathname) {
  let rel = decodeURIComponent(pathname).replace(/^\/+/, "");
  const full = normalize(join(DIST, rel));
  if (!full.startsWith(DIST)) return null;
  if (existsSync(full) && statSync(full).isDirectory()) {
    const index = join(full, "index.html");
    return existsSync(index) ? index : null;
  }
  if (existsSync(full)) return full;
  return null;
}

/**
 * The production door, as functions/_middleware.js implements it, plus the
 * failure modes we want the check to catch. `mode` is the only thing that
 * differs between cases — the check never learns which one it is talking to.
 */
function startDoor(mode = {}) {
  const expected = token(SECRET);
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const cookie = req.headers.cookie || "";
    const authed = cookie.split(";").some((p) => p.trim() === `st_site_ok=${expected}`);
    const ext = extOf(url.pathname);
    const isAsset = ASSET_EXTENSIONS.has(ext);

    if (!authed) {
      // The 2026-08-27 regression: the door hands an HTML page to an <img>.
      if (isAsset && mode.htmlForAssets) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(GATE_PAGE);
        return;
      }
      if (isAsset) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found.");
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(GATE_PAGE);
      return;
    }

    // Authorised. Serve dist/, with the two ways a deploy fails to land.
    if (url.pathname.startsWith("/assets/")) {
      if (mode.staleAssets) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found.");
        return;
      }
      if (mode.corruptAssets) {
        const body = Buffer.from("// a body that is not the one that was built\n");
        res.writeHead(200, { "content-type": TYPES[ext] || "application/octet-stream" });
        res.end(body);
        return;
      }
    }

    const local = resolveLocal(url.pathname);
    if (!local) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found.");
      return;
    }
    const body = readFileSync(local);
    const type = TYPES[extOf(local)] || "application/octet-stream";
    const range = /^bytes=(\d+)-(\d+)?$/.exec(req.headers.range || "");
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : body.length - 1, body.length - 1);
      const slice = body.subarray(start, end + 1);
      res.writeHead(206, {
        "content-type": type,
        "content-length": String(slice.length),
        "content-range": `bytes ${start}-${end}/${body.length}`,
      });
      res.end(slice);
      return;
    }
    res.writeHead(200, { "content-type": type, "content-length": String(body.length) });
    res.end(body);
  });
  server.on("clientError", () => {});
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        base: `http://127.0.0.1:${port}`,
        stop: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

/** Run the check under test. Env is built from scratch so a developer's shell
 *  (or .env.local) cannot leak a health URL or a gate password into a case. */
function runCheck(base, env = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CHECK, base],
      {
        cwd: ROOT,
        maxBuffer: 32 * 1024 * 1024,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, LIVE_HEALTH_URL: "", ...env },
      },
      (err, stdout, stderr) => {
        resolve({ code: err ? err.code ?? 1 : 0, out: `${stdout}\n${stderr}` });
      },
    );
  });
}

/** The build artifacts the check is supposed to prove. */
function hashedArtifacts() {
  const dir = join(DIST, "assets");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /\.(js|css)$/.test(f));
}

describe("live-assets-check: the door must not be able to fake a deploy", () => {
  before(() => {
    assert.ok(
      existsSync(join(DIST, "index.html")),
      "dist/ is missing — run `node bin/prepare.js` before this suite. " +
        "A missing artifact is a crash, not a pass.",
    );
    assert.ok(
      hashedArtifacts().length > 0,
      "dist/assets/ has no content-addressed bundle, so there is nothing that " +
        "carries build identity — run `node bin/prepare.js`.",
    );
  });

  it("reports NOT_MEASURED, not success, when the shut door hides the build", async () => {
    const door = await startDoor();
    try {
      const { code, out } = await runCheck(door.base);
      assert.equal(
        code, 3,
        `expected exit 3 (NOT_MEASURED); got ${code}.\n` +
          "Exit 0 here is the original defect: the check confirming the door is " +
          `shut and calling it a deploy.\n${out}`,
      );
      assert.match(out, /NOT_MEASURED/);
      assert.match(out, /SITE_GATE_PASSWORD/);
      assert.doesNotMatch(out, /VERDICT: PASS/);
    } finally {
      await door.stop();
    }
  });

  it("proves the build byte-for-byte once the gate password opens the door", async () => {
    const door = await startDoor();
    try {
      const { code, out } = await runCheck(door.base, { SITE_GATE_PASSWORD: SECRET });
      assert.equal(code, 0, `expected exit 0 (PASS); got ${code}.\n${out}`);
      assert.match(out, /VERDICT: PASS/);
      assert.match(out, /PROOF\s+\/assets\//);
      assert.doesNotMatch(out, /NOT_MEASURED/);
    } finally {
      await door.stop();
    }
  });

  it("FAILs when the origin never received this build's artifacts", async () => {
    const door = await startDoor({ staleAssets: true });
    try {
      const { code, out } = await runCheck(door.base, { SITE_GATE_PASSWORD: SECRET });
      assert.equal(code, 1, `expected exit 1 (FAIL); got ${code}.\n${out}`);
      assert.match(out, /VERDICT: FAIL/);
      assert.match(out, /content-addressed artifact/);
    } finally {
      await door.stop();
    }
  });

  it("FAILs when a content-addressed URL serves bytes that are not the built bytes", async () => {
    const door = await startDoor({ corruptAssets: true });
    try {
      const { code, out } = await runCheck(door.base, { SITE_GATE_PASSWORD: SECRET });
      assert.equal(code, 1, `expected exit 1 (FAIL); got ${code}.\n${out}`);
      assert.match(out, /not the built bytes/);
    } finally {
      await door.stop();
    }
  });

  it("still catches the 2026-08-27 HTML-at-200 regression while unmeasured", async () => {
    const door = await startDoor({ htmlForAssets: true });
    try {
      const { code, out } = await runCheck(door.base);
      assert.equal(code, 1, `expected exit 1 (FAIL); got ${code}.\n${out}`);
      assert.match(out, /served as HTML/);
    } finally {
      await door.stop();
    }
  });

  it("does not treat a rejected gate password as a measured result", async () => {
    const door = await startDoor();
    try {
      const { code, out } = await runCheck(door.base, { SITE_GATE_PASSWORD: "wrong" });
      assert.equal(code, 3, `expected exit 3 (NOT_MEASURED); got ${code}.\n${out}`);
      assert.match(out, /did not open the door/);
    } finally {
      await door.stop();
    }
  });

  it("treats a second origin reporting a different commit as a FAIL", async () => {
    const door = await startDoor();
    const health = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, commit: "0123456789abcdef0123456789abcdef01234567" }));
    });
    await new Promise((r) => health.listen(0, "127.0.0.1", r));
    try {
      const { code, out } = await runCheck(door.base, {
        SITE_GATE_PASSWORD: SECRET,
        LIVE_HEALTH_URL: `http://127.0.0.1:${health.address().port}/health`,
        LIVE_EXPECTED_COMMIT: "fedcba9876543210fedcba9876543210fedcba98",
      });
      assert.equal(code, 1, `expected exit 1 (FAIL); got ${code}.\n${out}`);
      assert.match(out, /different build/);
    } finally {
      await new Promise((r) => health.close(r));
      await door.stop();
    }
  });

  it("accepts a matching second-origin marker as corroboration, never as the proof", async () => {
    const commit = "fedcba9876543210fedcba9876543210fedcba98";
    // The door is shut and no password is given, so the Pages build is unmeasured.
    // A perfectly matching health marker must NOT be able to turn that into a pass.
    const door = await startDoor();
    const health = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, build: { commit } }));
    });
    await new Promise((r) => health.listen(0, "127.0.0.1", r));
    try {
      const { code, out } = await runCheck(door.base, {
        LIVE_HEALTH_URL: `http://127.0.0.1:${health.address().port}/health`,
        LIVE_EXPECTED_COMMIT: commit,
      });
      assert.equal(
        code, 3,
        `expected exit 3 (NOT_MEASURED); got ${code}. A different origin and a ` +
          `different deploy command cannot stand in for the Pages proof.\n${out}`,
      );
      assert.match(out, /health\s+build marker .* matches/);
      assert.match(out, /NOT_MEASURED/);
    } finally {
      await new Promise((r) => health.close(r));
      await door.stop();
    }
  });
});
