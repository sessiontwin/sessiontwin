/**
 * OPEN DOES NOT SEND THEM TO AN INSTALL THAT CANNOT REGISTER IT (audit F263).
 *
 * The default door's Open button navigates to `sessiontwin-connect://start`.
 * That scheme is declared only by the repository's SessionTwinConnect.app,
 * which is registered on the founder's Mac. Install downloads the zipped
 * folder bin/bundle-worker.js builds: `Connect This Mac.command` and the worker
 * tarball, no .app — and a .command file cannot register a URL scheme.
 *
 * The hint used to say "no helper registered yet — Install first", so on a
 * stranger's Mac Open stayed dead after the user installed, and the hint kept
 * naming Install as the fix. Pinned here: the hint names the file the user can
 * actually open, and does not promise that Install registers anything.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_DIR, HELPER_NAME, WORKER_TGZ } from "../bin/bundle-worker.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

it("premise: what Install downloads holds the .command and the tarball, and no .app", () => {
  const src = read("bin/bundle-worker.js");
  // Every file put into the bundle folder, by copy or by write. Since SEC-08
  // (2026-11-13) the helper is WRITTEN (its worker checksum filled in), not
  // copied; the folder's contents are the same two files.
  const placed = [...src.matchAll(/(?:copyFileSync|writeFileSync)\([^;\n]*?(join\(folder, \w+\))/g)].map((m) => m[1]);
  assert.deepEqual(placed, ["join(folder, HELPER_NAME)", "join(folder, WORKER_TGZ)"],
    "the bundle's contents changed — if it now ships an .app that registers the scheme, revisit this file");
  assert.doesNotMatch(src, /\.app\b/);
  assert.match(HELPER_NAME, /\.command$/);
  assert.ok(WORKER_TGZ && BUNDLE_DIR);
});

it("the Open hint names the file to open and does not say Install registers the helper", () => {
  const door = read("src/components/ConnectWorkspacePreview.jsx");
  const at = door.indexOf("window.location.href = helperOpenHref();");
  assert.ok(at > 0, "HARNESS: the Open button's navigation not found");
  const call = door.lastIndexOf("setOpenHint(", at);
  assert.ok(call > 0 && at - call < 600, "HARNESS: the Open button sets no hint");
  const hint = door.slice(call, at);
  assert.doesNotMatch(hint, /Install first/,
    "the hint tells their Install fixes Open, but Install registers no URL scheme");
  assert.ok(hint.includes(HELPER_NAME), `the hint does not name ${HELPER_NAME}: ${hint}`);
  assert.ok(hint.includes(BUNDLE_DIR), `the hint does not say which folder: ${hint}`);
});
