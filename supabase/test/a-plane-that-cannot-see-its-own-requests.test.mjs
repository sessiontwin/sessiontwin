/**
 * A PLANE THAT CANNOT SEE ITS OWN REQUESTS IS BLIND.
 *
 * Until 2026-09-17 no Edge function on this plane logged a request. "How
 * long does `advance` take", "which action 500'd last night", "who calls
 * `billing`" — all NOT_MEASURED. `_shared/log.ts` is one JSON line per
 * request, written in a `finally` at the tail of every `Deno.serve`.
 *
 * Two things this file holds apart:
 *   1. THE LINE IS WRITTEN, ONCE, WITH THE SEVEN FIELDS, on success, on a
 *      refusal, and when the handler throws — executed against the real
 *      module with a captured writer.
 *   2. THE LINE CARRIES NO SECRET AND NO BODY. The bearer token, the body's
 *      other keys, and the response's `error` text (PostgREST names
 *      relations) never reach the line — asserted by feeding each one and
 *      grepping the line for it.
 * Then, by source, that all eight handlers are wrapped — a wrapper nobody
 * calls logs nothing.
 *
 * EXECUTED ON THE REAL HANDLERS TOO: `test/harness/supabase-plane/
 * stale-mission-probe.mjs` drives `workspace` and `report` through the
 * wrapper; its stdout carries `{"fn":"workspace","action":"advance",…}`
 * lines before its own result. That run is reported in the commit, not
 * re-spent here.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const log = await import(pathToFileURL(join(ROOT, "functions/_shared/log.ts")).href);

const FUNCTIONS = ["answer", "billing", "health", "notify", "report", "stripe-webhook", "verify", "workspace"];
const SECRET_TOKEN = "stwin_" + "unit_test_token_value_never_logged";

function capture() {
  const lines = [];
  return { lines, write: (l) => lines.push(l) };
}

function post(body, headers = {}) {
  return new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const jsonRes = (data, status = 200) => Response.json(data, { status });

describe("one line per request, seven fields, in finally", () => {
  it("a served request logs fn, action, workspace_id, principal_mode, ms, status", async () => {
    const c = capture();
    const h = log.logged("workspace", async () => jsonRes({ ok: true }), c.write);
    const res = await h(post({ action: "os", workspace_id: "ws-1", secret: "do-not-log" }, { authorization: `Bearer ${SECRET_TOKEN}` }));
    assert.equal(res.status, 200);
    assert.equal(c.lines.length, 1);
    const line = JSON.parse(c.lines[0]);
    assert.deepEqual(Object.keys(line).sort(), ["action", "fn", "ms", "principal_mode", "status", "workspace_id"]);
    assert.equal(line.fn, "workspace");
    assert.equal(line.action, "os");
    assert.equal(line.workspace_id, "ws-1");
    assert.equal(line.principal_mode, "cli_token");
    assert.equal(line.status, 200);
    assert.equal(typeof line.ms, "number");
    assert.ok(line.ms >= 0);
    // The handler still got a readable body — the clone did not spend it.
  });

  it("the handler's body is still readable after the wrapper cloned it", async () => {
    const c = capture();
    let seen = null;
    const h = log.logged("billing", async (req) => { seen = await req.json(); return jsonRes({ ok: true }); }, c.write);
    await h(post({ action: "status", workspace_id: "ws-2" }));
    assert.deepEqual(seen, { action: "status", workspace_id: "ws-2" });
  });

  it("a refusal carries the response's `reason` word and nothing of its `error`", async () => {
    const c = capture();
    const h = log.logged("workspace", async () => jsonRes({ error: 'relation "public.secret_table" does not exist', reason: "repositories_read_failed" }, 500), c.write);
    await h(post({ action: "list_repositories", workspace_id: "ws-1" }));
    const line = JSON.parse(c.lines[0]);
    assert.equal(line.status, 500);
    assert.equal(line.reason, "repositories_read_failed");
    assert.ok(!c.lines[0].includes("secret_table"), "PostgREST text must never reach the log");
  });

  it("a response with only `error` and no `reason` logs neither — error text is never promoted to reason", async () => {
    const c = capture();
    const h = log.logged("workspace", async () => jsonRes({ error: 'relation "public.secret_table" does not exist' }, 500), c.write);
    await h(post({ action: "os" }));
    const line = JSON.parse(c.lines[0]);
    assert.equal(line.status, 500);
    assert.equal("reason" in line, false);
    assert.ok(!c.lines[0].includes("secret_table"));
  });

  it("a handler that throws is still logged, with status null and reason handler_threw, and the throw propagates", async () => {
    const c = capture();
    const h = log.logged("verify", async () => { throw new Error("boom with a secret: " + SECRET_TOKEN); }, c.write);
    await assert.rejects(() => h(post({ action: "verify" })), /boom/);
    assert.equal(c.lines.length, 1);
    const line = JSON.parse(c.lines[0]);
    assert.equal(line.status, null);
    assert.equal(line.reason, "handler_threw");
    assert.ok(!c.lines[0].includes(SECRET_TOKEN));
  });

  it("a GET, a non-JSON body and a malformed body log nulls, never a guess", async () => {
    const c = capture();
    const h = log.logged("health", async () => jsonRes({ ok: true }), c.write);
    await h(new Request("http://fn/health", { method: "GET" }));
    await h(new Request("http://fn/health", { method: "POST", headers: { "content-type": "text/plain" }, body: "action=os" }));
    await h(new Request("http://fn/health", { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" }));
    assert.equal(c.lines.length, 3);
    for (const l of c.lines) {
      const line = JSON.parse(l);
      assert.equal(line.action, null);
      assert.equal(line.workspace_id, null);
      assert.equal(line.principal_mode, "none");
    }
  });

  it("a writer that throws does not turn a served response into a failed one", async () => {
    const h = log.logged("notify", async () => jsonRes({ ok: true }), () => { throw new Error("stdout closed"); });
    const res = await h(post({ action: "x" }));
    assert.equal(res.status, 200);
  });
});

describe("the line carries no secret and no body", () => {
  it("the bearer value, the body's other keys and an email never appear", async () => {
    const c = capture();
    const h = log.logged("workspace", async () => jsonRes({ ok: true, owner_email: "founder@example.com" }), c.write);
    await h(post({ action: "invite", workspace_id: "ws-1", email: "teammate@example.com", license_key: "morn2_do_not_log" }, { authorization: `Bearer ${SECRET_TOKEN}` }));
    const l = c.lines[0];
    for (const forbidden of [SECRET_TOKEN, "teammate@example.com", "founder@example.com", "morn2_do_not_log", "license_key"]) {
      assert.ok(!l.includes(forbidden), `${forbidden} reached the log line`);
    }
  });

  it("over-long action / workspace_id values are cut, so a body cannot smuggle itself through those two keys", async () => {
    const c = capture();
    const h = log.logged("workspace", async () => jsonRes({ ok: true }), c.write);
    await h(post({ action: "x".repeat(500), workspace_id: "y".repeat(500) }));
    const line = JSON.parse(c.lines[0]);
    assert.equal(line.action.length, 80);
    assert.equal(line.workspace_id.length, 80);
  });
});

describe("principal_mode is the credential's shape, never its value", () => {
  const mode = (headers) => log.principalModeFromHeaders(new Headers(headers));
  it("names each shape this plane accepts", () => {
    assert.equal(mode({}), "none");
    assert.equal(mode({ authorization: "Bearer stwin_abc" }), "cli_token");
    assert.equal(mode({ authorization: "Bearer stsa_abc" }), "service_token");
    assert.equal(mode({ authorization: "Bearer aaa.bbb.ccc" }), "user_jwt");
    assert.equal(mode({ authorization: "Bearer founder@example.com" }), "bearer_unrecognized");
    assert.equal(mode({ authorization: "Basic abc" }), "bearer_unrecognized");
    assert.equal(mode({ "stripe-signature": "t=1,v1=abc" }), "stripe_signature");
  });
});

describe("every handler on this plane is wrapped (source shape — the executed half is the probe run named in the header)", () => {
  for (const fn of FUNCTIONS) {
    it(`${fn} wraps its Deno.serve with logged("${fn}", …) and closes it`, () => {
      const src = read(`functions/${fn}/index.ts`);
      assert.match(src, /import \{ logged \} from "\.\.\/_shared\/log\.ts";/);
      const heads = src.match(/^Deno\.serve\(logged\("([a-z-]+)", async \(req\) => \{$/gm) || [];
      assert.equal(heads.length, 1, `${fn}: exactly one wrapped Deno.serve`);
      assert.ok(heads[0].includes(`"${fn}"`), `${fn}: the fn name in the line must be its own`);
      assert.doesNotMatch(src, /^Deno\.serve\(async/m, `${fn}: an unwrapped Deno.serve logs nothing`);
      assert.match(src, /^\}\)\);$/m, `${fn}: the wrapper is closed at the tail`);
    });
  }

  it("the module never logs a body key other than action and workspace_id, and never `error`", () => {
    const src = read("functions/_shared/log.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.match(src, /action: shortString\(body\.action\)/);
    assert.match(src, /workspace_id: shortString\(body\.workspace_id\)/);
    assert.doesNotMatch(src, /body\.error|body\.email|body\.token|authorization.*\.slice|JSON\.stringify\(body\)/);
    assert.match(src, /finally \{/);
    assert.match(src, /reason = "handler_threw"/);
  });
});
