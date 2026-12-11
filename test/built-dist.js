/**
 * Read a file from dist/ — the artifact — and survive the suite rebuilding it.
 *
 * Measured 2026-09-17 with a watcher on dist/index.html during `npm test`:
 * the file went MISSING, then became the 2.2 KB Vite shell, then the landing
 * again, three times in one run (+1.3 s, +20.6 s, +24.7 s). The writer is
 * test/one-failure-must-not-hide-sixteen-results.test.js, which runs the real
 * `bin/check-all.js e2e:*` links, and each of those is `node bin/prepare.js
 * && deno …` in this tree — a full vite build with emptyOutDir. Any test that
 * reads dist/ during those ~700 ms windows sees a missing file or the wrong
 * one, and goes red for a reason that has nothing to do with the product.
 *
 * This helper does not hide that: a dist/ that never settles fails loudly
 * after the deadline with the real errno and the head of what was there. It
 * only refuses to grade a file that is mid-write. The defect itself — a test
 * rebuilding the tree the other tests are reading — is reported in
 * docs/open/, not patched here.
 */
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DIST = join(ROOT, "dist");

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * @param {string} rel path under dist/
 * @param {{ settled?: (text: string) => boolean, deadlineMs?: number }} [opts]
 *   `settled` says when the file is the finished artifact (default: exists and is non-empty).
 */
export function readBuilt(rel, opts = {}) {
  const settled = opts.settled || ((text) => text.length > 0);
  const deadline = Date.now() + (opts.deadlineMs ?? 30_000);
  let last = null;
  for (;;) {
    try {
      const text = readFileSync(join(DIST, rel), "utf8");
      if (settled(text)) return text;
      last = `present but not settled — head: ${JSON.stringify(text.slice(0, 120))} (${text.length} bytes)`;
    } catch (e) {
      last = `unreadable (${e.code})`;
    }
    if (Date.now() > deadline) {
      throw new Error(`dist/${rel} ${last} after ${opts.deadlineMs ?? 30_000} ms — run \`node bin/prepare.js\`; if it is mid-rebuild, see test/built-dist.js`);
    }
    sleep(100);
  }
}

/** The landing is settled when it is the v4 page, not the Vite shell prepare.js overwrites. */
export const LANDING_SETTLED = (text) => /The company\. Not the model\./.test(text) && !text.includes("/assets/");

export function builtExists(rel) {
  try { statSync(join(DIST, rel)); return true; } catch { return false; }
}
