/**
 * AUDIT F124 — a failed company read on /onboarding/setup is an error with a
 * Retry, never "Ask the workspace owner".
 *
 * Since C4 (2830be8) a failed workspace lookup answers 503 instead of
 * guessing. The page's load effect ended in a bare `catch { /* redirect *\/ }`
 * — but `requireAuth` had already returned, so nothing was redirecting. The
 * throw was swallowed, `isOwner` stayed at its default of `false`, and the
 * OWNER read "Ask the workspace owner to create the link token." with every
 * owner action hidden and nothing saying the read had failed.
 *
 * WHAT THIS PROVES: the read (src/lib/onboarding-setup-read.js), driven
 * through the REAL `invoke` with the plane's 503 thrown the way
 * supabase-os-client.js throws it, reports `failed` with the plane's sentence
 * and an owner that is UNKNOWN (null), not false; and the page holds owner as
 * three-valued, says "Ask the workspace owner" only on a measured false, and
 * shows the failure with a Retry.
 *
 * WHAT IT DOES NOT PROVE: the page in a browser. Its effect does not run under
 * renderToStaticMarkup, so the wiring half reads the source.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SENTENCE = "Your company could not be looked up just now — nothing is missing; try again in a moment.";

async function load() {
  const { readSetupCompany } = await import(pathToFileURL(join(ROOT, "src/lib/onboarding-setup-read.js")).href);
  const { invoke } = await import(pathToFileURL(join(ROOT, "src/lib/api.js")).href);
  return { readSetupCompany, invoke };
}

/** A client whose `workspace` answers come from `answer(body)`; a `{ status, body }`
 *  answer with status >= 300 is thrown the way supabase-os-client.js throws it. */
function clientAnswering(answer) {
  return {
    functions: {
      async invoke(_name, body) {
        const a = answer(body);
        if (a && a.status >= 300) {
          const err = new Error(a.body?.error || `Supabase workspace failed (${a.status})`);
          err.response = { data: a.body, status: a.status };
          throw err;
        }
        return { data: a };
      },
    },
  };
}

test("a 503 on the company read is a failure with the plane's sentence, and the owner is unknown — not 'not the owner'", async () => {
  const { readSetupCompany, invoke } = await load();
  const client = clientAnswering(() => ({ status: 503, body: { error: SENTENCE, reason: "workspace_read_failed" } }));
  const r = await readSetupCompany(invoke, client, { savedWorkspaceId: "w1", meEmail: "owner@example.com" });
  assert.equal(r.status, "failed");
  assert.equal(r.isOwner, null, "a failed read was turned into isOwner=false — the owner is told to ask the owner");
  assert.match(r.error, /could not be read just now/);
  assert.ok(r.error.includes(SENTENCE), `the plane's own sentence is dropped: ${r.error}`);
});

test("a failed list with no saved id is a failure too, not 'no company'", async () => {
  const { readSetupCompany, invoke } = await load();
  const client = clientAnswering((b) => (b.action === "list" ? { status: 503, body: { error: SENTENCE } } : {}));
  const r = await readSetupCompany(invoke, client, { savedWorkspaceId: null, meEmail: "owner@example.com" });
  assert.equal(r.status, "failed");
  assert.equal(r.isOwner, null);
});

test("an answered read still decides the owner both ways, and names nobody when it names no owner", async () => {
  const { readSetupCompany, invoke } = await load();
  const ws = (owner_email) => clientAnswering(() => ({ workspace: { id: "w1", name: "Acme", owner_email } }));
  const mine = await readSetupCompany(invoke, ws("Owner@Example.com"), { savedWorkspaceId: "w1", meEmail: "owner@example.com" });
  assert.equal(mine.status, "read");
  assert.equal(mine.isOwner, true);
  assert.equal(mine.name, "Acme");
  const theirs = await readSetupCompany(invoke, ws("someone@example.com"), { savedWorkspaceId: "w1", meEmail: "owner@example.com" });
  assert.equal(theirs.isOwner, false);
  const nobody = await readSetupCompany(invoke, ws(undefined), { savedWorkspaceId: "w1", meEmail: "owner@example.com" });
  assert.equal(nobody.isOwner, null);
  const none = await readSetupCompany(invoke, clientAnswering(() => ({ workspaces: [] })), { savedWorkspaceId: null, meEmail: "a@b.c" });
  assert.equal(none.status, "no_company");
});

test("the page holds owner as unknown until read, says 'Ask the workspace owner' only on a measured no, and offers Retry", () => {
  const src = readFileSync(join(ROOT, "src/pages/OnboardingSetup.jsx"), "utf8");
  assert.match(src, /const \[isOwner, setIsOwner\] = useState\(null\)/,
    "isOwner starts as false, so every screen before the read answers says the user is not the owner");
  assert.match(src, /readSetupCompany\(invoke, auth\.client,/, "the page does not read its company through readSetupCompany");
  const ask = src.indexOf(">Ask the workspace owner");
  assert.ok(ask > 0, "the member sentence is gone — this guard measures nothing");
  assert.match(src.slice(Math.max(0, ask - 160), ask), /\{isOwner === false && \(/,
    "'Ask the workspace owner' is shown for an owner nobody has read");
  assert.match(src, /\{loadErr && \(/, "a failed company read is shown nowhere");
  assert.match(src, /setLoadTick\(\(t\) => t \+ 1\)/, "a failed company read has no Retry");
});
