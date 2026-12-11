/**
 * The buzz — Web Push for Needs You.
 *
 * The founder's success test is that their company pings their phone when it needs
 * their judgement and is silent when it does not. These tests hold the four ways
 * that could go wrong in a way the user would not see:
 *
 *   1. the table stores device secrets without fail-closed RLS;
 *   2. an unconfigured notifier reports a delivery it never made (§21 / §38);
 *   3. a failed push unwinds an approval that was already raised;
 *   4. the signing key, or a notification that talks like a Verdict, escapes.
 *
 * Nothing here touches the network or the clock. The crypto is exercised for
 * real — a receiver is implemented inline and decrypts what the sender wrote —
 * because a "web push" that produces bytes nobody can open is worse than none.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { webcrypto } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const readSite = (rel) => readFileSync(join(SITE, rel), "utf8");

const wp = await import(pathToFileURL(join(ROOT, "functions/_shared/web-push.ts")).href);

const MIGRATION = readdirSync(join(ROOT, "migrations"))
  .filter((f) => /_push_subscriptions\.sql$/.test(f))
  .sort()
  .pop();

const WORKSPACE_SRC = read("functions/workspace/index.ts");
const NOTIFY_SRC = read("functions/notify/index.ts");
const WEBPUSH_SRC = read("functions/_shared/web-push.ts");
const CLIENT_SRC = readSite("src/lib/push.js");

/** Comments may cite a rule; only code can break one. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const bytes = (...n) => new Uint8Array(n);
const utf8 = (s) => new TextEncoder().encode(s);
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/* ─────────────────────────── fixtures ─────────────────────────── */

/** A configured VAPID env whose halves genuinely belong together. */
let PAIR = null;
async function vapidPair() {
  const keys = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await webcrypto.subtle.exportKey("jwk", keys.privateKey);
  const publicKeyBytes = new Uint8Array(await webcrypto.subtle.exportKey("raw", keys.publicKey));
  return {
    publicKeyBytes,
    config: {
      publicKey: wp.bytesToB64url(publicKeyBytes),
      privateKey: jwk.d,
      subject: "mailto:founder@example.test",
    },
  };
}

async function vapidConfig() {
  PAIR = PAIR || await vapidPair();
  return PAIR.config;
}

function goodEnv(name) {
  const cached = PAIR?.config;
  if (!cached) throw new Error("call vapidConfig() before goodEnv");
  if (name === "VAPID_PUBLIC_KEY") return cached.publicKey;
  if (name === "VAPID_PRIVATE_KEY") return cached.privateKey;
  if (name === "VAPID_SUBJECT") return cached.subject;
  return "";
}
await vapidConfig();

/** A subscription row with real, well-formed client keys. */
const CLIENT_KEYS = await (async () => {
  const k = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return {
    p256dh: wp.bytesToB64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", k.publicKey))),
    auth: wp.bytesToB64url(webcrypto.getRandomValues(new Uint8Array(16))),
  };
})();

function sub(id) {
  return { id, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, ...CLIENT_KEYS };
}

/**
 * A subscription this test can DECRYPT.
 *
 * The fan-out's payload used to be hardcoded, so "what actually reaches the
 * device" could only be inferred from the source. It is a parameter now, which
 * is exactly the kind of change a source-text assertion cannot police — so the
 * tests below open the bytes and read them.
 */
const READABLE = await (async () => {
  const keys = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicBytes = new Uint8Array(await webcrypto.subtle.exportKey("raw", keys.publicKey));
  const authSecret = webcrypto.getRandomValues(new Uint8Array(16));
  return { keys, publicBytes, authSecret, p256dh: wp.bytesToB64url(publicBytes), auth: wp.bytesToB64url(authSecret) };
})();

function readableSub(id) {
  return {
    id,
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    p256dh: READABLE.p256dh,
    auth: READABLE.auth,
  };
}

/** RFC 8188 / 8291 in reverse: the notification the device would show. */
async function openPush(body) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const serverPub = body.slice(21, 21 + idlen);
  const ciphertext = body.slice(21 + idlen);
  const mac = async (key, data) => new Uint8Array(await webcrypto.subtle.sign(
    "HMAC",
    await webcrypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
    data,
  ));
  const expand = async (prk, info, len) => (await mac(prk, cat(info, bytes(1)))).slice(0, len);
  const shared = new Uint8Array(await webcrypto.subtle.deriveBits(
    {
      name: "ECDH",
      public: await webcrypto.subtle.importKey("raw", serverPub, { name: "ECDH", namedCurve: "P-256" }, true, []),
    },
    READABLE.keys.privateKey,
    256,
  ));
  const ikm = await expand(
    await mac(READABLE.authSecret, shared),
    cat(utf8("WebPush: info\0"), READABLE.publicBytes, serverPub),
    32,
  );
  const prk = await mac(salt, ikm);
  const cek = await expand(prk, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await expand(prk, utf8("Content-Encoding: nonce\0"), 12);
  const opened = new Uint8Array(await webcrypto.subtle.decrypt(
    { name: "AES-GCM", iv: nonce, tagLength: 128 },
    await webcrypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["decrypt"]),
    ciphertext,
  ));
  return JSON.parse(new TextDecoder().decode(opened.slice(0, -1)));
}

/** An objective the close path would have written: achieved, on real Verdicts. */
function achievedObjective(over = {}) {
  return {
    id: "o1",
    workspace_id: "ws1",
    statement: "Cut the Cursor seat count to what the team actually uses",
    status: "achieved",
    outcome_evidence: {
      verdict_ids: ["v-9f1", "v-9f2"],
      approval_id: null,
      closed_by: "advance-observe",
      closed_at: "2026-08-22T04:00:00.000Z",
    },
    ...over,
  };
}

/** The three supabase-js chains this module uses, and nothing else. */
function fakeDb(rows) {
  const db = {
    deleted: [],
    touched: [],
    from() {
      return {
        update: (patch) => ({
          in: (_col, ids) => ({
            eq: async (col, value) => {
              db.touched.push({ patch, ids, scope: [col, value] });
              return { error: null };
            },
          }),
        }),
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: async () => ({ data: rows, error: null }),
            }),
          }),
        }),
        delete: () => ({
          in: async (_col, ids) => {
            db.deleted.push(...ids);
            return { error: null };
          },
        }),
      };
    },
  };
  return db;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/* ─────────────────────────── 1. the table ─────────────────────────── */

describe("push_subscriptions is a table for secrets, closed by default", () => {
  it("the migration exists and sorts after the control plane it references", () => {
    assert.ok(MIGRATION, "no *_push_subscriptions.sql migration on disk");
    const all = readdirSync(join(ROOT, "migrations")).filter((f) => f.endsWith(".sql")).sort();
    const control = all.filter((n) => n.includes("control_plane"));
    assert.ok(control.length, "control_plane migration must exist — workspaces lives there");
    for (const dep of control) {
      assert.ok(MIGRATION > dep, `${MIGRATION} must sort after ${dep}`);
    }
  });

  it("creates the table with every column the delivery path reads", () => {
    const sql = read(`migrations/${MIGRATION}`);
    assert.match(sql, /create table if not exists public\.push_subscriptions/);
    for (const col of ["workspace_id", "endpoint", "p256dh", "auth", "created_at", "last_seen_at", "user_agent"]) {
      assert.match(sql, new RegExp(`\\n\\s+${col}\\b`), `column ${col} missing`);
    }
    assert.match(sql, /endpoint text not null unique/, "one browser must own one row");
    assert.match(
      sql,
      /references public\.workspaces \(id\) on delete cascade/,
      "a deleted workspace must not leave its devices reachable",
    );
  });

  it("enables RLS and denies anon AND authenticated, exactly like approvals", () => {
    const sql = read(`migrations/${MIGRATION}`);
    assert.match(sql, /alter table public\.push_subscriptions enable row level security/);
    assert.match(
      sql,
      /create policy push_subscriptions_anon_deny on public\.push_subscriptions[\s\S]{0,80}using \(false\) with check \(false\)/,
    );
    assert.match(
      sql,
      /create policy push_subscriptions_authenticated_deny on public\.push_subscriptions[\s\S]{0,80}using \(false\) with check \(false\)/,
    );
    /* The same shape the neighbouring tables use — if approvals ever stopped
     * being fail-closed, this table copied a rule that no longer exists. */
    const approvals = read("migrations/20260813030000_approvals_rls.sql");
    assert.match(approvals, /approvals_authenticated_deny[\s\S]{0,80}using \(false\)/);
  });

  it("mutations go through the Edge service role, never a browser JWT", () => {
    const code = stripComments(WORKSPACE_SRC);
    for (const action of ["register_push", "unregister_push"]) {
      assert.ok(code.includes(`action === "${action}"`), `${action} must exist on workspace`);
    }
    /* Both actions gate on requireOwnerMutation before touching the table. */
    for (const [action, touch] of [
      ["register_push", "push_subscriptions"],
      ["unregister_push", "forgetSubscription"],
    ]) {
      const at = code.indexOf(`action === "${action}"`);
      const block = code.slice(at, at + 1600);
      assert.match(block, new RegExp(`requireOwnerMutation\\(auth, "${action}", workspace\\)`),
        `${action} must gate on its OWN name — a gate that names another action is a gate nobody can audit`);
      const touchAt = block.indexOf(touch);
      assert.ok(touchAt > 0, `${action} never reaches ${touch}`);
      assert.ok(
        block.indexOf("requireOwnerMutation") < touchAt,
        `${action} touches the table before it checks the caller`,
      );
    }
    /* The gate is only a gate if `iam.ts` has been told the name.
     *
     * `requireOwner` enforces the actions in OWNER_ONLY_WORKSPACE_ACTIONS and
     * returns ok for every other name — so passing a name that is not in the
     * list is not a weak gate, it is no gate, spelled like one. This shipped
     * for one review borrowing "create_device_pair" for exactly that reason.
     * Both halves are asserted here so neither file can drift alone: the name
     * is owner-only, and it is NOT a service-token action — a machine token
     * enqueues work, it does not choose whose phone rings at 3am. */
    const iam = read("functions/_shared/iam.ts");
    const ownerOnly = iam.slice(
      iam.indexOf("OWNER_ONLY_WORKSPACE_ACTIONS = "),
      iam.indexOf("SERVICE_TOKEN_OWNER_ACTIONS = "),
    );
    const serviceOnly = iam.slice(iam.indexOf("SERVICE_TOKEN_OWNER_ACTIONS = "));
    for (const action of ["register_push", "unregister_push"]) {
      assert.match(ownerOnly, new RegExp(`"${action}"`),
        `${action} must be in OWNER_ONLY_WORKSPACE_ACTIONS or its gate always says yes`);
      assert.doesNotMatch(serviceOnly.slice(0, 400), new RegExp(`"${action}"`),
        `${action} must not be a service-token action — a machine may not register a phone`);
    }
  });

  it("one endpoint cannot be claimed away from another workspace", () => {
    const code = stripComments(WORKSPACE_SRC);
    const at = code.indexOf('action === "register_push"');
    const block = code.slice(at, code.indexOf('action === "unregister_push"'));
    assert.match(block, /this endpoint is registered to another workspace/);
    assert.match(block, /\.eq\("workspace_id", workspaceId\)|held\.workspace_id/);
    const un = code.slice(code.indexOf('action === "unregister_push"'), code.indexOf('action === "invite_signup"'));
    assert.match(un, /forgetSubscription\(sr, workspaceId, endpoint\)/,
      "unregister must be scoped to the caller's workspace, through the one owner of these rows");
    assert.doesNotMatch(un, /\.delete\(\)/,
      "the handler must not grow a second place that knows how these rows die");
  });

  it("forgetting a device is scoped to the workspace and really deletes", async () => {
    const helper = stripComments(WEBPUSH_SRC);
    const at = helper.indexOf("export async function forgetSubscription");
    const block = helper.slice(at, at + 700);
    assert.match(block, /\.eq\("endpoint", endpoint\)/);
    assert.match(block, /\.eq\("workspace_id", workspaceId\)/,
      "knowing an endpoint must not let one workspace unregister another's device");
    /* "Stop notifying me" has to mean the two secrets are gone, not retired. */
    assert.match(block, /\.delete\(\)/);
  });
});

/* ─────────────── 2. unconfigured is UNCONFIGURED (§21 / §38) ─────────────── */

describe("with no VAPID key the notifier refuses instead of reporting success", () => {
  const approval = { id: "a1", workspace_id: "ws1", question: "Ship the migration tonight?", kind: "judgment", risk: "medium" };

  it("readVapidConfig names every missing secret and offers the command", () => {
    const out = wp.readVapidConfig(() => "");
    assert.equal(out.ok, false);
    assert.equal(out.reason, "not_configured");
    assert.deepEqual(out.missing.sort(), ["VAPID_PRIVATE_KEY", "VAPID_PUBLIC_KEY", "VAPID_SUBJECT"]);
    assert.match(out.do, /supabase secrets set/);
  });

  it("a partial configuration is still not configured", () => {
    const half = wp.readVapidConfig((k) => (k === "VAPID_PUBLIC_KEY" ? "BAAA" : ""));
    assert.equal(half.ok, false);
    assert.deepEqual(half.missing.sort(), ["VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]);
    const badSubject = wp.readVapidConfig((k) => (k === "VAPID_SUBJECT" ? "the founder" : "x"));
    assert.equal(badSubject.ok, false, "a subject that is not mailto:/https: cannot sign");
  });

  it("the fan-out answers sent: 0, configured: false — and never fetches", async () => {
    let fetched = 0;
    const out = await wp.pushApprovalToWorkspace(fakeDb([]), "ws1", approval, {
      read: () => "",
      fetchImpl: () => {
        fetched += 1;
        throw new Error("must not be called");
      },
    });
    assert.equal(out.configured, false);
    assert.equal(out.sent, 0);
    assert.equal(out.ok, false);
    assert.equal(out.reason, "not_configured");
    assert.equal(fetched, 0);
    /* The shape that reaches an HTTP response says the same thing. */
    const pub = wp.publicFanout(out);
    assert.equal(pub.configured, false);
    assert.equal(pub.sent, 0);
    assert.equal("outcomes" in pub, false, "endpoints are device addresses — never echoed");
  });

  it("zero devices is 'no_subscriptions', not a delivery", async () => {
    const out = await wp.pushApprovalToWorkspace(fakeDb([]), "ws1", approval, { read: goodEnv });
    assert.equal(out.configured, true);
    assert.equal(out.sent, 0);
    assert.equal(out.reason, "no_subscriptions");
  });

  it("notify answers 503 when it cannot sign, and never invents a count", () => {
    const code = stripComments(NOTIFY_SRC);
    /* Debt E9 (2026-09-29): this pinned the inline ternary
     * `fanout.configured ? 200 : 503`, written twice in notify. The status is
     * now one function, `fanoutHttpStatus`, graded by behaviour below; what is
     * pinned here is that BOTH notify responses take their status from it. */
    assert.equal((code.match(/\}, fanoutHttpStatus\(fanout\)\);/g) || []).length, 2);
    assert.doesNotMatch(code, /fanout\.configured \? 200 : 503/, "the status ternary is written once, in web-push.ts");
    assert.match(code, /configured: false/);
    assert.doesNotMatch(code, /sent:\s*(true|[1-9])/, "a hardcoded delivery count is a fabrication");
    assert.doesNotMatch(code, /\bok:\s*true[\s\S]{0,40}\bdelivered\b/);
  });
});

/* ─────────────── 3. the approval is the truth, the buzz is a courtesy ─────────────── */

describe("a push failure cannot unwind the approval", () => {
  const approval = { id: "a2", workspace_id: "ws1", question: "Approve the refund?", kind: "payment", risk: "high" };

  it("the buzz is fired AFTER the row is written and inside a catch", () => {
    const code = stripComments(WORKSPACE_SRC);
    const at = code.indexOf('action === "create_approval"');
    assert.ok(at > 0, "create_approval must exist");
    /* Bounded by the NEXT action, so the assertions below cannot accidentally
     * read a `return json({ error` that belongs to a different handler. */
    const nextAt = code.indexOf('action === "os"', at);
    assert.ok(nextAt > at, "create_approval is followed by the os snapshot handler");
    const block = code.slice(at, nextAt);
    const insertAt = block.indexOf('.from("approvals").insert');
    const failAt = block.indexOf("create_approval failed");
    const pushAt = block.indexOf("pushApprovalToWorkspace");
    assert.ok(insertAt > 0 && failAt > insertAt, "the insert still owns its own failure");
    assert.ok(pushAt > failAt, "the push must run only after the approval exists");
    assert.match(block.slice(failAt, pushAt + 400), /try\s*\{[\s\S]*pushApprovalToWorkspace[\s\S]*\}\s*catch/);
    /* And the response still carries the approval regardless. */
    assert.match(block.slice(pushAt), /approval_id: approval\.id/);
    assert.doesNotMatch(block.slice(pushAt), /return json\(\{\s*error/,
      "no push branch may turn a written approval into an error response");
  });

  it("fanoutHttpStatus: 200 only for a configured, readable fan-out; 503 otherwise", () => {
    const base = { ok: true, configured: true, sent: 1, failed: 0, removed: 0, subscriptions: 1, reason: null, outcomes: [] };
    assert.equal(wp.fanoutHttpStatus(base), 200);
    assert.equal(wp.fanoutHttpStatus({ ...base, reason: "no_subscriptions", sent: 0 }), 200);
    assert.equal(wp.fanoutHttpStatus({ ...base, configured: false, reason: "not_configured" }), 503);
    /* Audit F114: a devices read that failed is a 503, not a 200, even though
     * the plane IS configured. */
    assert.equal(wp.fanoutHttpStatus({ ...base, reason: "subscriptions_unreadable" }), 503);
  });

  it("an unreadable subscriptions table returns, it does not throw", async () => {
    const exploding = {
      from() {
        throw new Error("relation \"push_subscriptions\" does not exist");
      },
    };
    const out = await wp.pushApprovalToWorkspace(exploding, "ws1", approval, { read: goodEnv });
    assert.equal(out.sent, 0);
    assert.equal(out.reason, "subscriptions_unreadable");
    assert.equal(out.configured, true);
  });

  it("a read that answers an error and a read that throws return the same fan-out", async () => {
    const erroring = {
      from() {
        const q = {
          select: () => q, eq: () => q, order: () => q,
          limit: async () => ({ data: null, error: { message: "relation \"push_subscriptions\" does not exist" } }),
        };
        return q;
      },
    };
    const exploding = { from() { throw new Error("relation \"push_subscriptions\" does not exist"); } };
    const a = await wp.pushApprovalToWorkspace(erroring, "ws1", approval, { read: goodEnv });
    const b = await wp.pushApprovalToWorkspace(exploding, "ws1", approval, { read: goodEnv });
    assert.deepEqual(a, b);
    assert.equal(a.reason, "subscriptions_unreadable");
    assert.doesNotMatch(String(a.error), /push_subscriptions/, "the table name stays in the log");
  });

  it("a push service that rejects every endpoint is reported, not thrown", async () => {
    const out = await wp.pushApprovalToWorkspace(fakeDb([sub("s1")]), "ws1", approval, {
      read: goodEnv,
      fetchImpl: async () => new Response("nope", { status: 500 }),
    });
    assert.equal(out.ok, true);
    assert.equal(out.sent, 0);
    assert.equal(out.failed, 1);
    assert.equal(out.reason, "no_endpoint_accepted");
    assert.equal(out.outcomes[0].delivered, false);
  });

  it("a fetch that throws is one dead endpoint, not a dead approval", async () => {
    const out = await wp.pushApprovalToWorkspace(fakeDb([sub("s1")]), "ws1", approval, {
      read: goodEnv,
      fetchImpl: async () => {
        throw new Error("network down");
      },
    });
    assert.equal(out.ok, true);
    assert.equal(out.sent, 0);
    assert.match(out.outcomes[0].error, /network down/);
  });

  it("404 and 410 delete the subscription; 500 keeps it", async () => {
    const gone = fakeDb([sub("s1"), sub("s2"), sub("s3")]);
    const codes = { s1: 410, s2: 404, s3: 500 };
    const out = await wp.pushApprovalToWorkspace(gone, "ws1", approval, {
      read: goodEnv,
      fetchImpl: async (url) => new Response(null, { status: codes[String(url).split("/").pop()] }),
    });
    assert.equal(out.removed, 2);
    assert.deepEqual(gone.deleted.sort(), ["s1", "s2"]);
  });

  /* Audit F101. last_seen_at was written only by register_push — their one
   * "enable" click — so it was the registration time, and the retention
   * category that dates push_subscriptions by it would delete a phone that
   * buzzes every day once the period passed. A delivery the push service
   * accepted is the subscription being seen. */
  it("an accepted delivery refreshes last_seen_at for that endpoint, and only that one, in this workspace", async () => {
    const db = fakeDb([sub("s1"), sub("s2"), sub("s3")]);
    const codes = { s1: 201, s2: 500, s3: 410 };
    const now = Date.parse("2026-09-29T08:00:00.000Z");
    await wp.pushApprovalToWorkspace(db, "ws1", approval, {
      read: goodEnv,
      now,
      fetchImpl: async (url) => new Response(null, { status: codes[String(url).split("/").pop()] }),
    });
    assert.equal(db.touched.length, 1, "a delivery did not refresh last_seen_at — the retention clock reads the registration time");
    assert.deepEqual(db.touched[0].ids, ["s1"]);
    assert.deepEqual(db.touched[0].patch, { last_seen_at: new Date(now).toISOString() });
    assert.deepEqual(db.touched[0].scope, ["workspace_id", "ws1"]);
  });

  it("nothing delivered, nothing refreshed", async () => {
    const db = fakeDb([sub("s1")]);
    await wp.pushApprovalToWorkspace(db, "ws1", approval, {
      read: goodEnv,
      fetchImpl: async () => new Response("nope", { status: 500 }),
    });
    assert.deepEqual(db.touched, []);
  });

  it("a delivery is 'the push service accepted it', and that is all it claims", async () => {
    const out = await wp.pushApprovalToWorkspace(fakeDb([sub("s1")]), "ws1", approval, {
      read: goodEnv,
      fetchImpl: async () => new Response(null, { status: 201 }),
    });
    assert.equal(out.sent, 1);
    assert.equal(out.failed, 0);
    assert.equal(out.outcomes[0].delivered, true);
    /* No field anywhere claims the phone lit up, or that anything is done. */
    assert.equal("verified" in out, false);
    assert.equal("read" in out, false);
  });
});

/* ─────────────── 4a. the private key stays on the server ─────────────── */

describe("the VAPID private key never leaves the Edge", () => {
  it("no client-side file mentions the private secret at all", () => {
    assert.doesNotMatch(CLIENT_SRC, /VAPID_PRIVATE_KEY/);
    assert.doesNotMatch(stripComments(CLIENT_SRC), /privateKey/);
    /* Nothing in src/ may name it — a bundle is a public file. */
    const srcFiles = walk(join(SITE, "src"));
    const leaks = srcFiles.filter((f) => /VAPID_PRIVATE_KEY|vapidPrivate/i.test(readFileSync(f, "utf8")));
    assert.deepEqual(leaks, [], "the signing key must not appear anywhere under src/");
  });

  it("the client reads the PUBLIC key from the server, not from a build constant", () => {
    assert.match(CLIENT_SRC, /action: "config"/);
    assert.match(CLIENT_SRC, /config\.public_key/);
    assert.doesNotMatch(CLIENT_SRC, /VITE_VAPID/, "a build-time key drifts from the one that signs");
  });

  it("notify returns the public half only", () => {
    const code = stripComments(NOTIFY_SRC);
    assert.match(code, /public_key: vapid\.config\.publicKey/);
    assert.doesNotMatch(code, /privateKey/, "no response path may read the signing key");
    assert.doesNotMatch(code, /VAPID_PRIVATE_KEY/);
    assert.match(code, /secret_names: \[VAPID_ENV_KEYS\.publicKey, VAPID_ENV_KEYS\.subject\]/);
  });

  it("the helper never logs, and its refusal names the variable without its value", () => {
    const code = stripComments(WEBPUSH_SRC);
    assert.doesNotMatch(code, /console\.(log|info|warn|error|debug)/, "a log line is a place a key can land");
    const out = wp.readVapidConfig((k) => (k === "VAPID_PRIVATE_KEY" ? "s3cr3t-scalar-value" : ""));
    assert.doesNotMatch(JSON.stringify(out), /s3cr3t/, "the refusal must not echo the secret");
  });

  it("an outcome carries a status, never the authorization it sent", async () => {
    const out = await wp.sendWebPush(sub("s1"), "{}", await vapidConfig(), {
      fetchImpl: async () => new Response(null, { status: 201 }),
    });
    const serialized = JSON.stringify(out);
    assert.doesNotMatch(serialized, /vapid t=/);
    assert.doesNotMatch(serialized, /Authorization/i);
  });
});

/* ─────────────── 4b. a notification is not a Verdict ─────────────── */

describe("the notification says what the approval says, and nothing more", () => {
  const approval = {
    id: "a3",
    workspace_id: "ws1",
    question: "Cancel the Cursor seat before renewal?",
    kind: "judgment",
    risk: "high",
  };

  it("the title this module writes mints no verdict and no urgency", () => {
    assert.deepEqual(wp.verdictVocabularyIn(wp.NOTIFICATION_TITLE), []);
    for (const word of ["PASS", "verified", "done", "URGENT", "completed"]) {
      assert.ok(wp.verdictVocabularyIn(word).length, `the guard does not catch ${word}`);
    }
    assert.deepEqual(wp.verdictVocabularyIn("Cancel the Cursor seat before renewal?"), [],
      "the guard must not fire on an ordinary question");
  });

  it("the body is their approval's own question, unedited", () => {
    const note = wp.notificationForApproval(approval);
    assert.equal(note.body, approval.question);
    assert.equal(note.title, "Needs you");
    /* Nothing invented alongside it: no adjective, no count, no deadline. */
    assert.deepEqual(
      Object.keys(note).sort(),
      ["body", "data", "schema", "tag", "title"],
    );
    assert.deepEqual(wp.verdictVocabularyIn(`${note.title} ${note.body}`), []);
  });

  it("a long question is truncated, never summarised into a new claim", () => {
    const long = "x".repeat(900);
    const note = wp.notificationForApproval({ ...approval, question: long });
    assert.equal(note.body.length, 240);
    assert.ok(long.startsWith(note.body));
  });

  it("tapping it OPENS Needs You — it can never answer", () => {
    const note = wp.notificationForApproval(approval);
    assert.equal("actions" in note, false, "a notification button would be a second Approve");
    assert.match(String(note.data.url), /^\/os\?view=needs-you/);
    assert.equal(note.data.approval_id, "a3");
    const code = stripComments(WEBPUSH_SRC);
    assert.doesNotMatch(code, /\banswered:\s*true/, "the buzz path must not write an answer");
    assert.doesNotMatch(code, /from\(["']approvals["']\)/, "the buzz path must not write to approvals");
    /* notify reads an approval; it must not create or answer one. */
    const notify = stripComments(NOTIFY_SRC);
    assert.doesNotMatch(notify, /\.insert\(|\.update\(|\.upsert\(/, "notify writes nothing");
    assert.match(notify, /approval\.answered === true/, "an answered question is not asked again");
  });

  it("the module carries no verdict vocabulary in the strings it composes", () => {
    /* Only the literals this file MINTS are held to the rule; their question is
     * passed through verbatim on purpose. */
    const minted = [wp.NOTIFICATION_TITLE, wp.PUSH_SCHEMA, wp.NEEDS_YOU_PATH];
    for (const s of minted) assert.deepEqual(wp.verdictVocabularyIn(s), [], s);
  });
});

/* ─────────────── 4c. the fan-out carries a payload, not a hardcoded one ─────────────── */

describe("the approval buzz is the same buzz it was before the payload parameter", () => {
  const approval = {
    id: "a3",
    workspace_id: "ws1",
    question: "Cancel the Cursor seat before renewal?",
    kind: "judgment",
    risk: "high",
  };

  /* PINNED. Every string the founder can see on their lock screen for an
   * approval, written out. The fan-out was refactored to take a payload; if any
   * of these moved, the refactor changed what the user reads. */
  it("composes exactly the same object, string for string", () => {
    assert.deepEqual(wp.notificationForApproval(approval), {
      schema: "sessiontwin.push.v1",
      title: "Needs you",
      body: "Cancel the Cursor seat before renewal?",
      tag: "approval:a3",
      data: {
        url: "/os?view=needs-you&id=a3",
        approval_id: "a3",
        workspace_id: "ws1",
        kind: "judgment",
        risk: "high",
      },
    });
  });

  it("and the bytes that reach the device are that object and nothing else", async () => {
    let sentBody = null;
    const out = await wp.pushApprovalToWorkspace(fakeDb([readableSub("s1")]), "ws1", approval, {
      read: goodEnv,
      fetchImpl: async (_url, init) => {
        sentBody = init.body;
        return new Response(null, { status: 201 });
      },
    });
    assert.equal(out.sent, 1);
    assert.deepEqual(await openPush(sentBody), wp.notificationForApproval(approval));
  });

  it("a decision still travels on the normal urgency channel", async () => {
    let seen = null;
    await wp.pushApprovalToWorkspace(fakeDb([sub("s1")]), "ws1", approval, {
      read: goodEnv,
      fetchImpl: async (_url, init) => {
        seen = init.headers;
        return new Response(null, { status: 201 });
      },
    });
    assert.equal(seen.Urgency, "normal");
    assert.equal(wp.PUSH_URGENCY.decision, "normal");
  });

  it("push_subscriptions still has ONE fan-out and ONE dead-endpoint sweep", () => {
    const code = stripComments(WEBPUSH_SRC);
    const touches = code.match(/from\("push_subscriptions"\)/g) || [];
    /* 3 -> 4 on 2026-09-29 (audit F101): the fan-out now also refreshes
     * last_seen_at on the endpoints it delivered to. Still one fan-out and
     * one sweep — the deletes below are unchanged, and the one update must
     * live inside the fan-out. */
    assert.equal(
      touches.length,
      4,
      "the fan-out's read, its last_seen_at refresh, its dead-endpoint sweep, and forgetSubscription — no fifth",
    );
    const deletes = code.match(/\.delete\(\)/g) || [];
    assert.equal(deletes.length, 2, "the sweep and forgetSubscription; a second sweep would drift");
    const updates = code.match(/\.update\(/g) || [];
    assert.equal(updates.length, 1, "one last_seen_at refresh, and nothing else writes these rows here");
    const refreshAt = code.indexOf(".update(");
    assert.ok(
      refreshAt > code.indexOf("export async function pushToWorkspace")
        && refreshAt < code.indexOf("export async function pushApprovalToWorkspace"),
      "the last_seen_at refresh is outside the one fan-out",
    );
    /* And the fan-out no longer mints the approval's strings for whatever it is
     * handed — that hardcoding is the bug this refactor removes. */
    const fanoutAt = code.indexOf("export async function pushToWorkspace");
    const fanoutEnd = code.indexOf("export async function pushApprovalToWorkspace");
    assert.ok(fanoutAt > 0 && fanoutEnd > fanoutAt);
    const fanout = code.slice(fanoutAt, fanoutEnd);
    assert.doesNotMatch(fanout, /notificationFor/, "the fan-out must not compose; it delivers what it is given");
    assert.match(fanout, /JSON\.stringify\(notification\)/);
  });
});

/* ─────────────── 4d. an objective that closed is news, not a decision ─────────────── */

describe("an achieved objective is announced without pretending to be Needs You", () => {
  it("says one true thing about one row, and cites the evidence", () => {
    assert.deepEqual(wp.notificationForObjective(achievedObjective()), {
      schema: "sessiontwin.push.v1",
      title: "Objective achieved",
      body: "Cut the Cursor seat count to what the team actually uses",
      tag: "objective:o1",
      data: {
        url: "/os?view=objective&id=o1",
        objective_id: "o1",
        workspace_id: "ws1",
        status: "achieved",
        verdict_ids: ["v-9f1", "v-9f2"],
        verdict_ids_total: 2,
      },
    });
  });

  it("it is not a decision: no Needs You, no approval id, no borrowed tag", () => {
    const note = wp.notificationForObjective(achievedObjective());
    assert.notEqual(note.title, wp.NOTIFICATION_TITLE, "the informational title must not be the decision title");
    assert.equal("actions" in note, false, "a button would make it answerable");
    assert.equal("approval_id" in note.data, false, "it is not an approval and must not carry one");
    assert.doesNotMatch(String(note.tag), /^approval:/,
      "a shared tag REPLACES the notification already on their lock screen — a courtesy must not erase a decision");
    assert.doesNotMatch(String(note.data.url), /needs-you/,
      "a tap must not land in the decision queue filtered to an id that is not an approval");
    /* The tap target is a real OS deep link, not a URL nobody routes. */
    const deepLink = readSite("src/lib/os-deep-link.js");
    assert.match(deepLink, /objective: "objective"/, "view=objective must resolve to a section");
    assert.match(deepLink, /if \(s === "objective" \|\| s === "objectives"\) return "objective"/,
      "id= must be read as an objective id on that screen");
  });

  it("the strings this module MINTS for it carry no verdict vocabulary and no urgency", () => {
    for (const minted of [wp.OBJECTIVE_NOTIFICATION_TITLE, wp.OBJECTIVE_PATH, wp.OBJECTIVE_ACHIEVED_STATUS]) {
      assert.deepEqual(wp.verdictVocabularyIn(minted), [], minted);
    }
    const note = wp.notificationForObjective(achievedObjective());
    assert.deepEqual(wp.verdictVocabularyIn(`${note.title} ${note.tag}`), []);
    assert.deepEqual(wp.verdictVocabularyIn(String(note.data.url)), []);
  });

  it("the body is their objective's own sentence, truncated, never summarised", () => {
    const long = "y".repeat(900);
    const note = wp.notificationForObjective(achievedObjective({ statement: long }));
    assert.equal(note.body.length, 240);
    assert.ok(long.startsWith(note.body));
    /* Their words are carried through even when they contain a word this module
     * may not MINT — rewriting them would be the other kind of fiction. */
    const theirs = wp.notificationForObjective(achievedObjective({ statement: "Verify the billing webhook" }));
    assert.equal(theirs.body, "Verify the billing webhook");
    assert.equal(theirs.title, "Objective achieved");
  });

  it("it counts nothing it did not measure", () => {
    const note = wp.notificationForObjective(achievedObjective());
    const said = JSON.stringify(note);
    assert.doesNotMatch(said, /overnight|tonight|while you slept/i);
    assert.equal(note.data.verdict_ids_total, 2, "the only number is the count of ids on the row");
    const many = wp.notificationForObjective(achievedObjective({
      outcome_evidence: { verdict_ids: Array.from({ length: 50 }, (_, i) => `v${i}`) },
    }));
    assert.equal(many.data.verdict_ids.length, wp.PUSH_EVIDENCE_CAP, "the list is bounded by the record size");
    assert.equal(many.data.verdict_ids_total, 50, "a capped list can never read as the whole list");
  });

  it("it rides the quiet channel — an informational push cannot borrow the buzz", async () => {
    let seen = null;
    const out = await wp.pushObjectiveToWorkspace(fakeDb([sub("s1")]), "ws1", achievedObjective(), {
      read: goodEnv,
      fetchImpl: async (_url, init) => {
        seen = init.headers;
        return new Response(null, { status: 201 });
      },
    });
    assert.equal(out.sent, 1);
    assert.equal(seen.Urgency, wp.PUSH_URGENCY.informational);
    assert.equal(wp.PUSH_URGENCY.informational, "low");
    assert.notEqual(wp.PUSH_URGENCY.informational, wp.PUSH_URGENCY.decision);
    /* Pinned INSIDE the function, so no call site can promote it. */
    const code = stripComments(WEBPUSH_SRC);
    const at = code.indexOf("export async function pushObjectiveToWorkspace");
    assert.match(code.slice(at, at + 900), /urgency: PUSH_URGENCY\.informational/);
  });

  it("the device receives exactly the objective notification", async () => {
    let sentBody = null;
    const objective = achievedObjective();
    await wp.pushObjectiveToWorkspace(fakeDb([readableSub("s1")]), "ws1", objective, {
      read: goodEnv,
      fetchImpl: async (_url, init) => {
        sentBody = init.body;
        return new Response(null, { status: 201 });
      },
    });
    assert.deepEqual(await openPush(sentBody), wp.notificationForObjective(objective));
  });

  it("dead endpoints are pruned by the SAME sweep — one owner of these rows", async () => {
    const gone = fakeDb([sub("s1"), sub("s2"), sub("s3")]);
    const codes = { s1: 410, s2: 404, s3: 500 };
    const out = await wp.pushObjectiveToWorkspace(gone, "ws1", achievedObjective(), {
      read: goodEnv,
      fetchImpl: async (url) => new Response(null, { status: codes[String(url).split("/").pop()] }),
    });
    assert.equal(out.removed, 2);
    assert.deepEqual(gone.deleted.sort(), ["s1", "s2"]);
  });

  it("unconfigured is still UNCONFIGURED on this path too", async () => {
    let fetched = 0;
    const out = await wp.pushObjectiveToWorkspace(fakeDb([sub("s1")]), "ws1", achievedObjective(), {
      read: () => "",
      fetchImpl: () => {
        fetched += 1;
        throw new Error("must not be called");
      },
    });
    assert.equal(out.configured, false);
    assert.equal(out.sent, 0);
    assert.equal(out.reason, "not_configured");
    assert.equal(fetched, 0);
  });
});

describe("nothing composes an achieved notification for an objective that is not one", () => {
  const refused = [
    ["status is executing", achievedObjective({ status: "executing" })],
    ["status is failed", achievedObjective({ status: "failed" })],
    ["status is cancelled", achievedObjective({ status: "cancelled" })],
    ["status is completed — the worker's word, not the Verdict's", achievedObjective({ status: "completed" })],
    ["no outcome_evidence at all", achievedObjective({ outcome_evidence: null })],
    ["outcome_evidence is an array (the shape nobody writes)", achievedObjective({ outcome_evidence: [{ id: "v1" }] })],
    ["verdict_ids missing", achievedObjective({ outcome_evidence: { closed_by: "advance-observe" } })],
    ["verdict_ids is empty", achievedObjective({ outcome_evidence: { verdict_ids: [] } })],
    ["verdict_ids is not a list", achievedObjective({ outcome_evidence: { verdict_ids: "v1" } })],
    ["verdict_ids holds only blanks", achievedObjective({ outcome_evidence: { verdict_ids: ["", "  ", null] } })],
  ];

  for (const [name, objective] of refused) {
    it(`refuses: ${name}`, () => {
      assert.equal(wp.isEvidencedAchievedObjective(objective), false);
      assert.throws(() => wp.notificationForObjective(objective), /achieved/);
    });
  }

  it("the one shape it accepts is achieved AND cited", () => {
    assert.equal(wp.isEvidencedAchievedObjective(achievedObjective()), true);
    assert.equal(wp.isEvidencedAchievedObjective(null), false);
    assert.deepEqual(wp.objectiveVerdictIds(achievedObjective()), ["v-9f1", "v-9f2"]);
    assert.deepEqual(wp.objectiveVerdictIds({}), []);
  });
});

/* ─────────────── the crypto is real, proved by decrypting it ─────────────── */

describe("aes128gcm and VAPID are implemented, not stubbed", () => {
  it("a receiver holding the subscription keys decrypts exactly what was sent", async () => {
    const client = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const clientPub = new Uint8Array(await webcrypto.subtle.exportKey("raw", client.publicKey));
    const authSecret = webcrypto.getRandomValues(new Uint8Array(16));
    const plaintext = JSON.stringify(wp.notificationForApproval({ id: "a4", question: "Sign the lease?" }));

    const body = await wp.encryptPayload(
      { p256dh: wp.bytesToB64url(clientPub), auth: wp.bytesToB64url(authSecret) },
      utf8(plaintext),
    );

    // RFC 8188 header: salt(16) | rs(4) | idlen(1) | keyid(idlen) | ciphertext
    const salt = body.slice(0, 16);
    const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0, false);
    const idlen = body[20];
    assert.equal(rs, wp.PUSH_RECORD_SIZE);
    assert.equal(idlen, 65, "the server's ephemeral public key is the key id");
    const serverPub = body.slice(21, 21 + idlen);
    const ciphertext = body.slice(21 + idlen);

    const hmac = async (key, data) => new Uint8Array(await webcrypto.subtle.sign(
      "HMAC",
      await webcrypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
      data,
    ));
    const expand = async (prk, info, len) => (await hmac(prk, cat(info, bytes(1)))).slice(0, len);

    const shared = new Uint8Array(await webcrypto.subtle.deriveBits(
      {
        name: "ECDH",
        public: await webcrypto.subtle.importKey("raw", serverPub, { name: "ECDH", namedCurve: "P-256" }, true, []),
      },
      client.privateKey,
      256,
    ));
    const ikm = await expand(await hmac(authSecret, shared), cat(utf8("WebPush: info\0"), clientPub, serverPub), 32);
    const prk = await hmac(salt, ikm);
    const cek = await expand(prk, utf8("Content-Encoding: aes128gcm\0"), 16);
    const nonce = await expand(prk, utf8("Content-Encoding: nonce\0"), 12);

    const opened = new Uint8Array(await webcrypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce, tagLength: 128 },
      await webcrypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["decrypt"]),
      ciphertext,
    ));
    assert.equal(opened[opened.length - 1], 2, "last-record delimiter");
    assert.equal(new TextDecoder().decode(opened.slice(0, -1)), plaintext);
  });

  it("a subscription with the wrong key shape is refused before any fetch", async () => {
    await assert.rejects(
      () => wp.encryptPayload({ p256dh: wp.bytesToB64url(bytes(4, 1, 2)), auth: wp.bytesToB64url(new Uint8Array(16)) }, utf8("x")),
      /uncompressed P-256 point/,
    );
    const client = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const clientPub = new Uint8Array(await webcrypto.subtle.exportKey("raw", client.publicKey));
    await assert.rejects(
      () => wp.encryptPayload({ p256dh: wp.bytesToB64url(clientPub), auth: wp.bytesToB64url(bytes(1, 2, 3)) }, utf8("x")),
      /16 bytes/,
    );
  });

  it("the VAPID header is an ES256 JWT the endpoint's own origin can verify", async () => {
    const { config, publicKeyBytes } = await vapidPair();
    const header = await wp.vapidAuthorization(config, "https://push.example.test/x/abc", { now: 1_700_000_000_000 });
    const [, token, key] = header.match(/^vapid t=([^,]+), k=(\S+)$/) || [];
    assert.ok(token, `unexpected Authorization shape: ${header}`);
    assert.equal(key, config.publicKey);

    const [h, p, s] = token.split(".");
    const claims = JSON.parse(new TextDecoder().decode(wp.b64urlToBytes(p)));
    assert.equal(claims.aud, "https://push.example.test", "audience is the ORIGIN, not the endpoint");
    assert.equal(claims.sub, config.subject);
    assert.equal(claims.exp, 1_700_000_000 + wp.VAPID_TTL_SECONDS);
    assert.ok(wp.VAPID_TTL_SECONDS <= 24 * 3600, "RFC 8292 caps the JWT at 24h");

    const verifier = await webcrypto.subtle.importKey(
      "raw",
      publicKeyBytes,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const good = await webcrypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifier,
      wp.b64urlToBytes(s),
      utf8(`${h}.${p}`),
    );
    assert.equal(good, true, "the signature does not verify under the advertised public key");
  });

  it("a private key that is not the advertised public key cannot sign", async () => {
    const a = await vapidPair();
    const b = await vapidPair();
    await assert.rejects(
      () => wp.vapidAuthorization({ ...a.config, privateKey: b.config.privateKey }, "https://push.example.test/x"),
      /.+/,
      "a mismatched pair must fail at import, not produce garbage signatures",
    );
  });

  it("the request carries the headers a push service requires", async () => {
    let seen = null;
    await wp.sendWebPush(sub("s1"), "{}", await vapidConfig(), {
      fetchImpl: async (url, init) => {
        seen = { url, init };
        return new Response(null, { status: 201 });
      },
    });
    assert.equal(seen.init.method, "POST");
    assert.equal(seen.init.headers["Content-Encoding"], "aes128gcm");
    assert.equal(seen.init.headers["Content-Type"], "application/octet-stream");
    assert.equal(seen.init.headers.TTL, String(wp.PUSH_TTL_SECONDS));
    assert.equal(seen.init.headers.Urgency, "normal", "the transport must not shout either");
    assert.match(seen.init.headers.Authorization, /^vapid t=/);
  });
});

/* ─────────────── the browser side asks for nothing on its own ─────────────── */

describe("src/lib/push.js asks for permission only when called", () => {
  const code = stripComments(CLIENT_SRC);

  it("requestPermission lives inside subscribeToPush and nowhere else", () => {
    const hits = code.match(/requestPermission/g) || [];
    assert.equal(hits.length, 1, "exactly one place may ask");
    const at = code.indexOf("export async function subscribeToPush");
    const end = code.indexOf("export async function unsubscribeFromPush");
    assert.ok(at > 0 && end > at);
    assert.ok(code.indexOf("requestPermission") > at && code.indexOf("requestPermission") < end);
  });

  it("nothing runs at import time — the module only declares functions", () => {
    const top = code.split("\n").filter((l) => l.trim() && !/^\s/.test(l));
    for (const line of top) {
      assert.match(
        line,
        /^((export )?(async )?function|import|export const|export default|\}|\/)/,
        `top-level statement that could run on page load: ${line}`,
      );
    }
    assert.doesNotMatch(code, /addEventListener\(/, "no listener may be installed by importing this file");
    assert.doesNotMatch(code, /navigator\.serviceWorker\.register\(/, "the app shell owns the service worker");
    assert.doesNotMatch(code, /navigator\.serviceWorker\.ready/, "ready never resolves without a registration");
  });

  it("it renders nothing and exports only functions", async () => {
    assert.doesNotMatch(code, /document\.(createElement|body|querySelector)/);
    assert.doesNotMatch(code, /<[A-Za-z]/, "no markup");
    const mod = await import(pathToFileURL(join(SITE, "src/lib/push.js")).href);
    for (const [name, value] of Object.entries(mod)) {
      assert.equal(typeof value, "function", `${name} is not a function`);
    }
  });

  it("every refusal names a reason instead of failing silently", () => {
    for (const reason of [
      "no_service_worker",
      "permission_denied",
      "not_configured",
      "subscribe_failed",
      "register_failed",
      "subscription_incomplete",
    ]) {
      assert.ok(code.includes(`"${reason}"`), `missing refusal reason ${reason}`);
    }
    assert.doesNotMatch(code, /ok: true[\s\S]{0,40}reason: "(permission_denied|not_configured)"/);
  });

  it("base64url decoding round-trips against the server's own encoder", () => {
    const raw = webcrypto.getRandomValues(new Uint8Array(65));
    const encoded = wp.bytesToB64url(raw);
    /* The client helper is the mirror of the server's; a mismatch here is a
     * subscription the server can never encrypt to. */
    const src = code.match(/export function vapidKeyToBytes[\s\S]*?\n\}/)[0];
    const fn = new Function("window", `${src.replace("export function", "return function")}`)({ atob });
    assert.deepEqual(Array.from(fn(encoded)), Array.from(raw));
  });
});
