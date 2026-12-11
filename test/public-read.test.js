/**
 * The read-only client the exhibit arrives through.
 *
 * It exists because the exhibit used to come through an SDK imported from a
 * third-party CDN, and that import failed once during testing — the page fell
 * back to its written script and honestly said so, and the visitor still lost
 * the only thing worth seeing. This path has no dependency to fail.
 *
 * The tests below are mostly about query construction, which sounds trivial and
 * is not: a term that quietly stops filtering does not throw, it returns
 * somebody else's rows, and the page renders them without complaint.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { publicClient, APP_ID } from "../web/public-read.js";

/** Capture the URL a call would request, and reply with `rows`. */
function withFetch(rows, { ok = true, status = 200 } = {}) {
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return { ok, status, json: async () => rows };
  };
  return seen;
}

const real = globalThis.fetch;
test.after(() => { globalThis.fetch = real; });

test("a filter becomes query parameters, against the right app", async () => {
  const seen = withFetch([{ id: "s1" }]);
  await publicClient(APP_ID).entities.Step.filter({ mission_id: "m1" }, "seq", 200);
  assert.match(seen[0], new RegExp(`/apps/${APP_ID}/entities/Step\\?`));
  assert.match(seen[0], /mission_id=m1/);
  assert.match(seen[0], /sort=seq/);
  assert.match(seen[0], /limit=200/);
});

test("an undefined term is dropped, not sent as the string 'undefined'", async () => {
  // The failure this prevents is silent: `?mission_id=undefined` matches nothing
  // and renders an empty mission, while a term dropped by the server instead
  // returns every row it can see. Neither throws.
  const seen = withFetch([]);
  await publicClient(APP_ID).entities.Step.filter({ mission_id: undefined, seq: 0 });
  assert.doesNotMatch(seen[0], /undefined/);
  assert.match(seen[0], /seq=0/, "a falsy-but-real value must still be sent");
});

test("null is dropped too", async () => {
  const seen = withFetch([]);
  await publicClient(APP_ID).entities.Step.filter({ mission_id: null });
  assert.doesNotMatch(seen[0], /mission_id/);
});

test("a non-ok response throws instead of rendering an error body as rows", async () => {
  withFetch({ error: "nope" }, { ok: false, status: 403 });
  await assert.rejects(
    () => publicClient(APP_ID).entities.Mission.filter({}),
    /Mission: 403/,
  );
});

test("a non-array body becomes an empty list, never a crash in the caller", async () => {
  // Base44 has answered with an object on at least one error path. The store
  // iterates whatever comes back, and `.map` on an object is a blank page with
  // a stack trace in the console.
  withFetch({ message: "something" });
  assert.deepEqual(await publicClient(APP_ID).entities.Mission.filter({}), []);
});

test("list() is filter() with no query, so both share one code path", async () => {
  const seen = withFetch([]);
  await publicClient(APP_ID).entities.Verdict.list("-created_date", 5);
  assert.match(seen[0], /entities\/Verdict\?/);
  assert.match(seen[0], /sort=-created_date/);
  assert.match(seen[0], /limit=5/);
});

test("any entity name works, because the store asks for them by name", async () => {
  const seen = withFetch([]);
  const c = publicClient(APP_ID);
  await c.entities.Mission.filter({});
  await c.entities.Contract.filter({});
  assert.match(seen[0], /entities\/Mission/);
  assert.match(seen[1], /entities\/Contract/);
});

test("no credential is ever attached", async () => {
  // The client is anonymous on purpose: what it can read is exactly what a
  // stranger can read, so row-level security is what decides, not the frontend.
  let init;
  globalThis.fetch = async (_u, i) => { init = i; return { ok: true, json: async () => [] }; };
  await publicClient(APP_ID).entities.Mission.filter({});
  assert.equal(init, undefined, "no headers, no cookies, no auth of any kind");
});
