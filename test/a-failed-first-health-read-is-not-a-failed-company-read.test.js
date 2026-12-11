/**
 * A FAILED FIRST HEALTH READ IS NOT A FAILED COMPANY READ.
 *
 * /onboarding/setup's load effect read the company, then called
 * `invoke(..., "connection_health")` bare, inside the SAME try as
 * `list_repos`. `invoke` rethrows a non-OK answer, so one 503 from the health
 * read jumped to the catch: the page said "Your company could not be read just
 * now" in a red banner over a company that HAD just been read, `list_repos`
 * never ran so their repositories never appeared, and nothing but a manual Retry
 * cleared it — the five-second poll does not touch `loadErr`.
 *
 * The re-reads after an action already go through `rereadHealth`, which never
 * throws and hands a failure to `onError` (the page shows it as Unknown). The
 * first read now does too, through `loadSetupCompany`
 * (src/lib/onboarding-setup-load.js), and `list_repos` is read whatever the
 * health read answered. Only a failure of the company read itself is
 * `loadErr`.
 *
 * WHAT THIS PROVES: the load sequence, driven through the REAL `invoke` with a
 * 503 thrown the way supabase-os-client.js throws it, leaves `loadErr` empty,
 * sets `healthErr`, and still fills `repoRows`; a failed company read is still
 * `loadErr`; and the page's load effect runs that sequence instead of a bare
 * health invoke.
 *
 * WHAT IT DOES NOT PROVE: the page in a browser. The effect does not run under
 * renderToStaticMarkup, so the wiring half reads the source, comments blanked.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = join(ROOT, "src/pages/OnboardingSetup.jsx");

/** The page's two calls, in the page's order: the company read, then the
 *  sequence that starts from what it answered. */
async function load() {
  const { loadSetupCompany } = await import(pathToFileURL(join(ROOT, "src/lib/onboarding-setup-load.js")).href);
  const { readSetupCompany } = await import(pathToFileURL(join(ROOT, "src/lib/onboarding-setup-read.js")).href);
  const { invoke } = await import(pathToFileURL(join(ROOT, "src/lib/api.js")).href);
  async function openSetup(client, { savedWorkspaceId, meEmail, ...rest }) {
    const read = await readSetupCompany(invoke, client, { savedWorkspaceId, meEmail });
    return loadSetupCompany(invoke, client, read, rest);
  }
  return { openSetup };
}

/** A client whose `workspace` answers come from `answer(body)`; a `{ status, body }`
 *  answer with status >= 300 is thrown the way supabase-os-client.js throws it. */
function clientAnswering(answer) {
  const calls = [];
  return {
    calls,
    functions: {
      async invoke(_name, opts) {
        const body = opts?.body ?? opts;
        calls.push(body?.action);
        const a = answer(body);
        if (a && a.status >= 300) {
          const err = new Error(a.body?.error || `Supabase workspace failed (${a.status})`);
          err.response = { data: a.body, status: a.status };
          throw err;
        }
        return { data: a };
      },
    },
  };
}

const WORKSPACE = { id: "w1", name: "Acme", owner_email: "owner@example.com" };
const ROWS = [{ full_name: "acme/app", observed_at: "2026-10-08T00:00:00Z", understanding: { summary: "a web app" } }];

/** Every setter the page hands the sequence, recording what it was given. */
function recorder() {
  const state = {
    loadErr: "", health: null, healthErr: "", repoRows: undefined, repoUnderstanding: null,
    wsId: "", wsName: "", isOwner: undefined, noCompany: false,
  };
  const setters = {
    onNoCompany: () => { state.noCompany = true; },
    setWsId: (v) => { state.wsId = v; },
    setIsOwner: (v) => { state.isOwner = v; },
    setLoadErr: (v) => { state.loadErr = v; },
    setWsName: (v) => { state.wsName = v; },
    setHealth: (v) => { state.health = v; },
    setHealthErr: (v) => { state.healthErr = v; },
    setRepoRows: (v) => { state.repoRows = v; },
    setRepoUnderstanding: (v) => { state.repoUnderstanding = v; },
  };
  return { state, setters };
}

test("a 503 on the first health read is Unknown health, not a failed company read — and the repositories still load", async () => {
  const { openSetup } = await load();
  const client = clientAnswering((b) => {
    if (b.action === "get") return { workspace: WORKSPACE };
    if (b.action === "connection_health") return { status: 503, body: { error: "health could not be read" } };
    if (b.action === "list_repos") return { repositories: ROWS };
    return {};
  });
  const { state, setters } = recorder();
  await openSetup(client, { savedWorkspaceId: "w1", meEmail: "owner@example.com", ...setters });
  assert.equal(state.loadErr, "",
    `a failed health read was reported as a failed company read: ${JSON.stringify(state.loadErr)}`);
  assert.match(state.healthErr, /health could not be read/, "the failed health read is said nowhere");
  assert.equal(state.health, null, "a failed health read was stored as a health answer");
  assert.ok(client.calls.includes("list_repos"), "list_repos was skipped because the health read failed");
  assert.deepEqual(state.repoRows, ROWS, "their repositories never load after one health blip");
  assert.deepEqual(state.repoUnderstanding, ROWS[0]);
  assert.equal(state.wsId, "w1");
  assert.equal(state.wsName, "Acme");
  assert.equal(state.isOwner, true);
});

test("a 200 carrying error on the first health read is a failed read too, never a health payload", async () => {
  const { openSetup } = await load();
  const client = clientAnswering((b) => {
    if (b.action === "get") return { workspace: WORKSPACE };
    if (b.action === "connection_health") return { error: "worker table unreachable" };
    if (b.action === "list_repos") return { repositories: ROWS };
    return {};
  });
  const { state, setters } = recorder();
  await openSetup(client, { savedWorkspaceId: "w1", meEmail: "owner@example.com", ...setters });
  assert.equal(state.loadErr, "");
  assert.match(state.healthErr, /worker table unreachable/);
  assert.equal(state.health, null);
  assert.deepEqual(state.repoRows, ROWS);
});

test("a health read that answers is health, and clears any earlier failure", async () => {
  const { openSetup } = await load();
  const H = { workspace: { cli_linked: true, worker_online: true } };
  const client = clientAnswering((b) => {
    if (b.action === "get") return { workspace: WORKSPACE };
    if (b.action === "connection_health") return H;
    if (b.action === "list_repos") return { repositories: [] };
    return {};
  });
  const { state, setters } = recorder();
  state.healthErr = "stale";
  await openSetup(client, { savedWorkspaceId: "w1", meEmail: "owner@example.com", ...setters });
  assert.deepEqual(state.health, H);
  assert.equal(state.healthErr, "");
  assert.deepEqual(state.repoRows, []);
  assert.equal(state.loadErr, "");
});

test("a failed company read is still loadErr, and nothing past it is read", async () => {
  const { openSetup } = await load();
  const client = clientAnswering((b) => (b.action === "get" ? { status: 503, body: { error: "lookup failed" } } : {}));
  const { state, setters } = recorder();
  await openSetup(client, { savedWorkspaceId: "w1", meEmail: "owner@example.com", ...setters });
  assert.match(state.loadErr, /Your company could not be read just now — lookup failed/);
  assert.equal(state.isOwner, null, "a failed read decided the owner");
  assert.ok(!client.calls.includes("connection_health"), "health was read for a company that was not read");
  assert.ok(!client.calls.includes("list_repos"), "repositories were read for a company that was not read");
  assert.equal(state.repoRows, undefined);
});

test("no company is handed back to the caller, and nothing past it is read", async () => {
  const { openSetup } = await load();
  const client = clientAnswering((b) => (b.action === "list" ? { workspaces: [] } : {}));
  const { state, setters } = recorder();
  await openSetup(client, { savedWorkspaceId: null, meEmail: "owner@example.com", ...setters });
  assert.equal(state.noCompany, true);
  assert.equal(state.loadErr, "");
  assert.deepEqual(client.calls, ["list"]);
});

test("a cancelled load sets nothing after the company read", async () => {
  const { openSetup } = await load();
  let cancelled = false;
  const client = clientAnswering((b) => {
    if (b.action === "get") { cancelled = true; return { workspace: WORKSPACE }; }
    if (b.action === "connection_health") return { status: 503, body: { error: "x" } };
    return { repositories: ROWS };
  });
  const { state, setters } = recorder();
  await openSetup(client, {
    savedWorkspaceId: "w1", meEmail: "owner@example.com", isCancelled: () => cancelled, ...setters,
  });
  assert.equal(state.wsName, "");
  assert.equal(state.healthErr, "");
  assert.equal(state.repoRows, undefined);
  assert.equal(state.loadErr, "");
});

test("the page's load effect runs the sequence, with no bare health invoke left in it", () => {
  const code = blankComments(readFileSync(PAGE, "utf8"));
  assert.match(code, /const read = await readSetupCompany\(invoke, auth\.client,/,
    "the page does not read its company through readSetupCompany");
  assert.match(code, /await loadSetupCompany\(invoke, auth\.client, read,/,
    "the page does not run its opening reads through loadSetupCompany");
  const at = code.indexOf("await loadSetupCompany(");
  const effectStart = code.lastIndexOf("useEffect(", at);
  const effectEnd = code.indexOf("}, [navigate, loadTick]);", at);
  assert.ok(effectStart > 0 && effectEnd > at, "HARNESS: the load effect was not found around loadSetupCompany");
  const effect = code.slice(effectStart, effectEnd);
  assert.doesNotMatch(effect, /action:\s*"connection_health"/,
    "the load effect still reads health with a bare invoke — a 503 there is a failed company read again");
  assert.doesNotMatch(effect, /action:\s*"list_repos"/,
    "the load effect reads list_repos itself, inside the try a health failure can skip");
  const mod = readFileSync(join(ROOT, "src/lib/onboarding-setup-load.js"), "utf8");
  assert.match(blankComments(mod), /await rereadHealth\(invokeFn, client, wsId,/,
    "the first health read does not go through rereadHealth");
});
