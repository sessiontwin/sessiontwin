/**
 * THE SPA HALF OF THE REPOSITORY PICKER ON THE SUPABASE PLANE.
 *
 * `supabase/test/a-pasted-token-lists-and-is-kept-nowhere.test.mjs` pins the
 * server half (`_shared/github-repos-edge.ts`). Nothing pinned the half a
 * founder touches: `fetchGithubRepos` in src/lib/os-api.js and the token picker
 * in src/pages/OnboardingSetup.jsx. This does, for the four promises the page
 * makes on screen:
 *
 *   - the token goes in ONE request, to `workspace` / `github_repos`, and
 *     nowhere else;
 *   - it is cleared from the page whatever GitHub answered;
 *   - an answer with no `repos` array is an error — never rendered as "GitHub
 *     listed no repositories", a sentence reserved for a list GitHub sent empty;
 *   - picking a row fills owner/name and registers nothing; `register_repo` is
 *     still their press of the same button as typing.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { fetchGithubRepos } from "../src/lib/os-api.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = readFileSync(join(ROOT, "src/pages/OnboardingSetup.jsx"), "utf8");

/** Code with the prose removed, so no assertion can match a comment. */
const codeOf = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\/.*$/gm, "");

function listFn() {
  const at = SETUP.indexOf("async function listReposWithToken");
  assert.ok(at > 0, "HARNESS: listReposWithToken was not found");
  const end = SETUP.indexOf("\n  }\n", at);
  assert.ok(end > at, "HARNESS: could not bound listReposWithToken");
  return codeOf(SETUP.slice(at, end));
}

function capturingClient(answer = { ok: true, repos: [] }) {
  const sent = [];
  return {
    sent,
    functions: {
      invoke: async (name, body) => {
        sent.push({ name, body });
        return { data: answer, error: null };
      },
    },
  };
}

describe("fetchGithubRepos — one request, the token in it, nothing else", () => {
  it("posts github_repos to workspace with the workspace id and the token", async () => {
    const c = capturingClient({ ok: true, repos: [{ full_name: "acme/app" }] });
    const out = await fetchGithubRepos(c, "ws-1", "github_pat_abc");
    assert.equal(c.sent.length, 1, "the listing made more or fewer than one call");
    assert.equal(c.sent[0].name, "workspace");
    assert.deepEqual(c.sent[0].body, { action: "github_repos", workspace_id: "ws-1", token: "github_pat_abc" });
    assert.deepEqual(out, { ok: true, repos: [{ full_name: "acme/app" }] }, "the answer was reshaped on the way back");
  });

  it("a refusal comes back as the server said it, not as an empty list", async () => {
    const refusal = { ok: false, reason: "github_rate_limited", error: "GitHub's rate limit for this token is used up." };
    const out = await fetchGithubRepos(capturingClient(refusal), "ws-1", "github_pat_abc");
    assert.deepEqual(out, refusal);
  });
});

describe("the token picker in OnboardingSetup.jsx", () => {
  it("an answer with no repos array throws — it is never turned into []", () => {
    const fn = listFn();
    assert.doesNotMatch(fn, /Array\.isArray\(res\?\.repos\)\s*\?\s*res\.repos\s*:\s*\[\]/,
      "a malformed success is being rendered as 'GitHub listed no repositories'");
    assert.match(fn, /if\s*\(\s*!Array\.isArray\(res\?\.repos\)\)\s*\{\s*throw new Error\(/,
      "no refusal for an answer that carries no repos array");
  });

  it("the token is cleared in finally, whatever GitHub answered", () => {
    const fn = listFn();
    const fin = fn.indexOf("finally");
    assert.ok(fin > 0, "listReposWithToken has no finally");
    assert.match(fn.slice(fin), /setListToken\(""\)/, "the token outlives the request on a failure path");
    assert.match(fn, /fetchGithubRepos\(client, workspaceId, listToken\.trim\(\)\)/);
  });

  it("listing registers nothing", () => {
    assert.doesNotMatch(listFn(), /register_repo|registerRepo|invoke\(/, "the list handler writes");
  });

  it("the token field is a password field, and picking a row only fills owner/name", () => {
    const code = codeOf(SETUP);
    assert.match(code, /id="gh-list-token"[\s\S]{0,120}type="password"/, "the token field echoes the token on screen");
    const pick = code.indexOf("tokenShown.map(");
    assert.ok(pick > 0, "HARNESS: the picker rows were not found");
    const row = code.slice(pick, code.indexOf("</button>", pick));
    assert.match(row, /type="button"/, "a picker row would submit the register form");
    assert.match(row, /onClick=\{\(\) => setRepoName\(r\.full_name\)\}/, "picking does something other than fill owner/name");
  });
});
