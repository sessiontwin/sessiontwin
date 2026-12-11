/**
 * THE CONNECT DOOR SAYS WHAT INSTALL DOES, AND WHAT IT STILL CANNOT DO.
 *
 * Until 2026-09-23 the helper could only start a worker already on the Mac and
 * ended, on any Mac but the founder's, with "there is no installer to run yet".
 * This file then pinned a warning on the page saying exactly that, before the
 * Install button, so a stranger was told before the user spent the trip.
 *
 * Install now downloads one folder — the helper beside the worker tarball — and
 * the helper installs the worker into ~/.sessiontwin/worker, offline, before it
 * would refuse. That warning became false, so it is gone; what this file pins
 * now is the new sentence, and the two things that did NOT change:
 *
 *   · the helper still needs Node already on the Mac, and says so first;
 *   · the helper is still unsigned, and the Gatekeeper warning stays in full.
 *
 * That the install really happens is proved by execution in
 * a-stranger-mac-installs-the-worker-from-the-download.test.js, not here.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const HELPER = read("public/helper/Connect This Mac.command");
const DOOR = read("src/components/ConnectWorkspacePreview.jsx");

describe("the helper — install first, refuse last", () => {
  it("it installs the worker that came beside it before looking anywhere else fails", () => {
    const install = HELPER.indexOf('install_bundled_worker "$BUNDLE"');
    const refusal = HELPER.lastIndexOf("Nothing was connected.");
    assert.ok(install > 0, "the helper no longer installs the bundled worker");
    assert.ok(install < refusal, "the refusal comes before the install");
  });

  it("the refusal is still the LAST thing it does — after Node and the folder", () => {
    const refusal = HELPER.lastIndexOf("Nothing was connected.");
    for (const earlier of ["Node.js is not on this Mac", "No folder chosen"]) {
      const at = HELPER.indexOf(earlier);
      assert.ok(at > 0, `HARNESS: "${earlier}" is no longer in the helper`);
      assert.ok(at < refusal, `${earlier} should come before the final refusal`);
    }
  });

  it("and the refusal tells them what to do, not only what failed", () => {
    assert.match(HELPER, /that is not something you did wrong/);
    assert.match(HELPER, /Download Connect again/);
  });
});

describe("the page — what Install downloads, said before the button", () => {
  it("names the folder and the worker in it, before the Install control", () => {
    const said = DOOR.search(/Install downloads one folder: the helper and the worker it installs/);
    const install = DOOR.indexOf("helperDownloadHref()");
    assert.ok(said > 0 && install > 0, "HARNESS: could not locate the sentence or the Install link");
    assert.ok(said < install, "a sentence below the button is one the user reads after pressing it");
  });

  it("says where it installs and what it does not need", () => {
    assert.match(DOOR, /~\/\.sessiontwin/);
    assert.match(DOOR, /no network, no admin password/);
  });

  it("still says it does not install Node — the part that did not change", () => {
    assert.match(DOOR, /does\s+not install Node/);
  });

  it("no longer tells their there is no installer", () => {
    assert.doesNotMatch(DOOR, /cannot install the program that keeps this Mac connected/i);
    assert.doesNotMatch(DOOR, /no installer for it yet/i);
  });
});

describe("unchanged — the button and the Gatekeeper warning", () => {
  it("Install is offered and not disabled", () => {
    assert.match(DOOR, /helperDownloadHref\(\)/);
    assert.match(DOOR, />\s*Install\s*</);
    assert.doesNotMatch(DOOR, /disabled=\{true\}/);
  });

  it("the unsigned-helper warning is still there in full", () => {
    assert.match(DOOR, /the helper is unsigned/i);
    assert.match(DOOR, /right-click → Open/);
    assert.match(DOOR, /com\.apple\.quarantine/);
  });
});
