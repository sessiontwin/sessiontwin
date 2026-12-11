/**
 * SEC-36 (security audit 2026-11-13). The deployed Content-Security-Policy's
 * connect-src names the Supabase project this build signs in against — its
 * exact origin — and never `https://*.supabase.co`, a bare scheme or `*`.
 *
 * WHERE THE DEFECT LIVED, AND SO WHERE THIS GRADES. The wildcard sat in
 * `public/_headers` (copied to dist/ by Vite) and in the copy of it in
 * functions/_middleware.js. The exact origin is known only at BUILD time, so
 * the fix is `stampDeployedHeaders` (bin/deployed-csp.js), which bin/prepare.js
 * calls after the Vite build. Three layers, three sets of cases:
 *
 *   1. the stamp, over a dist/ made of the REAL public/_headers and a chunk,
 *      with a fake plane `https://exampleprojectref000.supabase.co` — the
 *      observable is the built dist/_headers connect-src, which must carry that
 *      exact origin and no wildcard; and the stamp must refuse a wildcard plane;
 *   2. the sources: public/_headers and the middleware carry no wildcard and
 *      no Supabase origin of their own (the production ref is never tracked);
 *   3. the artifact this suite built (dist/): no wildcard, and every Supabase
 *      project a shipped chunk calls is in connect-src;
 *   4. the wiring: bin/prepare.js runs the stamp on DIST, required on the
 *      deploy paths, inside the block that exits 1 on a refusal.
 *
 * The real `VITE_SUPABASE_URL=… npm run build` was run by hand for this change
 * (SEC-36 commit message); a suite case cannot run it, because prepare.js
 * builds into the one dist/ every other test here reads.
 *
 * Every subject is computed inside it() — never in a describe() body.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stampDeployedHeaders, planeOrigin, connectSrcWildcards, withPlane } from "../bin/deployed-csp.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FAKE = "https://exampleprojectref000.supabase.co";
const OTHER = "https://otherprojectref00000.supabase.co";

/** The `/*` policy's connect-src sources, read from a _headers text. */
function connectSrc(headersText) {
  const line = headersText.split("\n").find((l) => /^\s+Content-Security-Policy:/.test(l));
  assert.ok(line, "harness failure: no Content-Security-Policy line");
  const d = line.replace(/^\s+Content-Security-Policy:\s*/, "").split(";").map((p) => p.trim().split(/\s+/)).find(([n]) => n === "connect-src");
  assert.ok(d, "harness failure: no connect-src directive");
  return d.slice(1);
}

/** A dist/ holding the real public/_headers and one chunk naming `chunkPlane`. */
function fakeDist(t, chunkPlane) {
  const dist = mkdtempSync(join(tmpdir(), "st-csp-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  copyFileSync(join(ROOT, "public", "_headers"), join(dist, "_headers"));
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "assets", "index-x.js"), chunkPlane ? `const u=${JSON.stringify(chunkPlane)};fetch(u+"/auth/v1/user")` : "console.log(1)");
  return dist;
}

/** An empty root, so no .env file on this machine leaks into a case. */
function emptyRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "st-csp-root-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

describe("the build stamps the plane's exact origin into dist/_headers", () => {
  it("a build with VITE_SUPABASE_URL set ships connect-src naming exactly that origin, and no wildcard", (t) => {
    const dist = fakeDist(t, FAKE);
    const before = readFileSync(join(dist, "_headers"), "utf8");
    const r = stampDeployedHeaders({ dist, root: emptyRoot(t), env: { VITE_SUPABASE_URL: `${FAKE}/` }, required: true });
    const after = readFileSync(join(dist, "_headers"), "utf8");
    assert.deepEqual(r.origins, [FAKE]);
    assert.deepEqual(connectSrc(after), ["'self'", FAKE, "https://mcp.sessiontwin.ai", "http://127.0.0.1:19234"]);
    assert.deepEqual(connectSrcWildcards(r.policy), [], `wildcards in ${r.policy}`);
    assert.doesNotMatch(after.split("\n").find((l) => /Content-Security-Policy:/.test(l)), /\*|\shttps?:(\s|;)/);
    // Only the connect-src changed: every other line is byte-identical.
    const diff = after.split("\n").filter((l, k) => l !== before.split("\n")[k]);
    assert.equal(diff.length, 1, `the stamp changed more than the policy line:\n${diff.join("\n")}`);
    assert.equal(after.replace(` ${FAKE}`, ""), before, "removing the stamped origin does not give back the source file");
  });

  it("an absolute VITE_SUPABASE_FUNCTIONS_URL on another origin is named too; a relative one adds nothing", (t) => {
    const dist = fakeDist(t, FAKE);
    const r = stampDeployedHeaders({ dist, root: emptyRoot(t), required: true,
      env: { VITE_SUPABASE_URL: FAKE, VITE_SUPABASE_FUNCTIONS_URL: "https://fn.example.com/functions/v1" } });
    assert.deepEqual(r.origins, [FAKE, "https://fn.example.com"]);
    const dist2 = fakeDist(t, FAKE);
    const r2 = stampDeployedHeaders({ dist: dist2, root: emptyRoot(t), required: true,
      env: { VITE_SUPABASE_URL: FAKE, VITE_SUPABASE_FUNCTIONS_URL: "/functions/v1" } });
    assert.deepEqual(r2.origins, [FAKE]);
  });

  it("a build with no plane ships the safe default: no Supabase origin, no wildcard, the file unchanged", (t) => {
    const dist = fakeDist(t, null);
    const before = readFileSync(join(dist, "_headers"), "utf8");
    const r = stampDeployedHeaders({ dist, root: emptyRoot(t), env: {}, required: false });
    assert.deepEqual(r.origins, []);
    assert.equal(readFileSync(join(dist, "_headers"), "utf8"), before);
    assert.deepEqual(connectSrc(before), ["'self'", "https://mcp.sessiontwin.ai", "http://127.0.0.1:19234"]);
  });

  it("planted: a wildcard plane is refused, never stamped — a deploy build throws, a plain build warns and ships the default", (t) => {
    for (const bad of ["https://*.supabase.co", "*", "https:", "http://evil.example", "not a url", "https://user:pw@x.supabase.co"]) {
      const dist = fakeDist(t, null);
      assert.throws(() => stampDeployedHeaders({ dist, root: emptyRoot(t), env: { VITE_SUPABASE_URL: bad }, required: true }),
        /DEPLOY BUILD REFUSED — connect-src: VITE_SUPABASE_URL \(environment\)/, `deploy build accepted ${bad}`);
      const plain = fakeDist(t, null);
      const r = stampDeployedHeaders({ dist: plain, root: emptyRoot(t), env: { VITE_SUPABASE_URL: bad }, required: false });
      assert.equal(r.warnings.length, 1, `${bad}: ${JSON.stringify(r.warnings)}`);
      assert.deepEqual(connectSrcWildcards(r.policy), []);
      assert.ok(!connectSrc(readFileSync(join(plain, "_headers"), "utf8")).some((s) => s.includes("supabase")), `${bad} reached the CSP`);
    }
  });

  it("planted: a wildcard already in the shipped _headers is refused, whatever wrote it", (t) => {
    const dist = fakeDist(t, FAKE);
    const file = join(dist, "_headers");
    for (const wild of ["https://*.supabase.co", "https:", "*", "wss:"]) {
      writeFileSync(file, readFileSync(join(ROOT, "public", "_headers"), "utf8").replace("connect-src 'self'", `connect-src 'self' ${wild}`));
      assert.throws(() => stampDeployedHeaders({ dist, root: emptyRoot(t), env: { VITE_SUPABASE_URL: FAKE }, required: false }),
        /connect-src allows .* — any host/, `${wild} in dist/_headers was not refused`);
    }
  });

  it("planted: a chunk calling a project the CSP does not name refuses a deploy build", (t) => {
    const dist = fakeDist(t, OTHER);
    assert.throws(() => stampDeployedHeaders({ dist, root: emptyRoot(t), env: { VITE_SUPABASE_URL: FAKE }, required: true }),
      new RegExp(`a shipped chunk calls ${OTHER.replace(/[.]/g, "\\.")}`));
    const plain = fakeDist(t, OTHER);
    const r = stampDeployedHeaders({ dist: plain, root: emptyRoot(t), env: {}, required: false });
    assert.match(r.warnings.join("\n"), /a shipped chunk calls/);
  });

  it("the origin reader: a URL becomes its origin; a wildcard, a scheme, plain http elsewhere are refused", () => {
    assert.deepEqual(planeOrigin(`${FAKE}/rest/v1?x=1`), { origin: FAKE });
    assert.deepEqual(planeOrigin("http://127.0.0.1:54321"), { origin: "http://127.0.0.1:54321" });
    assert.equal(planeOrigin(""), null);
    assert.equal(planeOrigin("/functions/v1"), null);
    for (const bad of ["https://*.supabase.co", "https:", "http://x.supabase.co", "ftp://x.example", "nope"]) assert.ok(planeOrigin(bad)?.refused, bad);
  });

  it("withPlane refuses a policy it has no place to stamp into, instead of shipping it unstamped", () => {
    assert.throws(() => withPlane("/*\n  Content-Security-Policy: default-src 'self'\n", [FAKE]), /no connect-src/);
    assert.throws(() => withPlane("/*\n  X-Frame-Options: DENY\n", [FAKE]), /no Content-Security-Policy/);
  });
});

describe("the tracked sources carry the safe default", () => {
  it("public/_headers and the middleware allow no wildcard and name no Supabase project", async () => {
    const source = readFileSync(join(ROOT, "public", "_headers"), "utf8");
    const policy = source.split("\n").find((l) => /^\s+Content-Security-Policy:/.test(l));
    assert.deepEqual(connectSrcWildcards(policy), [], `public/_headers connect-src: ${connectSrc(source).join(" ")}`);
    assert.ok(!connectSrc(source).some((s) => /supabase/.test(s)), `public/_headers names ${connectSrc(source).join(" ")}`);
    const { SECURITY_HEADERS } = await import("../functions/_middleware.js");
    const door = SECURITY_HEADERS["Content-Security-Policy"];
    assert.deepEqual(connectSrcWildcards(door), [], `the middleware's connect-src: ${door}`);
    assert.doesNotMatch(door, /supabase/);
  });
});

describe("the artifact this suite built", () => {
  it("dist/_headers connect-src has no wildcard, and names every Supabase project a shipped chunk calls", () => {
    const file = join(ROOT, "dist", "_headers");
    assert.ok(existsSync(file), "harness failure: no dist/_headers — build first (npm run build)");
    const built = readFileSync(file, "utf8");
    const sources = connectSrc(built);
    assert.ok(sources.includes("'self'") && sources.includes("https://mcp.sessiontwin.ai"), `harness failure: connect-src is ${sources.join(" ")}`);
    assert.deepEqual(sources.filter((s) => s.includes("*") || /^[a-z]+:$/.test(s)), [], "dist/_headers connect-src carries a wildcard");
    const assets = join(ROOT, "dist", "assets");
    const chunks = readdirSync(assets).filter((f) => f.endsWith(".js"));
    assert.ok(chunks.length > 0, "harness failure: no dist/assets/*.js");
    const called = new Set();
    for (const f of chunks) for (const m of readFileSync(join(assets, f), "utf8").matchAll(/https:\/\/[a-z0-9]{20}\.supabase\.co\b/g)) called.add(m[0]);
    for (const o of called) assert.ok(sources.includes(o), `a shipped chunk calls ${o}, and dist/_headers connect-src does not allow it`);
    for (const s of sources.filter((x) => /supabase/.test(x))) assert.ok(called.has(s), `connect-src names ${s}, which no shipped chunk calls`);
  });
});

describe("the wiring", () => {
  it("bin/prepare.js stamps DIST after the Vite build, required on the deploy paths, inside the block that exits 1", () => {
    const src = readFileSync(join(ROOT, "bin", "prepare.js"), "utf8");
    const call = /stampDeployedHeaders\(\{\s*dist: DIST,\s*root: ROOT,\s*required: STAMPING \|\| process\.argv\.includes\("--require-worker-bundle"\)\s*\}\)/.exec(src);
    assert.ok(call, "bin/prepare.js no longer calls stampDeployedHeaders({ dist: DIST, root: ROOT, required: <the deploy paths> })");
    const vite = src.indexOf("vite build");
    assert.ok(vite >= 0 && vite < call.index, "the stamp does not run after the Vite build that writes dist/_headers");
    const tryAt = src.lastIndexOf("try {", call.index);
    const catchAt = src.indexOf("} catch (e) {", call.index);
    assert.ok(tryAt >= 0 && catchAt > call.index && /process\.exit\(1\)/.test(src.slice(catchAt, catchAt + 120)),
      "a refusal from the stamp is not inside the try whose catch exits 1");
  });
});
