/**
 * AUDIT F123 — AN ACCOUNT CAN BE DELETED FROM A SCREEN, NOT ONLY BY A POST.
 *
 * `delete_account` (fc5a8c6, "A user can delete their account, not only a
 * workspace") had no caller: a grep of src/, web/ and mcp/ found zero
 * references, Settings offered only "Delete this company", and after that
 * deletion the Supabase Auth account survived — the user could sign in again and,
 * on an admitted address, `ensure` minted a new empty company. The counsel-
 * facing data map calls `delete_account` "the door". This is the scar
 * `a-company-can-be-deleted-from-the-screen-that-says-so.test.js` records for
 * `delete_workspace`, one door over.
 *
 * WHAT THIS PROVES:
 *   · Settings sends `delete_account` from a control on the Profile tab and
 *     signs out only on `account_deleted`.
 *   · The step the control runs (src/lib/account-deletion.js) walks the
 *     plane's own answers — produced here by the REAL `prepareAccountDeletion`
 *     and `finishAccountDeletion` (supabase/functions/_shared/deletion.ts),
 *     thrown through the REAL `invoke` (lib/api.js) the way the Supabase
 *     client throws a non-2xx — through the 409 `next` loop to a deleted
 *     account, and never reports a deletion the plane did not make.
 *
 * WHAT IT DOES NOT PROVE: that a browser click deletes an account on a live
 * cluster. The fake plane below routes the way workspace/index.ts routes
 * (door → delete_workspace block → answerDeleteWorkspace); the handler's own
 * suites grade that routing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EMAIL = "founder@example.com";

async function loadStep() {
  const mod = await import(pathToFileURL(join(ROOT, "src/lib/account-deletion.js")).href);
  return mod.deleteAccountStep;
}

/** A plane holding `companies` owned by EMAIL, answering `delete_account` with
 *  the real deletion decisions, and throwing non-2xx answers the way
 *  supabase-os-client.js does (`err.response = { data, status }`). */
async function fakePlane(companies) {
  const deletion = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/deletion.ts")).href);
  const state = { owned: companies.map((c) => ({ ...c })), authDeleted: false, calls: [] };
  const sr = {
    from() {
      return {
        select() {
          return {
            eq: () => ({ order: () => Promise.resolve({ data: state.owned.map((c) => ({ id: c.id, name: c.name })), error: null }) }),
            contains: () => Promise.resolve({ data: [], error: null }),
          };
        },
      };
    },
  };
  const fail = (body, status) => {
    const err = new Error(body?.error || `Supabase workspace failed (${status})`);
    err.response = { data: body, status };
    throw err;
  };
  const deleteAuthUser = async () => { state.authDeleted = true; return { error: null }; };
  const client = {
    functions: {
      async invoke(name, body) {
        state.calls.push(body);
        assert.equal(name, "workspace");
        assert.equal(body.action, "delete_account");
        const resolved = body.workspace_id ?? state.owned[0]?.id ?? null;
        const ready = await deletion.prepareAccountDeletion(sr, {
          email: EMAIL, confirmAccount: body.confirm_account, confirm: body.confirm, resolvedWorkspaceId: resolved,
        });
        if ("refusal" in ready) fail(ready.refusal.body, ready.refusal.status);
        let company = null;
        if (ready.owned.length) {
          // The delete_workspace block's own comparison.
          if (body.confirm !== ready.owned[0].name) fail({ error: "confirm must be the company name, typed exactly as Settings shows it" }, 400);
          const gone = state.owned.shift();
          company = { deleted: true, workspace_id: gone.id, name: gone.name };
        }
        const out = await deletion.finishAccountDeletion(sr, { email: EMAIL, userId: "u1", company, deleteAuthUser });
        if (out.status >= 300) fail(out.body, out.status);
        return { data: out.body };
      },
    },
  };
  return { client, state };
}

async function realInvoke() {
  return (await import(pathToFileURL(join(ROOT, "src/lib/api.js")).href)).invoke;
}

test("Settings sends delete_account from the Profile tab, and signs out only on account_deleted", () => {
  const src = readFileSync(join(ROOT, "src/pages/Settings.jsx"), "utf8");
  const profile = src.slice(src.indexOf('tab === "profile"'), src.indexOf('tab === "connections"'));
  assert.ok(profile.length > 0, "the Profile tab was not found — this guard measures nothing");
  assert.match(profile, /deleteAccountStep\(invoke, client,/, "no control on the Profile tab sends delete_account");
  assert.match(src, /from "\.\.\/lib\/account-deletion\.js"/);
  assert.match(profile, /if \(r\.deleted\) \{[\s\S]{0,200}signOut\(client\)/,
    "signing out is not tied to the plane saying the account was deleted");
});

test("an owner with one company: 409 names the company, typing its name back deletes company and account", async () => {
  const deleteAccountStep = await loadStep();
  const invoke = await realInvoke();
  const { client, state } = await fakePlane([{ id: "w1", name: "Acme" }]);

  const first = await deleteAccountStep(invoke, client, { confirmAccount: EMAIL });
  assert.equal(first.deleted, false);
  assert.deepEqual(first.next, { workspace_id: "w1", name: "Acme" });
  assert.match(first.message, /still owns a company/);
  assert.equal(state.authDeleted, false);

  const second = await deleteAccountStep(invoke, client, { confirmAccount: EMAIL, next: first.next, confirmCompany: "Acme" });
  assert.equal(second.deleted, true, `second step: ${JSON.stringify(second)}`);
  assert.match(second.message, /Deleted: your sign-in account/);
  assert.equal(state.authDeleted, true);
  assert.equal(state.calls[1].workspace_id, "w1");
});

test("two companies: after the first is deleted the plane's `next` becomes the second, and the account stays", async () => {
  const deleteAccountStep = await loadStep();
  const invoke = await realInvoke();
  const { client, state } = await fakePlane([{ id: "w1", name: "Acme" }, { id: "w2", name: "Beta" }]);
  const first = await deleteAccountStep(invoke, client, { confirmAccount: EMAIL });
  const second = await deleteAccountStep(invoke, client, { confirmAccount: EMAIL, next: first.next, confirmCompany: "Acme" });
  assert.equal(second.deleted, false);
  assert.deepEqual(second.next, { workspace_id: "w2", name: "Beta" });
  assert.equal(state.authDeleted, false);
  const third = await deleteAccountStep(invoke, client, { confirmAccount: EMAIL, next: second.next, confirmCompany: "Beta" });
  assert.equal(third.deleted, true);
  assert.equal(state.authDeleted, true);
});

test("a wrong address or a wrong company name is the plane's refusal, never a deletion", async () => {
  const deleteAccountStep = await loadStep();
  const invoke = await realInvoke();
  const { client, state } = await fakePlane([{ id: "w1", name: "Acme" }]);
  const wrongMail = await deleteAccountStep(invoke, client, { confirmAccount: "someone@else.com" });
  assert.equal(wrongMail.deleted, false);
  assert.match(wrongMail.message, /confirm_account must be the address/);
  const next = { workspace_id: "w1", name: "Acme" };
  const wrongName = await deleteAccountStep(invoke, client, { confirmAccount: EMAIL, next, confirmCompany: "acme" });
  assert.equal(wrongName.deleted, false);
  assert.deepEqual(wrongName.next, next, "a refused name keeps asking for the same company");
  assert.equal(state.authDeleted, false);
  assert.equal(state.owned.length, 1);
});

test("an owner of no company is deleted on the first step", async () => {
  const deleteAccountStep = await loadStep();
  const invoke = await realInvoke();
  const { client, state } = await fakePlane([]);
  const r = await deleteAccountStep(invoke, client, { confirmAccount: EMAIL });
  assert.equal(r.deleted, true);
  assert.match(r.message, /It owned no company/);
  assert.equal(state.authDeleted, true);
});
