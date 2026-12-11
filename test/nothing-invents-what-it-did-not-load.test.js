/**
 * The last five findings of the second audit wave. Each is a screen filling a
 * gap with something reassuring instead of saying what it knows.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { formatChatAnalytics } from "../src/lib/employee-chat-quality.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const chat = read("src/components/os/views/EmployeeChatView.jsx");
const runtime = read("src/pages/OS.runtime.jsx");
const social = read("src/components/os/views/SocialView.jsx");

describe("nothing invents what it did not load", () => {
  it("a conversation that failed to load is not an empty one", () => {
    // The catch used to synthesise the same opener the success path writes, so
    // a failed fetch was indistinguishable from a fresh thread — and the
    // product had quietly picked the most reassuring reading for them.
    // Anchor on the thread-loading catch specifically — the file has several.
    const at = chat.indexOf("setThreadError(true)");
    assert.ok(at > -1, "the thread catch must record the failure");
    const body = chat.slice(chat.lastIndexOf("} catch {", at), chat.indexOf("} finally {", at));
    assert.doesNotMatch(body, /openerFor\(selected\)/, "a failed load must not write a greeting");
    // and the success path still writes its honest opener when the fetch
    // succeeded and genuinely returned nothing
    assert.match(chat, /cite: "Chat · opener"/);
    assert.match(chat, /could not be loaded\. It has not been lost/);
    assert.match(chat, /setThreadError\(false\)/, "the flag must reset when a new load starts");
  });

  it("an unread roster is not an empty one, and the empty one offers Hire", () => {
    assert.match(chat, /!Array\.isArray\(team\)/);
    assert.match(chat, /could not be read/);
    assert.match(chat, /onHire\(null\)/, "the sentence names an action; offer it");
    assert.match(runtime, /onHire=\{openHire\}/);
  });

  it("a rate over nothing is not zero percent", () => {
    // "0% applied · 0% refused" is a damning number to invent about an
    // employee who has never had a decision made about them.
    assert.equal(formatChatAnalytics({ sends: 3, applied: 0, refused: 0, queued: 0 }),
      "3 sends · nothing decided yet");
    assert.match(formatChatAnalytics({ sends: 2, applied: 1, refused: 1, queued: 0 }),
      /50% applied · 50% refused/);
    // no sends at all still says nothing
    assert.equal(formatChatAnalytics({ sends: 0 }), "");
  });

  it("an upload error renders inside the sheet that produced it", () => {
    const sheetStart = social.indexOf('aria-label="New post"');
    assert.ok(sheetStart > -1);
    const sheet = social.slice(sheetStart, sheetStart + 1600);
    assert.match(sheet, /\{error && <div className="panel error-state" role="alert">\{error\}<\/div>\}/,
      "the reason must live above the scrim, not under it");
  });

  /**
   * RE-ANCHORED 2026-09-06, and the reason is a defect this assertion could not
   * see. It required the literal `!RENDERED_SECTIONS.has(section) &&` as the
   * fallback's condition, and that condition was TRUE of the file while being
   * FALSE of the product: "mission" and "employee" were members of
   * RENDERED_SECTIONS, so the fallback could not fire for them — while their
   * branches additionally required an entity the deep link need not carry.
   * `?view=mission` therefore painted `<div class="view active"></div>`: no
   * text, no error, no way back, past a green guard.
   *
   * A grep over a set literal cannot answer "will anything be drawn". The
   * predicate that decides it is now exported and run, here and in
   * `a-failed-read-is-not-a-progress-state.test.js`. The wording assertions
   * stay — they are what the user reads.
   */
  it("a link that cannot render says so instead of showing a blank pane", async () => {
    assert.match(runtime, /const RENDERED_SECTIONS = new Set\(\[/);
    assert.match(runtime, /That link did not open anything/);
    assert.match(runtime, /Go to the Brief/);
    // settings is a VALID_SECTION with no branch — the exact case that blanked
    assert.match(runtime, /VALID_SECTIONS = new Set\(\[[\s\S]{0,400}"settings"/);
    const rendered = runtime.slice(runtime.indexOf("const RENDERED_SECTIONS"), runtime.indexOf("]);", runtime.indexOf("const RENDERED_SECTIONS")));
    assert.doesNotMatch(rendered, /"settings"/, "settings has no branch, so it must not claim one");

    const start = runtime.indexOf("const RENDERED_SECTIONS = new Set([");
    const end = runtime.indexOf("function normalizeSection(id)");
    assert.ok(start >= 0 && end > start, "the section decider was not found");
    const { sectionRendersNothing } = new Function(
      "HEALTH_OK",
      `${runtime.slice(start, end).replace(/^export /gm, "")}\nreturn { sectionRendersNothing };`,
    )("ok");

    assert.equal(sectionRendersNothing("settings", {}), true);
    assert.equal(sectionRendersNothing("mission", {}), true, "?view=mission with no id was a blank pane");
    assert.equal(sectionRendersNothing("employee", {}), true, "?view=employee with no id was a blank pane");
    assert.equal(sectionRendersNothing("mission", { hasMission: true }), false);
    assert.equal(sectionRendersNothing("brief", {}), false);
  });
});
