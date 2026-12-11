/**
 * THE DOWNLOAD'S HELPER CARRIES ITS WORKER'S CHECKSUM (SEC-08, verifier round 2).
 *
 * The helper installs the tarball beside it only if its sha256 equals the
 * EXPECTED_WORKER_SHA256 line, which bin/bundle-worker.js writes into the
 * download's copy. The only test that built the real bundle needs macOS, so
 * dropping that write left the suite green on Linux. This builds the real zip
 * (npm pack of packages/morning, zip) and reads the helper out of it.
 *
 * THE OBSERVABLE: the EXPECTED_WORKER_SHA256 value in the zipped helper, and
 * the sha256 of the zipped sessiontwin-worker.tgz — equal, and not empty.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_DIR, HELPER_NAME, WORKER_TGZ, CHECKSUM_PLACEHOLDER, bundleWorker } from "../bin/bundle-worker.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const canUnzip = existsSync("/usr/bin/unzip") || existsSync("/usr/bin/ditto");

test("the source helper carries the placeholder the bundler fills, exactly once", () => {
  const src = readFileSync(join(ROOT, "public", "helper", HELPER_NAME), "utf8");
  assert.equal(src.split("\n").filter((l) => l === CHECKSUM_PLACEHOLDER).length, 1);
});

test("the zipped helper names the sha256 of the zipped worker", { skip: canUnzip ? false : "no unzip or ditto" }, (t) => {
  const T = mkdtempSync(join(tmpdir(), "bundle-sum-"));
  t.after(() => rmSync(T, { recursive: true, force: true }));
  const zip = bundleWorker({ root: ROOT, dist: join(T, "dist"), required: true,
    plane: "http://127.0.0.1:9/functions/v1", office: "http://127.0.0.1:9" });
  assert.ok(zip && existsSync(zip), "harness failure — the bundle was not built");
  const out = join(T, "x");
  if (existsSync("/usr/bin/ditto")) execFileSync("/usr/bin/ditto", ["-x", "-k", zip, out]);
  else execFileSync("unzip", ["-q", zip, "-d", out]);
  const helper = readFileSync(join(out, BUNDLE_DIR, HELPER_NAME), "utf8");
  const tgzSum = createHash("sha256").update(readFileSync(join(out, BUNDLE_DIR, WORKER_TGZ))).digest("hex");
  const m = /^EXPECTED_WORKER_SHA256="([0-9a-f]*)"$/m.exec(helper);
  assert.ok(m, "the zipped helper has no EXPECTED_WORKER_SHA256 line");
  assert.equal(m[1], tgzSum, "the zipped helper does not name the zipped worker's sha256");
});
