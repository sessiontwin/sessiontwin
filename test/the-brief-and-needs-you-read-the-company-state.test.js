/**
 * THE BRIEF AND NEEDS YOU READ THE COMPANY STATE.
 *
 * Company OS stage 3 (docs/loop/COMPANY-OS-PLAN.md): the Daily Brief and Needs
 * You take the company from ONE read, `company_state`, instead of stitching it.
 * `company_state` answers with the verbatim `os` body plus a `company` object,
 * so the page's load path is unchanged and only the Brief's Mac health may come
 * from the same answer.
 *
 * WHAT THIS PROVES:
 *   1. `fetchOSSnapshot` asks for `company_state` first and hands its body back
 *      unchanged.
 *   2. On the three ways a plane says it has no such action — the Supabase
 *      handler's 400 `unknown action: company_state`, Base44's 400
 *      `unknown action`, the dev client's thrown `unsupported workspace
 *      action` — it asks `os` exactly once and returns that body. The dev arm
 *      runs the REAL dev client, not a copy of its sentence.
 *   3. A 403, a 500, a network failure, or a 400 that says something else is
 *      NOT retried as `os`: the same message is rethrown, so a refused read
 *      stays refused instead of turning into a screen.
 *   4. DailyBriefView and DecisionsView, rendered through React from a
 *      company_state-shaped snapshot and from the equivalent os-shaped snapshot
 *      plus the hook's health, produce byte-identical markup. The `health` and
 *      `judgment` props are evaluated from the expressions written in
 *      src/pages/OS.runtime.jsx, not from a copy kept here.
 *   5. When `company.machines.state` is "unknown" (the composer could not read
 *      connection_health), the Brief falls back to the hook's health.
 *
 * WHAT IT DOES NOT PROVE: the page in a browser (the load effect does not run
 * under renderToStaticMarkup), or any deployed plane — no plane serves
 * `company_state` from this branch.
 */
import { test, mock, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const imp = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

const osApi = await imp("src/lib/os-api.js");
const { fetchOSSnapshot } = osApi;
const { invoke } = await imp("src/lib/api.js");
const { readHealthOutcome } = await imp("src/lib/use-workspace-health.js");
const { createDevClient, DEV_WS_ID } = await imp("src/lib/dev-client.js");

const WS = "ws-a";
const OS_BODY = Object.freeze({
  ok: true,
  workspace_id: WS,
  workspace: { id: WS, name: "Acme" },
  brief: { schema: "os.brief", items: [] },
  judgment: { items: [] },
  data_limits: { missions_truncated: false },
});
const COMPANY_BODY = Object.freeze({
  ...OS_BODY,
  company: { schema: "company_state.v1", workspace_id: WS, machines: { state: "unknown", reason: "connection_health_unreadable" } },
});

/**
 * A client whose `workspace` answers come from `answer(body)`. An answer
 * `{ status, body }` with status >= 300 is thrown the way
 * src/lib/supabase-os-client.js throws it (Error + response {data, status});
 * `{ axios: true, status, body }` the way the Base44 SDK's axios does
 * (message "Request failed…", the server's words only in response.data);
 * an Error is thrown as is (a network failure).
 */
function clientAnswering(answer) {
  const calls = [];
  return {
    calls,
    functions: {
      async invoke(name, body) {
        calls.push({ name, ...body });
        const a = answer(body);
        if (a instanceof Error) throw a;
        if (a && a.status >= 300) {
          const err = new Error(
            a.axios ? `Request failed with status code ${a.status}` : (a.body?.error || `Supabase ${name} failed (${a.status})`),
          );
          err.response = { data: a.body, status: a.status };
          throw err;
        }
        return { data: a };
      },
    },
  };
}

/** The message the old `os` read would have thrown for the same answer. */
async function messageOf(answer) {
  try {
    await invoke(clientAnswering(() => answer), "workspace", { action: "os", workspace_id: WS });
  } catch (e) {
    return e.message;
  }
  throw new Error("HARNESS: that answer did not throw");
}

describe("fetchOSSnapshot asks for the company in one read", () => {
  test("it exports the action name it sends", () => {
    assert.equal(osApi.COMPANY_STATE_ACTION, "company_state");
  });

  test("company_state is asked first, and its body comes back unchanged", async () => {
    const c = clientAnswering((b) => (b.action === "company_state" ? COMPANY_BODY : OS_BODY));
    const got = await fetchOSSnapshot(c, WS, 48);
    assert.equal(got, COMPANY_BODY, "the very object the plane answered, not a copy or a merge");
    assert.deepEqual(c.calls, [
      { name: "workspace", action: "company_state", workspace_id: WS, window_hours: 48 },
    ]);
  });

  const UNKNOWN_SHAPES = [
    ["Supabase workspace/index.ts 400", { status: 400, body: { error: "unknown action: company_state" } }],
    ["Base44 entry.js 400 through axios", { axios: true, status: 400, body: { error: "unknown action" } }],
    ["Base44 entry.js 400 with the server's words as the message", { status: 400, body: { error: "unknown action" } }],
  ];
  for (const [label, refusal] of UNKNOWN_SHAPES) {
    test(`unknown action (${label}) → exactly one os call, and its body`, async () => {
      const c = clientAnswering((b) => (b.action === "company_state" ? refusal : OS_BODY));
      const got = await fetchOSSnapshot(c, WS);
      assert.equal(got, OS_BODY);
      assert.deepEqual(c.calls.map((x) => x.action), ["company_state", "os"]);
      assert.deepEqual(c.calls[1], { name: "workspace", action: "os", workspace_id: WS, window_hours: 24 });
    });
  }

  test("unknown action from the REAL dev client → exactly one os call, and the dev os body", async () => {
    const dev = createDevClient();
    const actions = [];
    const real = dev.functions.invoke;
    dev.functions.invoke = (name, body) => { actions.push(body?.action); return real(name, body); };
    const got = await fetchOSSnapshot(dev, DEV_WS_ID);
    assert.deepEqual(actions, ["company_state", "os"]);
    assert.ok(got && typeof got === "object" && "judgment" in got && "brief" in got,
      "the dev client's os body, with the fields the Brief and Needs You read");
  });

  const REFUSALS = [
    ["403", { status: 403, body: { error: "forbidden: not a member of this workspace" } }],
    ["500", { status: 500, body: { error: "internal error" } }],
    ["500 with no body", { status: 500, body: null }],
    ["400 that names another problem", { status: 400, body: { error: "workspace_id required" } }],
    ["403 whose body happens to say unknown action", { status: 403, body: { error: "unknown action: company_state" } }],
    ["network failure", new TypeError("fetch failed")],
  ];
  for (const [label, refusal] of REFUSALS) {
    test(`${label} from company_state is rethrown with the same message, never retried as os`, async () => {
      const c = clientAnswering((b) => (b.action === "company_state" ? refusal : OS_BODY));
      const expected = await messageOf(refusal);
      await assert.rejects(fetchOSSnapshot(c, WS), (e) => {
        assert.equal(e.message, expected);
        return true;
      });
      assert.deepEqual(c.calls.map((x) => x.action), ["company_state"], "no second read under another name");
    });
  }
});

/* ── rendering ────────────────────────────────────────────────────────────── */

const dataUrlCache = new Map();

/** A .jsx file as an importable module (same technique as
 *  test/a-failed-read-is-not-a-measured-zero.test.js). */
async function jsxDataUrl(file) {
  if (dataUrlCache.has(file)) return dataUrlCache.get(file);
  const { transformWithOxc } = await import(pathToFileURL(require.resolve("vite")).href);
  const out = await transformWithOxc(readFileSync(file, "utf8"), "View.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  const specs = [...out.code.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  const resolved = new Map();
  for (const spec of specs) {
    if (resolved.has(spec)) continue;
    if (!spec.startsWith(".")) {
      resolved.set(spec, pathToFileURL(require.resolve(spec)).href);
      continue;
    }
    const abs = join(dir, spec);
    resolved.set(spec, abs.endsWith(".jsx") ? await jsxDataUrl(abs) : pathToFileURL(abs).href);
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => `from "${resolved.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  dataUrlCache.set(file, url);
  return url;
}

async function render(rel, props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = await import(await jsxDataUrl(join(ROOT, rel)));
  return renderToStaticMarkup(createElement(mod.default, props));
}

/**
 * The expression the page passes as `<Component … prop={HERE}>`, read out of
 * src/pages/OS.runtime.jsx by brace matching, and compiled into a function of
 * the page's own names. So this suite grades the page's wiring, not a copy.
 */
const PAGE = readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");
function pageProp(component, prop) {
  const at = PAGE.indexOf(`<${component}\n`);
  assert.ok(at > -1, `HARNESS: <${component} not found in OS.runtime.jsx`);
  const end = PAGE.indexOf("/>", PAGE.indexOf(`${prop}={`, at));
  const start = PAGE.indexOf(`${prop}={`, at);
  assert.ok(start > -1 && start < end, `HARNESS: ${prop}= not found on <${component}>`);
  let i = start + prop.length + 2;
  let depth = 1;
  const from = i;
  for (; i < PAGE.length && depth > 0; i++) {
    if (PAGE[i] === "{") depth++;
    else if (PAGE[i] === "}") depth--;
  }
  const expr = PAGE.slice(from, i - 1);
  // eslint-disable-next-line no-new-func
  return { expr, fn: new Function("snapshot", "connectionHealth", `return (${expr});`) };
}

const BRIEF_HEALTH = pageProp("DailyBriefView", "health");
const NEEDS_YOU_JUDGMENT = pageProp("DecisionsView", "judgment");

const noop = () => {};
function briefProps(snapshot, connectionHealth) {
  return {
    brief: { ...snapshot.brief, mission_cards: snapshot.brief?.mission_cards || snapshot.mission_cards },
    founderName: "Dana",
    health: BRIEF_HEALTH.fn(snapshot, connectionHealth),
    team: snapshot.team,
    dataLimits: snapshot.data_limits,
    onOpenConnections: noop, onConnectMac: noop, approving: null, onApprove: noop,
    onOpenHref: noop, onOpenDecisions: noop, onOpenOverview: noop, onOpenObjectives: noop,
    onAskElena: noop, onChatEmployee: noop,
    priorities: snapshot.brief?.priorities_used || [],
    priorityOptions: ["revenue", "growth"],
    onSavePriorities: undefined,
    savingPriorities: false,
  };
}
function decisionsProps(snapshot) {
  return {
    judgment: NEEDS_YOU_JUDGMENT.fn(snapshot, null),
    team: snapshot.team,
    approving: null, onApprove: noop, onClarifyObjective: noop, onReview: noop,
    onAskElena: noop, onChatEmployee: noop, onOpenCustomers: noop, onOpenConnections: noop,
  };
}

describe("the Brief and Needs You render the same company from company_state", () => {
  let osSnapshot;
  let health;
  let otherHealth;
  before(async () => {
    /* Every clock-reading line renders the same instant in both arms. */
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-12T08:00:00Z") });
    /* A seeded plane: the dev client's os body and its connection_health, read
     * the way the page and useWorkspaceHealth read them. */
    const dev = createDevClient();
    osSnapshot = await invoke(dev, "workspace", { action: "os", workspace_id: DEV_WS_ID, window_hours: 24 });
    health = readHealthOutcome(await invoke(dev, "workspace", { action: "connection_health", workspace_id: DEV_WS_ID })).health;
    assert.ok(health, "HARNESS: the dev plane answered no connection_health");
    otherHealth = { ok: true, workspace: { id: DEV_WS_ID, cli_linked: false } };
  });
  after(() => mock.timers.reset());

  const companySnapshot = (machines) => ({
    ...osSnapshot,
    company: { schema: "company_state.v1", workspace_id: DEV_WS_ID, machines },
  });

  test("HARNESS: the seeded Needs You is not empty, and the Brief's health is visible in its markup", async () => {
    assert.ok((osSnapshot.judgment?.items || []).length > 0, "a decision is waiting on the seeded plane");
    const withHealth = await render("src/components/os/views/DailyBriefView.jsx", briefProps(osSnapshot, health));
    const withOther = await render("src/components/os/views/DailyBriefView.jsx", briefProps(osSnapshot, otherHealth));
    assert.notEqual(withHealth, withOther, "two different healths must render differently, or equality below proves nothing");
  });

  test("the page reads the Brief's health from company.machines only when the machines were read", () => {
    assert.match(BRIEF_HEALTH.expr, /company\?\.machines\?\.state === "ok"/);
    assert.equal(NEEDS_YOU_JUDGMENT.expr, "snapshot.judgment || snapshot.brief?.judgment");
  });

  test("DailyBriefView: company_state snapshot ≡ os snapshot + hook health, byte for byte", async () => {
    const machines = { state: "ok", connection_health: health };
    const fromOs = await render("src/components/os/views/DailyBriefView.jsx", briefProps(osSnapshot, health));
    const fromCompany = await render("src/components/os/views/DailyBriefView.jsx", briefProps(companySnapshot(machines), health));
    assert.equal(fromCompany, fromOs);
    /* The company's health is the one used: the hook not having answered yet
     * (null) or holding an older answer changes nothing on screen. */
    for (const hook of [null, otherHealth]) {
      const r = await render("src/components/os/views/DailyBriefView.jsx", briefProps(companySnapshot(machines), hook));
      assert.equal(r, fromOs);
    }
  });

  test("DecisionsView: company_state snapshot ≡ os snapshot, byte for byte", async () => {
    const fromOs = await render("src/components/os/views/DecisionsView.jsx", decisionsProps(osSnapshot));
    const fromCompany = await render("src/components/os/views/DecisionsView.jsx",
      decisionsProps(companySnapshot({ state: "ok", connection_health: health })));
    assert.equal(fromCompany, fromOs);
    assert.ok(fromOs.length > 0);
  });

  test("machines unknown → the Brief falls back to the hook's health", async () => {
    const unknown = companySnapshot({ state: "unknown", reason: "connection_health_unreadable" });
    for (const hook of [health, otherHealth, null]) {
      const fromOs = await render("src/components/os/views/DailyBriefView.jsx", briefProps(osSnapshot, hook));
      const fromCompany = await render("src/components/os/views/DailyBriefView.jsx", briefProps(unknown, hook));
      assert.equal(fromCompany, fromOs);
    }
    /* A snapshot with no company at all (the os fallback) is the same rule. */
    const fallback = await render("src/components/os/views/DailyBriefView.jsx", briefProps(osSnapshot, otherHealth));
    assert.equal(
      await render("src/components/os/views/DailyBriefView.jsx", briefProps({ ...osSnapshot }, otherHealth)),
      fallback,
    );
  });
});
