/**
 * A LATE CLIENT CLEARS ITS OWN TIMEOUT.
 *
 * THE DEFECT (src/pages/Login.jsx, before 2026-10-08): the door's boot effect
 * arms a 12 s timer that says "Sign-in client did not become ready.
 * Hard-refresh, or open the latest Cloudflare deploy." When connect() then
 * resolves at, say, 13 s, the effect enables the form (setClient) but nothing
 * takes that sentence back — so on a slow first load the /login door tells a
 * stranger their sign-in is broken, above a form that works.
 *
 * Now: the timer records that it fired, and once connect() resolves the door
 * clears the timer's sentence — only that sentence, never a different error
 * that was said in the meantime or after.
 *
 * EXECUTED: the boot effect's own body, sliced out of Login.jsx (from
 * `let cancelled = false;` to the effect's `}, [navigate, next]);`), together
 * with the plain-JavaScript door helpers above the component, run as a function
 * under node:test's mocked setTimeout with a fake connect() and fake state
 * setters. No JSX transform, no React: the setters keep the last value, and a
 * function argument is applied to the previous value as React would.
 * NOT VERIFIED HERE: a rendered page, a real network, a real Auth.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · Login.jsx before this change (the timer's sentence stays once the client
 *     is ready);
 *   · clear the error unconditionally once connect resolves (a link outcome or
 *     a backend's `why` said after the timer would still be kept — but an
 *     earlier, different error would be wiped; the "only its own sentence"
 *     case below catches that);
 *   · stop the timer from firing at all (the never-resolves case).
 */
import { it, mock, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const login = readFileSync(join(ROOT, "src/pages/Login.jsx"), "utf8");

/* The sentence exactly as the door says it. The first test proves Login.jsx
 * still says this, so a reworded timer cannot leave this file testing a
 * string nobody shows. */
const TIMER_SENTENCE = "Sign-in client did not become ready. Hard-refresh, or open the latest Cloudflare deploy.";

const DEPS = [
  "connect", "invoke", "goAfterAuth", "bindSessionUser", "next",
  "setBoot", "setErr", "setClient", "setPanel", "setLinkRefused",
  "setSignup", "setSignupWhy", "setInviteOnly",
];

async function loadBoot() {
  const helpersFrom = login.indexOf("const INVITE_ONLY_REFUSAL");
  const component = login.indexOf("export default function Login(");
  assert.ok(helpersFrom >= 0 && component > helpersFrom, "HARNESS: Login.jsx's door helpers are gone");
  const bodyFrom = login.indexOf("    let cancelled = false;", component);
  const bodyTo = login.indexOf("\n  }, [navigate, next]);", bodyFrom);
  assert.ok(bodyFrom > component && bodyTo > bodyFrom, "HARNESS: Login's boot effect is gone");
  const body = login.slice(bodyFrom, bodyTo);
  assert.match(body, /const link = await connect\(\);/, "HARNESS: the boot effect no longer awaits connect()");
  assert.match(body, /setClient\(link\.client\)/, "HARNESS: the boot effect no longer enables the form");
  const src = login.slice(helpersFrom, component)
    + `\nexport function boot({ ${DEPS.join(", ")} }) {\n${body}\n}\n`;
  return (await import(`data:text/javascript;base64,${Buffer.from(src).toString("base64")}`)).boot;
}

/** React-shaped state: a setter takes a value or an updater of the previous one. */
function door() {
  const state = {
    boot: "Connecting…", err: "", client: null, panel: "main", linkRefused: null,
    signup: "checking", signupWhy: "", inviteOnly: false,
  };
  const setter = (k) => (v) => { state[k] = typeof v === "function" ? v(state[k]) : v; };
  return {
    state,
    setBoot: setter("boot"), setErr: setter("err"), setClient: setter("client"),
    setPanel: setter("panel"), setLinkRefused: setter("linkRefused"),
    setSignup: setter("signup"), setSignupWhy: setter("signupWhy"), setInviteOnly: setter("inviteOnly"),
  };
}

/** A demo-mode client (no live session) and the plane's answer for it. */
const demoClient = () => ({ platform: "local", auth: {} });
const invokeOpen = async (_client, fn, body) => {
  assert.equal(fn, "auth-link");
  assert.equal(body.action, "signup_status");
  return { invite_only: false };
};

function start(boot, d, connect) {
  return boot({
    connect,
    invoke: invokeOpen,
    goAfterAuth: () => { throw new Error("a demo-mode door must not send them on"); },
    bindSessionUser: () => {},
    next: "/onboarding",
    ...d,
  });
}

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const resolvesAt = (ms, link) => () => new Promise((resolve) => setTimeout(() => resolve(link), ms));

describe("a late client clears its own timeout", () => {
  afterEach(() => mock.timers.reset());

  it("HARNESS: Login.jsx still says the timer sentence this file tests", () => {
    assert.ok(login.includes(TIMER_SENTENCE), "the timer's sentence changed — re-copy it here");
  });

  it("connect resolving at 13 s with a client: the timer's sentence is taken back and the form is enabled", async () => {
    const boot = await loadBoot();
    mock.timers.enable({ apis: ["setTimeout"] });
    const d = door();
    const client = demoClient();
    start(boot, d, resolvesAt(13000, { mode: "demo", client, login: null, why: "" }));

    mock.timers.tick(12000);
    await settle();
    assert.equal(d.state.err, TIMER_SENTENCE, "HARNESS: the 12 s timer did not fire");
    assert.equal(d.state.client, null);

    mock.timers.tick(1000);
    await settle();
    assert.equal(d.state.client, client, "the late client never enabled the form");
    assert.equal(d.state.err, "",
      "the door still tells them the sign-in client did not become ready, above a form that is ready");
    assert.equal(d.state.boot, "");
    assert.equal(d.state.signup, "open");
  });

  it("connect that never resolves: the timer's sentence stays", async () => {
    const boot = await loadBoot();
    mock.timers.enable({ apis: ["setTimeout"] });
    const d = door();
    start(boot, d, () => new Promise(() => {}));

    mock.timers.tick(12000);
    await settle();
    mock.timers.tick(60000);
    await settle();
    assert.equal(d.state.err, TIMER_SENTENCE);
    assert.equal(d.state.client, null);
    assert.equal(d.state.boot, "");
  });

  it("a late client clears ONLY the timer's sentence: what the link said after it is kept", async () => {
    const boot = await loadBoot();
    mock.timers.enable({ apis: ["setTimeout"] });
    const d = door();
    const client = {
      platform: "local",
      auth: { linkOutcome: async () => ({ outcome: "expired", message: "This sign-in link has expired. Ask for a new one." }) },
    };
    start(boot, d, resolvesAt(13000, { mode: "demo", client, login: null, why: "" }));
    mock.timers.tick(13000);
    await settle();
    assert.equal(d.state.client, client);
    assert.equal(d.state.err, "This sign-in link has expired. Ask for a new one.");
  });

  it("a late client clears ONLY the timer's sentence: an earlier, different error is kept", async () => {
    const boot = await loadBoot();
    mock.timers.enable({ apis: ["setTimeout"] });
    const d = door();
    const EARLIER = "Could not reach the backend: socket hang up";
    d.setErr(EARLIER); // said before the timer fired; the timer keeps it (prev || …)
    const client = demoClient();
    start(boot, d, resolvesAt(13000, { mode: "demo", client, login: null, why: "" }));
    mock.timers.tick(12000);
    await settle();
    assert.equal(d.state.err, EARLIER, "HARNESS: the timer overwrote an earlier error");
    mock.timers.tick(1000);
    await settle();
    assert.equal(d.state.client, client);
    assert.equal(d.state.err, EARLIER, "the late client wiped an error that was not the timer's");
  });

  it("a late connect with no client says why, not the timer's sentence", async () => {
    const boot = await loadBoot();
    mock.timers.enable({ apis: ["setTimeout"] });
    const d = door();
    start(boot, d, resolvesAt(13000, { mode: "demo", client: null, login: null, why: "Supabase is not configured." }));
    mock.timers.tick(13000);
    await settle();
    assert.equal(d.state.client, null);
    assert.equal(d.state.err, "Supabase is not configured.");
    assert.equal(d.state.signup, "unreachable");
  });

  it("connect resolving before 12 s: the timer never speaks", async () => {
    const boot = await loadBoot();
    mock.timers.enable({ apis: ["setTimeout"] });
    const d = door();
    const client = demoClient();
    start(boot, d, resolvesAt(5000, { mode: "demo", client, login: null, why: "" }));
    mock.timers.tick(5000);
    await settle();
    mock.timers.tick(30000);
    await settle();
    assert.equal(d.state.client, client);
    assert.equal(d.state.err, "");
  });
});
