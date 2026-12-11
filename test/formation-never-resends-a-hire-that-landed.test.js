/**
 * /formation NEVER RE-SENDS A HIRE THAT ALREADY LANDED.
 *
 * Audit F170 (2026-09-29). Activate hires the approved proposals one by one.
 * When a later hire was refused — the free plan's 402 "Free plan: 1 employee"
 * is the natural trigger — the loop jumped to `catch`, and `refresh()` lived
 * only on the success path. The proposals state still had the employee it had
 * just hired approved and not `already_hired`: the list read "Software
 * Engineer · Not staffed · proposal", the button "Hire 2 · then Objective",
 * and the retry sent their hire again — 402 again on free, a 409 telling them to
 * archive the person the user just hired on a paid plan, or, with Lead unticked, a
 * duplicate employee (the Supabase plane does not read `hire_request_id`).
 *
 * Two ways the page now learns a hire landed, and each is driven here:
 *   · a hire that ANSWERED is marked hired on the spot;
 *   · a hire whose answer was lost (a timeout after the row was written) is
 *     learned by re-reading the roster on the failure path too.
 *
 * HOW THIS FILE MEASURES. Formation.jsx is compiled with vite's
 * transformWithOxc; its React hooks are routed to a store this test holds and
 * the component is called as a function, so the page's OWN `runActivate` and
 * its OWN proposals-from-roster effect run against a fake plane. The CSS
 * imports and the router are stubbed; nothing about the page is re-implemented.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { recommendFormationOrg } from "../src/lib/formation-recommend.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const PAGE = join(ROOT, "src/pages/Formation.jsx");

const HOOKS = "data:text/javascript;base64," + Buffer.from(`
  const F = () => globalThis.__F__;
  export const useState = (name, init) => F().state(name, init);
  export const useEffect = (fn) => F().effects.push(fn);
  export const useCallback = (fn) => fn;
  export const useMemo = (fn) => fn();
`).toString("base64");
const ROUTER = "data:text/javascript;base64," + Buffer.from(
  "export const Link = () => null; export const useNavigate = () => () => {};",
).toString("base64");

function patch(raw) {
  const anchor = "  async function runActivate() {";
  assert.ok(raw.includes(anchor), "HARNESS: runActivate moved");
  assert.ok(raw.includes('import { useCallback, useEffect, useMemo, useState } from "react";'), "HARNESS: the react import moved");
  return raw
    .replace(/^import "[^"]+\.css";$/gm, "")
    .replace('import { useCallback, useEffect, useMemo, useState } from "react";',
      `import { useCallback, useEffect, useMemo, useState } from "${HOOKS}";`)
    .replace('from "react-router-dom";', `from "${ROUTER}";`)
    // Every state hook is keyed by its own variable name, so the test can seed
    // and read it without knowing the call order.
    .replace(/const \[(\w+), (\w+)\] = useState\(/g, 'const [$1, $2] = useState("$1", ')
    .replace(anchor, `  globalThis.__F__.runActivate = runActivate;\n${anchor}`);
}

async function loadPage() {
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(patch(readFileSync(PAGE, "utf8")), "Formation.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(PAGE);
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => {
    if (spec.startsWith("data:")) return whole;
    if (spec.startsWith(".")) {
      // Components are never called — the page is called as a function and
      // its JSX stays unrendered — so a .jsx import only has to resolve.
      if (spec.endsWith(".jsx")) {
        return `from "data:text/javascript;base64,${Buffer.from("export default () => null; export const AgentCharacter = () => null;").toString("base64")}"`;
      }
      return `from "${pathToFileURL(join(dir, spec)).href}"`;
    }
    return `from "${pathToFileURL(require.resolve(spec)).href}"`;
  });
  return import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
}

const HEALTH = {
  workspace: { cli_linked: true, worker_online: false, github_connected: true, repos_registered: 1, gmail_connected: true },
};

/**
 * The page on a fake plane. `hireAnswers` decides each hire_agent call in
 * order: "ok" writes the row and answers, "lost" writes the row and then
 * throws (the answer never reached the page), "402" writes nothing.
 */
async function mountPage(hireAnswers) {
  const mod = await loadPage();
  const store = new Map();
  const roster = [];
  const sent = [];
  let hires = 0;
  globalThis.__F__ = {
    effects: [],
    runActivate: null,
    state(name, init) {
      if (!store.has(name)) store.set(name, typeof init === "function" ? init() : init);
      return [store.get(name), (v) => { store.set(name, typeof v === "function" ? v(store.get(name)) : v); }];
    },
  };
  const client = {
    functions: {
      invoke: async (_fn, body) => {
        if (body?.action === "hire_agent") {
          sent.push(body.hire_request_id);
          const answer = hireAnswers[Math.min(hires, hireAnswers.length - 1)];
          hires += 1;
          if (answer === "402") {
            const err = new Error("Free plan: 1 employee. Upgrade to the company for unlimited employees.");
            err.response = { status: 402, data: { error: err.message } };
            throw err;
          }
          const row = {
            id: `ag-${hires}`, display_name: body.display_name, role_title: body.role_title,
            department_id: body.department_id, hire_phase: "ready", status: "active",
          };
          roster.push(row);
          if (answer === "lost") throw new Error("workspace did not answer within 60s");
          return { data: { ok: true, agent: row } };
        }
        if (body?.action === "connection_health") return { data: HEALTH };
        if (body?.action === "list_repos") return { data: { repositories: [{ full_name: "acme/app" }] } };
        if (body?.action === "os") return { data: { agents: roster.map((r) => ({ ...r })) } };
        return { data: {} };
      },
    },
  };
  // What the page holds once it has loaded: the user approved the default engineer
  // AND the Chief of Staff (toggleApprove allows an "off" row).
  const proposals = recommendFormationOrg(HEALTH, [], { companyName: "Acme", defaultRepo: "acme/app" })
    .proposals.map((p) => (p.id === "ops-chief-of-staff" ? { ...p, approved: true } : p));
  store.set("client", client);
  store.set("workspaceId", "ws-1");
  store.set("workspaceName", "Acme");
  store.set("health", HEALTH);
  store.set("repos", [{ full_name: "acme/app" }]);
  store.set("proposals", proposals);

  /** One React render: call the page, then run the proposals-from-roster effect. */
  const render = () => {
    globalThis.__F__.effects = [];
    mod.default();
    const recompute = globalThis.__F__.effects.find((f) => String(f).includes("recommendFormationOrg("));
    assert.equal(typeof recompute, "function", "HARNESS: the proposals effect was not captured");
    recompute();
  };
  const settle = async () => { for (let k = 0; k < 5; k += 1) await new Promise((r) => setImmediate(r)); };
  return {
    sent,
    store,
    async activate() {
      render();
      assert.equal(typeof globalThis.__F__.runActivate, "function", "HARNESS: runActivate was not captured");
      await globalThis.__F__.runActivate();
      await settle();
      render();
    },
    row(id) { return store.get("proposals").find((p) => p.id === id); },
  };
}

const ENG = "formation:eng-software-engineer";

describe("/formation after a later hire is refused", () => {
  it("the hire that answered is shown hired, and the retry does not send it again", async () => {
    const page = await mountPage(["ok", "402"]);
    assert.deepEqual(page.sent, [], "HARNESS");
    await page.activate();                      // engineer written, CoS refused
    assert.equal(page.row("eng-software-engineer")?.already_hired, true,
      "the engineer the user just hired is still '· proposal / Not staffed'");
    await page.activate();                      // Back → retry with the same page
    const eng = page.sent.filter((k) => k === ENG).length;
    assert.equal(eng, 1, `the engineer was sent ${eng} times (${JSON.stringify(page.sent)}); the page never learned the user was hired`);
  });

  it("a hire whose answer was lost is learned from the roster, and not sent again", async () => {
    const page = await mountPage(["lost", "402"]);
    await page.activate();                      // the row is written, the answer never arrives
    assert.equal(page.row("eng-software-engineer")?.already_hired, true,
      "the failure path never re-read the roster, so a hire that landed reads as a proposal");
    await page.activate();
    const eng = page.sent.filter((k) => k === ENG).length;
    assert.equal(eng, 1, `the engineer was sent ${eng} times (${JSON.stringify(page.sent)})`);
  });

  it("HARNESS: a hire that was refused is still offered again", async () => {
    const page = await mountPage(["402"]);
    await page.activate();
    assert.notEqual(page.row("eng-software-engineer")?.already_hired, true);
    assert.equal(page.row("eng-software-engineer")?.approved, true);
  });
});
