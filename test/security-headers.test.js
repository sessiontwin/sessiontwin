/**
 * Until 2026-09-17 the site shipped no CSP, no HSTS, no Referrer-Policy and no
 * nosniff (audit S9). This file reads public/_headers — the file Cloudflare
 * Pages applies — and then reads dist/ to check the policy against what the
 * pages actually contain: every inline script in a served page must be hashed
 * into script-src, or the browser refuses it and the page breaks silently.
 *
 * What makes this stop being a check: a policy that grows 'unsafe-inline' or
 * 'unsafe-eval' in script-src. Both are refused by name below.
 */
import { it, before } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";

import { ROOT, DIST, readBuilt, LANDING_SETTLED } from "./built-dist.js";

/** Cloudflare _headers: an unindented path line, then indented "Name: value" lines. */
function parseHeaders(text) {
  const blocks = [];
  let cur = null;
  for (const raw of text.split("\n")) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    if (!/^\s/.test(raw)) { cur = { path: raw.trim(), headers: {} }; blocks.push(cur); continue; }
    const i = raw.indexOf(":");
    assert.ok(cur && i > 0, `malformed _headers line: ${raw}`);
    cur.headers[raw.slice(0, i).trim().toLowerCase()] = raw.slice(i + 1).trim();
  }
  return blocks;
}

function directives(csp) {
  const out = {};
  for (const part of csp.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out[name] = values;
  }
  return out;
}

function inlineScripts(html) {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
}
const hashOf = (s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;

function htmlFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) { if (entry !== "assets") out.push(...htmlFiles(full)); continue; }
    if (entry.endsWith(".html")) out.push(full);
  }
  return out;
}

describe("security headers", () => {
  const source = readFileSync(join(ROOT, "public/_headers"), "utf8");
  const blocks = parseHeaders(source);
  const site = blocks.find((b) => b.path === "/*");
  const csp = site?.headers["content-security-policy"] || "";
  const d = directives(csp);

  it("one /* block carries the policy set the audit asked for", () => {
    assert.ok(site, "no /* block in public/_headers");
    assert.ok(csp, "no Content-Security-Policy");
    assert.match(site.headers["strict-transport-security"] || "", /max-age=(\d+)/);
    assert.ok(Number(site.headers["strict-transport-security"].match(/max-age=(\d+)/)[1]) >= 31536000, "HSTS under one year");
    assert.equal(site.headers["referrer-policy"], "strict-origin-when-cross-origin");
    assert.equal(site.headers["x-content-type-options"], "nosniff");
    assert.equal(site.headers["x-frame-options"], "DENY");
    const pp = site.headers["permissions-policy"] || "";
    for (const feature of ["camera", "microphone", "geolocation", "payment"]) {
      assert.match(pp, new RegExp(`${feature}=\\(\\)`), `Permissions-Policy does not switch off ${feature}`);
    }
  });

  it("the CSP fences the origin and never opens eval or inline script", () => {
    assert.deepEqual(d["default-src"], ["'self'"]);
    assert.ok(d["script-src"]?.includes("'self'"));
    assert.ok(!csp.includes("'unsafe-eval'"), "'unsafe-eval' appeared — refused, whatever it was meant to fix");
    assert.ok(!d["script-src"].includes("'unsafe-inline'"), "script-src 'unsafe-inline' turns the CSP into a comment");
    for (const v of d["script-src"]) assert.match(v, /^'self'$|^'sha256-[A-Za-z0-9+/=]+'$/, `script-src carries ${v} — only 'self' and hashes`);
    assert.deepEqual(d["frame-ancestors"], ["'none'"]);
    assert.deepEqual(d["base-uri"], ["'self'"]);
    assert.deepEqual(d["form-action"], ["'self'"]);
    assert.deepEqual(d["object-src"], ["'none'"]);
    assert.ok(d["img-src"].includes("'self'") && d["img-src"].includes("data:") && d["img-src"].includes("blob:"));
    assert.deepEqual(d["font-src"], ["'self'"]);
    // SEC-36: the source names no Supabase project and no wildcard; the build
    // stamps the exact project origin into dist/_headers (bin/deployed-csp.js,
    // test/the-deployed-csp-names-the-plane-not-a-wildcard.test.js).
    assert.ok(d["connect-src"].includes("'self'") && d["connect-src"].includes("https://mcp.sessiontwin.ai"));
    assert.ok(!d["connect-src"].some((v) => /supabase/.test(v)), `public/_headers names a Supabase origin: ${d["connect-src"].join(" ")}`);
    // One plain-http exception, exact: the onboarding door's companion on this Mac
    // (ConnectWorkspacePreview COMPANION_PORT; test/the-onboarding-door-may-reach-the-mac-it-asks-about.test.js
    // derives it from the component). Any other http: source, or another port, still fails here.
    for (const v of d["connect-src"]) assert.match(v, /^'self'$|^https:\/\/[a-z0-9.-]+$|^http:\/\/127\.0\.0\.1:19234$/, `connect-src carries ${v}`);
    // style-src 'unsafe-inline' is a measured necessity (inline <style> on the
    // landing, gate and 404; style="" attributes in the SPA). It stays on the
    // record here so removing it is a decision, not an accident.
    assert.deepEqual(d["style-src"], ["'self'", "'unsafe-inline'"]);
  });

  describe("against the built pages", () => {
    before(() => {
      readBuilt("index.html", { settled: LANDING_SETTLED }); // waits out a mid-suite rebuild; fails loudly if dist/ never settles
    });

    it("dist/_headers is the same file, but for the plane origin(s) the build stamped into connect-src", () => {
      const built = readBuilt("_headers");
      const builtConnect = directives(parseHeaders(built).find((b) => b.path === "/*")?.headers["content-security-policy"] || "")["connect-src"] || [];
      const stamped = builtConnect.filter((v) => !d["connect-src"].includes(v));
      for (const v of stamped) assert.match(v, /^https:\/\/[a-z0-9]{20}\.supabase\.co$|^https:\/\/[a-z0-9.-]+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/, `the build stamped ${v} — not one exact origin`);
      let restored = built;
      for (const v of stamped) restored = restored.replace(` ${v}`, "");
      assert.equal(restored, source);
    });

    it("every inline script in a page Cloudflare would serve is hashed into script-src", () => {
      readBuilt("index.html", { settled: LANDING_SETTLED }); // wait out a mid-suite rebuild before walking dist/
      const redirects = readBuilt("_redirects");
      const bounced = new Set(redirects.split("\n").filter((l) => /\s302\s*$/.test(l)).map((l) => l.trim().split(/\s+/)[0]));
      const bouncedPrefixes = [...bounced].filter((p) => p.endsWith("/*")).map((p) => p.slice(0, -1));
      const isBounced = (urlPath) => bounced.has(urlPath) || bouncedPrefixes.some((p) => urlPath.startsWith(p));
      let checked = 0;
      for (const file of htmlFiles(DIST)) {
        const urlPath = "/" + relative(DIST, file).split("\\").join("/");
        if (isBounced(urlPath)) continue; // a 302 fires before the file; its stub script never runs
        const html = readFileSync(file, "utf8");
        for (const script of inlineScripts(html)) {
          checked += 1;
          assert.ok(d["script-src"].includes(hashOf(script)), `${urlPath} has an inline script the CSP does not hash — the browser will refuse it:\n${script.slice(0, 120)}`);
        }
        for (const m of html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)) {
          assert.ok(m[1].startsWith("/") && !m[1].startsWith("//"), `${urlPath} loads a script from ${m[1]}`);
        }
      }
      assert.ok(checked >= 2, `only ${checked} inline scripts found in served pages — the landing boot and /web/ledger were expected`);
    });

    it("the built landing's own boot script is one of the two hashes, so a change to bin/prepare.js goes red here", () => {
      const [boot] = inlineScripts(readBuilt("index.html", { settled: LANDING_SETTLED }));
      assert.ok(boot, "no inline boot on the landing — if it was removed on purpose, drop its hash from _headers");
      assert.ok(d["script-src"].includes(hashOf(boot)));
    });
  });
});
