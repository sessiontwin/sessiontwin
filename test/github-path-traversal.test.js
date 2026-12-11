// The repo allowlist is not an allowlist if `path` can leave the repo.
//
// `repo/entry.js:14` promises: "Confused-deputy guard: platform GITHUB_TOKEN only
// touches GITHUB_ALLOWED_REPOS". The guard normalised and checked `repo` — and then
// interpolated `path`, `branch` and `sha` into the URL raw. `new URL()` and `fetch`
// resolve `..` segments, so
//
//     /repos/acme/allowed/contents/../../../victim-org/private-repo/contents/.env
//
// is sent as `/repos/victim-org/private-repo/contents/.env`, with the platform PAT
// attached. The allowlist passed — `repo` really was `acme/allowed` — and the request
// went somewhere else entirely. `readFile` returned any private file the token could
// see; `writeFile`'s PUT committed into any repo it could write, which is arbitrary
// code execution in that repository's CI; `"../../../../user/repos"` enumerated the
// token's entire reach.
//
// Found by adversarial audit 2026-08-09. Fixed with `ghPath`/`ghRef` at every
// interpolation site plus `assertUrlIsLiteral()` in `call()`, the choke point, so a
// future call site that forgets the helpers still cannot escape.
//
// These tests stub `fetch` and assert the request is refused BEFORE it is made — a
// traversal that throws after the token has already left the process is not a fix.

import { test, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFile, writeFile, headSha, checksFor } from "../base44/shared/github.js";

const ALLOWED = "acme/allowed";
let fetchCalls;
let savedFetch;
let savedToken;

beforeEach(() => {
  fetchCalls = [];
  savedFetch = globalThis.fetch;
  savedToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "github_pat_test";
  globalThis.fetch = async (url) => {
    fetchCalls.push(String(url));
    return {
      ok: true,
      status: 200,
      // A superset covering every shape these helpers read, so a test that reaches
      // fetch fails on its assertion rather than on the stub.
      json: async () => ({
        type: "file", encoding: "base64", content: btoa("x"), sha: "s", path: "p",
        object: { sha: "abc123" }, check_runs: [], commit: {},
      }),
      text: async () => "",
    };
  };
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  if (savedToken === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = savedToken;
});

const TRAVERSALS = [
  "../../../victim-org/private-repo/contents/.env",
  "../../../../user/repos",
  "..",
  "a/../../b",
  "./x",
  "a//b",
  "/etc/passwd",
];

describe("a path cannot escape the allowlisted repository", () => {
  for (const path of TRAVERSALS) {
    test(`readFile refuses ${JSON.stringify(path)} without calling fetch`, async () => {
      await assert.rejects(() => readFile(ALLOWED, path));
      assert.equal(fetchCalls.length, 0,
        `a request was sent for ${path}: ${fetchCalls[0]} — the token left the process`);
    });

    // Signature is positional: writeFile(repo, path, content, branch, message).
    test(`writeFile refuses ${JSON.stringify(path)} and never PUTs outside the repo`, async () => {
      await assert.rejects(() => writeFile(ALLOWED, path, "x", "b", "m"));
      for (const u of fetchCalls) {
        assert.ok(
          new URL(u).pathname.startsWith(`/repos/${ALLOWED}/`),
          `a request escaped the allowlisted repo: ${u}`,
        );
      }
    });
  }

  test("an ordinary nested path still works and stays inside the repo", async () => {
    await readFile(ALLOWED, "src/lib/thing.js");
    assert.equal(fetchCalls.length, 1);
    assert.equal(
      new URL(fetchCalls[0]).pathname,
      `/repos/${ALLOWED}/contents/src/lib/thing.js`,
    );
  });

  test("a path with characters needing encoding is encoded, not rejected", async () => {
    await readFile(ALLOWED, "docs/a file & more.md");
    const p = new URL(fetchCalls[0]).pathname;
    assert.ok(p.startsWith(`/repos/${ALLOWED}/contents/docs/`), p);
    assert.ok(!p.includes(" "), `space left unencoded: ${p}`);
  });
});

describe("a ref cannot inject query parameters or escape the path", () => {
  test("headSha encodes a branch containing a slash", async () => {
    await headSha(ALLOWED, "feature/x");
    const u = new URL(fetchCalls[0]);
    assert.equal(u.pathname, `/repos/${ALLOWED}/git/ref/heads/feature%2Fx`,
      "an unencoded slash silently addresses a different ref");
  });

  // A ref is *encoded*, not rejected — `../../x` becomes `..%2F..%2Fx`, a single
  // (nonexistent) ref name inside the repo. GitHub answers 404; nothing escapes. That
  // is the security property, so it is what is asserted. Rejecting would also be
  // defensible, but encoding is what the code does and the test must say so.
  test("a traversing branch is encoded, and the request stays inside the repo", async () => {
    await headSha(ALLOWED, "../../../../user/repos").catch(() => {});
    assert.ok(fetchCalls.length > 0, "expected the encoded request to be attempted");
    for (const u of fetchCalls) {
      const p = new URL(u).pathname;
      assert.ok(p.startsWith(`/repos/${ALLOWED}/`), `escaped the repo: ${p}`);
      assert.ok(!p.includes("/user/repos"), `traversal survived encoding: ${p}`);
    }
  });

  test("checksFor cannot smuggle extra path segments through sha", async () => {
    globalThis.fetch = async (url) => {
      fetchCalls.push(String(url));
      return { ok: true, status: 200, json: async () => ({ check_runs: [], commit: {} }), text: async () => "" };
    };
    await checksFor(ALLOWED, "abc/../../../victim/private").catch(() => {});
    for (const u of fetchCalls) {
      assert.ok(
        new URL(u).pathname.startsWith(`/repos/${ALLOWED}/`),
        `checksFor escaped the repo: ${u}`,
      );
    }
  });
});
