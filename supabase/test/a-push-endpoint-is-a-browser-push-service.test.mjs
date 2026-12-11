/**
 * A PUSH ENDPOINT IS A BROWSER PUSH SERVICE, NOT ANY HTTPS URL (SEC-25).
 *
 * `register_push` accepted any URL matching `^https://`, and every approval
 * later fans out a POST to each stored endpoint from the plane's network: an
 * owner, or their CLI token, could aim the plane at any host (blind SSRF).
 *
 * Three layers, three guards:
 *   1. the predicate `isKnownPushServiceEndpoint` (_shared/web-push.ts);
 *   2. the REAL workspace handler under Deno — a refused endpoint is a 400
 *      naming `push_service_not_allowed` and writes no row; a real FCM / Mozilla
 *      / Apple / WNS endpoint registers.
 *   3. the FAN-OUT, at send time — a row already stored on a host off the
 *      list (written before the check above, or by any other path) is never
 *      fetched: skipped, counted, and logged without its address.
 *
 * Distinguishing observables: status and rows for an internal / attacker URL
 * (base: 200 and 1 row; now: 400 and 0 rows); the URLs the fan-out fetches
 * for a stored internal endpoint (base: it is fetched; now: only the FCM one).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { webcrypto } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const wp = await import(pathToFileURL(join(REPO_ROOT, "supabase", "functions", "_shared", "web-push.ts")).href);

const ALLOWED = [
  "https://fcm.googleapis.com/fcm/send/abc:APA91b",
  "https://updates.push.services.mozilla.com/wpush/v2/gAAAAA",
  "https://web.push.apple.com/QGuQyavXutnMH",
  "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
  "https://FCM.googleapis.com/fcm/send/upper-case-host",
];
const REFUSED = [
  "https://169.254.169.254/latest/meta-data/",
  "https://localhost/x",
  "https://127.0.0.1/x",
  "https://push.example/x",
  "https://evil.example/fcm.googleapis.com/x",
  "https://fcm.googleapis.com.evil.example/x",
  "https://evilnotify.windows.com/x",
  "https://notify.windows.com.evil.example/x",
  "https://notify.windows.com/x", // the bare suffix is not a WNS host
  "https://fcm.googleapis.com:8443/fcm/send/x",
  "https://user:pw@fcm.googleapis.com/fcm/send/x",
  "http://fcm.googleapis.com/fcm/send/x",
  "https://sub.fcm.googleapis.com/x",
  "not a url",
  "",
  undefined,
];

describe("1 · the predicate", () => {
  it("is exported", () => {
    assert.equal(typeof wp.isKnownPushServiceEndpoint, "function",
      "web-push.ts has no push-service allow-list — any https URL is an endpoint");
  });
  for (const e of ALLOWED) {
    it(`accepts ${e}`, () => assert.equal(wp.isKnownPushServiceEndpoint(e), true));
  }
  for (const e of REFUSED) {
    it(`refuses ${JSON.stringify(e)}`, () => assert.equal(wp.isKnownPushServiceEndpoint?.(e), false));
  }
});

/* ───────────── 2 · the real handler under Deno ───────────── */

const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");
const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, dump } = fake;
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(BASE + "supabase/functions/workspace/index.ts?v=push-endpoint");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
const OWNER = "founder@example.com";
async function register(endpoint) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + OWNER },
    body: JSON.stringify({ action: "register_push", workspace_id: ws.id, endpoint, p256dh: "BKey", auth: "secret" }),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, reason: j?.reason ?? null, rows: dump("push_subscriptions").length };
}
const R = {
  metadata: await register("https://169.254.169.254/latest/meta-data/"),
  internal: await register("https://internal.example/hook"),
  lookalike: await register("https://fcm.googleapis.com.evil.example/x"),
  fcm: await register("https://fcm.googleapis.com/fcm/send/abc"),
  mozilla: await register("https://updates.push.services.mozilla.com/wpush/v2/abc"),
  apple: await register("https://web.push.apple.com/abc"),
  wns: await register("https://wns2-par02p.notify.windows.com/w/?token=abc"),
};
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "push-endpoint-"));
writeFileSync(join(dir, "probe.mjs"), PROBE);
let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

describe("2 · register_push through the real workspace handler", () => {
  it("the probe ran — deno is installed, or this layer proved nothing", () => {
    assert.ok(denoAvailable, "deno is not installed — this layer proved nothing (harness, not product)");
    for (const k of ["metadata", "internal", "lookalike", "fcm", "mozilla", "apple", "wns"]) {
      assert.ok(R && R[k], `${k} did not run`);
    }
  });
  for (const k of ["metadata", "internal", "lookalike"]) {
    it(`a ${k} URL is a 400 push_service_not_allowed and stores nothing`, () => {
      assert.equal(R[k].status, 400, JSON.stringify(R[k]));
      assert.equal(R[k].reason, "push_service_not_allowed");
      assert.equal(R[k].rows, 0, "a non-push-service endpoint was stored and will be POSTed to");
    });
  }
  for (const k of ["fcm", "mozilla", "apple", "wns"]) {
    it(`CONTROL: a real ${k} endpoint registers`, () => {
      assert.equal(R[k].status, 200, JSON.stringify(R[k]));
      assert.equal(R[k].rows, 1);
    });
  }
});

/* ───────────── 3 · the fan-out re-checks at send time ───────────── */

const VAPID = await (async () => {
  const keys = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await webcrypto.subtle.exportKey("jwk", keys.privateKey);
  const pub = new Uint8Array(await webcrypto.subtle.exportKey("raw", keys.publicKey));
  return { publicKey: wp.bytesToB64url(pub), privateKey: jwk.d, subject: "mailto:founder@example.test" };
})();
const readEnv = (name) => ({
  VAPID_PUBLIC_KEY: VAPID.publicKey,
  VAPID_PRIVATE_KEY: VAPID.privateKey,
  VAPID_SUBJECT: VAPID.subject,
})[name] || "";
const DEVICE_KEYS = await (async () => {
  const k = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return {
    p256dh: wp.bytesToB64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", k.publicKey))),
    auth: wp.bytesToB64url(webcrypto.getRandomValues(new Uint8Array(16))),
  };
})();
function storedRows(rows) {
  const db = {
    deleted: [],
    from() {
      return {
        update: () => ({ in: () => ({ eq: async () => ({ error: null }) }) }),
        select: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: rows, error: null }) }) }) }),
        delete: () => ({ in: async (_c, ids) => { db.deleted.push(...ids); return { error: null }; } }),
      };
    },
  };
  return db;
}
async function fanOut(rows) {
  const fetched = [];
  const lines = [];
  const realErr = console.error;
  console.error = (...a) => lines.push(a.map(String).join(" "));
  let out;
  const db = storedRows(rows);
  try {
    out = await wp.pushToWorkspace(db, "ws1", { schema: wp.PUSH_SCHEMA, title: "t", body: "b" }, {
      read: readEnv,
      fetchImpl: async (url) => { fetched.push(String(url)); return new Response("", { status: 201 }); },
    });
  } finally {
    console.error = realErr;
  }
  return { out, fetched, lines, deleted: db.deleted, publicAnswer: wp.publicFanout(out) };
}

const INTERNAL = "https://169.254.169.254/latest/meta-data/iam";
const FCM = "https://fcm.googleapis.com/fcm/send/real-device";

describe("3 · a stored endpoint off the list is never sent to (send-time check)", () => {
  it("a mixed fan-out fetches only the push-service endpoint, and says one was skipped", async () => {
    const r = await fanOut([{ id: "bad", endpoint: INTERNAL, ...DEVICE_KEYS }, { id: "good", endpoint: FCM, ...DEVICE_KEYS }]);
    assert.deepEqual(r.fetched, [FCM], `the fan-out fetched ${JSON.stringify(r.fetched)}`);
    assert.equal(r.out.sent, 1, JSON.stringify(r.publicAnswer));
    assert.equal(r.out.skipped, 1);
    assert.equal(r.publicAnswer.skipped, 1, "the public answer does not say a stored device was skipped");
    assert.equal(r.out.subscriptions, 2, "a skipped row is still a stored row");
    assert.deepEqual(r.deleted, [], "a skipped row is theirs to forget, not this sweep's");
  });

  it("the skip is logged once, and the log names no endpoint", async () => {
    const r = await fanOut([{ id: "bad", endpoint: INTERNAL, ...DEVICE_KEYS }]);
    const hits = r.lines.filter((l) => l.includes("push.endpoint_not_allowed"));
    assert.equal(hits.length, 1, `expected one skip line, got:\n${r.lines.join("\n")}`);
    assert.doesNotMatch(r.lines.join("\n"), /169\.254|meta-data/, "a log line carried the stored endpoint");
  });

  it("only off-list rows: nothing is fetched and the reason says why", async () => {
    const r = await fanOut([{ id: "bad", endpoint: INTERNAL, ...DEVICE_KEYS }, { id: "bad2", endpoint: "https://internal.example/hook", ...DEVICE_KEYS }]);
    assert.deepEqual(r.fetched, []);
    assert.equal(r.out.sent, 0);
    assert.equal(r.out.reason, "no_allowed_endpoint");
    assert.equal(wp.fanoutHttpStatus(r.out), 200, "the devices WERE read; none was eligible");
  });

  it("CONTROL: an all-FCM fan-out fetches every device and reports nothing skipped", async () => {
    const r = await fanOut([{ id: "a", endpoint: FCM + "-a", ...DEVICE_KEYS }, { id: "b", endpoint: FCM + "-b", ...DEVICE_KEYS }]);
    assert.equal(r.fetched.length, 2);
    assert.equal(r.out.sent, 2);
    assert.equal(r.publicAnswer.skipped, undefined);
  });
});
