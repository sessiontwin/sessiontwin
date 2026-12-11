/**
 * A SECRET THAT IS SET WRONG IS NOT A SECRET THAT IS ABSENT.
 * A DOOR THAT DEFAULTS SHUT IS NOT A VARIABLE SOMEBODY SET.
 * AND A REMEDY THAT REDEPLOYS EIGHT FUNCTIONS IS NOT HOW YOU SET A SECRET.
 *
 * `bin/check-secrets.js` grew a section on 2026-09-06 that answers the question
 * a founder has to ask before selling: what stands between a stranger and a
 * paid, working account. Four things stand there — the signup door,
 * STRIPE_SECRET_KEY, STRIPE_PRICE_ID and STRIPE_WEBHOOK_SECRET — and each one
 * has a way of being reported that LOOKS right and is false. This file is those
 * three ways, each pinned by a stub plane that answers exactly what the real
 * plane answered on the day the probes were written.
 *
 * ── 1. Absent and malformed are different findings ───────────────────────────
 *
 * `stripeReadiness()` keeps `missing` and `malformed` in two arrays because a
 * placeholder like "changeme" must not be allowed to flip an endpoint into
 * claiming it is configured. A gate that prints "STRIPE_SECRET_KEY: not set"
 * for a key that IS set — to the wrong string — sends the founder to add a
 * value that is already there, and the user will paste it into the same box and see
 * the same message. The remedies are different words: ADD one, versus CORRECT
 * one. The exit codes differ too: nothing set is a decision nobody has made yet
 * (`·`, exit 0, and OPTIONAL.stripe says why); something set wrong is a
 * decision somebody made and got wrong (`✗`, exit 1, covered by no OPTIONAL
 * reason in that file).
 *
 * ── 2. "CLOSED — INVITE_ONLY is set" is false on the deployment that matters ──
 *
 * `isInviteOnly()` in `_shared/signup-gate.ts` defaults ON. So on a project
 * where nobody ever set the variable, the door is shut and a detail line
 * claiming the variable is set is a lie about the one deployment where it
 * matters most — and worse, it implies UNSETTING the variable would open the
 * door. It would not. Every string the gate prints about the door must be true
 * in both states, which means it must report what `signup_status` ANSWERED and
 * never what an environment holds.
 *
 * ── 3. The remedy that causes the outage it is reached during ────────────────
 *
 * Stripe sends no Supabase JWT, so `stripe-webhook` needs `--no-verify-jwt` or
 * the platform gate rejects every delivery before the handler runs
 * (`supabase/functions/stripe-webhook/index.ts`, the DEPLOY block).
 * `test/the-webhook-is-deployed-with-the-flag-it-needs.test.js` guards the
 * script; this file guards the PROSE, which is the half a founder actually
 * types. Two rules, both mutation-proved:
 *   - no line this gate prints about Stripe may tell them to `npm run deploy`
 *     anything. Setting a secret needs no deploy at all — every Stripe value is
 *     read from the environment at call time — so "deploy" is a wrong answer
 *     even when the script is correct.
 *   - any line that DOES tell them to deploy stripe-webhook must carry the flag.
 *
 * ── What makes these checks stop checking ────────────────────────────────────
 *
 * They read the gate's stdout against a stub plane, so they cannot see the real
 * plane changing its wording. The one place that matters is the 503 body: the
 * only discriminator between "not set" and "set but not a signing secret" is
 * that sentence, because `blocked.missing` carries the same constant name in
 * both. The gate answers a third wording with `?`, and the last test here pins
 * that: an unrecognised refusal must be UNKNOWN, never folded into either
 * finding.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createServer } from "node:http";
import { execFile } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = join(ROOT, "bin/check-secrets.js");

let server;
let stubBase;
let planeState;
/** Every request the gate made, so "read-only" can be asserted, not asserted about. */
let seen;

/** The live answers of 2026-09-06, so a green here is not a green against fiction. */
function resetPlane() {
  seen = [];
  planeState = {
    billing: {
      status: 200,
      body: {
        ok: true,
        stripe_configured: false,
        stripe: {
          mode: null,
          can_confirm: false,
          missing: ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID"],
          malformed: [],
          why: "Stripe secrets are not set on this deployment: STRIPE_SECRET_KEY, STRIPE_PRICE_ID",
          webhook: false,
        },
        success_url: "https://sessiontwin.ai/billing-success",
      },
    },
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
      seen.push({
        url: req.url,
        action: body.action || null,
        signature: req.headers["stripe-signature"] || null,
        raw,
      });
      const send = (status, obj) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      if (req.url === "/health") {
        return send(200, { ok: true, platform: "supabase-edge", db: { ok: true, ms: 9 } });
      }
      if (req.url === "/workspace" && body.action === "os") return send(200, { ok: true });
      if (req.url === "/workspace" && body.action === "list_repositories") {
        return send(200, {
          ok: true,
          repositories: [{ full_name: "stub-owner/stub-repo", status: "active", default_branch: "main" }],
        });
      }
      if (req.url === "/workspace" && body.action === "social_accounts") {
        return send(200, { ok: true, publisher_configured: true, accounts: [] });
      }
      if (req.url === "/workspace" && body.action === "model_lane_status") {
        return send(200, { ok: true, model_lane_configured: true, missing: [] });
      }
      if (req.url === "/workspace" && body.action === "signup_status") {
        return send(planeState.signupStatus.status, planeState.signupStatus.body);
      }
      if (req.url === "/notify") {
        return send(200, { ok: true, configured: true, secret_names: ["VAPID_PUBLIC_KEY"] });
      }
      if (req.url === "/billing") return send(planeState.billing.status, planeState.billing.body);
      if (req.url === "/stripe-webhook") return send(planeState.webhook.status, planeState.webhook.body);
      return send(404, { error: `no stub for ${req.url}` });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  stubBase = `http://127.0.0.1:${server.address().port}`;
});

after(() => server?.close());

/** The real ~/.morning files are pointed away from: this must not touch production. */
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

/**
 * The MARKED line for a name — `  ✓ NAME…`, `  · NAME…`, `  ? NAME: …`.
 *
 * Not a substring search. The first version of this helper was one, and it
 * matched the older group line `· stripe  off — plane reports missing:
 * STRIPE_SECRET_KEY, STRIPE_PRICE_ID` for every per-name assertion below —
 * so the malformed case "passed" a `·` assertion while the per-name ✗ it was
 * written to pin was never looked at. Measured, 2026-09-06, before this was
 * tightened: 17 pass / 2 fail, and both of the two that failed were failing
 * for the helper, not for the gate.
 */
function markLine(out, name) {
  const re = new RegExp(`^\\s+[✓✗·?] ${name}\\b`);
  return out.split("\n").find((l) => re.test(l)) || "";
}

describe("a secret that is set wrong is not a secret that is absent", () => {
  it("an unset Stripe key is `·` with an ADD remedy, and does not fail the gate", async () => {
    resetPlane();
    const { code, out } = await runGate();
    const line = markLine(out, "STRIPE_SECRET_KEY");
    assert.match(line, /^\s+·/, `an unset key is measured-absent, not a failure:\n${out}`);
    assert.match(line, /not set/, line);
    assert.equal(code, 0, `nothing here is broken, so the gate must not fail:\n${out}`);
  });

  it("a MALFORMED Stripe key is ✗, exit 1, and never says 'not set'", async () => {
    /* The fold this file is named after. billing/status reports the same name in
     * a different array; a gate that reads only `missing` prints nothing at all
     * for a key that is set to garbage, and a gate that merges the arrays sends
     * them to add a value that is already there. */
    resetPlane();
    planeState.billing.body.stripe = {
      mode: null,
      can_confirm: false,
      missing: ["STRIPE_PRICE_ID"],
      malformed: ["STRIPE_SECRET_KEY"],
      why: "Stripe environment is set but malformed: STRIPE_SECRET_KEY",
      webhook: false,
    };
    const { code, out } = await runGate();
    const line = markLine(out, "STRIPE_SECRET_KEY");
    assert.match(line, /^\s+✗/, `a set-but-wrong key must be a ✗:\n${out}`);
    assert.match(line, /MALFORMED/, line);
    assert.doesNotMatch(line, /not set/,
      `"not set" is the OTHER finding, with the other remedy:\n${line}`);
    assert.notEqual(code, 0, `a malformed secret must fail the gate:\n${out}`);
    // and the two findings stay apart on the same run
    assert.match(markLine(out, "STRIPE_PRICE_ID"), /^\s+·/, out);
  });

  it("a Stripe name set and well-formed is a ✓ that says what measured it", async () => {
    resetPlane();
    planeState.billing.body.stripe = {
      mode: "checkout_session", can_confirm: true, missing: [], malformed: [], webhook: false,
    };
    const { out } = await runGate();
    assert.match(markLine(out, "STRIPE_SECRET_KEY"), /^\s+✓.*well-formed/, out);
    assert.match(markLine(out, "STRIPE_PRICE_ID"), /^\s+✓/, out);
  });

  it("a plane that predates the arrays is `?` for both names, never `·` and never ✓", async () => {
    /* An older deploy answering 200 without stripe.missing is a schema mismatch,
     * and reading it as "the secrets are absent" would be the gate inventing a
     * measurement — the one thing it exists to refuse. */
    resetPlane();
    planeState.billing.body.stripe = { mode: null, can_confirm: false, why: "old deploy", webhook: false };
    const { code, out } = await runGate();
    assert.match(markLine(out, "STRIPE_SECRET_KEY"), /^\s+\? .*UNKNOWN from here/, out);
    assert.match(markLine(out, "STRIPE_PRICE_ID"), /^\s+\? .*UNKNOWN from here/, out);
    assert.doesNotMatch(out, /✓ STRIPE_SECRET_KEY/, out);
    assert.equal(code, 0, `an unreadable field is not a failure:\n${out}`);
  });
});

describe("a door that defaults shut is not a variable somebody set", () => {
  it("CLOSED is reported as what signup_status answered, never as a variable being set", async () => {
    resetPlane();
    const { code, out } = await runGate();
    const line = markLine(out, "public signup");
    assert.match(line, /CLOSED/, out);
    assert.match(line, /invite_only:true/,
      `the label must carry the plane's own answer, which is true whether the variable is set or unset:\n${line}`);
    assert.doesNotMatch(out, /INVITE_ONLY is set/,
      `isInviteOnly() defaults ON, so "INVITE_ONLY is set" is false on exactly the deployment where it matters:\n${out}`);
    assert.equal(code, 0, `invite-only is the deliberate posture, not a fault:\n${out}`);
  });

  it("the remedy says out loud that DELETING the variable leaves the door shut", async () => {
    resetPlane();
    const { out } = await runGate();
    assert.match(out, /DELETING the variable does NOT open the door/, out);
    assert.match(out, /INVITE_ONLY=0/, out);
  });

  it("an open door is a ✓ that says a stranger can get in", async () => {
    resetPlane();
    planeState.signupStatus.body = { ok: true, invite_only: false };
    const { code, out } = await runGate();
    assert.match(markLine(out, "public signup"), /^\s+✓.*OPEN/, out);
    assert.match(out, /invite_only:false/, out);
    assert.equal(code, 0, out);
  });

  it("a plane with no invite_only boolean is `?`, not an assumed posture", async () => {
    resetPlane();
    planeState.signupStatus.body = { ok: true };
    const { out } = await runGate();
    assert.match(markLine(out, "INVITE_ONLY"), /^\s+\? .*UNKNOWN from here/, out);
    assert.doesNotMatch(out, /public signup\s+CLOSED/, out);
    assert.doesNotMatch(out, /public signup\s+OPEN/, out);
  });
});

describe("the webhook probe reads the plane, and cannot become an event", () => {
  it("it sends one unsigned POST and no signature header", async () => {
    /* The gate holds no signing secret and must never be given one. This is what
     * makes a POST to a plan-changing endpoint safe to put in a read-only gate:
     * runStripeWebhook refuses at readiness, then at signature, and only a valid
     * verdict reaches loadWorkspace/updateWorkspace. */
    resetPlane();
    await runGate();
    const hits = seen.filter((r) => r.url === "/stripe-webhook");
    assert.equal(hits.length, 1, `expected exactly one webhook probe, got ${hits.length}`);
    assert.equal(hits[0].signature, null, "the probe must carry no Stripe-Signature header");
    assert.equal(hits[0].raw, "{}", `the probe body must be empty, got ${hits[0].raw}`);
  });

  it("an unset signing secret is `·` and names the endpoint to register", async () => {
    resetPlane();
    const { code, out } = await runGate();
    const line = markLine(out, "STRIPE_WEBHOOK_SECRET");
    assert.match(line, /^\s+·/, out);
    assert.match(out, /Stripe → Developers → Webhooks → Add endpoint/, out);
    assert.equal(code, 0, out);
  });

  it("a signing secret set to the wrong string is ✗ and is not called absent", async () => {
    resetPlane();
    planeState.webhook.body.blocked.why = "STRIPE_WEBHOOK_SECRET is set but is not a Stripe signing secret";
    const { code, out } = await runGate();
    const line = markLine(out, "STRIPE_WEBHOOK_SECRET");
    assert.match(line, /^\s+✗/, out);
    assert.match(line, /NOT a Stripe signing secret/, line);
    assert.doesNotMatch(line, /not set/, `the other finding, the other remedy:\n${line}`);
    assert.notEqual(code, 0, out);
  });

  it("a 400 invalid-signature proves the secret, and registration stays UNKNOWN", async () => {
    /* The one green here, and it means exactly one thing: the unsigned probe got
     * PAST readiness. It does not mean Stripe is sending anything. */
    resetPlane();
    planeState.webhook = {
      status: 400,
      body: { ok: false, received: true, verified: false, processed: false, error: "invalid signature", reason: "no_signature_header" },
    };
    const { code, out } = await runGate();
    assert.match(markLine(out, "STRIPE_WEBHOOK_SECRET"), /^\s+✓.*well-formed/, out);
    assert.match(out, /\? stripe-webhook registration in Stripe's dashboard/,
      `a secret that verifies signatures is not a webhook Stripe is sending to:\n${out}`);
    assert.equal(code, 0, out);
  });

  it("a platform-gate refusal is ✗ and names the single-function command with the flag", async () => {
    /* Stripe sends no Supabase JWT. A 401 on this function alone, from a caller
     * health and billing just accepted, is the verify_jwt setting it carries. */
    resetPlane();
    planeState.webhook = { status: 401, body: { code: 401, message: "Invalid JWT" } };
    const { code, out } = await runGate();
    assert.match(out, /✗ stripe-webhook refused this caller at the platform gate/, out);
    assert.match(out, /supabase functions deploy stripe-webhook --no-verify-jwt/, out);
    assert.notEqual(code, 0, out);
  });

  it("a missing function is ✗ and names the same narrow command", async () => {
    resetPlane();
    planeState.webhook = { status: 404, body: { error: "Function not found" } };
    const { code, out } = await runGate();
    assert.match(out, /✗ stripe-webhook is not deployed/, out);
    assert.match(out, /supabase functions deploy stripe-webhook --no-verify-jwt/, out);
    assert.notEqual(code, 0, out);
  });

  it("a refusal worded neither way is UNKNOWN — the fold is refused, not guessed", async () => {
    resetPlane();
    planeState.webhook.body.blocked.why = "the signing secret situation is complicated";
    const { code, out } = await runGate();
    assert.match(markLine(out, "STRIPE_WEBHOOK_SECRET"), /^\s+\? .*UNKNOWN from here/, out);
    assert.doesNotMatch(out, /· STRIPE_WEBHOOK_SECRET/, out);
    assert.doesNotMatch(out, /✓ STRIPE_WEBHOOK_SECRET/, out);
    assert.equal(code, 0, `unknown is not failure:\n${out}`);
  });
});

describe("no remedy sends them to redeploy the plane for a secret", () => {
  it("no Stripe line anywhere tells them to run npm run deploy", async () => {
    /* THE BINDING ONE. Setting a secret needs no deploy: every Stripe value is
     * read from the Edge environment at call time. And a batch redeploy is
     * reached exactly when someone is already debugging billing. */
    resetPlane();
    const states = [
      () => {},
      () => { planeState.webhook = { status: 404, body: { error: "Function not found" } }; },
      () => { planeState.webhook = { status: 401, body: { message: "Invalid JWT" } }; },
      () => { planeState.webhook.body.blocked.why = "STRIPE_WEBHOOK_SECRET is set but is not a Stripe signing secret"; },
      () => {
        planeState.billing.body.stripe = {
          mode: null, can_confirm: false, missing: [], malformed: ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID"], why: "malformed", webhook: false,
        };
      },
    ];
    for (const mutate of states) {
      resetPlane();
      mutate();
      const { out } = await runGate();
      const offenders = out.split("\n").filter((l) => /stripe/i.test(l) && /npm run deploy/.test(l));
      assert.deepEqual(offenders, [], `a Stripe remedy that says "npm run deploy":\n${offenders.join("\n")}`);
    }
  });

  it("every deploy instruction for stripe-webhook carries --no-verify-jwt", async () => {
    resetPlane();
    for (const state of [
      { status: 404, body: { error: "Function not found" } },
      { status: 401, body: { message: "Invalid JWT" } },
    ]) {
      resetPlane();
      planeState.webhook = state;
      const { out } = await runGate();
      const deployLines = out.split("\n").filter((l) => /deploy stripe-webhook/.test(l));
      assert.ok(deployLines.length, `expected a deploy instruction for state ${state.status}:\n${out}`);
      for (const l of deployLines) {
        assert.match(l, /--no-verify-jwt/,
          `Stripe sends no Supabase JWT; a flagless deploy of this function stops every delivery:\n${l}`);
      }
    }
  });
});

describe("the founder's line lists only what was measured", () => {
  it("each blocker printed was measured on this run, and the list is not called complete", async () => {
    resetPlane();
    const { out } = await runGate();
    assert.match(out, /the road from a stranger to a paid, working account:/, out);
    assert.match(out, /1\. a stranger cannot create an account at all/, out);
    assert.match(out, /STRIPE_SECRET_KEY is not set, so no checkout can start/, out);
    assert.match(out, /no renewal, cancellation or failed payment is ever ingested/, out);
    assert.match(out, /not all of it/, `the list must not read as exhaustive:\n${out}`);
  });

  it("an empty list is never printed as 'a stranger can buy'", async () => {
    resetPlane();
    planeState.signupStatus.body = { ok: true, invite_only: false };
    planeState.billing.body.stripe = {
      mode: "checkout_session", can_confirm: true, missing: [], malformed: [], webhook: false,
    };
    planeState.webhook = {
      status: 400,
      body: { ok: false, received: true, verified: false, processed: false, error: "invalid signature" },
    };
    const { code, out } = await runGate();
    assert.match(out, /nothing on this road was measured as blocked from here/, out);
    assert.match(out, /NOT a claim that anyone can buy/, out);
    assert.match(out, /no Stripe delivery has ever been observed/, out);
    assert.equal(code, 0, out);
  });
});

/* SITE_URL, ANSWERED BY NAME (2026-10-24). The plane has no fallback origin
 * any more (`supabase/functions/_shared/site-origin.ts`), so billing/status
 * can say `site_url_configured` and the gate can stop guessing from the
 * origin. A plane that predates the field stays `?`: its siteOrigin() may
 * still fall back to a built-in origin, so its success_url proves nothing. */
describe("SITE_URL is read from the plane's own answer, by name", () => {
  it("site_url_configured: false is ✗, exit 1, and names the secret to set", async () => {
    resetPlane();
    planeState.billing.body.success_url = null;
    planeState.billing.body.site_url_configured = false;
    const { code, out } = await runGate();
    const line = markLine(out, "SITE_URL");
    assert.match(line, /^\s+✗/, `an unset SITE_URL the plane reported by name must be a ✗:\n${out}`);
    assert.match(out, /Edge Functions → Secrets/);
    assert.notEqual(code, 0, out);
  });

  it("site_url_configured: true is a ✓ that prints where a paying customer is returned", async () => {
    resetPlane();
    planeState.billing.body.success_url = "https://office.example.test/billing-success";
    planeState.billing.body.site_url_configured = true;
    const { out } = await runGate();
    const line = markLine(out, "SITE_URL");
    assert.match(line, /^\s+✓/, out);
    assert.match(line, /https:\/\/office\.example\.test/, line);
  });

  it("a plane that predates the field is `?`, never ✓, whatever origin it returns", async () => {
    resetPlane();
    delete planeState.billing.body.site_url_configured;
    const { out } = await runGate();
    assert.match(markLine(out, "SITE_URL"), /^\s+\?/, out);
  });
});
