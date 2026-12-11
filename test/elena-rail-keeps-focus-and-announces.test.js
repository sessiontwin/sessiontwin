/**
 * ELENA'S RAIL KEEPS THE FOUNDER'S PLACE, SAYS ITS ANSWERS ALOUD, AND OFFERS
 * EACH STEP ONCE.
 *
 * The rail (`src/components/os/ChatRail.jsx`) is their main channel on /os.
 * Three defects made it read as unfinished in them first hour:
 *
 *   1. The composer was `disabled={busy}`. A browser moves focus off an
 *      element the moment it becomes disabled (the HTML focus fixup rule) and
 *      `focus()` on a disabled control does nothing, so after every Enter the
 *      caret was gone and the user had to click back into the box to ask again.
 *   2. `#elena-conversation` carried no live-region role, so a screen reader
 *      heard nothing when Elena answered.
 *   3. Chips repeated each other. With no snapshot the fallback row offered
 *      "What matters?" twice and "Open Needs You" beside "Needs You"; for an
 *      empty company "State an objective…" and "Hire someone…" sat beside the
 *      fixed "Objective…" and "Hire …" and did exactly what they do.
 *
 * HOW THIS FILE MEASURES. There is no jsdom in this package, so the file
 * carries the smallest DOM react-dom/client needs and renders the REAL
 * component (compiled with vite's transformWithOxc, unpatched) through
 * `createRoot`. The DOM models the two browser rules the defect rides on and
 * nothing else of focus: setting `disabled` on the focused element moves focus
 * to <body>, and `focus()` on a disabled control is a no-op. Typing goes
 * through the prototype `value` setter and an `input` event, the way a browser
 * delivers it to React's change tracking.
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
const RAIL = join(ROOT, "src/components/os/ChatRail.jsx");

/* ------------------------------------------------------------------ DOM -- */

class Node {
  constructor(doc) {
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this._listeners = [];
  }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get nextSibling() {
    const p = this.parentNode;
    if (!p) return null;
    return p.childNodes[p.childNodes.indexOf(this) + 1] || null;
  }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.removeChild(child);
    const at = ref ? this.childNodes.indexOf(ref) : -1;
    if (at < 0) this.childNodes.push(child);
    else this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child) {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) this.childNodes.splice(at, 1);
    child.parentNode = null;
    const doc = this.ownerDocument || this;
    if (doc._active && child.contains(doc._active)) doc._active = null;
    return child;
  }
  contains(node) {
    for (let n = node; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    if (v !== "" && v != null) this.appendChild(this.ownerDocument.createTextNode(String(v)));
  }
  addEventListener(type, fn, opts) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    this._listeners.push({ type, fn, capture });
  }
  removeEventListener(type, fn, opts) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    this._listeners = this._listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
  }
  dispatchEvent(ev) {
    const path = [];
    for (let n = this; n; n = n.parentNode) path.push(n);
    ev.target = this;
    const fire = (node, capture) => {
      if (ev._stopped) return;
      ev.currentTarget = node;
      for (const l of node._listeners.filter((x) => x.type === ev.type && x.capture === capture)) l.fn.call(node, ev);
    };
    const prev = globalThis.window.event;
    globalThis.window.event = ev;
    try {
      for (let i = path.length - 1; i >= 0; i--) fire(path[i], true);
      if (ev.bubbles) for (const n of path) fire(n, false);
      else fire(this, false);
    } finally {
      globalThis.window.event = prev;
    }
    return !ev.defaultPrevented;
  }
}

class Text extends Node {
  constructor(doc, data) { super(doc); this.nodeType = 3; this.nodeName = "#text"; this.data = data; }
  get nodeValue() { return this.data; }
  set nodeValue(v) { this.data = String(v); }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
}

class Comment extends Node {
  constructor(doc, data) { super(doc); this.nodeType = 8; this.nodeName = "#comment"; this.data = data; }
  get textContent() { return ""; }
}

class Element extends Node {
  constructor(doc, tag) {
    super(doc);
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.localName = tag.toLowerCase();
    this.namespaceURI = "http://www.w3.org/1999/xhtml";
    this._attrs = new Map();
    const style = {};
    style.setProperty = (k, v) => { style[k] = v; };
    style.removeProperty = (k) => { delete style[k]; };
    this.style = style;
  }
  setAttribute(name, value) {
    this._attrs.set(name, String(value));
    // Focus fixup: a control that becomes disabled while focused loses focus.
    if (name === "disabled" && this.ownerDocument._active === this) this.ownerDocument._active = null;
  }
  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }
  hasAttribute(name) { return this._attrs.has(name); }
  removeAttribute(name) { this._attrs.delete(name); }
  get id() { return this.getAttribute("id") || ""; }
  get className() { return this.getAttribute("class") || ""; }
  get disabled() { return this.hasAttribute("disabled"); }
  focus() {
    if (this.disabled) return; // focus() on a disabled control does nothing
    this.ownerDocument._active = this;
  }
  blur() { if (this.ownerDocument._active === this) this.ownerDocument._active = null; }
  click() { this.dispatchEvent(makeEvent("click", { bubbles: true, button: 0 })); }
  querySelectorAll(sel) {
    const out = [];
    const match = selectorMatcher(sel);
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        if (match(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

class HTMLInputElement extends Element {
  constructor(doc, tag) { super(doc, tag); this._value = ""; this.defaultValue = ""; this.type = "text"; }
  get value() { return this._value; }
  set value(v) { this._value = v == null ? "" : String(v); }
  get selectionStart() { return this._selStart ?? this._value.length; }
  set selectionStart(v) { this._selStart = v; }
  get selectionEnd() { return this._selEnd ?? this._value.length; }
  set selectionEnd(v) { this._selEnd = v; }
  setSelectionRange(a, b) { this._selStart = a; this._selEnd = b; }
}

/** `tag`, `#id`, `.a.b` and `tag.a` — the shapes this file asks for. */
function selectorMatcher(sel) {
  const parts = sel.trim().split(/\s+/);
  const one = (p) => {
    const m = /^([a-z]*)((?:[#.][\w-]+)*)$/i.exec(p);
    assert.ok(m, `HARNESS: selector ${p} is not supported`);
    const tag = m[1].toLowerCase();
    const bits = m[2].match(/[#.][\w-]+/g) || [];
    return (el) => (!tag || el.localName === tag)
      && bits.every((b) => (b[0] === "#"
        ? el.getAttribute("id") === b.slice(1)
        : el.className.split(/\s+/).includes(b.slice(1))));
  };
  const chain = parts.map(one);
  return (el) => {
    if (!chain[chain.length - 1](el)) return false;
    let i = chain.length - 2;
    for (let n = el.parentNode; n && i >= 0; n = n.parentNode) if (n.nodeType === 1 && chain[i](n)) i--;
    return i < 0;
  };
}

function makeEvent(type, init = {}) {
  return {
    type,
    bubbles: init.bubbles !== false,
    cancelable: true,
    defaultPrevented: false,
    timeStamp: Date.now(),
    isTrusted: true,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this._stopped = true; },
    ...init,
  };
}

class Document extends Node {
  constructor() {
    super(null);
    this.nodeType = 9;
    this.nodeName = "#document";
    this.oninput = null; // React probes `"oninput" in document`
    this.documentElement = new Element(this, "html");
    this.appendChild(this.documentElement);
    this.head = new Element(this, "head");
    this.body = new Element(this, "body");
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this._active = null;
  }
  get activeElement() { return this._active || this.body; }
  createElement(tag) {
    return tag.toLowerCase() === "input" ? new HTMLInputElement(this, tag) : new Element(this, tag);
  }
  createElementNS(_ns, tag) { return this.createElement(tag); }
  createTextNode(data) { return new Text(this, data); }
  createComment(data) { return new Comment(this, data); }
  getElementById(id) { return this.documentElement.querySelector(`#${id}`); }
  querySelector(sel) { return this.documentElement.querySelector(sel); }
  querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); }
}

const document = new Document();
globalThis.document = document;
globalThis.window = {
  document,
  event: undefined,
  HTMLIFrameElement: class HTMLIFrameElement {},
  addEventListener() {},
  removeEventListener() {},
  getComputedStyle: () => ({}),
  location: { href: "http://localhost/os", pathname: "/os", search: "" },
};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/* --------------------------------------------------------------- compile -- */

const RIVE_STUB = "data:text/javascript;base64," + Buffer.from(
  "export class Rive {} export const Alignment = {}; export const Fit = {}; export class Layout {}",
).toString("base64");

async function compile(file, seen = new Map()) {
  if (seen.has(file)) return seen.get(file);
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(file, "utf8"), file.split("/").pop(), {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  const map = {};
  for (const [, spec] of out.code.matchAll(/from\s+"([^"]+)"/g)) {
    if (spec in map) continue;
    if (spec.startsWith(".")) {
      const abs = join(dir, spec);
      // eslint-disable-next-line no-await-in-loop
      map[spec] = abs.endsWith(".jsx") ? await compile(abs, seen) : pathToFileURL(abs).href;
    } else if (spec === "@rive-app/canvas") {
      map[spec] = RIVE_STUB;
    } else {
      map[spec] = pathToFileURL(require.resolve(spec)).href;
    }
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (_w, spec) => `from "${map[spec]}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  seen.set(file, url);
  return url;
}

const { createElement, act } = require("react");
const { createRoot } = require("react-dom/client");
const Rail = (await import(await compile(RAIL))).default;

/* ---------------------------------------------------------------- render -- */

/**
 * Mount the real rail. `effects` records every way a click can leave the
 * rail: a door it opens, a section it goes to, a question it sends, or the
 * text it puts in the composer.
 */
async function mount(props = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const effects = [];
  const invoke = props.invoke || (async () => ({ data: { answer: "Sarah shipped it on Tuesday.", citations: [] } }));
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(Rail, {
      client: { platform: "supabase", functions: { invoke } },
      workspaceId: "ws-1",
      snapshot: null,
      brief: null,
      connectionHealth: null,
      onGoBrief: () => effects.push("section:brief"),
      onGoObjectives: () => effects.push("section:objectives"),
      onGoSection: (s) => effects.push(`section:${s}`),
      onOpenHire: (d) => effects.push(`hire:${d}`),
      ...props,
      invoke: undefined,
    }));
  });
  const unmount = async () => {
    await act(async () => root.unmount());
    document.body.removeChild(host);
  };
  return { host, effects, unmount };
}

const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;

async function type(input, text) {
  await act(async () => {
    valueSetter.call(input, text);
    input.dispatchEvent(makeEvent("input", { bubbles: true }));
  });
}

async function pressEnter(input) {
  await act(async () => {
    input.dispatchEvent(makeEvent("keydown", { bubbles: true, key: "Enter", code: "Enter", keyCode: 13, which: 13, shiftKey: false }));
  });
}

const chipButtons = (host) => host.querySelectorAll(".chips button");
const userLines = (host) => host.querySelectorAll(".msg.user .bub").map((b) => b.textContent);

/* ----------------------------------------------------------------- tests -- */

describe("the composer keeps the founder's place after Elena answers", () => {
  it("focus is still in #elenaInput once the reply has rendered", async () => {
    let answer;
    const answered = new Promise((r) => { answer = r; });
    const { host, unmount } = await mount({
      invoke: async () => { await answered; return { data: { answer: "Sarah shipped it on Tuesday.", citations: [] } }; },
    });
    try {
    const input = host.querySelector("#elenaInput");
    assert.ok(input, "the rail rendered no #elenaInput");
    input.focus();
    // assert.ok on a boolean, never assert.equal on two elements: a failing
    // equal hands the reporter both nodes, React's fiber tree hangs off them,
    // and serialising that exhausts memory instead of printing a failure.
    assert.ok(document.activeElement === input, "HARNESS: focus() did not land on the input");

    await type(input, "Who shipped the billing fix last week");
    assert.equal(input.value, "Who shipped the billing fix last week", "HARNESS: typing did not reach React");
    await pressEnter(input);

    assert.deepEqual(userLines(host), ["Who shipped the billing fix last week"], "Enter did not send the question");
    assert.equal(host.querySelector("#elena-conversation").textContent.includes("Thinking…"), true,
      "the rail did not show it was waiting");
    assert.equal(input.getAttribute("aria-busy"), "true", "the composer does not say it is busy while Elena thinks");

    await act(async () => { answer(); await answered; });
    await act(async () => {});

    const conversation = host.querySelector("#elena-conversation");
    assert.ok(conversation.textContent.includes("Sarah shipped it on Tuesday."), "the reply never rendered");
    assert.ok(
      document.activeElement === input,
      `after the reply, focus is on <${document.activeElement.localName}> — the user has to click back into the box to ask again`,
    );
    assert.notEqual(input.getAttribute("aria-busy"), "true", "the composer still says it is busy after the reply");
    } finally {
      await act(async () => { answer(); await answered; });
      await unmount();
    }
  });
});

describe("Elena's answers reach a screen reader", () => {
  it("#elena-conversation is a polite live log", async () => {
    const { host, unmount } = await mount();
    const conversation = host.querySelector("#elena-conversation");
    assert.ok(conversation, "no #elena-conversation");
    assert.equal(conversation.getAttribute("role"), "log", "the conversation has no role=log");
    assert.equal(conversation.getAttribute("aria-live"), "polite", "the conversation has no aria-live=polite");
    await unmount();
  });
});

describe("no two chips on the rail say or do the same thing", () => {
  const EMPTY_COMPANY = {
    objectives: [],
    agents: [],
    judgment: { items: [] },
    brain: null,
  };
  const FRESH_CONNECTIONS = {
    workspace: { cli_linked: false, worker_online: false, github_connected: false, gmail_connected: false, repos_registered: 0 },
  };

  const cases = [
    ["snapshot=null (the plane has not answered yet)", { snapshot: null }],
    ["an empty company", { snapshot: EMPTY_COMPANY }],
    ["an empty company with nothing connected", { snapshot: EMPTY_COMPANY, connectionHealth: FRESH_CONNECTIONS }],
  ];

  /** What clicking chip `i` does, measured on a fresh rail. */
  async function effectOf(props, i) {
    const { host, effects, unmount } = await mount(props);
    const before = userLines(host).length;
    const btn = chipButtons(host)[i];
    await act(async () => { btn.click(); });
    await act(async () => {});
    const out = [...effects];
    const value = host.querySelector("#elenaInput").value;
    if (value) out.push(`prompt:${value}`);
    for (const line of userLines(host).slice(before)) out.push(`send:${line}`);
    await unmount();
    return out.sort().join(" + ") || "nothing";
  }

  for (const [name, props] of cases) {
    it(`${name}: every chip label is distinct`, async () => {
      const { host, unmount } = await mount(props);
      const labels = chipButtons(host).map((b) => b.textContent.trim());
      await unmount();
      assert.ok(labels.length >= 4, `HARNESS: expected the fixed row, got ${JSON.stringify(labels)}`);
      const seen = new Map();
      for (const l of labels) {
        const key = l.toLowerCase();
        assert.ok(!seen.has(key), `the rail shows "${l}" twice: ${JSON.stringify(labels)}`);
        seen.set(key, l);
      }
    });

    it(`${name}: no chip repeats what a fixed chip already does`, async () => {
      const { host, unmount } = await mount(props);
      const labels = chipButtons(host).map((b) => b.textContent.trim());
      await unmount();
      const did = [];
      for (let i = 0; i < labels.length; i++) {
        // eslint-disable-next-line no-await-in-loop
        did.push(await effectOf(props, i));
      }
      for (const e of did) assert.notEqual(e, "nothing", `HARNESS: a chip did nothing: ${JSON.stringify(labels)} → ${JSON.stringify(did)}`);
      const byEffect = new Map();
      for (let i = 0; i < labels.length; i++) {
        const twin = byEffect.get(did[i]);
        // Several connection steps all open Connections, each naming a
        // different step; that is not a repeat. A repeat is two chips that
        // both do what one of the four fixed chips already does.
        if (twin !== undefined && twin < 4) {
          assert.fail(`"${labels[i]}" does exactly what "${labels[twin]}" does (${did[i]}): ${JSON.stringify(labels)}`);
        }
        if (!byEffect.has(did[i])) byEffect.set(did[i], i);
      }
    });
  }
});
