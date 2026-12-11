/**
 * SKIP MEANS NO REPO — the first-job step of the default connect door.
 *
 * The defect, read off `src/components/ConnectWorkspacePreview.jsx` at main
 * 5baf56e: `loadGithubRepos` pre-fills `selectedRepo` with an UNREGISTERED
 * repository (or the Mac folder's origin) the moment the repo step opens.
 * "Skip — objective without a repo" only moved to the work step, so the
 * pre-fill survived. `persistFirstWork` then created the objective FIRST and
 * hired with `repo: registeredRepo || selectedRepo`, which `hire_agent`
 * refuses ("repository not registered for this workspace",
 * supabase/functions/workspace/index.ts, `hire_agent`). The page showed the
 * refusal; every press of "Record objective" inserted another objective and
 * was refused again. The chip, the living-loop row and the "Bound" pill read
 * the same unregistered name and called it bound.
 *
 * The harness cuts the real code out of the component — the Skip button's
 * onClick, `persistFirstWork`, the `livingLoopStatus` call, the chip and the
 * Repository row — and drives it with React state simulated as plain values,
 * re-cut per "render". Nothing is stubbed inside the cut code itself.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const DOOR = readFileSync(join(ROOT, "src/components/ConnectWorkspacePreview.jsx"), "utf8");

/** The `{…}` block whose opening brace is at `open`, braces balanced. */
function balanced(src, open) {
  assert.equal(src[open], "{", `HARNESS: no brace at ${open}`);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  assert.fail("HARNESS: unbalanced braces");
}

/** The Skip button's onClick expression, as written. */
function skipHandlerSource() {
  const label = DOOR.indexOf("Skip — objective without a repo");
  assert.ok(label > 0, "HARNESS: the Skip button is gone");
  const at = DOOR.lastIndexOf("onClick={", label);
  assert.ok(at > 0 && label - at < 400, "HARNESS: the Skip button has no onClick");
  return balanced(DOOR, at + "onClick=".length).slice(1, -1);
}

/** `async function persistFirstWork() {…}`, as written. */
function persistSource() {
  const at = DOOR.indexOf("async function persistFirstWork()");
  assert.ok(at > 0, "HARNESS: persistFirstWork is gone");
  return DOOR.slice(at, DOOR.indexOf("{", at)) + balanced(DOOR, DOOR.indexOf("{", at));
}

/** `async function loadGithubRepos() {…}`, as written. */
function loaderSource() {
  const at = DOOR.indexOf("async function loadGithubRepos()");
  assert.ok(at > 0, "HARNESS: loadGithubRepos is gone");
  return DOOR.slice(at, DOOR.indexOf("{", at)) + balanced(DOOR, DOOR.indexOf("{", at));
}

/** `const loop = livingLoopStatus({…});`, as written. */
function loopSource() {
  const at = DOOR.indexOf("const loop = livingLoopStatus(");
  assert.ok(at > 0, "HARNESS: the living-loop call is gone");
  const open = DOOR.indexOf("{", at);
  return `${DOOR.slice(at, open)}${balanced(DOOR, open)});`;
}

/** Evaluate `body` with every key of `locals` bound by name. */
function bind(locals, body) {
  const names = Object.keys(locals);
  // eslint-disable-next-line no-new-func
  return new Function(...names, body)(...names.map((n) => locals[n]));
}

/** React state as plain values: one setter per key, function updates honoured. */
function reactState(initial) {
  const state = { ...initial };
  const setters = {};
  for (const key of Object.keys(initial)) {
    const name = `set${key[0].toUpperCase()}${key.slice(1)}`;
    setters[name] = (v) => {
      state[key] = typeof v === "function" ? v(state[key]) : v;
    };
  }
  return { state, setters };
}

/** Render one JSX fragment cut from the component, with the named locals bound. */
async function renderFragment(fragment, locals) {
  const { transformWithOxc } = await import("vite");
  const { renderToStaticMarkup } = require("react-dom/server");
  const names = Object.keys(locals);
  const jsx = `export default function F({ ${names.join(", ")} }) { return (<>${fragment}</>); }`;
  const out = await transformWithOxc(jsx, "fragment.jsx", { jsx: { runtime: "automatic" } });
  const code = out.code.replace(
    /from "react\/jsx-runtime"/g,
    `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
  );
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
  return renderToStaticMarkup(mod.default(locals));
}

function Pill({ ok, wait, children }) {
  const React = require("react");
  return React.createElement("span", { className: ok ? "pill ok" : wait ? "pill wait" : "pill" }, children);
}

/* Every state the component declares that the cut code may touch. */
const STATE = {
  step: "repo",
  err: "",
  selectedRepo: "acme/app", // what loadGithubRepos pre-filled: listed, NOT registered
  registeredRepo: "",
  objective: "Ship the billing fix",
  target: "tests pass",
  workBusy: false,
  doneMsg: "",
  loopSnap: null,
  firstObjective: null,
};

describe("Skip — objective without a repo: the hire is not bound to a repository the user never registered", () => {
  it("Skip clears the pre-filled, unregistered repository", () => {
    const { state, setters } = reactState(STATE);
    bind({ ...state, ...setters }, `return (${skipHandlerSource()});`)();
    assert.equal(state.step, "work", "HARNESS: Skip no longer reaches the first-job step");
    assert.equal(state.selectedRepo, "",
      "Skip left the pre-filled unregistered repo selected — the hire will carry it and be refused");
    assert.equal(state.registeredRepo, "", "Skip invented a registration");
  });

  it("a hire refused once, then retried: one objective, and no hire ever carries the unregistered repo", async () => {
    const { state, setters } = reactState(STATE);
    bind({ ...state, ...setters }, `return (${skipHandlerSource()});`)();

    const calls = { create: [], hire: [] };
    const api = {
      createObjective: async (_client, _ws, body) => {
        calls.create.push(body);
        return { ok: true, objective: { id: `obj-${calls.create.length}` }, objective_id: `obj-${calls.create.length}` };
      },
      fetchOSSnapshot: async () => ({ agents: [] }),
      agentsFromSnapshot: (snap) => (Array.isArray(snap?.agents) ? snap.agents : []),
      isEngineeringClaudeEmployee: () => false,
      hireAgent: async (_client, _ws, hire) => {
        calls.hire.push(hire);
        if (calls.hire.length === 1) {
          const e = new Error("repository not registered for this workspace");
          e.status = 403;
          throw e;
        }
        return { ok: true, agent: { id: "a1" } };
      },
      preferExecutor: () => "cli://claude-code",
    };
    const click = async () => {
      // A fresh render: the function is re-cut and re-bound to the state as it is now.
      const persist = bind(
        { client: {}, workspaceId: "ws-1", health: {}, ...api, ...state, ...setters },
        `${persistSource()}\nreturn persistFirstWork;`,
      );
      await persist();
    };

    await click();
    assert.equal(calls.hire.length, 1, "HARNESS: the first press never reached the hire");
    assert.ok(state.err, "a refused hire said nothing");
    assert.notEqual(state.step, "done", "a refused hire still reached the done step");

    await click();
    assert.equal(calls.create.length, 1,
      `two presses of Record objective created ${calls.create.length} objectives — a retry after a refused hire must not insert another`);
    assert.equal(calls.hire.length, 2, "the retry did not retry the hire");
    for (const hire of calls.hire) {
      assert.ok(!hire.repo, `a hire carried repo ${JSON.stringify(hire.repo)} after Skip — hire_agent refuses an unregistered repo`);
    }
    assert.equal(state.step, "done", "the retried hire succeeded but the step did not finish");
  });
});

describe("the hire reads the registration even when the pre-fill comes back after Skip", () => {
  it("Skip pressed while the repo list is still loading: the late pre-fill never reaches the hire", async () => {
    const { state, setters } = reactState({ ...STATE, selectedRepo: "", ghRepos: [], repoBusy: false });
    const { matchGithubRepo } = await import("../src/lib/companion-discovery.js");
    const { mergeRepoLists } = await import("../src/lib/github-oauth-picker.js");

    // The list request is in flight when the user presses Skip.
    let answer;
    const listed = new Promise((resolve) => { answer = resolve; });
    const load = bind({
      client: {}, workspaceId: "ws-1", listedRepos: [], companion: { repo_identity: "" },
      discovery: { repoIdentity: "" }, invoke: () => listed, matchGithubRepo, mergeRepoLists,
      ...state, ...setters,
    }, `${loaderSource()}\nreturn loadGithubRepos;`)();
    bind({ ...state, ...setters }, `return (${skipHandlerSource()});`)();
    assert.equal(state.step, "work", "HARNESS: Skip no longer reaches the first-job step");
    answer({ repos: [{ full_name: "acme/app", registered: false }] });
    await load;
    assert.equal(state.selectedRepo, "acme/app",
      "HARNESS: the late list did not pre-fill — this test no longer models the race");
    assert.equal(state.registeredRepo, "", "HARNESS: the late list registered a repo");

    const hires = [];
    const persist = bind({
      client: {}, workspaceId: "ws-1", health: {},
      createObjective: async () => ({ ok: true, objective_id: "obj-1" }),
      fetchOSSnapshot: async () => ({ agents: [] }),
      agentsFromSnapshot: () => [],
      isEngineeringClaudeEmployee: () => false,
      hireAgent: async (_c, _w, hire) => { hires.push(hire); return { ok: true }; },
      preferExecutor: () => "cli://claude-code",
      ...state, ...setters,
    }, `${persistSource()}\nreturn persistFirstWork;`);
    await persist();
    assert.equal(hires.length, 1, "HARNESS: Record objective never reached the hire");
    assert.ok(!hires[0].repo,
      `the hire carried ${JSON.stringify(hires[0].repo)}, a pre-fill nobody registered — hire_agent refuses it`);
  });
});

describe("what the page calls bound reads the registration, never the pre-fill", () => {
  const health = { workspace: { repos_registered: 0, cli_linked: true } };
  const loopSnap = {
    objectives: [{ id: "obj-1", status: "open", target: "tests pass" }],
    agents: [{ department_id: "engineering", executor_uri: "cli://claude-code", hire_phase: "ready" }],
  };

  async function loopWith(registeredRepo, selectedRepo) {
    const { livingLoopStatus } = await import("../src/lib/living-loop.js");
    return bind({ livingLoopStatus, health, loopSnap, registeredRepo, selectedRepo },
      `${loopSource()}\nreturn loop;`);
  }

  it("the living loop stays blocked_no_repo with repos_registered 0 and nothing registered", async () => {
    const unbound = await loopWith("", "acme/app");
    assert.equal(unbound.id, "blocked_no_repo",
      `an unregistered pre-fill unblocked the living loop: ${unbound.id} — ${unbound.detail}`);
    // Control: the same harness does move once a repo is actually registered.
    const bound = await loopWith("acme/app", "");
    assert.notEqual(bound.id, "blocked_no_repo", "HARNESS: the loop cut never sees a registered repo");
  });

  it("the Repository row says Not bound, and the chip says repo later, for an unregistered pre-fill", async () => {
    const rowAt = DOOR.lastIndexOf('<div className="cwp-row">', DOOR.indexOf("<h3>Repository</h3>"));
    const listEnd = DOOR.lastIndexOf("</div>", DOOR.indexOf('<div className="onboard-foot-actions">'));
    assert.ok(rowAt > 0 && listEnd > rowAt, "HARNESS: the Repository row is gone");
    const row = DOOR.slice(rowAt, listEnd);
    const chipsAt = DOOR.indexOf('<div className="cwp-chips">');
    assert.ok(chipsAt > 0, "HARNESS: the chips are gone");
    const chips = DOOR.slice(chipsAt, DOOR.indexOf("</div>", chipsAt) + "</div>".length);
    const locals = (registeredRepo, selectedRepo) => ({
      Pill, registeredRepo, selectedRepo, health: {}, toolLabel: () => "Claude Code",
    });

    const rowHtml = await renderFragment(row, locals("", "acme/app"));
    assert.ok(rowHtml.includes("Not bound"), `an unregistered pre-fill was called Bound: ${rowHtml}`);
    assert.ok(!rowHtml.includes("acme/app"), `the Repository row named a repo nobody registered: ${rowHtml}`);
    const chipHtml = await renderFragment(chips, locals("", "acme/app"));
    assert.ok(!chipHtml.includes("acme/app"), `the first-job chip named a repo nobody registered: ${chipHtml}`);
    assert.ok(chipHtml.includes("repo later"), chipHtml);

    // Control: a registered repo is Bound and named.
    const boundHtml = await renderFragment(row, locals("acme/app", ""));
    assert.ok(boundHtml.includes("Bound") && !boundHtml.includes("Not bound") && boundHtml.includes("acme/app"),
      `HARNESS: a registered repo did not render as Bound: ${boundHtml}`);
  });
});
