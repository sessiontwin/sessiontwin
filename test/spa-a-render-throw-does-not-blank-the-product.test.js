/**
 * ONE RENDER THROW USED TO REPLACE THE COMPANY WITH A WHITE PAGE.
 *
 * `grep -rn "componentDidCatch|ErrorBoundary|getDerivedStateFromError" src/`
 * returned nothing, and `src/main.jsx` mounted
 * `<StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>` with no
 * boundary at any level. React 18+ unmounts the WHOLE tree when a render throws
 * and nothing catches it, so any unexpected shape in a snapshot row — every /os
 * view maps over server-supplied arrays and reads nested fields off them —
 * blanked the product. No message, no retry, and no artifact a human could
 * quote: `window.onerror` and `unhandledrejection` had no listeners either, so
 * the only trace was a devtools console the founder does not have open.
 *
 * §38: the panel says what happened and what was NOT decided. It must not
 * describe the company, because the screen never finished reading it.
 *
 * ── WHAT THIS FILE CAN AND CANNOT EXECUTE ────────────────────────────────────
 *
 * There is no JSX transform available to `node --test` here (no jsdom, no
 * esbuild in node_modules), so the panel cannot be RENDERED in this suite. What
 * is executed is the part that is plain JavaScript and carries the logic: the
 * static `getDerivedStateFromError`, `componentDidCatch`, and the module-level
 * error recorder the listeners feed. The panel's own copy is checked as text,
 * bounded to the `render()` method it lives in — never against the whole file,
 * where the word would also match this comment.
 *
 * NOT VERIFIED HERE: that React actually mounts the boundary and shows the
 * panel in a browser. That needs a rendered app.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · unwrap `<App />` from the boundary in the createRoot call
 *   · delete `getDerivedStateFromError` (React would fall through and unmount)
 *   · delete either global listener
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAIN = readFileSync(join(ROOT, "src/main.jsx"), "utf8");

/** Brace-balanced body of a `class`/`function` block starting at `marker`. */
function blockAt(src, marker) {
  const at = src.indexOf(marker);
  assert.ok(at > -1, `HARNESS: \`${marker}\` not found in src/main.jsx`);
  const open = src.indexOf("{", at);
  let depth = 0;
  let i = open;
  for (; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  assert.ok(i < src.length, `HARNESS: unbalanced braces reading ${marker}`);
  return src.slice(at, i + 1);
}

const BOUNDARY = blockAt(MAIN, "class RootErrorBoundary");
const RENDER = blockAt(BOUNDARY, "render()");
/* The mount call has no braces of its own, so it is the tail of the file from
 * `createRoot(` onwards rather than a balanced block. */
const MOUNT = (() => {
  const at = MAIN.indexOf("createRoot(document.getElementById(\"root\")).render(");
  assert.ok(at > -1, "HARNESS: the root mount call was not found");
  return MAIN.slice(at);
})();
/* JSX wraps prose across lines; compare against one normalised line so the
 * assertion is about the sentence, not about where the editor broke it. */
const RENDER_TEXT = RENDER.replace(/\s+/g, " ");

describe("the boundary exists and the app is actually inside it", () => {
  it("THE DEFECT: <App /> is wrapped, not mounted bare", () => {
    assert.match(MOUNT, /<RootErrorBoundary>[\s\S]*<App \/>[\s\S]*<\/RootErrorBoundary>/,
      "a boundary that does not enclose the routed tree catches nothing");
  });

  it("it implements the two hooks React needs — one to render, one to record", () => {
    assert.match(BOUNDARY, /static getDerivedStateFromError\(error\) \{/,
      "without this React unmounts the tree instead of rendering a fallback");
    assert.match(BOUNDARY, /componentDidCatch\(error, info\) \{/);
  });

  it("errors outside the render path are recorded too", () => {
    assert.match(MAIN, /window\.addEventListener\("error",/);
    assert.match(MAIN, /window\.addEventListener\("unhandledrejection",/);
  });
});

describe("the fallback panel is honest about what it does not know", () => {
  it("it does not describe the company it failed to read", () => {
    assert.match(RENDER_TEXT, /nothing here is a statement about your company/);
    assert.match(RENDER_TEXT, /the screen never finished reading it/);
  });

  it("it offers the one action that is actually available", () => {
    assert.match(RENDER, /window\.location\.reload\(\)/);
    assert.match(RENDER, /Reload/);
  });

  it("it hands the founder something quotable rather than an empty apology", () => {
    assert.match(RENDER, /const detail = /);
    assert.match(RENDER, /\{detail\}/, "the collected text must reach the DOM, not just a variable");
    assert.match(RENDER, /role="alert"/);
  });
});

describe("the recording logic, executed", () => {
  const scope = { runtimeErrors: [] };
  // eslint-disable-next-line no-new-func
  const recordRuntimeError = new Function(
    "runtimeErrors",
    `${blockAt(MAIN, "function recordRuntimeError(")}; return recordRuntimeError;`,
  )(scope.runtimeErrors);

  it("a thrown Error is kept with its stack", () => {
    scope.runtimeErrors.length = 0;
    recordRuntimeError("render", new Error("cannot read team of undefined"));
    assert.equal(scope.runtimeErrors.length, 1);
    assert.match(scope.runtimeErrors[0], /^render: /);
    assert.match(scope.runtimeErrors[0], /cannot read team of undefined/);
  });

  it("a rejection that is not an Error at all is still recorded, not dropped", () => {
    scope.runtimeErrors.length = 0;
    recordRuntimeError("unhandledrejection", "Failed to fetch");
    recordRuntimeError("unhandledrejection", undefined);
    assert.equal(scope.runtimeErrors.length, 2, "a non-Error reason must not vanish");
    assert.match(scope.runtimeErrors[0], /Failed to fetch/);
  });

  it("the buffer is bounded, so a throw loop cannot eat the tab", () => {
    scope.runtimeErrors.length = 0;
    for (let i = 0; i < 50; i += 1) recordRuntimeError("error", new Error(`e${i}`));
    assert.ok(scope.runtimeErrors.length <= 5, `buffer grew to ${scope.runtimeErrors.length}`);
    assert.match(scope.runtimeErrors.at(-1), /e49/, "the newest error must survive, not the oldest");
  });

  it("getDerivedStateFromError puts the error into state so render can show it", () => {
    const at = BOUNDARY.indexOf("static getDerivedStateFromError(error) {");
    const body = blockAt(BOUNDARY.slice(at), "static getDerivedStateFromError(error) {");
    // eslint-disable-next-line no-new-func
    const fn = new Function(`return function ${body.replace("static ", "")}`)();
    const err = new Error("boom");
    assert.deepEqual(fn(err), { error: err });
  });
});
