/**
 * AN ABANDONED DRAG SCHEDULES NOTHING.
 *
 * In SocialView the "No time set" cards set `dragging` on dragstart and had no
 * onDragEnd (the week-grid cards do clear it). Every day cell accepted a drop
 * while `dragging` was truthy, and judged nothing about what was dropped. So:
 * the user picks up an undated draft, lets go outside the calendar, and the draft
 * stays "in hand". Minutes later the user drags a photo in from Finder, or any other
 * thing, onto a day — and the page calls `onReschedule(draft, <that day> 09:00Z)`.
 * Scheduling is the approval on this surface (docs/SOCIAL-SUPER-AGENT.md §4),
 * and on a day already past the 09:00 slot is due at once. A half-written post
 * goes out under their brand on a drop the user never meant as a yes.
 *
 * The fix, each half pinned below:
 *   1. the undated card clears `dragging` on dragend, like the grid cards;
 *   2. a card drag marks its dataTransfer with `application/x-social-post`, and
 *      a day cell accepts (dragover) and acts on (drop) only a drag carrying
 *      that marker — a Finder file carries "Files" only;
 *   3. the drop acts only when the marker names the card in hand. A dragend
 *      does not fire when its source node leaves the DOM mid-drag (the list
 *      re-rendered under them), so `dragging` can still go stale; a card drag
 *      from a second window of this calendar then names a different post.
 *
 * HOW THIS FILE MEASURES. No jsdom in this package. The REAL SocialView is
 * compiled from its source with vite's transformWithOxc and called as a plain
 * function with a stub standing in for `react`'s hooks — the technique of
 * test/a-founder-can-rule-on-a-skill-from-the-ui.test.js. JSX goes through the
 * real react/jsx-runtime, so the handlers driven here are the component's own.
 *
 * Mutations, each turns this file red (measured 2026-10-11):
 *   - delete the undated card's onDragEnd             → "no longer in hand" red;
 *   - drop the marker check in onDragOver             → "refuses dragover" red;
 *   - stop calling setData on dragstart               → "carries the marker" and
 *                                                       both "still" tests red;
 *   - drop the id match in onDrop                     → "names another card" red;
 *   - drop BOTH the marker check and the id match     → "Finder file" red.
 * The marker check alone in onDrop is not separately killable: the id match
 * also refuses a Finder file (its getData is ""), so the two are layers.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = join(ROOT, "src/components/os/views/SocialView.jsx");
const MARKER = "application/x-social-post";

/* ── compile the real view, with React's hooks stubbed ──────────────────── */

const HOOKS_STUB = "data:text/javascript;base64," + Buffer.from(`
  const H = () => globalThis.__socialDragTestHooks;
  export function useState(init) { return H().useState(init); }
  export function useEffect(fn, deps) { return H().useEffect(fn, deps); }
  export function useRef(v) { return H().useRef(v); }
  export function useMemo(fn) { return fn(); }
  export function useCallback(fn) { return fn; }
  export default { useState, useEffect, useRef, useMemo, useCallback };
`).toString("base64");

/* Only real import/export specifiers: this view's own copy says "from" in
 * prose, and a bare `from "` search would rewrite a string literal. */
const IMPORT_FROM = /^(\s*(?:import|export)\b[^;"]*?\bfrom\s+)"([^"]+)"/gm;

async function compileView() {
  const { transformWithOxc } = await import(pathToFileURL(require.resolve("vite")).href);
  const out = await transformWithOxc(readFileSync(VIEW, "utf8"), "SocialView.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(VIEW);
  const map = {};
  for (const [, , spec] of out.code.matchAll(IMPORT_FROM)) {
    if (spec in map) continue;
    if (spec === "react") map[spec] = HOOKS_STUB;
    else if (spec.startsWith(".")) map[spec] = pathToFileURL(join(dir, spec)).href;
    else map[spec] = pathToFileURL(require.resolve(spec)).href;
  }
  const code = out.code.replace(IMPORT_FROM, (_w, head, spec) => `${head}"${map[spec]}"`);
  return (await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"))).default;
}

const SocialView = await compileView();

function mount(props) {
  const state = [];
  const refs = [];
  let tree = null;
  const hooks = {
    i: 0,
    r: 0,
    useState(init) {
      const k = this.i++;
      if (!(k in state)) state[k] = typeof init === "function" ? init() : init;
      return [state[k], (v) => { state[k] = typeof v === "function" ? v(state[k]) : v; }];
    },
    useEffect() {},
    useRef(v) {
      const k = this.r++;
      if (!(k in refs)) refs[k] = { current: v };
      return refs[k];
    },
  };
  const render = () => {
    globalThis.__socialDragTestHooks = hooks;
    hooks.i = 0;
    hooks.r = 0;
    tree = SocialView(props);
    return tree;
  };
  render();
  return { render, get tree() { return tree; } };
}

function walk(node, visit) {
  if (node === null || node === undefined || typeof node === "boolean") return;
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return; }
  if (typeof node !== "object") return;
  visit(node);
  walk(node.props?.children, visit);
}

function findAll(tree, pred) {
  const out = [];
  walk(tree, (n) => { if (pred(n)) out.push(n); });
  return out;
}

const classes = (n) => String(n.props?.className || "").split(/\s+/);
const dayCells = (tree) => findAll(tree, (n) => classes(n).includes("social-day"));
const cardFor = (tree, id) => {
  const found = findAll(tree, (n) => n.key === id && classes(n).includes("social-card"));
  assert.equal(found.length, 1, `HARNESS: exactly one card rendered for ${id}`);
  return found[0];
};

/** What a browser hands a drag that started on one of this page's cards. */
function cardTransfer() {
  const data = {};
  const types = [];
  return {
    types,
    effectAllowed: "uninitialized",
    dropEffect: "none",
    setData(type, value) {
      if (!types.includes(type)) types.push(type);
      data[type] = String(value);
    },
    getData(type) { return data[type] ?? ""; },
  };
}

/** What a browser hands a drag that started in Finder: a file, and no marker. */
function finderTransfer() {
  return {
    types: ["Files"],
    files: [{ name: "launch-photo.jpg", type: "image/jpeg" }],
    effectAllowed: "all",
    dropEffect: "none",
    setData() {},
    getData() { return ""; },
  };
}

function dragEvent(dataTransfer) {
  return {
    dataTransfer,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
  };
}

/* ── the calendar under test ────────────────────────────────────────────── */

// Tue 2026-08-25 10:00Z. Monday 2026-08-24 is a day already past its 09:00 slot.
const NOW = "2026-08-25T10:00:00.000Z";
const UNDATED = { id: "draft-1", body: "Half a thought about the launch", scheduled_at: null, status: "blocked" };
const SCHEDULED = { id: "post-2", body: "Thursday's post.", scheduled_at: "2026-08-27T14:00:00.000Z", status: "scheduled" };

function calendar() {
  const calls = [];
  const view = mount({
    now: NOW,
    lead: { display_name: "Noa", role_title: "Social lead" },
    posts: [UNDATED, SCHEDULED],
    onSchedule: async () => ({}),
    onReschedule: async (id, when) => { calls.push({ id, when }); return {}; },
  });
  return { view, calls };
}

describe("a drop on the calendar acts only on a card drag that is still in hand", () => {
  it("HARNESS: the view renders seven day cells and both cards", () => {
    const { view } = calendar();
    assert.equal(dayCells(view.tree).length, 7);
    assert.equal(cardFor(view.tree, UNDATED.id).props.draggable, true);
    assert.equal(cardFor(view.tree, SCHEDULED.id).props.draggable, true);
  });

  it("an undated card let go outside the calendar is no longer in hand", () => {
    const { view } = calendar();
    const dt = cardTransfer();
    cardFor(view.tree, UNDATED.id).props.onDragStart(dragEvent(dt));
    view.render();
    assert.ok(classes(dayCells(view.tree)[0]).includes("droppable"), "HARNESS: dragstart put the card in hand");

    const end = cardFor(view.tree, UNDATED.id).props.onDragEnd;
    assert.equal(typeof end, "function", "the undated card clears the drag when it ends, as the grid cards do");
    end(dragEvent(dt));
    view.render();
    for (const cell of dayCells(view.tree)) {
      assert.ok(!classes(cell).includes("droppable"), "no day still offers itself as a drop target");
    }
  });

  it("after an abandoned drag, a later drop on a day schedules nothing", async () => {
    const { view, calls } = calendar();
    const dt = cardTransfer();
    cardFor(view.tree, UNDATED.id).props.onDragStart(dragEvent(dt));
    view.render();
    cardFor(view.tree, UNDATED.id).props.onDragEnd?.(dragEvent(dt));
    view.render();

    // Later: something else entirely is dropped on Monday.
    const monday = dayCells(view.tree)[0];
    const over = dragEvent(finderTransfer());
    monday.props.onDragOver(over);
    await monday.props.onDrop(dragEvent(finderTransfer()));
    view.render();
    assert.deepEqual(calls, [], "no reschedule — the draft was not scheduled, so it was not approved");
    assert.equal(over.defaultPrevented, false, "the day does not accept a drop that is not a card");
  });

  it("a Finder file dropped on a day while a card drag is open schedules nothing", async () => {
    const { view, calls } = calendar();
    // The card is in hand (no dragend has arrived) and a file lands instead.
    cardFor(view.tree, UNDATED.id).props.onDragStart(dragEvent(cardTransfer()));
    view.render();
    const monday = dayCells(view.tree)[0];
    await monday.props.onDrop(dragEvent(finderTransfer()));
    view.render();
    assert.deepEqual(calls, [], "a drop with no card marker is not a card drop");
  });

  it("a card drop that names a different card than the one in hand schedules nothing", async () => {
    const { view, calls } = calendar();
    // The undated draft went into hand and its dragend never arrived.
    cardFor(view.tree, UNDATED.id).props.onDragStart(dragEvent(cardTransfer()));
    view.render();
    // A card drag from a second window of this calendar lands here.
    const elsewhere = cardTransfer();
    elsewhere.setData(MARKER, "post-from-another-window");
    const monday = dayCells(view.tree)[0];
    monday.props.onDragOver(dragEvent(elsewhere));
    await monday.props.onDrop(dragEvent(elsewhere));
    assert.deepEqual(calls, [], "the stale draft is not scheduled on another card's drop");
  });

  it("a day refuses dragover for anything that is not one of this page's cards", () => {
    const { view } = calendar();
    cardFor(view.tree, UNDATED.id).props.onDragStart(dragEvent(cardTransfer()));
    view.render();
    const over = dragEvent(finderTransfer());
    dayCells(view.tree)[0].props.onDragOver(over);
    assert.equal(over.defaultPrevented, false, "preventDefault on dragover is what makes a cell a drop target");
  });

  it("a card drag carries the page's own marker naming the card", () => {
    const { view } = calendar();
    const dt = cardTransfer();
    cardFor(view.tree, UNDATED.id).props.onDragStart(dragEvent(dt));
    assert.equal(dt.getData(MARKER), UNDATED.id);
    const dt2 = cardTransfer();
    cardFor(view.tree, SCHEDULED.id).props.onDragStart(dragEvent(dt2));
    assert.equal(dt2.getData(MARKER), SCHEDULED.id);
  });

  it("a real drag of an undated card onto a day still gives it that day's slot", async () => {
    const { view, calls } = calendar();
    const dt = cardTransfer();
    cardFor(view.tree, UNDATED.id).props.onDragStart(dragEvent(dt));
    view.render();
    const friday = dayCells(view.tree)[4];
    const over = dragEvent(dt);
    friday.props.onDragOver(over);
    assert.equal(over.defaultPrevented, true, "the day accepts the card");
    const dropEv = dragEvent(dt);
    await friday.props.onDrop(dropEv);
    assert.equal(dropEv.defaultPrevented, true, "the drop is handled here, not by the browser");
    assert.deepEqual(calls, [{ id: UNDATED.id, when: "2026-08-28T09:00:00.000Z" }]);
  });

  it("a real drag of a scheduled card to another day still reschedules it, keeping its hour", async () => {
    const { view, calls } = calendar();
    const dt = cardTransfer();
    cardFor(view.tree, SCHEDULED.id).props.onDragStart(dragEvent(dt));
    view.render();
    const saturday = dayCells(view.tree)[5];
    saturday.props.onDragOver(dragEvent(dt));
    await saturday.props.onDrop(dragEvent(dt));
    assert.deepEqual(calls, [{ id: SCHEDULED.id, when: "2026-08-29T14:00:00.000Z" }]);
  });
});
