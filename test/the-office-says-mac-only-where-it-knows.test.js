/**
 * THE OFFICE SAYS "MAC" ONLY WHERE IT KNOWS THE MACHINE IS ONE.
 *
 * Stranger walk, 2026-10-24, on Linux: the setup page said "Bring this Mac
 * in", the pairing page "Approve this Mac", the hire reply "Queued for Claude
 * Code on this Mac", and the status "Work paused — this Mac is offline". The
 * plane records no operating system for a machine, so every one of those was a
 * claim nobody measured (§38). They now say "machine"; the macOS helper
 * download is offered as macOS-only, and on any other platform the page says
 * which platform it saw and names the terminal path (src/lib/this-machine.js).
 *
 * The observables: the rendered strings themselves (company-mac-state, the
 * work-order reply, the plane's grant sentences), the platform detector over
 * real navigator shapes, and a scan of the surfaces the walk met.
 *
 * THE SCAN, rewritten a second time on 2026-10-25 after a verifier defeated
 * the second one three ways. That one blanked comments with a hand-written
 * lexer that took any "//" in JSX text for a line comment, so
 * "<p>Open https://example.com and approve this Mac</p>" passed; it exempted
 * any sentence that named macOS earlier ("On macOS or Linux, approve this
 * Mac" passed); it matched only mac/macs ("Bring this MacBook in" passed); and
 * it read a list of fifteen files while HirePanel.jsx and OS.runtime.jsx — the
 * hire panel and its toasts — still said "connect a Mac" and "this Mac is
 * online". Now:
 *
 *   · the source is PARSED (rolldown's parseAst, the parser the build itself
 *     runs), and only what a reader can be shown is read: string literals,
 *     template text and JSX text. Comments are not in the tree, so nothing
 *     has to guess where one starts. A file that does not parse is a failure.
 *   · EVERY .js/.jsx/.ts/.tsx/.mjs file under src/ and supabase/functions/
 *     (not test files) is read — no list to fall out of date.
 *   · the words are mac, macs, imac(s), macbook(s), macintosh, in any case.
 *   · exactly two things are not a claim about their machine:
 *       – code: a lowercase word in a string literal that is a single token
 *         ("mac", " mac", a key or a class name) or part of a kebab-case
 *         path or key ("company-mac-state.js", "this-mac"). Any capital
 *         letter, and any lowercase word in a sentence, is copy.
 *       – the macOS helper, which IS about macOS: its file name
 *         ("Connect This Mac.command") and the ENUMERATED sentences in
 *         MACOS_HELPER_COPY below, by file and exact phrase. Naming macOS
 *         earlier in a sentence licenses nothing.
 *
 * The exemptions are graded as well as the hits (rule 13): planted copy that
 * must be caught (including the three that defeated the last scan) and planted
 * code that must not be, run through the same function the tree is; and every
 * enumerated helper phrase must still be found where it is listed.
 *
 * NOT COVERED, said so: static HTML. The live landing
 * (public/clearline-landing-v4.html) says "A person on your Mac" and is a
 * founder-locked surface, so it is not edited here; the design archives in
 * public/ are stubbed out of dist by bin/prepare.js.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { detectPlatform, helperAppliesHere, helperNotice } from "../src/lib/this-machine.js";
import { companyMacState, connectDoorRows } from "../src/lib/company-mac-state.js";
import { formatWorkQueuedReply } from "../src/lib/employee-work-order.js";
import { DEVICE_CODE_GRANT } from "../supabase/functions/_shared/device-code.ts";
import { parseAst } from "rolldown/parseAst";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORD = /\b(?:i?macs?|macbooks?|macintosh(?:es)?)\b/gi;

/** The macOS helper's own sentences, by file and exact phrase. Each must still be found (no stale licence). */
const MACOS_HELPER_COPY = [
  { file: "src/components/ConnectWorkspacePreview.jsx", phrase: "switch macOS protection off for the whole Mac" },
];

const langOf = (rel) => (rel.endsWith(".tsx") ? "tsx" : rel.endsWith(".ts") ? "ts" : rel.endsWith(".mjs") ? "js" : "jsx");

/** Every piece of text a reader could be shown: string literals, template text, JSX text. */
function shownText(src, lang) {
  const ast = parseAst(src, { lang }); // a file that does not parse is a failure, never a pass
  const out = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const n of node) walk(n); return; }
    if (node.type === "Literal" && typeof node.value === "string") out.push({ kind: "literal", text: node.value, start: node.start });
    else if (node.type === "TemplateElement") out.push({ kind: "literal", text: node.value.cooked ?? node.value.raw, start: node.start });
    else if (node.type === "JSXText") out.push({ kind: "jsx", text: node.value, start: node.start });
    for (const k of Object.keys(node)) if (k !== "type") walk(node[k]);
  };
  walk(ast);
  return out;
}

/** Code, not copy: a lowercase word in a literal that is one token, or inside a kebab-case path/key. */
function isCode(piece, i, w) {
  if (piece.kind !== "literal" || w !== w.toLowerCase()) return false;
  if (!/\s/.test(piece.text.trim())) return true; // "mac", " mac", "company-mac-state.js"
  const before = piece.text.slice(0, i);
  const after = piece.text.slice(i + w.length);
  return /[-/.]$/.test(before) || /^[-/]/.test(after) || /^\.[a-z]/.test(after);
}

/** The macOS helper: its file name, or one of the enumerated sentences in the file it is listed for. */
function isMacOSHelper(piece, i, w, rel, used) {
  if (/^\.command\b/.test(piece.text.slice(i + w.length))) return true;
  const upTo = piece.text.slice(0, i + w.length).replace(/\s+/g, " ");
  for (const ex of MACOS_HELPER_COPY) {
    if (ex.file === rel && upTo.endsWith(ex.phrase)) { used.add(ex.phrase); return true; }
  }
  return false;
}

/** Every Mac a reader could be shown in one source text, however it is spaced, wrapped, cased or commented around. */
function macHits(src, { lang = "jsx", rel = "<planted>", used = new Set() } = {}) {
  const hits = [];
  let words = 0;
  const pieces = shownText(src, lang);
  for (const piece of pieces) {
    for (const m of piece.text.matchAll(WORD)) {
      words += 1;
      if (isCode(piece, m.index, m[0]) || isMacOSHelper(piece, m.index, m[0], rel, used)) continue;
      const line = src.slice(0, piece.start).split("\n").length + piece.text.slice(0, m.index).split("\n").length - 1;
      hits.push({ line, at: piece.text.slice(Math.max(0, m.index - 50), m.index + 30).replace(/\s+/g, " ").trim() });
    }
  }
  return { hits, words, pieces: pieces.length };
}
const says = (text) => macHits(`const shown = ${JSON.stringify(String(text))};`).hits.map((h) => h.at);

function* sourceFiles(dir) {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) { if (e.name !== "node_modules") yield* sourceFiles(rel); continue; }
    if (/\.(?:m?js|jsx|ts|tsx)$/.test(e.name) && !/\.test\.[a-z]+$/.test(e.name)) yield rel;
  }
}

test("the platform detector reads real navigator shapes, and an unreadable one is null — never a guess", () => {
  assert.equal(detectPlatform({ userAgentData: { platform: "macOS" } }), "macOS");
  assert.equal(detectPlatform({ platform: "MacIntel" }), "macOS");
  assert.equal(detectPlatform({ platform: "Linux x86_64" }), "Linux");
  assert.equal(detectPlatform({ userAgentData: { platform: "Linux" } }), "Linux");
  assert.equal(detectPlatform({ platform: "Win32" }), "Windows");
  assert.equal(detectPlatform({ userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)" }), "ChromeOS");
  for (const nav of [null, {}, { platform: "" }, { platform: "iPhone" }, { userAgent: "Mozilla/5.0 (Linux; Android 14)" }, { platform: "Plan9" }]) {
    assert.equal(detectPlatform(nav), null, JSON.stringify(nav));
  }
});

test("the macOS helper is offered as applying only on macOS; elsewhere the notice names the platform and `morning connect`", () => {
  assert.equal(helperAppliesHere("macOS"), true);
  assert.equal(helperNotice("macOS"), null);
  for (const p of ["Linux", "Windows", "ChromeOS"]) {
    assert.equal(helperAppliesHere(p), false, p);
    assert.match(helperNotice(p), new RegExp(`running on ${p}, and the helper below is a macOS download`), p);
    assert.match(helperNotice(p), /`morning connect`/, p);
  }
  assert.match(helperNotice(null), /cannot tell which system/);
});

test("the setup page renders the notice from the detected platform (wiring, not just a function)", () => {
  const src = readFileSync(join(ROOT, "src/components/ConnectWorkspacePreview.jsx"), "utf8");
  assert.match(src, /import \{ detectPlatform, helperNotice \} from "\.\.\/lib\/this-machine\.js"/);
  assert.match(src, /const platformNotice = helperNotice\(detectPlatform\(\)\);/, "the notice is not computed from the detected platform");
  assert.match(src, /\{!companion\?\.ok && platformNotice && \([\s\S]{0,200}\{platformNotice\}/, "the notice is computed but never rendered");
});

test("what the office renders about the company's machine says machine, in every state", () => {
  const states = [
    companyMacState(null),
    companyMacState({ workspace: { cli_linked: false } }),
    companyMacState({ workspace: { cli_linked: true, worker_online: false } }),
    companyMacState({ workspace: { cli_linked: true, worker_online: true }, claude: false }),
    companyMacState({ workspace: { cli_linked: true, worker_online: true, claude_advertised: true, repo_bound: true } }),
  ];
  for (const s of states) {
    const text = JSON.stringify(s);
    assert.deepEqual(says(text), [], text);
  }
  assert.match(companyMacState({ workspace: { cli_linked: true, worker_online: false } }).detail, /Work paused — this machine is offline/);
  const rows = connectDoorRows(null, companyMacState(null));
  assert.deepEqual(says(JSON.stringify(rows)), []);
  assert.match(formatWorkQueuedReply({ mission_id: "m-abc12345" }), /Queued for Claude Code on this machine/);
  assert.deepEqual(says(formatWorkQueuedReply({ mission_id: "m-abc12345" })), []);
});

test("the plane's own sentences on the pairing page say machine", () => {
  assert.ok(DEVICE_CODE_GRANT.length >= 4, "the grant sentence set is not being read");
  for (const s of DEVICE_CODE_GRANT) assert.deepEqual(says(s), [], s);
});

test("no file in the office or the plane shows an unmeasured Mac, whatever word precedes it and however it is wrapped, cased or commented around", () => {
  const files = [...sourceFiles("src"), ...sourceFiles("supabase/functions")];
  // The scan sees the tree: the hire panel and its toasts are in it, and so are
  // hundreds of other files. A scan that read a short list would fail here.
  for (const must of ["src/components/os/HirePanel.jsx", "src/pages/OS.runtime.jsx", "src/pages/ApproveMac.jsx", "supabase/functions/workspace/index.ts"]) {
    assert.ok(files.includes(must), `${must} is not scanned`);
  }
  assert.ok(files.length >= 200, `only ${files.length} source files were found — the walk is not reading the tree`);
  const hits = [];
  const used = new Set();
  let words = 0;
  let pieces = 0;
  for (const rel of files) {
    const r = macHits(readFileSync(join(ROOT, rel), "utf8"), { lang: langOf(rel), rel, used });
    words += r.words;
    pieces += r.pieces;
    for (const h of r.hits) hits.push(`${rel}:${h.line}: ${h.at}`);
  }
  // The scan sees words at all: the tree holds the "mac" class names and keys
  // and the macOS helper's file name, so a scan that matched nothing is broken.
  assert.ok(pieces >= 10000, `only ${pieces} strings were read — the parser is not reading the tree`);
  assert.ok(words >= 10, `the scan found only ${words} "mac" words in shown text — it is not reading them`);
  for (const ex of MACOS_HELPER_COPY) assert.ok(used.has(ex.phrase), `the macOS helper exemption "${ex.phrase}" licenses nothing in ${ex.file} — remove it`);
  assert.deepEqual(hits, []);
});

test("the scan is a scan: re-worded, re-wrapped, re-cased and URL-carrying copy is caught, and only enumerated code and macOS-helper text is not", () => {
  const caught = [
    'const s = { detail: "Work paused — THIS   MAC is offline" };',
    "const a = <h3>Approve this\tMac</h3>;",
    'const a = "nothing runs on your Macs yet";',
    "const a = <button>Approve that Mac</button>;",
    "const a = (\n  <button>\n    Approve this\n    Mac\n  </button>\n);",
    'const s = { note: "Denied. That Mac was given nothing, and this code cannot be used again." };',
    'const s = { sentence: "The waiting Mac could not be read. Nothing was approved." };',
    'const a = "Bring the mac in";',
    "const a = `approve this mac, then wait`;",
    'const a = "approve this mac.";',
    'const s = { error: "too many Macs waiting" };',
    'const s = { hint: "then Connect Mac in the browser" };',
    'toast(`${name} ready · mission queued — this Mac is online`);',
    // the three that defeated the last scan
    "const a = <p>Open https://example.com and approve this Mac</p>;",
    'const a = <p>On macOS or Linux, approve this Mac</p>;',
    'const a = <p>Bring this MacBook in</p>;',
    // macOS named in an EARLIER sentence does not license this one, nor does the helper phrase in another file
    'const a = "The macOS helper is ready. Approve this Mac";',
    "const a = <><p>Download the macOS helper</p><p>Approve this Mac</p></>;",
    "const a = <p>we will never ask you to switch macOS protection off for the whole Mac</p>;",
    'const a = <p>Your iMac is online</p>;',
    "const a = <p>{/* a comment */} // not a comment in JSX text: this Mac</p>;",
  ];
  for (const c of caught) assert.equal(macHits(c).hits.length, 1, `not caught: ${JSON.stringify(c)}`);
  const notCopy = [
    "const mac = companyMacState(health);",
    "const a = <p>{mac.detail}</p>;",
    'if (mac?.id === "paused") f();',
    "export function setupSays({ mac, objectiveSaved, platform }) { return mac; }",
    'import { companyMacState } from "../lib/company-mac-state.js";',
    'const s = { key: "this-mac" };',
    'const s = { cls: "mac", text: "On this machine" };',
    'const s = <i className={`dot${on ? " mac" : ""}`} />;',
    "// a comment about this Mac\nconst a = 1;",
    "/* the setup page said Bring this Mac in */ const a = 1;",
    "const a = <p>{/* Approve this Mac */}Approve this machine</p>;",
    "const a = <p>Open “Connect This Mac.command” from the downloaded folder.</p>;",
  ];
  for (const c of notCopy) assert.deepEqual(macHits(c).hits, [], `code or macOS-helper text was flagged: ${JSON.stringify(c)}`);
  // The enumerated helper phrase is licensed in its own file, and only there.
  const helper = "const a = <p>we will never\n ask you to switch macOS protection off for the whole Mac.</p>;";
  assert.deepEqual(macHits(helper, { rel: "src/components/ConnectWorkspacePreview.jsx" }).hits, []);
  assert.equal(macHits(helper, { rel: "src/pages/ApproveMac.jsx" }).hits.length, 1);
  // A file that does not parse is a failure, not a clean scan.
  assert.throws(() => macHits("const a = <p>Approve this Mac</div>;"));
});
