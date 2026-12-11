/**
 * A SERVER FAILURE NAMES NO TABLE — IN THE FOUR HANDLERS BESIDE `workspace`.
 * Audit 2026-09-28, the second half of `a-server-failure-names-no-table`.
 *
 * `workspace/index.ts` was converted first (`_shared/client-error.ts`). The
 * same shape stood in `verify`, `answer`, `notify` and `stripe-webhook`:
 *
 *   verify         json({ error: missionErr.message }, 500) × 3, the verdict
 *                  write's insErr?.message, and a catch-all String(e.message)
 *   answer         wsErr / loadErr / updErr .message × 3, a catch-all, and
 *                  two 200s whose `lease_release_error` / `plan_adopt_error`
 *                  carried the database's sentence after the answer landed
 *   notify         loadErr / objErr .message × 2 and a catch-all
 *   stripe-webhook every `retry(reason, x.error.message)` in
 *                  `_shared/stripe-webhook.ts`, the plan write's message, the
 *                  NOT_RECORDED ledger line, and the control-plane catch —
 *                  Stripe's delivery log shows the body to anyone with
 *                  dashboard access, so it is a client like any other.
 *
 * Now each gives the client `code: "internal_error"` and a sentence this
 * repository wrote, keeps every `reason` word it had, and sends the database's
 * words to the function log. Three layers, each proven:
 *   1. the real handlers EXECUTED under Deno with a table failing in
 *      PostgREST's shape and a planted marker — the marker must reach the log
 *      and never the body (test/harness/supabase-plane/other-handlers-server-error-probe.mjs);
 *   2. the webhook's retry paths executed under Node through the real module;
 *   3. a source guard over every shape that used to carry `.message`, with a
 *      planted-defect proof that it fires on each.
 */
import { it, before, after } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const DB_WORDS = /duplicate key|constraint|relation "|does not exist/;

describe("executed: the real handlers with a table failing the way PostgREST fails", () => {
  let probe = null;
  before(() => {
    try {
      const out = execFileSync("deno", ["run", "-A", join(REPO, "test/harness/supabase-plane/other-handlers-server-error-probe.mjs")], {
        cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
      });
      probe = { denoAvailable: true, results: JSON.parse(out.trim().split("\n").pop()) };
    } catch (err) {
      if (/ENOENT|not found/i.test(String(err?.message))) probe = { denoAvailable: false, results: null };
      else throw err;
    }
  });

  it("deno is installed, or this block proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "deno is not installed — every assertion in this block is NOT_MEASURED, not passing");
  });

  /* name → [status the failing call answers, reason word it keeps (or null)] */
  const CASES = {
    verify_mission_read: [500, null],
    verify_catch_all: [500, null],
    answer_approval_read: [500, null],
    answer_catch_all: [500, null],
    notify_send: [500, null],
    notify_send_objective: [500, null],
    notify_catch_all: [500, null],
    stripe_workspace_lookup: [500, "workspace_lookup_failed"],
    /* audit F116 — the worker door. */
    report_pending_read: [500, null],
    report_environment_read: [500, null],
    report_claim_mission_read: [503, "mission_read_failed"],
  };

  for (const [name, [status, reason]] of Object.entries(CASES)) {
    it(`${name}: a ${status} with code internal_error, the marker in the log and nowhere in the body`, () => {
      const { marker } = probe.results;
      const r = probe.results[name];
      assert.ok(r, `${name} was not probed`);
      assert.notEqual(r.control.status, 500, `${name}'s control call failed too — the probe measures a broken fixture: ${r.control.text}`);
      assert.equal(r.failed.status, status, `${name} answered ${r.failed.status}: ${r.failed.text}`);
      assert.ok(!r.failed.text.includes(marker), `${name} handed the database's sentence to the client: ${r.failed.text}`);
      assert.doesNotMatch(r.failed.text, DB_WORDS);
      const body = JSON.parse(r.failed.text);
      assert.equal(body.code, "internal_error");
      assert.equal(typeof body.error, "string");
      if (reason) assert.equal(body.reason, reason, `${name} lost its reason word`);
      assert.ok(r.log.some((l) => l.includes(marker)), `${name}: the detail never reached the log`);
    });
  }

  /* Rework of audit F116: `recorded.errors` on report start and claim is
   * copied out of `_shared/employee-grant.ts`, a shared helper no source guard
   * below reads, whose `writeFailure` put the database's sentence there. The
   * call succeeds — the mission exists, the lease is taken — so the failure is
   * reported in the 200 body as the table and a fixed word, and the sentence
   * goes to the log. */
  const GRANT_CASES = {
    report_start_grant_steps: ["mission_steps: insert_failed", "mission_steps: seq_read_failed"],
    report_claim_grant_steps: ["mission_steps: seq_read_failed"],
    report_start_grant_carriage: ["skill_carries: insert_failed"],
  };
  for (const [name, errors] of Object.entries(GRANT_CASES)) {
    it(`${name}: recorded.errors names the table and a fixed word, never the database's sentence`, () => {
      const { marker } = probe.results;
      const r = probe.results[name];
      assert.ok(r, `${name} was not probed`);
      assert.equal(r.control.status, 200, `${name}'s control call failed — broken fixture: ${r.control.text}`);
      assert.deepEqual(JSON.parse(r.control.text).recorded.errors, [], `${name}'s control recorded a failure`);
      assert.equal(r.failed.status, 200, `the mission exists; a best-effort write is reported, not a failure: ${r.failed.text}`);
      assert.ok(!r.failed.text.includes(marker), `${name} handed the database's sentence to the client: ${r.failed.text}`);
      assert.doesNotMatch(r.failed.text, DB_WORDS);
      assert.deepEqual(JSON.parse(r.failed.text).recorded.errors, errors);
      assert.ok(r.log.some((l) => l.includes(marker)), `${name}: the detail never reached the log`);
    });
  }

  /* Audit F114: the push fan-out's own read. `notify send` answered 200
   * {reason:"subscriptions_unreadable", error:"<the database's sentence>"} —
   * the QA probe had failed only the approvals and objectives tables. */
  for (const name of ["notify_send_push_read", "notify_send_push_read_threw"]) {
    it(`${name}: a failed push_subscriptions read is a 503 that names no relation, and the log has it`, () => {
      const { marker } = probe.results;
      const r = probe.results[name];
      assert.ok(r, `${name} was not probed`);
      assert.equal(r.control.status, 200, `${name}'s control call did not reach the fan-out: ${r.control.text}`);
      assert.equal(JSON.parse(r.control.text).reason, "no_subscriptions", "the control must have READ the subscriptions");
      assert.ok(!r.failed.text.includes(marker), `${name} handed the database's sentence to the client: ${r.failed.text}`);
      assert.doesNotMatch(r.failed.text, DB_WORDS);
      const body = JSON.parse(r.failed.text);
      assert.equal(body.reason, "subscriptions_unreadable", `${name} lost its reason word`);
      assert.equal(body.code, "internal_error");
      assert.equal(r.failed.status, 503, `a read that failed is not a 200: ${r.failed.text}`);
      assert.ok(r.log.some((l) => l.includes(marker)), `${name}: the detail never reached the log`);
    });
  }

  it("answer: a lease release that fails AFTER the answer is recorded says so in this repository's words", () => {
    const { marker } = probe.results;
    const r = probe.results.answer_lease_release;
    assert.equal(r.control.status, 200);
    assert.equal(JSON.parse(r.control.text).lease_released, true, "the control release did not happen — broken fixture");
    assert.equal(r.failed.status, 200, "the answer itself was recorded; the partial failure is reported, not a 500");
    const body = JSON.parse(r.failed.text);
    assert.equal(body.lease_released, false);
    assert.equal(typeof body.lease_release_error, "string");
    assert.ok(!r.failed.text.includes(marker), `lease_release_error carried the database's sentence: ${body.lease_release_error}`);
    assert.doesNotMatch(body.lease_release_error, DB_WORDS);
    assert.ok(r.log.some((l) => l.includes(marker)), "the release failure never reached the log");
  });
});

describe("executed under Node: every webhook retry keeps its reason and drops the database's words", () => {
  const SECRET = "whsec_" + "unit_test_not_a_real_secret";
  const NOW = 1_760_000_000;
  const MARK = "tbl_webhook_marker_91ad";
  const pg = () => ({ code: "42501", message: `permission denied for relation public.${MARK}` });
  const logged = [];
  const realError = console.error;
  let wh;

  before(async () => {
    wh = await import(pathToFileURL(join(ROOT, "functions/_shared/stripe-webhook.ts")).href);
    console.error = (...a) => { logged.push(a.map(String).join(" ")); };
  });
  after(() => { console.error = realError; });

  async function sign(payload) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${NOW}.${payload}`));
    return `t=${NOW},v1=${[...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  }

  const cancellation = {
    id: "evt_cancel_retry",
    type: "customer.subscription.deleted",
    created: NOW,
    data: { object: { id: "sub_live", status: "canceled", customer: "cus_x", metadata: { workspace_id: "ws-42" } } },
  };

  async function deliver(over) {
    const rawBody = JSON.stringify(cancellation);
    return wh.runStripeWebhook({
      rawBody,
      signatureHeader: await sign(rawBody),
      secret: SECRET,
      nowSec: NOW,
      loadWorkspace: async () => ({ data: { id: "ws-42", plan: "pro" }, error: null }),
      updateWorkspace: async () => ({ data: { id: "ws-42", plan: "free" }, error: null }),
      env: {},
      resolveByCustomer: async () => ({ data: null, error: null }),
      idempotency: { claim: async () => ({ ok: true, duplicate: false }), release: async () => ({}) },
      events: { record: async () => ({ error: null }) },
      ...over,
    });
  }

  const RETRIES = {
    customer_lookup_failed: { resolveByCustomer: async () => ({ data: null, error: pg() }) },
    workspace_lookup_failed: { loadWorkspace: async () => ({ data: null, error: pg() }) },
    idempotency_claim_failed: { idempotency: { claim: async () => ({ ok: false, duplicate: false, error: pg() }), release: async () => ({}) } },
    plan_write_failed: { updateWorkspace: async () => ({ data: null, error: pg() }) },
  };

  for (const [reason, over] of Object.entries(RETRIES)) {
    it(`${reason}: 500, reason kept, code internal_error, the database's words in the log only`, async () => {
      const before = logged.length;
      const out = await deliver(over);
      assert.equal(out.status, 500, JSON.stringify(out.body));
      assert.equal(out.body.reason, reason);
      assert.equal(out.body.code, "internal_error");
      assert.doesNotMatch(JSON.stringify(out.body), new RegExp(`${MARK}|permission denied`));
      assert.ok(logged.slice(before).some((l) => l.includes(MARK)), `${reason}: the detail never reached the log`);
    });
  }

  it("the control: nothing failing, the cancellation applies", async () => {
    const out = await deliver({});
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.plan, "free");
  });
});

/**
 * THE SOURCE GUARD. The three shapes the workspace guard covers, plus the
 * three shapes these handlers used and it did not: a `*Error` variable
 * assigned from `.message`, a `retry(…, x.message)` and a template that
 * interpolates `.message` into a body string.
 *
 * Widened 2026-09-29 (audit F12): the key pattern was `[a-z]+_error`, which
 * cannot match a key with two underscores (`answer_read_error`), and a
 * per-line scan could not see `.message` on the ternary line under
 * `const twinReadError = historyErr`. Both were live leaks in answer.
 */
const RAW = [
  /(?<![\w.])(error|note|[a-z_]+_error):\s*(?:String\()?\(?[A-Za-z_][\w.]*(?:\s+as\s+Error\))?\??\.message\b/,
  /(?<![\w.])(error|note|[a-z_]+_error):\s*`[^`]*\$\{[^}]*\.message/,
  /(?<![\w.])(error|note|[a-z_]+_error):\s*msg\b/,
  /* audit F116: a refusal's `detail` carried the sentence in verify and report. */
  /(?<![\w.])detail:\s*(?:String\()?[A-Za-z_][\w.]*\??\.message\b/,
  /\b[A-Za-z]*Error\s*=\s*String\(\s*\(?[A-Za-z_][\w.]*(?:\s+as\s+Error\))?\??\.message/,
  /^\s*[?:]\s*String\(\s*\(?[A-Za-z_][\w.]*(?:\s+as\s+Error\))?\??\.message/,
  /\bretry\(\s*"[^"]*",\s*[^)]*\.message/,
  /* F116 rework: employee-grant.ts's writeFailure built `detail` this way and
   * returned it as `${table}: ${detail}` into report's recorded.errors. */
  /\bdetail\s*=\s*String\(\s*\(?[A-Za-z_][\w.]*(?:\s+as\s+Error\))?\??\.message/,
  /`[^`]*\$\{[^}]*\.message[^}]*\}[^`]*`/,
];

function rawSites(code) {
  const out = [];
  code.split("\n").forEach((line, i) => {
    if (RAW.some((rx) => rx.test(line))) out.push(`${i + 1}: ${line.trim()}`);
  });
  return out;
}

const FILES = [
  "functions/verify/index.ts",
  "functions/answer/index.ts",
  "functions/notify/index.ts",
  "functions/stripe-webhook/index.ts",
  "functions/_shared/stripe-webhook.ts",
  /* Added by audit F107 (2026-09-29): the sweep stopped short of billing.
   * Its `detail:` shape is guarded in a-billing-failure-names-no-table.test.mjs,
   * and the checkout plan writes are executed there. */
  "functions/billing/index.ts",
  /* Audit F13: the chat actions' failures are built here, not in workspace/index.ts. */
  "functions/_shared/employee-chat.ts",
  "functions/report/index.ts",
  /* Rework of audit F116: the helper whose `errors` report start and claim
   * copy into their bodies. Executed above; guarded here by its own shape. */
  "functions/_shared/employee-grant.ts",
];

describe("no response in these handlers carries a database sentence", () => {
  for (const rel of FILES) {
    it(`${rel}: no error / note / *_error built from .message`, () => {
      assert.deepEqual(rawSites(blankComments(read(rel))), []);
    });
  }

  it("each handler's catch-all hands the client internalError, not the thrown message", () => {
    for (const rel of ["functions/verify/index.ts", "functions/answer/index.ts", "functions/notify/index.ts", "functions/report/index.ts"]) {
      const code = blankComments(read(rel));
      const tail = code.slice(code.lastIndexOf("} catch (e) {"));
      assert.match(tail, /return json\(internalError\("[a-z-]+", e\), 500\);/, rel);
    }
  });

  it("PLANTED DEFECT: the guard fires on each shape it replaced", () => {
    const clean = blankComments(read("functions/answer/index.ts"));
    for (const planted of [
      '    if (wsErr) return json({ error: wsErr.message }, 500);',
      '      return json({ error: insErr?.message || "verdict write failed" }, 500);',
      '    return json({ error: String((e as Error).message || e) }, 500);',
      '        leaseReleaseError = String(relErr.message || relErr.code || "update failed").slice(0, 300);',
      '    if (found.error) return retry("customer_lookup_failed", found.error.message);',
      '      ? (isUniqueViolation(wrote.error) ? "x" : `NOT_RECORDED: ${wrote.error.message || "unknown"}`)',
      '          answer_read_error: String(latestErr.message || latestErr.code || "read failed").slice(0, 300),',
      '    const twinReadError = historyErr\n      ? String(historyErr.message || historyErr.code || "read failed").slice(0, 300)\n      : null;',
      '    detail: fault?.message ? String(fault.message) : null,',
      '              map_id_read_error: String(existingErr.message || existingErr.code || "read failed").slice(0, 300),',
      '  const detail = String(e?.message || e?.code || err || "write failed").slice(0, 300);',
    ]) {
      assert.equal(rawSites(`${clean}\n${planted}`).length, 1, `the guard missed: ${planted.trim()}`);
    }
  });
});
