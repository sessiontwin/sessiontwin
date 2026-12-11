/**
 * A GATE MAY FAIL, BUT IT MAY NOT DIE — AND IT MAY NOT SHRUG.
 *
 * `bin/check-secrets.js` is the last check standing in front of `npm run deploy`.
 *
 * ── The first defect: it died. Measured against production 2026-08-20 ────────
 *
 *     check-secrets  repo=sessiontwin/sessiontwin-demo
 *       (health forbidden — set CRON_SECRET …)
 *     Failed to execute script: AxiosError: Request failed with status code 403
 *         at settle (…/axios/lib/core/settle.js:19:12)
 *
 * `repo/whoami` returned 403 ("repository not registered"). The call was bare,
 * so it threw; the script died on the stack trace before any `fail()` ran, and
 * through a pipe it reported **exit 0**. The gate could not fail. It could only
 * crash, and a crash read as success to anything reading the exit code.
 *
 * `health` had been wrapped in `try/catch` from the start. The two `repo` calls
 * had not. Nothing distinguished them but the order they were written in. The
 * fix is one non-throwing `invoke()` that every platform call goes through, and
 * the source assertions below hold that shape because the next call added here
 * will be written by someone who has not read this paragraph.
 *
 * ── The second defect: it shrugged. Measured 2026-09-03 ──────────────────────
 *
 *     check-secrets  repo=sessiontwin/sessiontwin-demo
 *       (health probe failed — health could not be reached: base44 is not defined)
 *       ✗ repo/whoami: repo could not be reached: base44 is not defined
 *
 * Two things wrong, and only one of them visible. The gate was probing Base44 —
 * the plane this product LEFT on 2026-08-22 — so it was measuring nothing at
 * all. And the health probe's failure was printed as a **parenthetical**, not a
 * `✗`: it did not increment `failed` and did not touch the exit code. With the
 * second probe green, that gate printed a dead control plane and exited 0.
 *
 * The exit code was never the bug people thought it was: run directly the old
 * file exited 1, and the reported `exit=0` came from reading `$?` after a pipe,
 * where it belongs to the last command in the pipeline. The real bug is the
 * shrug — a probe that could not be measured, reported as a note, gate green.
 *
 * So the assertions here are behavioural, not just structural. The gate is run
 * as a subprocess against a stub plane on 127.0.0.1 (no network, no
 * credentials, the real ~/.morning files explicitly pointed away from), and the
 * three cases that matter are measured:
 *
 *   healthy plane        → exit 0, no ✗
 *   health answers 503   → exit 1, and a ✗ naming health
 *   no service token     → exit 2, and a `blocked:` block with missing/why/do
 *
 * All three are red against the file as it stood before 2026-09-03.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createServer } from "node:http";
import { execFile } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = join(ROOT, "bin/check-secrets.js");
const SRC = readFileSync(GATE, "utf8");

/** Source with block and line comments removed — the prose here quotes the bug. */
function code(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/**
 * Every `fail(...)` call with its full argument list, paren-balanced.
 *
 * The old regex was `/\bfail\(([^\n]*)\)/g`, which sees nothing at all when a
 * call is wrapped across lines — so a one-argument `fail(` could be added on
 * two lines and this file would report zero violations. Scan instead.
 */
function failCalls(text) {
  const out = [];
  for (const m of text.matchAll(/\bfail\(/g)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < text.length && depth > 0; i += 1) {
      if (text[i] === "(") depth += 1;
      else if (text[i] === ")") depth -= 1;
    }
    if (depth === 0) out.push(text.slice(m.index + m[0].length, i - 1));
  }
  return out;
}

/* ── A stub plane, so the gate can be run without credentials or network ───── */

let server;
let stubBase;
/** Mutated per test to make one probe answer badly. */
let planeState;

function resetPlane() {
  planeState = {
    health: { status: 200, body: { ok: true, service: "sessiontwin", platform: "supabase-edge", db: { ok: true, ms: 12 } } },
    modelLane: { ok: true, model_lane_configured: true, missing: [] },
    /* Added 2026-09-06 with the stranger-to-paid-account probes. These two are
     * the LIVE answers, copied from a real run against
     * the hosted project's plane that day: the door is invite-only and
     * the webhook signing secret is unset. A healthy plane is therefore still
     * exit 0 with no ✗ — both states are `·`, not failures. Nothing in this
     * file's assertions moved; a stub that 404s an endpoint the plane answers
     * is a fixture that has gone stale, not a gate that has gone strict.
     * Branch-by-branch coverage of the new probes lives in
     * test/a-secret-that-is-set-wrong-is-not-a-secret-that-is-absent.test.js. */
    signupStatus: { status: 200, body: { ok: true, invite_only: true } },
    webhook: {
      status: 503,
      body: {
        ok: false,
        received: false,
        verified: false,
        processed: false,
        error: "Stripe webhook is not configured",
        blocked: {
          missing: "STRIPE_WEBHOOK_SECRET",
          why: "STRIPE_WEBHOOK_SECRET is not set on this deployment",
          do: "Add the endpoint in Stripe → Developers → Webhooks, copy its signing secret, and set STRIPE_WEBHOOK_SECRET in Supabase → Project → Edge Functions → Secrets. No code change is required.",
        },
      },
    },
  };
}

before(async () => {
  resetPlane();
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = (() => { try { return JSON.parse(raw || "{}"); } catch { return {}; } })();
      const send = (status, obj) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      if (req.url === "/health") return send(planeState.health.status, planeState.health.body);
      if (req.url === "/workspace" && body.action === "os") {
        return send(200, { ok: true, management: { state: "live" } });
      }
      if (req.url === "/workspace" && body.action === "list_repositories") {
        return send(200, {
          ok: true,
          repositories: [{ full_name: "stub-owner/stub-repo", status: "active", default_branch: "main" }],
        });
      }
      if (req.url === "/workspace" && body.action === "social_accounts") {
        return send(200, { ok: true, publisher_configured: true, accounts: [] });
      }
      if (req.url === "/workspace" && body.action === "signup_status") {
        return send(planeState.signupStatus.status, planeState.signupStatus.body);
      }
      if (req.url === "/stripe-webhook") {
        return send(planeState.webhook.status, planeState.webhook.body);
      }
      if (req.url === "/workspace" && body.action === "model_lane_status") {
        // A healthy plane answers this; whether the lane is ARMED is a
        // separate question, and an unarmed one is `·`, never ✗ (the lane is
        // dark by design until the founder arms it).
        return send(200, planeState.modelLane);
      }
      if (req.url === "/notify") {
        return send(200, { ok: true, configured: true, public_key: "stub", subject_set: true, secret_names: ["VAPID_PUBLIC_KEY", "VAPID_SUBJECT"] });
      }
      if (req.url === "/billing") {
        return send(200, {
          ok: true,
          stripe_configured: true,
          stripe: { mode: "test", can_confirm: true, missing: [], malformed: [] },
          success_url: "https://sessiontwin.ai/billing-success",
        });
      }
      return send(404, { error: `no stub for ${req.url}` });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  stubBase = `http://127.0.0.1:${server.address().port}`;
});

after(() => server?.close());

/**
 * Run the gate as a subprocess. The real machine's credentials are deliberately
 * pointed away from: a test that quietly picked up ~/.morning would pass here
 * and fail on anyone else's laptop, and would be measuring production.
 */
function runGate(overrides = {}) {
  const env = {
    ...process.env,
    MORNING_SERVICE_ENV: join(ROOT, "test", "__no_such_service_env__"),
    MORNING_CLOUD_JSON: join(ROOT, "test", "__no_such_cloud_json__"),
    SESSIONTWIN_API_BASE: stubBase,
    SESSIONTWIN_WORKSPACE_ID: "00000000-0000-4000-8000-000000000000",
    SESSIONTWIN_SERVICE_TOKEN: `stsa_${"0".repeat(64)}`,
    SESSIONTWIN_REPO: "stub-owner/stub-repo",
    CHECK_SECRETS_TIMEOUT_MS: "4000",
    ...overrides,
  };
  return new Promise((resolve) => {
    execFile(process.execPath, [GATE], { env, timeout: 30000 }, (err, stdout, stderr) => {
      resolve({ code: err?.code ?? 0, out: `${stdout}${stderr}` });
    });
  });
}

describe("a gate may fail, but it may not die", () => {
  it("declares one non-throwing invoke helper", () => {
    assert.match(
      code(SRC),
      /async function invoke\(/,
      "check-secrets must funnel platform calls through a single invoke() helper",
    );
  });

  it("the helper catches, and returns an error body instead of throwing", () => {
    const helper = /async function invoke\(([\s\S]*?)\n}/.exec(code(SRC));
    assert.ok(helper, "invoke() not found");
    assert.match(helper[1], /catch/, "invoke() must catch");
    assert.match(helper[1], /return\s*\{[\s\S]*error/, "invoke() must return an error body");
    assert.doesNotMatch(helper[1], /\bthrow\b/, "invoke() must never rethrow — that is the bug");
  });

  it("no platform call bypasses the helper", () => {
    // The 2026-08-20 shape was a bare `base44.functions.invoke(...)`. The plane
    // changed on 2026-08-22 and the calls are `fetch` now, so guard the door
    // that exists: a bare fetch outside invoke() is the same defect wearing the
    // new plane's clothes.
    const body = code(SRC).replace(/async function invoke\([\s\S]*?\n}/, "");
    const bare = [
      ...[...body.matchAll(/\bfetch\s*\(/g)].map(() => "fetch"),
      ...[...body.matchAll(/base44\.functions\.invoke\s*\(\s*["']([^"']+)["']/g)].map((m) => m[1]),
    ];
    assert.deepEqual(
      bare,
      [],
      `these platform calls bypass invoke() and can kill the gate: ${bare.join(", ")}. `
        + "Call invoke(name, args) instead.",
    );
  });

  it("a failed check exits non-zero", () => {
    // Without this the gate can report failures and still tell a deploy script
    // that everything is fine.
    assert.match(code(SRC), /if\s*\(failed\)[\s\S]{0,200}process\.exit\(1\)/,
      "check-secrets must exit(1) when any check failed");
  });

  it("every reachable failure names a remedy", () => {
    // `fail(label)` with no hint leaves the operator with a symptom and no move.
    const calls = failCalls(code(SRC));
    assert.ok(calls.length >= 3, `expected several failure branches, found ${calls.length}`);
    const hintless = calls.filter((c) => !c.includes(","));
    assert.deepEqual(hintless, [], `fail() without a remedy: ${hintless.join(" | ")}`);
  });
});

describe("the gate measures the plane that exists, and never shrugs", () => {
  it("a healthy plane is exit 0 with no ✗", async () => {
    resetPlane();
    const { code: exit, out } = await runGate();
    assert.equal(exit, 0, `expected exit 0 on a healthy stub plane, got ${exit}:\n${out}`);
    assert.doesNotMatch(out, /✗/, `a healthy plane must print no ✗:\n${out}`);
    assert.match(out, /✓ health/, `the gate must actually probe health:\n${out}`);
  });

  it("a health probe that fails is a ✗ and a non-zero exit, not a parenthetical", async () => {
    // THIS IS THE 2026-09-03 DEFECT. The old file printed
    //   (health probe failed — health could not be reached: …)
    // and did not increment `failed`. A dead control plane with the other probe
    // green exited 0 — the gate reported the failure and told the deploy to go.
    resetPlane();
    planeState.health = { status: 503, body: { ok: false, db: { ok: false, error: "connection refused" } } };
    const { code: exit, out } = await runGate();
    assert.match(out, /✗[^\n]*health/, `a failed health probe must be a ✗ line:\n${out}`);
    assert.notEqual(exit, 0, `a ✗ must force a non-zero exit, got ${exit}:\n${out}`);
  });

  it("no token means exit non-zero and a blocked block, not a pass", async () => {
    // "I could not look" is not "it is fine". The gate that measures nothing
    // must say so in the shape an operator can act on.
    const { code: exit, out } = await runGate({ SESSIONTWIN_SERVICE_TOKEN: "" });
    assert.notEqual(exit, 0, `a gate that cannot measure must exit non-zero, got ${exit}:\n${out}`);
    assert.match(out, /blocked:/, `expected a blocked: block:\n${out}`);
    assert.match(out, /missing:[^\n]*SESSIONTWIN_SERVICE_TOKEN/, `blocked must name what is missing:\n${out}`);
    assert.match(out, /why:/, `blocked must say why:\n${out}`);
    assert.match(out, /do:/, `blocked must say what to do:\n${out}`);
    assert.doesNotMatch(out, /✓/, `nothing was measured, so nothing may be a ✓:\n${out}`);
  });

  it("a secret this machine cannot see prints ? UNKNOWN, never ✓", async () => {
    /* Re-anchored 2026-09-04. This used to name SESSIONTWIN_ANTHROPIC_KEY,
     * because at the time nothing on the plane reported it. It is now
     * measured (workspace/model_lane_status → model_lane_configured), so
     * asserting it still prints `?` would pin the gate to a blindness that
     * has been fixed. The RULE is what this test guards, not that one name:
     * ENCRYPTION_SECRET is still genuinely unreadable from here — reporting
     * it would be a presence oracle on a key — and it carries the rule now. */
    resetPlane();
    const { out } = await runGate();
    assert.match(out, /\? ENCRYPTION_SECRET: UNKNOWN from here/, out);
    assert.doesNotMatch(out, /✓ ENCRYPTION_SECRET/, out);
  });

  it("the model lane's armed-ness is measured, and dark is not a failure", async () => {
    /* The other half of the re-anchoring above: the secret that left the
     * unknown list must actually be measured, in both of its states, or it
     * simply stopped being reported at all. */
    resetPlane();
    const armed = await runGate();
    assert.match(armed.out, /✓ SESSIONTWIN_ANTHROPIC_KEY/, armed.out);
    assert.doesNotMatch(armed.out, /\? SESSIONTWIN_ANTHROPIC_KEY/, armed.out);

    planeState.modelLane = { ok: true, model_lane_configured: false, missing: ["SESSIONTWIN_ANTHROPIC_KEY"] };
    const dark = await runGate();
    assert.match(dark.out, /· model lane\s+dark/, dark.out);
    assert.doesNotMatch(dark.out, /✗[^\n]*ANTHROPIC/, `dark is a state, not a fault:\n${dark.out}`);
    assert.equal(dark.code, 0, `an unarmed lane must not block a deploy:\n${dark.out}`);
  });
});

/* WHICH REPOSITORY IS CONFIGURATION (2026-10-24). The registered-repo check
 * used to fall back to the hosted product's own repository when
 * SESSIONTWIN_REPO was unset — a stranger's gate would look for somebody
 * else's repository on their plane. Unset now fails check 3 by name. The
 * observable is the exit code and the named line, from the real gate run
 * against the stub plane; the registered repository in the stub is not
 * consulted at all when there is no name to look for. */
describe("the registered-repo check has no built-in repository", () => {
  it("SESSIONTWIN_REPO unset (and no GITHUB_REPOSITORY) fails by name, exit 1", async () => {
    const r = await runGate({ SESSIONTWIN_REPO: "", GITHUB_REPOSITORY: "" });
    assert.match(r.out, /✓|✗|·|\?/, `harness failure: the gate printed no check line at all:\n${r.out}`);
    assert.match(r.out, /✗ registered repo — SESSIONTWIN_REPO is not set/, r.out);
    assert.equal(r.code, 1, `an unnamed repository must fail the gate:\n${r.out}`);
  });

  it("GITHUB_REPOSITORY names the repository under Actions when SESSIONTWIN_REPO is unset", async () => {
    const r = await runGate({ SESSIONTWIN_REPO: "", GITHUB_REPOSITORY: "stub-owner/stub-repo" });
    assert.doesNotMatch(r.out, /SESSIONTWIN_REPO is not set/, r.out);
    assert.match(r.out, /registered repo stub-owner\/stub-repo/, r.out);
  });
});
