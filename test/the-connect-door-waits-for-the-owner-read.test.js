/**
 * THE CONNECT DOOR WAITS FOR THE OWNER READ, INSTEAD OF CALLING IT FAILED.
 *
 * Truth check 2026-10-12, finding #3: on `?demo=empty` the connect step said
 * "Confirm is off: this page has not been able to read who owns this
 * company … Reload the page to read it again." The question was whether a
 * real new stranger meets that, or only the fixture. Measured 2026-10-12 on
 * this branch's base:
 *
 *   - The empty fixture HAS an owner: `createDevClient({ empty: true })` read
 *     through `readSetupCompany` answers isOwner true (pinned below).
 *   - A real new company has one too: the plane's first sign-in inserts the
 *     company with `owner_email: email`, and `get` answers
 *     `publicWorkspaceRow`, which carries owner_email (pinned below).
 *   - What everyone met, real and fixture: OnboardingSetup rendered the door
 *     at first paint with `isOwner` still null, and the door reads null as "a
 *     read that has not landed or failed" — so it said the read FAILED, and to
 *     reload, while the read was in flight. In a real browser on the empty
 *     fixture the sentence was on screen from first paint until the read
 *     landed; on the real plane that is the length of two Edge round trips,
 *     and a reload starts the read over.
 *
 * So the defect was not ownership — it was a loading state shown as a
 * failure (§38). The fix: `loadSetupCompany` says when the company read has
 * answered (`onOwnerAnswered`, before the health and repository reads), and
 * the page shows "Reading your company…" until then instead of the door. A
 * read that failed still reaches the door with the owner unknown, beside the
 * page's own error and Retry — that sentence is true there.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

/** A client whose `workspace` answers come from `answer(body)`. */
function clientAnswering(answer) {
  return {
    functions: {
      async invoke(_name, opts) {
        const body = opts?.body ?? opts;
        const a = answer(body);
        if (a && a.status >= 300) {
          const err = new Error(a.body?.error || `failed (${a.status})`);
          err.response = { data: a.body, status: a.status };
          throw err;
        }
        return { data: a };
      },
    },
  };
}

/** Run the page's two opening calls; record the order things were said in. */
async function openSetup(client, meEmail, { gate } = {}) {
  const { readSetupCompany } = await mod("src/lib/onboarding-setup-read.js");
  const { loadSetupCompany } = await mod("src/lib/onboarding-setup-load.js");
  const { invoke } = await mod("src/lib/api.js");
  const said = [];
  const state = { isOwner: undefined, answered: false };
  const read = await readSetupCompany(invoke, client, { savedWorkspaceId: "w1", meEmail });
  await loadSetupCompany(invoke, client, read, {
    onNoCompany: () => said.push("no_company"),
    setWsId: () => {},
    setIsOwner: (v) => { state.isOwner = v; said.push(`isOwner:${v}`); },
    onOwnerAnswered: () => { state.answered = true; said.push("answered"); },
    setLoadErr: (v) => said.push(`loadErr:${v ? "yes" : ""}`),
    setWsName: () => {},
    setHealth: () => said.push("health"),
    setHealthErr: () => said.push("healthErr"),
    setRepoRows: () => said.push("repos"),
    setRepoUnderstanding: () => {},
    ...(gate || {}),
  });
  return { said, state, read };
}

describe("loadSetupCompany says when the owner read has answered", () => {
  it("a read that names them: answered, right after isOwner, before health and repositories", async () => {
    const client = clientAnswering((b) => {
      if (b.action === "get") return { workspace: { id: "w1", name: "Acme", owner_email: "them@example.com" } };
      if (b.action === "connection_health") return { ok: true };
      if (b.action === "list_repos") return { repositories: [] };
      return {};
    });
    const { said, state } = await openSetup(client, "them@example.com");
    assert.equal(state.isOwner, true);
    assert.ok(state.answered, "the owner read answered and the page was never told");
    const at = said.indexOf("answered");
    assert.equal(said[at - 1], "isOwner:true", `answered is not said with the owner: ${said}`);
    assert.ok(at < said.indexOf("health"), `the door would wait on the health read: ${said}`);
  });

  it("a read that failed has answered too — the door then shows the owner unknown, beside the error", async () => {
    const client = clientAnswering(() => ({ status: 503, body: { error: "plane degraded" } }));
    const { said, state } = await openSetup(client, "them@example.com");
    assert.equal(state.isOwner, null);
    assert.ok(state.answered, "a failed read left the page reading forever");
    assert.ok(said.includes("loadErr:yes"), `the failure is not said: ${said}`);
  });

  it("no company: nothing is answered, the page navigates away", async () => {
    const client = clientAnswering((b) => (b.action === "list" ? { workspaces: [] } : {}));
    const { readSetupCompany } = await mod("src/lib/onboarding-setup-read.js");
    const { loadSetupCompany } = await mod("src/lib/onboarding-setup-load.js");
    const { invoke } = await mod("src/lib/api.js");
    const read = await readSetupCompany(invoke, client, { savedWorkspaceId: null, meEmail: "them@example.com" });
    let answered = false;
    let away = false;
    await loadSetupCompany(invoke, client, read, {
      onNoCompany: () => { away = true; },
      onOwnerAnswered: () => { answered = true; },
      setWsId() {}, setIsOwner() {}, setLoadErr() {}, setWsName() {},
      setHealth() {}, setHealthErr() {}, setRepoRows() {}, setRepoUnderstanding() {},
    });
    assert.ok(away && !answered);
  });
});

const PAGE = blankComments(readFileSync(join(ROOT, "src/pages/OnboardingSetup.jsx"), "utf8"));

describe("the setup page does not show the door before the owner read answers", () => {
  it("the door renders only once ownerAnswered, and a reading line stands in for it", () => {
    const door = PAGE.indexOf("<ConnectWorkspacePreview");
    assert.ok(door > 0, "HARNESS: <ConnectWorkspacePreview not found");
    const branch = PAGE.slice(PAGE.lastIndexOf("{!classicMode", door), door);
    assert.match(branch, /\{!classicMode && !ownerAnswered \? \(/,
      "the default door is drawn before the company read has answered");
    assert.match(branch, /Reading your company…/, "the page says nothing while it reads");
    assert.doesNotMatch(branch, /has not been able to read/);
  });

  it("the load effect hands loadSetupCompany the answered callback, and a thrown read answers too", () => {
    assert.match(PAGE, /const \[ownerAnswered, setOwnerAnswered\] = useState\(false\)/);
    assert.match(PAGE, /onOwnerAnswered: \(\) => setOwnerAnswered\(true\),/);
    const effectEnd = PAGE.indexOf("}, [navigate, loadTick]);");
    const catchAt = PAGE.lastIndexOf("} catch (ex) {", effectEnd);
    assert.ok(catchAt > 0, "HARNESS: the load effect's catch is gone");
    assert.match(PAGE.slice(catchAt, effectEnd), /setOwnerAnswered\(true\)/,
      "a thrown company read leaves the page saying it is reading, forever");
  });
});

describe("premise: whose company it is, for a real stranger and for the empty fixture", () => {
  it("the plane's first sign-in creates their company owned by them", () => {
    const ws = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");
    const at = ws.indexOf("const internal = isSignupAdmin(email);");
    assert.ok(at > 0, "HARNESS: the first-company insert moved");
    const insert = ws.slice(at, ws.indexOf("}).select(", at));
    assert.match(insert, /\.from\("workspaces"\)\.insert\(\{/);
    assert.match(insert, /owner_email: email,/, "a new company is created with no owner, or someone else as owner");
  });

  it("what `get` answers carries owner_email, and the setup read finds them the owner", async () => {
    const { publicWorkspaceRow } = await mod("supabase/functions/_shared/os-snapshot.ts");
    const row = publicWorkspaceRow({ id: "w1", name: "Company", owner_email: "stranger@example.com", plan: "free" });
    const client = clientAnswering((b) => (b.action === "get" ? { workspace: row } : {}));
    const { readSetupCompany } = await mod("src/lib/onboarding-setup-read.js");
    const { invoke } = await mod("src/lib/api.js");
    const read = await readSetupCompany(invoke, client, { savedWorkspaceId: "w1", meEmail: " Stranger@Example.com " });
    assert.equal(read.status, "read");
    assert.equal(read.isOwner, true, "a real new owner would be told the page cannot read who owns their company");
  });

  it("the empty fixture (?demo=empty) has an owner, and it is the preview's own user", async () => {
    const { createDevClient } = await mod("src/lib/dev-client.js");
    const { readSetupCompany } = await mod("src/lib/onboarding-setup-read.js");
    const { invoke } = await mod("src/lib/api.js");
    const client = createDevClient({ empty: true });
    const me = await client.auth.me();
    const read = await readSetupCompany(invoke, client, { savedWorkspaceId: null, meEmail: me.email });
    assert.equal(read.status, "read");
    assert.equal(read.isOwner, true, "the empty fixture's company has no owner the preview user matches");
  });
});
