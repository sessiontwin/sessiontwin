/**
 * THE CONNECT DOOR HIRED A SECOND ENGINEER BECAUSE NOBODY READ THEIR TEAM.
 *
 * `persistFirstWork` in `ConnectWorkspacePreview.jsx` read the roster with
 * `fetchOSSnapshot(...).catch(() => null)` and handed the result to
 * `agentsFromSnapshot`, which answers `[]` for `null` and for a snapshot with
 * no `agents` / `team` key. So a rejected `os` read, and the plane's own
 * deliberate omission of `agents` when its agents read fails, both became
 * "nobody on staff" — and the door hired an Engineer the user may already have:
 * a duplicate seat billed, or on a free company a hire the seat cap refuses,
 * behind a "Retry the hire" button that can never succeed.
 *
 * §38: an unread roster is Unknown, not empty. The door now refuses to hire
 * against it, names that refusal, and says nothing was hired.
 *
 * THIS DRIVES THE REAL BODY — the `async function persistFirstWork()`
 * declaration lifted out of the component — with its dependencies injected,
 * not its source text matched.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentsFromSnapshot, isEngineeringClaudeEmployee } from "../src/lib/company-mac-state.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(ROOT, "src/components/ConnectWorkspacePreview.jsx"), "utf8");

/** The whole `function <name>(…) { … }` declaration starting at `anchor`. */
function fnDecl(anchor) {
  const at = src.indexOf(anchor);
  assert.ok(at > -1, `the anchor moved: ${anchor}`);
  let i = src.indexOf("{", src.indexOf(")", at));
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") { depth -= 1; if (depth === 0) break; }
  }
  return src.slice(at, i + 1);
}

const HEALTH = { workspace: { cli_linked: true, worker_online: true } };

/** Run the door's persistFirstWork once against `osRead`, a function standing in for fetchOSSnapshot. */
async function pressRecordObjective(osRead, hireAnswer = null) {
  const hires = [];
  const shown = { err: "", done: "", step: "work" };
  const deps = {
    client: {},
    workspaceId: "ws-1",
    workBusy: false,
    objective: "Ship the billing page",
    target: "Friday",
    firstObjective: null,
    registeredRepo: "acme/app",
    health: HEALTH,
    setErr: (e) => { shown.err = e; },
    setWorkBusy: () => {},
    setFirstObjective: () => {},
    setDoneMsg: (m) => { shown.done = m; },
    setLoopSnap: () => {},
    setStep: (s) => { shown.step = s; },
    createObjective: async () => ({ objective_id: "obj-1" }),
    fetchOSSnapshot: osRead,
    agentsFromSnapshot,
    isEngineeringClaudeEmployee,
    hireAgent: async (_c, _ws, h) => { hires.push(h.role_title); return hireAnswer || { agent: { id: `a${hires.length}` } }; },
    preferExecutor: () => "cli://claude-code",
  };
  const names = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  const persistFirstWork = new Function(...names, `return (${fnDecl("async function persistFirstWork()")});`)(
    ...names.map((n) => deps[n]),
  );
  await persistFirstWork();
  return { hires, shown };
}

function assertNamedRefusal({ hires, shown }, what) {
  assert.deepEqual(hires, [],
    `${what}: the door hired ${JSON.stringify(hires)} against a roster nobody read — the user may already have an Engineer`);
  assert.notEqual(shown.step, "done", `${what}: the door moved on to "done" as if the work were staffed`);
  assert.match(shown.err, /could not be read/i, `${what}: the refusal does not say the team could not be read: ${JSON.stringify(shown.err)}`);
  assert.match(shown.err, /nothing was hired|nobody was hired/i, `${what}: the refusal does not say nothing was hired: ${JSON.stringify(shown.err)}`);
  assert.match(shown.err, /Retry/, `${what}: the refusal does not name the way out (Retry): ${JSON.stringify(shown.err)}`);
  assert.doesNotMatch(shown.err, /hiring the engineer failed/i,
    `${what}: the refusal reads as a failed hire, but no hire was attempted: ${JSON.stringify(shown.err)}`);
}

test("(a) a roster read that rejected hires nobody and says so", async () => {
  const run = await pressRecordObjective(async () => { throw new Error("workspace os 503"); });
  assertNamedRefusal(run, "os read rejected");
});

test("(b) a 200 snapshot with no agents key hires nobody and says so", async () => {
  const run = await pressRecordObjective(async () => ({ ok: true }));
  assertNamedRefusal(run, "snapshot {ok:true} with no roster");
});

test("(b') an os answer carrying only an error, no roster, hires nobody", async () => {
  const run = await pressRecordObjective(async () => ({ error: "agents read failed" }));
  assertNamedRefusal(run, "snapshot {error} with no roster");
});

test("(c) control: a read roster with no engineer hires exactly once", async () => {
  for (const snap of [
    { ok: true, agents: [] },
    { ok: true, agents: [{ id: "m1", department_id: "marketing", executor_uri: "cli://claude-code" }] },
    { ok: true, team: [] },
    { ok: true, team: { agents: [] } },
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const { hires, shown } = await pressRecordObjective(async () => snap);
    assert.deepEqual(hires, ["Engineer"], `a measured roster ${JSON.stringify(snap)} did not hire exactly one Engineer`);
    assert.equal(shown.err, "", `a measured roster ${JSON.stringify(snap)} left an error: ${shown.err}`);
    assert.equal(shown.step, "done");
  }
});

test("(c') control: a read roster that already has the engineer hires nobody and moves on", async () => {
  const snap = { ok: true, agents: [{ id: "e1", department_id: "engineering", executor_uri: "cli://claude-code", hire_phase: "ready" }] };
  const { hires, shown } = await pressRecordObjective(async () => snap);
  assert.deepEqual(hires, []);
  assert.equal(shown.err, "");
  assert.equal(shown.step, "done");
  assert.match(shown.done, /already staffed/i);
});

test("control: a hire the plane refuses after a read roster is still reported as a failed hire", async () => {
  const { hires, shown } = await pressRecordObjective(async () => ({ ok: true, agents: [] }), { error: "seat cap reached" });
  assert.deepEqual(hires, ["Engineer"]);
  assert.match(shown.err, /hiring the engineer failed: seat cap reached/i,
    `a refused hire was not reported as one: ${JSON.stringify(shown.err)}`);
  assert.doesNotMatch(shown.err, /could not be read/i, "a refused hire was misreported as an unread roster");
});
