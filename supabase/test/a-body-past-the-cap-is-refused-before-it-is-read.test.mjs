/**
 * A BODY PAST THE CAP IS REFUSED BEFORE IT IS READ (D3, COS-SECURITY-2026-10-29).
 *
 * Every function parsed the whole body before it asked who was calling, and
 * `logged()` cloned the request and parsed it a SECOND time for its log line.
 * Nothing bounded either read, so a stranger with no credential chose how much
 * memory and time each request cost.
 *
 * The layer the defect lives at is the wrapper every `Deno.serve` passes
 * through (`_shared/log.ts` `logged`), so that is where this file asks. The
 * real handlers behind it are asked by
 * `test/a-body-past-the-cap-is-refused-at-every-door.test.js`.
 *
 * Observables that differ between a healthy and a broken wrapper:
 *   · the handler was CALLED or not (a counter it increments);
 *   · the reply status: 413 with `Access-Control-Allow-Origin: *` and reason
 *     `body_too_large`, against whatever the handler would have said;
 *   · how many bytes were PULLED from a stream with no Content-Length: at most
 *     the cap plus one chunk, against the whole stream;
 *   · at exactly the cap the handler is called and sees the same bytes, so the
 *     cap is not a cut of legitimate bodies.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const log = await import(pathToFileURL(join(ROOT, "functions/_shared/log.ts")).href);
const rb = await import(pathToFileURL(join(ROOT, "functions/_shared/request-body.ts")).href);
const MAX = rb.MAX_REQUEST_BODY_BYTES;
/* If the constant is missing, every size below would be NaN and every check a
 * non-check (CLAUDE.md rule 11). The sizes fall back to 2 MiB so the
 * behavioural assertions still run and still fail by name. */
const CAP = Number.isInteger(MAX) && MAX > 0 ? MAX : 2 * 1024 * 1024;
const CHUNK = 64 * 1024;

function counted(totalBytes) {
  const state = { pulled: 0 };
  const stream = new ReadableStream({
    pull(controller) {
      if (state.pulled >= totalBytes) { controller.close(); return; }
      const n = Math.min(CHUNK, totalBytes - state.pulled);
      state.pulled += n;
      controller.enqueue(new Uint8Array(n).fill(0x20)); // spaces: valid JSON whitespace
    },
  });
  return { stream, state };
}

const postStream = (stream) => new Request("http://fn/workspace", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer stwin_x" },
  body: stream,
  duplex: "half",
});

const postText = (text) => new Request("http://fn/workspace", {
  method: "POST",
  headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  body: text,
});

const capture = () => { const lines = []; return { lines, write: (l) => lines.push(l) }; };

describe("the cap is a named number", () => {
  it("MAX_REQUEST_BODY_BYTES is exported from _shared/request-body.ts as a positive integer", () => {
    assert.ok(Number.isInteger(MAX) && MAX > 0, `MAX_REQUEST_BODY_BYTES is ${MAX} — there is no cap`);
  });
});

describe("logged() refuses a body past the cap before the handler runs", () => {
  it("a declared Content-Length past the cap: 413 with CORS, the handler never called, one log line", async () => {
    const c = capture();
    let called = 0;
    const h = log.logged("workspace", async () => { called++; return Response.json({ ok: true }); }, c.write);
    const big = JSON.stringify({ action: "os", pad: "x".repeat(CAP) });
    const res = await h(postText(big));
    assert.equal(called, 0, "the handler ran on a body past the cap");
    assert.equal(res.status, 413);
    assert.equal(res.headers.get("access-control-allow-origin"), "*", "a 413 the browser cannot read is a CORS error, not a refusal");
    const body = await res.json();
    assert.equal(body.reason, "body_too_large");
    assert.equal(body.max_bytes, CAP);
    assert.equal(c.lines.length, 1);
    const line = JSON.parse(c.lines[0]);
    assert.equal(line.status, 413);
    assert.equal(line.reason, "body_too_large");
  });

  it("a stream with no Content-Length is cut at the cap: 413, and at most one chunk past the cap is pulled", async () => {
    let called = 0;
    const h = log.logged("report", async () => { called++; return Response.json({ ok: true }); }, () => {});
    const { stream, state } = counted(CAP * 4);
    const res = await h(postStream(stream));
    assert.equal(called, 0, "the handler ran on a body past the cap");
    assert.equal(res.status, 413);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.ok(state.pulled <= CAP + CHUNK, `pulled ${state.pulled} bytes of a ${CAP * 4}-byte stream; the cap is ${CAP}`);
  });

  it("a body of exactly the cap is served, and the handler reads the same bytes", async () => {
    const c = capture();
    let seen = null;
    const h = log.logged("report", async (req) => { seen = await req.text(); return Response.json({ ok: true }); }, c.write);
    const head = JSON.stringify({ action: "steps", workspace_id: "ws-cap" });
    const text = head + " ".repeat(CAP - Buffer.byteLength(head));
    assert.equal(Buffer.byteLength(text), CAP);
    const res = await h(postText(text));
    assert.equal(res.status, 200);
    assert.equal(seen, text, "the handler did not get the bytes the caller sent");
    const line = JSON.parse(c.lines[0]);
    assert.equal(line.action, "steps", "the log line lost the action of a body inside the cap");
    assert.equal(line.workspace_id, "ws-cap");
  });

  it("requestFacts() on a stream past the cap stops near the cap and logs nulls", async () => {
    const { stream, state } = counted(CAP * 4);
    const facts = await log.requestFacts(postStream(stream));
    assert.deepEqual(facts, { action: null, workspace_id: null });
    /* requestFacts reads a CLONE (it must not spend the caller's body), and a
     * clone is a tee that pulls a few chunks ahead of its reader — measured at
     * three. So the bound is the cap plus four chunks; unbounded it is the
     * whole stream, four times the cap. */
    assert.ok(state.pulled <= CAP + 4 * CHUNK, `requestFacts pulled ${state.pulled} bytes; the cap is ${CAP}`);
  });
});

describe("a handler served WITHOUT the wrapper still refuses (defence in depth)", () => {
  it("readJsonBody() answers 413 with CORS past the cap, and the object inside it", async () => {
    assert.equal(typeof rb.readJsonBody, "function", "_shared/request-body.ts has no readJsonBody");
    const { stream, state } = counted(CAP * 4);
    const over = await rb.readJsonBody(postStream(stream));
    assert.equal(over.ok, false);
    assert.equal(over.response.status, 413);
    assert.equal(over.response.headers.get("access-control-allow-origin"), "*");
    assert.ok(state.pulled <= CAP + CHUNK, `pulled ${state.pulled}`);
    const under = await rb.readJsonBody(postText(JSON.stringify({ action: "get" })));
    assert.equal(under.ok, true);
    assert.deepEqual(under.body, { action: "get" });
  });
});
