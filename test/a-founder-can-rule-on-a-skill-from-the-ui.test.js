/**
 * A FOUNDER CAN RULE ON A SKILL FROM THE UI — ACCEPTANCE-23 CRITERION 22.
 *
 * The plane has accepted `subject_kind: "skill"` since `founder-ruling-edge.ts`
 * landed: `composeFounderRuling` takes `subject_skill_id` and REQUIRES
 * `subject_skill_version`, the version the user actually read, because without it
 * "a ruling on version 3 silently reads as a ruling on version 4 after the next
 * upsert" (the migration's own column comment). The browser could not reach
 * it: `rulingSubject` built only mission and verdict subjects, and no surface in
 * `src/components/os/` listed the company's skills at all.
 *
 * Three properties are graded here, and the third is the one that matters:
 *
 *   1. `rulingSubject` builds the skill subject, and builds NOTHING — not a
 *      mission subject, not a guess — when the version or the id is not one the
 *      edge would take. A ruling cannot be edited afterwards, so a wrong subject
 *      is permanent.
 *   2. The panel renders for a skill and, when clicked through, puts exactly the
 *      skill subject on the wire. No jsdom in this repo, so the click is driven
 *      through a stub of React's hooks (see `mount` below) — the component is
 *      the real one, transformed from its real source.
 *   3. The body the UI builds is ACCEPTED BY THE EDGE'S OWN VALIDATOR, imported
 *      from `supabase/functions/_shared/founder-ruling-edge.ts` and never mocked.
 *      A UI test that only checks the UI agrees with itself is a check that
 *      cannot fail when the two sides drift.
 *
 * Nothing here creates a ruling anywhere. Every client is a fake that records
 * the call; no row is seeded and none is described as one the founder made.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import {
  FOUNDER_RULING_ACTION,
  RULING_WORDS,
  founderRulingBody,
  fetchSkills,
  overrideAvailable,
  rulingProblem,
  rulingSubject,
  rulingWordsFor,
  submitFounderRuling,
} from "../src/lib/os-api.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

/* THE EDGE'S VALIDATOR, NOT A COPY OF IT. */
const edge = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/founder-ruling-edge.ts")).href
);
const { composeFounderRuling, claimedServerOwnedField } = edge;

const SKILL_ID = "3f2b8c1e-7a4d-4e9b-9c2a-5d6e7f8a9b0c";
const OTHER_SKILL_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const REASON = "It tells the employee to skip the failing test, which we never do.";

/* ── 1. the subject ─────────────────────────────────────────────────────── */

describe("rulingSubject builds a skill subject exactly as the edge expects", () => {
  it("a skill id and the version the user read make a skill subject", () => {
    assert.deepEqual(
      rulingSubject({ skillId: SKILL_ID, skillVersion: 3 }),
      { subject_kind: "skill", subject_skill_id: SKILL_ID, subject_skill_version: 3 },
    );
  });

  it("the id is sent trimmed and lowercased, the form the edge stores", () => {
    assert.deepEqual(
      rulingSubject({ skillId: `  ${SKILL_ID.toUpperCase()} `, skillVersion: 1 }),
      { subject_kind: "skill", subject_skill_id: SKILL_ID, subject_skill_version: 1 },
    );
  });

  it("no version, or a version the edge refuses, is no subject — never a guess", () => {
    for (const skillVersion of [undefined, null, 0, -1, 2.5, Number.NaN, "3", "", {}]) {
      assert.equal(
        rulingSubject({ skillId: SKILL_ID, skillVersion }),
        null,
        `version ${JSON.stringify(skillVersion)} must not produce a subject`,
      );
    }
  });

  it("an id that is not a uuid is no subject — the edge would answer 400", () => {
    for (const skillId of ["skill-1", "refuse-prs-without-tests", "", "   "]) {
      assert.equal(rulingSubject({ skillId, skillVersion: 2 }), null, skillId);
    }
  });

  it("a skill AND a mission or verdict is a confused caller, refused rather than picked from", () => {
    assert.equal(rulingSubject({ skillId: SKILL_ID, skillVersion: 2, missionId: "m-1" }), null);
    assert.equal(rulingSubject({ skillId: SKILL_ID, skillVersion: 2, verdictId: "v-9" }), null);
  });

  it("the mission and verdict subjects are untouched by the new branch", () => {
    assert.deepEqual(rulingSubject({ missionId: "m-1" }), {
      subject_kind: "mission", subject_mission_id: "m-1",
    });
    assert.deepEqual(rulingSubject({ missionId: "m-1", verdictId: "v-9" }), {
      subject_kind: "verdict", subject_verdict_id: "v-9",
    });
  });

  it("Override is not offered on a skill — only a verdict can be overridden", () => {
    const subject = rulingSubject({ skillId: SKILL_ID, skillVersion: 2 });
    assert.equal(overrideAvailable(subject), false);
    assert.deepEqual(rulingWordsFor(subject), ["accepted", "edited", "rejected"]);
    const why = rulingProblem({ subject, ruling: "overridden", reason: REASON });
    assert.match(String(why), /skill/i, "the refusal must name what the user is ruling on");
    assert.doesNotMatch(String(why), /this mission/i, "a skill page is not a mission page");
  });
});

/* ── 3. the edge takes what the UI builds ───────────────────────────────── */

describe("the body the UI builds for a skill is accepted by the edge validator", () => {
  it("guards the guard: the imported validator really refuses a skill with no version", () => {
    const r = composeFounderRuling({
      subject_kind: "skill", subject_skill_id: SKILL_ID, ruling: "accepted",
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /subject_skill_version is required/);
  });

  for (const ruling of ["accepted", "edited", "rejected"]) {
    it(`a ${ruling} ruling on a skill composes into the row the handler inserts`, () => {
      const subject = rulingSubject({ skillId: SKILL_ID, skillVersion: 4 });
      const reason = ruling === "rejected" ? REASON : "";
      assert.equal(rulingProblem({ subject, ruling, reason }), null);
      const body = founderRulingBody({ workspaceId: "ws-1", subject, ruling, reason });
      // The handler runs both of these over the whole body, in this order.
      assert.equal(claimedServerOwnedField(body), null, "the UI must not name a server-owned field");
      const r = composeFounderRuling(body);
      assert.equal(r.ok, true, r.error);
      assert.equal(r.row.subject_kind, "skill");
      assert.equal(r.row.subject_skill_id, SKILL_ID);
      assert.equal(r.row.subject_skill_version, 4);
      assert.equal(r.row.ruling, ruling);
      assert.equal(r.row.mission_id, null, "this screen does not know a mission, so it names none");
      assert.equal(r.row.delta, null, "this screen cannot measure a delta, so it sends none");
    });
  }

  it("what the UI refuses, the edge refuses too — the two never disagree on Override", () => {
    const subject = rulingSubject({ skillId: SKILL_ID, skillVersion: 4 });
    assert.ok(rulingProblem({ subject, ruling: "overridden", reason: REASON }));
    const r = composeFounderRuling(
      founderRulingBody({ workspaceId: "ws-1", subject, ruling: "overridden", reason: REASON }),
    );
    assert.equal(r.ok, false);
  });

  it("every input rulingSubject turns into a subject is one the edge accepts", () => {
    const inputs = [
      { skillId: SKILL_ID, skillVersion: 1 },
      { skillId: SKILL_ID.toUpperCase(), skillVersion: 7 },
      { skillId: ` ${OTHER_SKILL_ID} `, skillVersion: 12 },
      { skillId: SKILL_ID, skillVersion: 0 },
      { skillId: "nope", skillVersion: 1 },
      { skillId: SKILL_ID, skillVersion: "2" },
    ];
    let built = 0;
    for (const input of inputs) {
      const subject = rulingSubject(input);
      if (!subject) continue;
      built += 1;
      const r = composeFounderRuling(
        founderRulingBody({ workspaceId: "ws-1", subject, ruling: "accepted" }),
      );
      assert.equal(r.ok, true, `${JSON.stringify(input)} built a subject the edge refused: ${r.error}`);
    }
    assert.equal(built, 3, "the three well-formed inputs must each build a subject");
  });
});

/* ── the skills read ───────────────────────────────────────────────────── */

function fakeClient(impl) {
  const calls = [];
  return {
    calls,
    platform: "supabase",
    functions: {
      async invoke(name, data) {
        calls.push({ name, data });
        return impl ? impl(name, data) : { data: { ok: true } };
      },
    },
  };
}

describe("fetchSkills reads the workspace skills action and keeps a failure a failure", () => {
  it("posts action: skills for this workspace", async () => {
    const client = fakeClient(() => ({ data: { ok: true, skills: [], capped: false } }));
    const res = await fetchSkills(client, "ws-1");
    assert.deepEqual(client.calls, [
      { name: "workspace", data: { action: "skills", workspace_id: "ws-1" } },
    ]);
    assert.deepEqual(res, { status: "loaded", skills: [], capped: false });
  });

  it("a refusal is a failed read with the handler's sentence, never an empty list", async () => {
    const client = fakeClient(() => ({ data: { error: "only the owner can read skills" } }));
    const res = await fetchSkills(client, "ws-1");
    assert.equal(res.status, "failed");
    assert.match(res.error, /only the owner/);
    assert.ok(!("skills" in res));
  });

  it("an answer with no list is a failed read too", async () => {
    const client = fakeClient(() => ({ data: { ok: true } }));
    const res = await fetchSkills(client, "ws-1");
    assert.equal(res.status, "failed");
  });

  it("a thrown transport error is a failed read", async () => {
    const client = fakeClient(() => { throw new Error("network down"); });
    const res = await fetchSkills(client, "ws-1");
    assert.equal(res.status, "failed");
    assert.match(res.error, /network down/);
  });
});

/* ── 2. the components, transformed from their real source ─────────────── */

/**
 * A STUB OF REACT'S HOOKS, so a click can be driven without a DOM.
 *
 * The component under test is called as a plain function with this stub
 * standing in for `react`; JSX still goes through the real
 * `react/jsx-runtime`, so the tree it returns is real elements whose
 * `onClick` props are the component's own handlers. Nested function
 * components are NOT expanded — the test reads their props instead, which is
 * exactly the contract between the list and the panel.
 */
const HOOKS_STUB = "data:text/javascript;base64," + Buffer.from(`
  const H = () => globalThis.__rulingTestHooks;
  export function useState(init) { return H().useState(init); }
  export function useEffect(fn, deps) { return H().useEffect(fn, deps); }
  export function useRef(v) { return H().useRef(v); }
  export function useMemo(fn) { return fn(); }
  export function useCallback(fn) { return fn; }
  export default { useState, useEffect, useRef, useMemo, useCallback };
`).toString("base64");

const loaded = new Map();
async function loadComponent(absPath, { stubHooks }) {
  const key = `${absPath}|${stubHooks}`;
  if (loaded.has(key)) return loaded.get(key);
  const { transformWithOxc } = await import("vite");
  const source = readFileSync(absPath, "utf8");
  const out = await transformWithOxc(source, absPath.split("/").pop(), {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(absPath);
  const specs = [...out.code.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  const urls = new Map();
  for (const spec of specs) {
    if (urls.has(spec)) continue;
    if (spec === "react" && stubHooks) urls.set(spec, HOOKS_STUB);
    else if (spec.startsWith(".") && spec.endsWith(".jsx")) {
      const child = await loadComponent(join(dir, spec), { stubHooks });
      urls.set(spec, child.url);
    } else if (spec.startsWith(".")) urls.set(spec, pathToFileURL(join(dir, spec)).href);
    else urls.set(spec, pathToFileURL(require.resolve(spec)).href);
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (_, spec) => `from "${urls.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  const entry = { url, mod: await import(url) };
  loaded.set(key, entry);
  return entry;
}

async function renderStatic(rel, props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { mod } = await loadComponent(join(ROOT, rel), { stubHooks: false });
  return renderToStaticMarkup(createElement(mod.default, props));
}

async function mount(rel, props) {
  const { mod } = await loadComponent(join(ROOT, rel), { stubHooks: true });
  const state = [];
  const refs = [];
  let effects = [];
  let tree = null;
  const hooks = {
    i: 0,
    r: 0,
    useState(init) {
      const k = this.i++;
      if (!(k in state)) state[k] = typeof init === "function" ? init() : init;
      return [state[k], (v) => { state[k] = typeof v === "function" ? v(state[k]) : v; }];
    },
    useEffect(fn) { effects.push(fn); },
    useRef(v) {
      const k = this.r++;
      if (!(k in refs)) refs[k] = { current: v };
      return refs[k];
    },
  };
  const render = () => {
    globalThis.__rulingTestHooks = hooks;
    hooks.i = 0;
    hooks.r = 0;
    effects = [];
    tree = mod.default(props);
    return tree;
  };
  render();
  return {
    render,
    get tree() { return tree; },
    async runEffects() {
      for (const fn of effects) fn();
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      render();
    },
  };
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

function textOf(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.props?.children);
}

const PANEL = "src/components/os/FounderRulingPanel.jsx";
const SKILLS = "src/components/os/CompanySkillsPanel.jsx";

describe("the ruling panel, opened on a skill", () => {
  it("renders the three words a skill admits, and says which version it cites", async () => {
    const html = await renderStatic(PANEL, {
      client: {}, workspaceId: "ws-1", skillId: SKILL_ID, skillVersion: 3,
    });
    for (const word of ["accepted", "edited", "rejected"]) {
      assert.match(html, new RegExp(`data-ruling="${word}"`), `${word} button missing`);
    }
    assert.doesNotMatch(html, /data-ruling="overridden"/);
    assert.match(html, /version 3/);
    assert.match(html, /skill/i);
    assert.doesNotMatch(html, /no verdict on record/, "a skill page is not a mission page");
  });

  it("a skill whose version is not on record offers no button at all", async () => {
    const html = await renderStatic(PANEL, {
      client: {}, workspaceId: "ws-1", skillId: SKILL_ID, skillVersion: null,
    });
    assert.doesNotMatch(html, /data-ruling=/);
    assert.doesNotMatch(html, /data-file-ruling/);
    assert.match(html, /version/i);
    assert.match(html, /cannot be edited/i);
  });

  it("clicked through, it puts exactly the skill subject on the wire — and the edge takes it", async () => {
    const client = fakeClient(() => ({ data: { ok: true } }));
    const m = await mount(PANEL, {
      client, workspaceId: "ws-1", skillId: SKILL_ID, skillVersion: 3,
    });
    const [accept] = findAll(m.tree, (n) => n.props?.["data-ruling"] === "accepted");
    assert.ok(accept, "the Accept button is not drawn");
    accept.props.onClick();
    m.render();
    assert.match(textOf(m.tree), /This version of the skill is right as written\./,
      "the word must be explained as a ruling on a skill, not on shipped work");
    assert.doesNotMatch(textOf(m.tree), /Shipped as the employee produced it/);
    const [fileBtn] = findAll(m.tree, (n) => n.props?.["data-file-ruling"] === "true");
    assert.ok(fileBtn, "choosing a word must reveal the file button");
    assert.equal(fileBtn.props.disabled, false);
    await fileBtn.props.onClick();
    m.render();

    assert.equal(client.calls.length, 1);
    assert.equal(client.calls[0].name, "workspace");
    const body = client.calls[0].data;
    assert.deepEqual(body, {
      action: FOUNDER_RULING_ACTION,
      workspace_id: "ws-1",
      subject_kind: "skill",
      subject_skill_id: SKILL_ID,
      subject_skill_version: 3,
      ruling: "accepted",
    });
    assert.ok(!("ruled_by" in body), "ruled_by is the session's, never the body's");

    const composed = composeFounderRuling(body);
    assert.equal(composed.ok, true, composed.error);
    assert.equal(composed.row.subject_skill_version, 3);

    const said = findAll(m.tree, (n) => n.props?.className === "ok-msg").map(textOf).join(" ");
    assert.match(said, /Recorded: accepted on this skill/);
    assert.doesNotMatch(said, /improv/i, "nothing measured an improvement");
  });

  it("a rejected skill ruling is not filed without a sentence", async () => {
    const client = fakeClient();
    const m = await mount(PANEL, {
      client, workspaceId: "ws-1", skillId: SKILL_ID, skillVersion: 3,
    });
    const [reject] = findAll(m.tree, (n) => n.props?.["data-ruling"] === "rejected");
    reject.props.onClick();
    m.render();
    const [fileBtn] = findAll(m.tree, (n) => n.props?.["data-file-ruling"] === "true");
    assert.equal(fileBtn.props.disabled, true, "a reasonless rejection must not be fileable");
    // And the direct path refuses too, before the round trip.
    const res = await submitFounderRuling(client, {
      workspaceId: "ws-1",
      subject: rulingSubject({ skillId: SKILL_ID, skillVersion: 3 }),
      ruling: "rejected",
    });
    assert.ok(res.error);
    assert.equal(client.calls.length, 0);
  });
});

describe("where a skill is shown, the founder can open the ruling panel for it", () => {
  const SKILL_ROWS = [
    {
      id: SKILL_ID, slug: "refuse-untested-prs", title: "Refuse a PR that has no tests",
      body: "Never open a pull request without a test that fails first.",
      status: "active", version: 3, version_tracked: true,
    },
    {
      id: OTHER_SKILL_ID, slug: "old-skill", title: "An untracked skill",
      body: "Body.", status: "active", version_tracked: false,
    },
  ];

  it("with no client it says the list was not read — never that there are none", async () => {
    const html = await renderStatic(SKILLS, { client: null, workspaceId: "ws-1" });
    assert.match(html, /not loaded|not read/i);
    assert.doesNotMatch(html, /No skills/i);
    assert.doesNotMatch(html, /data-rule-skill/);
  });

  it("each skill with a tracked version gets a button that opens the panel on THAT skill and version", async () => {
    const client = fakeClient(() => ({ data: { ok: true, skills: SKILL_ROWS, capped: false } }));
    const m = await mount(SKILLS, { client, workspaceId: "ws-1" });
    await m.runEffects();
    assert.deepEqual(client.calls[0].data, { action: "skills", workspace_id: "ws-1" });

    const text = textOf(m.tree);
    assert.match(text, /Refuse a PR that has no tests/);
    assert.match(text, /Never open a pull request without a test that fails first\./,
      "the user must be able to read the bytes the user is ruling on");

    const buttons = findAll(m.tree, (n) => n.props?.["data-rule-skill"]);
    assert.deepEqual(buttons.map((b) => b.props["data-rule-skill"]), [SKILL_ID],
      "an untracked version cannot be cited, so it gets no button");
    assert.equal(
      findAll(m.tree, (n) => n.type?.name === "FounderRulingPanel").length, 0,
      "no panel until the user asks for one",
    );

    buttons[0].props.onClick();
    m.render();
    const panels = findAll(m.tree, (n) => n.type?.name === "FounderRulingPanel");
    assert.equal(panels.length, 1);
    assert.equal(panels[0].props.skillId, SKILL_ID);
    assert.equal(panels[0].props.skillVersion, 3);
    assert.equal(panels[0].props.workspaceId, "ws-1");
    assert.equal(panels[0].props.client, client);
    assert.ok(!("missionId" in panels[0].props) && !("verdictId" in panels[0].props),
      "a skill panel names no mission or verdict");
  });

  it("a failed read says so, with the handler's sentence, and offers nothing to rule on", async () => {
    const client = fakeClient(() => ({ data: { error: "only the owner can read skills" } }));
    const m = await mount(SKILLS, { client, workspaceId: "ws-1" });
    await m.runEffects();
    const text = textOf(m.tree);
    assert.match(text, /only the owner can read skills/);
    assert.doesNotMatch(text, /No skills/i);
    assert.equal(findAll(m.tree, (n) => n.props?.["data-rule-skill"]).length, 0);
  });

  it("a loaded empty list is said as a measured fact, and a cap that bit is said out loud", async () => {
    const empty = await mount(SKILLS, {
      client: fakeClient(() => ({ data: { ok: true, skills: [], capped: false } })),
      workspaceId: "ws-1",
    });
    await empty.runEffects();
    assert.match(textOf(empty.tree), /No skills on record/i);

    const capped = await mount(SKILLS, {
      client: fakeClient(() => ({ data: { ok: true, skills: SKILL_ROWS, capped: true } })),
      workspaceId: "ws-1",
    });
    await capped.runEffects();
    assert.match(textOf(capped.tree), /more may exist/i);
  });
});

describe("the skills list is mounted where the founder can reach it", () => {
  const memory = readFileSync(join(ROOT, "src/components/os/views/MemoryView.jsx"), "utf8");
  const runtime = readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");

  it("MemoryView renders CompanySkillsPanel with the client and workspace", () => {
    assert.match(memory, /import CompanySkillsPanel from "\.\.\/CompanySkillsPanel\.jsx"/);
    assert.match(memory, /<CompanySkillsPanel client=\{client\} workspaceId=\{workspaceId\} \/>/);
  });

  it("the Memory section hands MemoryView the client and workspace", () => {
    const at = runtime.indexOf("<MemoryView");
    assert.ok(at > 0);
    const tag = runtime.slice(at, runtime.indexOf("/>", at));
    assert.match(tag, /client=\{client\}/);
    assert.match(tag, /workspaceId=\{workspaceId\}/);
  });

  it("the panel is rendered by the list, opened on the skill subject", () => {
    const src = readFileSync(join(ROOT, SKILLS), "utf8");
    assert.match(src, /import FounderRulingPanel from "\.\/FounderRulingPanel\.jsx"/);
    assert.match(src, /<FounderRulingPanel/);
  });

  it("every ruling word is still the schema's — the skill branch added none", () => {
    assert.deepEqual([...RULING_WORDS], ["accepted", "edited", "overridden", "rejected"]);
  });
});
