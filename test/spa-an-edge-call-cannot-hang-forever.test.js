/**
 * A FETCH WITH NO TIMEOUT IS A SKELETON WITH NO END.
 *
 * `grep -rn AbortController src/` used to return nothing: every Edge call from
 * the browser was a bare `fetch` with no `signal`. A `fetch` promise on a
 * black-holed TCP connection — laptop sleep/wake, a VPN flap, a captive portal
 * that swallows the SYN — never settles. So `OS.runtime.jsx`'s `load()` never
 * reaches its `finally`, `loading` stays true, and /os renders `<OSSkeleton />`
 * for as long as the tab is open: no error, no retry, no diagnosis. The repo
 * has already paid for the neighbouring version of this once — the bootstrap
 * throw that left `loading` true forever and needed an explicit
 * `setLoading(false)`, with the scar written into the comment there.
 *
 * §38: a call we stopped waiting for is Unknown. It is not an empty answer and
 * it is not a failure of the company — so the abort message says the request
 * was stopped and that nothing is known to have succeeded or failed.
 *
 * ── THE SECOND TCP PHASE (2026-09-06) ────────────────────────────────────────
 *
 * The first version of this guard bounded only the HEADERS. `fetch` resolves
 * the moment response headers arrive; the helper then cleared its timer in a
 * `finally` and handed back the Response, and every caller's next line was
 * `await res.json()` with a dead AbortController behind it. A server, proxy or
 * captive portal that returns headers and then stalls the body hung forever —
 * measured here against a real `node:http` server that writes headers and one
 * byte and never ends: headers back in 10ms, `res.json()` still pending 3s
 * later with `timeoutMs = 250`. The same skeleton, one TCP phase later.
 *
 * Worse than hanging: each call site swallowed the read with
 * `.catch(() => ({}))`, so had the abort ever landed during the body it would
 * have been rendered as an EMPTY ANSWER — the §38 fiction the message below
 * exists to prevent. The helper therefore owns the parse, clears the timer only
 * once the body has settled, and returns `{ ok, status, json }`.
 *
 * ── DERIVED, NOT LISTED ──────────────────────────────────────────────────────
 *
 * The coverage check does not enumerate the three call sites. It scans the file
 * for every `fetch(` that is not the one inside the helper and requires there
 * to be none — so a fourth transport added tomorrow is covered without editing
 * this file.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · unwrap any call site back to a bare `await fetch(...)`
 *   · drop the `signal: controller.signal` from the helper
 *   · let the AbortError through unrenamed (the founder would be told
 *     "signal is aborted without reason", which describes nothing)
 *   · return the Response before reading the body, leaving the parse outside
 *     the ceiling (RUN 2026-09-06 — the real-server test below goes red with
 *     "the body read has no wall-clock ceiling")
 *   · swallow a stopped body read into `{}` instead of throwing
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT = readFileSync(join(ROOT, "src/lib/supabase-os-client.js"), "utf8");

/** Brace-balanced text of a top-level `async function <name>(...) {...}`. */
function functionSource(src, name) {
  const marker = `async function ${name}(`;
  const at = src.indexOf(marker);
  assert.ok(at > -1, `HARNESS: \`${marker}\` not found`);
  const open = src.indexOf("{", src.indexOf(")", at));
  let depth = 0;
  let i = open;
  for (; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  assert.ok(i < src.length, `HARNESS: unbalanced braces reading ${name}`);
  return src.slice(at, i + 1);
}

const HELPER_SOURCE = functionSource(CLIENT, "fetchJsonWithTimeout");

/** The real helper, with `fetch` and the timeout constant supplied. */
function helperWith(fetchImpl) {
  // eslint-disable-next-line no-new-func
  return new Function(
    "fetch", "EDGE_TIMEOUT_MS", "AbortController", "setTimeout", "clearTimeout",
    `${HELPER_SOURCE}; return fetchJsonWithTimeout;`,
  )(fetchImpl, 60_000, AbortController, setTimeout, clearTimeout);
}

/**
 * A real HTTP server that answers with headers and then behaves as `body`
 * says. `stall` writes one byte of a JSON object and never ends the response —
 * the captive-portal / half-dead-proxy shape, which no mocked `fetch` can
 * imitate because the two TCP phases only exist on a real socket.
 */
async function server(handler) {
  const srv = createServer(handler);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${srv.address().port}/workspace`,
    async close() {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    },
  };
}

/** Resolves to PENDING after `ms` without holding the event loop open. */
function pendingAfter(ms) {
  return new Promise((resolve) => {
    setTimeout(() => resolve({ settled: "PENDING" }), ms).unref?.();
  });
}

/** What a promise DID within `ms` — resolved, rejected, or still pending. */
function outcomeWithin(promise, ms) {
  return Promise.race([
    promise.then((value) => ({ settled: "resolved", value }), (error) => ({ settled: "rejected", error })),
    pendingAfter(ms),
  ]);
}

describe("PREMISE — the failure this bounds", () => {
  it("load() only clears the skeleton in a finally, so a promise that never settles never clears it", () => {
    const runtime = readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");
    const at = runtime.indexOf("const load = useCallback(");
    const body = runtime.slice(at, runtime.indexOf("\n  }, []);", at));
    assert.match(body, /} finally \{[\s\S]*setLoading\(false\)/);
    assert.match(runtime, /!snapshot && loading &&/, "the skeleton is what the user is left looking at");
  });
});

describe("every Edge call from the browser has a wall-clock ceiling", () => {
  it("no bare fetch is left in the transport — derived from the file, not listed here", () => {
    // Strip the helper itself; whatever `fetch(` remains is an unbounded call.
    const withoutHelper = CLIENT.replace(HELPER_SOURCE, "");
    const bare = [...withoutHelper.matchAll(/[^\w.]fetch\(/g)];
    assert.deepEqual(bare.map((m) => withoutHelper.slice(m.index, m.index + 60)), [],
      "a transport call bypasses the timeout helper and can hang forever");
  });

  it("the helper actually passes a signal — a controller nobody wires up aborts nothing", () => {
    assert.match(HELPER_SOURCE, /signal: controller\.signal/);
    assert.match(HELPER_SOURCE, /controller\.abort\(\)/);
    assert.match(HELPER_SOURCE, /clearTimeout\(timer\)/, "a settled call must not leave a live timer");
  });

  it("THE DEFECT: a fetch that never settles rejects instead of hanging", async () => {
    let aborted = null;
    const hung = (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        aborted = true;
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
    const fetchWithTimeout = helperWith(hung);
    const started = Date.now();
    await assert.rejects(
      () => fetchWithTimeout("https://example.invalid/workspace", { method: "POST" },
        { label: "Supabase workspace", timeoutMs: 30 }),
      (err) => {
        assert.match(err.message, /Supabase workspace/, "the founder must learn WHICH call stopped");
        assert.match(err.message, /did not answer within/);
        assert.match(err.message, /nothing here is known to have succeeded or failed/,
          "§38: a stopped request is Unknown, not a failure and not an empty answer");
        assert.notEqual(err.name, "AbortError", "the raw AbortError message describes nothing to a human");
        return true;
      },
    );
    assert.equal(aborted, true, "the socket was never actually aborted");
    assert.ok(Date.now() - started < 5_000, "the call was not bounded at all");
  });

  it("a call that answers in time is untouched — headers, body and response pass straight through", async () => {
    const seen = [];
    const ok = async (url, init) => {
      seen.push({ url, method: init.method, body: init.body, hasSignal: Boolean(init.signal) });
      return { ok: true, status: 200, json: async () => ({ workspace: { id: "ws_1" } }) };
    };
    const res = await helperWith(ok)("https://x/workspace", {
      method: "POST",
      headers: { apikey: "anon" },
      body: JSON.stringify({ action: "os" }),
    }, { label: "Supabase workspace", timeoutMs: 1000 });
    assert.equal(res.status, 200);
    assert.equal(res.ok, true);
    assert.deepEqual(res.json, { workspace: { id: "ws_1" } }, "the parsed body reaches the caller unchanged");
    assert.deepEqual(seen, [{
      url: "https://x/workspace",
      method: "POST",
      body: '{"action":"os"}',
      hasSignal: true,
    }]);
  });

  it("a body that arrives complete but unparseable is an ANSWER, not a timeout", async () => {
    const garbage = async () => ({
      ok: false,
      status: 502,
      json: async () => { throw new SyntaxError("Unexpected token < in JSON"); },
    });
    const res = await helperWith(garbage)("https://x/workspace", {}, { timeoutMs: 1000 });
    assert.equal(res.status, 502, "the server did answer — the status must survive");
    assert.deepEqual(res.json, {}, "an unreadable body is empty; the status is what the caller renders");
  });

  it("an ordinary network error is still an ordinary network error", async () => {
    const dead = async () => { throw new Error("Failed to fetch"); };
    await assert.rejects(
      () => helperWith(dead)("https://x/workspace", {}, { timeoutMs: 1000 }),
      /Failed to fetch/,
      "a real error must not be relabelled as a timeout",
    );
  });

  it("the ceiling is a named constant, not a number buried in a call site", () => {
    assert.match(CLIENT, /export const EDGE_TIMEOUT_MS = 60_000;/);
  });
});

/**
 * These run against a REAL socket, because the defect they bound does not
 * exist on a mocked `fetch`: only a real server can answer the headers and
 * then stop, and only a real `Response` has a body that is read separately
 * from them.
 */
describe("the ceiling covers the BODY, not just the headers", () => {
  it("THE DEFECT: headers arrive, the body never does — the call must stop, not hang", async () => {
    const stalling = await server((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write("{"); // one byte of a JSON object, and then nothing, forever
    });
    try {
      const started = Date.now();
      const outcome = await outcomeWithin(
        helperWith(fetch)(stalling.url, { method: "POST" },
          { label: "Supabase workspace", timeoutMs: 250 }),
        5_000,
      );
      assert.notEqual(
        outcome.settled, "PENDING",
        "the body read has no wall-clock ceiling: the server sent headers and stalled, "
        + "and 5s later the call had neither answered nor stopped — load() never reaches "
        + "its finally and /os renders the skeleton for as long as the tab is open",
      );
      assert.equal(
        outcome.settled, "rejected",
        "a body we stopped waiting for was rendered as an ANSWER — §38: it is Unknown, not empty",
      );
      assert.match(outcome.error.message, /Supabase workspace/, "the founder must learn WHICH call stopped");
      assert.match(outcome.error.message, /did not answer within \d+s/);
      assert.match(outcome.error.message, /nothing here is known to have succeeded or failed/,
        "the body-phase abort must speak the SAME §38 sentence as the header-phase one");
      assert.notEqual(outcome.error.name, "AbortError", "the raw AbortError describes nothing to a human");
      assert.ok(Date.now() - started < 5_000, "the call was not bounded at all");
    } finally {
      await stalling.close();
    }
  });

  it("the header-phase and body-phase aborts are the same sentence, not two vocabularies", async () => {
    const hung = (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(Object.assign(new Error("x"), { name: "AbortError" })));
    });
    const header = await outcomeWithin(
      helperWith(hung)("https://example.invalid/workspace", { method: "POST" },
        { label: "Supabase workspace", timeoutMs: 250 }),
      5_000,
    );
    const stalling = await server((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write("{");
    });
    let body;
    try {
      body = await outcomeWithin(
        helperWith(fetch)(stalling.url, { method: "POST" },
          { label: "Supabase workspace", timeoutMs: 250 }),
        5_000,
      );
    } finally {
      await stalling.close();
    }
    assert.equal(header.settled, "rejected");
    assert.equal(body.settled, "rejected");
    assert.equal(
      body.error.message, header.error.message,
      "a second vocabulary for the same event teaches the founder two things about one fact",
    );
  });

  it("a body that is merely SLOW, inside the ceiling, still answers", async () => {
    const slow = await server((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"workspace"');
      setTimeout(() => res.end(':{"id":"ws_live"}}'), 120);
    });
    try {
      const res = await helperWith(fetch)(slow.url, { method: "POST" },
        { label: "Supabase workspace", timeoutMs: 4_000 });
      assert.equal(res.ok, true);
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { workspace: { id: "ws_live" } },
        "the ceiling must not abort a call that is simply taking its time");
    } finally {
      await slow.close();
    }
  });
});
