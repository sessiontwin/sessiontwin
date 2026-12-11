/**
 * A COMPANY CAN BE DELETED FROM THE SCREEN ITS REFUSAL NAMES.
 *
 * THE DEFECT (found by an independent review of the wave-3 integration,
 * 2026-09-17). `delete_workspace` landed with a migration, an audit table, a
 * typed-name confirmation, four refusals and two test files — and no caller.
 * Grepping src/, web/ and mcp/ found zero references, while the handler's own
 * 403 told a machine credential to "Sign in as the workspace owner and delete
 * from Settings". Settings had no such control. A capability described as a
 * door has to be one, and a refusal that points at a screen has to point at a
 * screen that exists.
 *
 * WHAT THIS PROVES: the control is in the Settings source, owner-only, sends
 * the action with the typed confirmation, reads the plane's own words for both
 * outcomes, and tells the founder what a deletion KEEPS — the audit row and
 * the orphaned receipt — because those outlive the company by design and
 * finding that out afterwards would be the kind of surprise §38 exists to
 * prevent.
 *
 * WHAT IT DOES NOT PROVE: that a browser click deletes a company. That is the
 * executed handler's job (supabase/test/a-deleted-company-leaves-one-row-
 * saying-so) and the live cluster's (a-tenant-deletion-is-total-on-a-real-
 * cluster). This is the wiring between them and the founder.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SETTINGS = readFileSync(join(ROOT, "src/pages/Settings.jsx"), "utf8");
const HANDLER = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");
/* Since audit F120 the request and the reading of its answer live in
 * `deleteCompany` (src/lib/os-api.js): `invoke()` throws on every refusal, so
 * the `res.error` / `res.do` / `res.deleted` reads that used to sit in Settings
 * never saw a refusal at all. Settings calls the helper; the helper is graded
 * here for what Settings used to be graded for. */
const OS_API = readFileSync(join(ROOT, "src/lib/os-api.js"), "utf8");
const HELPER_AT = OS_API.indexOf("export async function deleteCompany(");
const HELPER = HELPER_AT > -1 ? OS_API.slice(HELPER_AT, OS_API.indexOf("\n}\n", HELPER_AT) + 2) : "";
const CALL = "await deleteCompany(client, workspaceId, deleteConfirm)";

describe("the delete-company control", () => {
  it("exists, and sends the action the handler answers", () => {
    assert.ok(SETTINGS.includes(CALL), "Settings does not delete through deleteCompany with the typed confirmation");
    assert.ok(HELPER, "src/lib/os-api.js has no deleteCompany");
    assert.match(HELPER, /action: "delete_workspace"/, "deleteCompany does not send delete_workspace");
    assert.match(HELPER, /workspace_id: workspaceId/);
    assert.match(HELPER, /\bconfirm,/, "the typed confirmation is not sent");
  });

  it("is owner-only on the screen, as it is on the plane", () => {
    const at = SETTINGS.indexOf(CALL);
    assert.ok(at > 0);
    const card = SETTINGS.slice(SETTINGS.lastIndexOf("{isOwner &&", at), at);
    assert.match(card, /\{isOwner &&/, "the delete card is not inside an owner-only branch");
    assert.match(SETTINGS, /Only the owner can delete this company\./,
      "a member is shown nothing at all, so the absence reads as a missing feature rather than as a rule");
  });

  it("asks for the company name the handler will compare, character for character", () => {
    // 2026-10-10: the refusal is in their words, not the API's ("confirm must
    // be …"); supabase/test/a-delete-refusal-speaks-the-founders-words.test.mjs.
    assert.match(HANDLER, /That doesn't match the company name — type it exactly as shown above\./);
    assert.match(SETTINGS, /Type <strong>\{ws\?\.name \|\| "the company name"\}<\/strong> to confirm/);
    // The button cannot be pressed with an empty box — the plane would refuse,
    // and a refusal the screen could have prevented is a worse first answer.
    assert.match(SETTINGS, /disabled=\{deleting \|\| !deleteConfirm(\}| \|\| Boolean\(deletedNote\)\})/);
  });

  it("says what a deletion KEEPS, because two things outlive the company on purpose", () => {
    const at = SETTINGS.indexOf('data-what-this-proves="delete-workspace"');
    assert.ok(at > 0, "the disclosure naming what is kept is gone");
    const block = SETTINGS.slice(at, at + 900);
    assert.match(block, /One row recording that this company was deleted/,
      "the audit row is not disclosed");
    assert.match(block, /receipt for that payment/,
      "the orphaned payment receipt is not disclosed — a founder would find it only by asking");
    assert.match(block, /cannot be used again/);
  });

  it("reports the plane's own words, and never invents a success", () => {
    const at = SETTINGS.indexOf(CALL);
    const body = SETTINGS.slice(at, at + 1200);
    assert.match(body, /if \(!out\.deleted\) \{\s*setDeleteErr\(out\.error\)/, "a refusal is not surfaced");
    assert.match(HELPER, /body = e\?\.data/, "a thrown refusal's body is not read — its `do` and `deleted` are lost");
    assert.match(HELPER, /body\?\.deleted === true/,
      "a response that is not a deletion would be treated as success");
    assert.match(HELPER, /body\?\.do \? ` — \$\{body\.do\}` : ""/,
      "the handler's `do:` line — the way out — is dropped");
    /* Comments are not code — the same lesson as bin/judge-check.js's
     * `yamlCode()`, and it fired here on the first run: the block's OWN
     * comment says "never a success this screen invented", and the negative
     * assertion matched that sentence. Strip the commentary, then look for the
     * thing. The positive assertions above keep reading the raw source, so a
     * string that exists only in a comment can never satisfy them. */
    const code = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /Deleted!|Success|All set/i, "the screen writes its own cheerier ending");
  });

  it("signs the founder out afterwards, because the workspace the user was in is gone", () => {
    const at = SETTINGS.indexOf(CALL);
    assert.match(SETTINGS.slice(at, at + 1200), /signOut\(client\)/,
      "the session keeps pointing at a workspace that no longer exists");
  });
});
