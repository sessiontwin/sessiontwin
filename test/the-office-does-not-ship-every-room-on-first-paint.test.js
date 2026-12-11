/**
 * THE OFFICE DOES NOT SHIP EVERY ROOM ON FIRST PAINT.
 *
 * Measured with `npx vite build`, 2026-09-17:
 *   before  index chunk 1,045.30 kB · 307.32 kB gzip — every /os view in it,
 *           and vite.config.js carried chunkSizeWarningLimit: 1200 so the
 *           reporter never said so.
 *   after   index chunk   967.96 kB · 287.00 kB gzip, plus
 *           MissionDetailView 23.74 kB · EmployeeChatView 26.12 kB ·
 *           OverviewView 11.40 kB · SocialView 12.94 kB (own chunks),
 *           EmployeeDetailView 6.23 kB (it imports MissionDetailView's
 *           named exports, so it had to go lazy for the split to happen).
 *
 * Measured 2026-09-30: the main chunk had crept back to 1,014.60 kB raw —
 * over budget — and 199 kB of it was the Rive canvas runtime
 * (@rive-app/canvas), which only draws when a Clear-line portrait is missing or
 * preferPortrait is off. AgentCharacter now loads it with import() inside the
 * effect that uses it, so it is its own chunk and first paint does not carry it.
 *
 * This file reads dist/ — the artifact, not the source — so a static import
 * quietly re-added anywhere in the tree turns it red. `npm test` builds
 * dist via bin/prepare.js before any test runs.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = join(ROOT, "dist", "assets");
const shell = readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");
const viteConfig = readFileSync(join(ROOT, "vite.config.js"), "utf8");

const LAZY_ROOMS = ["MissionDetailView", "EmployeeChatView", "OverviewView", "SocialView"];

describe("the source says so", () => {
  it("the four heaviest /os views are React.lazy in the shell", () => {
    for (const room of LAZY_ROOMS) {
      assert.match(
        shell,
        new RegExp(`const ${room} = lazy\\(\\(\\) => import\\("../components/os/views/${room}\\.jsx"\\)\\)`),
        `${room} is not lazy`,
      );
      assert.doesNotMatch(shell, new RegExp(`^import ${room} from`, "m"), `${room} is also imported statically`);
    }
    assert.match(shell, /<Suspense fallback=/, "a lazy room with no Suspense boundary throws on open");
  });
  it("the Rive runtime is loaded on demand, never imported statically", () => {
    const character = readFileSync(join(ROOT, "src/components/AgentCharacter.jsx"), "utf8");
    assert.doesNotMatch(character, /^import[^;]*from\s+"@rive-app\/canvas"/m, "AgentCharacter imports @rive-app/canvas statically");
    assert.match(character, /import\("@rive-app\/canvas"\)/, "AgentCharacter no longer loads Rive at all — the fallback is gone, not split");
  });
  it("vite no longer silences the chunk-size reporter", () => {
    assert.doesNotMatch(viteConfig, /chunkSizeWarningLimit/);
  });
});

describe("the artifact says so", () => {
  const files = existsSync(ASSETS) ? readdirSync(ASSETS).filter((f) => f.endsWith(".js")) : [];
  it("dist/assets has JS to scan (build first if this fails)", () => {
    assert.ok(files.length > 0, "no dist/assets/*.js — run `npx vite build`");
  });
  it("each lazy room is its own chunk, and the main chunk does not carry it", () => {
    const main = files.filter((f) => /^index-/.test(f));
    assert.equal(main.length, 1, `expected one index chunk, saw ${main.join(", ")}`);
    const mainSrc = readFileSync(join(ASSETS, main[0]), "utf8");
    for (const room of LAZY_ROOMS) {
      const chunk = files.find((f) => f.startsWith(`${room}-`));
      assert.ok(chunk, `${room} has no chunk of its own in dist/assets — it was pulled back into the main bundle`);
    }
    // A string that lives only in MissionDetailView.jsx.
    assert.doesNotMatch(mainSrc, /content_only_digest/, "MissionDetailView's code is in the main chunk");
    assert.doesNotMatch(mainSrc, /Hire someone, then instruct them here/, "EmployeeChatView's code is in the main chunk");
  });
  it("the Rive runtime is its own chunk, and the main chunk does not carry it", () => {
    const main = files.find((f) => /^index-/.test(f));
    const mainSrc = readFileSync(join(ASSETS, main), "utf8");
    // A string that lives only in @rive-app/canvas/rive.js (its wasm fallback URL).
    assert.doesNotMatch(mainSrc, /rive_fallback\.wasm/, "the Rive runtime is in the main chunk");
    const riveChunk = files.find((f) => readFileSync(join(ASSETS, f), "utf8").includes("rive_fallback.wasm"));
    assert.ok(riveChunk, "no chunk carries the Rive runtime — the SVG/Rive fallback was dropped, not split");
  });
  it("the main chunk stays under budget: 1,000 kB raw, 295 kB gzip", () => {
    const main = files.find((f) => /^index-/.test(f));
    const raw = statSync(join(ASSETS, main)).size;
    const gz = gzipSync(readFileSync(join(ASSETS, main))).length;
    assert.ok(raw <= 1_000_000, `main chunk is ${(raw / 1024).toFixed(1)} kB raw (budget 1,000 kB; measured 968 kB after the split, 1,045 kB before)`);
    assert.ok(gz <= 295 * 1024, `main chunk is ${(gz / 1024).toFixed(1)} kB gzip (budget 295 kB; measured 287 kB after the split, 307 kB before)`);
  });
});
