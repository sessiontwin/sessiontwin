/**
 * A MISSION SHOWS HOW OFTEN IT ASKED — criterion 18, the "shown" half.
 *
 * docs/ACCEPTANCE-23.md row 18 (CTO ruling, 2026-10-03): MET means the count is
 * measured AND shown per mission. The measured half has a decider
 * (`scripts/criterion-18-interventions.mjs`). The shown half did not exist: the
 * mission page printed approvals only inside the collapsed Technical record, as
 * `detail?.approvals?.map(...) || []` — and `mission_detail` on the plane never
 * returned `approvals`, so that list was `[]` one hundred per cent of the time.
 * An empty list over a read that never happened is §38's exact failure.
 *
 * THE RULE IS THE ROOT DECIDER'S, NOT A NEW ONE. Three lines of
 * `scripts/criterion-18-interventions.mjs` define it, and the vectors below
 * are lifted from its own suite (`scripts/an-unanswered-question-is-not-an-
 * intervention.test.mjs`) rather than imported, because this package must test
 * standalone in its own CI clone:
 *
 *   :74  a non-array is `measured: false` — nothing is known, and that is not 0
 *   :84  an answered question is `a.answered === true`, never a truthy value
 *   :95  only rows naming a mission count — objective-scoped rows are not
 *        attributed to any mission
 *
 * WHAT THE PAGE SAYS, AND WHY IT IS NOT "INTERVENTIONS". The root script counts
 * every answered row, but the schema lets three answerers close a question
 * (`answered_by in ('human','twin','policy')`, migration 20260813020000) and
 * policy auto-denies are rows too. Calling that total "human interventions"
 * would be a label the number does not support. So the page prints the total
 * the decider prints, under the name of what it counts — "Questions answered"
 * — and splits it by answerer, with an answerer the row does not name shown as
 * Unknown and never folded into "a person". Not a rate (no denominator exists),
 * not a score, not hours (ENGINEERING.md's north star is hours avoided, and a
 * count of answers is not that).
 *
 * "a person", not "you": `answered_by: "human"` is any member of the
 * workspace, and `src/lib/twin.js` (`twinProfile`) already records that a
 * teammate answering in a shared workspace is the case where the two differ.
 *
 * EXECUTED, NOT GREPPED. The rule runs here, and the page line is rendered from
 * the component's own JSX. The plane half (the Edge read itself) is executed
 * under Deno in `supabase/test/mission-detail-reads-its-own-questions.test.mjs`.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { NOT_MEASURED, UNKNOWN } from "../src/lib/honest-display.js";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/* Imported inside each test: a missing module fails each test by name, not the file. */
const lib = () => import("../src/lib/mission-interventions.js");

const row = (over = {}) => ({ id: `a-${Math.random().toString(36).slice(2)}`, mission_id: "m-1", answered: false, ...over });
const loaded = (approvals, over = {}) => ({ approvals, approvals_loaded: true, approvals_truncated: false, ...over });

/* ── the decider's vectors, embedded ─────────────────────────────────────── */

/* Each: rows, the mission asked about, and what the ROOT `tally(rows)
 * .perMission.get(mission) || 0` returns for it. `open` is this page's own
 * per-mission figure (the root `open` is queue-wide) and is not a parity claim. */
const LOOSE = [false, null, undefined, 0, "", "true", "yes", 1, {}, []];
const VECTORS = [
  {
    name: ":84 only `answered === true` is an answer",
    rows: [...LOOSE.map((answered) => row({ answered })), row({ answered: true })],
    mission: "m-1", answered: 1, open: LOOSE.length,
  },
  {
    name: ":95 objective-scoped rows are not attributed to the mission",
    rows: [
      ...Array.from({ length: 54 }, () => row({ mission_id: null, answered: true })),
      ...Array.from({ length: 18 }, () => row({ mission_id: "m-1", answered: true })),
    ],
    mission: "m-1", answered: 18, open: 0,
  },
  ...[["m-a", 4, 0], ["m-b", 2, 0], ["m-c", 1, 0], ["m-d", 0, 1]].map(([mission, answered, open]) => ({
    name: `the per-mission count is a count per mission (${mission})`,
    rows: [
      ...Array.from({ length: 4 }, () => row({ mission_id: "m-a", answered: true })),
      ...Array.from({ length: 2 }, () => row({ mission_id: "m-b", answered: true })),
      row({ mission_id: "m-c", answered: true }),
      row({ mission_id: "m-d", answered: false }),
    ],
    mission, answered, open,
  })),
];

describe("the rule is the criterion-18 decider's rule, executed", () => {
  for (const v of VECTORS) {
    it(v.name, async () => {
      const { missionQuestions } = await lib();
      const q = missionQuestions(loaded(v.rows), v.mission);
      assert.equal(q.measured, true);
      assert.equal(q.answered, v.answered, "answered questions on this mission");
      assert.equal(q.open, v.open, "open questions on this mission");
    });
  }

  it("the embedded vectors agree with the root decider, when it is beside this checkout", async (t) => {
    const decider = join(ROOT, "..", "scripts", "criterion-18-interventions.mjs");
    if (!existsSync(decider)) {
      t.skip("NOT_MEASURED: scripts/criterion-18-interventions.mjs is not beside this checkout; the vectors above carry the parity");
      return;
    }
    const { tally } = await import(pathToFileURL(decider).href);
    for (const v of VECTORS) {
      assert.equal(tally(v.rows).perMission.get(v.mission) || 0, v.answered, `root tally disagrees on: ${v.name}`);
    }
  });

  it(":74 a non-array is not measured — and is never zero", async () => {
    const { missionQuestions } = await lib();
    for (const bad of [null, undefined, {}, { message: "permission denied" }, "rows", 0]) {
      const q = missionQuestions(loaded(bad), "m-1");
      assert.equal(q.measured, false, `${JSON.stringify(bad)} must not measure`);
      assert.equal(q.answered, null, "and must not present a count of zero");
      assert.equal(q.open, null);
      assert.equal(q.by, null);
    }
  });

  it("rows of another mission are neither counted nor called open", async () => {
    const { missionQuestions } = await lib();
    const q = missionQuestions(loaded([
      row({ mission_id: "m-2", answered: true, answered_by: "human" }),
      row({ mission_id: "m-2", answered: false }),
    ]), "m-1");
    assert.deepEqual([q.answered, q.open], [0, 0]);
  });
});

describe("the split says who answered, and Unknown when the row does not say", () => {
  it("human / twin / policy are kept apart and sum to the total", async () => {
    const { missionQuestions } = await lib();
    const q = missionQuestions(loaded([
      row({ answered: true, answered_by: "human" }),
      row({ answered: true, answered_by: "human" }),
      row({ answered: true, answered_by: "twin" }),
      row({ answered: true, answered_by: "policy" }),
      row({ answered: false }),
    ]), "m-1");
    assert.deepEqual(q.by, { human: 2, twin: 1, policy: 1, unknown: 0 });
    assert.equal(q.answered, 4);
    assert.equal(q.by.human + q.by.twin + q.by.policy + q.by.unknown, q.answered);
  });

  it("an answer that names no answerer is Unknown, never folded into a person", async () => {
    const { missionQuestions } = await lib();
    /* THE INPUT: every way a row can fail to name its answerer. Folding any
     * of these into `human` would print human attention that is not on record. */
    const odd = [undefined, null, "", "Human", "founder", "me", 1];
    const q = missionQuestions(loaded(odd.map((answered_by) => row({ answered: true, answered_by }))), "m-1");
    assert.deepEqual(q.by, { human: 0, twin: 0, policy: 0, unknown: odd.length });
  });
});

describe("what the page says", () => {
  it("a measured mission: the total, then who answered, then what is still open", async () => {
    const { missionQuestions, questionsAnsweredText } = await lib();
    const s = questionsAnsweredText(missionQuestions(loaded([
      row({ answered: true, answered_by: "human" }),
      row({ answered: true, answered_by: "human" }),
      row({ answered: true, answered_by: "twin" }),
      row({ answered: false }),
    ]), "m-1"));
    assert.equal(s, "3 — 2 by a person · 1 by the Twin · 0 by policy · 1 still open");
  });

  it("Unknown answerers are printed as Unknown, with their count", async () => {
    const { missionQuestions, questionsAnsweredText } = await lib();
    const s = questionsAnsweredText(missionQuestions(loaded([
      row({ answered: true, answered_by: "policy" }),
      row({ answered: true }),
    ]), "m-1"));
    assert.equal(s, `2 — 0 by a person · 0 by the Twin · 1 by policy · 1 by ${UNKNOWN}`);
  });

  it("an empty read says only what was read: no question REACHED the office, not that none was raised", async () => {
    /* The rows are what reached the plane. A worker-side decision whose
     * mirror post failed never becomes a row, so an empty read cannot
     * support "no question was raised on this mission". */
    const { missionQuestions, questionsAnsweredText } = await lib();
    const s = questionsAnsweredText(missionQuestions(loaded([]), "m-1"));
    assert.equal(s, "0 — no question from this mission reached the office");
    assert.doesNotMatch(s, /was raised|was asked|never asked/i, s);
    assert.equal(
      questionsAnsweredText(missionQuestions(loaded([row({ answered: false }), row({ answered: false })]), "m-1")),
      "0 · 2 still open",
    );
  });

  it("a cut read says AT LEAST, and every count after it is only 'of those read'", async () => {
    const { missionQuestions, questionsAnsweredText } = await lib();
    const rows = [row({ answered: true, answered_by: "human" }), row({ answered: false })];
    assert.equal(
      questionsAnsweredText(missionQuestions(loaded(rows, { approvals_truncated: true }), "m-1")),
      "at least 1 (older questions were not read) — of those read: 1 by a person · 0 by the Twin · 0 by policy · 1 still open",
    );
    /* A read that did not say whether it was cut is "at least" too, and the
     * line may not claim the plane said it was cut. */
    const unsaid = questionsAnsweredText(missionQuestions(loaded(rows, { approvals_truncated: undefined }), "m-1"));
    assert.equal(
      unsaid,
      "at least 1 (the plane did not say whether every question was read) — of those read: 1 by a person · 0 by the Twin · 0 by policy · 1 still open",
    );
    /* Nothing answered among the rows read, on a cut read. */
    assert.equal(
      questionsAnsweredText(missionQuestions(loaded([row({ answered: false })], { approvals_truncated: true }), "m-1")),
      "at least 0 (older questions were not read) — of those read: 1 still open",
    );
    assert.equal(
      questionsAnsweredText(missionQuestions(loaded([], { approvals_truncated: true }), "m-1")),
      "at least 0 (older questions were not read)",
    );
  });

  it("a cut read never prints a bare per-answerer breakdown as if it were the whole mission", async () => {
    const { missionQuestions, questionsAnsweredText } = await lib();
    const rows = Array.from({ length: 200 }, () => row({ answered: true, answered_by: "human" }));
    for (const flag of [true, undefined, null]) {
      const s = questionsAnsweredText(missionQuestions(loaded(rows, { approvals_truncated: flag }), "m-1"));
      assert.match(s, /^at least 200 \(/, s);
      // Every breakdown count sits after "of those read:", never straight after the total.
      assert.doesNotMatch(s, /^at least 200 — \d+ by /, s);
      assert.match(s, / — of those read: 200 by a person · /, s);
    }
  });

  it("a MISSING truncation flag reads 'at least' — the key absent, null or undefined; only false is whole", async () => {
    /* Pins `atLeast = approvals_truncated !== false`. Under `=== true` every
     * case below except `false` would print a bare, complete-looking total. */
    const { missionQuestions, questionsAnsweredText } = await lib();
    const rows = [row({ answered: true, answered_by: "twin" })];
    const absent = { approvals: rows, approvals_loaded: true };
    assert.equal(Object.prototype.hasOwnProperty.call(absent, "approvals_truncated"), false, "HARNESS: the key must be absent");
    const cases = {
      "the key absent": absent,
      "null": { ...absent, approvals_truncated: null },
      "undefined": { ...absent, approvals_truncated: undefined },
      "a string the plane never sends": { ...absent, approvals_truncated: "false" },
    };
    for (const [name, detail] of Object.entries(cases)) {
      const q = missionQuestions(detail, "m-1");
      assert.equal(q.atLeast, true, `${name}: atLeast`);
      assert.equal(q.cut, null, `${name}: the plane did not SAY it was cut`);
      assert.match(questionsAnsweredText(q), /^at least 1 \(the plane did not say/, name);
    }
    const said = missionQuestions({ ...absent, approvals_truncated: true }, "m-1");
    assert.equal(said.atLeast, true);
    assert.equal(said.cut, true);
    const whole = missionQuestions({ ...absent, approvals_truncated: false }, "m-1");
    assert.equal(whole.atLeast, false);
    assert.equal(whole.cut, false);
    assert.equal(questionsAnsweredText(whole), "1 — 0 by a person · 1 by the Twin · 0 by policy");
  });

  it("a FAILED read, an ABSENT read and a non-array all print Not measured — never 0", async () => {
    const { missionQuestions, questionsAnsweredText } = await lib();
    const cases = {
      "the plane says the read failed": { approvals: null, approvals_loaded: false, approvals_error: "internal_error" },
      "a stale array beside a failed read": { approvals: [row({ answered: true })], approvals_loaded: false },
      "an older plane that never read approvals": { mission: {}, steps: [] },
      "an array with no word on whether it was read": { approvals: [] },
      "no payload": null,
    };
    for (const [name, detail] of Object.entries(cases)) {
      const s = questionsAnsweredText(missionQuestions(detail, "m-1"));
      assert.equal(s, NOT_MEASURED, `${name}: printed ${JSON.stringify(s)}`);
    }
  });

  it("the copy is a count: no rate, score, hours, percentage or 'intervention'", async () => {
    const { missionQuestions, questionsAnsweredText } = await lib();
    const samples = [
      loaded([row({ answered: true, answered_by: "human" }), row({ answered: true }), row()]),
      loaded([row({ answered: true, answered_by: "twin" })], { approvals_truncated: true }),
      loaded([]),
      null,
    ].map((d) => questionsAnsweredText(missionQuestions(d, "m-1")));
    for (const s of samples) {
      assert.doesNotMatch(s, /intervention|rate|score|hour|%|saved|trust|health/i, s);
    }
  });
});

describe("the page renders the line where the user reads, from the plane's own payload", () => {
  const VIEW = "src/components/os/views/MissionDetailView.jsx";

  /** Render one JSX fragment cut from the component, with the named locals bound. */
  async function renderFragment(source, startMarker, endMarker, locals) {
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

  it("the row is a header fact, not inside the Technical record", () => {
    const src = read(VIEW);
    const row = src.indexOf("<dt>Questions answered</dt>");
    assert.ok(row > 0, "the mission page has no Questions answered row");
    const kv = src.indexOf('<dl className="kv">');
    const kvEnd = src.indexOf("</dl>", kv);
    assert.ok(row > kv && row < kvEnd, "the row must sit in the mission's header facts");
    assert.ok(row < src.indexOf("<summary>Technical record</summary>"), "and not behind the disclosure");
  });

  it("the line comes from the rule above, over the payload the page was handed", () => {
    const src = read(VIEW);
    assert.match(src, /from "\.\.\/\.\.\/\.\.\/lib\/mission-interventions\.js"/);
    assert.match(src, /questionsAnsweredText\(missionQuestions\(detail, missionId\)\)/);
  });

  it("rendered: the count the user reads, and Not measured when the read failed", async () => {
    const { missionQuestions, questionsAnsweredText } = await lib();
    const src = read(VIEW);
    const start = "{questionLine && (";
    const end = "{why && (";
    const measured = questionsAnsweredText(missionQuestions(loaded([
      row({ answered: true, answered_by: "human" }),
      row({ answered: true, answered_by: "twin" }),
    ]), "m-1"));
    const html = await renderFragment(src, start, end, { questionLine: measured });
    assert.equal(html, "<dt>Questions answered</dt><dd>2 — 1 by a person · 1 by the Twin · 0 by policy</dd>");

    const failed = questionsAnsweredText(missionQuestions({ approvals: null, approvals_loaded: false }, "m-1"));
    assert.equal(
      await renderFragment(src, start, end, { questionLine: failed }),
      `<dt>Questions answered</dt><dd>${NOT_MEASURED}</dd>`,
    );
    assert.equal(await renderFragment(src, start, end, { questionLine: null }), "", "no payload yet: nothing is claimed");
  });

  it("the Technical record no longer prints [] for approvals nobody read", () => {
    const src = read(VIEW);
    const at = src.indexOf("<summary>Technical record</summary>");
    const blob = src.slice(at, at + 6000);
    /* The whole `approvals:` value, up to the next key — whatever its shape
     * (`|| []`, a ternary, a default), it may not fall back to an empty list. */
    const m = blob.match(/\n\s*approvals:\s*([\s\S]*?),\n\s*approvals_loaded:/);
    assert.ok(m, "the Technical record has no `approvals:` entry followed by `approvals_loaded:`");
    const expr = blankComments(m[1]);
    assert.doesNotMatch(expr, /\[\s*\]/, `an unread queue printed as []: ${expr.trim()}`);
    assert.match(expr, /:\s*null\s*$/, `the unread case must be null: ${expr.trim()}`);
    assert.match(blob, /approvals_loaded: detail\?\.approvals_loaded \?\? null/);
  });

  it("local preview hands the page a read the rule can measure", async () => {
    const { missionQuestions, questionsAnsweredText } = await lib();
    const { createDevClient, DEV_WS_ID } = await import("../src/lib/dev-client.js");
    const client = createDevClient({ empty: false });
    const detail = await client.functions.invoke("workspace", {
      action: "mission_detail", workspace_id: DEV_WS_ID, mission_id: "m2",
    });
    assert.equal(detail.approvals_loaded, true);
    assert.equal(detail.approvals_truncated, false);
    const q = missionQuestions(detail, "m2");
    assert.equal(q.measured, true);
    assert.ok(q.answered + q.open >= 1, "the seeded m2 questions are on the page");
    assert.notEqual(questionsAnsweredText(q), NOT_MEASURED);
  });
});
