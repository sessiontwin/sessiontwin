/**
 * A close note belongs to the case it was typed on.
 *
 * `CloseCase` keeps the founder's note and their chosen ending in its OWN
 * `useState`. `CustomerOpsPanel` renders it in one fixed slot under whichever
 * case is selected. React keeps a component's state across renders when the
 * element at a position has the same type and the same key — so with no key,
 * selecting a different case re-renders the SAME `CloseCase` instance with a
 * new `row` and the old `note` / `status` still in it.
 *
 * The defect, measured at source on main (CustomerOpsPanel.jsx:569): the
 * founder types "refunded $40, sorry" on Dana's case, clicks Maya's case in the
 * list, and the textarea still says it. One click on "I answered this — close
 * it" then calls `onCloseCase(maya.id, { note: "refunded $40, sorry" })` — an
 * irreversible close on the wrong customer, carrying another customer's note.
 * `SendReply` two lines above already had `key={selected.id}` for exactly this
 * reason; `CloseCase` did not.
 *
 * What this test holds is React's own identity rule, read off the element the
 * panel actually returns: the `CloseCase` element must carry the selected
 * case's id as its key, so a different selection is a different key and React
 * mounts a fresh instance with an empty note. No source regex — the panel is
 * compiled and called, and the element tree it returns is inspected.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PANEL = join(ROOT, "src/components/CustomerOpsPanel.jsx");

/** Compile the panel with the same JSX transform Vite uses, and import it. */
async function loadPanel() {
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(PANEL, "utf8"), "CustomerOpsPanel.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(PANEL);
  const code = out.code.replace(/from\s+"([^"]+)"/g, (_, spec) => {
    if (spec.endsWith(".jsx")) {
      throw new Error(`panel imports a .jsx module (${spec}); this loader does not compile it`);
    }
    const href = spec.startsWith(".")
      ? pathToFileURL(join(dir, spec)).href
      : pathToFileURL(require.resolve(spec)).href;
    return `from "${href}"`;
  });
  return import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
}

/** Every React element in a returned tree, depth first. Components are NOT called. */
function elements(node, out = []) {
  if (Array.isArray(node)) {
    for (const n of node) elements(n, out);
  } else if (node && typeof node === "object" && "type" in node && "props" in node) {
    out.push(node);
    elements(node.props.children, out);
  }
  return out;
}

function openCase(id, name) {
  return {
    id,
    case_number: `CASE-${id}`,
    workspace_id: "ws-1",
    customer_email: `${name.toLowerCase()}@acme.test`,
    customer_name: name,
    channel: "email",
    subject: `${name} has a question`,
    status: "open",
    priority: "normal",
    timeline: [],
  };
}

const dana = openCase("case-dana", "Dana");
const maya = openCase("case-maya", "Maya");

const department = {
  stats: { open: 2, human_required: 0, founder_queue: 0, resolved: 0 },
  team: [],
  role_catalogue: [],
  cases: [dana, maya],
  founder_queue: [],
  intelligence: null,
  tagline: null,
};

const noop = () => {};

function closeCaseElementFor(Panel, selectedId) {
  const tree = Panel({
    department,
    selectedId,
    onSelect: noop,
    onCloseCase: noop,
  });
  const found = elements(tree).filter(
    (el) => typeof el.type === "function" && el.type.name === "CloseCase",
  );
  assert.equal(
    found.length,
    1,
    `exactly one CloseCase must render for open case ${selectedId}; found ${found.length}`,
  );
  return found[0];
}

test("the close form under a selected case is keyed by that case's id", async () => {
  const { default: Panel } = await loadPanel();
  const el = closeCaseElementFor(Panel, dana.id);
  assert.equal(el.props.row.id, dana.id, "the close form must close the case it is shown under");
  assert.equal(
    el.key,
    dana.id,
    "CloseCase holds the note and ending in its own state; without key={selected.id} React reuses it across cases",
  );
});

test("switching cases changes the close form's identity, so a typed note cannot carry over", async () => {
  const { default: Panel } = await loadPanel();
  const onDana = closeCaseElementFor(Panel, dana.id);
  const onMaya = closeCaseElementFor(Panel, maya.id);

  // Same component type in the same slot. The ONLY thing that tells React these
  // are two different forms is the key; equal keys (null === null included)
  // mean Dana's note and ending are still in the form that now closes Maya.
  assert.equal(onDana.type, onMaya.type);
  assert.notEqual(
    onDana.key,
    onMaya.key,
    "a note typed on Dana's case would survive the switch and close Maya's case with it",
  );
  assert.equal(onMaya.key, maya.id);
  assert.equal(onMaya.props.row.id, maya.id);
});
