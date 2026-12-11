/**
 * AN EXISTING SESSION AT THE OFFICE DOOR IS ASKED FOR THE TERMS — legal audit
 * 2026-11-13, L-03 (follow-up).
 *
 * THE DEFECT: `termsGate` ran only on the sign-in paths of src/pages/Login.jsx.
 * A browser that already held a session (signed in before the Terms box
 * existed, or in another tab) and went straight to /os was admitted by
 * `requireAuth` (src/lib/session.js) without the question ever being asked.
 *
 * THE FIX: `requireAuth` — the door /os, /settings and the other app pages
 * admit an existing session through — asks the plane the same question
 * (`workspace` `terms_acceptance`, op "status", via src/lib/terms-at-entry.js)
 * and sends a definite "not yet" to /login?next=<page>, whose boot runs
 * `termsSettled` and shows the Terms panel. Anything that is not an answer
 * keeps the documented fail-open: through, and said in the console.
 *
 * EXECUTED: `termsAtEntry` (plain module), and `requireAuth` itself, sliced
 * out of session.js and run with stubbed connect / invoke / location — the
 * method test/a-signup-asks-for-the-terms-and-the-plane-records-them.test.js
 * uses for termsGate. READ AS TEXT: /os enters through requireAuth("/os") and
 * swallows the redirect; Login's boot sends a live session through
 * termsSettled, so the redirect lands on the Terms panel.
 *
 * DISTINGUISHING OBSERVABLE: with the plane saying `accepted: false`,
 * requireAuth throws "redirecting to sign in" and sets location.href to
 * /login?next=%2Fos; before the fix it returned the session.
 *
 * NOT VERIFIED HERE: a rendered page in a browser, the plane under Deno
 * (NOT_MEASURED on this machine).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { blankComments } from "./tests-source-block.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { termsAtEntry } from "../src/lib/terms-at-entry.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

function plane({ platform = "supabase", status }) {
  const calls = [];
  const invoke = async (_c, fn, body) => {
    calls.push({ fn, body });
    if (status instanceof Error) throw status;
    return status;
  };
  return { client: { platform, auth: { me: async () => ({ email: "them@example.com" }) } }, invoke, calls };
}

describe("termsAtEntry, executed", () => {
  it("agreed to the current documents: through, asked once with the same action /login uses", async () => {
    const p = plane({ status: { ok: true, accepted: true } });
    assert.deepEqual(await termsAtEntry(p), { go: true });
    assert.deepEqual(p.calls, [{ fn: "workspace", body: { action: "terms_acceptance", op: "status" } }]);
  });
  it("not yet: asks", async () => {
    assert.deepEqual(await termsAtEntry(plane({ status: { ok: true, accepted: false } })), { ask: true });
  });
  it("FAIL-OPEN, named: the plane threw (no action, migration not pushed, network)", async () => {
    const r = await termsAtEntry(plane({ status: new Error("unknown action: terms_acceptance") }));
    assert.equal(r.go, true);
    assert.match(r.why, /could not say.*unknown action/);
  });
  it("FAIL-OPEN, named: an answer that is not an answer", async () => {
    for (const status of [null, {}, { ok: false, error: "relation does not exist" }, { ok: true }, { ok: true, accepted: "no" }]) {
      const r = await termsAtEntry(plane({ status }));
      assert.equal(r.go, true, JSON.stringify(status));
      assert.match(r.why, /without an answer/);
    }
  });
  it("a plane with no such action is not asked at all", async () => {
    const p = plane({ platform: "base44", status: { ok: true, accepted: false } });
    const r = await termsAtEntry(p);
    assert.equal(r.go, true);
    assert.equal(p.calls.length, 0);
  });
});

/* requireAuth, sliced out of session.js and run with its collaborators stubbed. */
function loadRequireAuth() {
  const src = read("src/lib/session.js");
  const start = src.indexOf("export async function requireAuth(");
  const end = src.indexOf("\nexport ", start + 10);
  assert.ok(start >= 0 && end > start, "HARNESS: requireAuth is gone from session.js");
  const body = src.slice(start, end).replace(/^export /, "");
  const names = ["connect", "devBypassEnabled", "bindSessionUser", "getWorkspaceId", "setWorkspaceId", "DEV_EMAIL", "DEV_WS_ID",
    "safeNext", "FOUNDER_HOME", "localLiveAllowed", "invoke", "termsAtEntry", "location", "console"];
  const make = new Function(...names, `${body}\nreturn requireAuth;`);
  return (deps) => make(...names.map((n) => deps[n]));
}
const makeRequireAuth = loadRequireAuth();

function door({ status, platform = "supabase" }) {
  const p = plane({ platform, status });
  const location = { href: "https://office.example/os", pathname: "/os", search: "", hash: "", hostname: "office.example" };
  const warned = [];
  const requireAuth = makeRequireAuth({
    connect: async () => ({ mode: "live", client: p.client, login: () => {} }),
    devBypassEnabled: () => false,
    bindSessionUser: () => {},
    getWorkspaceId: () => null,
    setWorkspaceId: () => {},
    DEV_EMAIL: "dev@example.com",
    DEV_WS_ID: "ws-dev",
    safeNext: (v, fallback) => (typeof v === "string" && v.startsWith("/") ? v : fallback),
    FOUNDER_HOME: "/os",
    localLiveAllowed: () => false,
    invoke: p.invoke,
    termsAtEntry,
    location,
    console: { warn: (m) => warned.push(m) },
  });
  return { requireAuth, location, warned, calls: p.calls };
}

describe("requireAuth asks an existing session about the Terms (the /os door), executed", () => {
  it("not yet agreed: sent to /login with /os as next, and not admitted", async () => {
    const d = door({ status: { ok: true, accepted: false } });
    await assert.rejects(d.requireAuth("/os"), /redirecting to sign in/);
    assert.equal(d.location.href, "/login?next=%2Fos");
    assert.equal(d.calls.length, 1);
  });

  it("agreed: admitted, nothing logged", async () => {
    const d = door({ status: { ok: true, accepted: true } });
    const auth = await d.requireAuth("/os");
    assert.equal(auth.me.email, "them@example.com");
    assert.equal(d.location.href, "https://office.example/os");
    assert.deepEqual(d.warned, []);
  });

  it("the plane cannot answer: admitted (the documented fail-open), and the console says so", async () => {
    const d = door({ status: new Error("relation \"terms_acceptances\" does not exist") });
    const auth = await d.requireAuth("/os");
    assert.ok(auth.client);
    assert.equal(d.location.href, "https://office.example/os");
    assert.equal(d.warned.length, 1);
    assert.match(d.warned[0], /Terms acceptance not checked at entry: .*terms_acceptances/);
  });

  it("another page keeps its own next: /settings comes back to /settings", async () => {
    const d = door({ status: { ok: true, accepted: false } });
    await assert.rejects(d.requireAuth("/settings"), /redirecting to sign in/);
    assert.equal(d.location.href, "/login?next=%2Fsettings");
  });
});

describe("the redirect lands where the Terms are asked", () => {
  it("/os enters through requireAuth(\"/os\") and treats the redirect as a redirect, not an error", () => {
    const os = blankComments(read("src/pages/OS.runtime.jsx"));
    assert.match(os, /await requireAuth\("\/os"\)/);
    assert.match(os, /e\?\.message !== "redirecting to sign in"/);
  });
  it("Login's boot sends a live session through termsSettled before goAfterAuth(next)", () => {
    const login = blankComments(read("src/pages/Login.jsx"));
    assert.match(login, /if \(await termsSettled\(link\.client\)\) goAfterAuth\(next\);/);
    assert.match(login, /setPanel\("terms"\)/);
  });
});
