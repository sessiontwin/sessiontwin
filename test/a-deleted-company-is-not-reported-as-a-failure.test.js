/**
 * A DELETED COMPANY IS NOT REPORTED AS A FAILURE (audit F120).
 *
 * Settings' "Delete this company" read `res.error` / `res.do` off a value
 * `invoke()` only returns on a 2xx — every refusal arrives as a THROW, whose
 * message keeps `data.error` alone. So:
 *
 *   1. the company deleted, the deletion record not written — the plane
 *      answers 500 `{ deleted: true, note }` with no `error` — and the user read
 *      "Supabase workspace failed (500)" over a company that is gone, still
 *      signed in, with the Delete button live;
 *   2. 502 storage_delete_failed: the `do` sentence saying some files ARE gone
 *      was dropped;
 *   3. 409 mission_running: the way out (`cancel_mission … then delete`) was
 *      dropped;
 *   4. 200 with a non-empty `remaining`: the "NOT every table is empty" note
 *      was never shown, because sign-out ran at once.
 *
 * Driven through the REAL Supabase client (`createSupabaseOsClient`) against a
 * stubbed fetch carrying the handler's own bodies.
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

async function planeAnswering(status, body) {
  globalThis.fetch = async () => new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
  const { createSupabaseOsClient } = await import("../src/lib/supabase-os-client.js");
  return createSupabaseOsClient({ apiBase: "http://plane.test/functions/v1", bearer: "b", workspaceId: "ws-1" });
}

async function deleteCompanyFn() {
  const api = await import("../src/lib/os-api.js");
  assert.equal(typeof api.deleteCompany, "function", "os-api.js exports no deleteCompany");
  return api.deleteCompany;
}

describe("Delete this company reads what the plane actually said", () => {
  it("500 with deleted:true (the record could not be written) is a deletion, with its note", async () => {
    const note = "The company is deleted, and the record of that deletion could NOT be written — the database's reason is in the function log.";
    const client = await planeAnswering(500, { ok: false, deleted: true, workspace_id: "ws-1", remaining: {}, note });
    const out = await (await deleteCompanyFn())(client, "ws-1", "Acme");
    assert.equal(out.deleted, true, `the user reads: ${JSON.stringify(out.error)} over a company that is gone`);
    assert.equal(out.note, note);
  });

  it("502 storage_delete_failed keeps the plane's `do` and names the files already removed", async () => {
    const client = await planeAnswering(502, {
      error: "could not remove this company's uploaded files (social-media, remove): boom",
      reason: "storage_delete_failed",
      deleted: false,
      files_removed: { "social-media": 3 },
      do: "Retry — no row was removed and the company still stands. Files already counted under `files_removed` are gone; the retry removes the rest",
    });
    const out = await (await deleteCompanyFn())(client, "ws-1", "Acme");
    assert.equal(out.deleted, false);
    assert.match(out.error, /could not remove this company's uploaded files/);
    assert.match(out.error, /Files already counted under `files_removed` are gone/, `the user reads: ${out.error}`);
    assert.match(out.error, /social-media: 3/);
  });

  it("409 mission_running keeps the way out", async () => {
    const client = await planeAnswering(409, {
      error: "a mission is running — the company is not deleted out from under its own work",
      reason: "mission_running",
      do: "cancel_mission (or let it finish), then delete",
    });
    const out = await (await deleteCompanyFn())(client, "ws-1", "Acme");
    assert.equal(out.deleted, false);
    assert.match(out.error, /cancel_mission \(or let it finish\), then delete/, `the user reads: ${out.error}`);
  });

  it("200 with a non-empty `remaining` carries the note to show before sign-out", async () => {
    const note = "Deleted, and NOT every table is empty — read `remaining`. Those rows belong to a table whose foreign key did not cascade.";
    const client = await planeAnswering(200, { ok: true, deleted: true, remaining: { things: 2 }, cascade_total: false, note });
    const out = await (await deleteCompanyFn())(client, "ws-1", "Acme");
    assert.equal(out.deleted, true);
    assert.equal(out.note, note);
  });

  it("CONTROL: a clean 200 is deleted with nothing to hold them on the page", async () => {
    const client = await planeAnswering(200, { ok: true, deleted: true, remaining: {}, cascade_total: true, note: "Deleted. Every tenant table is empty for this company; the record of the deletion is in workspace_deletions." });
    const out = await (await deleteCompanyFn())(client, "ws-1", "Acme");
    assert.deepEqual(out, { deleted: true, note: null });
  });

  it("Settings deletes through deleteCompany and shows the note before signing out", () => {
    const src = blankComments(readFileSync(join(ROOT, "src/pages/Settings.jsx"), "utf8"));
    assert.match(src, /await deleteCompany\(client, workspaceId, deleteConfirm\)/);
    assert.doesNotMatch(src, /action:\s*"delete_workspace"/,
      "Settings posts delete_workspace itself again — a thrown refusal loses `do` and `deleted`");
    assert.match(src, /\{deletedNote && \(/, "the plane's note after a deletion is never rendered");
  });
});
