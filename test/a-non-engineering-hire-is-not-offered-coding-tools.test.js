/**
 * A NON-ENGINEERING HIRE IS NOT OFFERED CODING TOOLS.
 *
 * Hiring is a first-hour action. A founder hiring a lawyer or a marketer from
 * /os was shown, in the offer the user was asked to sign off on:
 *
 *   - "Cursor is Blocked until it is proven live — not available yet. Codex
 *     and Gemini are not governed by the company yet …" — a paragraph about
 *     three coding tools nobody offered them for a Legal seat
 *     (`runtimeOfferCopy` appended `BLOCKED_RUNTIME_LINE` to every department
 *     that was not on Claude Code);
 *   - "Ownership bootstrap (confirm + echo goal) — not the primary
 *     deliverable. Add a repository to use CI." as the employee's first work,
 *     once their Mac was linked;
 *   - a Repository field whose hint read "first work is an ownership
 *     bootstrap (JSON check) … the repository's own CI is the bar".
 *
 * None of that is what a General Counsel or a Growth Strategist does, and the
 * offer is the one place the user reads what the user is getting. §38: the surface may
 * not describe a capability in a vocabulary that is not the hire's.
 *
 * The engineering seats (engineering, product, security — the same three
 * `executorForDept` puts on Claude Code) keep their copy word for word: the
 * Cursor/Codex/Gemini refusal and the CI bar are true and useful THERE, and
 * this file pins that they did not move.
 *
 * HOW IT RENDERS. No jsdom in this repository, so the panel is the real
 * component transformed from its real source, called as a function with a
 * stub of React's hooks, and clicked through its own `onClick` handlers:
 * department → role → Continue → (details) → Review offer. Every string the
 * founder could read — text and attributes (placeholder, aria-label) — is
 * collected from the element tree at steps 2 and 3. The same harness shape as
 * `a-founder-can-rule-on-a-skill-from-the-ui.test.js`.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { DEPARTMENT_REGISTRY } from "../src/lib/departments.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const PANEL = join(ROOT, "src/components/os/HirePanel.jsx");

const CODING_WORDS = /Cursor|Codex|Gemini|bootstrap|JSON check|\bCI\b/;

/* ── the harness ────────────────────────────────────────────────────────── */

const HOOKS_STUB = "data:text/javascript;base64," + Buffer.from(`
  const H = () => globalThis.__hirePanelTestHooks;
  export function useState(init) { return H().useState(init); }
  export function useEffect(fn, deps) { return H().useEffect(fn, deps); }
  export function useRef(v) { return H().useRef(v); }
  export function useMemo(fn) { return fn(); }
  export function useCallback(fn) { return fn; }
  export default { useState, useEffect, useRef, useMemo, useCallback };
`).toString("base64");

let panelModule = null;
async function loadPanel() {
  if (panelModule) return panelModule;
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(PANEL, "utf8"), "HirePanel.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(PANEL);
  const code = out.code.replace(/from\s+"([^"]+)"/g, (_, spec) => {
    if (spec === "react") return `from "${HOOKS_STUB}"`;
    if (spec.startsWith(".")) return `from "${pathToFileURL(join(dir, spec)).href}"`;
    return `from "${pathToFileURL(require.resolve(spec)).href}"`;
  });
  panelModule = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  return panelModule;
}

/** Mount the panel with hook state that survives re-renders. Effects are not
 * run: they only wire focus and Escape against `document`, and the steps are
 * driven by the panel's own click handlers. */
async function mount(props) {
  const mod = await loadPanel();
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
    globalThis.__hirePanelTestHooks = hooks;
    hooks.i = 0;
    hooks.r = 0;
    tree = mod.default(props);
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

function textOf(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node.type === "br") return " ";
  return textOf(node.props?.children);
}

/** Everything a reader can see or hear: text, plus the attributes a browser
 * shows (placeholder) or reads aloud (aria-label, title, alt). */
function readable(tree) {
  const parts = [textOf(tree)];
  walk(tree, (n) => {
    for (const attr of ["placeholder", "aria-label", "title", "alt"]) {
      if (typeof n.props?.[attr] === "string") parts.push(n.props[attr]);
    }
  });
  return parts.join("\n");
}

function buttons(tree) {
  const out = [];
  walk(tree, (n) => { if (n.type === "button") out.push(n); });
  return out;
}

function click(m, label) {
  // Exact text first: "Back" must not land on the "Backend Engineer" role.
  // A department or role card reads name + description, so it is matched by
  // its leading name only when no button reads the label exactly.
  const all = buttons(m.tree);
  const b = all.find((n) => textOf(n).trim() === label)
    || all.find((n) => textOf(n).trim().startsWith(label));
  assert.ok(b, `no button ${label} in: ${buttons(m.tree).map((n) => JSON.stringify(textOf(n))).join(", ")}`);
  assert.ok(!b.props.disabled, `button ${label} is disabled`);
  b.props.onClick({ target: null, currentTarget: {} });
  m.render();
}

function findInput(tree, id) {
  let hit = null;
  walk(tree, (n) => { if (n.props?.id === id) hit = n; });
  return hit;
}

/** The offer paragraph at step 3, whitespace normalised. */
function offerText(tree) {
  let hit = null;
  walk(tree, (n) => { if (n.props?.className === "dept-mission") hit = n; });
  assert.ok(hit, "the offer block (.dept-mission) is missing at step 3");
  return textOf(hit).replace(/\s+/g, " ").trim();
}

const DEPTS = { departments: DEPARTMENT_REGISTRY };
const deptName = (id) => DEPARTMENT_REGISTRY.find((d) => d.id === id).name;
const firstRole = (id) => DEPARTMENT_REGISTRY.find((d) => d.id === id).suggested_roles[0];

/**
 * Walk the panel from the department grid to the offer.
 * @returns {{ step2: string, step3: string, offer: string, hired: object[], m: object }}
 */
async function walkToOffer({ deptId, cliLinked, repo = "", detour = null }) {
  const hired = [];
  const m = await mount({
    open: true,
    deptId: null,
    departments: DEPTS,
    onClose() {},
    onHired(p) { hired.push(p); },
    onBlocked() {},
    busy: false,
    cliLinked,
  });
  if (detour) await detour(m);
  click(m, deptName(deptId));
  click(m, firstRole(deptId));
  click(m, "Continue");
  if (repo) {
    const input = findInput(m.tree, "hire-repo");
    assert.ok(input, `${deptId}: no repository field to type into`);
    input.props.onChange({ target: { value: repo } });
    m.render();
  }
  const step2 = readable(m.tree);
  click(m, "Review offer");
  const step3 = readable(m.tree);
  return { step2, step3, offer: offerText(m.tree), hired, m };
}

/* ── the hires who do not write code ─────────────────────────────────────── */

describe("a Legal or Marketing hire is offered in the hire's own terms", () => {
  for (const deptId of ["legal", "marketing"]) {
    for (const cliLinked of [false, true]) {
      it(`${deptId}, Mac ${cliLinked ? "linked" : "not linked"}: no coding tool, no bootstrap, no CI — at step 2 or in the offer`, async () => {
        const { step2, step3, offer } = await walkToOffer({ deptId, cliLinked });
        assert.doesNotMatch(step2, CODING_WORDS, `${deptId} step 2 reads: ${step2}`);
        assert.doesNotMatch(step3, CODING_WORDS, `${deptId} offer reads: ${offer}`);
        // The offer still says what it is — a check that went blank is not a fix.
        assert.match(offer, new RegExp(`joins ${deptName(deptId)} as ${firstRole(deptId)}`));
        assert.match(offer, /How they work:/);
        assert.match(offer, /First work:/);
        assert.match(offer, /Nothing is queued yet|nothing is queued yet/,
          "the hedge that nothing is queued must survive the rewrite");
      });
    }
  }

  it("a repository typed for an engineer does not follow the founder into a Legal hire", async () => {
    // Pick Engineering, type a repo, go back to the grid, pick Legal. The
    // field is gone for Legal, so the repo the user typed must not ride along —
    // neither into the offer's words nor onto the wire.
    const detour = async (m) => {
      click(m, deptName("engineering"));
      click(m, firstRole("engineering"));
      click(m, "Continue");
      const input = findInput(m.tree, "hire-repo");
      assert.ok(input, "engineering must still show the repository field");
      input.props.onChange({ target: { value: "acme/app" } });
      m.render();
      click(m, "Back");
      click(m, "Back");
    };
    const { offer, step3, hired, m } = await walkToOffer({ deptId: "legal", cliLinked: true, detour });
    assert.doesNotMatch(step3, CODING_WORDS, offer);
    assert.doesNotMatch(offer, /acme\/app/);
    click(m, "Hire");
    assert.equal(hired.length, 1);
    assert.equal(hired[0].department_id, "legal");
    assert.equal("repo" in hired[0], false, `Legal hire sent a repo: ${JSON.stringify(hired[0].repo)}`);
  });

  it("every department outside engineering, product and security reads clean", async () => {
    const code = new Set(["engineering", "product", "security", "social"]);
    for (const d of DEPARTMENT_REGISTRY) {
      if (code.has(d.id)) continue;
      for (const cliLinked of [false, true]) {
        const { step2, step3 } = await walkToOffer({ deptId: d.id, cliLinked });
        assert.doesNotMatch(step2, CODING_WORDS, `${d.id} step 2`);
        assert.doesNotMatch(step3, CODING_WORDS, `${d.id} offer`);
      }
    }
  });
});

/* ── the engineering seats, word for word ───────────────────────────────── */

const BLOCKED_RUNTIME_LINE =
  "Cursor is Blocked until it is proven live — not available yet. Codex and Gemini are not governed by the company yet — not available. None of the three can be hired to do work.";
const CLAUDE_RUNTIME =
  "Would run on your machine via Claude Code (your own key) once this machine is online — not running yet. Keep the company online.";
const ENGINEERING_HINT =
  "Without a repo, first work is an ownership bootstrap (JSON check), not the primary deliverable. With a repo, the repository's own CI is the bar.";
const AUTH_SPECIALIST = "Authority: Specialist — owns assigned work; not the department outcome owner.";

const ENGINEERING_OFFERS = [
  {
    cliLinked: false,
    repo: "",
    offer: `New hire joins Engineering as Backend Engineer. How they work: Suggested tools: GitHub, Claude Code, CI/CD, AWS. ${BLOCKED_RUNTIME_LINE} First work: After hire, first work waits until you connect a machine and bring it online — nothing is queued yet. ${AUTH_SPECIALIST}`,
  },
  {
    cliLinked: false,
    repo: "acme/app",
    offer: `New hire joins Engineering as Backend Engineer. How they work: Suggested tools: GitHub, Claude Code, CI/CD, AWS. ${BLOCKED_RUNTIME_LINE} First work: Repo CI gate on acme/app for the primary mission after hire — only after you connect a machine and it is online. Nothing is queued yet. ${AUTH_SPECIALIST}`,
  },
  {
    cliLinked: true,
    repo: "",
    offer: `New hire joins Engineering as Backend Engineer. How they work: ${CLAUDE_RUNTIME} First work: After hire, first work can queue for Claude Code on your connected machine — only once this machine is online. Nothing is queued yet. ${AUTH_SPECIALIST}`,
  },
  {
    cliLinked: true,
    repo: "acme/app",
    offer: `New hire joins Engineering as Backend Engineer. How they work: ${CLAUDE_RUNTIME} First work: Repo CI gate on acme/app for the primary mission after hire. Nothing is queued yet. ${AUTH_SPECIALIST}`,
  },
];

describe("the engineering offer is unchanged", () => {
  for (const want of ENGINEERING_OFFERS) {
    it(`engineering, Mac ${want.cliLinked ? "linked" : "not linked"}, ${want.repo ? "with" : "without"} a repo`, async () => {
      const { step2, offer } = await walkToOffer({ deptId: "engineering", cliLinked: want.cliLinked, repo: want.repo });
      assert.equal(offer, want.offer);
      assert.match(step2, /Repository \(optional\)/);
      assert.match(step2, /owner\/name — enables real CI first work/);
      assert.ok(step2.replace(/\s+/g, " ").includes(ENGINEERING_HINT), `engineering hint moved: ${step2}`);
    });
  }

  it("product and security keep the repository field and the Claude Code runtime", async () => {
    for (const deptId of ["product", "security"]) {
      const { step2, offer } = await walkToOffer({ deptId, cliLinked: true });
      assert.ok(step2.replace(/\s+/g, " ").includes(ENGINEERING_HINT), `${deptId} hint moved`);
      assert.ok(offer.includes(CLAUDE_RUNTIME), `${deptId} runtime moved: ${offer}`);
      const unlinked = await walkToOffer({ deptId, cliLinked: false });
      assert.ok(unlinked.offer.includes(BLOCKED_RUNTIME_LINE), `${deptId} lost the refusal: ${unlinked.offer}`);
    }
  });
});
