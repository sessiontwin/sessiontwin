/**
 * FOUR /os VIEWS, FOUR WAYS A FOUNDER WAS STRANDED.
 *
 *   1. SuperAgentsView — the manager card is a `role="button"` whose onKeyDown
 *      took Enter from ANY descendant and called preventDefault. Enter on the
 *      nested "Chat with <lead>" button bubbled up, opened the manager instead,
 *      and the preventDefault cancelled the click a browser synthesises from
 *      Enter on a <button>. A keyboard user could not reach the chat at all.
 *   2. TwinView — "Add rule", "Retire" and "Ask again" were bare <button>s.
 *      `.os-cursor button:not(.btn)` resets a bare button to border 0 and
 *      background none (test/buttons-look-clickable.test.js), so the Twin's
 *      only controls rendered as plain text.
 *   3. ObjectiveDetailView — "Stop this objective" called onCancel on the
 *      first click. `cancel_objective` writes status "cancelled", a terminal
 *      status nothing reopens (supabase/functions/workspace/index.ts), so one
 *      misclick ended an outcome for good. MissionDetailView's Stop already
 *      asks first (`confirmStop`); this one did not.
 *   4. CompanyMapView — with two or more repositories the picker rendered only
 *      while nothing was chosen. After one choice it vanished, so the founder
 *      could never map the other repository without reloading the page.
 *
 * HOW THIS FILE MEASURES. The DOM and the compile step are the ones
 * test/elena-rail-keeps-focus-and-announces.test.js carries (no jsdom in this
 * package): the REAL components, compiled with vite's transformWithOxc and
 * rendered through react-dom/client `createRoot`. Events go through React's
 * root listeners exactly as a browser's would, with `target` set to the node
 * the key or click landed on.
 */
import { it, mock } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { separateCheckerClaim } from "./claims-a-separate-checker.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEWS = join(ROOT, "src/components/os/views");
const SUPER_AGENTS = join(VIEWS, "SuperAgentsView.jsx");
const TWIN = join(VIEWS, "TwinView.jsx");
const OBJECTIVE = join(VIEWS, "ObjectiveDetailView.jsx");
const COMPANY_MAP = join(VIEWS, "CompanyMapView.jsx");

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
  // TwinView renders a <select>; react-dom reads `options` and writes `selected`
  // and `value` on its children. That is all of a select this file needs.
  get options() { return this.localName === "select" ? this.querySelectorAll("option") : undefined; }
  get value() { return this.getAttribute("value") ?? ""; }
  set value(v) { this.setAttribute("value", v == null ? "" : v); }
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

/* Only a module specifier: an import or export statement at the start of a
 * line. A bare `from "…"` also matches prose inside a JSX string — these
 * views say things like `rendered from "none found"`. */
const IMPORT_FROM = /^(\s*(?:import|export)\b[^;"]*?\bfrom\s+)"([^"]+)"/gm;

async function compile(file, seen = new Map()) {
  if (seen.has(file)) return seen.get(file);
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(file, "utf8"), file.split("/").pop(), {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  const map = {};
  for (const [, , spec] of out.code.matchAll(IMPORT_FROM)) {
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
  const code = out.code.replace(IMPORT_FROM, (_w, head, spec) => `${head}"${map[spec]}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  seen.set(file, url);
  return url;
}

const { createElement, act } = require("react");
const { createRoot } = require("react-dom/client");

const SuperAgentsView = (await import(await compile(SUPER_AGENTS))).default;
const TwinView = (await import(await compile(TWIN))).default;
const ObjectiveDetailView = (await import(await compile(OBJECTIVE))).default;
const CompanyMapView = (await import(await compile(COMPANY_MAP))).default;

/* ---------------------------------------------------------------- render -- */

async function mount(Component, props) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(Component, props)); });
  // Let the effects' promises settle and their state land.
  await act(async () => {});
  await act(async () => {});
  const unmount = async () => {
    await act(async () => root.unmount());
    document.body.removeChild(host);
  };
  return { host, unmount };
}

const buttons = (host) => host.querySelectorAll("button");
const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
const buttonNamed = (host, re) => buttons(host).find((b) => re.test(text(b))) || null;
const hasClass = (el, c) => el.className.split(/\s+/).includes(c);

async function press(el, key) {
  const ev = makeEvent("keydown", { bubbles: true, key, code: key, keyCode: 13, which: 13 });
  await act(async () => { el.dispatchEvent(ev); });
  return ev;
}

async function click(el) {
  await act(async () => { el.click(); });
  await act(async () => {});
}

/** A client whose every `workspace` call is answered by `answer(body)`. */
function stubClient(answer) {
  const calls = [];
  return {
    calls,
    platform: "supabase",
    functions: {
      invoke: async (name, body) => {
        calls.push({ name, ...body });
        return { data: await answer(body) };
      },
    },
  };
}

/* ----------------------------------------------------------------- tests -- */

describe("SuperAgentsView: Enter on the nested chat button reaches the chat", () => {
  const LEAD = { agent_id: "ag-1", display_name: "Dana Levi", role_title: "Head of Support", department_id: "cs" };
  const CARD = {
    uri: "superagent://cs",
    name: "Customer Operations",
    needsYou: 0,
    state: "active",
    stateLabel: "Active",
    leadStaffed: true,
    lead: LEAD,
    departmentLabel: "Customer Support",
    doing: "Working on one outcome.",
    open: 1,
    owned: 1,
    progress: { started: false, text: "Nothing verified yet" },
  };

  async function mountCards() {
    const opened = [];
    const chats = [];
    const m = await mount(SuperAgentsView, {
      superAgents: [CARD],
      unmanaged: [],
      missionEvidence: {},
      brain: null,
      management: null,
      dataLimits: null,
      onOpenSuperAgent: (uri) => opened.push(uri),
      onOpenObjective: () => {},
      onOpenObjectives: () => {},
      onChatEmployee: (lead, opts) => chats.push({ lead, opts }),
    });
    return { ...m, opened, chats };
  }

  it("HARNESS: Enter on the card itself still opens the manager", async () => {
    const { host, opened, unmount } = await mountCards();
    try {
      const card = host.querySelector("div.mission-row");
      assert.ok(card, "HARNESS: no .mission-row card rendered");
      await press(card, "Enter");
      assert.deepEqual(opened, [CARD.uri], "Enter on the card no longer opens the manager");
    } finally {
      await unmount();
    }
  });

  it("Enter on 'Chat with <lead>' does not open the manager, and leaves the button's own click alone", async () => {
    const { host, opened, unmount } = await mountCards();
    try {
      const chat = buttonNamed(host, /^Chat with Dana$/);
      assert.ok(chat, `HARNESS: no 'Chat with Dana' button; buttons were ${JSON.stringify(buttons(host).map(text))}`);
      const ev = await press(chat, "Enter");
      assert.deepEqual(opened, [], "Enter on the chat button bubbled to the card and opened the manager instead of the chat");
      assert.equal(ev.defaultPrevented, false,
        "the card called preventDefault on a keydown aimed at the chat button, which cancels the click a browser makes from Enter on a <button>");
      const space = await press(chat, " ");
      assert.deepEqual(opened, [], "Space on the chat button opened the manager");
      assert.equal(space.defaultPrevented, false, "the card swallowed Space aimed at the chat button");
    } finally {
      await unmount();
    }
  });

  it("the chat button's click opens the chat and not the manager", async () => {
    const { host, opened, chats, unmount } = await mountCards();
    try {
      await click(buttonNamed(host, /^Chat with Dana$/));
      assert.equal(chats.length, 1, "clicking 'Chat with Dana' did not open the chat");
      assert.equal(chats[0].lead.agent_id, LEAD.agent_id);
      assert.deepEqual(opened, []);
    } finally {
      await unmount();
    }
  });
});

describe("TwinView: every control looks like a control", () => {
  const SUBS = {
    ok: true,
    subscriptions: [{ id: "sub-1", status: "active", department_id: "content", on_delta: "product_changed", done_when: "proof-note" }],
    graded_departments: ["content"],
  };

  it("with standing rules loaded, Retire and Add rule both carry .btn", async () => {
    const client = stubClient(async (body) => {
      if (body.action === "department_subscriptions") return SUBS;
      if (body.action === "twin_deltas") return { ok: true, deltas: [] };
      return { ok: true, snapshot: null };
    });
    const { host, unmount } = await mount(TwinView, { client, workspaceId: "ws-1" });
    try {
      const retire = buttonNamed(host, /^Retire$/);
      const add = buttonNamed(host, /^Add rule$/);
      assert.ok(retire && add, `HARNESS: expected Retire and Add rule; buttons were ${JSON.stringify(buttons(host).map(text))}`);
      assert.ok(hasClass(add, "btn") && hasClass(add, "btn-primary"), `Add rule has class "${add.className}" — no .btn, so it renders as plain text`);
      assert.ok(hasClass(retire, "btn") && hasClass(retire, "btn-secondary"), `Retire has class "${retire.className}" — no .btn, so it renders as plain text`);
      for (const b of buttons(host)) {
        assert.ok(hasClass(b, "btn"), `TwinView button "${text(b)}" has no .btn (class "${b.className}")`);
      }
    } finally {
      await unmount();
    }
  });

  it("a stalled read's 'Ask again' carries .btn", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    let release;
    const never = new Promise((r) => { release = r; });
    const client = stubClient(async () => { await never; return { ok: false }; });
    let m;
    try {
      m = await mount(TwinView, { client, workspaceId: "ws-1" });
      await act(async () => { mock.timers.tick(15000); });
      const again = buttonNamed(m.host, /^Ask again$/);
      assert.ok(again, `HARNESS: the stall never surfaced; buttons were ${JSON.stringify(buttons(m.host).map(text))}`);
      assert.ok(hasClass(again, "btn"), `Ask again has class "${again.className}" — no .btn, so it renders as plain text`);
    } finally {
      mock.timers.reset();
      release();
      if (m) await m.unmount();
    }
  });

  it("no <button> in TwinView.jsx is written without a .btn class", () => {
    // The branches above cannot reach every render path; the source can.
    const src = readFileSync(TWIN, "utf8");
    const tags = [...src.matchAll(/<button\b(?:=>|[^>])*>/g)].map((m) => m[0]);
    assert.ok(tags.length >= 3, `HARNESS: expected at least three <button> tags, found ${tags.length}`);
    for (const tag of tags) {
      assert.match(tag, /className="[^"]*\bbtn\b[^"]*"/, `a bare button in TwinView.jsx: ${tag}`);
    }
  });
});

describe("TwinView: the heading over the verdicts does not call them verified", () => {
  /* audit v2 F4, the verifier's survivor M34 on 2495f05: the heading over the
   * Twin's verdict list was put back from "Graded work" to "Verified work" and
   * nothing went red. The list under it carries FAILs and PASSes only the
   * worker vouched for, each line saying which, so a heading that says
   * "Verified" over them is a claim the lines below it contradict.
   *
   * THE OBSERVABLE: the text of the <h3> in the same <section> as the line
   * "PASS · worker-attested · …", drawn by the real component from a loaded
   * Twin. */
  const SNAPSHOT = {
    ok: true,
    seq: 7,
    digest: "e".repeat(64),
    snapshot: {
      fold_version: "sessiontwin.twin.v3",
      product: { repositories: [], truncated: false },
      work: {
        verified: [
          { verdict_id: "v-1", verdict: "PASS", attestation: "worker_attested", department_id: "engineering", department_source: "objective", evidence_count: 1, head_authenticated: false },
          { verdict_id: "v-2", verdict: "FAIL", attestation: "worker_attested", department_id: "engineering", department_source: "objective", evidence_count: 1, head_authenticated: false },
        ],
        verified_truncated: false,
      },
    },
  };

  it("the section listing a worker-attested PASS and a FAIL is not headed 'verified'", async () => {
    const client = stubClient(async (body) => {
      if (body.action === "twin") return SNAPSHOT;
      if (body.action === "twin_deltas") return { ok: true, deltas: [] };
      return { ok: true, subscriptions: [], graded_departments: [] };
    });
    const { host, unmount } = await mount(TwinView, { client, workspaceId: "ws-1" });
    try {
      const line = host.querySelectorAll("li").find((li) => /^PASS · worker-attested · /.test(text(li)));
      assert.ok(line, `HARNESS: the Twin drew no worker-attested verdict line: ${text(host).slice(0, 400)}`);
      let section = line.parentNode;
      while (section && section.localName !== "section") section = section.parentNode;
      // The harness's selector grammar has no digits, so the <h3> is found by walking.
      const heading = section && section.childNodes.find((c) => c.localName === "h3");
      assert.ok(heading, "HARNESS: the verdict list has no heading in its section");
      assert.doesNotMatch(text(heading), /verif/i, `the verdict list is headed "${text(heading)}"`);
      /* M20 on 2c4e7ac: "Independently checked work" passed the word guard
       * above. The claim is refused by meaning (`claims-a-separate-checker.js`),
       * and the heading is pinned, so a rewording neither has met is red too. */
      assert.equal(separateCheckerClaim(text(heading)), null, `the verdict list is headed "${text(heading)}"`);
      assert.equal(text(heading), "Graded work");
    } finally {
      await unmount();
    }
  });
});

describe("TwinView: the empty verdict list does not say who checked nothing", () => {
  /* The verifier's T4 on 5c3ee30: the empty state under "Graded work" was put
   * back to "Nothing has been independently verified in this window." and
   * nothing went red — the heading guard above draws a Twin WITH verdicts, so
   * this branch was never rendered. The empty state states an absence, but an
   * absence of *independent* verification still says the plane can tell
   * independent from not for this window, and the fold's empty list says no
   * such thing (rule 9: the same claim, the branch nobody pinned).
   *
   * THE OBSERVABLE: the text of the <p> after the "Graded work" heading's
   * count line, drawn by the real component from a loaded Twin whose verdict
   * list is empty. Refused by meaning (`claims-a-separate-checker.js`) and by
   * /verif/i, and pinned, so a rewording neither has met is red too. */
  const EMPTY = {
    ok: true,
    seq: 7,
    digest: "e".repeat(64),
    snapshot: {
      fold_version: "sessiontwin.twin.v3",
      product: { repositories: [], truncated: false },
      work: { verified: [], verified_truncated: false },
    },
  };

  it("a loaded Twin with no verdicts says none landed, and claims no checker", async () => {
    const client = stubClient(async (body) => {
      if (body.action === "twin") return EMPTY;
      if (body.action === "twin_deltas") return { ok: true, deltas: [] };
      return { ok: true, subscriptions: [], graded_departments: [] };
    });
    const { host, unmount } = await mount(TwinView, { client, workspaceId: "ws-1" });
    try {
      // The harness's selector grammar has no digits, so the <h3> is found by walking.
      const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
      const heading = walk(host).find((n) => n.localName === "h3" && text(n) === "Graded work");
      assert.ok(heading, `HARNESS: the Twin drew no "Graded work" section: ${text(host).slice(0, 400)}`);
      const section = heading.parentNode;
      assert.equal(section?.localName, "section", "HARNESS: the heading is not in a <section>");
      assert.equal(section.querySelectorAll("li").length, 0, "HARNESS: the empty Twin drew verdict lines");
      const paras = section.childNodes.filter((c) => c.localName === "p").map(text);
      assert.equal(paras.length, 2, `HARNESS: expected the count line and the empty state, got ${JSON.stringify(paras)}`);
      const empty = paras[1];
      assert.doesNotMatch(empty, /verif/i, `the empty verdict list says "${empty}"`);
      assert.equal(separateCheckerClaim(empty), null, `the empty verdict list says "${empty}"`);
      assert.equal(empty, "No verdict landed in this window.");
    } finally {
      await unmount();
    }
  });
});

describe("ObjectiveDetailView: Stop this objective asks first", () => {
  const OBJ = { id: "obj-1", statement: "Answer every open ticket", target: "Every ticket has a reply", status: "active" };

  async function mountObjective() {
    const cancelled = [];
    const m = await mount(ObjectiveDetailView, {
      objective: OBJ,
      team: [],
      missionEvidence: {},
      needsYou: false,
      onBack: () => {},
      onOpenMission: () => {},
      onCancel: (id) => cancelled.push(id),
      cancelling: false,
    });
    return { ...m, cancelled };
  }

  it("with confirm answered No, clicking Stop does not cancel", async () => {
    const asked = [];
    globalThis.window.confirm = (msg) => { asked.push(msg); return false; };
    const { host, cancelled, unmount } = await mountObjective();
    try {
      const stop = buttonNamed(host, /^Stop this objective$/);
      assert.ok(stop, `HARNESS: no Stop button; buttons were ${JSON.stringify(buttons(host).map(text))}`);
      await click(stop);
      assert.deepEqual(cancelled, [], "one click on Stop cancelled the objective without asking");
      assert.equal(asked.length, 1, "Stop did not ask before cancelling");
      const msg = asked[0];
      assert.match(msg, /cancelled/i, "the question does not say the objective closes as cancelled");
      assert.match(msg, /cannot be reopened/i, "the question does not say a cancelled objective cannot be reopened");
      assert.match(msg, /plan/i, "the question does not say pending plan questions close");
      assert.match(msg, /not stopped/i, "the question does not say running missions are not stopped");
    } finally {
      delete globalThis.window.confirm;
      await unmount();
    }
  });

  it("with confirm answered Yes, clicking Stop cancels this objective", async () => {
    globalThis.window.confirm = () => true;
    const { host, cancelled, unmount } = await mountObjective();
    try {
      await click(buttonNamed(host, /^Stop this objective$/));
      assert.deepEqual(cancelled, [OBJ.id]);
    } finally {
      delete globalThis.window.confirm;
      await unmount();
    }
  });
});

describe("CompanyMapView: a founder with two repositories can switch between them", () => {
  const REPOS = [{ full_name: "acme/api" }, { full_name: "acme/web" }];

  it("after choosing acme/api, acme/web can still be chosen, and choosing it reads its map", async () => {
    const client = stubClient(async () => ({ map_loaded: false }));
    const { host, unmount } = await mount(CompanyMapView, {
      client, workspaceId: "ws-1", snapshot: null, repos: REPOS,
    });
    try {
      const first = buttonNamed(host, /^acme\/api$/);
      assert.ok(first, `HARNESS: no picker before a choice; buttons were ${JSON.stringify(buttons(host).map(text))}`);
      await click(first);
      await act(async () => {});
      const mapReads = () => client.calls.filter((c) => c.action === "company_map").map((c) => c.repo);
      assert.deepEqual(mapReads(), ["acme/api"], "HARNESS: choosing acme/api did not read its map");

      const other = buttonNamed(host, /^acme\/web$/);
      assert.ok(other, `after choosing acme/api there is no way to choose acme/web; buttons were ${JSON.stringify(buttons(host).map(text))}`);
      const chosen = buttonNamed(host, /^acme\/api$/);
      assert.ok(chosen, "after choosing acme/api the picker no longer shows it");
      assert.equal(chosen.getAttribute("aria-pressed"), "true", "the chosen repository is not marked pressed");
      assert.equal(other.getAttribute("aria-pressed"), "false", "the other repository is not marked unpressed");

      await click(other);
      await act(async () => {});
      assert.deepEqual(mapReads(), ["acme/api", "acme/web"], "choosing acme/web did not read its map");
      assert.equal(buttonNamed(host, /^acme\/web$/).getAttribute("aria-pressed"), "true");
    } finally {
      await unmount();
    }
  });

  /* THE PICKER STAYING MADE A RACE REACHABLE. Before it stayed, nothing could
   * change the repo while a scan request was in flight. Now the founder can
   * press "Scan this repo" on acme/api, switch to acme/web, and the acme/api
   * reply lands afterwards. It must not write "Scan queued" under acme/web,
   * which nobody scanned. The first case is the control: with no switch, the
   * same held reply does say "Scan queued", so the second case's absence is
   * the switch and not a harness that never renders the note. */
  function heldScanClient() {
    let release;
    const held = new Promise((r) => { release = r; });
    const client = stubClient(async (body) => {
      if (body.action === "start_repo_scan") { await held; return { ok: true, repo: body.repo }; }
      return { map_loaded: false };
    });
    return { client, release: () => release() };
  }

  it("control: a held scan reply with no switch says Scan queued under the repo it scanned", async () => {
    const { client, release } = heldScanClient();
    const { host, unmount } = await mount(CompanyMapView, {
      client, workspaceId: "ws-1", snapshot: null, repos: REPOS,
    });
    try {
      await click(buttonNamed(host, /^acme\/api$/));
      const scan = buttonNamed(host, /^Scan this repo$/);
      assert.ok(scan, `HARNESS: no Scan button; buttons were ${JSON.stringify(buttons(host).map(text))}`);
      await click(scan);
      await act(async () => { release(); });
      await act(async () => {});
      assert.deepEqual(client.calls.filter((c) => c.action === "start_repo_scan").map((c) => c.repo), ["acme/api"]);
      assert.match(text(host), /Scan queued/, "HARNESS: the released scan reply never rendered its note");
    } finally {
      await unmount();
    }
  });

  it("a scan reply for acme/api that lands after switching to acme/web writes nothing under acme/web", async () => {
    const { client, release } = heldScanClient();
    const { host, unmount } = await mount(CompanyMapView, {
      client, workspaceId: "ws-1", snapshot: null, repos: REPOS,
    });
    try {
      await click(buttonNamed(host, /^acme\/api$/));
      await click(buttonNamed(host, /^Scan this repo$/));
      assert.deepEqual(client.calls.filter((c) => c.action === "start_repo_scan").map((c) => c.repo), ["acme/api"]);
      await click(buttonNamed(host, /^acme\/web$/));
      assert.equal(buttonNamed(host, /^acme\/web$/).getAttribute("aria-pressed"), "true", "HARNESS: the switch to acme/web did not land");
      await act(async () => { release(); });
      await act(async () => {});
      assert.equal(buttonNamed(host, /^acme\/web$/).getAttribute("aria-pressed"), "true");
      assert.doesNotMatch(
        text(host), /Scan queued|already queued|Scan not queued|Queueing the scan/,
        "the acme/api scan reply wrote its note under acme/web, a repository nobody scanned",
      );
    } finally {
      await unmount();
    }
  });

  it("with one repository there is no picker — it is the repo", async () => {
    const client = stubClient(async () => ({ map_loaded: false }));
    const { host, unmount } = await mount(CompanyMapView, {
      client, workspaceId: "ws-1", snapshot: null, repos: [REPOS[0]],
    });
    try {
      assert.equal(buttonNamed(host, /^acme\/api$/), null, "a single repository grew a picker");
      assert.deepEqual(client.calls.filter((c) => c.action === "company_map").map((c) => c.repo), ["acme/api"]);
    } finally {
      await unmount();
    }
  });
});
