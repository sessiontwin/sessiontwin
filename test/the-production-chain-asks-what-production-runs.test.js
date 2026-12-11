/**
 * THE PRODUCTION CHAIN ASKS WHAT PRODUCTION RUNS.
 *
 * Found 2026-09-27 reviewing the 2026-09-24 merge: the local line's `check:prod`
 * ended in `check:deployed`, origin's became `node bin/check-all.js --prod`
 * over PROD_LINKS, and the merge kept origin's list — which never asked whether
 * the plane runs this commit. So `npm run check:prod` could go green on a stale
 * deploy, the exact failure `check:deployed` was written for (2026-09-05:
 * `health` reported `bd08586` while HEAD was 34 commits further on).
 *
 * The legacy chain is the record PROD_LINKS is pinned against (bin/check-all.js
 * says so), so the two must name the same links in the same order.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

test("check:prod's chain includes check:deployed", async () => {
  const { PROD_LINKS } = await import(pathToFileURL(join(ROOT, "bin/check-all.js")).href);
  assert.ok(PROD_LINKS.includes("check:deployed"),
    `PROD_LINKS is ${JSON.stringify(PROD_LINKS)} — "is production all right" never asks whether production runs this commit`);
  assert.equal(pkg.scripts["check:deployed"], "node bin/deployed-is-this-commit.js");
});

test("the legacy chain names the same links in the same order", async () => {
  const { PROD_LINKS } = await import(pathToFileURL(join(ROOT, "bin/check-all.js")).href);
  const legacy = String(pkg.scripts["check:prod-chain-legacy"] || "")
    .split("&&").map((s) => s.trim().replace(/^npm run\s+/, ""));
  assert.deepEqual(legacy, PROD_LINKS, "check:prod-chain-legacy and PROD_LINKS drifted apart");
});
