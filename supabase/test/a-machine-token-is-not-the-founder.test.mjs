/**
 * A MACHINE TOKEN IS NOT THE FOUNDER.
 *
 * THE LAW WAS GREEN ON THE PLANE THE PRODUCT LEFT. `test/iam-legacy-compat.
 * test.js` pins what a workspace CLI token may do — and imports it from
 * `base44/shared/access.js`. `grep -rn base44/shared/access supabase/functions/`
 * returns one comment. The plane that serves traffic decided the same
 * question in `_shared/iam.ts`, and until 2026-09-17 decided it the other way:
 *
 *     if (auth.mode === "cli_token") return { ok: true };   // requireOwner
 *     if (auth.mode === "cli_token") return { ok: true };   // requireScope
 *
 * Executed against the real handlers before the fix (handler-gate-probe.mjs):
 * a `stwin_` token got 200 from `{action:"invite"}` and added a human member
 * `revoke_cli_token` cannot cut; the same token reached billing's
 * `create_checkout` past the owner gate. A worker's credential could change
 * who is in the company and what it pays for. docs/open/DECISIONS-2026-09-06.md
 * #7 decided it, and this file is the law on the module that is deployed.
 *
 * WHAT IS ASSERTED, AND ON WHAT. Every assertion here executes `_shared/iam.ts`
 * (`the-owner-gate-refuses-and-not-only-appears.test.mjs` and
 * `a-gate-that-was-never-executed-is-a-string.test.mjs` carry the same facts
 * through the real handlers). It asserts the PROPERTY over the whole owner-only
 * list rather than a handful of names, so an action added tomorrow is covered
 * tomorrow; it pins the CLI token's fixed scope set against the vocabulary and
 * against the base44 law (a subset — a narrowing, never a widening); and it
 * pins the morning call inventory that produced the set, so the gate a worker
 * actually hits is proved to admit it.
 *
 * DIRECTION: everything here DENIES a principal or holds an existing grant.
 * Nothing is widened.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");

const iam = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);
const {
  KNOWN_SCOPES,
  OWNER_ONLY_WORKSPACE_ACTIONS,
  SERVICE_TOKEN_OWNER_ACTIONS,
  CLI_TOKEN_OWNER_ACTIONS,
  CLI_TOKEN_SCOPES,
  requireOwner,
  requireOwnerMutation,
  requireScope,
  requireMachineCredential,
} = iam;

const legacy = await import(pathToFileURL(join(REPO, "base44/shared/access.js")).href);

const WS = {
  id: "ws-1",
  owner_email: "owner@example.com",
  member_emails: ["owner@example.com", "member@example.com"],
};

/** The principal `resolveAuth` builds for a `stwin_` bearer: owner's email, no scopes. */
const cli = (extra = {}) => ({ mode: "cli_token", email: "owner@example.com", workspace: WS, ...extra });

describe("the fixed sets are well-formed", () => {
  it("every CLI scope is a word in the vocabulary", () => {
    for (const s of CLI_TOKEN_SCOPES) assert.ok(KNOWN_SCOPES.includes(s), `${s} is not in KNOWN_SCOPES`);
  });

  it("the CLI token carries neither money nor publishing nor customer cases", () => {
    for (const s of ["billing:manage", "integration:use", "case:read", "case:reply", "case:spawn_mission"]) {
      assert.equal(CLI_TOKEN_SCOPES.includes(s), false, `${s} must not be a CLI scope`);
    }
  });

  it("is a subset of the base44 law's LEGACY_CLI_TOKEN_SCOPES — narrowed, never widened", () => {
    const widened = [...CLI_TOKEN_SCOPES].filter((s) => !legacy.LEGACY_CLI_TOKEN_SCOPES.includes(s));
    assert.deepEqual(widened, [], "the live plane grants a CLI scope the legacy law never did");
  });

  it("a CLI token is never wider than a scoped service token on owner-only doors", () => {
    const wider = [...CLI_TOKEN_OWNER_ACTIONS].filter((a) => !SERVICE_TOKEN_OWNER_ACTIONS.includes(a));
    assert.deepEqual(wider, [], "CLI_TOKEN_OWNER_ACTIONS reaches past SERVICE_TOKEN_OWNER_ACTIONS");
    for (const a of CLI_TOKEN_OWNER_ACTIONS) {
      assert.ok(OWNER_ONLY_WORKSPACE_ACTIONS.includes(a), `${a} is in the CLI set but is not owner-only at all`);
    }
  });

  it("both sets are frozen", () => {
    assert.ok(Object.isFrozen(CLI_TOKEN_SCOPES));
    assert.ok(Object.isFrozen(CLI_TOKEN_OWNER_ACTIONS));
  });
});

describe("THE PROPERTY — every owner-only action outside the CLI set refuses a CLI token", () => {
  const refused = [...OWNER_ONLY_WORKSPACE_ACTIONS].filter((a) => !CLI_TOKEN_OWNER_ACTIONS.includes(a));

  it("HARNESS — the list is large enough for this to mean something", () => {
    assert.ok(refused.length >= 40, `only ${refused.length} owner-only actions outside the CLI set`);
    for (const a of ["invite", "hire_agent", "create_device_pair", "revoke_cli_token", "delete_workspace",
      "skill_create", "employee_create", "register_repo", "founder_instruct", "social_post_create"]) {
      assert.ok(refused.includes(a), `${a} must be among the refused — it is either missing from the owner-only list or wrongly in the CLI set`);
    }
  });

  it("requireOwner: 403 owner_only, and the error names the mode", () => {
    const wrong = refused
      .map((a) => [a, requireOwner(cli(), a, WS)])
      .filter(([, r]) => r.ok || r.status !== 403 || r.reason !== "owner_only" || !/cli_token/.test(r.error))
      .map(([a, r]) => `${a} -> ${JSON.stringify(r)}`);
    assert.deepEqual(wrong, [], "a CLI token got past requireOwner on an owner-only action");
  });

  it("requireOwnerMutation: the same 403, before any scope is consulted", () => {
    const wrong = refused
      .map((a) => [a, requireOwnerMutation(cli(), a, WS)])
      .filter(([, r]) => r.ok || r.reason !== "owner_only")
      .map(([a, r]) => `${a} -> ${JSON.stringify(r)}`);
    assert.deepEqual(wrong, []);
  });

  it("and a doctored principal carrying every scope is refused exactly the same", () => {
    const loaded = cli({ scopes: [...KNOWN_SCOPES] });
    for (const a of refused) assert.equal(requireOwnerMutation(loaded, a, WS).ok, false, a);
  });

  it("owner_email on the principal is NOT the founder being here — same refusal", () => {
    // resolveAuth sets `email` to the owner's address for cli_token. The gate
    // must decide on mode, never on that address.
    assert.equal(requireOwner(cli({ email: WS.owner_email }), "invite", WS).ok, false);
  });
});

describe("the CLI token's scopes fail closed and are not a field on the principal", () => {
  it("every fixed scope is granted", () => {
    for (const s of CLI_TOKEN_SCOPES) assert.equal(requireScope(cli(), s).ok, true, s);
  });

  it("every vocabulary word outside the set is refused with scope_not_granted", () => {
    const outside = [...KNOWN_SCOPES].filter((s) => !CLI_TOKEN_SCOPES.includes(s));
    assert.ok(outside.length >= 4, "HARNESS: nothing outside the CLI set to refuse");
    for (const s of outside) {
      const r = requireScope(cli(), s);
      assert.equal(r.ok, false, s);
      assert.equal(r.reason, "scope_not_granted", s);
    }
  });

  it("`auth.scopes` is ignored for cli_token — a scope smuggled onto the object grants nothing", () => {
    assert.equal(requireScope(cli({ scopes: ["billing:manage"] }), "billing:manage").ok, false);
    // And its absence takes nothing away: the fixed set stands.
    assert.equal(requireScope(cli({ scopes: [] }), "mission:claim_lease").ok, true);
  });

  it("an unknown string is refused, not interpreted", () => {
    assert.equal(requireScope(cli(), "mission:claim_lease ").ok, false);
    assert.equal(requireScope(cli(), "").ok, false);
  });
});

/**
 * THE INVENTORY THAT PRODUCED THE SET, pinned. Each row is a POST `morning`
 * makes with the linked `stwin_` token (file:function), the door it hits, and
 * the iam.ts gate that door runs. If a row here stops passing, a worker in the
 * field stops working — and if a row is missing here, its power is not on
 * record. The base44 law kept the equivalent table in a comment; this one
 * executes.
 */
const MORNING_CALLS = [
  { fn: "report", action: "status", via: "cloud.js:probeCloud, refreshCloudPlan", gate: (a) => requireScope(a, "workspace:read") },
  { fn: "report", action: "pending", via: "cloud.js:cloudPending", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:enqueue")) },
  { fn: "report", action: "start", via: "cloud.js:cloudStart", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:enqueue")) },
  { fn: "report", action: "claim", via: "cloud.js:cloudClaim", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:claim_lease")) },
  { fn: "report", action: "steps", via: "cloud.js:cloudSteps", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:claim_lease")) },
  { fn: "report", action: "close", via: "cloud.js:cloudClose", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:claim_lease")) },
  { fn: "report", action: "release", via: "cloud.js:cloudRelease", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:claim_lease"), requireScope(a, "mission:abort_lease")) },
  { fn: "report", action: "learnings", via: "cloud.js:cloudLearnings", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:answer")) },
  { fn: "report", action: "skills_carried", via: "cloud.js:cloudSkillCarriage", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:claim_lease")) },
  { fn: "report", action: "scan_result", via: "cloud.js:cloudScanResult", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:claim_lease")) },
  { fn: "verify", action: "(verify)", via: "cloud.js:cloudVerify", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:answer")) },
  { fn: "workspace", action: "os", via: "watch.js:driveManagementTick", gate: (a) => iam.requireReadScope(a, "os") },
  { fn: "workspace", action: "advance", via: "watch.js:machineAdvanceRequest", gate: (a) => requireOwnerMutation(a, "advance", WS) },
  { fn: "workspace", action: "create_approval", via: "decision-bridge.js:approvalRequestFor", gate: (a) => requireOwnerMutation(a, "start_machine_mission", WS) },
  { fn: "workspace", action: "list_approvals", via: "decision-bridge.js:readAnswers", gate: (a) => both(requireMachineCredential(a), requireScope(a, "workspace:read")) },
  { fn: "workspace", action: "settle_approval", via: "decision-bridge.js:settleClosedApprovals", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:answer")) },
  { fn: "workspace", action: "objectives_to_plan", via: "plan-tick.js:planTick", gate: (a) => both(requireMachineCredential(a), requireScope(a, "workspace:read")) },
  { fn: "workspace", action: "propose_plan", via: "plan-tick.js:planTick", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:enqueue")) },
  { fn: "workspace", action: "sales_draft_work", via: "sales-draft-tick.js:salesDraftTick", gate: (a) => both(requireMachineCredential(a), requireScope(a, "workspace:read"), requireScope(a, "mission:enqueue")) },
  { fn: "workspace", action: "sales_draft_submit", via: "sales-draft-tick.js:salesDraftTick", gate: (a) => both(requireMachineCredential(a), requireScope(a, "mission:enqueue")) },
];

function both(...results) {
  return results.find((r) => !r.ok) || { ok: true };
}

describe("every door morning opens with the linked token is still open to it", () => {
  for (const row of MORNING_CALLS) {
    it(`${row.fn} ${row.action} (${row.via})`, () => {
      const r = row.gate(cli());
      assert.equal(r.ok, true, `${row.fn} ${row.action}: ${JSON.stringify(r)}`);
    });
  }

  it("and the one door morning never opens with it — answer — is refused by its handler, by mode", async () => {
    // By principal, not by scope: `mission:answer` stays on the CLI set for
    // verify and report `learnings`. a-teammate-does-not-decide-for-the-founder
    // executes the refusal; this pins that the handler decides on the mode.
    const src = await import("node:fs").then((fs) => fs.readFileSync(join(ROOT, "functions/answer/index.ts"), "utf8"));
    assert.match(src, /auth\.mode === "cli_token"/, "answer/index.ts no longer decides on cli_token mode at all");
    assert.match(src, /cli_token_cannot_answer/);
  });
});

/**
 * THE SECOND HOLDER OF THIS TOKEN.
 *
 * Found by an independent review of the wave-3 integration, 2026-09-17. The
 * inventory that derived `CLI_TOKEN_SCOPES` and `CLI_TOKEN_OWNER_ACTIONS` read
 * `morning/` and concluded "every capability the worker needs is listed". The
 * MCP server holds the same `stwin_` token — `SessionTwinClient.workspace()`
 * routes every non-base44 base through `invokeCli`, Bearer CLI token — and it
 * shipped three tools calling actions that are NOT in the granted set. Nothing
 * was insecure: the plane refused them with 403. What was wrong is that the
 * tools advertised the capability and discovered the refusal on the wire.
 *
 * The decision was to keep the boundary and refuse locally, not to widen the
 * grant: `founder_instruct` is the founder speaking to their company, and what
 * the company may work on (`register_repo`) is the owner's. Both now refuse in
 * `mcp/src/client.js` with a reason and a way to do it by hand.
 *
 * This holds the two copies together. The MCP server ships as its own package
 * and cannot import a Deno module from the plane, so the list is mirrored —
 * and a mirror nobody compares is how the first drift happened.
 */
describe("the MCP server's copy of what the CLI token may not do", () => {
  const CLIENT_SRC = readFileSync(join(ROOT, "..", "mcp", "src", "client.js"), "utf8");
  const TOOLS_SRC = readFileSync(join(ROOT, "..", "mcp", "src", "tools.js"), "utf8");

  /** The actions the MCP client refuses for a machine credential. */
  const refusedInMcp = [...CLIENT_SRC.matchAll(/^\s{4}(\w+):\s*$/gm)].map((m) => m[1]);

  it("every action it refuses really is one the plane refuses too", () => {
    assert.ok(refusedInMcp.length > 0, "the refusal map was not parsed — this test is grading nothing");
    for (const action of refusedInMcp) {
      assert.ok(iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes(action),
        `mcp refuses ${action}, which is not owner-only on the plane — the mirror invented a refusal`);
      assert.equal(iam.CLI_TOKEN_OWNER_ACTIONS.includes(action), false,
        `mcp refuses ${action}, which the plane GRANTS to the CLI token — the mirror is stricter than the law`);
    }
  });

  it("and every owner-only action its tools send is either granted or refused — never sent to collect a 403", () => {
    /* The actions this server actually sends, read from the tool layer rather
     * than listed here: `api.workspace("<action>"` is the one call shape. */
    const sent = [...TOOLS_SRC.matchAll(/\.workspace\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
    assert.ok(sent.length >= 5, `only ${sent.length} workspace actions parsed out of tools.js — the scan is not reading the calls`);
    const unhandled = [...new Set(sent)].filter((a) =>
      iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes(a)
      && !iam.CLI_TOKEN_OWNER_ACTIONS.includes(a)
      && !refusedInMcp.includes(a));
    assert.deepEqual(unhandled, [],
      "these tools send an owner-only action the CLI token is not granted, and do not refuse it locally — "
      + "each one advertises a capability the plane answers with 403");
  });

  it("the three tool descriptions say what they cannot do, with the reason the client throws", () => {
    for (const [tool, reason] of [
      ["sessiontwin_founder_instruct", "cli_token_not_owner"],
      ["sessiontwin_register_repo", "cli_token_not_owner"],
      ["sessiontwin_answer_approval", "cli_token_cannot_answer"],
    ]) {
      const at = TOOLS_SRC.indexOf(`"${tool}"`);
      assert.ok(at > 0, `${tool} is not registered`);
      const block = TOOLS_SRC.slice(at, at + 1200);
      assert.match(block, new RegExp(reason),
        `${tool}'s description does not name the reason a caller will get`);
      assert.match(block, /NOT available to a machine credential/,
        `${tool} still advertises a capability the plane refuses`);
    }
  });
});
