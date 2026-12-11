/*
 * THE BROWSER WALK READS THE COMPOSER THE OFFICE HAS, SO ITS TALK STEP CAN PASS AND FAIL.
 *
 * Stranger walk 2026-10-29, e2e/company-os step `needs-you-talk`: "Talk to
 * Dana" opened Dana's chat with the draft in it (screenshot), and the step
 * FAILED anyway. It read `page.locator("textarea").last().inputValue()
 * .catch(() => "")`, and both chat composers are <input>: Dana's
 * (EmployeeChatView.jsx, aria-label "Instruct <name>") and Elena's
 * (ChatRail.jsx, #elenaInput). The locator matched nothing, the catch made
 * that "", and the step failed whatever the product did — a check that ceased
 * to exist (rule 11), failing rather than passing.
 *
 * DISTINGUISHING OBSERVABLE (rule 4): the step's status for four pages that
 * differ only in the composer — the owner's composer with a draft (PASS),
 * the same composer empty (FAIL), a <textarea> holding a draft but no
 * composer (FAIL: no chat opened), and only Elena's box (FAIL). The step's
 * own code is driven (e2e/company-os/lib.mjs), in a real browser.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser-harness.js";
import { readOwnerDraft, needsYouTalkVerdict } from "../e2e/company-os/lib.mjs";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DRAFT = "E2E talk: do not edit any test file. — what do you need from me?";
const ELENA = '<aside aria-label="Chief of Staff"><input id="elenaInput" type="text" placeholder="Ask the office" value=""></aside>';
const dana = (value) => `<form id="employee-chat-composer"><input type="text" placeholder="Instruct Dana…" aria-label="Instruct Dana Rivera" value="${value}"></form>`;

const PAGES = {
  "Dana's composer holding the draft": { html: `<h1>Dana Rivera</h1>${dana(DRAFT)}${ELENA}`, want: "PASS" },
  "Dana's composer, empty": { html: `<h1>Dana Rivera</h1>${dana("")}${ELENA}`, want: "FAIL" },
  "a textarea holding the draft, no composer (no chat opened)": { html: `<h1>Dana Rivera</h1><textarea>${DRAFT}</textarea>${ELENA}`, want: "FAIL" },
  "only Elena's box": { html: `<h1>Needs You</h1><p>Dana</p>${ELENA}`, want: "FAIL" },
};

describe("e2e needs-you-talk: the step's verdict follows the owner's composer", () => {
  let browser;
  before(async () => { browser = await launchBrowser(); }, { timeout: 120_000 });
  after(async () => { await browser?.close().catch(() => {}); });

  for (const [name, { html, want }] of Object.entries(PAGES)) {
    it(`${name} → ${want}`, async () => {
      const page = await browser.newPage();
      try {
        await page.setContent(`<!doctype html><body>${html}</body>`);
        const pageText = await page.locator("body").innerText();
        assert.ok(pageText.length > 0, "HARNESS FAILURE — the page under test rendered nothing");
        const box = await readOwnerDraft(page);
        const v = needsYouTalkVerdict({ owner: "Dana", label: "Talk to Dana", url: "http://localhost:8787/os?view=employee&id=d", pageText, ...box });
        assert.equal(v.status, want, `observed: ${v.observed}`);
        if (want === "PASS") assert.match(v.observed, /do not edit any test file/, "PASS without the draft it read");
      } finally {
        await page.close();
      }
    });
  }
});

it("the composer the step reads is the one the office renders (EmployeeChatView's aria-label 'Instruct <name>', an <input>)", () => {
  const view = readFileSync(join(ROOT, "src/components/os/views/EmployeeChatView.jsx"), "utf8");
  const form = view.slice(view.indexOf('id="employee-chat-composer"'), view.indexOf("</form>", view.indexOf('id="employee-chat-composer"')));
  assert.ok(form.length > 0, "EmployeeChatView has no #employee-chat-composer form — the step reads nothing");
  assert.match(form, /<input[\s\S]*?aria-label=\{`Instruct \$\{selected\.name/, "the owner's composer is no longer the <input aria-label=\"Instruct …\"> the step reads");
});

/*
 * THE WALK ITSELF CALLS THE CODE THE CASES ABOVE DRIVE.
 *
 * The cases above prove readOwnerDraft and needsYouTalkVerdict in lib.mjs. The
 * step that runs in the walk is in journeys.mjs, and nothing read it: the step
 * could go back to its own textarea read, or stop returning the verdict, with
 * every case above still green (rule 6: the layer the defect lives at).
 *
 * DISTINGUISHING OBSERVABLE: in journeys.mjs, outside comments, both names
 * are imported from ./lib.mjs and defined nowhere else, and the
 * needs-you-talk step (from its rec.step(...) to the next one) reads the
 * composer with readOwnerDraft(page) and returns needsYouTalkVerdict(...)
 * spread with what it read. Rule 9: the checker is fed the real file
 * re-wrapped (passes) and with the call commented out, the read replaced, or
 * the verdict not returned (each fails).
 */
export function needsYouTalkWiringProblem(src) {
  // The one comment blanker (test/tests-source-block.js): strings kept, comments
  // blanked, so a commented-out call is not a call.
  const code = blankComments(String(src));
  const imp = /import\s*\{([^}]*)\}\s*from\s*["']\.\/lib\.mjs["']/.exec(code);
  const imported = imp ? imp[1].split(",").map((s) => s.trim()) : [];
  for (const n of ["readOwnerDraft", "needsYouTalkVerdict"]) {
    if (!imported.includes(n)) return `${n} is not imported from ./lib.mjs`;
    if (new RegExp(`(?:function\\s+|(?:const|let|var)\\s+)${n}\\b`).test(code)) return `${n} is defined in journeys.mjs, not taken from lib.mjs`;
  }
  const at = code.search(/rec\.step\(\s*["']needs-you-talk["']/);
  if (at < 0) return "no needs-you-talk step";
  const next = code.slice(at + 1).search(/rec\.step\(/);
  const body = next < 0 ? code.slice(at) : code.slice(at, at + 1 + next);
  const read = /(?:const|let)\s+(\w+)\s*=\s*await\s+readOwnerDraft\(\s*page\s*\)/.exec(body);
  if (!read) return "the needs-you-talk step does not read the composer with readOwnerDraft(page)";
  const ret = new RegExp(`return\\s+needsYouTalkVerdict\\(\\s*\\{[^}]*\\.\\.\\.${read[1]}\\b[^}]*\\}\\s*\\)`).exec(body);
  if (!ret) return `the needs-you-talk step does not return needsYouTalkVerdict({ …, ...${read[1]} })`;
  return null;
}

it("journeys.mjs: the needs-you-talk step reads with readOwnerDraft and returns needsYouTalkVerdict from lib.mjs", () => {
  const src = readFileSync(join(ROOT, "e2e/company-os/journeys.mjs"), "utf8");
  assert.ok(src.includes("needs-you-talk"), "HARNESS: journeys.mjs has no needs-you-talk step at all");
  assert.equal(needsYouTalkWiringProblem(src), null);
});

it("rule 9: the wiring check reads code, not formatting", () => {
  const src = readFileSync(join(ROOT, "e2e/company-os/journeys.mjs"), "utf8");
  const rewrapped = src.replace("const box = await readOwnerDraft(page);", "const box =\n        await readOwnerDraft( page );")
    .replace(/return needsYouTalkVerdict\(\{/, "return needsYouTalkVerdict(\n        {");
  assert.notEqual(rewrapped, src, "HARNESS: the re-wrap changed nothing");
  assert.equal(needsYouTalkWiringProblem(rewrapped), null, "the checker pins formatting, not meaning");
  const commented = src.replace("const box = await readOwnerDraft(page);", "// const box = await readOwnerDraft(page);\n      const box = { composer: true, draft: \"x\" };");
  assert.match(String(needsYouTalkWiringProblem(commented)), /does not read the composer/);
  const textarea = src.replace("await readOwnerDraft(page)", "await page.locator(\"textarea\").last().inputValue().catch(() => \"\")");
  assert.match(String(needsYouTalkWiringProblem(textarea)), /does not read the composer/);
  const unreturned = src.replace(/return needsYouTalkVerdict\(/, "needsYouTalkVerdict(");
  assert.match(String(needsYouTalkWiringProblem(unreturned)), /does not return needsYouTalkVerdict/);
  const shadowed = src.replace(/\nexport default|\n$/, "\nfunction readOwnerDraft() { return {}; }\n");
  assert.notEqual(shadowed, src, "HARNESS: the shadow was not planted");
  assert.match(String(needsYouTalkWiringProblem(shadowed)), /defined in journeys\.mjs/);
});
