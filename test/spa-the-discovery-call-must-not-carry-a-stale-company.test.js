/**
 * The call that asks "which companies does this token have?" must not be
 * scoped to a company.
 *
 * `createSupabaseOsClient` attaches the STORED workspace id to every outgoing
 * body. That is right for every action but one. `workspace` + `action: "list"`
 * is DISCOVERY, and injecting the stored id into it lets a stale id poison the
 * exact request that would have replaced it.
 *
 * `OS.runtime.jsx`'s bootstrap already heals a bad saved id —
 *
 *     const id = saved && list.some((w) => w.id === saved) ? saved : list[0].id;
 *
 * — and that line is unreachable when `list` is itself refused. Measured
 * 2026-09-06 against the live handler with a real founder token:
 *
 *     {action:"list"}                            -> 200  workspaces:[SessionTwin]
 *     {action:"list", workspace_id:"ws-brightwell"} -> 403  workspace_id does not match token
 *
 * `ws-brightwell` is a dev fixture from `src/lib/dev-state.js`. One visit to the
 * local preview leaves it in localStorage, and every later real session on that
 * browser opens on "Could not open. workspace_id does not match token" with a
 * Retry that repeats the identical refusal for ever.
 */
import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

const store = new Map();
const realFetch = globalThis.fetch;
const realLs = globalThis.localStorage;
let sent = [];

before(() => {
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
});
after(() => {
  globalThis.fetch = realFetch;
  if (realLs === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = realLs;
});

beforeEach(() => {
  store.clear();
  sent = [];
  store.set("stwin_supabase_api_base", "http://edge.test/functions/v1");
  store.set("stwin_supabase_bearer", "stsa_test");
  store.set("stwin_session_email", "founder@local.dev");
  /* The stale dev fixture, exactly as a real browser carried it. */
  store.set("stwin_workspace_id", "ws-brightwell");
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, workspaces: [] }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  };
});

const newClient = async () => {
  const mod = await import("../src/lib/supabase-os-client.js");
  return mod.createSupabaseOsClient();
};

describe("a stale company id must not reach the call that would replace it", () => {
  it("THE DEFECT: workspace/list is sent WITHOUT a workspace_id", async () => {
    const client = await newClient();
    await client.functions.invoke("workspace", { action: "list" });
    assert.equal(sent.length, 1);
    assert.equal(
      sent[0].body.workspace_id, undefined,
      "the discovery call carried the stored company id, so a stale one is refused "
      + "403 and bootstrap's `list.some(...) ? saved : list[0].id` fallback never runs",
    );
    assert.equal(sent[0].body.action, "list");
  });

  it("every OTHER workspace action still carries it — the scope is not dropped", async () => {
    /* Rule 11: what makes this stop being a check. If the fix had removed the
     * id from every call, the guard above would pass while the product sent
     * unscoped requests the server must refuse. */
    const client = await newClient();
    for (const action of ["os", "brief", "hire_agent", "advance"]) {
      sent = [];
      await client.functions.invoke("workspace", { action });
      assert.equal(sent[0].body.workspace_id, "ws-brightwell", `${action} lost its company scope`);
    }
  });

  it("other functions are untouched", async () => {
    const client = await newClient();
    await client.functions.invoke("report", { action: "list" });
    assert.equal(
      sent[0].body.workspace_id, "ws-brightwell",
      "only workspace/list is discovery; report/list is a scoped read",
    );
  });

  it("an explicit workspace_id always wins over the stored one", async () => {
    const client = await newClient();
    await client.functions.invoke("workspace", { action: "os", workspace_id: "ws-explicit" });
    assert.equal(sent[0].body.workspace_id, "ws-explicit");
  });

  it("with nothing stored, list is still unscoped and os carries nothing to send", async () => {
    store.delete("stwin_workspace_id");
    const client = await newClient();
    await client.functions.invoke("workspace", { action: "list" });
    assert.equal(sent[0].body.workspace_id, undefined);
  });
});
