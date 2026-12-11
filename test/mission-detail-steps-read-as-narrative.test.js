/**
 * Progress rail rows read as what happened, not as a column of effect labels.
 *
 * THE DEFECT THIS GUARDS. The rail used to draw `s.title || s.kind` and
 * nothing else, even though the Edge sends `detail` and `payload.target` for
 * every step. A row with no title (the report Edge fills a missing title with
 * the kind) showed the bare word "note" and hid its detail; a step of kind
 * `assistant` was indistinguishable from any other row and its prose never
 * reached the screen.
 *
 * HOW THIS FILE MEASURES. It RENDERS; it does not regex the source. A regex
 * over the view is satisfied by a comment, and by a `false &&` in front of the
 * read — which is how the previous version of this file could stay green while
 * proving nothing. Three layers, each able to go red on its own:
 *   1 · the pure helpers `stepNarrative` / `stepTargetText`, imported from the
 *       compiled `MissionProgressRow.jsx` and called;
 *   2 · `MissionProgressRow` drawn through react-dom/server;
 *   3 · `MissionDetailView` itself drawn through react-dom/server, with every
 *       relative `.jsx` import compiled recursively, so the CALL SITE is graded
 *       — a parent that passes `step={null}` leaves layer 2 green and turns
 *       layer 3 red.
 *
 * SEEDING LAYER 3. `detail` is fetched in a `useEffect`, which server rendering
 * never runs. The harness swaps the one line
 * `const [detail, setDetail] = useState(null);` for a seeded initial state and
 * asserts that line exists first — if it is renamed, this file fails loudly
 * rather than drawing an empty page and passing.
 *
 * MUTATIONS — each injected alone, watched red, and restored:
 *   · MissionProgressRow: `const n = null;`                    → layers 2 and 3
 *   · MissionDetailView call site: `step={null}`               → layer 3 only
 *   · MissionProgressRow: caveat drawn only when `!n.title`     → layers 2 and 3
 *   · stepNarrative: `detailOnly: false`                        → layers 1 and 2
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const ROW = join(ROOT, "src/components/os/views/MissionProgressRow.jsx");
const VIEW = join(ROOT, "src/components/os/views/MissionDetailView.jsx");

const DETAIL_STATE_LINE = "const [detail, setDetail] = useState(null);";
const SEEDED_STATE_LINE =
  "const [detail, setDetail] = useState(globalThis.__SEEDED_MISSION_DETAIL__ ?? null);";

/**
 * Compile a .jsx file to an importable data: URL. Relative `.jsx` imports are
 * compiled recursively; everything else resolves to a file URL. `patch` may
 * rewrite one file's source before compiling (the seeding, above).
 */
async function compile(file, patch = () => null, seen = new Map()) {
  if (seen.has(file)) return seen.get(file);
  const { transformWithOxc } = await import("vite");
  const raw = readFileSync(file, "utf8");
  const source = patch(file, raw) ?? raw;
  const out = await transformWithOxc(source, file.split("/").pop(), {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  const map = {};
  for (const [, spec] of out.code.matchAll(/from\s+"([^"]+)"/g)) {
    if (spec in map) continue;
    if (spec.startsWith(".")) {
      const abs = join(dir, spec);
      // eslint-disable-next-line no-await-in-loop
      map[spec] = abs.endsWith(".jsx") ? await compile(abs, patch, seen) : pathToFileURL(abs).href;
    } else {
      map[spec] = pathToFileURL(require.resolve(spec)).href;
    }
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (_w, spec) => `from "${map[spec]}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  seen.set(file, url);
  return url;
}

async function load(file, patch) {
  return import(await compile(file, patch));
}

function draw(Component, props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(Component, props));
}

let row;
before(async () => {
  row = await load(ROW);
});

/* ── 1 · the helpers ─────────────────────────────────────────────────────── */

describe("1 · stepNarrative reads a ledger row as what happened", () => {
  it("a note titled by the plane's own fallback shows its detail outright (detailOnly)", () => {
    const n = row.stepNarrative({ kind: "note", title: "note", detail: "wrote the file" });
    assert.equal(n.title, null, "the plane-filled title === kind is not a real title");
    assert.equal(n.detail, "wrote the file");
    assert.equal(n.detailOnly, true);
    assert.equal(n.modelWords, false);
  });

  it("kind assistant with text is the model's own words", () => {
    const n = row.stepNarrative({ kind: "assistant", title: "All tests pass", detail: "Ran the suite twice." });
    assert.equal(n.modelWords, true);
    assert.equal(n.title, "All tests pass");
    assert.equal(n.detail, "Ran the suite twice.");
  });

  it("a note carrying payload.index is not model words — kind decides, never a guessed shape", () => {
    const n = row.stepNarrative({ kind: "note", title: "Step", detail: "x", payload: { index: 3 } });
    assert.equal(n.modelWords, false);
  });

  it("an assistant row with no title and no detail is not model words", () => {
    const n = row.stepNarrative({ kind: "assistant" });
    assert.equal(n.modelWords, false);
    assert.equal(n.title, null);
    assert.equal(n.detail, null);
  });

  it("a target already spelled out in the title is not repeated", () => {
    const n = row.stepNarrative({
      kind: "file.write",
      title: "file.write bin/x.js",
      payload: { target: { path: "bin/x.js" } },
    });
    assert.equal(n.target, null);
  });

  it("a target not present in the title is surfaced, whitespace collapsed", () => {
    const n = row.stepNarrative({
      kind: "test.run",
      title: "test.run",
      payload: { target: { command: "npm   test\n--ci" } },
    });
    assert.equal(n.target, "npm test --ci");
  });

  it("stepTargetText reads path, command or url off an object payload, and a bare string", () => {
    assert.equal(row.stepTargetText({ path: "src/a.js" }), "src/a.js");
    assert.equal(row.stepTargetText({ command: "ls" }), "ls");
    assert.equal(row.stepTargetText({ url: "https://x" }), "https://x");
    assert.equal(row.stepTargetText("bare"), "bare");
    assert.equal(row.stepTargetText(null), null);
    assert.equal(row.stepTargetText({}), null);
  });

  it("a title different from detail keeps both, and the detail is foldable (not detailOnly)", () => {
    const n = row.stepNarrative({ kind: "file.write", title: "Wrote report.md", detail: "Seeded from the brief." });
    assert.equal(n.title, "Wrote report.md");
    assert.equal(n.detail, "Seeded from the brief.");
    assert.equal(n.detailOnly, false);
  });
});

/* ── 2 · the row, drawn ──────────────────────────────────────────────────── */

const fileStep = {
  kind: "file.write",
  title: "Wrote the report",
  detail: "Seeded from the brief.",
  payload: { target: { path: "docs/report.md" } },
};
const noteStep = { kind: "note", title: "note", detail: "wrote the file" };
const asstStep = {
  kind: "assistant",
  title: "All tests pass",
  detail: "Ran the suite twice.",
  payload: { source: "transcript", index: 2 },
};
const asstTitleOnly = { kind: "assistant", title: "All tests pass" };
const asstDetailOnly = { kind: "assistant", title: "assistant", detail: "Ran the suite twice." };

describe("2 · MissionProgressRow draws what the row says", () => {
  it("a file row shows its target in <code>, its detail folded under Detail, and a done dot", () => {
    const h = draw(row.default, { label: "Wrote the report", step: fileStep, index: 0, stepIdx: 1 });
    assert.match(h, /<code>docs\/report\.md<\/code>/);
    assert.match(h, /<details><summary[^>]*>Detail<\/summary><div[^>]*>Seeded from the brief\.<\/div><\/details>/);
    assert.match(h, /class="prog-step done"/);
  });

  it("a detail-only row shows its detail outright, not behind a toggle", () => {
    const h = draw(row.default, { label: "note", step: noteStep, index: 0, stepIdx: 0 });
    assert.match(h, /wrote the file/);
    assert.doesNotMatch(h, /<details>/);
  });

  it("an assistant row is quoted and labelled as an account, and takes no done/current class", () => {
    const h = draw(row.default, { label: "x", step: asstStep, index: 0, stepIdx: 0 });
    assert.match(h, /its account, not a verdict/);
    assert.match(h, /<blockquote[^>]*>“All tests pass”<\/blockquote>/);
    assert.match(h, /class="prog-step"/);
    assert.doesNotMatch(h, /prog-step (done|current)/);
    assert.match(h, /data-model-words="true"/);
    assert.match(h, /The passage as stored/);
    assert.doesNotMatch(h, /whole passage/i);
  });

  it("every model quote carries the completeness caveat once — title+detail, title-only, detail-only", () => {
    for (const step of [asstStep, asstTitleOnly, asstDetailOnly]) {
      const h = draw(row.default, { label: "x", step, index: 0, stepIdx: 0 });
      const label = JSON.stringify(step);
      assert.match(h, /data-model-words="true"/, `not drawn as model words: ${label}`);
      assert.equal(
        h.split(row.MODEL_PASSAGE_WHOLENESS).length - 1,
        1,
        `completeness caveat must appear exactly once for ${label}`,
      );
    }
  });

  it("a summary-timeline row (step null) is the bare label it always was", () => {
    const h = draw(row.default, { label: "Planned", step: null, index: 0, stepIdx: -1 });
    assert.equal(
      h,
      '<div class="prog-step"><div class="prog-dot"></div><div><div class="label">Planned</div></div></div>',
    );
  });
});

/* ── 3 · the view, drawn — grades the call site ─────────────────────────── */

describe("3 · MissionDetailView hands each ledger row to its Progress row", () => {
  let View;
  before(async () => {
    const viewSource = readFileSync(VIEW, "utf8");
    assert.ok(
      viewSource.includes(DETAIL_STATE_LINE),
      "seeding anchor moved: update DETAIL_STATE_LINE, or this file draws an empty page",
    );
    ({ default: View } = await load(VIEW, (file, src) =>
      (file === VIEW ? src.replace(DETAIL_STATE_LINE, SEEDED_STATE_LINE) : null)));
  });

  function drawMission(steps) {
    globalThis.__SEEDED_MISSION_DETAIL__ = { steps, steps_loaded: true };
    try {
      return draw(View, {
        missionId: "m-1",
        missionSummary: { id: "m-1", title: "Write the report", status: "running" },
        client: null,
        workspaceId: "ws-1",
        onBack: () => {},
        team: [],
      });
    } finally {
      delete globalThis.__SEEDED_MISSION_DETAIL__;
    }
  }

  it("the seeded ledger reaches the Progress rail at all (the harness is not drawing an empty page)", () => {
    const h = drawMission([fileStep]);
    assert.match(h, /class="progress"/);
    assert.match(h, /class="prog-step[^"]*"/);
    assert.match(h, /Wrote the report/);
  });

  it("a ledger row's target and detail reach the page", () => {
    const h = drawMission([fileStep, noteStep]);
    assert.match(h, /<code>docs\/report\.md<\/code>/);
    assert.match(h, />Detail<\/summary>/);
    assert.match(h, /wrote the file/);
  });

  it("a model-words row reaches the page quoted, with its caveat", () => {
    const h = drawMission([fileStep, asstStep]);
    assert.match(h, /its account, not a verdict/);
    assert.match(h, /data-model-words="true"/);
    assert.ok(h.includes(row.MODEL_PASSAGE_WHOLENESS), "caveat missing from the drawn view");
  });
});
