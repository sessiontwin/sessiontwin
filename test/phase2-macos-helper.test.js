/**
 * Phase 2 — helper is Install / Open / Confirm.
 * Token never shown. Browser does not pass a repo. launchd only on user gesture.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HELPER_OPEN_HREF, HELPER_DOWNLOAD_HREF } from "../src/lib/macos-helper.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const parent = join(root, "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const readParent = (rel) => readFileSync(join(parent, rel), "utf8");
const PARENT_HELPER_PRESENT = existsSync(join(parent, "helpers/macos/connect.sh"));
const PARENT_SKIP_REASON =
  "parent workspace file helpers/macos/ absent — this guard only runs inside the "
  + "workspace folder (a clean/detached checkout of sessiontwin alone never has it)";

describe("Phase 2 macOS helper", () => {
  it("exposes Install / Open hrefs without a token", () => {
    assert.equal(HELPER_OPEN_HREF, "sessiontwin-connect://start");
    // Since 2026-09-23 Install downloads the folder holding the helper and the
    // worker it installs (bin/bundle-worker.js), not the bare .command.
    assert.match(HELPER_DOWNLOAD_HREF, /SessionTwin-Connect\.zip$/);
    assert.doesNotMatch(HELPER_OPEN_HREF, /stwin_|token|morning link/i);
  });

  it("connect.sh starts morning companion and never prints a token", (t) => {
    if (!PARENT_HELPER_PRESENT) return t.skip(PARENT_SKIP_REASON);
    const sh = readParent("helpers/macos/connect.sh");
    assert.match(sh, /morning\.js" companion --repo/);
    assert.match(sh, /Never take a repo or token from the browser/);
    assert.doesNotMatch(sh, /stwin_/);
    assert.doesNotMatch(sh, /echo \$\{.*token/i);
    assert.doesNotMatch(sh, /create_cli_token/);
    assert.doesNotMatch(sh, /--force|--yolo/);
  });

  it("Info.plist registers the local URL scheme", (t) => {
    if (!PARENT_HELPER_PRESENT) return t.skip(PARENT_SKIP_REASON);
    const plist = readParent("helpers/macos/SessionTwinConnect.app/Contents/Info.plist");
    assert.match(plist, /sessiontwin-connect/);
    assert.match(plist, /ai\.sessiontwin\.connect/);
  });

  it("downloadable command is assembled next to the app", (t) => {
    if (!PARENT_HELPER_PRESENT) return t.skip(PARENT_SKIP_REASON);
    assert.equal(
      existsSync(join(root, "public/helper/Connect This Mac.command")),
      true,
    );
    assert.equal(
      existsSync(join(parent, "helpers/macos/SessionTwinConnect.app/Contents/MacOS/connect")),
      true,
    );
  });

  it("Connect this Mac happy path is Install / Open / Confirm — no Terminal paste", () => {
    const door = read("src/components/ConnectWorkspacePreview.jsx");
    assert.match(door, /helperDownloadHref/);
    assert.match(door, /helperOpenHref/);
    assert.match(door, />\s*Install\s*</);
    assert.match(door, />\s*Open\s*</);
    assert.match(door, /pairing \? "Connecting…" : "Confirm"/);
    assert.match(door, /install_launchd: keepOnline === true/);
    assert.match(door, /right-click → Open/);
    assert.doesNotMatch(door, /cd <your-repo-path>/);
    assert.doesNotMatch(door, /morning companion`/);
    assert.doesNotMatch(door, /morning link --token/);
    assert.doesNotMatch(door, /\bsigned\b/i);
    assert.doesNotMatch(door, /walk-away|close your laptop/i);
  });
});
