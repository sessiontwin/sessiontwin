/**
 * `_shared/github-repos-edge.ts` — the list half of "pick company repos from a
 * list" on the plane that has no GitHub sign-in. This names every refusal it
 * can emit, which is what
 * `every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs` requires of a
 * NEW refusal, and checks the contract stated in the module's own header
 * comment: the token is an argument only (never stored, never logged, never
 * echoed), four fields per repository and nothing from inside one, a failure
 * on any page refuses the whole call, and the page budget stays under the
 * browser's edge-call deadline.
 *
 * No test here reaches GitHub: every call goes through an injected `fetchImpl`
 * that records what it was asked and never resolves a real network request.
 */
import { test } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EDGE_PATH = join(ROOT, "functions/_shared/github-repos-edge.ts");
const { listGithubRepos } = await import(pathToFileURL(EDGE_PATH).href);

/* The page budget is module-private (exporting it only for a test would add
 * three SELF-ONLY exports), so it is read from the source it lives in. */
const EDGE_SRC = readFileSync(EDGE_PATH, "utf8");
const constant = (name) => {
  const m = EDGE_SRC.match(new RegExp(`const ${name} = ([0-9_]+);`));
  assert.ok(m, `HARNESS: ${name} not found in github-repos-edge.ts`);
  return Number(m[1].replace(/_/g, ""));
};
const GITHUB_REPOS_PER_PAGE = constant("GITHUB_REPOS_PER_PAGE");
const GITHUB_REPOS_MAX_PAGES = constant("GITHUB_REPOS_MAX_PAGES");
const GITHUB_REPOS_PAGE_TIMEOUT_MS = constant("GITHUB_REPOS_PAGE_TIMEOUT_MS");

const TOKEN = "github_pat_" + "A1b2C3d4E5f6G7h8I9j0_kLmNoPqRsTuVwXyZ";

function res(status, body, headers = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(text, { status, headers });
}

function recorder(answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  };
  return { calls, fetchImpl };
}

const repoRow = (i, extra = {}) => ({
  full_name: `acme/repo-${i}`,
  default_branch: "main",
  private: i % 2 === 0,
  pushed_at: "2026-09-20T10:00:00Z",
  description: "must never be relayed",
  ...extra,
});

function assertNoToken(value) {
  assert.equal(JSON.stringify(value).includes(TOKEN), false, "the token leaked into a result");
}

describe("a pasted token lists repositories and is kept nowhere", () => {
  test("the budget answers before the browser gives up (60 s)", () => {
    assert.ok(GITHUB_REPOS_MAX_PAGES * GITHUB_REPOS_PAGE_TIMEOUT_MS < 60_000);
  });

  test("github_token_required — nothing usable pasted, GitHub never asked", async () => {
    for (const bad of [undefined, null, "", "   ", 42, "short", "ghp_has space inside_xxxxxxxx", "Bearer ghp_abcdefghijklmnopqrstuvwxyz", "ghp_abc\nX-Evil: 1"]) {
      const { calls, fetchImpl } = recorder([res(200, [])]);
      const out = await listGithubRepos(bad, fetchImpl);
      assert.equal(out.ok, false);
      assert.equal(out.status, 400);
      assert.equal(out.reason, "github_token_required");
      assert.equal(calls.length, 0, `GitHub was asked with ${JSON.stringify(bad)}`);
    }
  });

  test("github_token_rejected — 401, and 403 with rate limit remaining", async () => {
    for (const [status, headers] of [[401, {}], [403, { "x-ratelimit-remaining": "4999" }], [403, {}]]) {
      const { fetchImpl } = recorder([res(status, { message: "Bad credentials " + TOKEN }, headers)]);
      const out = await listGithubRepos(TOKEN, fetchImpl);
      assert.equal(out.ok, false);
      assert.equal(out.reason, "github_token_rejected");
      assert.equal(out.status, 400, "never 401 — that would read as this plane refusing their session");
      assert.equal(out.github_status, status);
      assert.equal(out.error.includes("Bad credentials"), false, "GitHub's prose is not relayed");
      assertNoToken(out);
    }
  });

  test("github_rate_limited — 403 with 0 remaining, and 429, with the reset GitHub stated", async () => {
    const reset = 1790000000;
    {
      const { fetchImpl } = recorder([res(403, {}, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) })]);
      const out = await listGithubRepos(TOKEN, fetchImpl);
      assert.equal(out.reason, "github_rate_limited");
      assert.equal(out.status, 429);
      assert.equal(out.resets_at, new Date(reset * 1000).toISOString());
      assert.ok(out.error.includes(out.resets_at));
    }
    {
      const { fetchImpl } = recorder([res(429, {})]);
      const out = await listGithubRepos(TOKEN, fetchImpl);
      assert.equal(out.reason, "github_rate_limited");
      assert.equal("resets_at" in out, false, "no reset header, no invented reset time");
    }
  });

  /* GitHub's SECONDARY (abuse) limit answers 403 with requests still remaining
   * on the primary budget. Reporting that as "GitHub refused this token … may be
   * expired, revoked" sends them to revoke a token that works. */
  test("a secondary / abuse rate limit is a rate limit, not a rejected token", async () => {
    const cases = [
      ["retry-after header", res(403, { message: "whatever" }, { "x-ratelimit-remaining": "4990", "retry-after": "60" })],
      ["secondary message", res(403, { message: "You have exceeded a secondary rate limit. " + TOKEN }, { "x-ratelimit-remaining": "4990" })],
      ["abuse message", res(403, { message: "You have triggered an abuse detection mechanism." })],
    ];
    for (const [label, answer] of cases) {
      const { fetchImpl } = recorder([answer]);
      const before = Date.now();
      const out = await listGithubRepos(TOKEN, fetchImpl);
      assert.equal(out.ok, false, label);
      assert.equal(out.reason, "github_rate_limited", `${label}: reported as ${out.reason}`);
      assert.equal(out.status, 429, label);
      assert.equal(out.github_status, 403, label);
      assert.doesNotMatch(out.error, /refused this token|expired|revoked/, `${label}: blames the token`);
      assert.equal(out.error.includes("secondary rate limit"), false, `${label}: GitHub's prose relayed`);
      assertNoToken(out);
      if (label === "retry-after header") {
        const at = Date.parse(out.resets_at);
        assert.ok(at >= before + 60_000 && at <= Date.now() + 60_000, "retry-after is seconds from now");
      }
    }
  });

  test("github_unreachable — no HTTP answer at all", async () => {
    const { fetchImpl } = recorder([new TypeError("network down")]);
    const out = await listGithubRepos(TOKEN, fetchImpl);
    assert.equal(out.reason, "github_unreachable");
    assert.equal(out.status, 502);
    assertNoToken(out);
  });

  test("github_response_unusable — 5xx, a redirect, a non-list, unparseable JSON", async () => {
    for (const answer of [res(500, {}), res(302, "", { location: "https://evil.example/" }), res(200, { message: "not a list" }), res(200, "{not json")]) {
      const { fetchImpl } = recorder([answer]);
      const out = await listGithubRepos(TOKEN, fetchImpl);
      assert.equal(out.ok, false);
      assert.equal(out.reason, "github_response_unusable");
      assert.equal(out.status, 502);
    }
  });

  test("zero repositories is a stated fact, not a failure", async () => {
    const { calls, fetchImpl } = recorder([res(200, [])]);
    const out = await listGithubRepos(TOKEN, fetchImpl);
    // `order_moved` added by audit F226: one page, so the order cannot have moved.
    assert.deepEqual(out, { ok: true, repos: [], truncated: false, unreadable: 0, order_moved: false });
    assert.equal(calls.length, 1);
  });

  test("the request: fixed origin, bearer header, no redirects, a deadline", async () => {
    const { calls, fetchImpl } = recorder([res(200, [repoRow(1)])]);
    await listGithubRepos(`  ${TOKEN}  `, fetchImpl);
    const { url, init } = calls[0];
    assert.equal(url, `https://api.github.com/user/repos?per_page=${GITHUB_REPOS_PER_PAGE}&page=1&sort=pushed`);
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`, "trimmed, and only in the header");
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal, "every page carries a deadline");
  });

  test("pages until a short page, four fields per row, nothing else", async () => {
    const page1 = Array.from({ length: GITHUB_REPOS_PER_PAGE }, (_, i) => repoRow(i));
    const page2 = [repoRow(500), repoRow(501)];
    const { calls, fetchImpl } = recorder([res(200, page1), res(200, page2)]);
    const out = await listGithubRepos(TOKEN, fetchImpl);
    assert.equal(out.ok, true);
    assert.equal(calls.length, 2);
    assert.match(calls[1].url, /&page=2&/);
    assert.equal(out.repos.length, GITHUB_REPOS_PER_PAGE + 2);
    assert.equal(out.truncated, false);
    assert.deepEqual(Object.keys(out.repos[0]).sort(), ["default_branch", "full_name", "private", "pushed_at"]);
    assert.equal(JSON.stringify(out).includes("must never be relayed"), false);
  });

  test("the page ceiling is SAID, never a quiet stop", async () => {
    let n = 0;
    const full = () => res(200, Array.from({ length: GITHUB_REPOS_PER_PAGE }, () => repoRow(n++)));
    const { calls, fetchImpl } = recorder([full]);
    const out = await listGithubRepos(TOKEN, fetchImpl);
    assert.equal(calls.length, GITHUB_REPOS_MAX_PAGES);
    assert.equal(out.truncated, true);
    assert.equal(out.repos.length, GITHUB_REPOS_MAX_PAGES * GITHUB_REPOS_PER_PAGE);
  });

  test("a failure on a later page refuses the whole call — no partial list posing as all", async () => {
    const page1 = Array.from({ length: GITHUB_REPOS_PER_PAGE }, (_, i) => repoRow(i));
    const { fetchImpl } = recorder([res(200, page1), new TypeError("reset")]);
    const out = await listGithubRepos(TOKEN, fetchImpl);
    assert.equal(out.ok, false);
    assert.equal(out.reason, "github_unreachable");
    assert.equal("repos" in out, false);
  });

  test("nothing guessed: absent fields are null, bad names counted, duplicates folded", async () => {
    const { fetchImpl } = recorder([res(200, [
      { full_name: "acme/app" },
      { full_name: "ACME/app", private: true },
      { full_name: "../.." },
      { full_name: 7 },
      null,
      { full_name: "acme/web", default_branch: "  trunk ", private: "yes", pushed_at: "not a date" },
    ])]);
    const out = await listGithubRepos(TOKEN, fetchImpl);
    assert.equal(out.ok, true);
    assert.deepEqual(out.repos, [
      { full_name: "acme/app", default_branch: null, private: null, pushed_at: null },
      { full_name: "acme/web", default_branch: "trunk", private: null, pushed_at: null },
    ]);
    assert.equal(out.unreadable, 3);
  });
});

describe("the handler: gated first, writes nothing, and owner-only by name", () => {
  const SRC = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
  const IAM = readFileSync(join(ROOT, "functions/_shared/iam.ts"), "utf8");

  test("requireOwner runs before GitHub is asked, and the body writes no row", () => {
    const at = SRC.indexOf('if (action === "github_repos") {');
    assert.ok(at > 0, "the github_repos handler is gone");
    const end = SRC.indexOf("\n    if (action === ", at + 10);
    const body = SRC.slice(at, end);
    const gate = body.indexOf("requireOwner(auth, action, workspace)");
    const call = body.indexOf("listGithubRepos(body.token)");
    assert.ok(gate > 0 && call > gate, "the gate must precede the GitHub call");
    assert.doesNotMatch(body, /\.(insert|update|upsert|delete)\(/, "a token read must write nothing");
    assert.doesNotMatch(body, /console\./, "nothing in this handler logs");
  });

  test("github_repos is owner-only and no machine credential holds it", () => {
    const list = (name) => {
      const m = IAM.match(new RegExp(`${name} = Object\\.freeze\\(\\[([\\s\\S]*?)\\] as const\\)`));
      assert.ok(m, `HARNESS: ${name} not found`);
      return new Set([...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]));
    };
    assert.equal(list("OWNER_ONLY_WORKSPACE_ACTIONS").has("github_repos"), true);
    assert.equal(list("SERVICE_TOKEN_OWNER_ACTIONS").has("github_repos"), false);
    assert.equal(list("CLI_TOKEN_OWNER_ACTIONS").has("github_repos"), false);
  });

  /* The list membership above is read from source. This runs the gate itself
   * (iam.ts imports under Node), so "a member is refused" is executed here and
   * does not rest only on the Deno probe, which cannot run on a machine
   * without Deno. What stays NOT_MEASURED here: the Deno.serve handler. */
  test("requireOwner, executed: owner passes; member, CLI token and service token are refused", async () => {
    const { requireOwner } = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);
    const workspace = {
      id: "ws-1",
      owner_email: "owner@example.com",
      member_emails: ["owner@example.com", "member@example.com"],
    };
    const auth = (mode, email) => ({ mode, email, workspace, scopes: ["workspace:read", "workspace:write"] });
    assert.equal(requireOwner(auth("user_jwt", "owner@example.com"), "github_repos", workspace).ok, true);
    for (const [mode, email] of [["user_jwt", "member@example.com"], ["cli_token", "owner@example.com"], ["service_token", "owner@example.com"]]) {
      const r = requireOwner(auth(mode, email), "github_repos", workspace);
      assert.equal(r.ok, false, `${mode} ${email} was let through github_repos`);
      assert.equal(r.status, 403);
    }
  });
});
