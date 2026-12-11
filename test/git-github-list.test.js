import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { githubListUserRepos } from "../base44/shared/git-github.js";

describe("githubListUserRepos", () => {
  it("maps GitHub payload and stops on short page", async () => {
    const calls = [];
    mock.method(globalThis, "fetch", async (url) => {
      calls.push(String(url));
      return {
        ok: true,
        async json() {
          return [
            {
              full_name: "Acme/App",
              private: true,
              default_branch: "main",
              description: "hello",
            },
          ];
        },
      };
    });
    try {
      const repos = await githubListUserRepos("tok", { perPage: 50, maxPages: 3 });
      assert.equal(repos.length, 1);
      assert.equal(repos[0].full_name, "acme/app");
      assert.equal(repos[0].private, true);
      assert.equal(calls.length, 1);
    } finally {
      mock.restoreAll();
    }
  });
});
