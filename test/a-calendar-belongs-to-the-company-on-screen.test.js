/**
 * A CALENDAR BELONGS TO THE COMPANY ON SCREEN (audit F255).
 *
 * `load()` in `OS.runtime.jsx` was hardened against a company switch (see
 * spa-a-snapshot-belongs-to-the-company-that-asked-for-it). Social was not:
 * `switchWorkspace` never cleared `socialPosts` / `socialAccounts` /
 * `socialSlots`, and `loadSocial` had no company guard. So after a switch
 * from A to B:
 *
 *   1. if B's calendar read failed, the error banner sat over A's posts and
 *      A's connected accounts, under B's header, with reschedule and
 *      disconnect controls;
 *   2. if A's read was still in flight and landed after B's, A's posts
 *      replaced B's calendar with no error at all.
 *
 * The registered-repository list had the same shape (`refreshRegisteredRepos`)
 * and is held to the same rule here.
 *
 * This file executes the REAL `loadSocial`, `refreshRegisteredRepos` and
 * `switchWorkspace` source sliced off disk, against stubs for the component's
 * state — there is no React harness for OS.runtime.jsx.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const runtime = () => readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");

/** `const <name> = useCallback(<fn>, [deps])` → `<fn>`, paren-balanced. */
function callbackSource(src, name) {
  const marker = `const ${name} = useCallback(`;
  const at = src.indexOf(marker);
  assert.ok(at > -1, `HARNESS: \`${marker}\` not found — has ${name} been renamed?`);
  let i = at + marker.length - 1;
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const inner = src.slice(at + marker.length, i);
  const depsAt = inner.lastIndexOf("[");
  return inner.slice(0, inner.lastIndexOf(",", depsAt)).trim();
}

function switchSource(src) {
  const marker = "const switchWorkspace = ";
  const at = src.indexOf(marker);
  assert.ok(at > -1, "HARNESS: switchWorkspace not found");
  return src.slice(at + marker.length, src.indexOf("\n  };", at) + 4);
}

const rows = (ws) => ({
  posts: [{ id: `${ws}-post`, workspace_id: ws }],
  accounts: [{ id: `${ws}-account`, workspace_id: ws }],
  slots: [{ id: `${ws}-slot`, workspace_id: ws }],
});

/** The component's state and the sliced functions, wired together. */
function harness(plans) {
  const src = runtime();
  const state = {
    socialPosts: [], socialAccounts: [], socialSlots: [], socialErr: "",
    registeredRepos: null, workspaceId: "",
  };
  const set = (k) => (v) => { state[k] = typeof v === "function" ? v(state[k]) : v; };
  const workspaceIdRef = { current: "" };
  const reads = (ws, what) => {
    const plan = plans[ws];
    return plan.then((p) => (p.fail ? { error: p.fail } : { [what]: rows(ws)[what] }));
  };
  const scope = {
    client: {},
    workspaceIdRef,
    listSocialPosts: (_c, ws) => reads(ws, "posts"),
    listSocialAccounts: (_c, ws) => reads(ws, "accounts"),
    listSocialSlots: (_c, ws) => reads(ws, "slots"),
    readRegisteredRepos: (_c, ws) => plans[ws].then((p) => (p.fail ? null : [{ full_name: `${ws}/repo` }])),
    setSocialPosts: set("socialPosts"),
    setSocialAccounts: set("socialAccounts"),
    setSocialSlots: set("socialSlots"),
    setSocialErr: set("socialErr"),
    setRegisteredRepos: set("registeredRepos"),
  };
  /* One instance per render: `workspaceId` is what the callback closed over. */
  const bind = (name, workspaceId) => new Function(
    ...Object.keys(scope), "workspaceId", `return (${callbackSource(src, name)});`,
  )(...Object.values(scope), workspaceId);
  const switchScope = {
    ...scope,
    workspaces: [{ id: "ws-A" }, { id: "ws-B" }],
    setWsId: () => {},
    setWorkspaceId: set("workspaceId"),
    setSnapshot: () => {},
    setSelectedMissionId: () => {},
    setOfficeAgent: () => {},
    load: async () => {},
  };
  const switchWorkspace = new Function(
    ...Object.keys(switchScope), `return (${switchSource(src)});`,
  )(...Object.values(switchScope));
  return { state, workspaceIdRef, bind, switchWorkspace };
}

const ids = (list) => (list || []).map((r) => r.id);

describe("Social after a company switch shows only the company on screen", () => {
  it("company B's failed read does not leave company A's calendar and accounts under B's header", async () => {
    const h = harness({ "ws-A": Promise.resolve({}), "ws-B": Promise.resolve({ fail: "read failed" }) });
    h.workspaceIdRef.current = "ws-A";
    await h.bind("loadSocial", "ws-A")();
    assert.deepEqual(ids(h.state.socialPosts), ["ws-A-post"], "HARNESS: A never loaded");
    await h.switchWorkspace("ws-B");
    await h.bind("loadSocial", "ws-B")();
    assert.equal(h.state.socialErr, "read failed");
    const shown = [...ids(h.state.socialPosts), ...ids(h.state.socialAccounts), ...ids(h.state.socialSlots)];
    assert.deepEqual(shown, [], `company B's Social view renders company A's rows: ${JSON.stringify(shown)}`);
  });

  it("company A's slow read landing after B's does not overwrite B's calendar", async () => {
    let releaseA;
    const aPlan = new Promise((r) => { releaseA = () => r({}); });
    const h = harness({ "ws-A": aPlan, "ws-B": Promise.resolve({}) });
    h.workspaceIdRef.current = "ws-A";
    const slowA = h.bind("loadSocial", "ws-A")();
    await h.switchWorkspace("ws-B");
    await h.bind("loadSocial", "ws-B")();
    releaseA();
    await slowA;
    assert.deepEqual(ids(h.state.socialPosts), ["ws-B-post"],
      `company B's calendar shows ${JSON.stringify(h.state.socialPosts)}`);
    assert.deepEqual(ids(h.state.socialAccounts), ["ws-B-account"]);
  });

  it("company A's slow repository list landing after the switch does not become B's", async () => {
    let releaseA;
    const aPlan = new Promise((r) => { releaseA = () => r({}); });
    const h = harness({ "ws-A": aPlan, "ws-B": Promise.resolve({}) });
    h.workspaceIdRef.current = "ws-A";
    const slowA = h.bind("refreshRegisteredRepos", "ws-A")();
    await h.switchWorkspace("ws-B");
    assert.equal(h.state.registeredRepos, null, "the switch did not forget A's repository list");
    await h.bind("refreshRegisteredRepos", "ws-B")();
    releaseA();
    await slowA;
    assert.deepEqual(h.state.registeredRepos, [{ full_name: "ws-B/repo" }]);
  });

  it("CONTROL: within one company a failed refresh keeps that company's own rows and says it failed", async () => {
    let second = false;
    const plans = { "ws-A": Promise.resolve({}) };
    const h = harness(new Proxy(plans, {
      get: (t, k) => (k === "ws-A" && second ? Promise.resolve({ fail: "blip" }) : t[k]),
    }));
    h.workspaceIdRef.current = "ws-A";
    const loadA = h.bind("loadSocial", "ws-A");
    await loadA();
    second = true;
    await loadA();
    assert.equal(h.state.socialErr, "blip");
    assert.deepEqual(ids(h.state.socialPosts), ["ws-A-post"]);
  });
});
