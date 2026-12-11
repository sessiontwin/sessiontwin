/**
 * A HIRE THAT QUEUED NOTHING SAYS WHY, AND A FAILED ANSWER STAYS ON SCREEN.
 *
 * Two handlers in `src/pages/OS.runtime.jsx` swallowed the plane's reason.
 *
 * 1. `handleHire`. `hire_agent` (supabase/functions/workspace/index.ts) answers
 *    `ok:true, first_work:null` with a `blocked:{missing,why,do}` and a `next`
 *    whenever the hire stands but its first work was refused — billing
 *    capacity, a rule of theirs that holds it, no registered repo, rules or
 *    health that could not be read. The SPA read none of it: with the Mac
 *    online it called `start_machine_mission` a second time for work the plane
 *    had just refused, and the toast told a first-hour founder to "click
 *    Start". When that retry failed, its own `blocked` went to console.warn.
 *
 * 2. `handleApprove`. A failed answer was written into `loadErr` — the slot the
 *    15-second quiet poll empties on every successful read. So the sentence
 *    saying their answer was NOT recorded vanished on the next poll, and the
 *    decision sat in Needs You looking unanswered for no stated reason.
 *
 * THIS DRIVES THE REAL handler bodies, lifted out of OS.runtime.jsx the way
 * test/a-hire-decides-its-first-work-once.test.js and
 * test/an-answer-says-what-it-did-not-do.test.js do, with the client calls
 * stubbed; and the real `load` lifted the way
 * test/spa-a-snapshot-belongs-to-the-company-that-asked-for-it.test.js does.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import * as BJ from "../src/lib/brain-judgment.js";
import { isTerminalObjective } from "../src/lib/objective-presentation.js";
import { hireOutcomeUnknown } from "../src/lib/os-api.js";
import { approvalToastMessage } from "../src/lib/os-ui.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const RUNTIME = readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");

/** The `<fn>` of `const <name> = useCallback(<fn>, [deps])`, without the deps. */
function callbackSource(src, name) {
  const marker = `const ${name} = useCallback(`;
  const at = src.indexOf(marker);
  assert.ok(at > -1, `HARNESS: \`${marker}\` not found — has ${name} been renamed?`);
  let i = at + marker.length - 1;
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") { depth -= 1; if (depth === 0) break; }
  }
  assert.ok(i < src.length, `HARNESS: unbalanced parens reading ${name}`);
  const inner = src.slice(at + marker.length, i);
  return inner.slice(0, inner.lastIndexOf(",", inner.lastIndexOf("["))).trim();
}

/* ------------------------------------------------------------------ hire -- */

const ONLINE = { workspace: { cli_linked: true, worker_online: true } };
const AGENT = {
  id: "a-1", display_name: "Jordan", department_id: "engineering",
  executor_uri: "cli://claude-code", hire_phase: "ready",
};
const OFFER = {
  display_name: "Jordan", department_id: "engineering",
  executor_uri: "cli://claude-code", primary_mission_goal: "Own delivery",
};

/** Run the real handleHire once against a hire_agent answer `res`. */
async function hireWith(res, { start } = {}) {
  const calls = { starts: [], toasts: [], sections: [], warns: [] };
  const deps = {
    client: {},
    workspaceId: "ws-1",
    setHireError: () => {},
    setHireBusy: () => {},
    setHireUnknown: () => {},
    setHireOutcomeUnknown: () => {},
    hireKeyRef: { current: null },
    hireAgent: async () => res,
    setToast: (t) => calls.toasts.push(t),
    load: async () => ({ objectives: [] }),
    resolveHireFirstWork: BJ.resolveHireFirstWork,
    connectionHealth: ONLINE,
    startMachineMission: async (_c, _w, body) => {
      calls.starts.push(body);
      if (start) return start(body);
      return { mission_id: "m-2" };
    },
    hireFirstWorkStart: BJ.hireFirstWorkStart,
    setHire: () => {},
    goSection: (s) => calls.sections.push(s),
    openEmployeeChat: () => {},
    draftHireHello: () => "",
    isTerminalObjective,
    hireOutcomeUnknown,
    console: { warn: (...a) => calls.warns.push(a.join(" ")), log: () => {}, error: () => {} },
  };
  const names = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  const handleHire = new Function(...names, `return (${callbackSource(RUNTIME, "handleHire")});`)(
    ...names.map((n) => deps[n]),
  );
  await handleHire(OFFER);
  return calls;
}

/** What hire_agent answers when the run reserve refuses the first work. */
const BILLING_REFUSED = {
  ok: true,
  agent: AGENT,
  activity: "standing_by",
  hire_phase: "ready",
  first_work: null,
  blocked: {
    missing: "billing capacity",
    why: "run reserve refused for first work",
    do: "Check workspaces.plan / runs_limit",
  },
  next: "Employee hired standing_by — first work not queued.",
};

describe("a hire the plane answered with a refused first work says why, and starts nothing", () => {
  it("THE DEFECT: billing capacity refused — the toast names it, and no second start is sent", async () => {
    const calls = await hireWith(BILLING_REFUSED);
    const said = calls.toasts.join(" | ");
    assert.equal(calls.starts.length, 0,
      `start_machine_mission was called for work the plane had already refused: ${JSON.stringify(calls.starts)}`);
    assert.match(said, /billing capacity/,
      `the toast did not name what the plane said was missing: ${said}`);
    assert.match(said, /Check workspaces\.plan \/ runs_limit/,
      `the toast did not carry the plane's own next step: ${said}`);
    assert.doesNotMatch(said, /click Start/i,
      `the toast tells them to click Start for work the plane refused: ${said}`);
  });

  it("a rule of theirs that holds the first work is named the same way", async () => {
    const calls = await hireWith({
      ...BILLING_REFUSED,
      blocked: {
        missing: "founder judgment",
        why: "A rule you wrote asks you before this work starts.",
        do: "Change or retire the rule in Setup · Policies, then start the work again.",
      },
      next: "Employee hired standing_by — your rule held the first work.",
    });
    const said = calls.toasts.join(" | ");
    assert.equal(calls.starts.length, 0, "a held first work was started past their rule");
    assert.match(said, /founder judgment/, said);
    assert.match(said, /Setup · Policies/, said);
  });

  it("only a `next` (no `blocked`) is still the plane's word: it is shown, and nothing is started", async () => {
    const calls = await hireWith({
      ok: true, agent: AGENT, first_work: null,
      next: "Instruct them in People · Chat, or wait for the next tick.",
    });
    const said = calls.toasts.join(" | ");
    assert.equal(calls.starts.length, 0, `a start was sent although the plane said what happens next: ${said}`);
    assert.match(said, /Instruct them in People · Chat/, said);
  });

  it("the Mac is offline (first_work_decision: connections) — Connections is opened with the plane's reason", async () => {
    const calls = await hireWith({
      ok: true, agent: AGENT, first_work: null,
      first_work_decision: { action: "connections", reason: "worker_offline" },
      blocked: {
        missing: "this Mac",
        why: "This Mac is offline — hire does not invent a queue",
        do: "Connect this Mac and keep it online, then Instruct or start work.",
      },
      next: "Employee hired standing_by — nothing is queued until this Mac is online.",
    });
    const said = calls.toasts.join(" | ");
    assert.equal(calls.starts.length, 0);
    assert.match(said, /this Mac/, said);
    assert.deepEqual(calls.sections, ["connections"], `opened: ${JSON.stringify(calls.sections)}`);
  });

  it("CONTROL: an answer that says nothing about first work is still started by the client, once", async () => {
    const calls = await hireWith({ agent: AGENT, dispatched: false });
    assert.equal(calls.starts.length, 1,
      "the Base44-shaped answer (no first_work, no blocked, no next) no longer gets its client start");
  });

  it("the client's own start is refused: its `blocked` reaches the toast, not console.warn", async () => {
    const calls = await hireWith({ agent: AGENT, dispatched: false }, {
      start: () => {
        throw Object.assign(new Error("start_machine_mission refused"), {
          data: {
            blocked: {
              missing: "registered repo",
              why: "first work needs one owner/name repo",
              do: "Call register_repo then hire with repo, or start_machine_mission",
            },
          },
        });
      },
    });
    const said = calls.toasts.join(" | ");
    assert.equal(calls.starts.length, 1);
    assert.match(said, /registered repo/, `the refusal's reason was swallowed: ${said}`);
    assert.match(said, /register_repo/, said);
    assert.equal(calls.warns.length, 0, `the reason went to the console instead: ${calls.warns.join(" | ")}`);
  });

  it("the client's own start fails with no `blocked`: its message reaches the toast", async () => {
    const calls = await hireWith({ agent: AGENT, dispatched: false }, {
      start: () => { throw new Error("Free plan: 3 runs used of 3."); },
    });
    const said = calls.toasts.join(" | ");
    assert.match(said, /Free plan: 3 runs used of 3\./, `the failure was swallowed: ${said}`);
    assert.equal(calls.warns.length, 0, calls.warns.join(" | "));
  });
});

/* -------------------------------------------------------------- approve -- */

/** The real handleApprove and the real load, sharing one observable screen. */
function approvalHarness({ approveDecision, snapshot }) {
  const state = {
    snapshot: null, loading: false, loadErr: "", staleErr: "",
    approvalFailure: null, toasts: [],
  };
  const scope = {
    setSnapshot: (v) => { state.snapshot = v; },
    setLoading: (v) => { state.loading = v; },
    setLoadErr: (v) => { state.loadErr = v; },
    setStaleErr: (v) => { state.staleErr = v; },
    snapshotRef: { current: null },
    workspaceIdRef: { current: "ws-1" },
    loadSeqRef: { current: 0 },
    appliedSeqRef: { current: 0 },
    spokeSeqRef: { current: 0 },
    loadingSeqRef: { current: 0 },
    fetchOSSnapshot: async () => ({ ok: true, workspace_id: "ws-1", workspace: { id: "ws-1" }, ...snapshot }),
  };
  // eslint-disable-next-line no-new-func
  const load = new Function(...Object.keys(scope), `return (${callbackSource(RUNTIME, "load")});`)(
    ...Object.values(scope),
  );
  const deps = {
    client: {},
    workspaceId: "ws-1",
    approveDecision,
    setApproving: () => {},
    setToast: (t) => state.toasts.push(t),
    approvalToastMessage,
    setOfficeAgent: () => {},
    load,
    setLoadErr: scope.setLoadErr,
    setApprovalFailure: (v) => {
      state.approvalFailure = typeof v === "function" ? v(state.approvalFailure) : v;
    },
    hireOutcomeUnknown,
  };
  // eslint-disable-next-line no-new-func
  const handleApprove = new Function(...Object.keys(deps), `return (${callbackSource(RUNTIME, "handleApprove")});`)(
    ...Object.values(deps),
  );
  /** Every sentence about the approval the page would put on screen. */
  const onScreen = () => [state.loadErr, state.approvalFailure?.message].filter(Boolean).join(" | ");
  return { state, load, handleApprove, onScreen };
}

const REFUSED = Object.assign(new Error("This decision was already answered."), { status: 409 });

describe("a failed answer to a decision stays on screen until the user has seen it", () => {
  it("THE DEFECT: a rejected approve, then a successful quiet poll — the failure sentence is still shown", async () => {
    const h = approvalHarness({
      approveDecision: async () => { throw REFUSED; },
      snapshot: { decisions: [] },
    });
    await h.handleApprove("apr-1", "approve");
    assert.match(h.onScreen(), /This decision was already answered\./,
      `HARNESS: the failure was never shown: ${h.onScreen()}`);

    await h.load({}, "ws-1", { quiet: true });
    assert.ok(h.state.snapshot, "HARNESS: the quiet poll did not land");
    assert.match(h.onScreen(), /This decision was already answered\./,
      "the 15-second poll erased the sentence saying their answer was not recorded");
  });

  it("the failure is keyed to the approval it is about, and a loud (non-quiet) reload keeps it too", async () => {
    const h = approvalHarness({
      approveDecision: async () => { throw REFUSED; },
      snapshot: { decisions: [] },
    });
    await h.handleApprove("apr-7", "reject");
    await h.load({}, "ws-1");
    assert.equal(h.state.approvalFailure?.approvalId, "apr-7",
      `the failure is not keyed to its approval: ${JSON.stringify(h.state.approvalFailure)}`);
    assert.match(h.onScreen(), /not recorded/i, h.onScreen());
  });

  it("a stopped request is not called a refusal: the outcome is said to be unknown", async () => {
    const stopped = Object.assign(
      new Error("The request was stopped, so nothing here is known to have succeeded or failed."),
      { outcome_unknown: true },
    );
    const h = approvalHarness({ approveDecision: async () => { throw stopped; }, snapshot: {} });
    await h.handleApprove("apr-2", "approve");
    assert.doesNotMatch(h.onScreen(), /answer was not recorded/i,
      `an Unknown outcome is reported as a refusal: ${h.onScreen()}`);
    assert.match(h.onScreen(), /Not known whether/i, h.onScreen());
  });

  it("CONTROL: a recorded answer leaves no failure behind", async () => {
    const h = approvalHarness({
      approveDecision: async () => ({ ok: true, approval_id: "apr-3", status: "approved" }),
      snapshot: {},
    });
    await h.handleApprove("apr-3", "approve");
    assert.equal(h.onScreen(), "", h.onScreen());
    assert.match(h.state.toasts.join(" | "), /Recorded/);
  });

  it("the failure renders as an alert that names its approval and can be dismissed", async () => {
    const marker = "function ApprovalFailure(";
    const at = RUNTIME.indexOf(marker);
    assert.ok(at > -1, "OS.runtime.jsx has no ApprovalFailure block to show an approval's failure in");
    const open = RUNTIME.indexOf("{", RUNTIME.indexOf(")", at));
    let i = open;
    let depth = 0;
    for (; i < RUNTIME.length; i += 1) {
      if (RUNTIME[i] === "{") depth += 1;
      else if (RUNTIME[i] === "}") { depth -= 1; if (depth === 0) break; }
    }
    const src = `export default ${RUNTIME.slice(at, i + 1)}`;
    const { transformWithOxc } = await import("vite");
    const out = await transformWithOxc(src, "approval-failure.jsx", { jsx: { runtime: "automatic" } });
    const code = out.code.replace(
      /from "react\/jsx-runtime"/g,
      `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
    );
    const mod = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
    const { renderToStaticMarkup } = require("react-dom/server");

    const html = renderToStaticMarkup(mod.default({
      failure: { approvalId: "apr-1", message: "Your answer was not recorded — This decision was already answered." },
      onDismiss: () => {},
    }));
    assert.match(html, /role="alert"/, html);
    assert.match(html, /data-approval-id="apr-1"/, html);
    assert.match(html, /This decision was already answered\./, html);
    assert.match(html, /<button[^>]*>Dismiss<\/button>/, html);
    assert.equal(renderToStaticMarkup(mod.default({ failure: null, onDismiss: () => {} })), "");
  });
});
