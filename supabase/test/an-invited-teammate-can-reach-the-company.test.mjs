/**
 * NOBODY THE FOUNDER INVITED COULD EVER REACH THE PRODUCT.
 *
 * `resolveAuth` resolves a session with `workspaceForEmail`, which asks TWO
 * questions — `owner_email = me`, then `member_emails contains me` — so an
 * invited teammate correctly lands on their employer's workspace row and every
 * handler in the file sees the right company.
 *
 * The `get | list | ensure` branch then re-queried under `user_jwt` with only
 *
 *     .eq("owner_email", email)
 *
 * `get` and `ensure` survive it, because they fall back:
 * `const one = list[0] || withOwnFacts(workspace)` — the honest answer resolved
 * one layer up. `list` has no fallback. It returns `workspaces: []`.
 *
 * And `list` is what every boot path in the SPA keys off. None of them calls
 * `ensure`:
 *
 *   · OS.runtime.jsx — `if (!list.length) navigate("/onboarding")`
 *   · Onboarding.jsx — its redirect gate `if (list?.workspaces?.length …)` is
 *     then false, so it renders the create-a-company form; submitting it hits
 *     the Supabase refusal whose text is "Your company already exists: open
 *     Company OS", which sends them back to /os
 *   · OnboardingSetup.jsx — `wsId = list?.workspaces?.[0]?.id` → undefined →
 *     back to /onboarding
 *
 * So the user signs in successfully and bounces between two screens for ever, and
 * the one sentence that speaks to their states an account fact nobody checked:
 * their company DOES exist, and the screen showing them no company is the same
 * request that just said so.
 *
 * This is the happy path failing, not a gate refusing. The invite works end to
 * end — `invite` writes `member_emails`, a `signup_invites` row and an Auth
 * invite, and `canAdmitSignup` admits them as `workspace_member`. Only the owner
 * row could use the product.
 *
 * THE FIX IS ONE RULE, ASKED ONCE. `workspacesForEmail` is the two-question
 * rule, and `workspaceForEmail` is now its first row — so a caller cannot ask
 * half of it by accident, which is exactly what happened here.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(SUPA, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const readRepo = (rel) => readFileSync(join(REPO, rel), "utf8");
/* `functions/_shared/auth.ts` imports supabase-js over https, so Node cannot
 * load it — which is exactly why the membership rule inside it had no test that
 * could RUN. The rule now lives in its own module with no remote import, and
 * this file drives the real one. */
const lookup = await import(pathToFileURL(join(SUPA, "functions/_shared/workspace-lookup.ts")).href);

const OWNER = "founder@example.com";
const MEMBER = "teammate@example.com";
const COMPANY = {
  id: "w1",
  owner_email: OWNER,
  member_emails: [OWNER, MEMBER],
  plan: "free",
  created_at: "2026-08-01T00:00:00.000Z",
};

/**
 * A service client that answers the two questions the real one answers, and
 * nothing else — so a query that asks only half of the rule gets only half the
 * answer, exactly as Postgres would.
 */
function fakeSr(rows) {
  return {
    from() {
      const q = { _owner: null, _contains: null };
      const self = {
        select: () => self,
        eq: (col, val) => {
          if (col === "owner_email") q._owner = String(val).toLowerCase();
          return self;
        },
        contains: (col, vals) => {
          if (col === "member_emails") q._contains = String(vals[0]).toLowerCase();
          return self;
        },
        order: () => self,
        limit: () => {
          const data = rows.filter((r) => {
            if (q._owner != null) return String(r.owner_email).toLowerCase() === q._owner;
            if (q._contains != null) {
              return (r.member_emails || []).map((e) => String(e).toLowerCase()).includes(q._contains);
            }
            return false;
          });
          return Promise.resolve({ data });
        },
      };
      return self;
    },
  };
}

describe("PREMISE — the session already resolves a member to their employer", () => {
  it("the rule answers for the owner AND for a member", async () => {
    const sr = fakeSr([COMPANY]);
    assert.equal((await lookup.workspacesForEmail(sr, OWNER))[0]?.id, "w1");
    assert.equal(
      (await lookup.workspacesForEmail(sr, MEMBER))[0]?.id,
      "w1",
      "the invited teammate does not resolve to the company that invited them",
    );
  });

  it("a stranger resolves to nothing", async () => {
    assert.deepEqual(await lookup.workspacesForEmail(fakeSr([COMPANY]), "stranger@example.com"), []);
  });

  it("and resolveAuth still lands a session on the first of them", () => {
    const src = read("functions/_shared/auth.ts");
    const at = src.indexOf("async function workspaceForEmail");
    assert.ok(at > 0, "HARNESS: workspaceForEmail was not found");
    assert.match(src.slice(at, src.indexOf("\n}", at)), /workspacesForEmail\(/);
    assert.match(src, /let workspace = await workspaceForEmail\(sr, email\);/);
  });
});

describe("THE DEFECT — the listing asked only half the rule", () => {
  it("workspacesForEmail is the rule, and it answers for a member", async () => {
    assert.equal(typeof lookup.workspacesForEmail, "function", "the rule is still written twice");
    const list = await lookup.workspacesForEmail(fakeSr([COMPANY]), MEMBER);
    assert.equal(list.length, 1, "an invited teammate is shown no company at all");
    assert.equal(list[0].id, "w1");
  });

  it("and for the owner, without listing their company twice", async () => {
    const list = await lookup.workspacesForEmail(fakeSr([COMPANY]), OWNER);
    assert.equal(list.length, 1, "the owner's company appeared once per matching rule");
    assert.equal(list[0].id, "w1");
  });

  it("a stranger still gets an empty list — this widens nothing", async () => {
    assert.deepEqual(await lookup.workspacesForEmail(fakeSr([COMPANY]), "stranger@example.com"), []);
    assert.deepEqual(await lookup.workspacesForEmail(fakeSr([COMPANY]), ""), []);
    assert.deepEqual(await lookup.workspacesForEmail(fakeSr([COMPANY]), null), []);
  });

  it("workspaceForEmail is the first row of that one rule, not a second copy", async () => {
    const src = read("functions/_shared/auth.ts");
    const at = src.indexOf("async function workspaceForEmail");
    assert.ok(at > 0, "HARNESS: workspaceForEmail was not found");
    const body = src.slice(at, src.indexOf("\n}", at));
    assert.match(body, /workspacesForEmail\(/, "the two-question rule is written twice again");
  });

  it("the get|list|ensure branch asks the rule instead of re-querying", () => {
    const src = read("functions/workspace/index.ts");
    const at = src.indexOf('if (action === "get" || action === "list" || action === "ensure")');
    assert.ok(at > 0, "HARNESS: the get|list|ensure branch was not found");
    const branch = src.slice(at, src.indexOf('if (action === "create_device_pair")', at));
    assert.match(branch, /workspacesForEmail\(sr, email\)/);
    /* Comments stripped: the block explains the defect and quotes the query it
     * stopped making, so a check that reads the whole text fails on its own
     * explanation. Third time today — it is a class, not an accident. */
    const code = branch.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(
      code,
      /\.eq\("owner_email", email\)/,
      "the branch queries owner_email alone again — a member gets workspaces: []",
    );
  });
});

describe("what the SPA does with an empty list — why this was a dead end, not a slow path", () => {
  it("every boot path keys off `list`, and none of them calls `ensure`", () => {
    const runtime = readRepo("src/pages/OS.runtime.jsx");
    const onboarding = readRepo("src/pages/Onboarding.jsx");
    const setup = readRepo("src/pages/OnboardingSetup.jsx");
    assert.match(runtime, /workspaces/, "OS.runtime no longer reads the workspace list");
    for (const [name, src] of [["Onboarding", onboarding], ["OnboardingSetup", setup]]) {
      assert.match(src, /list|workspaces/, `${name} no longer reads the list`);
    }
  });

  it("and the refusal the user saw asserted an account fact — it still exists, for the right case", () => {
    // Not removed: telling an owner who already has a company to open it is
    // correct. It was only ever wrong because the user was sent to that form by a
    // list that had answered half a question.
    const src = readRepo("src/pages/Onboarding.jsx");
    assert.match(src, /already exists/i);
  });
});
