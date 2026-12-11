/**
 * A GITHUB SIGN-IN IS FINISHED ONCE, BY THE OWNER WHO STARTED IT — AND THE
 * TOKEN IT PRODUCES IS KEPT NOWHERE.
 *
 * PLAN-TO-100 A3: "onboarding shows the stranger's own repos; typing
 * owner/name is the fallback, not the path". Until this suite the Supabase
 * plane could list their repositories only from a token the user pasted
 * (`github_repos`). This pins the OAuth half: `github_oauth_status`,
 * `github_oauth_start`, `github_oauth_callback` in `workspace/index.ts`, with
 * the contract in `_shared/github-oauth-edge.ts`.
 *
 * It calls the REAL handler through
 * `test/harness/supabase-plane/workspace-handler-github-oauth-probe.mjs`, with
 * GitHub replaced by a recording fake, and asserts on status codes, reason
 * codes, what GitHub was asked, and what was left in any table.
 *
 * NOT MEASURED HERE: the migration against a real Postgres (the UNIQUE and
 * CHECK constraints, RLS, two UPDATEs racing under a real row lock). That is
 * `npm run check:migrations`, and this lane did not run it. NOT MEASURED
 * EITHER: a real GitHub. No OAuth App existed when this was written; the
 * endpoints and response shapes are GitHub's documented ones, driven by a fake.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "workspace-handler-github-oauth-probe.mjs");
const MIGRATION = readFileSync(
  join(REPO_ROOT, "supabase", "migrations",
    "20260927140000_a_github_sign_in_is_finished_once_by_the_owner_who_started_it.sql"),
  "utf8",
);
const oauth = await import(pathToFileURL(join(REPO_ROOT, "supabase", "functions", "_shared", "github-oauth-edge.ts")).href);
const iam = await import(pathToFileURL(join(REPO_ROOT, "supabase", "functions", "_shared", "iam.ts")).href);
const iso = await import(pathToFileURL(join(REPO_ROOT, "supabase", "functions", "_shared", "isolation-assert.ts")).href);

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never "refused"
}

const NOTHING_LEAKED = (x, label) => {
  assert.equal(x.tokenInResponse, false, `${label}: the GitHub token reached the browser`);
  assert.equal(x.secretInResponse, false, `${label}: the client secret reached the browser`);
  assert.equal(x.githubProseRelayed, false, `${label}: GitHub's own error prose was relayed`);
};

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(r && r.ownerStart, "the probe printed no results");
  });
});

describe("env unset is a named refusal, never a dead button", () => {
  it("status answers configured:false with the reason, so the page can say so before any press", () => {
    assert.equal(r.unset.status.status, 200);
    assert.equal(r.unset.status.configured, false);
    assert.equal(r.unset.status.reason, "github_oauth_not_configured");
    assert.match(r.unset.status.error, /GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET/);
  });

  it("start and callback both refuse 503 github_oauth_not_configured, and GitHub is never asked", () => {
    assert.equal(r.unset.start.status, 503);
    assert.equal(r.unset.start.reason, "github_oauth_not_configured");
    assert.equal(r.unset.callback.status, 503);
    assert.equal(r.unset.callback.reason, "github_oauth_not_configured");
    assert.equal(r.unset.githubCalls, 0);
  });

  it("one of the two set, or a secret of blanks, is still not configured", () => {
    assert.equal(r.halfSet.start.reason, "github_oauth_not_configured");
    assert.equal(r.blankSecret.start.reason, "github_oauth_not_configured");
  });

  it("configured, status names the one scope and the callback derived from SITE_URL", () => {
    assert.equal(r.status.status, 200);
    assert.equal(r.status.configured, true);
    assert.deepEqual(r.status.scopes, ["repo"]);
    assert.equal(r.status.redirect_uri, "https://sessiontwin.example/github/callback",
      "the callback must be SITE_URL's origin + /github/callback, never a path from the request");
  });
});

describe("only the owner, in their browser, may start", () => {
  it("a member is refused owner_only", () => {
    assert.equal(r.memberStart.status, 403);
    assert.equal(r.memberStart.reason, "owner_only");
  });
  it("a machine credential is refused before the owner gate", () => {
    assert.equal(r.cliStart.status, 403);
    assert.equal(r.cliStart.reason, "browser_owner_required");
  });
  it("no credential is 401", () => {
    assert.equal(r.anonStart.status, 401);
  });
  it("and none of the refused starts stored a state", () => {
    assert.equal(r.statesAfterRefusedStarts, 0);
  });
  it("all three action names are owner-only, and in neither machine list", () => {
    for (const a of ["github_oauth_status", "github_oauth_start", "github_oauth_callback"]) {
      assert.ok(iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes(a), `${a} is not owner-only`);
      assert.ok(!iam.SERVICE_TOKEN_OWNER_ACTIONS?.includes?.(a), `${a} is open to a service token`);
      assert.ok(!iam.CLI_TOKEN_OWNER_ACTIONS?.includes?.(a), `${a} is open to a CLI token`);
    }
  });
});

describe("start: GitHub's authorize URL, and a state kept only as a hash", () => {
  it("points at github.com/login/oauth/authorize with this app, this callback, scope repo, and the state", () => {
    const s = r.ownerStart;
    assert.equal(s.status, 200);
    assert.equal(s.host, "github.com");
    assert.equal(s.path, "/login/oauth/authorize");
    assert.equal(s.client_id, "Iv1.probeclientid");
    assert.equal(s.redirect_uri, "https://sessiontwin.example/github/callback");
    assert.equal(s.scope, "repo");
    assert.equal(s.stateInUrlIsReturnedState, true);
    assert.equal(s.stateShape, true);
    assert.equal(s.secretInAuthUrl, false, "the client secret is in the URL the browser opens");
  });

  it("the state is bound to this company, this owner's address and user id, for ten minutes", () => {
    const s = r.ownerStart;
    assert.equal(s.rowStored, true);
    assert.equal(s.rowWorkspace, true);
    assert.equal(s.rowActor, "founder@example.com");
    assert.equal(s.rowUserId, "u-founder@example.com");
    assert.equal(s.expires_in, 600);
    assert.ok(s.rowTtlSeconds >= 598 && s.rowTtlSeconds <= 600, `ttl was ${s.rowTtlSeconds}s`);
  });

  it("the raw state is not in the database — only its hash", () => {
    assert.equal(r.ownerStart.rawStateStored, false);
  });
});

describe("callback: every state that is not theirs, now, once, is refused before GitHub is asked", () => {
  it("a state nobody minted (state mismatch) is github_oauth_state_unknown", () => {
    assert.equal(r.mismatch.status, 400);
    assert.equal(r.mismatch.reason, "github_oauth_state_unknown");
  });
  it("a malformed state is github_oauth_state_invalid", () => {
    assert.equal(r.malformed.status, 400);
    assert.equal(r.malformed.reason, "github_oauth_state_invalid");
  });
  it("no code is github_oauth_code_missing — and it does not burn the state", () => {
    assert.equal(r.noCode.status, 400);
    assert.equal(r.noCode.reason, "github_oauth_code_missing");
  });
  it("a member of the same company holding the state is refused owner_only", () => {
    assert.equal(r.memberCallback.status, 403);
    assert.equal(r.memberCallback.reason, "owner_only");
  });
  it("a machine credential holding the state is refused browser_owner_required", () => {
    assert.equal(r.cliCallback.status, 403);
    assert.equal(r.cliCallback.reason, "browser_owner_required");
  });
  it("another company's owner holding this company's state (non-owner of it) is refused", () => {
    assert.equal(r.otherOwnerCallback.status, 400);
    assert.equal(r.otherOwnerCallback.reason, "github_oauth_state_unknown",
      "a state is looked up only inside the caller's own company");
    assert.equal(r.otherOwnerCallbackNamingThisCompany.status, 403,
      "naming the victim's workspace_id must not reach the handler at all");
  });
  it("none of those refusals asked GitHub anything, and none burned their state", () => {
    assert.equal(r.exchangesDuringRefusals, 0);
    assert.equal(r.stateStillUsableAfterRefusals, true);
  });
  it("a replayed state is github_oauth_state_used, and GitHub is not asked again", () => {
    assert.equal(r.replay.status, 400);
    assert.equal(r.replay.reason, "github_oauth_state_used");
    assert.equal(r.replay.exchanges, 0);
  });
  it("an expired state is github_oauth_state_expired, and GitHub is not asked", () => {
    assert.equal(r.expired.status, 400);
    assert.equal(r.expired.reason, "github_oauth_state_expired");
    assert.equal(r.expired.exchanges, 0);
  });
  it("a state bound to another user id (the same address, another account) is github_oauth_state_not_yours", () => {
    assert.equal(r.notYours.status, 403);
    assert.equal(r.notYours.reason, "github_oauth_state_not_yours");
    assert.equal(r.notYours.exchanges, 0);
  });
});

describe("callback, theirs: the list comes back, and the token goes nowhere", () => {
  it("answers 200 with the repositories GitHub listed, registering none of them", () => {
    const c = r.ownerCallback;
    assert.equal(c.status, 200);
    assert.deepEqual(c.repos, ["maya/company-app", "maya/site"]);
    assert.equal(c.repositoriesRegistered, 0, "signing in registered a repository — only register_repo may");
  });

  it("the token is in no table, not in the response, and was revoked at GitHub", () => {
    const c = r.ownerCallback;
    assert.equal(c.tokenInAnyRow, false, "the GitHub token was persisted");
    NOTHING_LEAKED(c, "ownerCallback");
    assert.equal(c.token_stored, false);
    assert.equal(c.token_revoked, true);
    assert.equal(c.grant_revoked, true);
    assert.deepEqual(c.githubSequence, [
      "POST https://github.com/login/oauth/access_token",
      "GET https://api.github.com/user/repos",
      // Was …/token, which left the `repo` authorization on their account (F224).
      "DELETE https://api.github.com/applications/Iv1.probeclientid/grant",
    ], "exchange, list, revoke — in that order, and nothing else");
  });

  it("the state is spent", () => {
    assert.equal(r.ownerCallback.stateConsumed, true);
  });
});

describe("a code GitHub refuses", () => {
  it("is github_oauth_code_rejected with GitHub's error CODE named and its prose not relayed", () => {
    assert.equal(r.badCode.status, 400);
    assert.equal(r.badCode.reason, "github_oauth_code_rejected");
    assert.match(r.badCode.error, /bad_verification_code/);
    NOTHING_LEAKED(r.badCode, "badCode");
  });
  it("spends the state anyway: a state is finished once, whatever GitHub said", () => {
    assert.equal(r.badCode.stateSpent, true);
    assert.equal(r.badCodeRetry.reason, "github_oauth_state_used");
  });
});

describe("bounded, and loud when the table fails", () => {
  it(`at most ${oauth.GITHUB_OAUTH_MAX_LIVE_STATES} open sign-ins per company; the next is github_oauth_busy`, () => {
    assert.deepEqual(r.busy.firstStatuses, Array(oauth.GITHUB_OAUTH_MAX_LIVE_STATES).fill(200));
    assert.equal(r.busy.next.status, 429);
    assert.equal(r.busy.next.reason, "github_oauth_busy");
  });
  it("expired states stop counting, and the next start recycles one instead of adding a row", () => {
    assert.equal(r.busy.afterExpiry.status, 200);
    assert.equal(r.busy.otherRowsAfterRecycle, oauth.GITHUB_OAUTH_MAX_LIVE_STATES,
      "an expired row was left and a new one added — the table grows without bound");
    assert.equal(r.busy.recycledRowHoldsNewState, true);
    assert.equal(r.busy.recycledRowIsLive, true, "a recycled row kept its old consumed_at");
  });
  it("a state that cannot be saved is github_oauth_state_write_failed, not an authorize URL", () => {
    assert.equal(r.writeFailed.status, 500);
    assert.equal(r.writeFailed.reason, "github_oauth_state_write_failed");
  });
  it("a state that cannot be checked is github_oauth_state_read_failed, not a list", () => {
    assert.equal(r.readFailed.status, 500);
    assert.equal(r.readFailed.reason, "github_oauth_state_read_failed");
  });
});

describe("_shared/github-oauth-edge.ts, executed directly", () => {
  const who = { actor: "founder@example.com", userId: "u-1" };
  const live = { actor: who.actor, user_id: who.userId, consumed_at: null,
    expires_at: new Date(Date.now() + 60_000).toISOString() };

  it("classifies: unknown, used, not yours, expired — and a live match the UPDATE missed is still a refusal", () => {
    assert.equal(oauth.classifyUnusableState(null, who).reason, "github_oauth_state_unknown");
    assert.equal(oauth.classifyUnusableState({ ...live, consumed_at: "2026-09-27T00:00:00Z" }, who).reason,
      "github_oauth_state_used");
    assert.equal(oauth.classifyUnusableState({ ...live, user_id: "u-2" }, who).reason, "github_oauth_state_not_yours");
    assert.equal(oauth.classifyUnusableState({ ...live, actor: "x@y.z" }, who).reason, "github_oauth_state_not_yours");
    assert.equal(oauth.classifyUnusableState({ ...live, expires_at: "2020-01-01T00:00:00Z" }, who).reason,
      "github_oauth_state_expired");
    assert.equal(oauth.classifyUnusableState({ ...live, expires_at: "garbage" }, who).reason,
      "github_oauth_state_expired", "an unreadable expiry is expired, never live");
    const raced = oauth.classifyUnusableState(live, who);
    assert.equal(raced.ok, false);
    assert.equal(raced.reason, "github_oauth_state_not_consumed");
  });

  it("the exchange names an unreachable GitHub and an unusable answer, and never returns a token in a refusal", async () => {
    const opts = { clientId: "id", clientSecret: "s", code: "c0de0123", redirectUri: "https://x/github/callback" };
    const down = await oauth.exchangeGithubCode(opts, async () => { throw new Error("ECONNRESET"); });
    assert.equal(down.reason, "github_unreachable");
    const html = await oauth.exchangeGithubCode(opts, async () => new Response("<html>", { status: 502 }));
    assert.equal(html.reason, "github_response_unusable");
    const weird = await oauth.exchangeGithubCode(opts, async () =>
      new Response(JSON.stringify({ access_token: "has spaces in it, not a token" }), { status: 200 }));
    assert.equal(weird.ok, false, "a token of the wrong shape was accepted");
    assert.ok(!JSON.stringify(weird).includes("has spaces"), "the refusal quoted what GitHub sent");
  });

  it("revoke is true only on 204, false otherwise, null when GitHub cannot be reached", async () => {
    const o = { clientId: "id", clientSecret: "s", token: "gho_" + "x".repeat(36) };
    assert.equal(await oauth.revokeGithubGrant(o, async () => new Response(null, { status: 204 })), true);
    assert.equal(await oauth.revokeGithubGrant(o, async () => new Response("{}", { status: 404 })), false);
    assert.equal(await oauth.revokeGithubGrant(o, async () => { throw new Error("down"); }), null);
  });

  it("the state is 32 random bytes, and its hash is domain-separated SHA-256 hex", async () => {
    const a = oauth.mintOAuthState();
    const b = oauth.mintOAuthState();
    assert.match(a, /^stgh_[0-9a-f]{64}$/);
    assert.notEqual(a, b);
    const h = await oauth.hashOAuthState(a);
    assert.match(h, /^[0-9a-f]{64}$/);
    assert.notEqual(h, a.slice(5), "the hash is the state itself");
  });

  it("the requested scope is exactly ['repo'] — no read:user, nothing to write hooks or orgs", () => {
    assert.deepEqual([...oauth.GITHUB_OAUTH_SCOPES], ["repo"]);
    const u = new URL(oauth.buildGithubAuthorizeUrl({ clientId: "id", redirectUri: "https://x/github/callback", state: "s" }));
    assert.equal(u.searchParams.get("scope"), "repo");
  });
});

describe("the migration: a hash, a company, a person, ten minutes, once — and no token column", () => {
  const sql = MIGRATION.replace(/^\s*--.*$/gm, "");
  it("is a tenant table that cascades with its company, and TENANT_TABLES names it", () => {
    assert.match(sql, /workspace_id\s+uuid not null references public\.workspaces \(id\) on delete cascade/);
    assert.ok(iso.TENANT_TABLES.includes("github_oauth_states"));
  });
  it("stores a unique 64-hex hash, the actor and the user id", () => {
    assert.match(sql, /state_hash\s+text not null unique/);
    assert.match(sql, /check \(state_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
    assert.match(sql, /actor\s+text not null/);
    assert.match(sql, /user_id\s+text not null check \(char_length\(user_id\) between 1 and 128\)/);
  });
  it("has no column that could hold a GitHub token", () => {
    assert.doesNotMatch(sql, /token/i, "a column named like a token exists on the state table");
  });
  it("is RLS deny-all for anon and authenticated", () => {
    assert.match(sql, /enable row level security/);
    assert.match(sql, /revoke all on table public\.github_oauth_states from public, anon, authenticated/);
  });
});
