/**
 * AN OWNER GATE IS CALLED UNDER ITS OWN HANDLER'S NAME.
 *
 * `an-owner-gate-not-in-its-own-list-is-not-a-gate.test.mjs` holds that every
 * name the owner gate is called under is in OWNER_ONLY_WORKSPACE_ACTIONS. It
 * cannot see a handler that calls the gate under ANOTHER handler's name: the
 * borrowed name is in the list, so the site passes, and the handler's own
 * name never has to be. `remove_member` (added 2026-10-07 by the plane lane)
 * did exactly that — `requireOwner(auth, "invite", workspace)` — and
 * `worker_pulse` called no list gate at all; neither name was in the list.
 * Both were held only by their own live-row owner checks.
 *
 * Both are owner-only by design, read from the handlers:
 *   · remove_member writes `member_emails` and revokes this owner's signup
 *     invite — who is on the payroll, `invite`'s class;
 *   · worker_pulse is a READ, but of credential prefixes and expiry dates and
 *     when each Mac was last seen; the handler itself says "members cannot
 *     read the worker pulse" — `model_lane_usage`'s class, not `skills`'.
 *
 * WHAT MAKES THIS STOP BEING A CHECK: a literal-name site this scan cannot
 * attribute to a handler (asserted below), or an exemption that grows quietly
 * (BORROWED is exact).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CODE = blankComments(readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8"));
const iam = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);

/* The ONE handler that calls the owner gate under another's name on purpose.
 * iam.ts's CLI_TOKEN_OWNER_ACTIONS comment: the Needs You mirror calls the
 * gate under `start_machine_mission`, and refusing the name would strand it.
 * Exact — a second borrower is red until someone writes its reason here. */
const BORROWED = Object.freeze({ create_approval: "start_machine_mission" });

const HEAD = /^ {2,4}if \(action === "([a-z_]+)"/gm;
const heads = [...CODE.matchAll(HEAD)].map((m) => ({ at: m.index, action: m[1] }));
const LITERAL_SITE = /require(?:OwnerMutation|Owner)\(\s*auth\s*,\s*"([a-z_]+)"/g;
const sites = [...CODE.matchAll(LITERAL_SITE)].map((m) => {
  const head = heads.filter((h) => h.at < m.index).pop();
  return { gatedAs: m[1], handler: head?.action ?? null, line: CODE.slice(0, m.index).split("\n").length };
});

describe("a handler's owner gate names that handler", () => {
  it("HARNESS — every literal-name gate site sits under a handler this scan found", () => {
    assert.ok(heads.length >= 80, `only ${heads.length} dispatch heads found`);
    for (const s of sites) assert.ok(s.handler, `index.ts:${s.line} — no handler above this gate`);
    assert.ok(sites.some((s) => s.handler === "create_approval"), "the pinned borrower is no longer seen");
  });

  it("no handler borrows another's name for its owner gate, beyond the one pinned", () => {
    const borrowed = Object.fromEntries(
      sites.filter((s) => s.gatedAs !== s.handler).map((s) => [s.handler, s.gatedAs]),
    );
    assert.deepEqual(borrowed, BORROWED,
      "a handler calls the owner gate under another handler's name — so its own name never has to be "
      + "in OWNER_ONLY_WORKSPACE_ACTIONS, and nothing says whether it should be");
  });

  it("remove_member and worker_pulse each call the gate under their own name", () => {
    for (const action of ["remove_member", "worker_pulse"]) {
      const at = CODE.indexOf(`if (action === "${action}")`);
      assert.ok(at >= 0, `${action}: handler not found`);
      const next = heads.find((h) => h.at > at);
      const body = CODE.slice(at, next ? next.at : CODE.length);
      assert.match(body, /requireOwner\(auth, action, workspace\)/, `${action} does not gate under its own name`);
    }
  });
});

describe("the gate itself refuses — executed against _shared/iam.ts", () => {
  const ws = { id: "ws-1", owner_email: "owner@example.com", member_emails: ["owner@example.com", "member@example.com"] };
  const auth = (over) => ({ mode: "user_jwt", email: "member@example.com", workspaceId: "ws-1", workspace: ws, scopes: [], ...over });

  for (const action of ["remove_member", "worker_pulse"]) {
    it(`${action}: in the owner-only list`, () => {
      assert.ok(iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes(action));
      assert.ok(!iam.SERVICE_TOKEN_OWNER_ACTIONS.includes(action), "a service token was handed it");
      assert.ok(!iam.CLI_TOKEN_OWNER_ACTIONS.includes(action), "a CLI token was handed it");
    });
    it(`${action}: a member, a service token and a CLI token are refused; the owner passes`, () => {
      const member = iam.requireOwner(auth(), action, ws);
      assert.equal(member.ok, false);
      assert.equal(member.reason, "owner_only");
      assert.equal(iam.requireOwner(auth({ mode: "service_token", scopes: iam.KNOWN_SCOPES }), action, ws).ok, false);
      assert.equal(iam.requireOwner(auth({ mode: "cli_token" }), action, ws).ok, false);
      assert.equal(iam.requireOwner(auth({ email: "owner@example.com" }), action, ws).ok, true);
    });
  }
});
