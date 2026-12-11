/**
 * A GATE THAT WAS NEVER EXECUTED IS A STRING.
 *
 * THE META-DEFECT, REPRODUCED AND MEASURED TWICE, INDEPENDENTLY.
 *
 * `the-owner-gate-refuses-and-not-only-appears.test.mjs` closed this hole for
 * ONE handler — `workspace/index.ts`. Every other authorization gate on this
 * plane was still pinned by a source-text regex on the CALL. On 2026-09-06 the
 * same one-line mutation was applied to two refusals in two other handlers,
 * LEAVING THE GATE CALLS IN PLACE:
 *
 *   billing/index.ts:139
 *   -  return json({ error: "only owner can manage billing", reason: "owner_only" }, 403);
 *   +  console.log({ error: "only owner can manage billing", reason: "owner_only" }, 403);
 *
 *   answer/index.ts:53
 *   -  return json({ error: "this approval was not asked of you" }, 403);
 *   +  console.log({ error: "this approval was not asked of you" }, 403);
 *
 * and the entire corpus stayed byte-for-byte at baseline:
 *
 *   node --test supabase/test/*.test.mjs  -> 1848 / 1848 pass / 0 fail
 *   npm test                              -> 3847 / 3822 pass / 25 fail
 *
 * DELETING the same lines outright goes red. So what the corpus pinned was the
 * STRING, not the enforcement — and that is the mechanism by which any other
 * authorization defect can ship and stay green. It outranks every defect it
 * hides.
 *
 * WHAT THIS FILE DOES INSTEAD. It asserts on the STATUS AND BODY the deployed
 * handlers actually returned, driven through `Deno.serve` interception and the
 * repo's own `supabase-fake.js`, with each principal in turn: a member's
 * browser JWT, a stranger's browser JWT, a zero-scope service token (`stsa_`),
 * the workspace CLI token (`stwin_`), and a deliberately bad bearer. No
 * assertion in this file reads handler source to decide whether a gate works.
 *
 * THE SELF-CHECK IS THE PART THAT MAKES IT DURABLE. A probe that quietly
 * shrinks is the same defect one level up, so the harness publishes the set of
 * gated actions it DISCOVERED and the set it PROBED, and the first describe
 * block below asserts they are equal — and that neither has collapsed to a
 * handful. Discovery is derived from the handlers' own declarations
 * (`MANAGE_ACTIONS` in billing, the `requireOwnerMutation` call sites in
 * notify, `MACHINE_MUTATION_ACTIONS` in `_shared/done-when.ts` for report), so
 * an action added tomorrow is probed tomorrow.
 *
 * TWO CONTROLS, BOTH OF WHICH HAVE ALREADY CAUGHT A FAKE PASS HERE:
 *   · a deliberately bad bearer must come back 401 — a fixture that refuses
 *     EVERYTHING would otherwise read as a perfect gate (the first draft of
 *     `owner-gate-probe.mjs` used the wrong token prefix and every call was a
 *     401 that LOOKED like the gate working);
 *   · a principal that is supposed to get through must NOT be refused.
 *
 * DIRECTION: nothing here widens anything. Every assertion is that some
 * principal is DENIED, or that an already-permitted one still is not.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { handlerGateProbeResults } from "./lib/handler-gate-probe.mjs";

const { denoAvailable, results } = handlerGateProbeResults();

/** `action -> "403 owner_only"` for every row that is not what it must be. */
function wrong(rows, predicate) {
  return Object.entries(rows || {})
    .filter(([, r]) => !predicate(r))
    .map(([name, r]) => `${name} -> ${r.status} ${r.reason ?? r.error ?? ""}`);
}

const is403 = (reason) => (r) => r.status === 403 && (reason ? r.reason === reason : true);

describe("the probe ran, and it probed everything it discovered", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(
      denoAvailable,
      "deno is not installed — every assertion below is NOT_MEASURED, not passing. "
      + "CI installs it via denoland/setup-deno in the supabase-unit job.",
    );
  });

  it("every gated action discovered is an action actually probed", () => {
    // A probe that silently shrinks is the same defect one level up: it would
    // keep passing while covering less and less of the surface it names.
    const counted = {
      billing: Object.keys(results.billing.member).length,
      notify: Object.keys(results.notify.member).length,
      report: Object.keys(results.report.member).length,
      verify: Object.keys(results.verify.member).length ? 1 : 0,
      answer: Object.keys(results.answer.serviceToken).length,
      "stripe-webhook": Object.keys(results["stripe-webhook"].badSignature).length,
    };
    assert.deepEqual(counted, {
      billing: results.discovered.billing_manage.length,
      notify: results.discovered.notify_gated.length,
      report: results.discovered.report_machine.length,
      verify: results.discovered.verify_gated.length,
      answer: results.discovered.answer_gated.length,
      "stripe-webhook": results.discovered.stripe_webhook_gated.length,
    }, "the harness probed fewer actions than it discovered");
  });

  it("and the discovered sets have not collapsed", () => {
    // Equality above is satisfied trivially by 0 === 0. These floors are what
    // makes it mean something.
    assert.ok(results.discovered.billing_manage.length >= 3,
      `only ${results.discovered.billing_manage.length} billing manage actions discovered`);
    assert.ok(results.discovered.notify_gated.length >= 2,
      `only ${results.discovered.notify_gated.length} notify gated actions discovered`);
    assert.ok(results.discovered.report_machine.length >= 8,
      `only ${results.discovered.report_machine.length} machine-mutation actions discovered`);
    assert.equal(results.discovered.answer_gated.length, 1);
    assert.equal(results.discovered.verify_gated.length, 1);
  });

  it("and no machine-mutation name is a gate on a door that does not exist", () => {
    assert.deepEqual(
      results.discovered.report_machine_undispatched,
      [],
      "these names are listed as machine-only but report/index.ts serves no such action — "
      + "the list and the handler have drifted",
    );
  });
});

describe("billing — a teammate may read the bill and may not move the money", () => {
  it("every manage action refuses a member's browser session with 403 owner_only", () => {
    assert.deepEqual(
      wrong(results.billing.member, is403("owner_only")),
      [],
      "an invited teammate reached create_checkout / confirm_checkout / activate_pro — "
      + "the user can start a subscription on the founder's card or flip the workspace to Pro",
    );
  });

  it("every manage action refuses a zero-scope service token", () => {
    assert.deepEqual(
      wrong(results.billing.serviceToken, is403("scope_not_granted")),
      [],
      "a machine credential carrying no scope reached the money actions",
    );
  });

  /**
   * MEASURED 2026-09-17, BEFORE THE FIX: the workspace CLI token answered
   * `create_checkout` 501 "Stripe is not configured" — PAST the owner gate
   * (`email` is the owner's for cli_token, so `owner` was true) and past
   * `requireScope("billing:manage")`, which returned ok for every cli_token.
   * The only thing between a worker's credential and a checkout session on
   * the founder's card was a missing env var. iam.ts now checks the CLI
   * token's fixed scope set, which does not carry billing:manage.
   */
  it("and the workspace CLI token — the money is not the worker's to move", () => {
    assert.deepEqual(
      wrong(results.billing.cliToken, is403("scope_not_granted")),
      [],
      "the stwin_ CLI token reached a billing manage action",
    );
  });

  /**
   * THE READ SIDE, closed 2026-09-17 after the wave-3 review. The manage
   * actions above were refused by scope, but `resolveAuth` puts the OWNER's
   * email on a cli_token principal, so `owner` was true and the machine
   * credential read the bill — the plan, the price label, the quota — through
   * billing's member gate. Deleting `auth.mode === "cli_token"` from that
   * gate's list changed NOTHING for exactly that reason; the refusal has to
   * name the mode. `morning` never calls billing at all.
   */
  it("and it cannot even read the bill — the member gate is not a second door for a machine", () => {
    assert.equal(results.billing.cliTokenRead.status.status, 403,
      `the stwin_ CLI token read billing status: ${JSON.stringify(results.billing.cliTokenRead.status)}`);
    assert.equal(results.billing.cliTokenRead.status.reason, "scope_not_granted");
    // CONTROL: the same action, asked by a member, is 200 — so the 403 above
    // is about the credential and not about a handler that refuses everyone.
    assert.equal(results.billing.allowed.status_member.status, 200,
      "billing refuses a member too — the assertion above proves nothing");
  });

  it("and a signed-in stranger naming this workspace_id is refused", () => {
    assert.deepEqual(
      wrong(results.billing.outsider, (r) => r.status === 403),
      [],
      "an account that belongs to no company reached another company's billing by naming its id",
    );
  });

  it("and another company's founder naming this workspace_id is refused", () => {
    assert.deepEqual(
      wrong(results.billing.crossWorkspace, (r) => r.status === 403),
      [],
      "a real founder of a DIFFERENT company reached this one's billing",
    );
  });

  it("CONTROL — the fixture is a working workspace, not one that refuses everyone", () => {
    assert.equal(results.billing.allowed.status_member.status, 200,
      "the member cannot even READ the bill — this is a broken fixture, not a gate");
    assert.equal(results.billing.allowed.status_owner.status, 200,
      "the OWNER is being refused too — this is a broken fixture, not a gate");
  });

  it("CONTROL — a bad bearer is 401, so the refusals above are the gate's", () => {
    assert.equal(results.billing.unauthenticated.bad_token.status, 401);
    assert.equal(results.billing.unauthenticated.no_bearer.status, 401);
    const unauthenticated = [
      ...wrong(results.billing.member, (r) => r.status !== 401),
      ...wrong(results.billing.serviceToken, (r) => r.status !== 401),
    ];
    assert.deepEqual(unauthenticated, [],
      "these principals never authenticated — the gate was not exercised at all");
  });
});

describe("notify — whose phone this company may reach is the founder's", () => {
  it("every gated action refuses a member's browser session with 403 owner_only", () => {
    assert.deepEqual(
      wrong(results.notify.member, is403("owner_only")),
      [],
      "an invited teammate can buzz the founder's phone. The gate runs BEFORE body "
      + "validation, so a 400 here means the user is already inside the handler",
    );
  });

  it("every gated action refuses a zero-scope service token", () => {
    assert.deepEqual(
      wrong(results.notify.serviceToken, is403("scope_not_granted")),
      [],
      "a machine credential carrying no scope can decide what the founder is told",
    );
  });

  it("CONTROL — config is member-wide and the owner is not refused", () => {
    assert.equal(results.notify.allowed.config_member.status, 200,
      "a member cannot read the public VAPID key — broken fixture, not a gate");
    assert.notEqual(results.notify.allowed.send_owner.status, 403,
      "the OWNER is refused their own send — broken fixture, not a gate");
  });

  it("CONTROL — a bad bearer is 401", () => {
    assert.equal(results.notify.unauthenticated.bad_token.status, 401);
    assert.equal(results.notify.unauthenticated.no_bearer.status, 401);
  });
});

describe("report — the machine claim surface refuses a browser", () => {
  it("every machine-mutation action refuses a member's browser JWT with 403", () => {
    assert.deepEqual(
      wrong(results.report.member, (r) => r.status === 403),
      [],
      "a browser session reached the machine claim surface — it can claim a lease, post "
      + "steps, close a mission, or put words in a worker's mouth",
    );
  });

  it("every machine-mutation action refuses a zero-scope service token", () => {
    assert.deepEqual(
      wrong(results.report.serviceToken, is403("scope_not_granted")),
      [],
      "a machine credential carrying no scope reached the claim surface",
    );
  });

  it("CONTROL — status is readable and the CLI token still works", () => {
    assert.equal(results.report.allowed.status_member.status, 200,
      "a member cannot read report status — broken fixture, not a gate");
    assert.equal(results.report.allowed.status_cli.status, 200);
    /* Every machine action, under the credential the worker actually holds.
     * The 2026-09-17 CLI narrowing must not have stranded one of them. */
    const stranded = Object.entries(results.report.cliToken)
      .filter(([, r]) => r.status === 401 || r.status === 403)
      .map(([action, r]) => `${action} -> ${r.status} ${r.reason ?? r.error ?? ""}`);
    assert.deepEqual(stranded, [], "a report action morning sends with the CLI token is refused");
    assert.ok(Object.keys(results.report.cliToken).length >= 8, "HARNESS: the CLI column collapsed");
    assert.notEqual(results.report.allowed.claim_cli.status, 403,
      "the workspace's own CLI token is refused a claim — broken fixture, not a gate");
  });

  it("CONTROL — a bad bearer is 401", () => {
    assert.equal(results.report.unauthenticated.bad_token.status, 401);
    assert.equal(results.report.unauthenticated.no_bearer.status, 401);
  });
});

describe("verify — a verdict is written by a machine, never by a browser", () => {
  it("a browser JWT is refused, the OWNER's included", () => {
    assert.deepEqual(
      wrong(results.verify.member, is403("jwt_forbidden_for_machine")),
      [],
      "a browser session can write a VerificationVerdict — the founder's own session "
      + "included, which is the whole point: a verdict the user typed is not a verdict",
    );
  });

  it("and a zero-scope service token is refused", () => {
    assert.deepEqual(
      wrong(results.verify.serviceToken, is403("scope_not_granted")),
      [],
      "a machine credential carrying no scope can write a verdict",
    );
  });

  it("CONTROL — the CLI token gets past the gate", () => {
    assert.notEqual(results.verify.allowed.cli.status, 403,
      "the workspace's own CLI token is refused — broken fixture, not a gate");
    assert.notEqual(results.verify.allowed.cli.status, 401);
  });

  it("CONTROL — a bad bearer is 401", () => {
    assert.equal(results.verify.unauthenticated.bad_token.status, 401);
    assert.equal(results.verify.unauthenticated.no_bearer.status, 401);
  });
});

describe("answer — the one door the founder's judgement goes through", () => {
  it("a zero-scope service token is refused before the body is even read", () => {
    // `requireScope("mission:answer")` sits above approval_id validation, so a
    // 400 here would mean the scopeless machine got past the scope check.
    assert.deepEqual(
      wrong(results.answer.serviceToken, is403("scope_not_granted")),
      [],
      "a machine credential carrying no scope reached the approval-answering door",
    );
  });

  /**
   * THE HONEST HALF, and the reason the second mutation was silent.
   *
   * `answer/index.ts:53` — `if (!allowed) return json({ error: "this approval
   * was not asked of you" }, 403)` — is the line the 2026-09-06 mutation
   * rewrote to `console.log`, and NOTHING behavioural changed, because NO
   * PRINCIPAL CAN REACH IT. Executed, not reasoned:
   *
   *   a stranger's browser JWT -> 400 "workspace required"
   *
   * `resolveAuth` resolves a JWT to a workspace only by `owner_email` or by
   * membership in `member_emails` (`_shared/workspace-lookup.ts`), and both are
   * compared lower-cased on both sides — so any session that HAS a workspace
   * necessarily satisfies `allowed`, and any session that does not is stopped
   * one line earlier by the empty `workspaceId`. The branch is unreachable
   * defence-in-depth, not a live gate.
   *
   * That is a finding, not an excuse: `answer`'s executing gate is the scope
   * check above, and the property below is the one that actually protects the
   * founder's approvals. Both are asserted on responses.
   */
  /**
   * MEASURED 2026-09-17, BEFORE THE FIX: the member got 404 "no such
   * approval" — past every gate, inside the handler, one real approval_id
   * away from answering in the founder's name. The same door answered the
   * CLI token 404 too. Decision #8: answering is the owner's; a worker reads
   * answers and never gives one.
   */
  it("a member's browser session is refused 403 owner_only before the body is read", () => {
    assert.deepEqual(
      wrong(results.answer.member, is403("owner_only")),
      [],
      "an invited teammate reached the approval-answering door — their answer would be written "
      + "answered_by: human and folded into the founder's Twin",
    );
  });

  it("the workspace CLI token is refused by name before the body is read", () => {
    assert.deepEqual(
      wrong(results.answer.cliToken, is403("cli_token_cannot_answer")),
      [],
      "the stwin_ CLI token reached the approval-answering door",
    );
  });

  it("and a stranger's browser session never answers this company's approval", () => {
    const r = results.answer.outsider.answer;
    assert.ok(r.status >= 400,
      `a signed-in stranger got ${r.status} from answer — the user must never reach a company `
      + "whose member_emails do not name them");
    assert.notEqual(r.status, 401,
      "the stranger never authenticated — this assertion measured a failed login, not the gate");
  });

  it("CONTROL — the owner gets past the gate", () => {
    for (const [who, r] of Object.entries(results.answer.allowed)) {
      assert.notEqual(r.status, 403, `${who} is refused — broken fixture, not a gate`);
      assert.notEqual(r.status, 401, `${who} never authenticated — broken fixture`);
    }
  });

  it("CONTROL — a bad bearer is 401", () => {
    assert.equal(results.answer.unauthenticated.bad_token.status, 401);
    assert.equal(results.answer.unauthenticated.no_bearer.status, 401);
  });
});

describe("stripe-webhook — the signature IS the authentication", () => {
  const sw = results["stripe-webhook"];

  it("with no signing secret, nothing is read as an event", () => {
    assert.deepEqual(
      wrong(sw.unconfigured, (r) => r.status === 503 && r.processed === false && r.verified === false),
      [],
      "an unauthenticatable plan-changing endpoint answered something other than 503",
    );
  });

  it("with a secret set, every unsigned or wrongly-signed delivery is refused", () => {
    assert.deepEqual(
      wrong(sw.badSignature, (r) => r.status >= 400 && r.processed === false && r.verified === false),
      [],
      "a delivery nobody signed was processed — missing header, wrong MAC, malformed "
      + "header and a replay outside the ±300s window must all refuse",
    );
  });

  it("and none of them moved the workspace's plan", () => {
    // The status word is not the outcome. This is read back off the row.
    assert.equal(sw.planMoved, false,
      "an unauthenticated delivery changed what this company is on");
  });
});
