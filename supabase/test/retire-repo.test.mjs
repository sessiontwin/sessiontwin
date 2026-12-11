/**
 * A registered repository can be RETIRED — the counterpart register_repo lacked.
 *
 * MEASURED 2026-08-17: a workspace held 20 active registrations, 19 of them
 * stale `smoke-live/*` rows. `resolveMachineRepo` needs a repo bound to the
 * employee OR exactly ONE active registration, so every chat instruction to an
 * unbound employee was refused `repository required`, and the machine heartbeat
 * failed every cycle with `repo_mismatch` — every machine read PAUSED in `/os`.
 * `register_repo` could create and revive; nothing could retire.
 *
 * The rules this holds the handler to:
 *   1. owner-only, under its OWN name (iam.test.mjs proves member-deny/owner-allow
 *      for every OWNER_ONLY action; here we prove the name is in the list and the
 *      handler reaches the gate before it writes);
 *   2. retire is NOT delete — the row stays so a mission citing the name still
 *      resolves something real (g0-leftovers holds the whole file to no-delete;
 *      here we prove retire uses an update to status "retired");
 *   3. a retired row stops counting for routing — the pure resolvers say so.
 *
 * Nothing here touches the network: the Edge handler is asserted on its source,
 * and the resolvers are exercised for real.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const iam = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);
const snap = await import(pathToFileURL(join(ROOT, "functions/_shared/os-snapshot.ts")).href);

const WORKSPACE_SRC = read("functions/workspace/index.ts");
const IAM_SRC = read("functions/_shared/iam.ts");

/** Comments may cite a rule; only code can break one. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}
const WORKSPACE_CODE = stripComments(WORKSPACE_SRC);

/** The `retire_repo` handler, bounded by the next action. */
const RETIRE_BLOCK = (() => {
  const at = WORKSPACE_CODE.indexOf('action === "retire_repo"');
  assert.ok(at > 0, "workspace has no retire_repo action");
  const next = WORKSPACE_CODE.indexOf('action === "list_connections"', at);
  assert.ok(next > at, "retire_repo is followed by list_connections");
  return WORKSPACE_CODE.slice(at, next);
})();

describe("retire_repo is owner-only, under its own name", () => {
  it("the action names ITSELF in OWNER_ONLY_WORKSPACE_ACTIONS", () => {
    /* `requireOwner` returns ok for any action absent from this list, so a
     * retire handler without the name is no gate at all. */
    assert.equal(iam.isOwnerOnlyAction("retire_repo"), true);
    const ownerOnly = IAM_SRC.slice(
      IAM_SRC.indexOf("OWNER_ONLY_WORKSPACE_ACTIONS = "),
      IAM_SRC.indexOf("SERVICE_TOKEN_OWNER_ACTIONS = "),
    );
    assert.match(ownerOnly, /"retire_repo"/);
  });

  it("a member is refused and the owner is not — the same door register uses", () => {
    const workspace = { owner_email: "founder@example.test" };
    const member = iam.requireOwner(
      { mode: "user_jwt", email: "member@example.test", workspace },
      "retire_repo",
      workspace,
    );
    assert.equal(member.ok, false);
    assert.equal(member.reason, "owner_only");
    assert.match(member.error, /retire_repo/);
    const owner = iam.requireOwner(
      { mode: "user_jwt", email: "Founder@Example.test", workspace },
      "retire_repo",
      workspace,
    );
    assert.equal(owner.ok, true);
  });

  it("a machine token may register work but not retire a repo", () => {
    /* Deliberately absent from SERVICE_TOKEN_OWNER_ACTIONS: a machine enqueues
     * against a repo; it does not decide to stop routing to one. */
    const denied = iam.requireOwner(
      { mode: "service_token", scopes: ["mission:enqueue"], workspace: {} },
      "retire_repo",
      {},
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, "service_action_denied");
    const serviceOnly = IAM_SRC.slice(IAM_SRC.indexOf("SERVICE_TOKEN_OWNER_ACTIONS = "));
    assert.doesNotMatch(serviceOnly.slice(0, 500), /"retire_repo"/);
  });

  it("the handler authorizes before it touches the table", () => {
    assert.match(RETIRE_BLOCK, /requireOwnerMutation\(auth, action, workspace\)/);
    const gateAt = RETIRE_BLOCK.indexOf("requireOwnerMutation");
    const writeAt = RETIRE_BLOCK.indexOf('.from("repositories").update');
    assert.ok(gateAt > 0 && writeAt > 0, "the handler never updates repositories");
    assert.ok(gateAt < writeAt, "the update happens before the caller is checked");
  });
});

describe("retire is not delete — the row stays legible", () => {
  it("the handler flips status to retired and removes nothing", () => {
    assert.match(RETIRE_BLOCK, /status: "retired"/);
    assert.doesNotMatch(RETIRE_BLOCK, /\.delete\(/, "retire must never delete the registration");
    /* Idempotent: retiring an already-retired repo is an ok, not a second write
     * or a 404 — the row is already off the active set. */
    assert.match(RETIRE_BLOCK, /already_retired: true/);
    /* Scoped to the workspace on both the read and the write — a repo id from
     * one tenant cannot retire another's row. */
    assert.match(RETIRE_BLOCK, /\.eq\("workspace_id", workspaceId\)/);
    assert.match(RETIRE_BLOCK, /\.eq\("id", existing\.id\)\.eq\("workspace_id", workspaceId\)/);
  });

  it("it can be named by id or by owner/name, and refuses to name nothing", () => {
    assert.match(RETIRE_BLOCK, /body\.repo_id/);
    assert.match(RETIRE_BLOCK, /normalizeRepoFullName\(body\.full_name \|\| body\.repo\)/);
    assert.match(RETIRE_BLOCK, /repo_id or full_name owner\/name is required/);
    assert.match(RETIRE_BLOCK, /repository not found in this workspace/);
  });
});

describe("a retired registration stops counting for routing", () => {
  const active = { full_name: "acme/app", status: "active" };
  const retired = { full_name: "acme/app", status: "retired" };
  const other = { full_name: "acme/other", status: "active" };

  it("resolveMachineRepo ignores retired rows when picking the single active repo", () => {
    /* This is the exact bug: with 19 stale ACTIVE rows resolveMachineRepo saw
     * many and returned null. Retire moves them out of the active count, and one
     * real active repo resolves again. */
    assert.equal(snap.resolveMachineRepo({ registered: [active] }), "acme/app");
    assert.equal(
      snap.resolveMachineRepo({ registered: [retired, other] }),
      "acme/other",
      "one active repo resolves once its stale sibling is retired",
    );
    assert.equal(
      snap.resolveMachineRepo({ registered: [active, other] }),
      null,
      "two active repos are still ambiguous — retire is how you get to one",
    );
    assert.equal(snap.resolveMachineRepo({ registered: [retired] }), null);
  });

  it("isRegisteredRepo treats a retired repo as not registered", () => {
    assert.equal(snap.isRegisteredRepo("acme/app", [active]), true);
    assert.equal(snap.isRegisteredRepo("acme/app", [retired]), false);
    /* And a bound repo name still wins even amid retired rows — routing is not
     * broken for an employee that names its own repo. */
    assert.equal(
      snap.resolveMachineRepo({ bodyRepo: "acme/app", registered: [retired, other] }),
      "acme/app",
    );
  });
});
