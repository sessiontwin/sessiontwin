/**
 * THE DRAFT PR OUTCOME REACHES THEIR MISSION PAGE — one honest line.
 *
 * The user ticks "Open a draft pull request when it passes" in Employee Chat; the
 * worker opens it or refuses by name (morning/lib/draft-pr.js); the outcome
 * reaches `missions.draft_pr_outcome` through report `steps`, and
 * `mission_detail` hands it to this page as `draft_pr` + `draft_pr_outcome`
 * (supabase/test/the-draft-pr-outcome-reaches-the-plane.test.mjs). This file
 * holds the page's half:
 *
 *   P1  `draftPrOutcomeLine` — not asked: null; asked and nothing reported:
 *       says so; opened: the link; opened with no address: says so; refused:
 *       the reason in words, an unknown word as not recognised.
 *   P2  a link is drawn ONLY for an exact https github.com PR address —
 *       javascript:, http, a look-alike host never become an href.
 *   P3  rendered from the component's own JSX: one <dt>/<dd> row in the
 *       mission's header facts, nothing at all when the user did not ask.
 *   P4  existing classes only: the row adds no className and no inline style
 *       (the /os CSS is founder-locked).
 *
 * EXECUTED, NOT GREPPED: the function's own source is evaluated and the row is
 * rendered with react-dom/server, the way `a-mission-shows-how-often-it-asked
 * .test.js` renders its row.
 *
 * RED WITHOUT THE CHANGE: `draftPrOutcomeLine` does not exist, so every P1/P2
 * case fails on HARNESS, and P3 finds no Pull request row.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = "src/components/os/views/MissionDetailView.jsx";
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const PR_URL = "https://github.com/acme/app/pull/42";

/** The function, evaluated from the component's own source — nothing copied. */
async function lineFn() {
  const src = read(VIEW);
  const start = src.indexOf("export function draftPrOutcomeLine(detail) {");
  assert.ok(start > 0, "HARNESS: MissionDetailView.jsx has no draftPrOutcomeLine");
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, "HARNESS: the function's end was not found");
  const code = src.slice(start, end + 2);
  const mod = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  return mod.draftPrOutcomeLine;
}

/** Render one JSX fragment cut from the component, with the named locals bound. */
async function renderFragment(startMarker, endMarker, locals) {
  const source = read(VIEW);
  const at = source.indexOf(startMarker);
  assert.ok(at > 0, `HARNESS: ${startMarker} not found`);
  const end = source.indexOf(endMarker, at);
  assert.ok(end > at, `HARNESS: ${endMarker} not found after the start`);
  const { transformWithOxc } = await import("vite");
  const { renderToStaticMarkup } = require("react-dom/server");
  const names = Object.keys(locals);
  const jsx = `export default function F({ ${names.join(", ")} }) { return (<>${source.slice(at, end)}</>); }`;
  const out = await transformWithOxc(jsx, "fragment.jsx", { jsx: { runtime: "automatic" } });
  const code = out.code.replace(
    /from "react\/jsx-runtime"/g,
    `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
  );
  const mod = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  return renderToStaticMarkup(mod.default(locals));
}

const ROW_START = "{prLine && (";
const ROW_END = "<dt>Owner</dt>";

describe("P1 one line, from what the user asked and what the worker reported", () => {
  it("not asked: no line — whatever the payload carries", async () => {
    const f = await lineFn();
    for (const detail of [
      null, undefined, {}, { draft_pr: false }, { draft_pr: "true" },
      { draft_pr: false, draft_pr_outcome: { opened: true, url: PR_URL } },
    ]) {
      assert.equal(f(detail), null, JSON.stringify(detail));
    }
  });

  it("asked, nothing reported yet: says exactly that", async () => {
    const f = await lineFn();
    for (const outcome of [null, undefined, "opened"]) {
      assert.deepEqual(f({ draft_pr: true, draft_pr_outcome: outcome }), {
        text: "Draft pull request asked for — no outcome reported yet", url: null,
      });
    }
  });

  it("opened, with its github.com address: the link", async () => {
    const f = await lineFn();
    assert.deepEqual(f({ draft_pr: true, draft_pr_outcome: { opened: true, url: PR_URL } }), {
      text: "Draft pull request opened: ", url: PR_URL,
    });
  });

  it("opened, no address reported: opened, and says the address is unknown — no link to a guess", async () => {
    const f = await lineFn();
    assert.deepEqual(f({ draft_pr: true, draft_pr_outcome: { opened: true, url: null } }), {
      text: "Draft pull request opened — its address was not reported", url: null,
    });
  });

  const REFUSED = {
    no_remote: "No draft pull request — the repository has no git remote",
    gh_not_authenticated: "No draft pull request — gh is not signed in on the machine",
    push_failed: "No draft pull request — the push to the remote failed",
    pr_create_failed: "No draft pull request — gh pr create failed; the mission's branch was pushed and left on the remote",
    not_passed: "No draft pull request — the mission did not pass",
  };
  for (const [reason, text] of Object.entries(REFUSED)) {
    it(`refused (${reason}): "${text}"`, async () => {
      const f = await lineFn();
      assert.deepEqual(f({ draft_pr: true, draft_pr_outcome: { opened: false, reason } }), { text, url: null });
    });
  }

  it("a reason word the page does not know is said as not recognised — never guessed, never 'toString'", async () => {
    const f = await lineFn();
    for (const reason of ["network_down", "toString", "__proto__", undefined]) {
      assert.deepEqual(f({ draft_pr: true, draft_pr_outcome: { opened: false, reason } }), {
        text: "No draft pull request — the reason reported was not recognised", url: null,
      }, String(reason));
    }
  });
});

describe("P2 a stored string becomes an href only when it is an exact github.com PR address", () => {
  const NOT_A_PR = [
    "javascript:alert(1)",
    "http://github.com/acme/app/pull/1",
    "https://github.com.evil.example/acme/app/pull/1",
    "https://evil.example/github.com/acme/app/pull/1",
    "https://github.com/acme/app/issues/1",
    "https://github.com/acme/app/pull/1?x=1",
    `${PR_URL}\n`,
  ];
  for (const url of NOT_A_PR) {
    it(`${JSON.stringify(url)} is not linked`, async () => {
      const f = await lineFn();
      const line = f({ draft_pr: true, draft_pr_outcome: { opened: true, url } });
      assert.equal(line.url, null);
      assert.doesNotMatch(line.text, /javascript|evil|issues/);
    });
  }
});

describe("P3 rendered where the user reads the mission's facts", () => {
  it("the row sits in the header facts, before Owner, not behind the Technical record", () => {
    const src = read(VIEW);
    const row = src.indexOf("<dt>Pull request</dt>");
    assert.ok(row > 0, "the mission page has no Pull request row");
    const kv = src.indexOf('<dl className="kv">');
    const kvEnd = src.indexOf("</dl>", kv);
    assert.ok(row > kv && row < kvEnd, "the row must sit in the mission's header facts");
    assert.ok(row < src.indexOf("<dt>Owner</dt>"), "and before Owner");
    assert.ok(row < src.indexOf("<summary>Technical record</summary>"), "and not behind the disclosure");
    assert.match(src, /const prLine = draftPrOutcomeLine\(detail\);/, "the row reads the payload the page was handed");
  });

  it("opened: one row, the sentence and a link that opens away from the page", async () => {
    const f = await lineFn();
    const html = await renderFragment(ROW_START, ROW_END, { prLine: f({ draft_pr: true, draft_pr_outcome: { opened: true, url: PR_URL } }) });
    assert.equal(html, `<dt>Pull request</dt><dd>Draft pull request opened: <a href="${PR_URL}" target="_blank" rel="noopener noreferrer">${PR_URL}</a></dd>`);
  });

  it("refused: one row, the reason in words, no link", async () => {
    const f = await lineFn();
    const html = await renderFragment(ROW_START, ROW_END, { prLine: f({ draft_pr: true, draft_pr_outcome: { opened: false, reason: "no_remote" } }) });
    assert.equal(html, "<dt>Pull request</dt><dd>No draft pull request — the repository has no git remote</dd>");
  });

  it("not asked: nothing at all", async () => {
    const f = await lineFn();
    assert.equal(await renderFragment(ROW_START, ROW_END, { prLine: f({ draft_pr: false }) }), "");
  });
});

describe("P4 existing classes only", () => {
  it("the row adds no className and no inline style", () => {
    const src = read(VIEW);
    const at = src.indexOf(ROW_START);
    const block = src.slice(at, src.indexOf(ROW_END, at));
    assert.ok(block.includes("<dt>Pull request</dt>"), "HARNESS: wrong block");
    assert.doesNotMatch(block, /className=/);
    assert.doesNotMatch(block, /style=/);
  });
});
