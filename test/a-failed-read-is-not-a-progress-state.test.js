/**
 * RANK 4 — A FAILED READ RENDERS AS "Loading…" FOREVER.
 *
 * Four defects, one law: THE-COMPANY.md §38 (No Fiction). A read that failed is
 * Unknown. It is never 0, never an empty list, and never a progress state. And
 * a truthful screen is not the finish line: if the only affordance on a refusal
 * cannot succeed, it is still a dead end.
 *
 *   1. `use-workspace-health.js` was `catch { return [w.id, null] }`, every
 *      reader wrote `healthById[id] || null`, and ConnectionsView's first
 *      statement was an unconditional `if (!health) return <p>Loading</p>` with
 *      zero buttons. The retry the hook exports (`refreshHealth`, taken by
 *      Settings.jsx) was never wired into /os.
 *   2. "mission" and "employee" sat in RENDERED_SECTIONS while their branches
 *      additionally required an entity, so `?view=mission` painted
 *      `<div class="view active"></div>` — no text, no error, no way back.
 *   3. Three `|| []` collapses turned a producer's deliberate silence into a
 *      fact about the founder's company.
 *
 * HOW THIS FILE MEASURES. It runs the real code, never a regex over it:
 *   · `fetchAllHealth` and `readHealthOutcome` are imported and called;
 *   · `ConnectionsView` is compiled and rendered through react-dom/server, on
 *     the recipe `a-founder-ruling-is-a-human-act-with-a-subject.test.js` uses;
 *   · `sectionRendersNothing`, `healthDecidable` and `cliLinkedFrom` are
 *     exported from OS.runtime.jsx, and the boot-guard effect is lifted out of
 *     `useEffect` and RUN with a spy `navigate`.
 * A source-text assertion cannot tell a button that is drawn from a button
 * behind a condition that is never true, which is the whole of defect 2.
 *
 * MUTATION — each of these has been injected and watched go red; the message is
 * recorded beside the assertion that caught it:
 *   · `catch { return { health: null, ok: true } }`        → hook, test 1
 *   · drop the `failed` branch from HealthUnreadable       → view, test 3
 *   · remove `onRetryHealth` from the refusal              → view, test 4
 *   · `if (section === "mission") return false;`           → runtime, test 6
 *   · the readState clause dropped from the boot guard   → runtime, test 7
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { invoke } from "../src/lib/api.js";
import {
  HEALTH_ABSENT,
  HEALTH_FAILED,
  HEALTH_OK,
  fetchAllHealth,
  healthReadState,
  readHealthOutcome,
} from "../src/lib/use-workspace-health.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

/* ── the hook's real read path ──────────────────────────────────────────── */

/** A client whose `functions.invoke` behaves however the test says. */
function clientThat(behaviour) {
  return { functions: { invoke: async () => behaviour() } };
}

describe("1 · a health read that failed is FAILED, not a workspace with no health", () => {
  it("a thrown read is recorded as failed, not as absent and not as measured", async () => {
    const { healthById, readStateById } = await fetchAllHealth(
      clientThat(() => { throw new Error("edge function 503"); }),
      [{ id: "ws-1" }],
    );
    // MUTATION `catch { return { health: null, ok: true } }` → this line reads
    // "Expected values to be strictly equal: 'ok' !== 'failed'".
    assert.equal(readStateById["ws-1"], HEALTH_FAILED);
    assert.equal(healthById["ws-1"], null);
    // and it is not the third state either — absent means nobody asked yet
    assert.notEqual(readStateById["ws-1"], HEALTH_ABSENT);
  });

  it("a read that RESOLVES its failure is failed too — this plane does that", async () => {
    // supabase-js hands back { data: null, error }; fnBody takes `.data`; the
    // caller awaits successfully and receives null. §38's most common shape.
    for (const value of [null, undefined, { error: "workspace not found" }, "nope"]) {
      // eslint-disable-next-line no-await-in-loop
      const { healthById, readStateById } = await fetchAllHealth(
        clientThat(() => ({ data: value })),
        [{ id: "ws-1" }],
      );
      assert.equal(readStateById["ws-1"], HEALTH_FAILED, `resolved ${JSON.stringify(value)}`);
      assert.equal(healthById["ws-1"], null);
    }
  });

  it("a real payload is ok, so the guard is not just answering FAILED to everything", async () => {
    const payload = { workspace: { cli_linked: true, worker_online: true } };
    const { healthById, readStateById } = await fetchAllHealth(
      clientThat(() => ({ data: payload })),
      [{ id: "ws-1" }],
    );
    assert.equal(readStateById["ws-1"], HEALTH_OK);
    assert.deepEqual(healthById["ws-1"], payload);
  });

  it("one workspace failing does not delete the one beside it", async () => {
    let n = 0;
    const client = clientThat(() => {
      n += 1;
      if (n === 1) throw new Error("down");
      return { data: { workspace: { cli_linked: true } } };
    });
    const { readStateById } = await fetchAllHealth(client, [{ id: "a" }, { id: "b" }]);
    assert.deepEqual(
      Object.values(readStateById).sort(),
      [HEALTH_FAILED, HEALTH_OK].sort(),
    );
  });

  it("a workspace nobody asked about is ABSENT, which is not FAILED", () => {
    assert.equal(healthReadState({}, "ws-1"), HEALTH_ABSENT);
    assert.equal(healthReadState({ "ws-1": HEALTH_FAILED }, "ws-1"), HEALTH_FAILED);
    assert.equal(healthReadState({ "ws-1": "garbage" }, "ws-1"), HEALTH_ABSENT);
    assert.equal(healthReadState(undefined, ""), HEALTH_ABSENT);
  });

  it("readHealthOutcome grades the envelope, not the promise", () => {
    assert.deepEqual(readHealthOutcome({ workspace: {} }), { health: { workspace: {} }, ok: true });
    assert.equal(readHealthOutcome({ error: "boom" }).ok, false);
    assert.equal(readHealthOutcome(null).ok, false);
  });
});

/* ── the screen a founder actually reads ────────────────────────────────── */

const VIEW = join(ROOT, "src/components/os/views/ConnectionsView.jsx");

async function renderConnections(props) {
  const { transformWithOxc } = await import("vite");
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const out = await transformWithOxc(readFileSync(VIEW, "utf8"), "ConnectionsView.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(VIEW);
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => {
    if (spec.startsWith(".")) return `from "${pathToFileURL(join(dir, spec)).href}"`;
    return `from "${pathToFileURL(require.resolve(spec)).href}"`;
  });
  const mod = await import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );
  return renderToStaticMarkup(createElement(mod.default, props));
}

describe("2 · Connections, with no health to show", () => {
  it("a FAILED read says Unknown and never says Loading", async () => {
    const html = await renderConnections({ health: null, healthState: HEALTH_FAILED });
    // MUTATION: drop the `failed` branch and this reads
    // "The input did not match the regular expression /Unknown/".
    assert.match(html, /Unknown/);
    assert.doesNotMatch(html, /Loading/i, `a failure rendered as progress: ${html}`);
    assert.match(html, /data-health-state="failed"/);
    assert.match(html, /role="alert"/, "a failure a founder must act on is an alert");
  });

  it("it refuses to convert Unknown into a claim about their Mac", async () => {
    const html = await renderConnections({ health: null, healthState: HEALTH_FAILED });
    assert.doesNotMatch(html, /not connected yet/i);
    assert.doesNotMatch(html, /Work paused/i);
    assert.doesNotMatch(html, /\bOperational\b/);
    assert.doesNotMatch(html, /\bConnected\b/);
  });

  it("the refusal carries an affordance that can succeed — §4, not just §38", async () => {
    let retried = 0;
    const html = await renderConnections({
      health: null,
      healthState: HEALTH_FAILED,
      onRetryHealth: () => { retried += 1; },
      onConnectCli: () => {},
    });
    // MUTATION: remove the button and this reads
    // "the only screen the user can reach has no way out".
    assert.match(html, /data-action="retry-health"/, "the only screen the user can reach has no way out");
    assert.match(html, />Retry</);
    assert.match(html, /data-action="open-setup"/, "a second door that does not depend on the failed read");
    assert.equal(retried, 0, "rendering must not fire the handler");
  });

  it("the Retry is disabled only while it is running, so a second failure is still retryable", async () => {
    const idle = await renderConnections({
      health: null, healthState: HEALTH_FAILED, onRetryHealth: () => {},
    });
    assert.doesNotMatch(idle, /data-action="retry-health"[^>]*disabled/);
    const busy = await renderConnections({
      health: null, healthState: HEALTH_FAILED, onRetryHealth: () => {}, retryingHealth: true,
    });
    assert.match(busy, /data-action="retry-health"[^>]*disabled/);
    assert.match(busy, /Reading…/);
  });

  it("a read that has not answered yet is ABSENT, and says a different sentence", async () => {
    const html = await renderConnections({ health: null, healthState: HEALTH_ABSENT });
    assert.match(html, /data-health-state="absent"/);
    assert.doesNotMatch(html, /data-health-state="failed"/);
    assert.doesNotMatch(html, /role="alert"/, "nothing has gone wrong yet");
    assert.match(html, /Nothing has been measured/);
  });

  it("an omitted environments key is Unknown, not a company with no machines", async () => {
    const health = { workspace: { cli_linked: true, worker_online: true, repos_registered: 1 } };
    const unknown = await renderConnections({ health, healthState: HEALTH_OK });
    assert.match(unknown, /data-environments-state="unknown"/);
    assert.match(unknown, /not claiming you\s+have no other machine/);
    // MUTATION: `environments = []` as the default → this next line goes red,
    // "The input did not match the regular expression".
    const measured = await renderConnections({ health, healthState: HEALTH_OK, environments: [] });
    assert.doesNotMatch(measured, /data-environments-state="unknown"/);
  });

  it("an unread repository list is Unknown on the Connections page too", async () => {
    const health = { workspace: { cli_linked: true, worker_online: true }, platform: "supabase" };
    const props = { health, healthState: HEALTH_OK, platform: "supabase", onRegisterRepo: () => {} };
    const unknown = await renderConnections(props);
    assert.match(unknown, /data-repos-state="unknown"/);
    const measured = await renderConnections({ ...props, repositories: [] });
    assert.doesNotMatch(measured, /data-repos-state="unknown"/);
  });
});

/* ── the decisions /os makes from those three states ────────────────────── */

/**
 * OS.runtime.jsx imports React, the router and forty components; standing that
 * tree up would measure the imports, not the decision. The three exported
 * deciders are lifted and run, on the recipe
 * `a-failed-health-call-is-not-silence.test.js` uses for Formation.jsx.
 */
const RUNTIME_SRC = readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");

function loadDeciders() {
  const start = RUNTIME_SRC.indexOf("const RENDERED_SECTIONS = new Set([");
  const end = RUNTIME_SRC.indexOf("function normalizeSection(id)");
  assert.ok(start >= 0 && end > start, "the section deciders were not found — this guard measures nothing");
  const body = RUNTIME_SRC.slice(start, end).replace(/^export /gm, "");
  return new Function(
    "HEALTH_OK",
    "invoke",
    `${body}\nreturn { RENDERED_SECTIONS, REPO_SECTIONS, sectionRendersNothing, healthDecidable, cliLinkedFrom, readRegisteredRepos };`,
  )(HEALTH_OK, invoke); // the REAL invoke, envelope unwrapping and all
}

const D = loadDeciders();

/**
 * The boot guard itself, lifted out of `useEffect(...)` and RUN with a spy
 * `navigate` — the real effect body, not a claim about it. Anchored on the
 * comment the source carries for this purpose so a moved effect fails here
 * loudly rather than silently measuring nothing.
 */
function loadSetupRedirect() {
  const anchor = RUNTIME_SRC.indexOf("/* SETUP-REDIRECT EFFECT");
  assert.ok(anchor > 0, "the setup-redirect effect anchor is gone — this guard measures nothing");
  const open = RUNTIME_SRC.indexOf("useEffect(() => {", anchor);
  const close = RUNTIME_SRC.indexOf(
    "}, [connectionHealth, connectionHealthState, searchParams, navigate]);",
    open,
  );
  assert.ok(open > 0 && close > open, "the setup-redirect effect could not be bounded");
  const body = RUNTIME_SRC.slice(open + "useEffect(() => {".length, close - 3);
  assert.match(body, /navigate\(SETUP_PATH/, "the lifted body does not contain the redirect");
  // eslint-disable-next-line no-new-func
  return new Function(
    "searchParams", "connectionHealth", "connectionHealthState",
    "navigate", "SETUP_PATH", "healthDecidable",
    body,
  );
}

const runSetupRedirect = loadSetupRedirect();

function redirectsTo({ health, state, shadow = false }) {
  const seen = [];
  runSetupRedirect(
    { get: (k) => (k === "shadow" && shadow ? "1" : null) },
    health,
    state,
    (path) => seen.push(path),
    "/setup",
    D.healthDecidable,
  );
  return seen;
}

describe("3 · a link that draws nothing says so", () => {
  it("mission and employee without their entity reach the fallback", () => {
    // MUTATION: put `mission` back on the unconditional path (or return false
    // for it) and this reads "?view=mission with no id draws a blank pane".
    assert.equal(D.sectionRendersNothing("mission", {}), true,
      "?view=mission with no id draws a blank pane");
    assert.equal(D.sectionRendersNothing("employee", {}), true,
      "?view=employee with no id draws a blank pane");
  });

  it("with their entity they render, so the fallback does not double up", () => {
    assert.equal(D.sectionRendersNothing("mission", { hasMission: true }), false);
    assert.equal(D.sectionRendersNothing("employee", { hasEmployee: true }), false);
  });

  it("objective and superagent are untouched — their components carry their own null panel", () => {
    for (const s of ["objective", "superagent"]) {
      assert.equal(D.sectionRendersNothing(s, {}), false, `${s} must stay unconditional`);
    }
  });

  it("settings, the case that started this, still reaches the fallback", () => {
    assert.equal(D.sectionRendersNothing("settings", {}), true);
    assert.equal(D.sectionRendersNothing("company", {}), true);
  });

  it("every ordinary section still draws itself", () => {
    for (const s of ["brief", "overview", "objectives", "superagents", "employees",
      "chat", "map", "missions", "decisions", "customers", "social",
      "connections", "memory", "policies"]) {
      assert.equal(D.sectionRendersNothing(s, {}), false, `${s} lost its branch`);
    }
  });
});

describe("4 · what /os decides from a failed read", () => {
  it("only a read that SUCCEEDED may send them out of /os to setup", () => {
    const unlinked = { workspace: { cli_linked: false } };
    // the premise: a measured, genuinely unlinked company still goes to setup
    assert.deepEqual(redirectsTo({ health: unlinked, state: HEALTH_OK }), ["/setup"]);
    /* THE INPUT THAT MAKES THIS STOP BEING A CHECK. The first version of this
     * test passed only `(HEALTH_FAILED, null)`, and a mutant that deleted the
     * readState clause entirely stayed GREEN, because today's hook happens to
     * null the payload whenever it records FAILED. That is an invariant in a
     * different module, not a property of this guard. A payload BESIDE a failed
     * state is what separates them, and it is one refactor away from being
     * real: keep the last-known health on a failed refresh, as a "show stale,
     * mark it stale" change plausibly would, and the un-guarded version starts
     * throwing founders at /setup because a read timed out. */
    assert.deepEqual(redirectsTo({ health: unlinked, state: HEALTH_FAILED }), [],
      "a failed read must never be read as an unlinked Mac");
    assert.deepEqual(redirectsTo({ health: unlinked, state: HEALTH_ABSENT }), [],
      "a read that has not answered yet decides nothing");
    assert.deepEqual(redirectsTo({ health: null, state: HEALTH_FAILED }), []);
    assert.deepEqual(redirectsTo({ health: null, state: HEALTH_ABSENT }), []);
    // shadow still wins, and a linked Mac still stays put
    assert.deepEqual(redirectsTo({ health: unlinked, state: HEALTH_OK, shadow: true }), []);
    assert.deepEqual(
      redirectsTo({ health: { workspace: { cli_linked: true } }, state: HEALTH_OK }), [],
    );
    assert.deepEqual(redirectsTo({ health: {}, state: HEALTH_OK }), [],
      "a payload with no workspace decides nothing");
  });

  it("cliLinked is three-state: true, false, or null for Unknown", () => {
    assert.equal(D.cliLinkedFrom(HEALTH_OK, { workspace: { cli_linked: true } }), true);
    assert.equal(D.cliLinkedFrom(HEALTH_OK, { workspace: { cli_linked: false } }), false);
    assert.equal(D.cliLinkedFrom(HEALTH_FAILED, null), null,
      "a failed read was manufactured into a confident false");
    assert.equal(D.cliLinkedFrom(HEALTH_ABSENT, null), null);
  });

  it("an unreadable repository list is null, never an empty company", async () => {
    const dead = { functions: { invoke: async () => { throw new Error("503"); } } };
    assert.equal(await D.readRegisteredRepos(dead, "ws-1"), null,
      "a failed list read must not report zero registered repositories");
    const envelope = { functions: { invoke: async () => ({ data: { error: "nope" } }) } };
    assert.equal(await D.readRegisteredRepos(envelope, "ws-1"), null);
    assert.equal(await D.readRegisteredRepos(null, "ws-1"), null);
  });

  it("a measured-empty list stays empty, so Unknown is not the answer to everything", async () => {
    const empty = { functions: { invoke: async () => ({ data: { repositories: [] } }) } };
    assert.deepEqual(await D.readRegisteredRepos(empty, "ws-1"), []);
  });

  it("the list_repos fallback fires on a THROW, not only on a resolved { error }", async () => {
    /* Measured live on the local preview: `list_repositories` is unknown to
     * that plane and `list_repos` is implemented, yet People · Map still said
     * the list could not be read — the fallback was gated on `res?.error`, so a
     * throw (and a resolved null) skipped the working second door. An honest
     * Unknown over a door that would have opened is still a dead end. */
    const seen = [];
    const client = {
      functions: {
        invoke: async (name, data) => {
          seen.push(data.action);
          if (data.action === "list_repositories") throw new Error("unknown action");
          return { data: { repositories: [{ full_name: "acme/api" }] } };
        },
      },
    };
    assert.deepEqual(await D.readRegisteredRepos(client, "ws-1"), [{ full_name: "acme/api" }]);
    assert.deepEqual(seen, ["list_repositories", "list_repos"]);
  });

  it("and on a resolved null, which is what a plane that lacks the action returns", async () => {
    const client = {
      functions: {
        invoke: async (name, data) => (data.action === "list_repositories"
          ? { data: null }
          : { data: { repositories: [{ full_name: "acme/api" }] } }),
      },
    };
    assert.deepEqual(await D.readRegisteredRepos(client, "ws-1"), [{ full_name: "acme/api" }]);
  });

  it("the repository list is loaded by every section that renders it", () => {
    // The effect was gated on `section !== "connections"` while People · Map
    // renders the same list, so Map claimed "No registered repository" over a
    // read that never started.
    assert.equal(D.REPO_SECTIONS.has("connections"), true);
    assert.equal(D.REPO_SECTIONS.has("map"), true, "People · Map renders repos and must load them");
  });
});
