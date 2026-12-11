/**
 * /FORMATION OFFERED THE ENGINEER THE USER ALREADY HAS — BECAUSE NOBODY READ THEIR TEAM.
 *
 * `refresh` reads the roster through the `os` action, and read it
 * "tolerantly": `settledValue(osRes)?.agents || … || []`. So a rejected `os`
 * call — and the plane's own deliberate omission of `agents` when its agents
 * read fails (`workspace/index.ts`, `...(!agentsErr ? { agents } : {})`) —
 * both became `[]`, a company with nobody in it. The recommender then marked
 * their existing Software Engineer "· proposal · Not staffed", approved by
 * default, the button read "Hire 1 · then Objective", and the only banner on
 * the page was about connection_health. The click was refused (free cap, lead
 * seat) or wrote a duplicate employee.
 *
 * §38: an unread roster is Unknown, not empty. It is now `null`, the page
 * says the team could not be read, every proposal defaults to not approved,
 * and Activate refuses to hire against a roster nobody measured.
 *
 * THIS DRIVES THE REAL BODIES — `rosterFromSettled`, `refresh` and
 * `runActivate` lifted out of `Formation.jsx` — not their source text.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(ROOT, "src/pages/Formation.jsx"), "utf8");

function loadExport(name) {
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} is not exported from Formation.jsx`);
  const end = src.indexOf("\n}\n", start);
  // eslint-disable-next-line no-new-func
  return new Function(`${src.slice(start, end + 2).replace(/^export /, "")}\nreturn ${name};`)();
}

/** First argument of the `useCallback(` that starts at `anchor`. */
function hookBody(anchor) {
  const at = src.indexOf(anchor);
  assert.ok(at > -1, `the anchor moved: ${anchor}`);
  const start = src.indexOf("useCallback(", at);
  let i = start + "useCallback(".length - 1;
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") { depth -= 1; if (depth === 0) break; }
  }
  const inner = src.slice(start + "useCallback(".length, i);
  return inner.slice(0, inner.lastIndexOf(",", inner.lastIndexOf("["))).trim();
}

/** The whole `async function <name>(…) { … }` declaration. */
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

const HEALTH = { workspace: { cli_linked: true, worker_online: true, github_connected: true, repos_registered: 1 } };

test("an os read that failed, or answered without a roster, is Unknown — not an empty team", async () => {
  const healthFromSettled = loadExport("healthFromSettled");
  const settledValue = loadExport("settledValue");
  let rosterFromSettled = () => ({ agents: [], error: "" });
  try { rosterFromSettled = loadExport("rosterFromSettled"); } catch { /* base: absent */ }
  for (const osAnswer of [
    Promise.reject(new Error("workspace os 503")),
    Promise.resolve({ ok: true, workspace_id: "ws-1", brief: {} }),
  ]) {
    let agentsSet = "never set";
    let rosterError = "";
    const invoke = async (_c, _fn, { action }) => {
      if (action === "connection_health") return HEALTH;
      if (action === "list_repos") return { repositories: [{ full_name: "acme/app" }] };
      if (action === "os") return osAnswer;
      throw new Error(`HARNESS: unexpected ${action}`);
    };
    // eslint-disable-next-line no-new-func
    const refresh = new Function(
      "invoke", "healthFromSettled", "settledValue", "rosterFromSettled",
      "setHealth", "setHealthError", "setRepos", "setAgents", "setRosterError",
      `return (${hookBody("const refresh = useCallback(")});`,
    )(invoke, healthFromSettled, settledValue, rosterFromSettled,
      () => {}, () => {}, () => {}, (a) => { agentsSet = a; }, (e) => { rosterError = e; });
    // eslint-disable-next-line no-await-in-loop
    await refresh({}, "ws-1");
    assert.equal(agentsSet, null,
      `the team was never read, yet refresh set agents=${JSON.stringify(agentsSet)} — an empty company`);
    assert.ok(rosterError, "an unread roster produced no sentence for the page");
  }
});

test("a measured roster is still read as measured, including a measured empty one", () => {
  const rosterFromSettled = loadExport("rosterFromSettled");
  const eng = { id: "a1", department_id: "engineering" };
  assert.deepEqual(rosterFromSettled({ status: "fulfilled", value: { agents: [eng] } }), { agents: [eng], error: "" });
  assert.deepEqual(rosterFromSettled({ status: "fulfilled", value: { team: { agents: [eng] } } }), { agents: [eng], error: "" });
  assert.deepEqual(rosterFromSettled({ status: "fulfilled", value: { agents: [] } }), { agents: [], error: "" });
});

test("Activate does not hire against a roster nobody read", async () => {
  const hired = [];
  let errShown = "";
  const decl = fnDecl("async function runActivate()");
  const names = [
    "client", "workspaceId", "busy", "setBusy", "setErr", "setStep", "setLog", "approvedHires",
    "proposals", "hireAgent", "createSchedule", "resolveHireFirstWork", "health", "startMachineMission",
    "hireFirstWorkStart", "refresh", "objectiveRecorded", "agents",
  ];
  // eslint-disable-next-line no-new-func
  const runActivate = new Function(...names, `return (${decl});`)(
    {}, "ws-1", false, () => {}, (e) => { errShown = e; }, () => {}, () => {},
    (ps) => ps.filter((p) => p.approved),
    [{ id: "eng-software-engineer", approved: true, display_name: "Jordan", role_title: "Software Engineer", department_id: "engineering" }],
    async (_c, _ws, h) => { hired.push(h.display_name); return { agent: { id: "a2" } }; },
    async () => ({}), () => ({ action: "none" }), HEALTH, async () => ({}), () => ({}),
    async () => ({}), false, null /* the roster was never read */,
  );
  await runActivate();
  assert.deepEqual(hired, [],
    `Activate hired ${JSON.stringify(hired)} against a roster nobody read — the user may already have them`);
  assert.ok(errShown, "the refusal to hire said nothing");
});
