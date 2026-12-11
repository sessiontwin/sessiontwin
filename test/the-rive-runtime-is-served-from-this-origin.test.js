/**
 * SEC-39 REMAINDER (security audit 2026-11-13): THE RIVE WASM IS SELF-HOSTED.
 *
 * @rive-app/canvas fetches its rive.wasm from https://unpkg.com/ at runtime and
 * falls back to https://cdn.jsdelivr.net/. The CSP's connect-src is 'self' plus
 * the plane's hosts, so both fetches were refused and the avatars could never
 * draw with Rive; widening the CSP to two package CDNs would make a third party
 * part of the app. src/components/AgentCharacter.jsx now imports the package's
 * own rive.wasm with `?url` and calls RuntimeLoader.setWasmUrl() with it.
 *
 * Read from the BUILT artifact (dist/), not only the source. The
 * distinguishing observable: a byte-identical copy of the package's rive.wasm
 * in dist/assets/, and a chunk that hands its /assets/ URL to setWasmUrl —
 * both absent on the base build.
 *
 * NOT CLAIMED: that Rive now draws in production. The CSP's script-src has no
 * 'wasm-unsafe-eval', which browsers require to compile WebAssembly under a
 * CSP; until that is decided the runtime fails to compile and the SVG fallback
 * shows, exactly as before. That is a CSP decision, not made here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { ROOT, DIST, readBuilt, LANDING_SETTLED } from "./built-dist.js";

const ASSETS = join(DIST, "assets");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

test("dist/assets carries the package's own rive.wasm, byte for byte", () => {
  readBuilt("index.html", { settled: LANDING_SETTLED }); // waits out a mid-suite rebuild
  assert.ok(existsSync(ASSETS), "harness failure: no dist/assets — build first");
  const pkg = readFileSync(join(ROOT, "node_modules/@rive-app/canvas/rive.wasm"));
  const wasm = readdirSync(ASSETS).filter((f) => /^rive-[\w-]+\.wasm$/.test(f));
  assert.equal(wasm.length, 1, `expected one self-hosted rive wasm in dist/assets, saw ${JSON.stringify(wasm)}`);
  assert.equal(sha(readFileSync(join(ASSETS, wasm[0]))), sha(pkg), `${wasm[0]} is not the package's rive.wasm`);
});

test("the built app points the Rive runtime at that same-origin file before it loads", () => {
  const wasm = readdirSync(ASSETS).find((f) => /^rive-[\w-]+\.wasm$/.test(f));
  assert.ok(wasm, "no self-hosted rive wasm in dist/assets");
  const js = readdirSync(ASSETS).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(ASSETS, f), "utf8"));
  assert.ok(js.some((t) => t.includes(`"/assets/${wasm}"`) || t.includes(`\`/assets/${wasm}\``) || t.includes(`'/assets/${wasm}'`)),
    `no chunk carries the URL /assets/${wasm}`);
  assert.ok(js.some((t) => /\.RuntimeLoader\.setWasmUrl\(/.test(t)), "no built chunk calls RuntimeLoader.setWasmUrl");
  const src = readFileSync(join(ROOT, "src/components/AgentCharacter.jsx"), "utf8");
  assert.match(src, /import\("@rive-app\/canvas\/rive\.wasm\?url"\)/);
  assert.match(src, /RuntimeLoader\.setWasmUrl\(wasm\.default\)/);
});

test("the CSP was not widened to a package CDN to make this work", () => {
  const headers = readFileSync(join(ROOT, "public/_headers"), "utf8");
  assert.match(headers, /connect-src 'self'/, "harness failure: no connect-src in public/_headers");
  assert.doesNotMatch(headers, /unpkg\.com|jsdelivr\.net/);
});
