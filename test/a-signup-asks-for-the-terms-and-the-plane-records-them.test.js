/**
 * A SIGN-UP ASKS FOR THE TERMS, AND THE PLANE RECORDS THEM — legal audit
 * 2026-11-13, L-03.
 *
 * THE DEFECT: src/pages/Login.jsx asked for no agreement and linked neither
 * the Terms nor the Privacy Policy. Every way to create an account — the magic
 * link, Continue with Google, Create account — went straight through.
 *
 * WHAT IS EXECUTED: `termsGate`, the plain-JavaScript decision every signed-in
 * path asks before `goAfterAuth(next)`, sliced out of Login.jsx (no JSX
 * transform under `node --test`, the method signup-opens-when-the-plane-says-
 * open.test.js uses) and run against fake clients. WHAT IS READ AS TEXT: that
 * the box is unticked, says what counsel will review, links both documents,
 * and that each account-creating control is disabled AND refuses in its
 * handler until it is ticked; that every `goAfterAuth(next)` after a session
 * is behind `termsSettled`.
 *
 * THE DISTINGUISHING OBSERVABLES: with the plane saying "not accepted" and the
 * box ticked, a `terms_acceptance` op "record" call with `accepted: true` is
 * made and the user goes on only if it answered ok; with no tick, NO record call is
 * made and the user is asked (`ask`); a refused record keeps them (`refused`).
 *
 * NOT VERIFIED HERE: a rendered page in a browser, a real Google round trip,
 * and the plane under Deno (NOT_MEASURED on this machine).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { blankComments } from "./tests-source-block.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const login = readFileSync(join(ROOT, "src/pages/Login.jsx"), "utf8");
// The one comment blanker (test/tests-source-block.js), JSX comments included.
const code = blankComments(login);

async function loadGate() {
  const start = login.indexOf("const TERMS_URL");
  const fn = login.indexOf("async function termsGate(");
  assert.ok(start > 0 && fn > start, "Login.jsx has no termsGate — nothing decides the Terms before the user is sent on");
  const end = login.indexOf("\n}\n", fn);
  assert.ok(end > fn, "HARNESS: could not find the end of termsGate");
  const src = login.slice(start, end + 3)
    + "\nexport { termsGate, rememberTermsAgreed, termsAgreedPending, TERMS_PENDING_KEY, TERMS_URL, PRIVACY_URL, TERMS_REQUIRED };\n";
  return import(`data:text/javascript;base64,${Buffer.from(src).toString("base64")}`);
}
const T = await loadGate();

function client({ platform = "supabase", status, record }) {
  const calls = [];
  const invoke = async (_c, fn, body) => {
    calls.push({ fn, body });
    if (body.op === "status") {
      if (status instanceof Error) throw status;
      return status;
    }
    if (body.op === "record") {
      if (record instanceof Error) throw record;
      return record;
    }
    throw new Error(`unexpected ${JSON.stringify(body)}`);
  };
  return { c: { platform }, invoke, calls };
}

describe("termsGate, executed", () => {
  it("already agreed to the current documents: goes on, recorded, marker cleared, nothing written", async () => {
    const f = client({ status: { ok: true, accepted: true } });
    const g = await T.termsGate({ client: f.c, invoke: f.invoke, pending: true });
    assert.deepEqual(g, { go: true, recorded: true, clear: true });
    assert.deepEqual(f.calls.map((x) => x.body.op), ["status"]);
  });

  it("not yet, and the user ticked the box: records, then goes on", async () => {
    const f = client({ status: { ok: true, accepted: false }, record: { ok: true } });
    const g = await T.termsGate({ client: f.c, invoke: f.invoke, pending: true });
    assert.deepEqual(g, { go: true, recorded: true, clear: true });
    assert.deepEqual(f.calls[1], { fn: "workspace", body: { action: "terms_acceptance", op: "record", accepted: true } });
  });

  it("not yet, and no tick in this browser (an invite link, another browser): asked, nothing recorded", async () => {
    const f = client({ status: { ok: true, accepted: false }, record: { ok: true } });
    const g = await T.termsGate({ client: f.c, invoke: f.invoke, pending: false });
    assert.deepEqual(g, { ask: true });
    assert.equal(f.calls.filter((x) => x.body.op === "record").length, 0, "an acceptance was recorded that the user never gave");
  });

  it("a record the plane refused or could not make keeps them on the door, with the reason", async () => {
    for (const record of [{ ok: false, error: "Your agreement to the Terms could not be recorded just now." }, new Error("503"), {}]) {
      const f = client({ status: { ok: true, accepted: false }, record });
      const g = await T.termsGate({ client: f.c, invoke: f.invoke, pending: true });
      assert.ok(typeof g.refused === "string" && g.refused.length > 0, `went on after record answered ${JSON.stringify(record)}`);
      assert.notEqual(g.go, true);
    }
  });

  it("THE NAMED FAIL-OPEN: a plane that cannot answer lets them through UNRECORDED and says why", async () => {
    for (const status of [new Error("unknown action: terms_acceptance"), { ok: false }, null, { ok: true }]) {
      const f = client({ status });
      const g = await T.termsGate({ client: f.c, invoke: f.invoke, pending: true });
      assert.equal(g.go, true);
      assert.equal(g.recorded, false, "an unanswered question was reported as recorded");
      assert.notEqual(g.clear, true, "the tick was forgotten although nothing was recorded — the next sign-in could not record it");
      assert.ok(g.why, "the fail-open does not say why");
    }
  });

  it("the Base44 plane has no such action: through, unrecorded, never asked", async () => {
    const f = client({ platform: "base44", status: { ok: true, accepted: false } });
    const g = await T.termsGate({ client: f.c, invoke: f.invoke, pending: true });
    assert.equal(g.recorded, false);
    assert.equal(f.calls.length, 0);
  });

  it("the marker is written, read and cleared, and a browser that keeps nothing is not a tick", () => {
    const mem = new Map();
    const store = { setItem: (k, v) => mem.set(k, v), getItem: (k) => mem.get(k) ?? null, removeItem: (k) => mem.delete(k) };
    assert.equal(T.termsAgreedPending(store), false);
    T.rememberTermsAgreed(true, store);
    assert.equal(T.termsAgreedPending(store), true);
    T.rememberTermsAgreed(false, store);
    assert.equal(T.termsAgreedPending(store), false);
    const broken = { setItem() { throw new Error("quota"); }, getItem() { throw new Error("denied"); }, removeItem() { throw new Error("x"); } };
    assert.doesNotThrow(() => T.rememberTermsAgreed(true, broken));
    assert.equal(T.termsAgreedPending(broken), false);
    assert.equal(T.termsAgreedPending(null), false);
  });
});

describe("the box, as written", () => {
  it("starts unticked on every load", () => {
    assert.match(code, /const \[agreed, setAgreed\] = useState\(false\);/, "the agreement box is not unticked by default");
  });

  it("says the agreed sentence and links both documents, however the JSX is wrapped", () => {
    assert.equal(T.TERMS_URL, "/legal/terms.html");
    assert.equal(T.PRIVACY_URL, "/legal/privacy-policy.html");
    const main = code.slice(code.indexOf('{panel === "main" && ('), code.indexOf('{panel === "otp" && ('));
    const label = main.slice(main.indexOf('<label htmlFor="agree-terms"'), main.indexOf("</label>", main.indexOf('<label htmlFor="agree-terms"')));
    assert.ok(label.length > 0, "the main panel has no agreement box");
    assert.match(label, /type="checkbox" checked=\{agreed\}/);
    assert.match(label, /href=\{TERMS_URL\}/);
    assert.match(label, /href=\{PRIVACY_URL\}/);
    /* Rule 9: the sentence is checked after the markup is removed and the
     * whitespace collapsed, so a re-wrap cannot defeat it — and a reworded
     * claim can. */
    const text = label.replace(/<[^>]+>/g, " ").replace(/\{" "\}/g, " ").replace(/\{[^}]*\}/g, " ").replace(/\s+/g, " ").replace(/ \./g, ".").trim();
    assert.match(text, /I agree to the Terms of Service and have read the Privacy Policy\./);
  });

  for (const [name, re] of [
    /* The magic-link button is the main form's submit button since QA-30 (Enter submits):
     * it carries the gate itself, and the form routes a submit from the email field to onMagic. */
    ["Email me a magic link", /<button type="submit"[^>]*\n?\s*disabled=\{!client \|\| busy \|\| !agreed\}>\s*\n?\s*\{busy \? "Sending…" : "Email me a magic link"\}/],
    ["Continue with Google", /disabled=\{!client \|\| !agreed\}\s*onClick=\{\(\) => \(agreed \? client\?\.auth\.loginWithProvider\("google", nextAbs\) : setErr\(TERMS_REQUIRED\)\)\}/],
    ["Create account", /disabled=\{busy \|\| !agreed\} onClick=\{onSignup\}/],
  ]) {
    it(`${name} is disabled until the user ticks it`, () => assert.match(code, re, `${name} can be pressed with the box unticked`));
  }

  it("a submit of the main form reaches onMagic only through the box's own guard", () => {
    const at = code.indexOf("function onMainSubmit(");
    const body = code.slice(at, code.indexOf("\n  }\n", at));
    assert.match(body, /return onMagic\(\);/, "the main form no longer routes to onMagic");
    assert.match(code, /<form onSubmit=\{onMainSubmit\} noValidate>/, "the main panel is no longer the onMainSubmit form");
  });

  it("Sign in with a password is not gated: it opens only an account that exists", () => {
    assert.match(code, /disabled=\{busy\} onClick=\{onPasswordLogin\}/);
  });

  for (const fn of ["onMagic", "onSignup"]) {
    it(`${fn} refuses before it asks anything of Auth`, () => {
      const at = code.indexOf(`async function ${fn}(`);
      const body = code.slice(at, code.indexOf("\n  }\n", at));
      const refuse = body.indexOf("if (!agreed) return setErr(TERMS_REQUIRED);");
      assert.ok(refuse > 0, `${fn} does not refuse an unticked box itself — a disabled attribute is the only guard`);
      for (const call of ["client.auth.", "signUpThroughThePlane(", "invoke("]) {
        const first = body.indexOf(call);
        if (first > 0) assert.ok(refuse < first, `${fn} calls ${call} before checking the box`);
      }
    });
  }
});

describe("wired: no signed-in path reaches the app around the Terms", () => {
  it("every goAfterAuth(next) after a session is behind termsSettled, except the localhost token door", () => {
    const sites = [...code.matchAll(/goAfterAuth\(next\)/g)].map((m) => m.index);
    assert.ok(sites.length >= 6, `HARNESS: only ${sites.length} goAfterAuth(next) sites found`);
    const devAt = code.indexOf("async function onDevToken(");
    const devEnd = code.indexOf("\n  }\n", devAt);
    for (const at of sites) {
      if (at > devAt && at < devEnd) continue;
      const before = code.slice(Math.max(0, at - 160), at);
      assert.match(before, /termsSettled\([^)]*\)\)?\)?\s*(return;\s*)?$|termsSettled\([^)]*\)\) goAfterAuth\(next\)$|termsSettled\([^)]*\)\)\s*$/,
        `a path sends them on without the Terms question: …${code.slice(at - 120, at + 20).replace(/\s+/g, " ")}`);
    }
  });

  it("termsSettled asks termsGate with this browser's tick, and stays on the terms panel otherwise", () => {
    const at = code.indexOf("async function termsSettled(");
    const body = code.slice(at, code.indexOf("\n  }\n", at));
    assert.match(body, /termsGate\(\{ client: c, invoke, pending: termsAgreedPending\(store\) \}\)/);
    assert.match(body, /if \(gate\.go\) \{[\s\S]*return true;/);
    assert.match(body, /setPanel\("terms"\)/);
    assert.match(body, /return false;/);
    assert.doesNotMatch(body, /goAfterAuth/, "termsSettled sends them on itself — the call site cannot tell");
  });

  it("the terms panel has its own unticked box and records before going on", () => {
    const panel = code.slice(code.indexOf('{panel === "terms" && ('), code.indexOf('{panel === "sent" && ('));
    assert.match(panel, /type="checkbox" checked=\{agreed\}/);
    assert.match(panel, /disabled=\{busy \|\| !agreed\} onClick=\{onAgreeAndContinue\}/);
    const agree = code.slice(code.indexOf("async function onAgreeAndContinue("), code.indexOf("function onAgreeChange("));
    assert.match(agree, /rememberTermsAgreed\(true, termsStore\(\)\);\s*if \(await termsSettled\(client\)\) goAfterAuth\(next\);/);
  });

  it("a load with no session forgets an earlier tick", () => {
    assert.match(code, /if \(link\.mode !== "live"\) rememberTermsAgreed\(false, termsStore\(\)\);/);
  });
});
