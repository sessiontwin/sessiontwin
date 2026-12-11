#!/usr/bin/env node
/**
 * Ask the LIVE PLANE, read-only, whether the deploy has what it needs.
 *
 *   node bin/check-secrets.js
 *
 * WHAT THIS MEASURES NOW. Six things, all read-only, all against the plane's
 * `https://<project ref>.supabase.co/functions/v1` (SESSIONTWIN_API_BASE, or the
 * `api_base` that `morning link` wrote; docs/DEPLOY-LOG-2026-08-21.md):
 *
 *   1. `GET /health`            — liveness, and the control-plane DB read that
 *                                 proves SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY
 *                                 are set on the plane and accepted by Postgres.
 *   2. `POST /workspace {os}`   — the service token is accepted (snapshot read).
 *   3. `POST /workspace {list_repositories}` — the registered repo is present
 *                                 and active.
 *   4. `POST /notify {config}` and `POST /billing {status}` — two endpoints
 *                                 that report their own secret PRESENCE (never
 *                                 values), with the plane's own `missing`/`do`.
 *   5. `POST /workspace {social_accounts}` — a third presence report, this one
 *                                 for AYRSHARE_API_KEY, via the boolean
 *                                 `publisher_configured` (publisherConfigured()
 *                                 in _shared/social-adapter-edge.ts:30, which
 *                                 returns Boolean(key.trim()) and never the key).
 *   6. `POST /workspace {model_lane_status}` — a fourth presence report, for
 *                                 SESSIONTWIN_ANTHROPIC_KEY, via the boolean
 *                                 `model_lane_configured` (modelLaneConfigured()
 *                                 in _shared/model-lane.ts:52, which returns a
 *                                 boolean plus the NAMES of what is missing and
 *                                 never the key). Added 2026-09-04; this secret
 *                                 used to sit in NOT_READABLE_FROM_HERE.
 *   7. `POST /workspace {signup_status}` — the FRONT DOOR. Returns the plane's
 *                                 own `invite_only` boolean, which is
 *                                 `isInviteOnly()` — the EFFECTIVE state, not
 *                                 the variable. Added 2026-09-06.
 *   8. `POST /billing {status}` again, read harder — the same response already
 *                                 carries `stripe.missing`, `stripe.malformed`
 *                                 and `success_url`, and until 2026-09-06 this
 *                                 gate read only the group boolean and threw
 *                                 the per-name detail away.
 *   9. `POST /stripe-webhook {}`  — an UNSIGNED probe of the push half. Added
 *                                 2026-09-06; STRIPE_WEBHOOK_SECRET used to sit
 *                                 in NOT_READABLE_FROM_HERE and the plane was
 *                                 answering the question all along.
 *
 * Nothing here mutates. Eight of the nine actions above are selects. The ninth
 * is a POST to `stripe-webhook`, and it is the only call in this file that is
 * not, so it is justified here rather than assumed:
 *
 *   `runStripeWebhook` (`_shared/stripe-webhook.ts`) refuses in a fixed order —
 *   `webhookReadiness` first (503, "NOTHING is processed"), then
 *   `verifyStripeSignature` (400, "invalid signature"), and only after a
 *   verdict that is `ok` is the body parsed or `loadWorkspace` /
 *   `updateWorkspace` ever called. This gate sends no `Stripe-Signature` header
 *   and cannot construct one — it holds no signing secret and must never be
 *   given one. So the only two answers it can reach are the two refusals, and
 *   neither reads a row, writes a row, or parses the body as an event. If a
 *   future change moves a database call above the signature check, this probe
 *   stops being read-only and must be re-argued, not re-run.
 *
 * WHAT NO REMEDY IN THIS FILE MAY SAY (binding, 2026-09-06). Not one hint here
 * tells the founder to run `npm run deploy:supabase`, or `npm run deploy`, for a
 * Stripe secret. Two reasons, both measured:
 *
 *   - Setting a secret needs no deploy at all. Every Stripe value is read from
 *     the Edge environment AT CALL TIME (`readStripeEnv`, `readWebhookSecret`),
 *     which is why `webhookSetupInstruction` ends "No code change is required."
 *     A remedy that says "deploy" for a configuration fact sends them to spend
 *     minutes redeploying eight functions to change nothing.
 *   - The one deploy command this file names is the SINGLE-function one with
 *     the flag: `npx supabase functions deploy stripe-webhook --no-verify-jwt`.
 *     Stripe sends no Supabase JWT (`stripe-webhook/index.ts`, the DEPLOY
 *     block), so a flagless deploy of that function makes the platform gate
 *     reject every delivery before the handler runs. `deploy:supabase` does
 *     carry the flag today, on every function (each is its own gate), guarded by
 *     `test/the-webhook-is-deployed-with-the-flag-it-needs.test.js` — checked,
 *     not assumed. That is exactly why the remedy still names the narrow
 *     command: it must stay correct on the day somebody re-batches that script,
 *     and a remedy is read by someone who is already debugging.
 *
 * WHY THIS FILE WAS REWRITTEN 2026-09-03. It probed `base44.functions.invoke`
 * and a demo repo (`sessiontwin/sessiontwin-demo`). Base44 is the plane
 * this product LEFT on 2026-08-22. Under `node` the global does not exist, so
 * every probe failed with `base44 is not defined` — the deploy gate named by
 * START-HERE and NOW.md was measuring a plane that is not there.
 *
 * WHY EVERY PLATFORM CALL IS WRAPPED. Measured 2026-08-20: production answered
 * `repo/whoami` with 403, the bare call threw, and the script died on the stack
 * trace before a single `fail()` ran. `health` was wrapped; the two `repo` calls
 * were not, and the difference was invisible until production refused. One
 * non-throwing `invoke()` now carries every request. A gate may say PASS, or
 * FAIL with a remedy. It may not die.
 *
 * WHY A SKIPPED PROBE IS NOW A FAILURE. The old file reported an unreachable
 * `health` as a parenthetical note — `(health probe failed — …)` — and did not
 * count it. With the second probe green that gate printed a broken control
 * plane and exited 0. Reporting a problem and returning success is the same
 * defect as dying: the exit code says the deploy is fine. Four marks now, and
 * the exit code is derived from them:
 *
 *   ✓  measured, working
 *   ✗  measured broken, or a REQUIRED secret the plane reports as absent → exit 1
 *   ·  measured absent, and listed in OPTIONAL below with the reason it does
 *      not block a deploy. Every entry is a decision somebody can argue with,
 *      printed on every run. Moving a group from required to optional is a
 *      lowered floor and must be a deliberate acceptance change.
 *   ?  this machine cannot see it at all — never ✓, never counted as a pass.
 *
 * And if the gate cannot measure ANYTHING (no service token, no api base, no
 * workspace id) it prints a `blocked:` block and exits 2. "I could not look" is
 * not "it is fine". Same three-way shape check-folder-docs.sh:14-21 holds:
 * healthy 0, rotted 1, crashed 2.
 *
 * Secret VALUES are never printed, never logged, never placed in an error. The
 * token is read into an Authorization header and nowhere else.
 *
 * Env (all optional — the service env file supplies them):
 *   SESSIONTWIN_API_BASE       https://<ref>.supabase.co/functions/v1
 *   SESSIONTWIN_WORKSPACE_ID   production workspace id
 *   SESSIONTWIN_SERVICE_TOKEN  stsa_… (Authorization only)
 *   SESSIONTWIN_REPO           owner/name expected to be registered (no default;
 *                              GITHUB_REPOSITORY under Actions; unset fails check 3)
 *   MORNING_SERVICE_ENV        override ~/.morning/sessiontwin-service.env
 *   MORNING_CLOUD_JSON         override ~/.morning/cloud.json
 *   CHECK_SECRETS_TIMEOUT_MS   per-request timeout (default 15000)
 */
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/* ── Where the values come from, in order, values never printed ───────────── */

const SERVICE_ENV = process.env.MORNING_SERVICE_ENV
  || join(homedir(), ".morning", "sessiontwin-service.env");
const CLOUD_JSON = process.env.MORNING_CLOUD_JSON
  || join(homedir(), ".morning", "cloud.json");

/** Fill only what the process does not already have. Never overwrite the shell. */
function loadEnvFile(path) {
  if (!existsSync(path)) return false;
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return false;
  }
  for (const line of text.split(/\n/)) {
    const m = line.trim().match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[m[1]]) process.env[m[1]] = v;
  }
  return true;
}

function cloudField(name) {
  if (!existsSync(CLOUD_JSON)) return "";
  try {
    return String(JSON.parse(readFileSync(CLOUD_JSON, "utf8"))[name] || "");
  } catch {
    return "";
  }
}

const serviceEnvLoaded = loadEnvFile(SERVICE_ENV);

const BASE = (process.env.SESSIONTWIN_API_BASE || cloudField("api_base") || "").replace(/\/$/, "");
const WORKSPACE_ID = process.env.SESSIONTWIN_WORKSPACE_ID || cloudField("workspace_id") || "";
const TOKEN = process.env.SESSIONTWIN_SERVICE_TOKEN || "";
/* Which repository must be registered is the operator's configuration. It was
 * the hosted product's own repository, written here, until 2026-10-24; unset,
 * check 3 fails by name rather than checking somebody else's repository. */
const REPO = process.env.SESSIONTWIN_REPO || process.env.GITHUB_REPOSITORY || "";
const TIMEOUT_MS = Number(process.env.CHECK_SECRETS_TIMEOUT_MS || 15000);

/* ── Marks ────────────────────────────────────────────────────────────────── */

let failed = 0;
let unknowns = 0;
const pass = (label, detail = "") => console.log(`  ✓ ${label}${detail ? `  ${detail}` : ""}`);
const fail = (label, hint = "") => {
  console.error(`  ✗ ${label}`);
  if (hint) console.error(`      ${hint}`);
  failed++;
};
/** Measured absent, and listed in OPTIONAL with a reason. Never a ✓. */
const off = (label, detail, why) => {
  console.log(`  · ${label}  ${detail}`);
  console.log(`      not required: ${why}`);
};
/** This machine cannot read it. Never a ✓, never counted as a pass. */
const unknown = (name, why) => {
  console.log(`  ? ${name}: UNKNOWN from here`);
  console.log(`      ${why}`);
  unknowns++;
};

/**
 * Call a deployed edge function and always RETURN — never rethrow.
 *
 * Returns `{ status, data }` on any answer, and `{ status: 0, error }` when the
 * request never landed. Every caller reads one shape whether the function
 * refused politely or the host does not exist. The Authorization header is the
 * only place the service token appears; it is not interpolated into any message.
 */
async function invoke(name, body) {
  try {
    const res = await fetch(`${BASE}/${name}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
      },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data: data ?? {} };
  } catch (e) {
    const reason = e?.name === "TimeoutError"
      ? `no answer within ${TIMEOUT_MS}ms`
      : String(e?.cause?.code || e?.message || e);
    return { status: 0, error: `${name} could not be reached: ${reason}`, data: {} };
  }
}

/** The one-line reason a response is not a pass. Prefers the plane's own words. */
function refusal(name, res) {
  if (res.error) return res.error;
  const body = res.data || {};
  if (body.error) return `${name}: ${body.error} (HTTP ${res.status})`;
  if (res.status === 404) return `${name} is not deployed (HTTP 404) — run npm run deploy`;
  if (res.status === 401 || res.status === 403) {
    return `${name} refused this caller (HTTP ${res.status}) — a 401 here can also be `
      + "rate-limit dressed as auth; confirm with morning doctor before re-minting";
  }
  return `${name} answered HTTP ${res.status}`;
}

/* ── Cannot measure at all ────────────────────────────────────────────────── */

const missing = [];
if (!BASE) missing.push("SESSIONTWIN_API_BASE");
if (!WORKSPACE_ID) missing.push("SESSIONTWIN_WORKSPACE_ID");
if (!TOKEN) missing.push("SESSIONTWIN_SERVICE_TOKEN");
else if (!TOKEN.startsWith("stsa_")) missing.push("SESSIONTWIN_SERVICE_TOKEN (must be stsa_…)");

if (missing.length) {
  console.error("\ncheck-secrets — could not measure\n");
  console.error("blocked: this gate looked at nothing, which is not the same as PASS");
  console.error(`  missing: ${missing.join(", ")}`);
  console.error(
    `  why:     ${serviceEnvLoaded ? `${SERVICE_ENV} was read but does not carry them` : `no service env at ${SERVICE_ENV}`}`
      + (existsSync(CLOUD_JSON) ? "" : `, and no ${CLOUD_JSON}`),
  );
  console.error(
    "  do:      bash scripts/mint-and-store-service-token.sh   "
      + "(writes ~/.morning/sessiontwin-service.env; never paste a token into chat)",
  );
  console.error("");
  process.exit(2);
}

const host = (() => {
  try {
    return new URL(BASE).host;
  } catch {
    return BASE;
  }
})();

console.log(`\ncheck-secrets — live plane ${host}, workspace ${WORKSPACE_ID}\n`);

/* ── 1. health: liveness, and the plane's own DB credentials ──────────────── */

const health = await invoke("health", {});
const healthBody = health.data || {};
if (health.status !== 200 || healthBody.ok !== true) {
  fail(`health — ${refusal("health", health)}`, "The control plane is down or not deployed. Do not deploy on top of this.");
  fail("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY on the plane — NOT PROVEN", "health could not read the DB, so nothing here shows the plane's own credentials work.");
} else if (healthBody.db?.ok !== true) {
  fail(`health — DB unreachable: ${healthBody.db?.error || "no reason given"}`, "Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY on the project, or check Postgres.");
} else {
  pass("health", `ok, db ${healthBody.db.ms}ms (${healthBody.platform || "supabase-edge"})`);
  pass("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY on the plane", "health read workspaces with them");
}

/* ── 2. the service token is accepted (read-only snapshot) ────────────────── */

const os = await invoke("workspace", { action: "os", workspace_id: WORKSPACE_ID });
if (os.status !== 200 || os.data?.error) {
  fail(`service token — ${refusal("workspace/os", os)}`, "Re-mint with scripts/mint-and-store-service-token.sh, or check the workspace id.");
} else {
  pass("service token", `accepted by workspace/os (stsa_…, ${TOKEN.length} chars, value not printed)`);
}

/* ── 3. the registered repo ───────────────────────────────────────────────── */

const repos = await invoke("workspace", { action: "list_repositories", workspace_id: WORKSPACE_ID });
if (repos.status !== 200 || repos.data?.error) {
  fail(`registered repos — ${refusal("workspace/list_repositories", repos)}`, "Missions run against registered repos; this gate cannot confirm any exist.");
} else {
  const rows = Array.isArray(repos.data?.repositories) ? repos.data.repositories : [];
  const hit = REPO ? rows.find((r) => String(r?.full_name || "") === REPO) : null;
  if (!REPO) {
    fail("registered repo — SESSIONTWIN_REPO is not set, so there is no repository to look for",
      "Set SESSIONTWIN_REPO=<owner>/<name> (the repository missions run against) in the environment or in the service env file.");
  } else if (!hit) {
    const seen = rows.map((r) => r?.full_name).filter(Boolean).join(", ") || "(none)";
    fail(`registered repo ${REPO} is not registered on this workspace`, `workspace/list_repositories returned: ${seen}. Register it in /formation, or set SESSIONTWIN_REPO.`);
  } else if (String(hit.status || "active") !== "active") {
    fail(`registered repo ${REPO} is ${hit.status}, not active`, "Re-activate it in /formation before a deploy that runs missions.");
  } else {
    pass(`registered repo ${REPO}`, `active, default branch ${hit.default_branch || "main"} (${rows.length} registered)`);
  }
}

/* ── 4. secret groups the plane reports on itself ─────────────────────────── *
 *
 * OPTIONAL, and why. These are surfaces the deployed plane declares as off in
 * its own response body, with its own remedy. They are printed on every run and
 * do not block a deploy, because a deploy of the runtime is not a deploy of
 * push or of checkout. Turning either into "required" is a raised bar and fine;
 * ADDING a group here is a lowered one and is an acceptance change.
 */
const OPTIONAL = Object.freeze({
  push: "web push is an optional surface — notify/config says so itself, and "
    + "Needs You still works in the app without it",
  stripe: "the founder plan is unlimited on this tip; checkout is not part of "
    + "the runtime deploy (billing/status says so itself)",
  /* Added 2026-09-04 with the measurement below. This is NOT a bar being
   * lowered: SESSIONTWIN_ANTHROPIC_KEY has never been required, and until
   * today it printed `?` because nothing could read it. Dark is the designed
   * default (NOW.md §4, "dark until armed" — the plane refuses by name and
   * behaves exactly as it did before the lane existed), so an unarmed lane is
   * a state, not a fault. What changes is that the state is now measured
   * instead of assumed. Making it REQUIRED later is a raised bar and fine. */
  model_lane: "the model lane is dark by design until the founder arms it; "
    + "every caller gets a named refusal and no surface silently degrades",
  /* Added 2026-09-06 with the measurement below, on the SESSIONTWIN_ANTHROPIC_KEY
   * precedent directly above: invite-only has never been required by this gate,
   * and until today it printed `?` because nothing here could read it. A closed
   * door is the deliberate posture of this product, not a fault, so it is `·`.
   * What changes is that the posture is now MEASURED instead of assumed — and
   * the line prints what the plane answered, never a claim about a variable. */
  invite_only: "invite-only is the deliberate posture of this deployment; "
    + "opening the door to strangers is the founder's decision, not a deploy's",
});

const notify = await invoke("notify", { action: "config", workspace_id: WORKSPACE_ID });
if (notify.status !== 200 || notify.data?.error) {
  fail(`push (VAPID) — ${refusal("notify/config", notify)}`, "notify is deployed by the same script as the rest; a refusal here is a deploy problem, not a secret one.");
} else if (notify.data?.configured) {
  pass("push (VAPID)", `configured — ${(notify.data.secret_names || []).join(", ")} set (values not returned)`);
} else {
  off("push (VAPID)", `off — plane reports missing: ${(notify.data.missing || []).join(", ") || "(unnamed)"}`, `${OPTIONAL.push}. do: ${notify.data.do || "set the VAPID secrets on the project"}`);
}

const billing = await invoke("billing", { action: "status", workspace_id: WORKSPACE_ID });
if (billing.status !== 200 || billing.data?.error) {
  fail(`stripe — ${refusal("billing/status", billing)}`, "billing is deployed by the same script as the rest; a refusal here is a deploy problem, not a secret one.");
} else if (billing.data?.stripe_configured) {
  pass("stripe", `configured — mode ${billing.data.stripe?.mode || "unknown"}, can_confirm ${billing.data.stripe?.can_confirm === true}`);
} else {
  off("stripe", `off — plane reports missing: ${(billing.data.stripe?.missing || []).join(", ") || "(unnamed)"}`, `${OPTIONAL.stripe}. why: ${billing.data.stripe?.why || billing.data.note || "not configured on this deployment"}`);
}

/* The publisher key, measured — not in OPTIONAL, so an absence is a ✗.
 *
 * `workspace/social_accounts` is a select over `social_account` that also
 * returns `publisher_configured: publisherConfigured()`. It is NOT in
 * OWNER_ONLY_WORKSPACE_ACTIONS (`_shared/iam.ts`, the frozen array — the social
 * names in it are connect/disconnect/slot/media/post, all mutations), so
 * requireOwner returns ok at its `!isOwnerOnlyAction(action)` early return,
 * for this service token, without ever reaching
 * SERVICE_TOKEN_OWNER_ACTIONS. Read-only, and callable from here.
 *
 * NO LINE NUMBERS HERE, DELIBERATELY. These two citations rotted three times in
 * one day — 2026-09-04 — and each time for the same reason: another lane added
 * entries to `_shared/iam.ts` and every pin below the insertion moved. The array
 * closed at :165, then :186, then :191, then :209; requireOwner's early return
 * sat at :209, then :229, then :234, then :252. Renumbering bought hours. The
 * symbols have not moved once, so the symbols are what this cites. A guard over
 * this comment lives at `test/a-citation-that-points-at-the-wrong-line-is-not-a-citation.test.js`
 * and matches on content, not position, for the same reason.
 *
 * THREE ANSWERS, NOT TWO. A 200 whose body carries no `publisher_configured`
 * is not "the key is missing" — it is an older deploy that predates the field,
 * and reading absent-key as absent-secret would be this gate inventing a
 * measurement out of a schema mismatch. It prints `?` and is counted as an
 * unknown, exactly like the list below.
 */
const social = await invoke("workspace", { action: "social_accounts", workspace_id: WORKSPACE_ID });
if (social.status !== 200 || social.data?.error) {
  fail(`AYRSHARE_API_KEY — ${refusal("workspace/social_accounts", social)}`, "workspace is the same function os and list_repositories just answered; a refusal on this action alone is a deploy or IAM problem, not a secret one.");
} else if (typeof social.data?.publisher_configured !== "boolean") {
  unknown("AYRSHARE_API_KEY", "workspace/social_accounts answered 200 without a publisher_configured boolean — this plane predates the field, so its silence is not evidence the key is absent. Re-deploy workspace, then re-run.");
} else if (social.data.publisher_configured === true) {
  pass("AYRSHARE_API_KEY", "publisher configured — workspace/social_accounts reports presence only (value never returned)");
} else {
  fail("AYRSHARE_API_KEY — the plane reports no publisher key", "Set AYRSHARE_API_KEY on the Supabase project's edge secrets. Until it is set, resolveAdapter returns null and every scheduled post stays Blocked with NO_PUBLISHER (_shared/social-adapter-edge.ts). If publishing is deliberately off on this deployment, that is a lowered floor and the founder's call: add an OPTIONAL entry above with the reason. Do not delete this check.");
}

/* The model lane, measured — in OPTIONAL, so an absence is `·` and not a ✗.
 *
 * `workspace/model_lane_status` returns `model_lane_configured:
 * modelLaneConfigured().configured` plus the NAMES of what is missing, and
 * nothing else — no value, no model call, no table. Like `social_accounts` it
 * is not in OWNER_ONLY_WORKSPACE_ACTIONS, so requireOwner returns ok for this
 * service token without reaching SERVICE_TOKEN_OWNER_ACTIONS.
 *
 * THREE ANSWERS, NOT TWO, for the same reason as the publisher key above: a
 * 200 with no boolean is an older deploy, not an absent secret. Saying "the
 * lane is dark" on a plane that predates the field would be this gate reading
 * a schema mismatch as a measurement — the one thing it exists to refuse.
 */
const lane = await invoke("workspace", { action: "model_lane_status", workspace_id: WORKSPACE_ID });
if (lane.status !== 200 || lane.data?.error) {
  fail(`SESSIONTWIN_ANTHROPIC_KEY — ${refusal("workspace/model_lane_status", lane)}`, "workspace is the same function os and list_repositories just answered; a refusal on this action alone is a deploy or IAM problem, not a secret one.");
} else if (typeof lane.data?.model_lane_configured !== "boolean") {
  unknown("SESSIONTWIN_ANTHROPIC_KEY", "workspace/model_lane_status answered 200 without a model_lane_configured boolean — this plane predates the field, so its silence is not evidence either way. Re-deploy workspace, then re-run.");
} else if (lane.data.model_lane_configured === true) {
  pass("SESSIONTWIN_ANTHROPIC_KEY", "model lane ARMED — presence only (value never returned)");
} else {
  off("model lane", `dark — plane reports missing: ${(lane.data.missing || []).join(", ") || "(unnamed)"}`, `${OPTIONAL.model_lane}. do: set SESSIONTWIN_ANTHROPIC_KEY on the Supabase project's edge secrets`);
}

/* ── 6. The road from a stranger to a paid, working account ─────────── *
 *
 * Everything above answers "does the runtime work". None of it answers the
 * question a founder actually has to ask before selling: CAN A STRANGER GET IN,
 * PAY, AND END UP WITH A WORKING ACCOUNT. Three of the four things standing in
 * that road were sitting in NOT_READABLE_FROM_HERE printing `?`, and two of
 * them the plane had been answering all along — the exact defect that list's own
 * comment warns about ("a `?` that could have been a measurement is the same
 * defect as a `✓` that was not one").
 *
 * WHAT MAKES EACH OF THESE STOP CHECKING RATHER THAN FAIL, named per probe
 * below and never folded into a pass: a 200 that carries none of the fields the
 * branch reads is an OLDER DEPLOY, not a measurement, and prints `?`.
 */

/** Measured obstacles, in the order a stranger meets them. Never a guess. */
const roadblocks = [];
const roadblock = (what, why, remedy) => roadblocks.push({ what, why, do: remedy });

/* The remedies. Each names the narrowest command or dashboard path that does
 * the job, and no remedy in this file names `npm run deploy:supabase` (header). */
const OPEN_THE_DOOR =
  "set INVITE_ONLY=0 in Supabase → Project → Edge Functions → Secrets. "
  + "DELETING the variable does NOT open the door: isInviteOnly() in "
  + "_shared/signup-gate.ts reads the variable with a default of \"1\", so unset "
  + "is CLOSED. Only 0/false/off/no open it.";
const SET_STRIPE_SECRETS =
  "Stripe → Developers → API keys and Products, then paste into Supabase → "
  + "Project → Edge Functions → Secrets. No deploy: readStripeEnv() reads them "
  + "at call time.";
const FIX_MALFORMED =
  "correct the VALUE in Supabase → Project → Edge Functions → Secrets. This is "
  + "not an absent secret and adding one will not fix it — something is already "
  + "there and is the wrong string.";
const WEBHOOK_DEPLOY = "npx supabase functions deploy stripe-webhook --no-verify-jwt";
const SET_WEBHOOK_SECRET =
  `Stripe → Developers → Webhooks → Add endpoint ${BASE}/stripe-webhook `
  + "(events: checkout.session.completed, customer.subscription.updated, "
  + "customer.subscription.deleted, invoice.payment_failed), then copy that "
  + "endpoint's signing secret into Supabase → Project → Edge Functions → "
  + "Secrets as STRIPE_WEBHOOK_SECRET. No deploy: readWebhookSecret() reads it "
  + "at call time.";

/* 6a. The front door.
 *
 * `workspace/signup_status` is handled before any auth branch in
 * `workspace/index.ts` — it is the public gate check — and to a caller with no
 * verified Auth session it returns `{ ok, invite_only, admission }` without
 * reading a row: one reply for every address, since 2026-10-07 it judges no
 * typed `email` at all.
 *
 * THE LABEL IS THE PLANE'S ANSWER, NOT A CLAIM ABOUT A VARIABLE. `invite_only`
 * is `isInviteOnly()`, which defaults to ON when INVITE_ONLY is unset. So a
 * detail saying "CLOSED — INVITE_ONLY is set" would be FALSE on exactly the
 * deployment where it matters most: the one where nobody ever set it. Every
 * string below reports what `signup_status` answered, which is true in both
 * states, and the remedy says out loud that unsetting the variable leaves the
 * door shut.
 */
const door = await invoke("workspace", { action: "signup_status" });
if (door.status !== 200 || door.data?.error) {
  fail(`public signup — ${refusal("workspace/signup_status", door)}`, "workspace is the same function os and list_repositories just answered; a refusal on this action alone is a deploy or IAM problem, not a secret one.");
} else if (typeof door.data?.invite_only !== "boolean") {
  unknown("INVITE_ONLY", "workspace/signup_status answered 200 without an invite_only boolean — this plane predates the field, so its silence is evidence of neither an open nor a closed door. Re-deploy workspace, then re-run.");
} else if (door.data.invite_only === false) {
  pass("public signup", "OPEN — workspace/signup_status reports invite_only:false, so a stranger can reach a workspace without an invite");
} else {
  off("public signup", "CLOSED — workspace/signup_status reports invite_only:true", `${OPTIONAL.invite_only}. do: ${OPEN_THE_DOOR}`);
  roadblock("a stranger cannot create an account at all", "workspace/signup_status reports invite_only:true", OPEN_THE_DOOR);
}

/* 6b. The money path, per secret, from the billing response already fetched.
 *
 * MISSING AND MALFORMED ARE DIFFERENT FINDINGS AND ARE NEVER FOLDED TOGETHER.
 * `stripeReadiness()` in `_shared/stripe-checkout.ts` keeps two arrays for
 * exactly this reason, and its own comment says why: a placeholder like
 * "changeme" must not be allowed to flip the endpoint into claiming it is
 * configured. "Not set" is a decision nobody has made yet and is `·` under
 * OPTIONAL.stripe; "set but wrong" is a decision somebody made and got wrong,
 * it is covered by no OPTIONAL reason in this file, and it is a `✗`.
 */
const MONEY_SECRETS = Object.freeze([
  ["STRIPE_SECRET_KEY", "the key checkout and confirm are made with (sk_… / rk_…)"],
  ["STRIPE_PRICE_ID", "what the customer is actually charged for (price_…)"],
]);
const stripeMissing = Array.isArray(billing.data?.stripe?.missing)
  ? billing.data.stripe.missing.map(String) : null;
const stripeMalformed = Array.isArray(billing.data?.stripe?.malformed)
  ? billing.data.stripe.malformed.map(String) : null;
const stripeNamesReadable = billing.status === 200 && !billing.data?.error
  && stripeMissing !== null && stripeMalformed !== null;

for (const [name, what] of MONEY_SECRETS) {
  if (!stripeNamesReadable) {
    unknown(name, `${what}. billing/status is the only surface that reports it, and this run could not read stripe.missing / stripe.malformed from it — `
      + (billing.status === 200 && !billing.data?.error
        ? "the answer carried 200 but not both arrays, so this plane predates the field. Re-deploy billing, then re-run."
        : "the ✗ on the stripe line above is that same measurement, not a second failure."));
  } else if (stripeMalformed.includes(name)) {
    fail(`${name} — set on the plane, but MALFORMED`, `billing/status names it in stripe.malformed, which is NOT stripe.missing: a value is present and does not have the shape looksLike…() in _shared/stripe-checkout.ts requires (${what}). ${FIX_MALFORMED}`);
    roadblock(`${name} is set to something Stripe will not accept`, "billing/status names it in stripe.malformed", FIX_MALFORMED);
  } else if (stripeMissing.includes(name)) {
    off(name, `not set — billing/status names it in stripe.missing (${what})`, `${OPTIONAL.stripe}. do: ${SET_STRIPE_SECRETS}`);
    roadblock(`${name} is not set, so no checkout can start`, "billing/status names it in stripe.missing", SET_STRIPE_SECRETS);
  } else {
    pass(name, "set and well-formed — billing/status names it in neither stripe.missing nor stripe.malformed (presence only, value never returned)");
  }
}
if (stripeNamesReadable) {
  /* A malformed name this loop does not carry — STRIPE_PAYMENT_LINK_URL today.
   * Reporting only the two names asked for would let the plane say "something
   * is set and wrong" and this gate print nothing at all. */
  const otherMalformed = stripeMalformed.filter((n) => !MONEY_SECRETS.some(([m]) => m === n));
  if (otherMalformed.length) {
    fail(`stripe — set but MALFORMED: ${otherMalformed.join(", ")}`, `billing/status names these in stripe.malformed. ${FIX_MALFORMED}`);
    roadblock(`${otherMalformed.join(", ")} is set to a value the plane rejects`, "billing/status names it in stripe.malformed", FIX_MALFORMED);
  }
}

/* 6c. SITE_URL — answered by name, when the plane can answer it.
 *
 * `billing/status` returns `success_url` — the origin a customer who has just
 * PAID is returned to — and, since 2026-10-24, `site_url_configured`. That
 * field is the named surface this check used to lack: the plane no longer has
 * a fallback origin (`supabase/functions/_shared/site-origin.ts`), so with
 * SITE_URL unset it answers `site_url_configured: false` and `success_url:
 * null`, and refuses checkout, pairing, invites and GitHub sign-in as
 * `site_url_not_configured`.
 *
 * Before that, `siteOrigin()` fell back to the hosted product's origin, and
 * this check could only print the origin and say UNKNOWN: an origin equal to
 * the fallback was not evidence the variable was set. A plane deployed before
 * the field existed still answers without it, and that stays UNKNOWN — the
 * origin is printed as a measurement of where customers are sent, nothing
 * more. A ✓ needs the plane to say `true` by name.
 */
const successUrl = String(billing.data?.success_url || "");
const successOrigin = (() => {
  try {
    return new URL(successUrl).origin;
  } catch {
    return "";
  }
})();
const siteConfigured = billing.data?.site_url_configured;
if (siteConfigured === false) {
  fail("SITE_URL — not set on the plane", "billing/status answers site_url_configured: false. Checkout, Mac pairing, invites and GitHub sign-in are refused as site_url_not_configured until it is. Set SITE_URL in Supabase → Project → Edge Functions → Secrets to the office's origin.");
  roadblock("SITE_URL is not set on the plane", "billing/status answers site_url_configured: false", "Set SITE_URL in Supabase → Project → Edge Functions → Secrets to the office's origin");
} else if (siteConfigured === true && successOrigin) {
  pass("SITE_URL", `billing/status answers site_url_configured: true; a customer who pays is returned to ${successOrigin}`);
} else if (siteConfigured === true) {
  unknown("SITE_URL", "billing/status answers site_url_configured: true but no usable success_url, so the two halves of its answer disagree.");
} else if (!successOrigin) {
  unknown("SITE_URL", "billing/status returned neither site_url_configured nor a usable success_url, so not even the origin a paying customer is returned to can be read from here.");
} else {
  unknown("SITE_URL", `billing/status returns customers to ${successOrigin} but does not answer site_url_configured — the deployed plane predates it (npm run check:deployed), and its siteOrigin() may still fall back to a built-in origin when SITE_URL is unset. What IS measured: a customer who pays is sent to ${successOrigin}. If that is not this product's site, the money arrives and the customer does not.`);
}

/* 6d. The push half: STRIPE_WEBHOOK_SECRET, measured directly.
 *
 * This secret sat in NOT_READABLE_FROM_HERE until 2026-09-06 with the reason
 * "Stripe's dashboard, not this plane, decides whether deliveries arrive". Half
 * of that is still true and is printed on the pass below — nothing here can
 * know whether the endpoint was ever REGISTERED. The other half was wrong: the
 * function refuses in a fixed order, and the shape of its refusal to an
 * unsigned probe reports the secret's state without ever returning it.
 *
 *   HTTP 503, blocked.missing STRIPE_WEBHOOK_SECRET  → readiness refused first
 *   HTTP 400, received:true verified:false           → readiness PASSED, and the
 *                                                      signature check refused
 *   HTTP 401/403                                     → the platform gate refused
 *                                                      before the handler ran
 *
 * WHY 401/403 IS A `✗` AND NOT A SHRUG. Every other probe in this file carries
 * the same Authorization header and was just accepted by health, workspace and
 * billing. A refusal on this function alone is a per-function gate difference,
 * which is the verify_jwt setting it was deployed with — and Stripe sends no
 * Supabase JWT, so a gate that refuses this caller refuses every delivery.
 *
 * WHAT MAKES IT STOP CHECKING: any answer outside those three shapes —
 * including a 200, which an unsigned body cannot legitimately produce — prints
 * `?`. So does a 503 whose `why` matches neither wording, because the ONLY
 * discriminator between "not set" and "set but not a signing secret" is that
 * sentence (`blocked.missing` carries the same constant name in both), and
 * guessing which one it meant is precisely the fold this branch exists to
 * refuse.
 */
const hook = await invoke("stripe-webhook", {});
const hookBody = hook.data || {};
const hookWhy = String(hookBody.blocked?.why || "");
const hookNames = String(hookBody.blocked?.missing || "") === "STRIPE_WEBHOOK_SECRET";
if (hook.status === 0) {
  fail(`stripe-webhook — ${refusal("stripe-webhook", hook)}`, "This machine could not reach the endpoint Stripe delivers to. That is not proof Stripe cannot reach it, but nothing here can measure the signing secret either — re-run before believing it, and check the plane is up.");
} else if (hook.status === 404) {
  fail("stripe-webhook is not deployed (HTTP 404)", `Nothing ingests a renewal, a cancellation or a failed payment, so a plan drifts from Stripe's truth in silence. Deploy that one function with the flag it needs: ${WEBHOOK_DEPLOY}`);
  roadblock("a payment could be taken and never applied", "stripe-webhook answered HTTP 404 — the function is not deployed", WEBHOOK_DEPLOY);
} else if (hook.status === 401 || hook.status === 403) {
  fail(`stripe-webhook refused this caller at the platform gate (HTTP ${hook.status})`, `The handler never ran: health, workspace and billing accepted this same Authorization header, so this is a per-function verify_jwt difference. Stripe sends no Supabase JWT, so every delivery is rejected the same way, before any signature is checked. Re-deploy that one function with the flag: ${WEBHOOK_DEPLOY}`);
  roadblock("Stripe deliveries are rejected before the webhook runs", `stripe-webhook answered HTTP ${hook.status} to a caller the other functions accepted`, WEBHOOK_DEPLOY);
} else if (hook.status === 503 && hookNames && /is set but/.test(hookWhy)) {
  fail("STRIPE_WEBHOOK_SECRET — set on the plane, but NOT a Stripe signing secret", `stripe-webhook itself says so: "${hookWhy}". This is not the same finding as "not set" — a value is present, looksLikeWebhookSecret() in _shared/stripe-webhook.ts rejects it, and the endpoint fails closed on every delivery. ${FIX_MALFORMED} The value comes from Stripe → Developers → Webhooks → your endpoint → Signing secret and starts whsec_.`);
  roadblock("every Stripe delivery is refused 503", `stripe-webhook reports: ${hookWhy}`, FIX_MALFORMED);
} else if (hook.status === 503 && hookNames && /is not set/.test(hookWhy)) {
  off("STRIPE_WEBHOOK_SECRET", "not set — stripe-webhook is deployed and reachable, and fails closed on every delivery (503, nothing processed)", `${OPTIONAL.stripe}. do: ${SET_WEBHOOK_SECRET}`);
  roadblock("no renewal, cancellation or failed payment is ever ingested", "stripe-webhook answered 503 with blocked.missing STRIPE_WEBHOOK_SECRET", SET_WEBHOOK_SECRET);
} else if (hook.status === 400 && hookBody.received === true && hookBody.verified === false) {
  pass("STRIPE_WEBHOOK_SECRET", "set and well-formed — an unsigned probe reached signature verification and was refused, which is only reachable after webhookReadiness() passed (presence only, value never returned)");
  /* The half of the old NOT_READABLE_FROM_HERE reason that was RIGHT stays a
   * `?`, printed next to the pass so the pass cannot be read as more than it
   * is: a secret that verifies signatures is not a webhook Stripe is sending
   * to. Nothing in this repository can perform or observe that registration. */
  unknown("stripe-webhook registration in Stripe's dashboard", "the signing secret is set, but whether Stripe has been pointed at this endpoint is a dashboard fact no code here can read. billing/status answers webhook:false and only an observed delivery moves it.");
} else {
  unknown("STRIPE_WEBHOOK_SECRET", `stripe-webhook answered HTTP ${hook.status}${hookWhy ? ` ("${hookWhy}")` : ""}, which is none of the three shapes this probe can read. It is not evidence the secret is set, and it is not evidence it is absent. Re-read supabase/functions/stripe-webhook/index.ts before changing this branch.`);
}

/* ── 5. Secrets nothing read-only reports ─────────────────────────────────── *
 *
 * These are set on the Supabase project and consumed inside edge functions. No
 * deployed endpoint answers "is this set" for them, and this machine holds no
 * credential that can list project secrets. A ✓ here would be invented — §38:
 * never a number, never a PASS, for something not measured. They print as `?`
 * on every run so their absence from the verdict stays visible.
 *
 * Each name is followed by the function that reads it, so the list can be
 * checked against the tree rather than believed.
 *
 * AND IT HAS TO BE, BECAUSE THIS LIST ROTS UPWARD. Membership here is a claim
 * about the whole deployed surface — "nothing answers for this one" — and that
 * claim goes stale the moment any endpoint gains a presence field, silently,
 * with no test failing. AYRSHARE_API_KEY sat here until 2026-09-03 while
 * workspace/social_accounts had been returning `publisher_configured` for it;
 * the gate printed `?` at a question the plane was already answering. A `?`
 * that could have been a measurement is the same defect as a `✓` that was not
 * one: both are the gate declining to look. Before adding a name here, grep the
 * functions for a `*_configured` boolean; before trusting one, check it again.
 */
const NOT_READABLE_FROM_HERE = Object.freeze([
  /* SESSIONTWIN_ANTHROPIC_KEY left this list 2026-09-04: workspace/
   * model_lane_status now reports its presence, and it is measured above.
   *
   * THREE MORE LEFT IT 2026-09-06, and each one had been answerable for longer
   * than it sat here — which is the rot this comment predicted, measured:
   *
   *   STRIPE_WEBHOOK_SECRET  the reason read "Stripe's dashboard, not this
   *     plane, decides whether deliveries arrive". True about REGISTRATION,
   *     and registration is still a `?` beside the pass in 6d. But it was
   *     never a reason the SECRET could not be read: stripe-webhook refuses an
   *     unsigned probe differently depending on it, and always has.
   *   INVITE_ONLY  the reason read "probing it means attempting a signup".
   *     False since workspace/signup_status existed: with no email in the body
   *     it returns the boolean and reads no row. The gate declined to look at
   *     the single most important door in the product.
   *   SITE_URL  the reason read "only visible in a checkout/redirect round
   *     trip, which mutates". False: billing/status returns success_url on a
   *     plain read, and since 2026-10-24 site_url_configured by name. 6c
   *     reads it; a plane too old to answer by name stays UNKNOWN there.
   *
   * None of the three was noticed by a test failing. All three were noticed by
   * reading the functions, which is what the paragraph above asks for. */
  ["ENCRYPTION_SECRET", "read by _shared/signup-gate.ts — reporting it would be a presence oracle on a key"],
  ["SOCIAL_ACCOUNT_SECRET", "read by _shared/social-account-edge.ts — no endpoint reports whether it is set (AYRSHARE_API_KEY left this list 2026-09-03; this one is a different secret and no presence field exists for it)"],
  ["LICENSE_SIGNING_SECRET", "read by _shared/stripe-checkout.ts (STRIPE_ENV_KEYS.licenseSecret) — billing reports the checkout secrets by name and this one is not among them"],
  ["SIGNUP_ADMIN_EMAILS", "read by _shared/signup-gate.ts — signup_status reports the DOOR, not who may walk through it; the names are only visible by asking about a specific email, which is a lookup about a person"],
]);

console.log("");
for (const [name, why] of NOT_READABLE_FROM_HERE) unknown(name, why);

/* ── The founder's line: what stands between a stranger and a paid account ── *
 *
 * Every entry here was PUT there by a branch above that measured it. There is
 * no list of expected blockers in this file, so this section cannot report one
 * that was not measured on this run — and an empty list is stated as what it
 * is, which is not "a stranger can buy".
 */
console.log("");
console.log("  the road from a stranger to a paid, working account:");
if (!roadblocks.length) {
  console.log("    nothing on this road was measured as blocked from here.");
  console.log("    NOT a claim that anyone can buy: billing/status answers webhook:false,");
  console.log("    which means no Stripe delivery has ever been observed by this plane, and");
  console.log("    this gate has never completed a purchase. The `?` lines above are still");
  console.log("    unread, and any one of them could be a blocker nothing here can see.");
} else {
  let n = 0;
  for (const b of roadblocks) {
    console.log(`    ${++n}. ${b.what}`);
    console.log(`       measured: ${b.why}`);
    console.log(`       do:       ${b.do}`);
  }
  console.log(`    ${n} measured blocker(s). The ? lines above are unread, so this list is`);
  console.log("    what this machine can SEE standing in the road, not all of it.");
}

/* ── Verdict ──────────────────────────────────────────────────────────────── */

console.log("");
if (failed) {
  console.error(`  ${failed} check(s) FAILED — ${unknowns} more are UNKNOWN from here\n`);
  process.exit(1);
}
console.log(`  ✓ every check this machine can make is green (${host})`);
console.log(`    ${unknowns} secret(s) are UNKNOWN from here — this is not a claim that they are set\n`);
