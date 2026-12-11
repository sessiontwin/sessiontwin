/**
 * A SKILL REWRITE MUST CHANGE THE BYTES IT VERSIONS — ACCEPTANCE-23 CRITERION 22, L3.
 *
 * L3 is "that skill's version rose afterwards": `skills.version >
 * ruling.subject_skill_version` (scripts/criterion-22-ruling-to-pack-digest.mjs,
 * `followOne`). The edge half shipped in b100898: `skill_create` keeps the
 * version on an identical re-save (`skillBytesUnchanged`) and bumps it on a real
 * rewrite (`nextSkillVersion`). Until this door, nothing in the product could
 * send that rewrite, so a founder could rule on version 3 and never reach 4.
 *
 * What is graded here, and what each property stops:
 *
 *   (a) an identical draft — whitespace included — is refused before the wire,
 *       so the door cannot be used to send a save that changes nothing;
 *   (b) the save is driven through the edge's OWN `composeSkill`,
 *       `skillBytesUnchanged`, `nextSkillVersion` and `publicSkillRow`,
 *       imported from `supabase/functions/_shared/skills-edge.ts` and never
 *       mocked — a UI that agrees only with itself cannot fail when the two
 *       sides drift;
 *   (c) an ok answer whose version did not rise, or is not on record (the
 *       edge's no-version-column fallback), is NEVER reported as a rise;
 *   (d) the whole L3 chain: a ruling composed by the edge's
 *       `composeFounderRuling` on v3, then a rewrite, then the L3 predicate;
 *   (e) the real panel, transformed from its source and clicked through a
 *       hooks stub (the approach of a-founder-can-rule-on-a-skill-from-the-ui);
 *   (f) the two answers that are not what they look like: a save the client
 *       stopped waiting for AFTER the edge wrote v4 (`outcome_unknown`) is not
 *       "not saved, still 3", and an unchanged answer from a plane newer than
 *       the read is not "stayed at 3" — in both, the version said and drawn is
 *       the plane's, re-read, never the one this screen read.
 *
 * Every client here is a fake that records its calls; the "plane" is an
 * in-memory row. Nothing is written anywhere, and no row here is described as
 * one the founder made.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import {
  SKILL_REWRITE_ACTION,
  SKILL_REWRITE_MAX_CHARS,
  founderRulingBody,
  rewriteSkill,
  rulingSubject,
  skillRewriteProblem,
} from "../src/lib/os-api.js";
import { supabaseAuthFetch } from "../src/lib/supabase-os-client.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

/* THE EDGE'S OWN FUNCTIONS, NOT COPIES OF THEM. */
const skillsEdge = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/skills-edge.ts")).href
);
const {
  composeSkill,
  skillBytesUnchanged,
  nextSkillVersion,
  publicSkillRow,
  MAX_SKILL_TITLE_CHARS,
  MAX_SKILL_TRIGGER_CHARS,
  MAX_SKILL_BODY_CHARS,
} = skillsEdge;
const { composeFounderRuling } = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/founder-ruling-edge.ts")).href
);

const SKILL_ID = "3f2b8c1e-7a4d-4e9b-9c2a-5d6e7f8a9b0c";
const OTHER_SKILL_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const RETIRED_SKILL_ID = "9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a5b4";

const ROW_V3 = Object.freeze({
  id: SKILL_ID,
  workspace_id: "ws-1",
  slug: "refuse-untested-prs",
  title: "Refuse a PR that has no tests",
  trigger: "When an employee is about to open a pull request.",
  body: "Never open a pull request without a test that fails first.",
  status: "active",
  version: 3,
  updated_at: "2026-10-01T09:00:00.000Z",
});

/** The skill as the browser read it: exactly what `skills` returns. */
const READ_V3 = Object.freeze(publicSkillRow(ROW_V3));

/** The handler's own `next` for the identical-bytes path (workspace/index.ts, skill_create). */
const HANDLER_UNCHANGED_NEXT =
  "Nothing changed — the title, trigger and instruction are identical, so nothing was written and the version stayed where it was.";

/**
 * A client whose `skill_create` IS the edge's decision, over one in-memory row.
 * It follows the handler's order: compose, read the existing row by slug,
 * answer `unchanged` from the row when the bytes match, otherwise write with
 * `nextSkillVersion` and answer `publicSkillRow` of what was written. The
 * `skills` read answers `publicSkillRow` of the stored row.
 */
function edgeBackedClient(initialRow) {
  const store = { row: { ...initialRow } };
  const calls = [];
  return {
    calls,
    store,
    platform: "supabase",
    functions: {
      async invoke(name, data) {
        calls.push({ name, data: structuredClone(data) });
        if (data?.action === "skills") {
          return { data: { ok: true, skills: [publicSkillRow(store.row)], capped: false } };
        }
        if (data?.action !== "skill_create") return { data: { error: `unexpected ${data?.action}` } };
        const composed = composeSkill({
          slug: data.slug, title: data.title, trigger: data.trigger, body: data.body,
        });
        if (!composed.ok) return { data: { error: composed.error, reason: composed.reason } };
        const existing = store.row.slug === composed.row.slug ? store.row : null;
        if (skillBytesUnchanged(existing, composed.row)) {
          return {
            data: {
              ok: true, created: false, unchanged: true,
              skill: publicSkillRow(existing), next: HANDLER_UNCHANGED_NEXT,
            },
          };
        }
        const version = nextSkillVersion(existing);
        store.row = {
          ...(existing || { id: "new-id", workspace_id: data.workspace_id, slug: composed.row.slug }),
          title: composed.row.title,
          trigger: composed.row.trigger,
          body: composed.row.body,
          status: "active",
          version,
          updated_at: "2026-10-12T12:00:00.000Z",
        };
        return { data: { ok: true, created: !existing, skill: publicSkillRow(store.row) } };
      },
    },
  };
}

function fakeClient(impl) {
  const calls = [];
  return {
    calls,
    platform: "supabase",
    functions: {
      async invoke(name, data) {
        calls.push({ name, data: structuredClone(data) });
        return impl(name, data);
      },
    },
  };
}

/**
 * The REAL client's timeout error, produced by its own `fetchJsonWithTimeout`
 * (through `supabaseAuthFetch`, the exported door onto it) over a fetch that
 * never answers — the flag is the one the client sets, not one this test
 * invented.
 */
async function realTimeoutError() {
  const origFetch = globalThis.fetch;
  globalThis.fetch = (_u, init) => new Promise((_res, rej) => {
    init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
  try {
    await supabaseAuthFetch(5)("https://plane.invalid/workspace", {});
  } catch (e) {
    return e;
  } finally {
    globalThis.fetch = origFetch;
  }
  throw new Error("the hanging fetch answered — this helper cannot produce the timeout");
}

const NEW_BODY =
  "Never open a pull request without a test that fails first. Name the failing test in the PR description.";

/* ── (a) nothing changed, nothing sent ─────────────────────────────────── */

describe("(a) an identical draft is refused before anything is sent", () => {
  it("the bytes as read are refused with the sentence that says why", () => {
    const why = skillRewriteProblem({ skill: READ_V3, draft: { ...READ_V3 } });
    assert.equal(why, "Nothing changed — the version would not rise.");
  });

  it("a draft that differs only in surrounding whitespace is the same bytes to the edge, and refused", () => {
    const draft = {
      title: `  ${READ_V3.title}\n`,
      trigger: `\t${READ_V3.trigger}  `,
      body: `\n\n${READ_V3.body}   \n`,
    };
    // Guard the guard: the edge really does call these unchanged.
    const composed = composeSkill({ slug: READ_V3.slug, ...draft });
    assert.equal(composed.ok, true);
    assert.equal(skillBytesUnchanged(ROW_V3, composed.row), true);
    assert.match(String(skillRewriteProblem({ skill: READ_V3, draft })), /Nothing changed/);
  });

  it("rewriteSkill sends nothing for either — the fake records zero calls", async () => {
    const client = fakeClient(() => { throw new Error("must not be called"); });
    for (const draft of [
      { ...READ_V3 },
      { title: ` ${READ_V3.title}`, trigger: READ_V3.trigger, body: `${READ_V3.body}\n` },
    ]) {
      const res = await rewriteSkill(client, "ws-1", { skill: READ_V3, draft });
      assert.equal(res.status, "refused");
      assert.match(res.error, /Nothing changed/);
    }
    assert.equal(client.calls.length, 0);
  });

  it("the other refusals: no id/slug, untracked version, not active, an empty field, over a cap", () => {
    const changed = { ...READ_V3, body: NEW_BODY };
    const cases = [
      [{ ...READ_V3, slug: "" }, /no name or id/],
      [{ ...READ_V3, id: null }, /no name or id/],
      [{ ...READ_V3, version_tracked: false, version: undefined }, /version is not on record/],
      [{ ...READ_V3, version_tracked: true, version: undefined }, /version is not on record/],
      [{ ...READ_V3, status: "retired" }, /retired, not active/],
    ];
    for (const [skill, re] of cases) {
      assert.match(String(skillRewriteProblem({ skill, draft: changed })), re, JSON.stringify(skill));
    }
    for (const key of ["title", "trigger", "body"]) {
      for (const empty of ["", "   \n", null, undefined, 42]) {
        assert.match(
          String(skillRewriteProblem({ skill: READ_V3, draft: { ...changed, [key]: empty } })),
          /is empty/,
          `${key}=${JSON.stringify(empty)}`,
        );
      }
    }
    assert.equal(skillRewriteProblem({ skill: READ_V3, draft: changed }), null);
  });

  it("the caps are the edge's own numbers", () => {
    assert.deepEqual({ ...SKILL_REWRITE_MAX_CHARS }, {
      title: MAX_SKILL_TITLE_CHARS,
      trigger: MAX_SKILL_TRIGGER_CHARS,
      body: MAX_SKILL_BODY_CHARS,
    });
  });

  it("a cap is counted in characters the way the edge counts them — the UI and the edge agree at every edge", () => {
    const emoji = "😀"; // two UTF-16 code units, one character
    const at = (n, ch = emoji) => ch.repeat(n);
    const drafts = [
      { field: "title", value: at(MAX_SKILL_TITLE_CHARS) },
      { field: "title", value: at(MAX_SKILL_TITLE_CHARS + 1) },
      { field: "trigger", value: at(MAX_SKILL_TRIGGER_CHARS) },
      { field: "trigger", value: at(MAX_SKILL_TRIGGER_CHARS + 1) },
      { field: "body", value: at(MAX_SKILL_BODY_CHARS) },
      { field: "body", value: at(MAX_SKILL_BODY_CHARS + 1) },
      { field: "body", value: at(MAX_SKILL_BODY_CHARS + 1, "a") },
    ];
    for (const { field, value } of drafts) {
      const draft = { ...READ_V3, body: NEW_BODY, [field]: value };
      const ui = skillRewriteProblem({ skill: READ_V3, draft });
      const edge = composeSkill({ slug: READ_V3.slug, ...draft });
      assert.equal(ui === null, edge.ok, `${field} of ${Array.from(value).length} chars: UI ${ui} / edge ${edge.ok}`);
      if (ui) assert.match(ui, new RegExp(`is ${Array.from(value).length} characters; the limit is`));
    }
  });
});

/* ── (b) the edge's own decision ───────────────────────────────────────── */

describe("(b) against the edge's real composeSkill / skillBytesUnchanged / nextSkillVersion / publicSkillRow", () => {
  it("guards the guard: the imported edge bumps on a change and keeps the version on identical bytes", () => {
    assert.equal(nextSkillVersion(ROW_V3), 4);
    assert.equal(skillBytesUnchanged(ROW_V3, { ...ROW_V3 }), true);
    assert.equal(skillBytesUnchanged(ROW_V3, { ...ROW_V3, body: NEW_BODY }), false);
  });

  it("a changed body is rewritten 3 → 4, and the wire carries exactly the six keys, trimmed", async () => {
    const client = edgeBackedClient(ROW_V3);
    const res = await rewriteSkill(client, "ws-1", {
      skill: READ_V3,
      draft: { title: `  ${READ_V3.title} `, trigger: READ_V3.trigger, body: `${NEW_BODY}\n` },
    });
    assert.deepEqual(res, { status: "rewritten", previousVersion: 3, version: 4 });
    assert.equal(client.calls.length, 1);
    assert.equal(client.calls[0].name, "workspace");
    assert.deepEqual(client.calls[0].data, {
      action: SKILL_REWRITE_ACTION,
      workspace_id: "ws-1",
      slug: READ_V3.slug,
      title: READ_V3.title,
      trigger: READ_V3.trigger,
      body: NEW_BODY,
    });
    assert.equal(SKILL_REWRITE_ACTION, "skill_create");
    assert.equal(client.store.row.version, 4);
    assert.equal(client.store.row.body, NEW_BODY);
  });

  it("with the UI guard bypassed (a stale read), identical bytes reach the edge: it writes nothing, keeps v3, and the result is unchanged — not rewritten", async () => {
    // The plane already holds NEW_BODY at v3; the browser's read is older and
    // says the old body, so the draft looks changed to the UI guard.
    const client = edgeBackedClient({ ...ROW_V3, body: NEW_BODY });
    assert.equal(skillRewriteProblem({ skill: READ_V3, draft: { ...READ_V3, body: NEW_BODY } }), null,
      "the UI guard must see a change here, or this case is not bypassing it");
    const res = await rewriteSkill(client, "ws-1", {
      skill: READ_V3,
      draft: { ...READ_V3, body: NEW_BODY },
    });
    assert.equal(client.calls.length, 1, "the bytes did reach the edge");
    assert.equal(res.status, "unchanged");
    assert.equal(res.next, HANDLER_UNCHANGED_NEXT);
    assert.equal(res.version, 3, "the version of an unchanged answer is the plane's own");
    assert.equal(client.store.row.version, 3);
  });

  it("a read older than the plane: the browser read v3, the plane already holds the same bytes at v4 — unchanged, and the version reported is 4, not 3", async () => {
    const client = edgeBackedClient({ ...ROW_V3, body: NEW_BODY, version: 4 });
    const res = await rewriteSkill(client, "ws-1", {
      skill: READ_V3,
      draft: { ...READ_V3, body: NEW_BODY },
    });
    assert.equal(res.status, "unchanged");
    assert.equal(res.version, 4);
    assert.equal(client.store.row.version, 4);
  });

  it("a read older than the plane, with DIFFERENT bytes there: the rise reported is the plane's (3 → 6), never the read plus one", async () => {
    const client = edgeBackedClient({ ...ROW_V3, body: "Another tab wrote this.", version: 5 });
    const res = await rewriteSkill(client, "ws-1", {
      skill: READ_V3,
      draft: { ...READ_V3, body: NEW_BODY },
    });
    assert.deepEqual(res, { status: "rewritten", previousVersion: 3, version: 6 });
  });

  it("an edge refusal is failed, with the edge's own sentence", async () => {
    const client = edgeBackedClient(ROW_V3);
    // Above the UI cap is refused by the UI; reach composeSkill's other gate: a bad slug.
    const res = await rewriteSkill(client, "ws-1", {
      skill: { ...READ_V3, slug: "Not A Slug" },
      draft: { ...READ_V3, body: NEW_BODY },
    });
    assert.equal(res.status, "failed");
    assert.equal(res.answered, true, "the plane answered this refusal");
    assert.match(res.error, /is not a usable skill name/);
    assert.equal(client.store.row.version, 3);
  });
});

/* ── (c) an ok that is not a rise ──────────────────────────────────────── */

describe("(c) an ok save whose version did not rise, or is not on record, is unverified — never rewritten", () => {
  const draft = { ...READ_V3, body: NEW_BODY };
  const answers = [
    ["version 3 (no rise)", { ok: true, skill: { ...READ_V3, body: NEW_BODY, version: 3, version_tracked: true } }],
    ["version 2 (a fall)", { ok: true, skill: { ...READ_V3, version: 2, version_tracked: true } }],
    ["no version (the no-version-column fallback)",
      { ok: true, created: false, skill: publicSkillRow({ ...ROW_V3, body: NEW_BODY, version: undefined }) }],
    ["a version that is not tracked", { ok: true, skill: { ...READ_V3, version: 4, version_tracked: false } }],
    ["no skill at all", { ok: true }],
    ["a version as a string", { ok: true, skill: { ...READ_V3, version: "4", version_tracked: true } }],
  ];
  for (const [label, data] of answers) {
    it(label, async () => {
      const client = fakeClient(() => ({ data }));
      const res = await rewriteSkill(client, "ws-1", { skill: READ_V3, draft });
      assert.equal(client.calls.length, 1);
      assert.equal(res.status, "unverified", JSON.stringify(res));
      assert.ok(!("version" in res));
      assert.match(res.error, /no rise is on record/);
    });
  }

  it("the edge's fallback row really has no version — this case is the edge's shape, not an invented one", () => {
    const row = publicSkillRow({ ...ROW_V3, version: undefined });
    assert.equal(row.version_tracked, false);
    assert.ok(!("version" in row));
  });

  it("an answer that is neither ok nor an error is unverified too", async () => {
    const client = fakeClient(() => ({ data: {} }));
    const res = await rewriteSkill(client, "ws-1", { skill: READ_V3, draft });
    assert.equal(res.status, "unverified");
  });

  it("a thrown transport error is failed, with its sentence, and not marked as the plane's answer", async () => {
    const client = fakeClient(() => { throw new Error("network down"); });
    const res = await rewriteSkill(client, "ws-1", { skill: READ_V3, draft });
    assert.equal(res.status, "failed");
    assert.equal(res.answered, false);
    assert.match(res.error, /network down/);
  });

  it("a refusal the plane answered with a 4xx is failed and answered — the real client's shape", async () => {
    const client = fakeClient(() => {
      const err = new Error("Only the company's owner can change its skills.");
      err.response = { data: { error: "Only the company's owner can change its skills." }, status: 403 };
      throw err;
    });
    const res = await rewriteSkill(client, "ws-1", { skill: READ_V3, draft });
    assert.equal(res.status, "failed");
    assert.equal(res.answered, true);
    assert.match(res.error, /Only the company's owner/);
  });

  it("a gateway 5xx is not counted as the plane's refusal — the write behind it may have landed", async () => {
    const client = fakeClient(() => {
      const err = new Error("Supabase workspace failed (504)");
      err.response = { data: {}, status: 504 };
      throw err;
    });
    const res = await rewriteSkill(client, "ws-1", { skill: READ_V3, draft });
    assert.equal(res.status, "failed");
    assert.equal(res.answered, false);
  });
});

/* ── (f) the answers that are not what they look like ──────────────────── */

describe("(f) a save stopped after the edge wrote, and an unchanged answer from a newer plane", () => {
  it("the real client's timeout error carries outcome_unknown — the shape below is the client's, not invented", async () => {
    const e = await realTimeoutError();
    assert.equal(e.outcome_unknown, true);
    assert.match(e.message, /nothing here is known to have succeeded or failed/);
  });

  it("a timeout AFTER the edge wrote v4 is unverified with outcomeUnknown — never failed", async () => {
    const timeout = await realTimeoutError();
    const edge = edgeBackedClient(ROW_V3);
    const client = fakeClient(async (name, data) => {
      await edge.functions.invoke(name, data); // the write lands on the plane…
      throw timeout; // …and the client stops waiting before the answer
    });
    const res = await rewriteSkill(client, "ws-1", {
      skill: READ_V3, draft: { ...READ_V3, body: NEW_BODY },
    });
    assert.equal(edge.store.row.version, 4, "the plane did take the write");
    assert.equal(res.status, "unverified", JSON.stringify(res));
    assert.equal(res.outcomeUnknown, true);
    assert.ok(!("version" in res), "no version is claimed for an answer that never came");
    assert.match(res.error, /nothing here is known to have succeeded or failed/);
  });

  it("the flag is read on the error itself as well as on its cause", async () => {
    const timeout = await realTimeoutError();
    // A client that throws past `invoke`'s wrapper is not this product's, but
    // the read must not depend on which layer carried the flag.
    const bare = { platform: "supabase", functions: { invoke: async () => { throw timeout; } } };
    const res = await rewriteSkill(bare, "ws-1", { skill: READ_V3, draft: { ...READ_V3, body: NEW_BODY } });
    assert.equal(res.status, "unverified");
    assert.equal(res.outcomeUnknown, true);
  });
});

/* ── (d) the L3 chain ──────────────────────────────────────────────────── */

const C22_SCRIPT = join(ROOT, "..", "scripts", "criterion-22-ruling-to-pack-digest.mjs");

describe("(d) a ruling on v3, then a rewrite: skills.version > ruling.subject_skill_version", () => {
  async function ruleThenRewrite() {
    const subject = rulingSubject({ skillId: READ_V3.id, skillVersion: READ_V3.version });
    const body = founderRulingBody({
      workspaceId: "ws-1", subject, ruling: "edited", reason: "",
    });
    const ruling = composeFounderRuling(body);
    assert.equal(ruling.ok, true, ruling.error);
    assert.equal(ruling.row.subject_skill_version, 3);

    const client = edgeBackedClient(ROW_V3);
    const res = await rewriteSkill(client, "ws-1", {
      skill: READ_V3, draft: { ...READ_V3, body: NEW_BODY },
    });
    return { ruling: ruling.row, res, row: client.store.row };
  }

  it("the version the plane holds after the rewrite is above the version the ruling cites", async () => {
    const { ruling, res, row } = await ruleThenRewrite();
    assert.equal(res.status, "rewritten");
    assert.equal(row.version, 4);
    assert.ok(row.version > ruling.subject_skill_version, "L3: skills.version > ruling.subject_skill_version");
  });

  it("and the criterion-22 script's own followOne marks L3 reached — and NOT reached before the rewrite",
    { skip: existsSync(C22_SCRIPT) ? false : `NOT_MEASURED here: ${C22_SCRIPT} is not beside this checkout` },
    async () => {
      const { followOne } = await import(pathToFileURL(C22_SCRIPT).href);
      const { ruling, row } = await ruleThenRewrite();
      const r = { ...ruling, id: "r-1" };
      const before = followOne(r, [{ ...ROW_V3 }], []);
      const l3Before = before.find((l) => l.n === 3);
      assert.equal(l3Before?.ok, false, "with no rewrite L3 must not hold, or the predicate is not one");
      const after = followOne(r, [{ ...row }], []);
      const l3After = after.find((l) => l.n === 3);
      assert.equal(l3After?.ok, true, JSON.stringify(l3After));
      assert.match(l3After.why, /from version 3 to 4/);
    });
});

/* ── (e) the panel, transformed from its real source ───────────────────── */

const HOOKS_STUB = "data:text/javascript;base64," + Buffer.from(`
  const H = () => globalThis.__rewriteTestHooks;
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
    globalThis.__rewriteTestHooks = hooks;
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

const SKILLS = "src/components/os/CompanySkillsPanel.jsx";

const OTHER_ROWS = [
  publicSkillRow({
    id: OTHER_SKILL_ID, slug: "untracked-skill", title: "An untracked skill",
    trigger: "Sometimes.", body: "Body.", status: "active",
  }),
  publicSkillRow({
    id: RETIRED_SKILL_ID, slug: "retired-skill", title: "A retired skill",
    trigger: "Never now.", body: "Old body.", status: "retired", version: 2,
  }),
];

/** A plane of three skills, where only the first is backed by the edge's own decision. */
function panelClient(skillCreate) {
  const edge = edgeBackedClient(ROW_V3);
  const calls = [];
  return {
    calls,
    edge,
    platform: "supabase",
    functions: {
      async invoke(name, data) {
        calls.push({ name, data: structuredClone(data) });
        if (data?.action === "skills") {
          return { data: { ok: true, skills: [publicSkillRow(edge.store.row), ...OTHER_ROWS], capped: false } };
        }
        if (data?.action === "skill_create" && skillCreate) return skillCreate(data);
        return edge.functions.invoke(name, data);
      },
    },
  };
}

function rowOf(tree, id) {
  const [row] = findAll(tree, (n) => n.props?.["data-skill-id"] === id);
  return row;
}

async function mountedWithEditorOpen(client) {
  const m = await mount(SKILLS, { client, workspaceId: "ws-1" });
  await m.runEffects();
  const [btn] = findAll(m.tree, (n) => n.props?.["data-rewrite-skill"] === SKILL_ID);
  btn.props.onClick();
  m.render();
  return m;
}

function field(tree, name) {
  const [el] = findAll(tree, (n) => n.props?.["data-rewrite-field"] === name);
  return el;
}

async function save(m) {
  const [btn] = findAll(m.tree, (n) => n.props?.["data-save-rewrite"] === SKILL_ID);
  assert.ok(btn, "the editor must offer Save");
  await btn.props.onClick();
  m.render();
}

describe("(e) the mounted panel", () => {
  it("a rewrite button appears only for an active skill with a tracked version — never as data-rule-skill", async () => {
    const client = panelClient();
    const m = await mount(SKILLS, { client, workspaceId: "ws-1" });
    await m.runEffects();
    const buttons = findAll(m.tree, (n) => n.props?.["data-rewrite-skill"]);
    assert.deepEqual(buttons.map((b) => b.props["data-rewrite-skill"]), [SKILL_ID]);
    assert.equal(textOf(buttons[0]), "Rewrite this skill");
    assert.ok(!("data-rule-skill" in buttons[0].props));
    // The ruling door is still exactly where it was.
    assert.deepEqual(
      findAll(m.tree, (n) => n.props?.["data-rule-skill"]).map((b) => b.props["data-rule-skill"]),
      [SKILL_ID, RETIRED_SKILL_ID],
    );
  });

  it("the editor shows the bytes as read", async () => {
    const m = await mountedWithEditorOpen(panelClient());
    assert.equal(field(m.tree, "title").props.value, ROW_V3.title);
    assert.equal(field(m.tree, "trigger").props.value, ROW_V3.trigger);
    assert.equal(field(m.tree, "body").props.value, ROW_V3.body);
  });

  it("Save on unchanged bytes — and on whitespace-only changes — sends nothing and shows the refusal", async () => {
    const client = panelClient();
    const m = await mountedWithEditorOpen(client);
    await save(m);
    assert.equal(client.calls.length, 1, "only the skills read");
    const [refusal] = findAll(m.tree, (n) => n.props?.["data-rewrite-refusal"] === "true");
    assert.match(textOf(refusal), /Nothing changed — the version would not rise/);

    field(m.tree, "body").props.onChange({ target: { value: `${ROW_V3.body}  \n` } });
    m.render();
    await save(m);
    assert.equal(client.calls.length, 1, "whitespace is not a change");
    assert.doesNotMatch(textOf(m.tree), /→/);
  });

  it("a changed body sends skill_create, the re-read shows v4, and the ruling button now opens at version 4", async () => {
    const client = panelClient();
    const m = await mountedWithEditorOpen(client);
    // Open the ruling panel on v3 first, to prove the rewrite does not leave it citing stale bytes.
    findAll(m.tree, (n) => n.props?.["data-rule-skill"] === SKILL_ID)[0].props.onClick();
    m.render();

    field(m.tree, "body").props.onChange({ target: { value: NEW_BODY } });
    m.render();
    await save(m);

    assert.deepEqual(client.calls.map((c) => c.data.action), ["skills", "skill_create", "skills"]);
    assert.deepEqual(client.calls[1].data, {
      action: "skill_create", workspace_id: "ws-1", slug: ROW_V3.slug,
      title: ROW_V3.title, trigger: ROW_V3.trigger, body: NEW_BODY,
    });
    const row = rowOf(m.tree, SKILL_ID);
    assert.match(textOf(row), /Version 3 → 4/);
    assert.match(textOf(row), /v4/);
    assert.match(textOf(row), /Name the failing test in the PR description\./, "the re-read bytes are drawn");
    assert.equal(findAll(m.tree, (n) => n.type?.name === "FounderRulingPanel").length, 0,
      "the ruling opened on v3 is closed, not silently re-pointed");

    const [rule] = findAll(m.tree, (n) => n.props?.["data-rule-skill"] === SKILL_ID);
    assert.equal(textOf(rule), "Rule on version 4");
    rule.props.onClick();
    m.render();
    const [panel] = findAll(m.tree, (n) => n.type?.name === "FounderRulingPanel");
    assert.equal(panel.props.skillId, SKILL_ID);
    assert.equal(panel.props.skillVersion, 4);
  });

  it("a failed save shows the handler's sentence and no new version — and the version it names is the re-read's", async () => {
    const client = panelClient(() => ({ data: { error: "Only the company's owner can change its skills." } }));
    const m = await mountedWithEditorOpen(client);
    field(m.tree, "body").props.onChange({ target: { value: NEW_BODY } });
    m.render();
    await save(m);
    assert.deepEqual(client.calls.map((c) => c.data.action), ["skills", "skill_create", "skills"]);
    const row = rowOf(m.tree, SKILL_ID);
    const [said] = findAll(row, (n) => n.props?.["data-rewrite-outcome"]);
    assert.equal(said.props["data-rewrite-outcome"], "failed");
    assert.match(textOf(said), /The plane refused the rewrite: Only the company's owner can change its skills\./);
    assert.match(textOf(said), /Read again: the plane now holds version 3\./);
    assert.doesNotMatch(textOf(row), /→|v4|version 4/);
    assert.match(textOf(row), /v3/);
  });

  it("a timeout AFTER the edge wrote v4: 'not known', never 'not saved / still 3', and the re-read draws v4 and rules on v4", async () => {
    const timeout = await realTimeoutError();
    let edgeRef = null;
    const client = panelClient(async (data) => {
      await edgeRef.functions.invoke("workspace", data);
      throw timeout;
    });
    edgeRef = client.edge;
    const m = await mountedWithEditorOpen(client);
    field(m.tree, "body").props.onChange({ target: { value: NEW_BODY } });
    m.render();
    await save(m);
    assert.equal(client.edge.store.row.version, 4, "the plane took the write");
    assert.deepEqual(client.calls.map((c) => c.data.action), ["skills", "skill_create", "skills"]);
    const row = rowOf(m.tree, SKILL_ID);
    const [said] = findAll(row, (n) => n.props?.["data-rewrite-outcome"]);
    assert.equal(said.props["data-rewrite-outcome"], "unverified");
    const text = textOf(said);
    assert.match(text, /Whether the rewrite was saved is not known\./);
    assert.match(text, /Read again: the plane now holds version 4\./);
    assert.doesNotMatch(text, /not saved|still 3|→/);
    const [rule] = findAll(m.tree, (n) => n.props?.["data-rule-skill"] === SKILL_ID);
    assert.equal(textOf(rule), "Rule on version 4");
    assert.match(textOf(row), /v4/);
  });

  it("an unchanged answer from a plane newer than the read names the plane's version, not the read's, and re-reads", async () => {
    const client = panelClient();
    const m = await mountedWithEditorOpen(client);
    // Another tab already wrote these bytes; this screen still shows v3.
    client.edge.store.row = { ...ROW_V3, body: NEW_BODY, version: 4 };
    field(m.tree, "body").props.onChange({ target: { value: NEW_BODY } });
    m.render();
    await save(m);
    assert.deepEqual(client.calls.map((c) => c.data.action), ["skills", "skill_create", "skills"]);
    const row = rowOf(m.tree, SKILL_ID);
    const [said] = findAll(row, (n) => n.props?.["data-rewrite-outcome"]);
    assert.equal(said.props["data-rewrite-outcome"], "unchanged");
    const text = textOf(said);
    assert.match(text, /the plane already holds this text at version 4, not the version 3 you read/);
    assert.doesNotMatch(text, /stayed at 3|still 3|→/);
    const [rule] = findAll(m.tree, (n) => n.props?.["data-rule-skill"] === SKILL_ID);
    assert.equal(textOf(rule), "Rule on version 4");
  });

  it("the arrow is the response's: a read of v3 against a plane at v5 shows 3 → 6, not 3 → 4", async () => {
    const client = panelClient();
    const m = await mountedWithEditorOpen(client);
    client.edge.store.row = { ...ROW_V3, body: "Another tab wrote this.", version: 5 };
    field(m.tree, "body").props.onChange({ target: { value: NEW_BODY } });
    m.render();
    await save(m);
    const row = rowOf(m.tree, SKILL_ID);
    assert.match(textOf(row), /Version 3 → 6\./);
    assert.doesNotMatch(textOf(row), /3 → 4/);
    const [rule] = findAll(m.tree, (n) => n.props?.["data-rule-skill"] === SKILL_ID);
    assert.equal(textOf(rule), "Rule on version 6");
  });

  it("when the re-read itself fails, the sentence says the version now is unknown rather than naming one", async () => {
    let reads = 0;
    const inner = panelClient(() => ({ data: { error: "Only the company's owner can change its skills." } }));
    const client = {
      ...inner,
      functions: {
        async invoke(name, data) {
          if (data?.action === "skills" && ++reads > 1) throw new Error("the plane did not answer the read");
          return inner.functions.invoke(name, data);
        },
      },
    };
    const m = await mountedWithEditorOpen(client);
    field(m.tree, "body").props.onChange({ target: { value: NEW_BODY } });
    m.render();
    await save(m);
    const [said] = findAll(m.tree, (n) => n.props?.["data-rewrite-outcome"]);
    assert.equal(said.props["data-rewrite-outcome"], "failed");
    assert.match(textOf(said), /could not be read again, so the version the plane holds now is unknown/);
    assert.doesNotMatch(textOf(said), /version 3|still 3/);
  });

  it("an ok save with no rise on record says so, and names no new version", async () => {
    const client = panelClient(() => ({
      data: { ok: true, created: false, skill: publicSkillRow({ ...ROW_V3, body: NEW_BODY, version: undefined }) },
    }));
    const m = await mountedWithEditorOpen(client);
    field(m.tree, "body").props.onChange({ target: { value: NEW_BODY } });
    m.render();
    await save(m);
    const [said] = findAll(m.tree, (n) => n.props?.["data-rewrite-outcome"]);
    assert.equal(said.props["data-rewrite-outcome"], "unverified");
    assert.match(textOf(said), /No new version is on record/);
    assert.doesNotMatch(textOf(m.tree), /→/);
  });
});
