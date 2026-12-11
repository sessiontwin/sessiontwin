/**
 * A SIGNED-IN SESSION NAMES ONLY ITS OWN WORKSPACE (maintainer decision 2026-11-08).
 *
 * The OAuth connector (mcp/) now sends a signed-in user's own Supabase JWT to
 * `workspace` and `report status`. The plane, not the connector, is what keeps
 * them inside the workspaces the user is a member of:
 *
 *   · `resolveAuth` lands a user_jwt on `workspacesForEmail(email)[0]` — only a
 *     workspace the user owns or is listed in (an-invited-teammate-can-reach-the-company
 *     drives that rule);
 *   · `workspace/index.ts` refuses a body workspace_id that is not that row;
 *   · `report/index.ts` IGNORED the body's workspace_id, so a session naming
 *     another company got its own company's status back as though it were that
 *     one's. It now refuses, with `_shared/session-workspace-scope.ts`.
 *
 * The module is driven for real. The handler wiring is read from source,
 * because `report/index.ts` imports supabase-js over https and Node cannot
 * load it; running the handler needs deno and a local stack: NOT_MEASURED here.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const scope = await import(pathToFileURL(join(SUPA, "functions/_shared/session-workspace-scope.ts")).href);

describe("the rule", () => {
  it("a user session naming another workspace is refused, in their words", () => {
    const r = scope.refuseSessionOutsideItsWorkspace("user_jwt", "ws_mine", "ws_theirs");
    assert.deepEqual(r, { status: 403, error: "Not a member of that workspace.", reason: "not_a_workspace_member" });
    assert.doesNotMatch(r.error, /token|jwt|body|workspace_id/i);
  });

  it("naming their own workspace, or none, passes", () => {
    assert.equal(scope.refuseSessionOutsideItsWorkspace("user_jwt", "ws_mine", "ws_mine"), null);
    assert.equal(scope.refuseSessionOutsideItsWorkspace("user_jwt", "ws_mine", " ws_mine "), null);
    for (const none of [undefined, null, "", "   "]) {
      assert.equal(scope.refuseSessionOutsideItsWorkspace("user_jwt", "ws_mine", none), null, JSON.stringify(none));
    }
  });

  it("a session with no workspace yet that names one is refused — an empty id is never a wildcard", () => {
    for (const empty of [null, undefined, "", "null"]) {
      const r = scope.refuseSessionOutsideItsWorkspace("user_jwt", empty === "null" ? null : empty, "ws_theirs");
      assert.equal(r?.reason, "not_a_workspace_member", JSON.stringify(empty));
    }
  });

  it("machine credentials are not changed by it", () => {
    for (const mode of ["cli_token", "service_token"]) {
      assert.equal(scope.refuseSessionOutsideItsWorkspace(mode, "ws_mine", "ws_theirs"), null, mode);
    }
  });
});

describe("the report handler asks it, before any action", () => {
  const src = read("functions/report/index.ts");

  it("imports the rule", () => {
    assert.match(src, /import \{ refuseSessionOutsideItsWorkspace \} from "\.\.\/_shared\/session-workspace-scope\.ts";/);
  });

  it("calls it with the resolved workspace and the body's workspace_id, and returns its refusal", () => {
    assert.match(
      src,
      /const sessionScope = refuseSessionOutsideItsWorkspace\(auth\.mode, workspace\.id, body\.workspace_id\);\s*if \(sessionScope\) return json\(\{ error: sessionScope\.error, reason: sessionScope\.reason \}, sessionScope\.status\);/,
    );
  });

  it("after resolveAuth and before the first action is dispatched", () => {
    const authAt = src.indexOf("const auth = await resolveAuth(req);");
    const gate = src.indexOf("refuseSessionOutsideItsWorkspace(auth.mode");
    const status = src.indexOf('if (action === "status")');
    const machine = src.indexOf("if (MACHINE_MUTATION_ACTIONS.includes(action))");
    assert.ok(authAt > 0 && status > 0 && machine > 0, "HARNESS: report/index.ts no longer has the anchors this reads");
    assert.ok(gate > authAt, "the gate runs before the session is resolved");
    assert.ok(gate < status && gate < machine, "an action is dispatched before the gate");
  });
});

describe("a machine credential names only its own workspace in report too (2026-11-15)", () => {
  /* Distinguishing observable: refuseCredentialOutsideItsWorkspace("cli_token",
   * "ws_mine", "ws_theirs") — base: no such rule, report answered 200 with its
   * own company's data; now: 403 cross_workspace. The handler-level half is
   * test/two-companies-cannot-reach-each-other-through-any-other-function.test.js. */
  it("cli_token and service_token naming another workspace are refused 403 cross_workspace", () => {
    assert.equal(typeof scope.refuseCredentialOutsideItsWorkspace, "function", "no rule for machine credentials");
    for (const mode of ["cli_token", "service_token"]) {
      const r = scope.refuseCredentialOutsideItsWorkspace(mode, "ws_mine", "ws_theirs");
      assert.equal(r?.status, 403, mode);
      assert.equal(r?.reason, "cross_workspace", mode);
      assert.equal(r?.error, "workspace_id does not match token", mode);
    }
  });

  it("CONTROL: its own workspace, or none named, passes; a user session is left to the session rule", () => {
    for (const mode of ["cli_token", "service_token"]) {
      assert.equal(scope.refuseCredentialOutsideItsWorkspace(mode, "ws_mine", "ws_mine"), null);
      assert.equal(scope.refuseCredentialOutsideItsWorkspace(mode, "ws_mine", " ws_mine "), null);
      for (const none of [undefined, null, "", "  "]) {
        assert.equal(scope.refuseCredentialOutsideItsWorkspace(mode, "ws_mine", none), null, JSON.stringify(none));
      }
    }
    assert.equal(scope.refuseCredentialOutsideItsWorkspace("user_jwt", "ws_mine", "ws_theirs"), null);
  });

  it("an empty credential workspace is never a wildcard", () => {
    assert.equal(scope.refuseCredentialOutsideItsWorkspace("cli_token", "", "ws_theirs")?.status, 403);
  });

  it("report calls it right after the session rule, before any action", () => {
    const src = read("functions/report/index.ts");
    const at = src.indexOf("refuseCredentialOutsideItsWorkspace(auth.mode, workspace.id, body.workspace_id)");
    assert.ok(at > src.indexOf("refuseSessionOutsideItsWorkspace(auth.mode"), "not wired, or before the session rule");
    assert.ok(at < src.indexOf('if (action === "status")') && at < src.indexOf("if (MACHINE_MUTATION_ACTIONS.includes(action))"));
    assert.match(src, /if \(credentialScope\) \{\s*return json\(\{ error: credentialScope\.error, reason: credentialScope\.reason \}, credentialScope\.status\);/);
  });
});

describe("the workspace handler still refuses another workspace for every credential", () => {
  it("the tenant check is in place", () => {
    const src = read("functions/workspace/index.ts");
    assert.match(src, /if \(body\.workspace_id && String\(body\.workspace_id\) !== workspaceId\) \{\s*return json\(\{ error: "workspace_id does not match token" \}, 403\);/);
  });
});

describe("NOT_MEASURED", () => {
  it("a deployed report/index.ts answering 403 not_a_workspace_member to a real user JWT needs deno and a local stack, neither present here", { todo: "NOT_MEASURED until a live plane" }, () => {});
});
