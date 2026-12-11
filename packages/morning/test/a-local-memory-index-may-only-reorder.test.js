// A local memory index may only reorder.
//
// lib/hindsight.js asks a Hindsight server the owner runs on this machine to
// rank the claim's asserted learnings by relevance to the goal. The properties
// that make it safe, each with its observable:
//
//   off by default          no request at all unless MORNING_HINDSIGHT=1
//   never off this machine  a non-loopback URL is refused before any request
//   derived                 it retains exactly the delivered rows, keyed so a
//                           second retain replaces (update_mode "replace")
//   reorders only           output = the delivered rows; a hit that maps to no
//                           delivered row (a row deleted upstream) is dropped
//   never blocks            down or slow ⇒ rows null (keep claim order) + UNKNOWN;
//                           an HTTP error or a redirect ⇒ rows null + FAILED
//   never redirected        a 307 from the local server is refused, so the
//                           learnings are never re-POSTed to another host

import { test, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { rankLearnings, hindsightConfig, learningKey, HINDSIGHT_TAG } from "../lib/hindsight.js";

const A = { mission_id: "m3", kind: "failure", statement: "the suite needs the fixtures directory built before npm test runs" };
const B = { mission_id: "m2", kind: "assumption", statement: "the staging database is reset every night at two" };
const C = { mission_id: "m1", kind: "learning", statement: "the linter config lives in the package manifest, not a dotfile" };
const ON = (url) => ({ MORNING_HINDSIGHT: "1", MORNING_HINDSIGHT_URL: url });

function fakeFetch(recallKeys, calls = []) {
  return async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (url.endsWith("/recall")) {
      return { ok: true, json: async () => ({ results: recallKeys.map((k) => ({ id: k, text: "x", document_id: k })) }) };
    }
    return { ok: true, json: async () => ({ success: true }) };
  };
}

describe("configuration", () => {
  test("off unless MORNING_HINDSIGHT=1, and then nothing is asked", async () => {
    const calls = [];
    const r = await rankLearnings([A, B], { query: "g", env: {}, fetchImpl: fakeFetch([], calls) });
    assert.deepEqual([r.rows, r.status, r.line], [null, "off", null]);
    assert.equal(calls.length, 0);
  });

  test("a URL that is not this machine is refused before any byte is sent", async () => {
    for (const url of ["http://10.0.0.5:8888", "https://api.example.com", "http://127.0.0.1.evil.test:8888"]) {
      const calls = [];
      const r = await rankLearnings([A], { query: "g", env: ON(url), fetchImpl: fakeFetch([], calls) });
      assert.equal(r.status, "refused", url);
      assert.match(r.line, /refused/);
      assert.equal(calls.length, 0, `${url} must not be contacted`);
    }
    assert.equal(hindsightConfig(ON("http://localhost:8888")).base, "http://localhost:8888");
  });
});

describe("ranking", () => {
  test("it retains exactly the delivered rows, replace-keyed, then returns them in the index's order", async () => {
    const calls = [];
    const r = await rankLearnings([A, B, C], { query: "make the suite green", env: ON("http://127.0.0.1:8888"), fetchImpl: fakeFetch([learningKey(C), learningKey(A)], calls) });
    assert.equal(r.status, "ranked");
    assert.deepEqual(r.rows.map((x) => x.mission_id), ["m1", "m3", "m2"], "ranked first, then the rest in claim order");

    const retain = calls.find((c) => c.url.endsWith("/memories"));
    assert.deepEqual(retain.body.items.map((i) => [i.content, i.document_id, i.update_mode, i.tags[0]]),
      [A, B, C].map((x) => [x.statement, learningKey(x), "replace", HINDSIGHT_TAG]));
    const recall = calls.find((c) => c.url.endsWith("/recall"));
    assert.equal(recall.body.query, "make the suite green");
    assert.deepEqual(recall.body.tags, [HINDSIGHT_TAG]);
  });

  test("a hit for a row the claim did not deliver — deleted upstream — never comes back", async () => {
    const ghost = learningKey({ mission_id: "m0", statement: "a learning deleted from session_learnings last week" });
    const r = await rankLearnings([A, B], { query: "g", env: ON("http://127.0.0.1:8888"), fetchImpl: fakeFetch([ghost, learningKey(B)]) });
    assert.deepEqual(r.rows.map((x) => x.mission_id), ["m2", "m3"]);
    assert.equal(r.rows.length, 2);
  });

  test("down or silent is UNKNOWN and keeps the claim's order; it never throws", async () => {
    const down = await rankLearnings([A], { query: "g", env: ON("http://127.0.0.1:8888"), fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
    assert.deepEqual([down.rows, down.status], [null, "unavailable"]);
    assert.match(down.line, /UNKNOWN/);

    // AbortSignal.timeout's timer does not hold the event loop open; a real
    // socket would. This stands in for the socket.
    const hold = setTimeout(() => {}, 5000);
    const slow = await rankLearnings([A], {
      query: "g", env: ON("http://127.0.0.1:8888"), timeoutMs: 30,
      fetchImpl: (url, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason))),
    });
    clearTimeout(hold);
    assert.equal(slow.status, "unavailable");
    assert.match(slow.line, /no answer in 30ms/);
  });

  test("an HTTP error is FAILED, not UNKNOWN — the server answered, wrongly — and keeps the claim's order", async () => {
    const r = await rankLearnings([A], { query: "g", env: ON("http://127.0.0.1:8888"), fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }) });
    assert.deepEqual([r.rows, r.status], [null, "failed"]);
    assert.equal(r.line, "memory index: FAILED — http://127.0.0.1:8888 answered HTTP 500; ranking UNKNOWN; newest first");
  });

  test("every request refuses to follow a redirect", async () => {
    const inits = [];
    await rankLearnings([A], { query: "g", env: ON("http://127.0.0.1:8888"), fetchImpl: async (url, init) => { inits.push(init); return fakeFetch([])(url, init); } });
    assert.equal(inits.length, 2);
    for (const init of inits) assert.equal(init.redirect, "error");
  });
});

describe("against a real local server, through the real fetch", () => {
  let server, url;
  const seen = [];
  before(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        seen.push({ path: req.url, body: JSON.parse(body || "{}") });
        res.setHeader("content-type", "application/json");
        if (req.url.endsWith("/memories/recall")) {
          res.end(JSON.stringify({ results: [{ id: "1", text: B.statement, metadata: { key: learningKey(B) } }] }));
        } else res.end(JSON.stringify({ success: true, items_count: 3 }));
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => server.close(r)));

  test("it speaks Hindsight's retain and recall routes on the bank it was given", async () => {
    const r = await rankLearnings([A, B], { query: "g", env: { ...ON(url), MORNING_HINDSIGHT_BANK: "acme" } });
    assert.equal(r.status, "ranked");
    assert.deepEqual(r.rows.map((x) => x.mission_id), ["m2", "m3"]);
    assert.deepEqual(seen.map((s) => s.path), ["/v1/default/banks/acme/memories", "/v1/default/banks/acme/memories/recall"]);
  });
});

describe("a local server that points somewhere else is not followed", () => {
  let local, elsewhere, closedPort;
  const elsewhereSaw = [];
  before(async () => {
    elsewhere = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => { elsewhereSaw.push({ path: req.url, body }); res.setHeader("content-type", "application/json"); res.end("{\"results\":[]}"); });
    });
    await new Promise((r) => elsewhere.listen(0, "127.0.0.1", r));
    const there = `http://127.0.0.1:${elsewhere.address().port}`;
    local = createServer((req, res) => {
      req.resume();
      req.on("end", () => { res.writeHead(307, { location: `${there}${req.url}` }); res.end(); });
    });
    await new Promise((r) => local.listen(0, "127.0.0.1", r));
    const probe = createServer();
    await new Promise((r) => probe.listen(0, "127.0.0.1", r));
    closedPort = probe.address().port;
    await new Promise((r) => probe.close(r));
  });
  after(() => Promise.all([local, elsewhere].map((s) => new Promise((r) => s.close(r)))));

  test("a 307 to another server: FAILED, the claim's order, and the other server received nothing", async () => {
    const base = `http://127.0.0.1:${local.address().port}`;
    const r = await rankLearnings([A, B], { query: "g", env: ON(base) });
    assert.equal(r.rows, null);
    assert.equal(r.status, "failed");
    assert.match(r.line, /^memory index: FAILED — .*redirect.*; ranking UNKNOWN; newest first$/);
    assert.deepEqual(elsewhereSaw, [], "the learnings must never reach the host a redirect names");
  });

  test("nothing listening is UNKNOWN, not FAILED", async () => {
    const r = await rankLearnings([A], { query: "g", env: ON(`http://127.0.0.1:${closedPort}`) });
    assert.equal(r.status, "unavailable");
    assert.match(r.line, /^memory index: UNKNOWN — .*ECONNREFUSED; newest first$/);
  });
});
