/**
 * DO THE OTHER FIVE HANDLERS' GATES ACTUALLY REFUSE? — driven through the REAL
 * `answer`, `billing`, `notify`, `report` and `verify` handlers, with
 * `Deno.serve` intercepted, exactly the way `owner-gate-probe.mjs` beside it
 * drives `workspace/index.ts`.
 *
 * WHY THIS EXISTS — THE META-DEFECT, MEASURED TWICE.
 *
 * `owner-gate-probe.mjs` closed the hole for ONE handler. On 2026-09-06 the
 * same one-line mutation was applied to two refusals in two OTHER handlers,
 * leaving the gate CALLS in place:
 *
 *   billing/index.ts:139
 *   -  return json({ error: "only owner can manage billing", reason: "owner_only" }, 403);
 *   +  console.log({ error: "only owner can manage billing", reason: "owner_only" }, 403);
 *
 *   answer/index.ts:53
 *   -  return json({ error: "this approval was not asked of you" }, 403);
 *   +  console.log({ error: "this approval was not asked of you" }, 403);
 *
 * and the whole corpus stayed byte-identical to baseline: supabase
 * 1848/1848/0, npm test 3847 / 3822 pass / 25 fail (the three known department
 * graders). DELETING the same lines outright goes red — so what the corpus
 * pins is the STRING, not the enforcement. Every gate outside
 * `workspace/index.ts` was held by a source-text regex on the CALL.
 *
 * That is the mechanism by which any other authorization defect can ship and
 * stay green, which is why it outranks the defects it hides.
 *
 * WHAT IS ASSERTED, AND WHAT IS NOT. This prints STATUS AND BODY as the
 * handlers actually returned them. It never reads the handler source to decide
 * whether a gate is present — source is read for exactly one purpose, DISCOVERY
 * of which actions claim to be gated, and the count of those is published as
 * `discovered` so the calling suite can assert `probed === discovered` and a
 * probe that quietly shrinks cannot read as a pass.
 *
 * TWO CONTROLS, both of which have already caught a fake pass in this
 * repository:
 *   · `unauthenticated` — a deliberately malformed bearer must come back 401.
 *     A fixture that refuses EVERYTHING would otherwise read as a perfect gate.
 *     (`owner-gate-probe.mjs`'s first draft used the wrong token prefix and
 *     every service-token call was a 401 that LOOKED like the gate working.)
 *   · `allowed` — a principal that is SUPPOSED to get through must not be
 *     refused. If the owner is refused too, the probe is measuring a broken
 *     fixture, not a gate.
 *
 * TOKEN PREFIXES ARE NOT INTERCHANGEABLE: `stsa_` is a service token
 * (`_shared/service-token.ts`), `stwin_` is the CLI token
 * (`_shared/cli-token.ts`). Swapping them produces refusals from
 * `resolveAuth` that never reach any gate.
 *
 * Prints one JSON object to stdout and exits 0 when every call completed; a
 * thrown error is a HARNESS failure (exit 1), which the calling Node suite must
 * treat as NOT_MEASURED rather than as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/handler-gate-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, createClient } from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`handler-gate-probe: unexpected real fetch — ${args[0]}`);
};

/* ── the real handlers, unmodified ──────────────────────────────────────── */

const FUNCTIONS = ["answer", "billing", "notify", "report", "verify", "stripe-webhook"];
const H = new Map();
const realServe = Deno.serve;
for (const name of FUNCTIONS) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=handler-gate-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

resetSupabaseFake();

/* ── the principals ─────────────────────────────────────────────────────── */

const OWNER = "founder@example.com";
const MEMBER = "teammate@example.com";
const OUTSIDER = "stranger@example.com";

const ws = seedWorkspace({
  owner_email: OWNER,
  member_emails: [OWNER, MEMBER],
  plan: "founder",
});

/* A SECOND company, owned by nobody in the first. `billing` accepts a
 * `workspace_id` in the body, so "may this principal touch THAT company"
 * is a question only a second row can ask. */
const OTHER = seedWorkspace({
  owner_email: "other-founder@example.com",
  member_emails: ["other-founder@example.com"],
  plan: "founder",
});

/* stsa_ — a real service-token row for this workspace carrying NO scopes: the
 * principal a machine gets. stwin_ — the CLI token, the workspace-bound machine
 * credential every worker in the field actually carries. */
const RAW_SERVICE_TOKEN = "stsa_handler_gate_probe_0001";
const RAW_CLI_TOKEN = "stwin_handler_gate_probe_0001";
const BAD_TOKEN = "stsa_handler_gate_probe_is_not_a_real_token";

const sr = createClient();
await sr.from("service_tokens").insert({
  id: "tok-handler-gate-probe",
  workspace_id: ws.id,
  token_hash: await hashServiceToken(RAW_SERVICE_TOKEN),
  scopes: [],
  expires_at: null,
});
await sr.from("workspaces").update({ cli_token_hash: await hashCliToken(RAW_CLI_TOKEN) })
  .eq("id", ws.id);

const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return {
    status: res.status,
    reason: parsed?.reason ?? null,
    error: parsed?.error ?? null,
  };
};

/* ── DISCOVERY: which actions CLAIM to be gated ─────────────────────────────
 *
 * Source is read here and nowhere else, and never to decide whether a gate
 * works — only to enumerate what must be probed, so `probed === discovered`
 * is an assertion the calling suite can make. */

const readFn = (name) => Deno.readTextFile(new URL(`functions/${name}/index.ts`, ROOT));

const BILLING_SRC = await readFn("billing");
const NOTIFY_SRC = await readFn("notify");
const REPORT_SRC = await readFn("report");
const ANSWER_SRC = await readFn("answer");
const VERIFY_SRC = await readFn("verify");
const DONE_WHEN_SRC = await Deno.readTextFile(
  new URL("functions/_shared/done-when.ts", ROOT),
);

/** billing names its owner-only set itself. */
function billingManageActions() {
  const m = BILLING_SRC.match(/MANAGE_ACTIONS = \[([^\]]*)\]/);
  if (!m) throw new Error("handler-gate-probe: MANAGE_ACTIONS not found in billing/index.ts");
  return [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
}

/** notify's gated actions = every `requireOwnerMutation` site's enclosing action. */
function notifyGatedActions() {
  const lines = NOTIFY_SRC.split("\n");
  const guards = [];
  const found = new Set();
  lines.forEach((line) => {
    for (const g of line.matchAll(/action === "([a-z_]+)"/g)) guards.push(g[1]);
    if (/require(?:Owner|OwnerMutation)\(auth,/.test(line) && guards.length) {
      found.add(guards[guards.length - 1]);
    }
  });
  return [...found].sort();
}

/** report's machine-only surface is named in _shared/done-when.ts. */
function reportMachineActions() {
  const m = DONE_WHEN_SRC.match(/MACHINE_MUTATION_ACTIONS = Object\.freeze\(\[([\s\S]*?)\]\) as readonly string\[\]/);
  if (!m) throw new Error("handler-gate-probe: MACHINE_MUTATION_ACTIONS not found in done-when.ts");
  const names = [...m[1].matchAll(/^\s*"([a-z_]+)",/gm)].map((x) => x[1]);
  return {
    names: names.sort(),
    /* Every name must be a door this handler actually serves. A name with no
     * handler is a gate on nothing, and probing it would prove nothing. */
    undispatched: names.filter((a) => !REPORT_SRC.includes(`action === "${a}"`)).sort(),
  };
}

const BILLING_MANAGE = billingManageActions();
const NOTIFY_GATED = notifyGatedActions();
const REPORT_MACHINE = reportMachineActions();

/* ── the probe ──────────────────────────────────────────────────────────── */

const out = {
  fixture: { workspace_id: ws.id, other_workspace_id: OTHER.id },
  discovered: {
    billing_manage: BILLING_MANAGE,
    notify_gated: NOTIFY_GATED,
    report_machine: REPORT_MACHINE.names,
    report_machine_undispatched: REPORT_MACHINE.undispatched,
    /* answer and verify gate at the top of the function, not per action —
     * one door each, so the discovered set is the door itself. */
    answer_gated: [/answer/.test("answer") && ANSWER_SRC.includes('requireScope(auth, "mission:answer")')
      ? "answer" : null].filter(Boolean),
    verify_gated: [VERIFY_SRC.includes("requireMachineCredential(auth)")
      && VERIFY_SRC.includes('requireScope(auth, "mission:answer")') ? "verify" : null].filter(Boolean),
  },
  probed: {},
  billing: { member: {}, serviceToken: {}, cliToken: {}, outsider: {}, crossWorkspace: {}, allowed: {}, unauthenticated: {} },
  notify: { member: {}, serviceToken: {}, allowed: {}, unauthenticated: {} },
  report: { member: {}, serviceToken: {}, cliToken: {}, allowed: {}, unauthenticated: {} },
  answer: { member: {}, serviceToken: {}, cliToken: {}, outsider: {}, allowed: {}, unauthenticated: {} },
  verify: { member: {}, serviceToken: {}, allowed: {}, unauthenticated: {} },
};

/* ── billing ─────────────────────────────────────────────────────────────
 * Reading the bill is member-wide; changing it is the owner's. A teammate must
 * not be able to start a subscription on the founder's card or flip the
 * workspace to Pro. */
for (const action of BILLING_MANAGE) {
  out.billing.member[action] = await call("billing", { action }, MEMBER);
  out.billing.serviceToken[action] = await call("billing", { action }, RAW_SERVICE_TOKEN);
  out.billing.cliToken[action] = await call("billing", { action }, RAW_CLI_TOKEN);
  /* A signed-in stranger who belongs to no company naming somebody else's
   * workspace_id in the body — the cross-tenant question. */
  out.billing.outsider[action] = await call("billing", { action, workspace_id: ws.id }, OUTSIDER);
  /* The founder of ANOTHER company naming this one. */
  out.billing.crossWorkspace[action] = await call("billing", { action, workspace_id: ws.id }, "other-founder@example.com");
}
out.billing.allowed.status_member = await call("billing", { action: "status" }, MEMBER);
/* The READ side, under the machine credential. The manage actions above are
 * refused by scope; this asks whether the worker can see the bill at all. */
out.billing.cliTokenRead = {
  status: await call("billing", { action: "status" }, RAW_CLI_TOKEN),
};
out.billing.allowed.status_owner = await call("billing", { action: "status" }, OWNER);
out.billing.unauthenticated.bad_token = await call("billing", { action: "status" }, BAD_TOKEN);
out.billing.unauthenticated.no_bearer = await call("billing", { action: "status" }, null);
out.probed.billing = BILLING_MANAGE.length;

/* ── notify ──────────────────────────────────────────────────────────────
 * Whose phone this workspace may reach is one authority and it is the
 * owner's. The gate runs before body validation, so a 400 here means the
 * principal was already inside the handler. */
for (const action of NOTIFY_GATED) {
  out.notify.member[action] = await call("notify", { action }, MEMBER);
  out.notify.serviceToken[action] = await call("notify", { action }, RAW_SERVICE_TOKEN);
}
out.notify.allowed.config_member = await call("notify", { action: "config" }, MEMBER);
out.notify.allowed.send_owner = await call("notify", { action: "send" }, OWNER);
out.notify.unauthenticated.bad_token = await call("notify", { action: "config" }, BAD_TOKEN);
out.notify.unauthenticated.no_bearer = await call("notify", { action: "config" }, null);
out.probed.notify = NOTIFY_GATED.length;

/* ── report ──────────────────────────────────────────────────────────────
 * The machine claim surface. A browser session must not be able to claim a
 * lease, post steps, close a mission, or put words in a worker's mouth; a
 * service token must carry the scope for the action it is calling. */
for (const action of REPORT_MACHINE.names) {
  if (REPORT_MACHINE.undispatched.includes(action)) continue;
  out.report.member[action] = await call("report", { action }, MEMBER);
  out.report.serviceToken[action] = await call("report", { action }, RAW_SERVICE_TOKEN);
  /* THE WORKER'S OWN SURFACE, under the credential the worker actually has.
   * Since 2026-09-17 the CLI token is a fixed-power principal rather than the
   * founder (iam.ts CLI_TOKEN_SCOPES); every machine action here is one
   * morning sends with it, so each must get PAST the gate — 400/404 on an
   * empty body is past it, 401/403 is a stranded Mac. */
  out.report.cliToken[action] = await call("report", { action }, RAW_CLI_TOKEN);
}
out.report.allowed.status_member = await call("report", { action: "status" }, MEMBER);
out.report.allowed.status_cli = await call("report", { action: "status" }, RAW_CLI_TOKEN);
out.report.allowed.claim_cli = await call("report", { action: "claim" }, RAW_CLI_TOKEN);
out.report.unauthenticated.bad_token = await call("report", { action: "status" }, BAD_TOKEN);
out.report.unauthenticated.no_bearer = await call("report", { action: "status" }, null);
out.probed.report = REPORT_MACHINE.names.length - REPORT_MACHINE.undispatched.length;

/* ── verify ──────────────────────────────────────────────────────────────
 * One door, gated twice: machine credential, then `mission:answer`. */
out.verify.member.verify = await call("verify", { mission_id: "m-1" }, MEMBER);
out.verify.member.owner = await call("verify", { mission_id: "m-1" }, OWNER);
out.verify.serviceToken.verify = await call("verify", { mission_id: "m-1" }, RAW_SERVICE_TOKEN);
out.verify.allowed.cli = await call("verify", { mission_id: "m-1" }, RAW_CLI_TOKEN);
out.verify.unauthenticated.bad_token = await call("verify", { mission_id: "m-1" }, BAD_TOKEN);
out.verify.unauthenticated.no_bearer = await call("verify", { mission_id: "m-1" }, null);
out.probed.verify = out.discovered.verify_gated.length;

/* ── answer ──────────────────────────────────────────────────────────────
 * One door, three refusals before the body is read: `requireScope
 * ("mission:answer")` for a scopeless machine token, the mode for the CLI
 * token (2026-09-17: a worker reads answers, never gives them), and the live
 * owner check for a member's browser session (decision #8: a teammate does
 * not decide for the founder). Each is probed with a bogus approval_id ON
 * PURPOSE — a 404 here would mean the principal got past the gate and into
 * the handler. `answer-probe.mjs` carries the seeded-row half. */
out.answer.serviceToken.answer = await call("answer", { approval_id: "a-1", answer: "yes" }, RAW_SERVICE_TOKEN);
out.answer.member.answer = await call("answer", { approval_id: "a-1", answer: "yes" }, MEMBER);
out.answer.cliToken.answer = await call("answer", { approval_id: "a-1", answer: "yes" }, RAW_CLI_TOKEN);
out.answer.outsider.answer = await call("answer", { approval_id: "a-1", answer: "yes" }, OUTSIDER);
out.answer.allowed.owner = await call("answer", { approval_id: "a-1", answer: "yes" }, OWNER);
out.answer.unauthenticated.bad_token = await call("answer", { approval_id: "a-1", answer: "yes" }, BAD_TOKEN);
out.answer.unauthenticated.no_bearer = await call("answer", { approval_id: "a-1", answer: "yes" }, null);
out.probed.answer = out.discovered.answer_gated.length;

/* ── stripe-webhook ──────────────────────────────────────────────────────
 * NO USER AUTH HERE — THE SIGNATURE IS THE AUTHENTICATION, so the same
 * question has to be asked of it by execution: does the refusal RUN?
 *
 * Its `runStripeWebhook` logic is executed by `stripe-webhook.test.mjs`, but
 * the HANDLER's own wiring — reads the secret, refuses 503 when it is absent,
 * takes the body as TEXT so the bytes that were signed are the bytes that are
 * verified — was pinned only by source text (that file reads `FN_SRC`). This
 * calls the deployed handler.
 *
 * `raw` is deliberately valid JSON: if the refusal ever stops running, a 2xx
 * here would mean an unauthenticated caller moved a plan. */
const RAW_EVENT = JSON.stringify({
  id: "evt_handler_gate_probe",
  type: "customer.subscription.deleted",
  data: { object: { metadata: { workspace_id: ws.id } } },
});
const callWebhook = async (signature) => {
  const headers = { "content-type": "application/json" };
  if (signature != null) headers["stripe-signature"] = signature;
  const res = await H.get("stripe-webhook")(new Request("http://fn/stripe-webhook", {
    method: "POST",
    headers,
    body: RAW_EVENT,
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return {
    status: res.status,
    reason: parsed?.reason ?? null,
    error: parsed?.error ?? null,
    processed: parsed?.processed ?? null,
    verified: parsed?.verified ?? null,
  };
};

out["stripe-webhook"] = { unconfigured: {}, badSignature: {}, planMoved: null };
Deno.env.delete("STRIPE_WEBHOOK_SECRET");
out["stripe-webhook"].unconfigured.no_signature = await callWebhook(null);
out["stripe-webhook"].unconfigured.any_signature = await callWebhook(
  `t=${Math.floor(Date.now() / 1000)},v1=00`,
);

Deno.env.set("STRIPE_WEBHOOK_SECRET", "whsec_handler_gate_probe_not_a_real_secret");
out["stripe-webhook"].badSignature.missing_header = await callWebhook(null);
out["stripe-webhook"].badSignature.wrong_mac = await callWebhook(
  `t=${Math.floor(Date.now() / 1000)},v1=${"0".repeat(64)}`,
);
out["stripe-webhook"].badSignature.garbage = await callWebhook("not-a-signature");
out["stripe-webhook"].badSignature.stale_timestamp = await callWebhook(
  `t=${Math.floor(Date.now() / 1000) - 100000},v1=${"0".repeat(64)}`,
);
Deno.env.delete("STRIPE_WEBHOOK_SECRET");

/* THE OUTCOME, not just the status word: did any of those unauthenticated
 * deliveries actually move this workspace's plan? Read back off the row. */
const { data: after } = await sr.from("workspaces").select("*").eq("id", ws.id).maybeSingle();
out["stripe-webhook"].planMoved = String(after?.plan ?? "") !== "founder";
out.probed["stripe-webhook"] = 4;
out.discovered.stripe_webhook_gated = ["missing_header", "wrong_mac", "garbage", "stale_timestamp"];

globalThis.fetch = realFetch;
console.log(JSON.stringify(out));
