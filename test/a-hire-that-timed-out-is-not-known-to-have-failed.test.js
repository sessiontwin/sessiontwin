/**
 * "NOT HIRED" ABOUT A HIRE NOBODY KNOWS THE OUTCOME OF.
 *
 * `hire_agent` writes the employee, its skills, its grants and its first work
 * — five to ten writes — and on a loaded plane that passes the 60 s ceiling
 * `fetchJsonWithTimeout` puts on every Edge call. The client then throws its
 * own §38 sentence: "…the request was stopped, so nothing here is known to
 * have succeeded or failed." `handleHire` put that sentence into the dialog
 * under the bold heading **Not hired**, re-enabled Hire, and the next click
 * minted a fresh `hire-<uuid>` key. The employee may well have been written:
 * a paid company got a second identical person, a free one was refused with
 * "Free plan: 1 employee" about the hire the page had just said did not
 * happen.
 *
 * The outcome is Unknown, and the dialog now says so: headed "Not known
 * whether hired", the roster is read again, Hire stays disabled until the user has
 * looked, and a retry of the same offer carries the same key.
 *
 * THIS DRIVES THE REAL CHAIN. The timeout is the one `fetchJsonWithTimeout`
 * throws (reached through `supabaseAuthFetch`, the exported door onto it),
 * wrapped by the real `invoke()`, sent by the real `hireAgent`, caught by the
 * real `handleHire` body lifted out of `OS.runtime.jsx`, and shown by the
 * real error block and Hire button lifted out of `HirePanel.jsx`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { supabaseAuthFetch } from "../src/lib/supabase-os-client.js";
import * as osApi from "../src/lib/os-api.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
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

/** A client whose workspace call never answers, stopped by the real deadline. */
function hangingClient(keys) {
  const origFetch = globalThis.fetch;
  return {
    functions: {
      async invoke(_name, data) {
        keys.push(data.hire_request_id);
        globalThis.fetch = (_u, init) => new Promise((_res, rej) => {
          init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
        });
        try {
          await supabaseAuthFetch(20)("https://plane.invalid/workspace", {});
        } finally {
          globalThis.fetch = origFetch;
        }
        throw new Error("unreachable: the hung call answered");
      },
    },
  };
}

/** The step-3 error block and action row of HirePanel, rendered to markup. */
async function renderOfferFooter(props) {
  const panel = read("src/components/os/HirePanel.jsx");
  const from = panel.indexOf("{error && (");
  const to = panel.indexOf("</>", from);
  assert.ok(from > -1 && to > from, "the HirePanel error block moved");
  const block = panel.slice(from, to);
  const { transformWithOxc } = await import("vite");
  const names = Object.keys(props);
  const jsx = `export default function Footer({ ${names.join(", ")} }) { return (<>${block}</>); }`;
  const out = await transformWithOxc(jsx, "footer.jsx", { jsx: { runtime: "automatic" } });
  const code = out.code.replace(
    /from "react\/jsx-runtime"/g,
    `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
  );
  const mod = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(mod.default(props));
}

test("a hire whose request timed out is Unknown: not headed 'Not hired', roster re-read, Hire held, same key on retry", async () => {
  const keys = [];
  const loads = [];
  let hireError = "";
  let unknown = false;
  const hireKeyRef = { current: null };
  const names = [
    "client", "workspaceId", "setHireError", "setHireBusy", "hireAgent", "setToast", "load",
    "resolveHireFirstWork", "connectionHealth", "startMachineMission", "setHire", "goSection",
    "openEmployeeChat", "draftHireHello", "hireKeyRef", "setHireUnknown", "hireOutcomeUnknown",
  ];
  // eslint-disable-next-line no-new-func
  const handleHire = new Function(...names, `return (${hookBody(read("src/pages/OS.runtime.jsx"), "const handleHire = useCallback(")});`)(
    hangingClient(keys), "ws-1", (e) => { hireError = e; }, () => {}, osApi.hireAgent, () => {},
    async () => { loads.push("roster"); return {}; },
    () => ({}), null, async () => ({}), () => {}, () => {}, () => {}, () => "",
    hireKeyRef, (v) => { unknown = v; }, osApi.hireOutcomeUnknown,
  );
  const offer = {
    display_name: "Jordan", role_title: "Software Engineer",
    department_id: "engineering", primary_mission_goal: "Own delivery",
  };

  await handleHire(offer);
  assert.match(hireError, /nothing here is known to have succeeded or failed/,
    "HARNESS: the timeout sentence did not reach the dialog");

  const html = await renderOfferFooter({
    error: hireError, outcomeUnknown: unknown, busy: false, blockedLive: null,
    setStep: () => {}, social: false, SOCIAL_ROLE_TITLE: "Social Media Manager",
    mission: "", dept: { id: "engineering", name: "Engineering" }, repo: "", name: "Jordan",
    role: "Software Engineer", asLead: false, executorForDept: () => undefined,
    BLOCKED_LIVE_EXECUTORS: new Set(), onBlocked: () => {}, blockedExecutorHonesty: () => null,
    onHired: () => {},
  });
  assert.doesNotMatch(html, /<strong>Not hired<\/strong>/,
    `a hire nobody knows the outcome of is headed "Not hired":\n${html}`);
  assert.match(html, /Not known whether hired/, html);
  assert.match(html, /<button[^>]*class="btn btn-gold"[^>]*disabled=""/,
    `Hire is re-enabled after an Unknown outcome, so the next click can hire a second person:\n${html}`);
  assert.ok(loads.length >= 1, "the roster was not read again after an Unknown hire");

  await handleHire(offer);
  assert.equal(keys.length, 2, "HARNESS: the retry did not reach the plane");
  assert.equal(keys[0], keys[1],
    `a retry of one offer sent two different idempotency keys: ${JSON.stringify(keys)}`);
});

test("a hire the plane answered with a refusal is still 'Not hired', and its key is not reused", async () => {
  const keys = [];
  let hireError = "";
  let unknown = false;
  const hireKeyRef = { current: null };
  const refusingClient = {
    functions: {
      async invoke(_name, data) {
        keys.push(data.hire_request_id);
        throw Object.assign(new Error("Free plan: 1 employee."), { response: { data: { error: "Free plan: 1 employee." }, status: 402 } });
      },
    },
  };
  const names = [
    "client", "workspaceId", "setHireError", "setHireBusy", "hireAgent", "setToast", "load",
    "resolveHireFirstWork", "connectionHealth", "startMachineMission", "setHire", "goSection",
    "openEmployeeChat", "draftHireHello", "hireKeyRef", "setHireUnknown", "hireOutcomeUnknown",
  ];
  // eslint-disable-next-line no-new-func
  const handleHire = new Function(...names, `return (${hookBody(read("src/pages/OS.runtime.jsx"), "const handleHire = useCallback(")});`)(
    refusingClient, "ws-1", (e) => { hireError = e; }, () => {}, osApi.hireAgent, () => {},
    async () => ({}), () => ({}), null, async () => ({}), () => {}, () => {}, () => {}, () => "",
    hireKeyRef, (v) => { unknown = v; }, osApi.hireOutcomeUnknown,
  );
  const offer = { display_name: "Jordan", role_title: "Software Engineer", department_id: "engineering" };
  await handleHire(offer);
  assert.equal(unknown, false, "a refusal the plane answered is a known outcome");
  const html = await renderOfferFooter({
    error: hireError, outcomeUnknown: unknown, busy: false, blockedLive: null,
    setStep: () => {}, social: false, SOCIAL_ROLE_TITLE: "Social Media Manager",
    mission: "", dept: { id: "engineering", name: "Engineering" }, repo: "", name: "Jordan",
    role: "Software Engineer", asLead: false, executorForDept: () => undefined,
    BLOCKED_LIVE_EXECUTORS: new Set(), onBlocked: () => {}, blockedExecutorHonesty: () => null,
    onHired: () => {},
  });
  assert.match(html, /<strong>Not hired<\/strong>/, html);
  assert.doesNotMatch(html, /<button[^>]*class="btn btn-gold"[^>]*disabled=""/, html);
  await handleHire(offer);
  assert.notEqual(keys[0], keys[1], "an answered hire's key was carried into the next attempt");
});
