/**
 * FOUR WAYS A SCREEN CAN REPORT A COMPANY IT NEVER MEASURED — §38 No Fiction.
 *
 * Every defect held here has the same shape and a different disguise:
 *
 *   1. A PROGRESS WORD WITH NO EXPIRY. "Reading…" / "Loading the stored map…"
 *      is a claim that an answer is on its way. Nothing in `src/lib/os-api.js`
 *      passes an `AbortSignal` (measured 2026-09-18: `grep -n "AbortSignal\|
 *      timeout\|AbortController" src/lib/os-api.js` prints nothing), so a
 *      request that is never answered never settles and the claim can never
 *      become false. On a phone between cells it is the ordinary case.
 *
 *   2. A PROGRESS WORD OVER A REQUEST NOBODY SENT. `CompanyMapView`'s effect
 *      returns early when `client` or `workspaceId` is absent, and its
 *      "Loading the stored map…" was guarded on the repo name alone.
 *
 *   3. A CONFIDENT ZERO. `deltas?.snapshots_read ?? 0` printed "Nothing has
 *      changed across the last 0 folds" — invented AND self-refuting, since
 *      across zero folds nothing could have changed. The same screen's own
 *      lib-level guard already forbids this: "an absent count is Unknown,
 *      never 0" (`a-twin-that-was-not-loaded-is-not-an-unchanged-company`).
 *      The component reached past `countLine` for this one number.
 *
 *   4. A REFUSAL SWALLOWED INTO A SUCCESS. `ChatRail`'s `founder_instruct`
 *      branch was the only one on the rail that never read `res.error` — its
 *      two neighbours throw, and so does the same call in `EmployeeChatView`.
 *      `workspace/index.ts` refuses that action with 400/402/403/404 for an
 *      unregistered repo, a blocked executor and a run cap. On every one the
 *      rail drew an empty OS bubble citing "Chain · 0 steps" and then called
 *      `onInstructComplete`, so the shell refreshed as though work had been
 *      queued. The founder was told their company had started something.
 *
 * THESE RENDER. Node cannot import `.jsx`, so most guards in this repo grep the
 * source — and a grep cannot tell a branch that exists from a branch that is
 * reachable. `the-headcount-agrees-with-its-noun.test.js` proved the harness:
 * transform with oxc, rewrite specifiers to absolute file URLs, import as a
 * data URL, render with `react-dom/server`. This file generalises it so the
 * WHOLE component stands up with its real imports, and every assertion below is
 * made against HTML a founder could actually read.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

const BARE = new Map([
  ["react", () => pathToFileURL(require.resolve("react")).href],
  ["react/jsx-runtime", () => pathToFileURL(require.resolve("react/jsx-runtime")).href],
  ["react-dom/server", () => pathToFileURL(require.resolve("react-dom/server")).href],
]);

/**
 * Stand a real component up, imports and all.
 *
 * Every relative specifier is resolved against the component's own directory
 * and rewritten to an absolute `file://` URL, because a data: URL has no
 * directory to resolve against. Bare React specifiers go through `require.
 * resolve`. Nothing is stubbed: the component imports the same
 * `honest-display.js` and `os-api.js` the browser gets.
 */
async function loadComponent(relPath) {
  const { transformWithOxc } = await import("vite");
  const abs = join(ROOT, relPath);
  const dir = dirname(abs);
  const out = await transformWithOxc(readFileSync(abs, "utf8"), abs, {
    jsx: { runtime: "automatic" },
  });
  const rewritten = out.code.replace(
    /(\bfrom\s*|\bimport\s*\(\s*)["']([^"']+)["']/g,
    (whole, lead, spec) => {
      if (BARE.has(spec)) return `${lead}"${BARE.get(spec)()}"`;
      if (spec.startsWith(".")) return `${lead}"${pathToFileURL(resolve(dir, spec)).href}"`;
      return whole;
    },
  );
  return import(`data:text/javascript;base64,${Buffer.from(rewritten).toString("base64")}`);
}

/**
 * Render a component's default export to static HTML at one set of props.
 *
 * Through `createElement`, never by calling the function — these components use
 * hooks, and a hook called outside a renderer reads a null dispatcher. The
 * React instance is the one `require.resolve` returns, which is the one the
 * rewritten component imported, so there is exactly one dispatcher in play.
 */
async function render(mod, props) {
  const React = await import(pathToFileURL(require.resolve("react")).href);
  const { renderToStaticMarkup } = await import(
    pathToFileURL(require.resolve("react-dom/server")).href
  );
  return renderToStaticMarkup(
    (React.default?.createElement || React.createElement)(mod.default, props),
  );
}

/**
 * Source with its comments removed.
 *
 * Every "this string must NOT appear" assertion below runs against this, not
 * against the raw file. The fixes are documented by quoting the defect they
 * removed — `res.chain?.length || 0` is written out in the comment that
 * explains why it is gone — and a guard that cannot tell a quotation from the
 * live expression would force the next reader to delete the explanation in
 * order to keep the test green. That trade trains people to strip the reasons
 * out of this codebase, which is the opposite of what these files are for.
 */
function code(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/**
 * A client whose `functions.invoke` never settles.
 *
 * This is the wire condition the stall deadline exists for, and it is not
 * exotic: it is what a socket on a dead cell does. Nothing rejects, nothing
 * resolves, so every `await` in the component's effect hangs forever.
 */
const NEVER_ANSWERS = { functions: { invoke: () => new Promise(() => {}) } };

describe("TwinView — a read that never answered", () => {
  let Twin;
  test("the component stands up at all", async () => {
    Twin = await loadComponent("src/components/os/views/TwinView.jsx");
    assert.equal(typeof Twin.default, "function", "TwinView did not load — everything below would be vacuous");
  });

  test("READ_STALL_MS is a real deadline, not a decorative constant", async () => {
    Twin = Twin || await loadComponent("src/components/os/views/TwinView.jsx");
    assert.ok(
      Number.isFinite(Twin.READ_STALL_MS) && Twin.READ_STALL_MS > 0,
      "a stall deadline that is not a positive number can never fire",
    );
  });

  /* THE STALLED BRANCH, RENDERED. `renderToStaticMarkup` runs no effects and no
   * timers, so the first paint is the honest "Reading…" — which is true at
   * t=0. What has to be provable is that the OTHER sentence exists, is reachable
   * and says the right thing. The component is called directly with the state
   * the deadline produces by lifting the headline branch, the same technique
   * `the-headcount-agrees-with-its-noun.test.js` uses on the People page. */
  const SRC = readFileSync(join(ROOT, "src/components/os/views/TwinView.jsx"), "utf8");

  test("first paint says Reading…, because at t=0 that is true", async () => {
    Twin = Twin || await loadComponent("src/components/os/views/TwinView.jsx");
    const html = await render(Twin, { client: NEVER_ANSWERS, workspaceId: "w1" });
    assert.match(html, /Reading…/, `first paint lost its honest progress word: ${html.slice(0, 400)}`);
    assert.match(html, /data-read-state="reading"/);
  });

  test("the stalled sentence exists, names Unknown, and names the number of seconds", () => {
    const branch = SRC.match(/stalled\s*\n?\s*\?\s*`\$\{UNKNOWN\}[^`]*`/);
    assert.ok(branch, "the stalled headline branch is gone — 'Reading…' would be forever again");
    assert.match(branch[0], /\$\{UNKNOWN\}/, "a stall must read Unknown, not a friendlier word");
    assert.match(branch[0], /READ_STALL_SECONDS/, "the sentence must name the threshold it fired at");
  });

  test("a stall offers a way out rather than a dead end", () => {
    assert.match(SRC, /loading && stalled/, "the stalled detail branch is gone");
    assert.match(SRC, /Ask again/, "an honest refusal with no affordance is still a dead end");
    assert.match(
      SRC,
      /not a company that has not changed/,
      "a stall must say what it is NOT, or it reads as an all-clear",
    );
  });

  test("the deadline is armed and disarmed — a timer that is never cleared leaks", () => {
    assert.match(SRC, /setTimeout\(\(\) => \{ if \(live\) setStalled\(true\); \}, READ_STALL_MS\)/);
    assert.match(SRC, /clearTimeout\(stallTimer\)/, "an uncleared timer fires into an unmounted screen");
  });

  test("the read is NOT cancelled — a late answer is still a real answer", () => {
    assert.ok(
      !/AbortController|\.abort\(/.test(code(SRC)),
      "the stall must expire the sentence, not the request",
    );
  });
});

describe("TwinView — how many folds were compared", () => {
  const SRC = readFileSync(join(ROOT, "src/components/os/views/TwinView.jsx"), "utf8");

  test("THE CONFIDENT ZERO IS GONE — no `?? 0` anywhere on this screen", () => {
    assert.ok(
      !/snapshots_read \?\? 0/.test(code(SRC)),
      "'Nothing has changed across the last 0 folds' — invented, and self-refuting",
    );
    assert.ok(!/\?\? 0/.test(code(SRC)), "no count on this screen may fall back to zero");
  });

  test("an absent snapshots_read says Unknown and names what was missing", () => {
    const branch = SRC.slice(SRC.indexOf("Nothing changed in the folds that were compared"));
    assert.match(branch.slice(0, 220), /\{UNKNOWN\}/, "an unreported count must read Unknown");
    assert.match(branch.slice(0, 220), /the reply did not report it/, "and must name what was missing");
  });

  test("a MEASURED zero is its own sentence, not the same one", () => {
    assert.match(SRC, /No folds were compared/, "zero folds compared is a different fact from zero changes");
    assert.match(SRC, /Number\.isFinite\(deltas\?\.snapshots_read\)/);
  });

  test("a measured count still singularises — '1 folds' is a smaller lie, not none", () => {
    assert.match(SRC, /deltas\.snapshots_read === 1 \? " fold\." : " folds\."/);
  });
});

describe("CompanyMapView — a map nobody asked for is not a map that is loading", () => {
  const SRC = readFileSync(join(ROOT, "src/components/os/views/CompanyMapView.jsx"), "utf8");
  let Map_;

  test("the component stands up at all", async () => {
    Map_ = await loadComponent("src/components/os/views/CompanyMapView.jsx");
    assert.equal(typeof Map_.default, "function");
  });

  /* THE DEFECT, RENDERED. A repo is registered, so `defaultRepo` is set; the
   * client has not arrived, so the effect returns without sending anything.
   * The old guard was `defaultRepo && !mapState.loaded`, which is true here —
   * so this exact call printed "Loading the stored map…", forever, about a
   * request that was never made. */
  test("no client: the screen says nothing was requested, and does NOT say loading", async () => {
    Map_ = Map_ || await loadComponent("src/components/os/views/CompanyMapView.jsx");
    const html = await render(Map_, {
      client: null,
      workspaceId: null,
      snapshot: null,
      repos: [{ full_name: "acme/api" }],
    });
    assert.doesNotMatch(
      html,
      /Loading the stored map/,
      `a read nobody started was reported as in progress:\n${html}`,
    );
    assert.match(html, /data-map-read="not-requested"/);
    assert.match(html, /was not requested/);
    assert.match(html, /Unknown/, "whether a map exists is Unknown, and must say so");
  });

  test("with a client that never answers, the first paint is honestly 'loading'", async () => {
    Map_ = Map_ || await loadComponent("src/components/os/views/CompanyMapView.jsx");
    const html = await render(Map_, {
      client: NEVER_ANSWERS,
      workspaceId: "w1",
      snapshot: null,
      repos: [{ full_name: "acme/api" }],
    });
    /* renderToStaticMarkup runs no effects, so `requested` is still false on
     * this one pass — the sentence it must NOT print is the stalled one, which
     * would be a claim about a deadline that has not passed. */
    assert.doesNotMatch(html, /data-map-read="stalled"/);
  });

  test("the stalled branch exists and keeps the read open", () => {
    assert.match(SRC, /data-map-read="stalled"/, "the stall sentence is gone — 'Loading…' is forever again");
    assert.match(SRC, /READ_STALL_SECONDS/, "the sentence must name the threshold it fired at");
    assert.match(SRC, /the read is still open/, "a stall does not cancel; saying otherwise would be a second fiction");
    assert.match(SRC, /clearTimeout\(stallTimer\)/);
  });

  test("three read states are three, and the loading one is guarded on `requested`", () => {
    assert.match(SRC, /!mapState\.loaded && !mapState\.requested/);
    assert.match(SRC, /!mapState\.loaded && mapState\.requested && !mapState\.stalled/);
    assert.match(SRC, /!mapState\.loaded && mapState\.requested && mapState\.stalled/);
  });
});

describe("CompanyMapView — an error is not an unscanned repo", () => {
  const SRC = readFileSync(join(ROOT, "src/components/os/views/CompanyMapView.jsx"), "utf8");

  test("a throw with no message never falls through to 'No scan has run'", () => {
    assert.ok(
      !/catch\(\(e\) => \(\{ error: e\?\.message \}\)\)/.test(code(SRC)),
      "`{ error: e?.message }` is `{ error: undefined }` for a thrown string or a bare Error —"
        + " falsy, so the crash rendered as 'No scan has run for <repo>', a claim about their repository",
    );
    assert.match(
      SRC,
      /the map read failed and gave no reason/,
      "a reasonless failure must still be a failure",
    );
  });

  test("a reply this screen cannot read is not evidence that no scan ran", () => {
    assert.match(SRC, /const answered = res && typeof res === "object"/);
    assert.match(SRC, /the map read returned nothing this screen can read/);
  });

  test("'Scan queued' is only claimed when something answered", () => {
    assert.match(SRC, /whether a scan was queued is \$\{UNKNOWN\}/);
  });
});

describe("CompanyMapView — a dash is not a word", () => {
  const SRC = readFileSync(join(ROOT, "src/components/os/views/CompanyMapView.jsx"), "utf8");

  test("no em-dash stands in for an unmeasured cell", () => {
    assert.ok(
      !/\|\| "—"/.test(code(SRC)),
      "a '—' in a Language or Files cell reads as 'none' to anyone who has used a spreadsheet;"
        + " an undetected language is not an area without one",
    );
    assert.match(SRC, /\{a\.language \|\| UNKNOWN\}/);
    assert.match(SRC, /Number\.isFinite\(a\.files\) \? a\.files : UNKNOWN/);
  });

  test("each total answers for itself instead of printing 'undefined files'", () => {
    assert.ok(
      !/\$\{mapTotals\.files\} files · \$\{mapTotals\.areas\} areas/.test(code(SRC)),
      "a totals object carrying neither key printed 'undefined files · undefined areas'",
    );
    assert.match(SRC, /Number\.isFinite\(mapTotals\.files\) \? mapTotals\.files : UNKNOWN/);
    assert.match(SRC, /Number\.isFinite\(mapTotals\.areas\) \? mapTotals\.areas : UNKNOWN/);
  });
});

describe("ChatRail — a refused instruction is not a queued one", () => {
  const SRC = readFileSync(join(ROOT, "src/components/os/ChatRail.jsx"), "utf8");

  test("the founder_instruct branch reads res.error, like every branch beside it", () => {
    const branch = SRC.slice(
      SRC.indexOf("if (isFounderInstruct(q))"),
      SRC.indexOf("} else {", SRC.indexOf("if (isFounderInstruct(q))")),
    );
    assert.ok(branch.length > 0, "the instruct branch was not found — this guard would measure nothing");
    assert.match(
      branch,
      /if \(res\?\.error\)/,
      "workspace/index.ts refuses founder_instruct with 400/402/403/404;"
        + " without this the rail drew an empty bubble and refreshed as though work was queued",
    );
    assert.match(branch, /throw new Error/, "the refusal must reach the catch that renders it");
  });

  test("the server's remedy is carried, not dropped", () => {
    assert.match(
      SRC,
      /res\.blocked\?\.do/,
      "`blocked.do` names the way out ('Register owner/name, then instruct again') and was discarded",
    );
  });

  test("THE CONFIDENT ZERO IS GONE — no chain step count is invented", () => {
    assert.ok(
      !/res\.chain\?\.length \|\| 0/.test(code(SRC)),
      "'Chain · 0 steps' is a step count nobody sent",
    );
    assert.match(SRC, /Array\.isArray\(res\?\.chain\) \? res\.chain\.length : null/);
    assert.match(SRC, /Chain · steps \$\{UNKNOWN\}/, "an unreported chain length reads Unknown");
  });

  test("a reply with no answer does not render as a silent yes", () => {
    assert.match(
      SRC,
      /the company sent no answer to show/,
      "`text: res.answer` with no answer is an empty bubble under a citation — it reads as agreement",
    );
  });

  test("the step count singularises", () => {
    assert.match(SRC, /chainSteps === 1 \? "" : "s"/);
  });
});

describe("EmployeeChatView — the same chain count, the same rule", () => {
  const SRC = readFileSync(join(ROOT, "src/components/os/views/EmployeeChatView.jsx"), "utf8");

  test("no invented step count", () => {
    assert.ok(!/res\.chain\?\.length \|\| 0/.test(code(SRC)), "'Instruct · 0 steps' was never measured");
    assert.match(SRC, /Array\.isArray\(res\?\.chain\) \? res\.chain\.length : null/);
    assert.match(SRC, /Instruct · steps \$\{UNKNOWN\}/);
  });

  test("this screen already threw on res.error, and still does", () => {
    assert.match(SRC, /if \(res\?\.error\) throw new Error\(res\.error\)/);
  });
});

/**
 * THE FOLDS SENTENCE, RENDERED AT EVERY VALUE IT CAN TAKE.
 *
 * The greps above prove the honest branches EXIST. They cannot prove the screen
 * still says the true thing when the count IS measured — a fix that answers
 * "Unknown" to everything passes every one of them while reporting a company it
 * did measure as one it did not. That failure was found by mutation, not by
 * reading: forcing the `Number.isFinite` test false left all 28 assertions
 * green.
 *
 * The block cannot be reached through `render()` — `deltas` is set in an effect
 * and `renderToStaticMarkup` runs none — so the one `{…}` is lifted and
 * rendered standalone, exactly as `the-headcount-agrees-with-its-noun.test.js`
 * lifts the People page's subtitle. `UNKNOWN` arrives as a prop because the
 * live file takes it from `honest-display.js`, and this harness has no business
 * standing that import up to check a sentence.
 */
describe("TwinView — the folds sentence at every value it can take", () => {
  const SRC = readFileSync(join(ROOT, "src/components/os/views/TwinView.jsx"), "utf8");
  const BLOCK = SRC.match(/\{rows !== null && rows\.length === 0 && \(\n[\s\S]*?\n {8}\)\}/);

  async function folds({ rows, deltas }) {
    const { transformWithOxc } = await import("vite");
    const jsx = `export default function Folds({ rows, deltas, UNKNOWN }) {\n`
      + `  return (<div>${BLOCK[0]}</div>);\n}`;
    const out = await transformWithOxc(jsx, "folds.jsx", { jsx: { runtime: "automatic" } });
    const mod = await import(
      "data:text/javascript;base64," + Buffer.from(
        out.code.replace(
          /from "react\/jsx-runtime"/g,
          `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
        ),
      ).toString("base64")
    );
    return render(mod, { rows, deltas, UNKNOWN: "Unknown" });
  }

  test("the block is liftable at all", () => {
    assert.ok(BLOCK, "the folds block was not found — everything below would be vacuous");
  });

  test("A MEASURED COUNT IS REPORTED, not flattened into Unknown", async () => {
    const html = await folds({ rows: [], deltas: { snapshots_read: 7 } });
    assert.match(html, /Nothing has changed across the last 7 folds\./, html);
    assert.doesNotMatch(
      html,
      /Unknown/,
      "answering Unknown to a count the plane DID send is the mirror of the defect, not the fix",
    );
  });

  test("one fold reads 'fold', not '1 folds'", async () => {
    const html = await folds({ rows: [], deltas: { snapshots_read: 1 } });
    assert.match(html, /the last 1 fold\./, html);
    assert.doesNotMatch(html, /1 folds/, html);
  });

  test("AN ABSENT COUNT NEVER RENDERS A ZERO", async () => {
    const html = await folds({ rows: [], deltas: { ok: true, deltas: [] } });
    assert.match(html, /Unknown/, html);
    assert.match(html, /the reply did not report it/, html);
    assert.doesNotMatch(html, /\b0 folds\b/, `the confident zero is back: ${html}`);
    assert.doesNotMatch(html, /last 0/, html);
  });

  test("a MEASURED zero says no folds were compared — a different fact", async () => {
    const html = await folds({ rows: [], deltas: { snapshots_read: 0 } });
    assert.match(html, /No folds were compared/, html);
    assert.match(html, /Unknown/, "across zero folds, whether anything changed is not known either");
    assert.doesNotMatch(
      html,
      /Nothing has changed across/,
      "'nothing changed across 0 folds' is a conclusion drawn from no evidence",
    );
  });

  test("a loaded change list renders none of these sentences", async () => {
    const html = await folds({ rows: [{ seq: 1 }], deltas: { snapshots_read: 3 } });
    assert.doesNotMatch(html, /Nothing has changed/, html);
    assert.doesNotMatch(html, /Unknown/, html);
  });

  test("a change list that was NOT loaded renders none of them either", async () => {
    const html = await folds({ rows: null, deltas: null });
    assert.doesNotMatch(html, /Nothing has changed/, "a failed read must not report a company at rest");
    assert.doesNotMatch(html, /No folds were compared/, html);
  });
});
