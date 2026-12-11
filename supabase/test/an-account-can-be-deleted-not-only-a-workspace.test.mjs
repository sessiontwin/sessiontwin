/**
 * AN ACCOUNT CAN BE DELETED, NOT ONLY A WORKSPACE.
 *
 * `delete_workspace` (20260917130000) leaves `auth.users` in place. This
 * suite proves the new door: `delete_account` (workspace/index.ts) and its
 * two halves in `_shared/deletion.ts` — `prepareAccountDeletion`, called
 * before anything is removed, and `finishAccountDeletion`, called after the
 * account's company (if any) is gone.
 *
 * FOUR LAYERS:
 *
 *   1. `_shared/deletion.ts` DIRECTLY, imported the way `iam.test.mjs` and
 *      `a-deleted-company-leaves-one-row-saying-so.test.mjs` import
 *      `_shared/iam.ts` — against a hand-built duck-typed `sr` client, the
 *      same shape `readStanding()` calls (`.from("workspaces").select(...)
 *      .eq(...).order(...)` for owned, `.select(...).contains(...)` for
 *      listed-elsewhere).
 *   2. `_shared/iam.ts` SOURCE WIRING — `delete_account` is owner-only and
 *      reachable by no machine principal, the same assertion
 *      `a-deleted-company-leaves-one-row-saying-so.test.mjs` makes for
 *      `delete_workspace`.
 *   3. `workspace/index.ts` SOURCE WIRING — the door is dispatched before the
 *      auto-create block, refuses every non-browser principal first, and
 *      routes a request that owns a company into the `delete_workspace` block
 *      itself rather than a copy of it.
 *   4. `workspace/index.ts` EXECUTED — the real handler loaded under node with
 *      `Deno.serve` captured and supabase-js resolved to an in-memory client,
 *      so the handler's own glue (the route into delete_workspace and the
 *      exit's `accountDeletion`) is run, and `auth.admin.deleteUser` observed.
 *
 * What this suite does NOT prove: the `founder_rulings_ruled_by_fkey`
 * behaviour on a real database — that is
 * `an-account-can-be-deleted-and-the-rulings-it-made-are-kept-on-a-real-cluster.test.mjs`,
 * because a fake `sr` cannot fire a foreign key.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { register } from "node:module";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const deletion = await import(pathToFileURL(join(ROOT, "functions/_shared/deletion.ts")).href);
const iam = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);
const { prepareAccountDeletion, finishAccountDeletion } = deletion;

/**
 * A duck-typed `sr` matching the exact chain `readStanding()` builds:
 *   .from("workspaces").select("id, name").eq("owner_email", e).order(...)
 *   .from("workspaces").select("id, owner_email").contains("member_emails", [e])
 *
 * `ownedFault` / `listedFault` inject a read error on one leg without the
 * other, which is the split `readStanding()`'s own comment says
 * `workspacesForEmail` collapses and this file refuses to collapse again. *
 * `ownedNoRows` answers the owned read with NO error and NO rows array
 * (`data: null, error: null`) — the answer `readStanding()` must treat as a
 * fault and never as "owns nothing".
 */
function fakeClient({ owned = [], listedRows = [], ownedFault = null, listedFault = null, ownedNoRows = false } = {}) {
  return {
    from(table) {
      assert.equal(table, "workspaces", `unexpected table ${table}`);
      return {
        select() {
          return {
            eq() {
              return {
                order: () => ownedFault
                  ? Promise.resolve({ data: null, error: { message: ownedFault } })
                  : Promise.resolve({ data: ownedNoRows ? null : owned, error: null }),
              };
            },
            contains: () => listedFault
              ? Promise.resolve({ data: null, error: { message: listedFault } })
              : Promise.resolve({ data: listedRows, error: null }),
          };
        },
      };
    },
  };
}

const EMAIL = "founder@example.com";

describe("prepareAccountDeletion — before anything is removed", () => {
  it("confirm_account that is not their own address — 400 confirm_mismatch, nothing read", async () => {
    let readCalled = false;
    const sr = { from: () => { readCalled = true; throw new Error("should not be called"); } };
    const r = await prepareAccountDeletion(sr, { email: EMAIL, confirmAccount: "someone-else@example.com", confirm: undefined, resolvedWorkspaceId: null });
    assert.ok("refusal" in r);
    assert.equal(r.refusal.status, 400);
    assert.equal(r.refusal.body.reason, "confirm_mismatch");
    assert.equal(readCalled, false, "a mismatched confirm_account must refuse before any read");
  });

  it("confirm_account absent — 400 confirm_mismatch, same as wrong", async () => {
    const sr = { from: () => { throw new Error("should not be called"); } };
    const r = await prepareAccountDeletion(sr, { email: EMAIL, confirmAccount: undefined, confirm: undefined, resolvedWorkspaceId: null });
    assert.equal(r.refusal.status, 400);
    assert.equal(r.refusal.body.reason, "confirm_mismatch");
  });

  it("a failed read of owned companies — 503 workspace_read_failed, account kept, nothing removed", async () => {
    const sr = fakeClient({ ownedFault: "connection reset" });
    const r = await prepareAccountDeletion(sr, { email: EMAIL, confirmAccount: EMAIL, confirm: undefined, resolvedWorkspaceId: null });
    assert.equal(r.refusal.status, 503);
    assert.equal(r.refusal.body.reason, "workspace_read_failed");
    assert.equal(r.refusal.body.account_deleted, false);
    /* Until 2026-09-29 this asserted the database's sentence WAS in the body
     * (`/connection reset/`). It must not be (F90): the log gets it. */
    assert.doesNotMatch(JSON.stringify(r.refusal.body), /connection reset/);
    assert.match(r.refusal.body.error, /could not read the companies this account owns or belongs to/);
    assert.match(r.refusal.body.do, /Nothing was removed/);
  });

  it("a failed read of the listed-elsewhere companies — also 503 workspace_read_failed", async () => {
    const sr = fakeClient({ listedFault: "timeout" });
    const r = await prepareAccountDeletion(sr, { email: EMAIL, confirmAccount: EMAIL, confirm: undefined, resolvedWorkspaceId: null });
    assert.equal(r.refusal.status, 503);
    assert.equal(r.refusal.body.reason, "workspace_read_failed");
  });

  it("owns nothing, sits on another founder's team — 403 owner_only, nothing removed", async () => {
    const sr = fakeClient({ owned: [], listedRows: [{ id: "ws-other", owner_email: "other@example.com" }] });
    const r = await prepareAccountDeletion(sr, { email: EMAIL, confirmAccount: EMAIL, confirm: undefined, resolvedWorkspaceId: null });
    assert.equal(r.refusal.status, 403);
    assert.equal(r.refusal.body.reason, "owner_only");
    assert.match(r.refusal.body.error, /owner only/);
    assert.match(r.refusal.body.do, /no door on this plane removes a teammate/);
  });

  it("owns nothing and is on no team at all — proceeds, not refused", async () => {
    const sr = fakeClient({ owned: [], listedRows: [] });
    const r = await prepareAccountDeletion(sr, { email: EMAIL, confirmAccount: EMAIL, confirm: undefined, resolvedWorkspaceId: null });
    assert.equal("refusal" in r, false);
    assert.deepEqual(r.owned, []);
  });

  it("owns one company and sent no confirm — 409 owns_workspaces, names it under next", async () => {
    const sr = fakeClient({ owned: [{ id: "ws-1", name: "Acme Robotics" }] });
    const r = await prepareAccountDeletion(sr, { email: EMAIL, confirmAccount: EMAIL, confirm: undefined, resolvedWorkspaceId: "ws-1" });
    assert.equal(r.refusal.status, 409);
    assert.equal(r.refusal.body.reason, "owns_workspaces");
    assert.equal(r.refusal.body.account_deleted, false);
    assert.equal(r.refusal.body.next.workspace_id, "ws-1");
    assert.deepEqual(r.refusal.body.workspaces, [{ workspace_id: "ws-1", name: "Acme Robotics" }]);
    assert.match(r.refusal.body.error, /this account still owns a company/);
    assert.doesNotMatch(r.refusal.body.error, /companies/, "singular company must not read as plural");
  });

  it("owns two companies and sent no confirm — 409 owns_workspaces, plural, oldest first", async () => {
    const sr = fakeClient({ owned: [{ id: "ws-1", name: "Acme Robotics" }, { id: "ws-2", name: "Beta Co" }] });
    const r = await prepareAccountDeletion(sr, { email: EMAIL, confirmAccount: EMAIL, confirm: undefined, resolvedWorkspaceId: "ws-1" });
    assert.equal(r.refusal.body.reason, "owns_workspaces");
    assert.match(r.refusal.body.error, /still owns 2 companies/);
    assert.equal(r.refusal.body.next.workspace_id, "ws-1", "the oldest (first from the order()'d read) is next");
  });

  it("owns a company, sent confirm, but the session resolved to a DIFFERENT company — 503, stale read", async () => {
    const sr = fakeClient({ owned: [{ id: "ws-1", name: "Acme Robotics" }] });
    const r = await prepareAccountDeletion(sr, { email: EMAIL, confirmAccount: EMAIL, confirm: "Acme Robotics", resolvedWorkspaceId: "ws-STALE" });
    assert.equal(r.refusal.status, 503);
    assert.equal(r.refusal.body.reason, "workspace_read_failed");
  });

  it("owns a company and sent confirm with the session resolved to the same one — proceeds", async () => {
    const sr = fakeClient({ owned: [{ id: "ws-1", name: "Acme Robotics" }] });
    const r = await prepareAccountDeletion(sr, { email: EMAIL, confirmAccount: EMAIL, confirm: "Acme Robotics", resolvedWorkspaceId: "ws-1" });
    assert.equal("refusal" in r, false);
    assert.equal(r.owned.length, 1);
    // The NAME comparison ("Acme Robotics" vs a wrong name) is
    // delete_workspace's own confirm_mismatch check, made when the routed
    // request reaches that block — not duplicated here.
  });
});

describe("finishAccountDeletion — after their company (if any) is gone", () => {
  it("the user still owns another company — 409 owns_workspaces, account KEPT, next names it", async () => {
    const sr = fakeClient({ owned: [{ id: "ws-2", name: "Beta Co" }] });
    let deleteCalled = false;
    const r = await finishAccountDeletion(sr, {
      email: EMAIL, userId: "u1", company: { workspace_id: "ws-1", name: "Acme Robotics" },
      deleteAuthUser: async () => { deleteCalled = true; return { error: null }; },
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.reason, "owns_workspaces");
    assert.equal(r.body.ok, false);
    assert.equal(r.body.account_deleted, false);
    assert.equal(r.body.next.workspace_id, "ws-2");
    assert.deepEqual(r.body.remaining, [{ workspace_id: "ws-2", name: "Beta Co" }]);
    assert.deepEqual(r.body.workspaces, [{ workspace_id: "ws-1", name: "Acme Robotics" }],
      "the company THIS call deleted must still be reported, even though the account was not");
    assert.equal(deleteCalled, false, "the Auth admin API must not be called while a company is still owned");
  });

  it("re-reading standing fails — 503 workspace_read_failed, account kept, Auth API not called", async () => {
    const sr = fakeClient({ ownedFault: "read failed" });
    let deleteCalled = false;
    const r = await finishAccountDeletion(sr, {
      email: EMAIL, userId: "u1", company: null,
      deleteAuthUser: async () => { deleteCalled = true; return { error: null }; },
    });
    assert.equal(r.status, 503);
    assert.equal(r.body.reason, "workspace_read_failed");
    assert.equal(deleteCalled, false);
  });

  it("owns nothing more, but the Auth admin API refuses — 500 account_delete_failed, account KEPT", async () => {
    const sr = fakeClient({ owned: [] });
    const r = await finishAccountDeletion(sr, {
      email: EMAIL, userId: "u1", company: { workspace_id: "ws-1", name: "Acme Robotics" },
      deleteAuthUser: async () => ({ error: { message: "storage.objects still references this user" } }),
    });
    assert.equal(r.status, 500);
    assert.equal(r.body.reason, "account_delete_failed");
    assert.equal(r.body.ok, false);
    assert.equal(r.body.account_deleted, false);
    // Was `assert.match(… /storage\.objects still references this user/)` —
    // the Auth API's own sentence in the body. The log gets it now (F90).
    assert.doesNotMatch(JSON.stringify(r.body), /storage\.objects/);
    assert.match(r.body.error, /the sign-in account could not be deleted/);
    assert.deepEqual(r.body.workspaces, [{ workspace_id: "ws-1", name: "Acme Robotics" }],
      "the company that WAS deleted must still be reported when the account delete then fails");
  });

  it("the Auth admin API THROWS rather than returning an error — still 500 account_delete_failed", async () => {
    const sr = fakeClient({ owned: [] });
    const r = await finishAccountDeletion(sr, {
      email: EMAIL, userId: "u1", company: null,
      deleteAuthUser: async () => { throw new Error("network unreachable"); },
    });
    assert.equal(r.status, 500);
    assert.equal(r.body.reason, "account_delete_failed");
    // Was `assert.match(… /network unreachable/)`; the thrown text goes to the log (F90).
    assert.doesNotMatch(JSON.stringify(r.body), /network unreachable/);
  });

  it("account_delete_failed after the company is gone, and the user is still on another team — the retry dead-end is named", async () => {
    const sr = fakeClient({ owned: [], listedRows: [{ id: "ws-other", owner_email: "other@example.com" }] });
    const r = await finishAccountDeletion(sr, {
      email: EMAIL, userId: "u1", company: { workspace_id: "ws-1", name: "Acme Robotics" },
      deleteAuthUser: async () => ({ error: { message: "refused" } }),
    });
    assert.equal(r.body.reason, "account_delete_failed");
    assert.match(r.body.do, /will be refused as a member/);
  });

  it("owns nothing, sent no company at all — 200, account_deleted true, note says it owned no company", async () => {
    const sr = fakeClient({ owned: [] });
    const r = await finishAccountDeletion(sr, {
      email: EMAIL, userId: "u1", company: null,
      deleteAuthUser: async () => ({ error: null }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.account_deleted, true);
    assert.deepEqual(r.body.workspaces, []);
    assert.match(r.body.note, /owned no company/);
    assert.equal(r.body.still_listed_on, 0);
  });

  it("deleted their last company and the account with it — note says both, kept explains workspace_deletions", async () => {
    const sr = fakeClient({ owned: [] });
    const r = await finishAccountDeletion(sr, {
      email: EMAIL, userId: "u1",
      company: { workspace_id: "ws-1", name: "Acme Robotics", orphaned: {} },
      deleteAuthUser: async () => ({ error: null }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.account_deleted, true);
    assert.match(r.body.note, /and the last company it owned/);
    assert.ok(r.body.kept.some((k) => k.includes("workspace_deletions")),
      "the response must say the deletion record of the company outlives the account");
  });

  it("kept mentions a still-orphaned receipt only when one was actually kept", async () => {
    const sr = fakeClient({ owned: [] });
    const withReceipt = await finishAccountDeletion(sr, {
      email: EMAIL, userId: "u1",
      company: { workspace_id: "ws-1", name: "Acme", orphaned: { checkout_redemptions: 1 } },
      deleteAuthUser: async () => ({ error: null }),
    });
    assert.ok(withReceipt.body.kept.some((k) => /Payment receipts/.test(k)));

    const withoutReceipt = await finishAccountDeletion(sr, {
      email: EMAIL, userId: "u1",
      company: { workspace_id: "ws-1", name: "Acme", orphaned: {} },
      deleteAuthUser: async () => ({ error: null }),
    });
    assert.ok(!withoutReceipt.body.kept.some((k) => /Payment receipts/.test(k)));
  });

  it("still listed on another founder's team after their own account is gone — kept says so, nothing edited there", async () => {
    const sr = fakeClient({ owned: [], listedRows: [{ id: "ws-other", owner_email: "other@example.com" }] });
    const r = await finishAccountDeletion(sr, {
      email: EMAIL, userId: "u1", company: null,
      deleteAuthUser: async () => ({ error: null }),
    });
    assert.equal(r.body.still_listed_on, 1);
    assert.ok(r.body.kept.some((k) => /one company.*this account did not own/.test(k)));
  });
});

describe("_shared/iam.ts — delete_account is owner-only and reachable by no machine principal", () => {
  it("delete_account is in OWNER_ONLY_WORKSPACE_ACTIONS, and in neither machine list", () => {
    assert.ok(iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes("delete_account"));
    assert.equal(iam.SERVICE_TOKEN_OWNER_ACTIONS.includes("delete_account"), false);
    assert.equal(iam.CLI_TOKEN_OWNER_ACTIONS.includes("delete_account"), false);
  });

  it("a member's JWT is refused delete_account, an owner's JWT is allowed", () => {
    const memberAuth = {
      mode: "user_jwt", email: "member@example.com",
      workspace: { id: "ws-1", owner_email: "owner@example.com", member_emails: ["owner@example.com", "member@example.com"] },
      scopes: [],
    };
    const r = iam.requireOwnerMutation(memberAuth, "delete_account");
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
    assert.equal(r.reason, "owner_only");

    const ownerAuth = { ...memberAuth, email: "owner@example.com" };
    assert.equal(iam.requireOwnerMutation(ownerAuth, "delete_account").ok, true);
  });
});

describe("functions/workspace/index.ts — the door is wired the way the door reads", () => {
  const code = blankComments(read("functions/workspace/index.ts"));

  it("delete_account is dispatched before the block that auto-creates a workspace for a bare session", () => {
    const doorAt = code.indexOf('if (action === "delete_account")');
    const autoCreateAt = code.indexOf('auth.mode === "user_jwt" && (!workspace?.id || workspace._pending_ensure)');
    assert.ok(doorAt > 0, "delete_account is not dispatched");
    assert.ok(autoCreateAt > 0, "the auto-create block was not found — this test is checking against nothing");
    assert.ok(doorAt < autoCreateAt,
      "delete_account must be dispatched BEFORE a company can be auto-created for a session that has none");
  });

  it("a non-browser credential is refused before the owner gate — 403 browser_owner_required", () => {
    const doorAt = code.indexOf('if (action === "delete_account")');
    const doorEnd = code.indexOf('auth.mode === "user_jwt" && (!workspace?.id || workspace._pending_ensure)', doorAt);
    assert.ok(doorAt > 0 && doorEnd > doorAt, "the door was not found — this test is checking against nothing");
    const body = code.slice(doorAt, doorEnd);
    const principalCheck = body.indexOf('auth.mode !== "user_jwt"');
    const gateCall = body.indexOf("requireOwnerMutation(auth, action, workspace)");
    assert.ok(principalCheck > 0, "the door does not check the principal at all");
    assert.ok(gateCall > 0, "the door does not call requireOwnerMutation");
    assert.ok(principalCheck < gateCall, "the principal is not checked before the owner gate");
    assert.match(body.slice(principalCheck, principalCheck + 300), /browser_owner_required/);
  });

  it("owning a company routes the request into the delete_workspace block, not a copy of it", () => {
    const doorAt = code.indexOf('if (action === "delete_account")');
    const doorEnd = code.indexOf('auth.mode === "user_jwt" && (!workspace?.id || workspace._pending_ensure)', doorAt);
    assert.ok(doorAt > 0 && doorEnd > doorAt, "the door was not found — this test is checking against nothing");
    const body = code.slice(doorAt, doorEnd);
    assert.match(body, /action = "delete_workspace"/, 'delete_account must reassign action to "delete_workspace" to route in');
    // `action` must be declared with `let`, or the reassignment above cannot compile.
    assert.match(code, /\blet action = String\(body\.action/);
  });

  it("the delete_workspace block's one exit hands accountDeletion and the audit result to answerDeleteWorkspace", () => {
    const at = code.indexOf('if (action === "delete_workspace")');
    const endAt = code.indexOf('if (action === "register_push")', at);
    assert.ok(at > 0 && endAt > at, "the delete_workspace block was not found — this test is checking against nothing");
    const body = code.slice(at, endAt);
    const exit = body.indexOf("answerDeleteWorkspace(sr, {");
    assert.ok(exit > 0, "the delete_workspace block does not return through answerDeleteWorkspace");
    const args = body.slice(exit, body.indexOf("});", exit));
    assert.match(args, /\baccountDeletion,/, "answerDeleteWorkspace is not handed the accountDeletion the door set");
    assert.match(args, /auditFailed: !!auditErr\b/, "answerDeleteWorkspace is not told whether the deletion record was written");
    assert.match(body.slice(exit), /return json\(done\.body, done\.status\)/, "the block does not return answerDeleteWorkspace's answer as-is");
  });

  it("the door returns what openAccountDeletion answers, or routes with its route — no decision of its own", () => {
    const doorAt = code.indexOf('if (action === "delete_account")');
    /* Ends at the auto-create block, which is code — a comment marker would
     * be blanked by blankComments() and silently never found. */
    const doorEnd = code.indexOf('auth.mode === "user_jwt" && (!workspace?.id || workspace._pending_ensure)', doorAt);
    assert.ok(doorAt > 0 && doorEnd > doorAt, "the door was not found — this test is checking against nothing");
    const body = code.slice(doorAt, doorEnd);
    assert.match(body, /await openAccountDeletion\(sr, \{/);
    assert.match(body, /if \("respond" in opened\) return json\(opened\.respond\.body, opened\.respond\.status\)/);
    assert.match(body, /accountDeletion = opened\.route;/, "the route openAccountDeletion answered is not what the door carries");
  });
});

/*
 * THE DOOR, EXECUTED. `openAccountDeletion` and `answerDeleteWorkspace` hold
 * every decision `workspace/index.ts` makes about an account; the handler only
 * returns or routes (pinned by source above, because only Deno runs it). These
 * run the two functions under node, so a mutation to the door — e.g. routing
 * with `userId ? null : { userId }` — turns this suite red, not only a grep.
 */
describe("openAccountDeletion + answerDeleteWorkspace — the door, executed", () => {
  const { openAccountDeletion, answerDeleteWorkspace } = deletion;
  const WS = { id: "ws-1", name: "Acme Robotics", owner_email: EMAIL, member_emails: [EMAIL] };
  const PLACEHOLDER = { _pending_ensure: true, owner_email: EMAIL, member_emails: [EMAIL] };
  const OWNED = [{ id: "ws-1", name: "Acme Robotics" }];
  const ownerAuth = (workspace) => ({ mode: "user_jwt", email: EMAIL, userId: "u-1", workspace, scopes: [] });
  function authSpy() {
    const calls = [];
    const f = async (id) => { calls.push(id); return { error: null }; };
    f.calls = calls;
    return f;
  }

  it("a machine credential is refused 403 browser_owner_required, before any read, and no account is deleted", async () => {
    const del = authSpy();
    const sr = { from: () => { throw new Error("a refused principal must not read"); } };
    const r = await openAccountDeletion(sr, {
      auth: { ...ownerAuth(WS), mode: "cli_token" }, workspace: WS, body: { confirm_account: EMAIL }, deleteAuthUser: del,
    });
    assert.equal(r.respond.status, 403);
    assert.equal(r.respond.body.reason, "browser_owner_required");
    assert.equal(del.calls.length, 0);
  });

  it("a member of another founder's company is refused 403 owner_only by the gate itself, before any read, and no account is deleted", async () => {
    const del = authSpy();
    const ws = { id: "ws-9", owner_email: "owner@example.com", member_emails: ["owner@example.com", EMAIL] };
    /* The read throws: prepareAccountDeletion would also refuse a member
     * (owner_only, from the rows), so only a gate that refuses BEFORE any
     * read keeps this test green — removing the gate turns it red. */
    const sr = { from: () => { throw new Error("the owner gate must refuse a member before any read"); } };
    const r = await openAccountDeletion(sr, {
      auth: ownerAuth(ws), workspace: ws, body: { confirm_account: EMAIL }, deleteAuthUser: del,
    });
    assert.equal(r.respond.status, 403);
    assert.equal(r.respond.body.reason, "owner_only");
    assert.equal(del.calls.length, 0);
  });

  it("a session that names no account id — 401, nothing deleted", async () => {
    const del = authSpy();
    const r = await openAccountDeletion(fakeClient(), {
      auth: { ...ownerAuth(PLACEHOLDER), userId: "" }, workspace: PLACEHOLDER, body: { confirm_account: EMAIL }, deleteAuthUser: del,
    });
    assert.equal(r.respond.status, 401);
    assert.equal(del.calls.length, 0);
  });

  it("an owner who typed both back is ROUTED into delete_workspace carrying their own userId, and nothing is deleted yet", async () => {
    const del = authSpy();
    const r = await openAccountDeletion(fakeClient({ owned: OWNED }), {
      auth: ownerAuth(WS), workspace: WS, body: { confirm_account: EMAIL, confirm: "Acme Robotics" }, deleteAuthUser: del,
    });
    assert.equal("respond" in r, false, "an owner with confirm must be routed, not answered");
    assert.deepEqual(r.route, { userId: "u-1" });
    assert.equal(del.calls.length, 0, "the account must not be deleted before their company is");

    const done = await answerDeleteWorkspace(fakeClient(), {
      accountDeletion: r.route, email: EMAIL, company: { deleted: true, name: "Acme Robotics" }, auditFailed: false, deleteAuthUser: del,
    });
    assert.equal(done.status, 200);
    assert.equal(done.body.account_deleted, true);
    assert.deepEqual(del.calls, ["u-1"]);
  });

  it("owns nothing, placeholder session — the account is deleted at once, no route", async () => {
    const del = authSpy();
    const r = await openAccountDeletion(fakeClient(), {
      auth: ownerAuth(PLACEHOLDER), workspace: PLACEHOLDER, body: { confirm_account: EMAIL }, deleteAuthUser: del,
    });
    assert.equal(r.respond.status, 200);
    assert.equal(r.respond.body.account_deleted, true);
    assert.deepEqual(del.calls, ["u-1"]);
  });

  it("a placeholder (null) session while the user owns a company — 503, not routed into the auto-create block", async () => {
    const del = authSpy();
    const r = await openAccountDeletion(fakeClient({ owned: OWNED }), {
      auth: ownerAuth(PLACEHOLDER), workspace: PLACEHOLDER, body: { confirm_account: EMAIL, confirm: "Acme Robotics" }, deleteAuthUser: del,
    });
    assert.equal(r.respond.status, 503);
    assert.equal(r.respond.body.reason, "workspace_read_failed");
    assert.equal(del.calls.length, 0);
  });

  it("the session resolved to a company but the read found none owned — 503, account kept", async () => {
    const r = await prepareAccountDeletion(fakeClient(), { email: EMAIL, confirmAccount: EMAIL, confirm: undefined, resolvedWorkspaceId: "ws-1" });
    assert.equal(r.refusal.status, 503);
    assert.equal(r.refusal.body.reason, "workspace_read_failed");
  });

  it("a read with no error and no rows is a fault, before and after — the account is kept both times", async () => {
    const del = authSpy();
    const r = await openAccountDeletion(fakeClient({ ownedNoRows: true }), {
      auth: ownerAuth(PLACEHOLDER), workspace: PLACEHOLDER, body: { confirm_account: EMAIL }, deleteAuthUser: del,
    });
    assert.equal(r.respond.status, 503);
    const f = await finishAccountDeletion(fakeClient({ ownedNoRows: true }), {
      email: EMAIL, userId: "u-1", company: { deleted: true }, deleteAuthUser: del,
    });
    assert.equal(f.status, 503);
    assert.equal(f.body.account_deleted, false);
    assert.equal(del.calls.length, 0);
  });

  it("plain delete_workspace (no accountDeletion) returns the company body as-is — 200, or 500 when the record failed — and deletes no account", async () => {
    const del = authSpy();
    const ok = await answerDeleteWorkspace(fakeClient(), {
      accountDeletion: null, email: EMAIL, company: { deleted: true, x: 1 }, auditFailed: false, deleteAuthUser: del,
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { deleted: true, x: 1 });
    const bad = await answerDeleteWorkspace(fakeClient(), {
      accountDeletion: null, email: EMAIL, company: { deleted: true, x: 1 }, auditFailed: true, deleteAuthUser: del,
    });
    assert.equal(bad.status, 500);
    assert.deepEqual(bad.body, { deleted: true, x: 1 });
    assert.equal(del.calls.length, 0);
  });

  it("an audit write failure on the account route — 500, account_deleted false, Auth API never called", async () => {
    const del = authSpy();
    const r = await answerDeleteWorkspace(fakeClient(), {
      accountDeletion: { userId: "u-1" }, email: EMAIL, company: { deleted: true }, auditFailed: true, deleteAuthUser: del,
    });
    assert.equal(r.status, 500);
    assert.equal(r.body.account_deleted, false);
    assert.equal(r.body.deleted, true, "the company body is still returned alongside the refusal");
    assert.equal(del.calls.length, 0);
  });
});

/*
 * THE HANDLER, EXECUTED. Everything above stops at the edge of
 * `workspace/index.ts`, and that edge is exactly where the refuted edit lives:
 * the handler sets `accountDeletion = opened.route` and passes it to the
 * delete_workspace block's one exit. A line such as
 * `action = "delete_workspace"; accountDeletion = null;` kept every source
 * assertion above green while an owner lost their company, got back 200
 * `deleted: true`, and kept their `auth.users` row.
 *
 * So this block loads the REAL handler under node. Node strips the types;
 * `Deno.serve` is replaced by a stand-in that captures the handler, and the
 * one remote import on this path (`https://esm.sh/@supabase/supabase-js`) is
 * resolved to a `createClient` that returns an in-memory client. The fact under
 * test is the one that differs between a healthy and a broken run: whether
 * `sr.auth.admin.deleteUser(<their id>)` is called, and only after their company's
 * row has been deleted.
 *
 * What this does NOT prove: Postgres. The client below answers the handler's
 * query chains from arrays. Cascades, RLS and the founder_rulings foreign key
 * belong to the real-cluster suite, and Deno's own runtime to the plane probes.
 */
const HANDLER_ENV = { SUPABASE_URL: "http://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "service-role-test" };
let capturedHandler = null;
/* Stays installed: the handler reads `Deno.env` per request (serviceClient). Each
 * test file runs in its own node process, so no other suite sees it. */
globalThis.Deno = { serve: (h) => { capturedHandler = h; }, env: { get: (k) => HANDLER_ENV[k] } };
const plane = { db: {}, objects: {}, events: [], authUser: null, deleteUserError: null };
globalThis.__accountDeletionTestCreateClient = () => memoryClient();
register(
  "data:text/javascript," + encodeURIComponent(
    "export async function resolve(s, c, n) {"
    + " if (s.startsWith('https://esm.sh/@supabase/supabase-js')) return { shortCircuit: true, url:"
    + " 'data:text/javascript,export function createClient(){return globalThis.__accountDeletionTestCreateClient()}' };"
    + " return n(s, c); }",
  ),
);
await import(pathToFileURL(join(ROOT, "functions/workspace/index.ts")).href);
const { hashCliToken } = await import(pathToFileURL(join(ROOT, "functions/_shared/cli-token.ts")).href);

/** Answers every `.from(t)...` chain the handler builds, from `plane.db[t]`. */
function memoryClient() {
  const from = (table) => {
    const st = { op: "select", filters: [], single: false, head: false, count: false };
    const matching = () => (plane.db[table] || []).filter((r) => st.filters.every((f) => f(r)));
    const b = {
      select(_cols, o) { st.head = !!o?.head; st.count = !!o?.count; return b; },
      eq(k, v) { st.filters.push((r) => r[k] === v); return b; },
      neq(k, v) { st.filters.push((r) => r[k] !== v); return b; },
      in(k, v) { st.filters.push((r) => v.includes(r[k])); return b; },
      contains(k, v) { st.filters.push((r) => v.every((x) => (r[k] || []).includes(x))); return b; },
      is: () => b, gt: () => b, gte: () => b, lt: () => b, lte: () => b, not: () => b, or: () => b,
      ilike: () => b, order: () => b, limit: () => b, range: () => b,
      insert(v) { st.op = "insert"; st.val = v; return b; },
      upsert(v) { st.op = "insert"; st.val = v; return b; },
      update(v) { st.op = "update"; st.val = v; return b; },
      delete() { st.op = "delete"; return b; },
      maybeSingle() { st.single = true; return b; },
      single() { st.single = true; return b; },
      then(ok, bad) {
        let rows;
        if (st.op === "delete") {
          rows = matching();
          plane.db[table] = (plane.db[table] || []).filter((r) => !rows.includes(r));
          plane.events.push(`delete ${table} ${rows.map((r) => r.id).join(",")}`);
        } else if (st.op === "insert") {
          const row = { id: `${table}-${plane.events.length}`, deleted_at: "2026-09-24T00:00:00Z", ...st.val };
          (plane.db[table] ||= []).push(row);
          plane.events.push(`insert ${table}`);
          rows = [row];
        } else {
          rows = matching();
        }
        const data = st.single ? (rows[0] ?? null) : st.head ? null : rows;
        return Promise.resolve({ data, error: null, count: st.count ? rows.length : null }).then(ok, bad);
      },
    };
    return b;
  };
  /* Storage: `delete_workspace` empties the company's buckets before any row
   * (_shared/company-storage.ts). `plane.objects` is bucket -> [key]; flat
   * keys only, which is the shape `storagePath()` mints. */
  const storage = {
    from: (bucket) => ({
      list: async (folder) => ({
        data: (plane.objects[bucket] || []).filter((k) => k.startsWith(folder))
          .map((k) => ({ name: k.slice(folder.length), id: `obj-${k}` })),
        error: null,
      }),
      remove: async (keys) => {
        plane.objects[bucket] = (plane.objects[bucket] || []).filter((k) => !keys.includes(k));
        plane.events.push(`remove ${bucket} ${keys.join(",")}`);
        return { data: keys.map((name) => ({ name })), error: null };
      },
    }),
  };
  return {
    from,
    storage,
    rpc: async () => ({ data: null, error: null }),
    auth: {
      getUser: async () => plane.authUser
        ? { data: { user: plane.authUser }, error: null }
        : { data: { user: null }, error: { message: "bad jwt" } },
      admin: {
        deleteUser: async (id) => {
          plane.events.push(`deleteUser ${id}`);
          return { data: null, error: plane.deleteUserError };
        },
      },
    },
  };
}

describe("workspace/index.ts — the real handler, executed under node", () => {
  const THEM = "them@acme.test";
  const company = () => ({
    id: "ws-user", name: "Acme Robotics", owner_email: THEM, member_emails: [THEM],
    created_at: "2026-01-01T00:00:00Z", plan: "pro", acl_epoch: 0,
  });
  function reset({ owns = true } = {}) {
    plane.db = { workspaces: owns ? [company()] : [] };
    plane.objects = { "social-media": owns ? ["ws-user/m1.jpg", "ws-user2/m2.jpg"] : [] };
    plane.events = [];
    plane.authUser = { id: "user-them", email: THEM, email_confirmed_at: "2025-01-01T00:00:00.000Z" };
    plane.deleteUserError = null;
  }
  async function post(body, bearer = "browser-session-jwt") {
    assert.equal(typeof capturedHandler, "function", "workspace/index.ts did not hand Deno.serve a handler");
    const res = await capturedHandler(new Request("http://edge.test/functions/v1/workspace", {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() };
  }
  const authDeletes = () => plane.events.filter((e) => e.startsWith("deleteUser "));

  it("an owner who types both back loses their company AND their sign-in account — deleteUser(their id), after the company row", async () => {
    reset();
    const r = await post({ action: "delete_account", confirm_account: THEM, confirm: "Acme Robotics" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.account_deleted, true);
    assert.deepEqual(authDeletes(), ["deleteUser user-them"], "the Auth admin delete was not called with their id");
    const companyGone = plane.events.indexOf("delete workspaces ws-user");
    assert.ok(companyGone >= 0, "their company row was not deleted");
    assert.ok(companyGone < plane.events.indexOf("deleteUser user-them"), "the account went before the company");
    assert.ok(plane.events.includes("insert workspace_deletions"), "the company's deletion record was not written");
    assert.equal(r.body.workspaces?.[0]?.deleted, true, "the company body is carried under workspaces");
  });

  it("their uploaded files go too, BEFORE their company row — and a company whose id shares their prefix keeps its own", async () => {
    reset();
    const r = await post({ action: "delete_account", confirm_account: THEM, confirm: "Acme Robotics" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(plane.objects["social-media"], ["ws-user2/m2.jpg"]);
    const filesGone = plane.events.indexOf("remove social-media ws-user/m1.jpg");
    assert.ok(filesGone >= 0, "their file was not removed through the Storage API");
    assert.ok(filesGone < plane.events.indexOf("delete workspaces ws-user"), "the rows went before the files");
    assert.deepEqual(r.body.workspaces?.[0]?.files_removed, { "social-media": 1 });
  });

  it("an owner of no company is deleted at the door — deleteUser(their id), no company minted on the way", async () => {
    reset({ owns: false });
    const r = await post({ action: "delete_account", confirm_account: THEM });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.account_deleted, true);
    assert.deepEqual(authDeletes(), ["deleteUser user-them"]);
    assert.equal((plane.db.workspaces || []).length, 0, "an empty company was created for an account being deleted");
  });

  it("plain delete_workspace deletes the company and never the account", async () => {
    reset();
    const r = await post({ action: "delete_workspace", confirm: "Acme Robotics" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.deleted, true);
    assert.equal(r.body.account_deleted, undefined);
    assert.deepEqual(authDeletes(), []);
  });

  it("delete_account without the company name typed back — 409 owns_workspaces, nothing deleted", async () => {
    reset();
    const r = await post({ action: "delete_account", confirm_account: THEM });
    assert.equal(r.status, 409);
    assert.equal(r.body.reason, "owns_workspaces");
    assert.deepEqual(plane.events, []);
    assert.equal(plane.db.workspaces.length, 1);
  });

  it("the Auth admin API refuses after the company is gone — 500 account_delete_failed, never a 200", async () => {
    reset();
    plane.deleteUserError = { message: "auth admin unavailable" };
    const r = await post({ action: "delete_account", confirm_account: THEM, confirm: "Acme Robotics" });
    assert.equal(r.status, 500);
    assert.equal(r.body.account_deleted, false);
    assert.equal(r.body.reason, "account_delete_failed");
  });

  it("a CLI token cannot delete the person it works for — 403 browser_owner_required, nothing deleted", async () => {
    reset();
    const token = "stwin_account_deletion_test_token";
    plane.db.workspaces[0].cli_token_hash = await hashCliToken(token);
    const r = await post({ action: "delete_account", confirm_account: THEM, confirm: "Acme Robotics" }, token);
    assert.equal(r.status, 403);
    assert.equal(r.body.reason, "browser_owner_required");
    assert.deepEqual(plane.events, []);
  });
});
