/**
 * A HIRE DECIDES ITS FIRST WORK ONCE (debt S8).
 *
 * `handleHire` (src/pages/OS.runtime.jsx) asked `resolveHireFirstWork` twice
 * per hire — once with the server's `first_work`, once without it — and made
 * part of the "the server already queued it" decision inline, beside the
 * helper: `res.machine_queued || … || (res.dispatched && cli://)`. Two
 * decisions over one hire can disagree the day either input changes, and the
 * one without `serverFirstWork` is exactly the one that starts a second
 * mission.
 *
 * Now the whole decision is one call: the Base44 plane's `machine_queued`
 * signal is an input to `resolveHireFirstWork` (`machineQueued`), and the
 * answer is read everywhere below it.
 *
 * THIS DRIVES THE REAL handleHire body, lifted out of OS.runtime.jsx the way
 * test/a-hire-that-timed-out-is-not-known-to-have-failed.test.js does, with the
 * real resolveHireFirstWork wrapped in a call counter.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as BJ from "../src/lib/brain-judgment.js";
import { isTerminalObjective } from "../src/lib/objective-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** First argument of the `useCallback(` that starts at `anchor`. */
function hookBody(src, anchor) {
  const at = src.indexOf(anchor);
  assert.ok(at > -1, `the anchor moved: ${anchor}`);
  const hook = "useCallback(";
  const start = src.indexOf(hook, at);
  let i = start + hook.length - 1;
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") { depth -= 1; if (depth === 0) break; }
  }
  const inner = src.slice(start + hook.length, i);
  return inner.slice(0, inner.lastIndexOf(",", inner.lastIndexOf("["))).trim();
}

const ONLINE = { workspace: { cli_linked: true, worker_online: true } };

/** Run the real handleHire once against a hire_agent answer `res`. */
async function hireWith(res, payload) {
  const calls = { decide: [], starts: [], toasts: [] };
  const deps = {
    client: {},
    workspaceId: "ws-1",
    setHireError: () => {},
    setHireBusy: () => {},
    // The setter's old and new names both resolve, so this file grades the
    // decision, not the rename.
    setHireOutcomeUnknown: () => {},
    setHireUnknown: () => {},
    hireKeyRef: { current: null },
    hireAgent: async () => res,
    setToast: (t) => calls.toasts.push(t),
    load: async () => ({ objectives: [] }),
    resolveHireFirstWork: (opts) => {
      const out = BJ.resolveHireFirstWork(opts);
      calls.decide.push(out.action);
      return out;
    },
    connectionHealth: ONLINE,
    startMachineMission: async (_c, _w, body) => { calls.starts.push(body); return { mission_id: "m-2" }; },
    hireFirstWorkStart: BJ.hireFirstWorkStart,
    setHire: () => {},
    goSection: () => {},
    openEmployeeChat: () => {},
    draftHireHello: () => "",
    isTerminalObjective,
    hireOutcomeUnknown: () => false,
  };
  const names = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  const handleHire = new Function(...names, `return (${hookBody(read("src/pages/OS.runtime.jsx"), "const handleHire = useCallback(")});`)(
    ...names.map((n) => deps[n]),
  );
  await handleHire(payload);
  return calls;
}

const AGENT = { id: "a-1", display_name: "Jordan", department_id: "engineering", executor_uri: "cli://claude-code", hire_phase: "ready" };
const OFFER = { display_name: "Jordan", department_id: "engineering", executor_uri: "cli://claude-code", primary_mission_goal: "Own delivery" };

describe("handleHire asks resolveHireFirstWork once, and only its answer decides", () => {
  it("the server queued nothing: one decision, one start", async () => {
    const calls = await hireWith({ agent: AGENT, dispatched: false }, OFFER);
    assert.deepEqual(calls.decide, ["enqueue"], `decisions made for one hire: ${JSON.stringify(calls.decide)}`);
    assert.equal(calls.starts.length, 1);
  });

  it("the Supabase plane queued it (first_work): one decision, no start", async () => {
    const calls = await hireWith({ agent: AGENT, dispatched: false, first_work: { mission_id: "m-1" } }, OFFER);
    assert.deepEqual(calls.decide, ["queued"]);
    assert.equal(calls.starts.length, 0);
  });

  it("the Base44 plane queued it (machine_queued): the helper says queued, no start", async () => {
    const calls = await hireWith({ agent: AGENT, dispatched: false, machine_queued: true }, OFFER);
    assert.deepEqual(calls.decide, ["queued"], `machine_queued was decided outside the helper: ${JSON.stringify(calls.decide)}`);
    assert.equal(calls.starts.length, 0);
  });

  it("a cloud dispatch to a cli:// executor is queued by the helper too, no start", async () => {
    const calls = await hireWith({ agent: AGENT, dispatched: true }, OFFER);
    assert.deepEqual(calls.decide, ["queued"], `dispatched+cli was decided outside the helper: ${JSON.stringify(calls.decide)}`);
    assert.equal(calls.starts.length, 0);
  });
});

describe("resolveHireFirstWork takes the Base44 plane's word as an input", () => {
  it("machineQueued is queued even with the Mac online; without it the same hire enqueues", () => {
    const base = { executorUri: "cli://claude-code", connectionHealth: ONLINE };
    assert.deepEqual(BJ.resolveHireFirstWork({ ...base, machineQueued: true }), { action: "queued", reason: "machine_queued" });
    assert.equal(BJ.resolveHireFirstWork(base).action, "enqueue");
    assert.equal(BJ.resolveHireFirstWork({ ...base, machineQueued: false }).action, "enqueue");
  });

  it("the Supabase plane's first_work keeps its own reason when both are said", () => {
    const out = BJ.resolveHireFirstWork({
      executorUri: "cli://claude-code", connectionHealth: ONLINE,
      serverFirstWork: { mission_id: "m-1" }, machineQueued: true,
    });
    assert.deepEqual(out, { action: "queued", reason: "server_queued" });
  });
});
