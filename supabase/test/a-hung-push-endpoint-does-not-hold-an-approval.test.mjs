/**
 * A hung push endpoint does not hold an approval.
 *
 * workspace create_approval inserts the approval and then awaits the buzz
 * before it answers. morning's bridge gives that answer 30 seconds
 * (DEFAULT_CLOUD_TIMEOUT_MS in morning/lib/cloud.js); past that the cycle counts
 * the call as failed and posts the same approval again on the next cycle. So a
 * push service that accepts the connection and never answers used to turn one
 * question into a pile of duplicates in their Needs You, a buzz each, and at the
 * open cap it blocked new questions outright.
 *
 * Two things made that possible: sendWebPush awaited fetch with no signal, and
 * pushToWorkspace sent to up to PUSH_FANOUT_CAP endpoints one after another, so
 * one hung endpoint was unbounded and twenty slow ones added up.
 *
 * What these tests hold:
 *   - twenty endpoints that never answer cost one send deadline, not twenty, and
 *     the fan-out returns well inside the bridge's 30 seconds;
 *   - a timed-out send is an OUTCOME (delivered:false, "timed out"), never a throw;
 *   - a slow endpoint is not a dead one — it is not swept from the table;
 *   - a fetch that ignores its signal still cannot hold the send;
 *   - one endpoint that answers is still delivered, beside the hung ones.
 *
 * Nothing here touches the network. The hung fetch honours ONLY the abort
 * signal it is handed: if the sender passes none, it never settles.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { webcrypto } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const wp = await import(pathToFileURL(join(ROOT, "functions/_shared/web-push.ts")).href);

/** morning's bridge timeout for one cloud call. */
const BRIDGE_TIMEOUT_MS = 30_000;
/**
 * The whole fan-out must come back inside this. Well under the bridge's 30 s,
 * because the approval insert and the dead-endpoint sweep share that budget.
 * It is also the watchdog: a fan-out that has not returned by now is the bug.
 */
const FANOUT_BOUND_MS = 12_000;

/* ─────────────────────────── fixtures ─────────────────────────── */

const VAPID = await (async () => {
  const keys = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await webcrypto.subtle.exportKey("jwk", keys.privateKey);
  const pub = new Uint8Array(await webcrypto.subtle.exportKey("raw", keys.publicKey));
  return { publicKey: wp.bytesToB64url(pub), privateKey: jwk.d, subject: "mailto:founder@example.test" };
})();

function env(name) {
  if (name === "VAPID_PUBLIC_KEY") return VAPID.publicKey;
  if (name === "VAPID_PRIVATE_KEY") return VAPID.privateKey;
  if (name === "VAPID_SUBJECT") return VAPID.subject;
  return "";
}

const CLIENT_KEYS = await (async () => {
  const k = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return {
    p256dh: wp.bytesToB64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", k.publicKey))),
    auth: wp.bytesToB64url(webcrypto.getRandomValues(new Uint8Array(16))),
  };
})();

const sub = (id) => ({ id, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, ...CLIENT_KEYS });
const twenty = () => Array.from({ length: 20 }, (_, i) => sub(`s${i + 1}`));

/** The three supabase-js chains the fan-out uses. Records what it writes. */
function fakeDb(rows) {
  const db = {
    deleted: [],
    touched: [],
    from() {
      return {
        update: (patch) => ({
          in: (_col, ids) => ({
            eq: async () => {
              db.touched.push({ patch, ids });
              return { error: null };
            },
          }),
        }),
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

/**
 * A push service that accepts the connection and never answers. It settles
 * only when the signal it was handed aborts — and with no signal, never.
 */
function hungFetch(log) {
  return (url, init = {}) => {
    log.push({ url: String(url), hadSignal: !!init.signal });
    return new Promise((_resolve, reject) => {
      const signal = init.signal;
      if (!signal) return;
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
}

/** Race `work` against a watchdog; the answer says which won and when. */
async function within(ms, work) {
  const started = Date.now();
  let timer;
  const watchdog = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ hung: true }), ms);
  });
  try {
    const out = await Promise.race([work.then((value) => ({ hung: false, value })), watchdog]);
    return { ...out, elapsed: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

const approval = { id: "ap1", question: "Approve the refund?", reason: "payment" };

/* ─────────────────────────── the tests ─────────────────────────── */

describe("a hung push endpoint does not hold an approval", () => {
  it("twenty endpoints that never answer: the fan-out returns inside the bound, every send an undelivered outcome", async () => {
    const calls = [];
    const db = fakeDb(twenty());
    const run = await within(
      FANOUT_BOUND_MS,
      wp.pushApprovalToWorkspace(db, "ws1", approval, { read: env, fetchImpl: hungFetch(calls) }),
    );
    assert.equal(
      run.hung,
      false,
      `the fan-out to 20 hung endpoints had not returned after ${FANOUT_BOUND_MS} ms — `
        + `create_approval would outlast morning's ${BRIDGE_TIMEOUT_MS} ms bridge and the next cycle posts it again`,
    );
    assert.ok(run.elapsed < FANOUT_BOUND_MS, `took ${run.elapsed} ms`);

    const out = run.value;
    assert.equal(calls.length, 20, "every endpoint was tried");
    assert.ok(calls.every((c) => c.hadSignal), "every send carries an abort signal");
    assert.equal(out.ok, true, "a slow device is not a failed approval");
    assert.equal(out.subscriptions, 20);
    assert.equal(out.sent, 0);
    assert.equal(out.failed, 20);
    assert.equal(out.reason, "no_endpoint_accepted");
    assert.equal(out.outcomes.length, 20);
    for (const o of out.outcomes) {
      assert.equal(o.delivered, false, `${o.endpoint} reported delivered`);
      assert.equal(o.status, null, "no push service answered, so there is no status to report");
      assert.match(String(o.error), /timed out/, `${o.endpoint}: ${o.error}`);
      assert.equal(o.gone, false, "a slow endpoint is not a dead one");
    }
    assert.deepEqual(db.deleted, [], "a timeout must not sweep the subscription — the phone may be fine");
    assert.deepEqual(db.touched, [], "nothing was delivered, so nothing is marked seen");
  });

  it("the per-send deadline is a few seconds, and the sends are not one after another", () => {
    const ms = wp.PUSH_SEND_TIMEOUT_MS;
    assert.equal(typeof ms, "number", "web-push.ts exports PUSH_SEND_TIMEOUT_MS");
    assert.ok(Number.isFinite(ms) && ms > 0, `PUSH_SEND_TIMEOUT_MS is ${ms}`);
    /* Twenty sends in series at this deadline would still clear the bound only if
     * the deadline were tiny; the first test is what proves they run together.
     * This one holds the deadline itself under the bound with room to spare. */
    assert.ok(ms <= FANOUT_BOUND_MS / 2, `PUSH_SEND_TIMEOUT_MS ${ms} leaves no room inside ${FANOUT_BOUND_MS} ms`);
    assert.ok(wp.PUSH_FANOUT_CAP * ms > FANOUT_BOUND_MS, "the cap is large enough that serial sends would break the bound");
  });

  it("a fetch that ignores its signal still cannot hold the send", async () => {
    const deaf = () => new Promise(() => {});
    const run = await within(
      2_000,
      wp.sendWebPush(sub("deaf"), "{}", VAPID, { fetchImpl: deaf, timeoutMs: 50 }),
    );
    assert.equal(run.hung, false, "a fetch that never settles and never looks at its signal held the send");
    assert.equal(run.value.delivered, false);
    assert.equal(run.value.gone, false);
    assert.equal(run.value.status, null);
    assert.match(String(run.value.error), /timed out/);
  });

  it("a timed-out send is an outcome, never a throw", async () => {
    let threw = null;
    let out = null;
    try {
      const run = await within(
        2_000,
        wp.sendWebPush(sub("t1"), "{}", VAPID, { fetchImpl: hungFetch([]), timeoutMs: 20 }),
      );
      assert.equal(run.hung, false, "the send to a hung endpoint never came back");
      out = run.value;
    } catch (e) {
      if (e instanceof assert.AssertionError) throw e;
      threw = e;
    }
    assert.equal(threw, null, `sendWebPush threw: ${threw}`);
    assert.equal(out?.delivered, false);
    assert.match(String(out?.error), /timed out/);
  });

  it("one endpoint that answers is delivered beside nineteen that hang", async () => {
    const calls = [];
    const hung = hungFetch(calls);
    const db = fakeDb(twenty());
    const fetchImpl = (url, init) =>
      String(url).endsWith("/s7") ? Promise.resolve(new Response(null, { status: 201 })) : hung(url, init);
    const run = await within(
      FANOUT_BOUND_MS,
      wp.pushApprovalToWorkspace(db, "ws1", approval, { read: env, fetchImpl }),
    );
    assert.equal(run.hung, false, `the fan-out had not returned after ${FANOUT_BOUND_MS} ms`);
    const out = run.value;
    assert.equal(out.sent, 1);
    assert.equal(out.failed, 19);
    assert.equal(out.reason, null);
    assert.deepEqual(
      out.outcomes.filter((o) => o.delivered).map((o) => o.id),
      ["s7"],
    );
    assert.deepEqual(out.outcomes.map((o) => o.id), twenty().map((r) => r.id), "outcomes keep the read order");
    assert.equal(db.touched.length, 1);
    assert.deepEqual(db.touched[0].ids, ["s7"], "only the endpoint that answered is marked seen");
    assert.deepEqual(db.deleted, []);
  });
});
