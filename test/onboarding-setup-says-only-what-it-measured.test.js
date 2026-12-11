/**
 * Classic setup (/onboarding/setup?classic=1) says only what it measured.
 *
 * Four sentences on the stranger's first setup screen were not measurements:
 *
 *   1. "Your objective is saved." rendered under "2 · First Objective" on
 *      `shadow` alone — before anything was typed and before createObjective
 *      ever ran.
 *   2. "This Mac is offline." rendered for a Mac nobody had measured:
 *      companyMacState(null) is `unknown` ("This Mac has not been measured."),
 *      and `shadow = !canForm` folded it into offline. The same sentence said
 *      "You can name the company" on the Supabase plane, which has no rename
 *      (workspace/index.ts inserts name "Company"; Onboarding.jsx refuses the
 *      name form there).
 *   3. The repository pill said "Observed" whenever repos_registered > 0, but
 *      register_repo keeps the row with observed_at NULL when GitHub could not
 *      read it.
 *   4. The health poll called refreshHealth() un-caught every 5 s (invoke
 *      rethrows a non-OK answer) — an unhandled rejection — and stopped as soon
 *      as cli_linked was true, even while the worker on this Mac was offline.
 *
 * WHAT THIS PROVES: the page module itself (OnboardingSetup.jsx, transformed
 * and imported with its router, CSS and child components stubbed) rendered in
 * its classic branch before any read says neither "saved" nor "offline"; its
 * exported helpers say "saved" only after a save, "offline" only for a measured
 * offline Mac, never "name the company" on Supabase, "Observed" only for a row
 * with observed_at, catch a failed health read into an error with zero
 * unhandled rejections, and keep polling a linked-but-offline Mac; and the
 * component's source routes its sentences, pill and poll through them.
 *
 * WHAT IT DOES NOT PROVE: the page in a browser. Effects do not run under
 * renderToStaticMarkup, so states after a read are proven through the helpers
 * plus the wiring asserts, not through a rendered page holding that state.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "./tests-source-block.js";

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = join(ROOT, "src/pages/OnboardingSetup.jsx");
const SRC = readFileSync(PAGE, "utf8");

const dataUrl = (code) => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const fileUrl = (p) => pathToFileURL(p).href;
const REACT = fileUrl(require.resolve("react"));

/** Stubs for what cannot run in node: the router (classic=1 in the URL), child
 *  components (rendered as nothing — this file grades the page's own words),
 *  and dev-bypass (reads import.meta.env, which node does not have). */
const STUBS = {
  "react-router-dom": dataUrl(`
    import React from "${REACT}";
    export function useNavigate() { return () => {}; }
    export function useSearchParams() { return [new URLSearchParams("classic=1"), () => {}]; }
    export function Link(p) { return React.createElement("a", { href: String(p.to || "") }, p.children); }
  `),
  "../lib/dev-bypass.js": dataUrl("export function devBypassEnabled() { return false; }"),
};
const COMPONENT_STUB = dataUrl("export default function Stub() { return null; }");

let pagePromise = null;
function loadPage() {
  if (!pagePromise) {
    pagePromise = (async () => {
      const { transformWithOxc } = await import("vite");
      const out = await transformWithOxc(SRC, "OnboardingSetup.jsx", { jsx: { runtime: "automatic" } });
      const code = out.code
        .replace(/^\s*import\s+["'][^"']+\.css["'];?\s*$/gm, "")
        .replace(/(from\s+)["']([^"']+)["']/g, (_m, kw, spec) => {
          if (STUBS[spec]) return `${kw}"${STUBS[spec]}"`;
          if (spec.endsWith(".jsx")) return `${kw}"${COMPONENT_STUB}"`;
          if (spec.startsWith(".")) return `${kw}"${fileUrl(resolve(dirname(PAGE), spec))}"`;
          return `${kw}"${fileUrl(require.resolve(spec))}"`;
        });
      assert.doesNotMatch(code, /^\s*import\s+["'][^"']+\.css["']/m, "HARNESS: a CSS import survived");
      return import(dataUrl(code));
    })();
  }
  return pagePromise;
}

async function renderClassicBeforeAnyRead() {
  const mod = await loadPage();
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(React.createElement(mod.default));
}

const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

/** Measured: linked, worker offline. */
const OFFLINE = { workspace: { cli_linked: true, worker_online: false } };
/** Measured: everything the page's clearance asks for. */
const OPERATIONAL = {
  workspace: {
    cli_linked: true,
    worker_online: true,
    claude_code_connected: true,
    repos_registered: 1,
    watched_repos: ["acme/app"],
    work_claimable: true,
  },
};

/** A client whose `workspace` answer is `answer(body)`; status >= 300 is thrown
 *  the way supabase-os-client.js throws it. */
function clientAnswering(answer) {
  return {
    platform: "supabase",
    functions: {
      async invoke(_name, body) {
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

// ── 1 + 2. The page itself, classic branch, before any read ───────────────

test("before anything was read, classic setup says neither 'saved' nor 'offline' — it says not measured", async () => {
  const html = text(await renderClassicBeforeAnyRead());
  assert.ok(html.includes("2 · First Objective"), `HARNESS: the classic branch did not render: ${html.slice(0, 400)}`);
  assert.ok(!html.includes("Your objective is saved"),
    "the First Objective step says the objective is saved before anything was typed or createObjective ran");
  assert.ok(!html.includes("This machine is offline"),
    "a Mac nobody measured (health=null) is called offline");
  assert.ok(html.includes("This machine has not been measured."),
    "the unmeasured state is not said — companyMacState(null).detail is missing");
  assert.ok(!/name the company/i.test(html), "a client nobody has read is offered a rename");
});

// ── the helpers the page speaks through ─────────────────────────────────

test("'Your objective is saved' only after a save; before one, the user is asked to record it", async () => {
  const { setupMac, setupSays } = await loadPage();
  assert.equal(typeof setupSays, "function", "OnboardingSetup.jsx exports no setupSays — the sentences are inline again");
  const mac = setupMac(OFFLINE, "");
  assert.equal(mac.id, "paused", "HARNESS: the offline fixture is not offline");
  const before = setupSays({ mac, objectiveSaved: false, platform: "supabase" });
  assert.ok(!before.objective.includes("saved"), `unsaved objective called saved: ${before.objective}`);
  assert.match(before.objective, /Record an objective now; nothing can start while this machine is offline/);
  const after = setupSays({ mac, objectiveSaved: true, platform: "supabase" });
  assert.match(after.objective, /Your objective is saved\./);
  assert.match(after.objective, /Nothing can start while this machine is offline/);
});

test("unmeasured and unreadable are not offline; a measured offline Mac is", async () => {
  const { setupMac, setupSays } = await loadPage();
  for (const [h, err] of [[null, ""], [{ error: "boom" }, ""], [OPERATIONAL, "status 503"]]) {
    const mac = setupMac(h, err);
    assert.equal(mac.id, "unknown", `${JSON.stringify(h)} / ${err} is not unknown: ${mac.id}`);
    const s = setupSays({ mac, objectiveSaved: false, platform: "supabase" });
    const all = `${s.objective} ${s.footer || ""}`;
    assert.doesNotMatch(all, /offline/i, `an unmeasured Mac is called offline: ${all}`);
    assert.ok(all.includes(mac.detail), `the measured detail is not said: ${all}`);
  }
  const off = setupSays({ mac: setupMac(OFFLINE, ""), objectiveSaved: false, platform: "base44" });
  assert.match(off.footer, /This machine is offline\./);
  const ready = setupSays({ mac: setupMac(OPERATIONAL, ""), objectiveSaved: false, platform: "supabase" });
  assert.equal(ready.footer, null);
  assert.match(ready.objective, /This machine is online, so the company can start/);
});

test("the Supabase plane is never told 'You can name the company' — it has no rename", async () => {
  const { setupMac, setupSays } = await loadPage();
  for (const h of [OFFLINE, null, { workspace: { cli_linked: false } }]) {
    const s = setupSays({ mac: setupMac(h, ""), objectiveSaved: false, platform: "supabase" });
    assert.doesNotMatch(`${s.objective} ${s.footer || ""}`, /name the company/i, JSON.stringify(h));
  }
  const unknownPlane = setupSays({ mac: setupMac(OFFLINE, ""), objectiveSaved: false, platform: null });
  assert.doesNotMatch(unknownPlane.footer, /name the company/i, "an unread plane is offered a rename");
});

// ── 3. The repository pill ──────────────────────────────────────────────

test("a registered row GitHub could not read is 'Registered', not 'Observed'", async () => {
  const { repoPill } = await loadPage();
  assert.equal(typeof repoPill, "function", "OnboardingSetup.jsx exports no repoPill");
  const reg = { workspace: { repos_registered: 1, github_connected: false } };
  const unread = repoPill(reg, [{ full_name: "acme/app", observed_at: null }]);
  assert.match(unread.label, /^Registered/);
  assert.doesNotMatch(unread.label, /Observed/);
  assert.equal(unread.ok, false);
  assert.equal(unread.label, "Registered — not read");
  const read = repoPill(reg, [{ full_name: "acme/app", observed_at: "2026-10-08T00:00:00Z" }]);
  assert.equal(read.label, "Observed");
  assert.equal(read.ok, true);
  /* Rows never read are not "not read": that is a claim about GitHub's answer. */
  const rowsUnread = repoPill(reg, null);
  assert.equal(rowsUnread.label, "Registered");
  assert.equal(repoPill({ workspace: { repos_registered: 0, github_connected: true } }, []).label, "Register a repo");
  assert.equal(repoPill({ workspace: { repos_registered: 0, github_connected: false } }, null).label, "Not connected");
  assert.equal(repoPill(null, null).label, "Unknown", "health nobody read is called Not connected");
});

// ── 4. The health poll ──────────────────────────────────────────────────

test("a rejected health read is caught into an error — zero unhandled rejections, the action not failed", async () => {
  const { rereadHealth } = await loadPage();
  const { invoke } = await import(fileUrl(join(ROOT, "src/lib/api.js")));
  assert.equal(typeof rereadHealth, "function", "OnboardingSetup.jsx exports no rereadHealth");
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on("unhandledRejection", onUnhandled);
  try {
    const client = clientAnswering(() => ({ status: 503, body: { error: "health could not be read" } }));
    const errors = [];
    const healths = [];
    /* Fired the way setInterval fires it: not awaited. */
    rereadHealth(invoke, client, "w1", { onHealth: (h) => healths.push(h), onError: (e) => errors.push(e) });
    const ok = await rereadHealth(invoke, client, "w1", { onHealth: (h) => healths.push(h), onError: (e) => errors.push(e) });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ok, false);
    assert.equal(errors.length, 2);
    assert.match(errors[0], /health could not be read/);
    assert.equal(healths.length, 0);
    /* A 200 that carries `error` is a failed read too, not a health payload. */
    const errBody = clientAnswering(() => ({ error: "nope" }));
    assert.equal(await rereadHealth(invoke, errBody, "w1", { onHealth: (h) => healths.push(h), onError: (e) => errors.push(e) }), false);
    assert.equal(healths.length, 0);
    const good = clientAnswering(() => OFFLINE);
    assert.equal(await rereadHealth(invoke, good, "w1", { onHealth: (h) => healths.push(h), onError: (e) => errors.push(e) }), true);
    assert.deepEqual(healths, [OFFLINE]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  assert.equal(unhandled, 0, "a failed health read escaped as an unhandled rejection");
});

test("the poll keeps running for a linked Mac whose worker is offline, and stops only on Operational", async () => {
  const { healthPollWanted } = await loadPage();
  assert.equal(typeof healthPollWanted, "function", "OnboardingSetup.jsx exports no healthPollWanted");
  assert.equal(healthPollWanted({ workspace: { cli_linked: true, worker_online: false } }, ""), true);
  assert.equal(healthPollWanted(null, ""), true);
  assert.equal(healthPollWanted(OPERATIONAL, ""), false);
  assert.equal(healthPollWanted(OPERATIONAL, "status 503"), true, "a failed re-read stopped the poll");
});

// ── wiring: the component speaks through the helpers ─────────────────────

test("the component routes its sentences, pill, poll and re-reads through the helpers", () => {
  const code = blankComments(SRC);
  assert.match(code, /const \[objectiveSaved, setObjectiveSaved\] = useState\(false\)/);
  const create = code.indexOf("await createObjective(");
  assert.ok(create > 0, "HARNESS: createObjective call not found");
  const saved = code.indexOf("setObjectiveSaved(true)", create);
  const errCheck = code.indexOf("if (res?.error) throw", create);
  assert.ok(errCheck > create && saved > errCheck,
    "objectiveSaved is set somewhere other than after a non-error createObjective answer");
  assert.match(code, /setupSays\(\{ mac, objectiveSaved, platform: client\?\.platform/);
  assert.match(code, /\{says\.objective\}/, "the First Objective step does not render the measured sentence");
  assert.match(code, /\{says\.footer && \(/, "the footer does not render the measured sentence");
  assert.doesNotMatch(code, /" Your objective is saved\. Nothing can start/, "the unconditional 'saved' sentence is back");
  assert.match(code, /repoPill\(health, /);
  assert.match(code, /\{repo\.label\}/, "the repository pill does not render repoPill's label");
  assert.doesNotMatch(code, /repoReady \? "Observed"/, "the pill says Observed on a count again");
  assert.match(code, /healthPollWanted\(health, healthErr\)/);
  assert.doesNotMatch(code, /health\?\.workspace\?\.cli_linked\) return undefined/, "the poll stops on cli_linked again");
  assert.match(code, /rereadHealth\(invoke, client, workspaceId,/);
  for (const fn of ["mintCli", "connectGitPat", "registerRepo"]) {
    const at = code.indexOf(`async function ${fn}(`);
    assert.ok(at > 0, `HARNESS: ${fn} not found`);
    const body = code.slice(at, code.indexOf("\n  }\n", at));
    assert.match(body, /await rereadAfterAction\(\)/, `${fn} lets a failed re-read fail the action that succeeded`);
    assert.doesNotMatch(body, /await refreshHealth\(\)/, `${fn} still awaits a re-read inside its own try`);
  }
  const after = code.indexOf("async function rereadAfterAction(");
  assert.ok(after > 0, "no rereadAfterAction");
  assert.match(code.slice(after, after + 400), /try \{[\s\S]*refreshHealth\(\)[\s\S]*\} catch/);
  assert.match(code, /Status not re-read/);
});
