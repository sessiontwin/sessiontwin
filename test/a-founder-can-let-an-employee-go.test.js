/**
 * A FOUNDER CAN LET AN EMPLOYEE GO — FROM THE SCREEN, NOT ONLY FROM THE PLANE.
 *
 * The plane has had `retire_agent`, `restore_agent` and `archive_environment`
 * since 2026-09-28 (`supabase/functions/workspace/index.ts`), owner-only and
 * soft. The SPA never called any of them. So a free-plan founder who hired the
 * wrong employee met "Free plan: 1 employee" on their second hire and had exactly
 * one way out: pay. Retiring was a service-role write nobody could reach, and
 * the refusal did not even say it existed. That is a first-hour dead end, and
 * the server half of the fix was already shipped.
 *
 * This file holds the four pieces of the door:
 *   1. `os-api.js` sends `retire_agent` / `restore_agent` / `archive_environment`
 *      with the ids the plane reads, and hands back the plane's own sentences —
 *      `note` on success, `error` on a refusal — never a paraphrase.
 *   2. `fetchViewerIsOwner` answers true / false / null (§38: a read that
 *      failed is Unknown, never "you are not the owner"), and the employee
 *      card's own effect runs it, so the control is offered on the real page
 *      where nothing passes the answer in.
 *   3. EmployeeDetailView draws a confirmed "Retire employee" control for the
 *      owner on the Supabase plane, and for nobody else; the confirm step names
 *      the employee, and the finished step prints the handler's own note. The
 *      control and its owner read live in RetireEmployeeControl.jsx, because
 *      the card's own suites drive its ONE effect (the mission poll) by hand.
 *   4. The folded older-machine rows in Setup carry an "Archive" action; the
 *      rows in view do not.
 * And the cap's own sentence names the way out it used to hide.
 *
 * RUN, not read: the views are compiled with vite's transformWithOxc and drawn
 * through react-dom/server, the way test/a-stateless-roster-card-is-not-offline
 * draws them. Each "not for X" case has a CONTROL beside it that draws the same
 * view with the control present, so a green cannot be a render that prints
 * nothing at all.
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
const VIEWS = join(ROOT, "src/components/os/views");
const OS_API = pathToFileURL(join(ROOT, "src/lib/os-api.js")).href;
const AGENT_RETIRE = pathToFileURL(join(ROOT, "supabase/functions/_shared/agent-retire.ts")).href;

const RIVE_STUB = "data:text/javascript;base64," + Buffer.from(
  "export class Rive {} export const Alignment = {}; export const Fit = {}; export class Layout {}",
).toString("base64");

/** Compile a .jsx file (and its relative .jsx imports) to a data: URL. */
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

const modules = new Map();
async function view(name) {
  if (!modules.has(name)) modules.set(name, await import(await compile(join(VIEWS, `${name}.jsx`))));
  return modules.get(name);
}

async function draw(name, props, exportName = "default") {
  const mod = await view(name);
  assert.equal(typeof mod[exportName], "function", `${name}.jsx exports no ${exportName}`);
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(mod[exportName], props));
}

/** The words a reader sees: tags dropped. */
function visible(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

/** A stub plane client: records every call, answers with `answer(name, body)`. */
function stubClient(answer, { platform = "supabase", email = "owner@example.com" } = {}) {
  const sent = [];
  return {
    platform,
    sent,
    auth: { me: async () => (email == null ? Promise.reject(new Error("signed out")) : { email }) },
    functions: {
      invoke: async (fn, body) => {
        sent.push({ fn, body });
        return answer(fn, body);
      },
    },
  };
}

/** What `invoke` sees when the Edge answers non-2xx: an error carrying the body. */
function refusedWith(data) {
  return Object.assign(new Error("Edge Function returned a non-2xx status code"), { response: { data } });
}

const WS = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const ENV = "33333333-3333-4333-8333-333333333333";
const RETIRE_NOTE = "retired, not deleted — the row, its missions, chat and grants stay on the record;"
  + " restore_agent brings them back";

describe("os-api: the three doors are called by their own names", () => {
  it("retireAgent sends retire_agent with the workspace and the agent id, and returns the handler's note verbatim", async () => {
    const api = await import(OS_API);
    assert.equal(typeof api.retireAgent, "function", "os-api exposes no retireAgent");
    const client = stubClient(() => ({ data: { ok: true, retired: true, agent: { id: AGENT }, note: RETIRE_NOTE } }));
    const res = await api.retireAgent(client, WS, AGENT);
    assert.deepEqual(client.sent, [{ fn: "workspace", body: { action: "retire_agent", workspace_id: WS, agent_id: AGENT } }]);
    assert.equal(res.ok, true);
    assert.equal(res.retired, true);
    assert.equal(res.note, RETIRE_NOTE);
  });

  it("an already-retired answer is ok with retired:false and the plane's own note", async () => {
    const api = await import(OS_API);
    const note = "already retired — the row stays on the record, off the team";
    const client = stubClient(() => ({ ok: true, retired: false, already_retired: true, note }));
    const res = await api.retireAgent(client, WS, AGENT);
    assert.equal(res.ok, true);
    assert.equal(res.retired, false);
    assert.equal(res.note, note);
  });

  it("a refusal comes back as the plane's sentence and reason, not a thrown error and not a paraphrase", async () => {
    const api = await import(OS_API);
    const error = "this employee is still being created — retire it once the hire has finished or failed";
    const client = stubClient(() => { throw refusedWith({ error, reason: "agent_still_provisioning" }); });
    const res = await api.retireAgent(client, WS, AGENT);
    assert.equal(res.ok, false);
    assert.equal(res.error, error);
    assert.equal(res.reason, "agent_still_provisioning");
  });

  it("a refusal with no body still says something, and says it is the plane's silence", async () => {
    const api = await import(OS_API);
    const client = stubClient(() => { throw new Error("network down"); });
    const res = await api.retireAgent(client, WS, AGENT);
    assert.equal(res.ok, false);
    assert.match(res.error, /network down/);
  });

  it("restoreAgent sends restore_agent; the free plan's 402 comes back as its own sentence", async () => {
    const api = await import(OS_API);
    assert.equal(typeof api.restoreAgent, "function", "os-api exposes no restoreAgent");
    const { FREE_AGENT_CAP_SENTENCE } = await import(AGENT_RETIRE);
    const ok = stubClient(() => ({ ok: true, restored: true, note: "back on the team — the same row, with every mission, chat and grant it had" }));
    const back = await api.restoreAgent(ok, WS, AGENT);
    assert.deepEqual(ok.sent, [{ fn: "workspace", body: { action: "restore_agent", workspace_id: WS, agent_id: AGENT } }]);
    assert.equal(back.ok, true);
    assert.equal(back.restored, true);
    assert.match(back.note, /^back on the team/);

    const capped = stubClient(() => { throw refusedWith({ error: FREE_AGENT_CAP_SENTENCE, reason: "free_agent_cap" }); });
    const refused = await api.restoreAgent(capped, WS, AGENT);
    assert.equal(refused.ok, false);
    assert.equal(refused.error, FREE_AGENT_CAP_SENTENCE);
    assert.equal(refused.reason, "free_agent_cap");
  });

  it("archiveEnvironment sends archive_environment with the machine id, and returns the plane's note", async () => {
    const api = await import(OS_API);
    assert.equal(typeof api.archiveEnvironment, "function", "os-api exposes no archiveEnvironment");
    const note = "archived, not deleted — off the machines list; restore_environment brings it back";
    const client = stubClient(() => ({ ok: true, archived: true, note }));
    const res = await api.archiveEnvironment(client, WS, ENV);
    assert.deepEqual(client.sent, [{ fn: "workspace", body: { action: "archive_environment", workspace_id: WS, environment_id: ENV } }]);
    assert.equal(res.ok, true);
    assert.equal(res.archived, true);
    assert.equal(res.note, note);
  });
});

describe("fetchViewerIsOwner: true, false, or Unknown — never a guess", () => {
  const owned = (fn, body) => (body.action === "get"
    ? { workspace: { id: WS, owner_email: "Owner@Example.com" } }
    : { error: `unexpected ${body.action}` });

  it("the owner is true (case-insensitive, the plane's own rule)", async () => {
    const api = await import(OS_API);
    assert.equal(typeof api.fetchViewerIsOwner, "function", "os-api exposes no fetchViewerIsOwner");
    assert.equal(await api.fetchViewerIsOwner(stubClient(owned), WS), true);
  });

  it("a member is false", async () => {
    const api = await import(OS_API);
    assert.equal(await api.fetchViewerIsOwner(stubClient(owned, { email: "member@example.com" }), WS), false);
  });

  it("a failed read, a company with no owner, or no sign-in is null — not false", async () => {
    const api = await import(OS_API);
    const failing = stubClient(() => { throw refusedWith({ error: "workspace read failed" }); });
    assert.equal(await api.fetchViewerIsOwner(failing, WS), null);
    const ownerless = stubClient(() => ({ workspace: { id: WS } }));
    assert.equal(await api.fetchViewerIsOwner(ownerless, WS), null);
    assert.equal(await api.fetchViewerIsOwner(stubClient(owned, { email: null }), WS), null);
    assert.equal(await api.fetchViewerIsOwner(null, WS), null);
  });
});

const CARD = {
  id: AGENT,
  agent_id: AGENT,
  name: "Dana",
  role: "Engineer",
  department_id: "engineering",
  run_state: "working",
  executor_uri: "cli://claude-code",
};

function cardProps(extra) {
  return { agent: CARD, workspaceId: WS, onBack: () => {}, ...extra };
}

describe("the employee card offers Retire to the owner, and to nobody else", () => {
  it("the owner on the Supabase plane sees a Retire employee control", async () => {
    const text = visible(await draw("EmployeeDetailView", cardProps({ client: stubClient(() => ({})), viewerIsOwner: true })));
    assert.match(text, /Dana/, "HARNESS: the card rendered");
    assert.match(text, /Retire employee/, "the owner is offered no way to let this employee go");
  });

  it("a member does not see it (CONTROL above: same card, owner)", async () => {
    const text = visible(await draw("EmployeeDetailView", cardProps({ client: stubClient(() => ({})), viewerIsOwner: false })));
    assert.match(text, /Dana/, "HARNESS: the card rendered");
    assert.doesNotMatch(text, /Retire/);
  });

  it("an unknown owner does not see it — Unknown is not a yes", async () => {
    const text = visible(await draw("EmployeeDetailView", cardProps({ client: stubClient(() => ({})), viewerIsOwner: null })));
    assert.doesNotMatch(text, /Retire/);
  });

  it("a plane with no retire_agent is not offered it", async () => {
    const text = visible(await draw("EmployeeDetailView", cardProps({ client: stubClient(() => ({}), { platform: "base44" }), viewerIsOwner: true })));
    assert.match(text, /Dana/, "HARNESS: the card rendered");
    assert.doesNotMatch(text, /Retire/);
  });

  it("on the real page nothing passes viewerIsOwner in: the card's own effect asks the plane", async () => {
    const src = readFileSync(join(VIEWS, "RetireEmployeeControl.jsx"), "utf8");
    const HEAD = "/* WHO IS LOOKING. */";
    const TAIL = "}, [client, workspaceId, viewerIsOwner]);";
    const at = src.indexOf(HEAD);
    assert.ok(at >= 0, "the owner effect's anchor is missing from RetireEmployeeControl.jsx");
    const start = src.indexOf("useEffect(", at);
    const end = src.indexOf(TAIL, start);
    assert.ok(start > at && end > start, "the owner effect's tail anchor moved");
    const fn = src.slice(start + "useEffect(".length, end + 1);
    const api = await import(OS_API);
    const run = async (client, viewerIsOwner) => {
      const state = { owner: "unset" };
      const deps = {
        setOwner: (v) => { state.owner = v; },
        fetchViewerIsOwner: api.fetchViewerIsOwner,
        client,
        workspaceId: WS,
        viewerIsOwner,
      };
      const effect = new Function(...Object.keys(deps), `return (${fn});`)(...Object.values(deps));
      effect();
      for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
      return state.owner;
    };
    const plane = (fn, body) => (body.action === "get" ? { workspace: { id: WS, owner_email: "owner@example.com" } } : {});
    assert.equal(await run(stubClient(plane), undefined), true, "the owner was never recognised on the real page");
    assert.equal(await run(stubClient(plane, { email: "member@example.com" }), undefined), false);
    assert.equal(await run(stubClient(() => { throw new Error("down"); }), undefined), null);
    assert.equal(await run(stubClient(plane), false), false, "a passed-in answer is the answer");
  });
});

describe("the retire control: confirmed, named, and finished in the plane's words", () => {
  const noop = () => {};
  const base = { name: "Dana", onAsk: noop, onConfirm: noop, onCancel: noop, onRestore: noop };

  it("idle: one button, Retire employee", async () => {
    const text = visible(await draw("RetireEmployeeControl", { ...base, phase: "idle" }, "RetireEmployeeControl"));
    assert.match(text, /Retire employee/);
    assert.doesNotMatch(text, /Yes, retire/);
  });

  it("confirm: names the employee, says nothing is deleted, and needs a second press", async () => {
    const html = await draw("RetireEmployeeControl", { ...base, phase: "confirm" }, "RetireEmployeeControl");
    const text = visible(html);
    assert.match(text, /Retire Dana\?/);
    assert.match(text, /Nothing is deleted/);
    assert.match(text, /Yes, retire Dana/);
    assert.match(text, /Cancel/);
  });

  it("done: prints the handler's own note, verbatim", async () => {
    const text = visible(await draw("RetireEmployeeControl", { ...base, phase: "done", note: RETIRE_NOTE }, "RetireEmployeeControl"));
    assert.ok(text.includes(RETIRE_NOTE), `the handler's note was not printed: ${text}`);
    assert.match(text, /Bring Dana back/);
  });

  it("refused: prints the plane's refusal verbatim", async () => {
    const error = "employee not found in this workspace";
    const text = visible(await draw("RetireEmployeeControl", { ...base, phase: "refused", error }, "RetireEmployeeControl"));
    assert.ok(text.includes(error));
  });
});

describe("Setup: a folded older machine can be archived; a machine in view is not offered it", () => {
  const NOW = Date.now();
  const days = (n) => new Date(NOW - n * 86400000).toISOString();
  const health = { workspace: { cli_linked: true, worker_online: true } };
  const environments = [
    { id: "44444444-4444-4444-8444-444444444444", label: "MacBook-Air", status: "online", last_seen_at: days(0) },
    { id: ENV, label: "harness-probe", last_seen_at: days(40) },
  ];

  it("with the plane wired, the older row carries Archive and the current one does not", async () => {
    const html = await draw("ConnectionsView", {
      health, environments, platform: "supabase", client: stubClient(() => ({})), workspaceId: WS,
    });
    const older = html.slice(html.indexOf("data-older-machines"));
    const inView = html.slice(0, html.indexOf("data-older-machines"));
    assert.ok(html.includes("data-older-machines"), "HARNESS: the older machine was folded");
    assert.match(visible(older), /harness-probe/, "HARNESS: the folded row rendered");
    assert.match(visible(older), /\bArchive\b/, "the folded older machine offers no Archive");
    assert.doesNotMatch(visible(inView), /\bArchive\b/, "the machine in view must not be offered Archive");
  });

  it("with no client to call the plane with, nothing pretends to archive", async () => {
    const html = await draw("ConnectionsView", { health, environments, platform: "supabase" });
    assert.ok(html.includes("data-older-machines"), "HARNESS: the older machine was folded");
    assert.doesNotMatch(visible(html), /\bArchive\b/);
  });
});

describe("the free plan's refusal names the way out", () => {
  it("FREE_AGENT_CAP_SENTENCE says the user can retire the current employee from People", async () => {
    const { FREE_AGENT_CAP_SENTENCE } = await import(AGENT_RETIRE);
    assert.match(FREE_AGENT_CAP_SENTENCE, /^Free plan: 1 employee\./, "the pinned opening moved");
    assert.match(FREE_AGENT_CAP_SENTENCE, /Upgrade to the company for unlimited employees/);
    assert.match(FREE_AGENT_CAP_SENTENCE, /or retire your current employee from People to hire a different one/);
    assert.match(FREE_AGENT_CAP_SENTENCE, /Claude and Cursor tokens stay on your subscription\.$/);
  });
});
