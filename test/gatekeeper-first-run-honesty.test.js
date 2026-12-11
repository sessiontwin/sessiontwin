/**
 * The unsigned-helper wall.
 *
 * There is no Apple Developer certificate, so a browser download carries
 * com.apple.quarantine and a plain double-click is refused by Gatekeeper with a
 * dialog that reads like a malware accusation. The founder knows the gesture.
 * A stranger does not, and concludes the product is broken.
 *
 * Two obligations, both testable:
 *   1. The browser says it BEFORE the download, in the open, in plain language.
 *   2. The helper, when it does run, says out loud why macOS is unhappy.
 *
 * And one prohibition (THE-COMPANY §38 — No Fiction): nothing may claim the
 * helper is signed, notarized, Apple-checked or "safe". It is none of those.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const parent = join(root, "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const readParent = (rel) => readFileSync(join(parent, rel), "utf8");

const door = read("src/components/ConnectWorkspacePreview.jsx");
const shipped = read("public/helper/Connect This Mac.command");

/**
 * `helpers/macos/` lives one level above this repository — a workspace
 * folder shared by sessiontwin and its siblings, not tracked in sessiontwin's
 * own git history. A clean/detached checkout of sessiontwin alone never has
 * it, so the two describes below that need it are skipped there rather than
 * crashing the whole file at import time.
 */
const helperPath = join(parent, "helpers/macos/connect.sh");
const appBinaryPath = join(
  parent,
  "helpers/macos/SessionTwinConnect.app/Contents/MacOS/connect",
);
const PARENT_HELPER_PRESENT = existsSync(helperPath) && existsSync(appBinaryPath);
const PARENT_SKIP_REASON =
  "parent workspace file helpers/macos/ absent — this guard only runs inside the "
  + "workspace folder (a clean/detached checkout of sessiontwin alone never has it)";
const helper = PARENT_HELPER_PRESENT ? readParent("helpers/macos/connect.sh") : null;
const appBinary = PARENT_HELPER_PRESENT
  ? readParent("helpers/macos/SessionTwinConnect.app/Contents/MacOS/connect")
  : null;

/** Claims the product has not earned and cannot make. */
const INVENTED_TRUST = /\bnotari[sz]ed\b|\bis signed\b|\bare signed\b|\bcode-signed\b|verified by Apple|Apple[-\s]verified|checked by Apple|trusted by macOS|(?:completely|perfectly|totally|entirely|100%)\s+safe/i;

/** Ways of weakening the whole machine instead of one file. */
const GLOBAL_WEAKENING = /spctl|master-disable|disable Gatekeeper|turn(?:ing)? off Gatekeeper|SIP\b/i;

describe("Gatekeeper — the browser warns before the download", () => {
  it("names the helper unsigned, in the open, before the Install link", () => {
    assert.match(door, /the helper is unsigned/i);

    const warning = door.search(/the helper is unsigned/i);
    const install = door.indexOf("helperDownloadHref()");
    assert.ok(warning > -1 && install > -1);
    assert.ok(
      warning < install,
      "the unsigned warning must be written above the Install link, not after it",
    );
  });

  it("is not buried in a disclosure widget", () => {
    const block = door.slice(
      door.search(/the helper is unsigned/i),
      door.indexOf("helperDownloadHref()"),
    );
    assert.doesNotMatch(block, /<details/);
    assert.doesNotMatch(block, /<summary/);
  });

  it("says macOS will warn, and that the warning is expected", () => {
    assert.match(door, /macOS will warn\s+you/i);
    assert.match(door, /warning is\s+expected/i);
    assert.match(door, /cannot check the file\s+for malicious software/i);
  });

  it("gives the first-launch gesture as an instruction, not a hedge", () => {
    assert.match(door, /do not double-click it the first time/i);
    assert.match(door, /right-click → Open/);
    assert.match(door, /Control-click/);
    // "first time may need right-click" left the stranger to discover the wall.
    assert.doesNotMatch(door, /may need/i);
  });

  it("covers the newer macOS path where right-click → Open is not offered", () => {
    assert.match(door, /System Settings → Privacy & Security/);
    assert.match(door, /Open Anyway/);
  });

  it("offers the per-file quarantine fallback as something the user runs", () => {
    assert.match(door, /xattr -d com\.apple\.quarantine/);
    assert.match(door, /in Terminal/i);
    assert.match(door, /We never run that for you/i);
  });

  it("tells the user when Open did nothing, instead of leaving a dead button", () => {
    // Audit F263: the hint used to end "Install first", but Install registers
    // no URL scheme — it now names the file to open instead.
    assert.match(door, /If nothing happened, no SessionTwin Connect app is registered on this Mac/i);
    assert.match(door, /setOpenHint\(/);
  });

  it("invents no trust and weakens nothing globally", () => {
    assert.doesNotMatch(door, INVENTED_TRUST);
    assert.doesNotMatch(door, GLOBAL_WEAKENING);
  });
});

describe(
  "Gatekeeper — the helper diagnoses itself",
  { skip: PARENT_HELPER_PRESENT ? false : PARENT_SKIP_REASON },
  () => {
  it("detects that macOS still has this copy quarantined", () => {
    assert.match(helper, /xattr -p com\.apple\.quarantine/);
    assert.match(helper, /is_quarantined/);
    assert.match(helper, /com\.apple\.quarantine\)/);
  });

  it("checks the enclosing .app bundle, not only the loose script", () => {
    assert.match(helper, /app_bundle_of_self/);
    assert.match(helper, /Contents\/MacOS/);
  });

  it("detects the launch that fails: a downloaded file with no execute bit", () => {
    assert.match(helper, /! -x "\$SELF_PATH"/);
    assert.match(helper, /Unable to execute/);
    assert.match(helper, /chmod \+x/);
  });

  it("notices when nobody can see its output", () => {
    assert.match(helper, /! -t 1/);
    assert.match(helper, /no terminal is attached/i);
  });

  it("runs the report before it can exit for any other reason", () => {
    const report = helper.indexOf("\nfirst_run_report\n");
    const nodeCheck = helper.indexOf("NODE_BIN=\"$(find_node)\"");
    assert.ok(report > -1, "first_run_report must actually be called");
    assert.ok(
      report < nodeCheck,
      "the unsigned/quarantine report must print before the first fail_dialog exit",
    );
  });

  it("prints the quarantine fix but never performs it", () => {
    const removals = helper
      .split("\n")
      .filter((line) => line.includes("xattr -d"));
    assert.ok(removals.length > 0, "the helper must name the fix");
    for (const line of removals) {
      assert.match(
        line.trim(),
        /^say "/,
        `xattr -d must only ever be printed, never executed: ${line.trim()}`,
      );
    }
  });

  it("invents no trust and weakens nothing globally", () => {
    assert.doesNotMatch(helper, INVENTED_TRUST);
    assert.doesNotMatch(helper, GLOBAL_WEAKENING);
    assert.match(helper, /unsigned helper\. Apple has not checked this file/);
    assert.match(helper, /Do not switch Gatekeeper off for the whole Mac/);
  });
});

describe(
  "Gatekeeper — the shipped payload carries the diagnosis",
  { skip: PARENT_HELPER_PRESENT ? false : PARENT_SKIP_REASON },
  () => {
  it("the downloadable .command is the helper we just described", () => {
    assert.equal(shipped, helper);
    assert.match(shipped, /xattr -p com\.apple\.quarantine/);
  });

  it("the .app binary is too — the URL-scheme path is not a stale copy", () => {
    assert.equal(appBinary, helper);
  });
});
