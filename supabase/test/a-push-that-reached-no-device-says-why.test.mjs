/**
 * A push that reached no device says why.
 *
 * The founder's phone stopped buzzing for Needs You and nothing could say why.
 * `pushToWorkspace` kept a per-device outcome — the push service's status and
 * its words — but `publicFanout` dropped every one of them, nothing wrote them
 * to the function log, and the answer was a bare `failed: 2`. Two very
 * different faults read the same from outside:
 *
 *   (a) the push service refused the message (a 403 is what a VAPID key the
 *       subscription was not made under gets), and
 *   (b) the signing key itself is malformed — `readVapidConfig` checked only
 *       that the three secrets were PRESENT, so `VAPID_PRIVATE_KEY=not-a-key`
 *       was "configured", every send failed inside the signer, and the answer
 *       was again `configured: true, failed: 2`.
 *
 * What these tests hold:
 *   - when anything failed, ONE stderr line (`where: "push.delivery"`) carries
 *     each failure's status and the push service's / runtime's own words, and
 *     never an endpoint URL — an endpoint is a device address;
 *   - the public answer carries a closed histogram: `failure_statuses` keyed by
 *     the HTTP status ("none" where no service answered) and `failure_kinds`
 *     drawn only from `PUSH_FAILURE_KINDS`;
 *   - a key that cannot sign is `configured: false, reason: "not_configured"`
 *     and names the variable — never its value — before any device is tried;
 *   - a fan-out where every device accepted writes no line and adds no
 *     histogram, so the new fields mean something when they appear.
 *
 * Nothing here touches the network: every fetch is a local function.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { webcrypto } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const wp = await import(pathToFileURL(join(ROOT, "functions/_shared/web-push.ts")).href);

/* ─────────────────────────── fixtures ─────────────────────────── */

async function vapidPair() {
  const keys = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await webcrypto.subtle.exportKey("jwk", keys.privateKey);
  const pub = new Uint8Array(await webcrypto.subtle.exportKey("raw", keys.publicKey));
  return { publicKey: wp.bytesToB64url(pub), privateKey: jwk.d, subject: "mailto:founder@example.test" };
}
const VAPID = await vapidPair();
const OTHER = await vapidPair();

function envOf(cfg) {
  return (name) => {
    if (name === "VAPID_PUBLIC_KEY") return cfg.publicKey;
    if (name === "VAPID_PRIVATE_KEY") return cfg.privateKey;
    if (name === "VAPID_SUBJECT") return cfg.subject;
    return "";
  };
}
const goodEnv = envOf(VAPID);

const CLIENT_KEYS = await (async () => {
  const k = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return {
    p256dh: wp.bytesToB64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", k.publicKey))),
    auth: wp.bytesToB64url(webcrypto.getRandomValues(new Uint8Array(16))),
  };
})();

/* An allowed push-service host: the fan-out re-checks the allow-list at send
 * time (SEC-25), so a fixture on push.example.test would never be sent to. */
const ENDPOINT_HOST = "fcm.googleapis.com";
const sub = (id) => ({ id, endpoint: `https://${ENDPOINT_HOST}/device-secret-path/${id}`, ...CLIENT_KEYS });

/** The supabase-js chains the fan-out uses. Records what it writes. */
function fakeDb(rows) {
  const db = {
    deleted: [],
    from() {
      return {
        update: () => ({ in: () => ({ eq: async () => ({ error: null }) }) }),
        select: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: rows, error: null }) }) }) }),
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

/** Run `work` with console.error captured; returns the value and the lines. */
async function capturingStderr(work) {
  const lines = [];
  const real = console.error;
  console.error = (...args) => lines.push(args.map(String).join(" "));
  try {
    const value = await work();
    return { value, lines };
  } finally {
    console.error = real;
  }
}

const deliveryLines = (lines) =>
  lines.filter((l) => {
    try {
      return JSON.parse(l).where === "push.delivery";
    } catch {
      return false;
    }
  });

const approval = { id: "ap1", workspace_id: "ws1", question: "Approve the refund?", kind: "payment", risk: "high" };

/* ─────────────────────────── the tests ─────────────────────────── */

describe("(a) the push service refuses both devices with a 403", () => {
  it("one stderr line names the status and the service's words, and no endpoint", async () => {
    let fetched = 0;
    const { value: out, lines } = await capturingStderr(() =>
      wp.pushApprovalToWorkspace(fakeDb([sub("d1"), sub("d2")]), "ws1", approval, {
        read: goodEnv,
        fetchImpl: async () => {
          fetched += 1;
          return new Response('{"reason":"BadJwtToken"}', { status: 403 });
        },
      })
    );
    assert.equal(fetched, 2, "both devices were tried");
    assert.equal(out.configured, true);
    assert.equal(out.sent, 0);
    assert.equal(out.failed, 2);
    assert.equal(out.reason, "no_endpoint_accepted");

    const mine = deliveryLines(lines);
    assert.equal(mine.length, 1, `expected ONE push.delivery line on stderr, got ${mine.length}: ${JSON.stringify(lines)}`);
    const line = mine[0];
    assert.match(line, /403/, "the line carries the status");
    assert.match(line, /push_service_refused/, "the line carries the failure kind");
    assert.match(line, /BadJwtToken/, "the line carries the push service's own words");
    assert.doesNotMatch(line, new RegExp(ENDPOINT_HOST.replace(/\./g, "\\.")), "an endpoint is a device address");
    assert.doesNotMatch(line, /device-secret-path/, "an endpoint is a device address");
    assert.ok(!line.includes(VAPID.privateKey), "the signing key never reaches a log");
  });

  it("the public answer carries a closed histogram, and still no endpoint", async () => {
    const { value: out } = await capturingStderr(() =>
      wp.pushApprovalToWorkspace(fakeDb([sub("d1"), sub("d2")]), "ws1", approval, {
        read: goodEnv,
        fetchImpl: async () => new Response(null, { status: 403 }),
      })
    );
    const pub = wp.publicFanout(out);
    assert.deepEqual(pub.failure_statuses, { "403": 2 });
    assert.deepEqual(pub.failure_kinds, { push_service_refused: 2 });
    assert.equal("outcomes" in pub, false);
    assert.doesNotMatch(JSON.stringify(pub), /device-secret-path|push\.example\.test/);
    assert.equal(wp.fanoutHttpStatus(out), 200, "a delivery attempt happened; the body names why it reached no one");
  });
});

describe("(b) VAPID_PRIVATE_KEY is set but is not a key", () => {
  const badEnv = envOf({ ...VAPID, privateKey: "not-a-key" });

  it("is not_configured, names the variable, and tries no device", async () => {
    let fetched = 0;
    const { value: out, lines } = await capturingStderr(() =>
      wp.pushApprovalToWorkspace(fakeDb([sub("d1"), sub("d2")]), "ws1", approval, {
        read: badEnv,
        fetchImpl: async () => {
          fetched += 1;
          return new Response(null, { status: 201 });
        },
      })
    );
    assert.equal(out.configured, false, "a key that cannot sign is not a configured plane");
    assert.equal(out.ok, false);
    assert.equal(out.reason, "not_configured");
    assert.deepEqual(out.missing, ["VAPID_PRIVATE_KEY"], "the refusal names the variable at fault");
    assert.equal(out.subscriptions, 2, "the devices exist; none was tried");
    assert.match(String(out.error), /VAPID_PRIVATE_KEY/);
    assert.equal(out.sent, 0);
    assert.equal(out.failed, 0, "no device was tried, so none failed");
    assert.equal(fetched, 0, "nothing is sent with a key that cannot sign");
    assert.doesNotMatch(JSON.stringify(out), /not-a-key/, "the refusal names the variable, never its value");
    assert.doesNotMatch(lines.join("\n"), /not-a-key/, "the log names the variable, never its value");
    assert.equal(deliveryLines(lines).length, 0, "no delivery was attempted, so there is no delivery line");

    const pub = wp.publicFanout(out);
    assert.equal(pub.configured, false);
    assert.equal(pub.reason, "not_configured");
    assert.equal("failure_statuses" in pub, false);
    assert.equal(wp.fanoutHttpStatus(out), 503);
  });

  it("is distinguishable from (a) on every field a caller reads", async () => {
    const { value: refused } = await capturingStderr(() =>
      wp.pushApprovalToWorkspace(fakeDb([sub("d1"), sub("d2")]), "ws1", approval, {
        read: goodEnv,
        fetchImpl: async () => new Response(null, { status: 403 }),
      })
    );
    const { value: unsignable } = await capturingStderr(() =>
      wp.pushApprovalToWorkspace(fakeDb([sub("d1"), sub("d2")]), "ws1", approval, {
        read: badEnv,
        fetchImpl: async () => new Response(null, { status: 403 }),
      })
    );
    const a = wp.publicFanout(refused);
    const b = wp.publicFanout(unsignable);
    assert.notEqual(a.configured, b.configured);
    assert.notEqual(a.reason, b.reason);
    assert.notEqual(wp.fanoutHttpStatus(refused), wp.fanoutHttpStatus(unsignable));
  });

  it("a private key from a different pair is named too, not signed with", async () => {
    let fetched = 0;
    const { value: out } = await capturingStderr(() =>
      wp.pushApprovalToWorkspace(fakeDb([sub("d1")]), "ws1", approval, {
        read: envOf({ ...VAPID, privateKey: OTHER.privateKey }),
        fetchImpl: async () => {
          fetched += 1;
          return new Response(null, { status: 201 });
        },
      })
    );
    assert.equal(out.configured, false);
    assert.equal(out.reason, "not_configured");
    assert.deepEqual(out.missing, ["VAPID_PRIVATE_KEY"]);
    assert.equal(fetched, 0);
    assert.ok(!JSON.stringify(out).includes(OTHER.privateKey));
  });

  it("a public key that is not a P-256 point is named as the public key", async () => {
    const { value: out } = await capturingStderr(() =>
      wp.pushApprovalToWorkspace(fakeDb([sub("d1")]), "ws1", approval, {
        read: envOf({ ...VAPID, publicKey: "BAAA" }),
        fetchImpl: async () => new Response(null, { status: 201 }),
      })
    );
    assert.equal(out.configured, false);
    assert.deepEqual(out.missing, ["VAPID_PUBLIC_KEY"]);
  });
});

describe("the failure kinds are a closed vocabulary", () => {
  it("PUSH_FAILURE_KINDS is exported and frozen", () => {
    assert.ok(Array.isArray(wp.PUSH_FAILURE_KINDS), "web-push.ts exports PUSH_FAILURE_KINDS");
    assert.ok(Object.isFrozen(wp.PUSH_FAILURE_KINDS));
    for (const k of ["timeout", "vapid_sign_failed", "push_service_refused", "endpoint_gone", "network_error", "payload_encrypt_failed"]) {
      assert.ok(wp.PUSH_FAILURE_KINDS.includes(k), `missing kind ${k}`);
    }
  });

  it("a mixed fan-out sorts each failure into its kind, and the URL in a runtime error never reaches the log", async () => {
    const rows = [sub("refused"), sub("gone"), sub("net"), { ...sub("badkeys"), p256dh: "not-a-point" }, sub("ok")];
    const { value: out, lines } = await capturingStderr(() =>
      wp.pushApprovalToWorkspace(fakeDb(rows), "ws1", approval, {
        read: goodEnv,
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.endsWith("/refused")) return new Response("quota exceeded", { status: 429 });
          if (u.endsWith("/gone")) return new Response(null, { status: 410 });
          /* Deno's fetch quotes the URL in its own error sentence. */
          if (u.endsWith("/net")) throw new TypeError(`error sending request for url (${u}): connection refused`);
          return new Response(null, { status: 201 });
        },
      })
    );
    assert.equal(out.sent, 1);
    assert.equal(out.failed, 4);
    const pub = wp.publicFanout(out);
    assert.deepEqual(pub.failure_statuses, { "429": 1, "410": 1, none: 2 });
    assert.deepEqual(pub.failure_kinds, {
      push_service_refused: 1,
      endpoint_gone: 1,
      network_error: 1,
      payload_encrypt_failed: 1,
    });
    for (const k of Object.keys(pub.failure_kinds)) assert.ok(wp.PUSH_FAILURE_KINDS.includes(k), k);

    const mine = deliveryLines(lines);
    assert.equal(mine.length, 1);
    assert.match(mine[0], /connection refused/, "the runtime's words are kept");
    assert.match(mine[0], /quota exceeded/, "the push service's words are kept");
    assert.doesNotMatch(mine[0], /push\.example\.test|device-secret-path/, "the URL inside the runtime's sentence is not");
  });

  it("a send that times out is kind 'timeout', with no status", async () => {
    const hung = (_url, init = {}) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    /* AbortSignal.timeout does not hold Node's event loop open; this timer does,
     * and it is also the watchdog for a send that never comes back. */
    let watchdog;
    const o = await Promise.race([
      wp.sendWebPush(sub("slow"), "{}", VAPID, { fetchImpl: hung, timeoutMs: 20 }),
      new Promise((_resolve, reject) => {
        watchdog = setTimeout(() => reject(new Error("the send to a hung endpoint never came back")), 2_000);
      }),
    ]).finally(() => clearTimeout(watchdog));
    assert.equal(o.delivered, false);
    assert.equal(o.status, null);
    assert.equal(o.failure, "timeout");
  });
});

describe("a fan-out every device accepted says nothing new", () => {
  it("writes no delivery line and adds no histogram", async () => {
    const { value: out, lines } = await capturingStderr(() =>
      wp.pushApprovalToWorkspace(fakeDb([sub("d1"), sub("d2")]), "ws1", approval, {
        read: goodEnv,
        fetchImpl: async () => new Response(null, { status: 201 }),
      })
    );
    assert.equal(out.sent, 2);
    assert.equal(out.failed, 0);
    assert.equal(deliveryLines(lines).length, 0);
    const pub = wp.publicFanout(out);
    assert.equal("failure_statuses" in pub, false);
    assert.equal("failure_kinds" in pub, false);
    for (const o of out.outcomes) assert.equal(o.failure, null);
  });
});
