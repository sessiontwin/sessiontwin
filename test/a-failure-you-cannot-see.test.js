/**
 * Four ways this product failed without saying so, found by the second audit
 * wave. They are one defect wearing four costumes: an action reports success,
 * or reports nothing, when it did not happen.
 *
 * 1. The Daily Brief's copy button was fire-and-forget. `writeText` returns a
 *    promise, so a rejected write escaped its try/catch as an unhandled
 *    rejection; the optional chain no-oped when the API was absent; and
 *    nothing changed on success either. Working and broken were identical.
 * 2. Setup's copy helper called `onCopied` unconditionally — outside the
 *    guard AND inside `.catch(() => null)` — so a toast asserted the launchd
 *    command was on their clipboard when it was not. On the screen that decides
 *    whether their Mac connects, that sends them to paste the wrong thing into a
 *    terminal and debug something that was never wrong.
 * 3. The OS bootstrap recorded its error and could never show it: `loading`
 *    starts true, only `load()`'s finally clears it, and every throw in the
 *    bootstrap happens before load() is reached. The error branch requires
 *    `!loading`. A skeleton span forever with the reason already in memory.
 * 4. That screen's Retry needed `client && workspaceId` — neither of which
 *    exists when the failure was requireAuth. The button rendered, looked
 *    live, and did nothing.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const brief = read("src/components/os/views/DailyBriefView.jsx");
const conn = read("src/components/os/views/ConnectionsView.jsx");
const runtime = read("src/pages/OS.runtime.jsx");

describe("a failure you cannot see", () => {
  it("the Brief's copy awaits the write and shows both outcomes", () => {
    assert.doesNotMatch(
      brief,
      /try \{ navigator\.clipboard\?\.writeText\(message\); \} catch/,
      "a promise rejection escapes a synchronous catch",
    );
    assert.match(brief, /await navigator\.clipboard\.writeText\(message\)/);
    assert.match(brief, /setCopyState\("copied"\)/);
    assert.match(brief, /setCopyState\("failed"\)/);
    assert.match(brief, /Could not copy/);
  });

  it("Setup only claims a copy that happened", () => {
    assert.doesNotMatch(
      conn,
      /navigator\.clipboard\.writeText\(text\)\.catch\(\(\) => null\);\s*\n\s*\}\s*\n\s*onCopied/,
      "onCopied must not fire after a swallowed rejection",
    );
    assert.match(conn, /async function copyText\(text, onCopied, onFailed\)/);
    assert.match(conn, /await navigator\.clipboard\.writeText\(text\);\s*\n\s*onCopied\?\.\(text\)/);
    assert.match(conn, /catch \{\s*\n\s*onFailed\?\.\(text\)/);
    // and the caller says what actually happened
    assert.match(runtime, /onCopyFailed=\{\(\) => setToast\(/);
    assert.match(runtime, /Could not copy — select the command and copy it manually/);
  });

  it("a bootstrap failure can actually render its error", () => {
    // The error branch is gated on !loading; the catch must clear it.
    assert.match(runtime, /setLoadErr\(e\.message \|\| "Could not load"\);[\s\S]{0,600}setLoading\(false\);/);
    assert.match(runtime, /\{!snapshot && !loading && loadErr &&/);
  });

  it("Retry does something even when there is nothing to retry with", () => {
    assert.doesNotMatch(
      runtime,
      /onClick=\{\(\) => client && workspaceId && load\(client, workspaceId\)\}/,
      "a Retry that no-ops when client is unset is a dead button",
    );
    assert.match(runtime, /else window\.location\.reload\(\)/);
  });

  it("Settings has a door on a phone", () => {
    // It lived only in the sidebar's foot, and the sidebar is display:none
    // below 980px with nothing ever adding .nav.open. Billing, the invite and
    // Revoke were all unreachable from a phone.
    //
    // It used to be checked on `.mobile-tabs`, a hand-written bar that CSS
    // hid at every width and that is now deleted. Settings' phone door is the
    // one in the glass bar: `.bar .quiet`, which no breakpoint hides —
    // measured `display: block` at 375. The check follows the door.
    const bar = runtime.slice(runtime.indexOf('<div className="actions">'));
    assert.match(bar.slice(0, 1200), /className=\{`quiet\$\{section === "settings" \? " on" : ""\}`\}/);
    assert.match(bar.slice(0, 1200), /navigate\("\/settings"\)/);
    const css = readFileSync(join(root, "src/styles/os-look-room.css"), "utf8");
    assert.doesNotMatch(
      css,
      /\.os-cursor \.bar \.quiet \{[^}]*display: none/s,
      "no breakpoint may hide Settings — it is the only door to billing and Revoke",
    );
  });

  it("the chat composer is not parked under the tab bar", () => {
    const css = readFileSync(join(root, "src/styles/os-cursor.css"), "utf8");
    // chat-mode set `padding: 0`, overriding the .view rule that clears the
    // fixed 56px bar, so the input and Send sat underneath it on a phone.
    assert.doesNotMatch(
      css,
      /\.os-cursor \.main\.chat-mode > \.view\.active \{[^}]*\n\s*padding: 0;/s,
      "chat-mode must not zero the padding that clears the tab bar",
    );
    assert.match(css, /padding: 0 0 var\(--chat-bottom-clear, 0px\) 0;/);
    assert.match(css, /--chat-bottom-clear: calc\(56px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  });
});
