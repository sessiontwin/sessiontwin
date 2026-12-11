import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("Stream entity RLS is append-only with owner-scoped access", () => {
  const stream = JSON.parse(readFileSync(join(ROOT, "base44/entities/Stream.json"), "utf8"));

  assert.equal(stream.rls.update, false, "Stream is append-only after create");
  // Was: create is owner-bound ($or owner_email == user, or admin). Inverted on
  // purpose — owner-binding was the whole hole. It pins who the row claims to
  // belong to and nothing else, so a signed-in user could still author a Stream
  // carrying another tenant's fleet_id, workspace_id and workspace_member_emails
  // (the very column `rls.read` trusts) and have it surface in that tenant's
  // fleet view. The rule language has no join to Workspace, so it cannot be
  // fixed by tightening; Streams are written by the fleet runtime under the
  // service role, which bypasses RLS, so closing create costs nothing.
  assert.equal(stream.rls.create, false, "Stream.create must be closed to user-scoped clients");
  assert.ok(stream.rls.read.$or.some((r) => r["data.owner_email"] === "{{user.email}}"));
  assert.ok(stream.rls.read.$or.some((r) => r["data.workspace_member_emails"]?.$in?.includes("{{user.email}}")));
  assert.equal(stream.rls.delete["data.owner_email"], "{{user.email}}");
});

test("Stream entity file exists on disk", () => {
  assert.ok(existsSync(join(ROOT, "base44/entities/Stream.json")));
});
