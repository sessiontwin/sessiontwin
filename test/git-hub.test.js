import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRemoteUrl, normalizeFullName } from "../base44/shared/git-remote.js";
import {
  encryptGitToken,
  decryptGitToken,
  gitConnectionTokenContext,
  tokenPrefix,
} from "../base44/shared/git-token.js";
import { isRepoAllowedForWorkspace } from "../base44/shared/github-allow.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("GitConnection entity RLS is service-role only (no member ciphertext)", () => {
  const row = JSON.parse(readFileSync(join(ROOT, "base44/entities/GitConnection.json"), "utf8"));
  assert.equal(row.rls.create, false);
  assert.equal(row.rls.update, false);
  assert.equal(row.rls.read, false);
  assert.equal(row.rls.delete, false);
});

test("MailConnection entity RLS is service-role only (no member ciphertext)", () => {
  const row = JSON.parse(readFileSync(join(ROOT, "base44/entities/MailConnection.json"), "utf8"));
  assert.equal(row.rls.read, false);
  assert.equal(row.rls.create, false);
});

test("git token encrypt requires secret outside test/dev", async () => {
  const prevNode = process.env.NODE_ENV;
  const prevGit = process.env.GIT_TOKEN_ENCRYPTION_SECRET;
  const prevOauth = process.env.OAUTH_JWT_SECRET;
  const prevAllow = process.env.ALLOW_DEV_GIT_TOKEN_KEY;
  try {
    delete process.env.GIT_TOKEN_ENCRYPTION_SECRET;
    delete process.env.OAUTH_JWT_SECRET;
    delete process.env.ALLOW_DEV_GIT_TOKEN_KEY;
    process.env.NODE_ENV = "production";
    await assert.rejects(
      () => encryptGitToken("ghp_x", gitConnectionTokenContext({ workspace_id: "ws-1" })),
      /GIT_TOKEN_ENCRYPTION_SECRET/,
    );
  } finally {
    if (prevNode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNode;
    if (prevGit === undefined) delete process.env.GIT_TOKEN_ENCRYPTION_SECRET;
    else process.env.GIT_TOKEN_ENCRYPTION_SECRET = prevGit;
    if (prevOauth === undefined) delete process.env.OAUTH_JWT_SECRET;
    else process.env.OAUTH_JWT_SECRET = prevOauth;
    if (prevAllow === undefined) delete process.env.ALLOW_DEV_GIT_TOKEN_KEY;
    else process.env.ALLOW_DEV_GIT_TOKEN_KEY = prevAllow;
  }
});

test("Repository entity RLS matches workspace pattern", () => {
  const row = JSON.parse(readFileSync(join(ROOT, "base44/entities/Repository.json"), "utf8"));
  assert.equal(row.rls.create, false);
  assert.ok(row.properties.full_name);
  assert.ok(existsSync(join(ROOT, "base44/entities/Repository.json")));
});

test("parseRemoteUrl handles https and scp", () => {
  assert.equal(parseRemoteUrl("https://github.com/acme/widget.git"), "acme/widget");
  assert.equal(parseRemoteUrl("git@github.com:Acme/Widget.git"), "acme/widget");
  assert.equal(normalizeFullName("Acme/Widget"), "acme/widget");
});

test("git token encrypt round-trip", async () => {
  const prev = process.env.ALLOW_DEV_GIT_TOKEN_KEY;
  process.env.ALLOW_DEV_GIT_TOKEN_KEY = "1";
  try {
    const ctx = gitConnectionTokenContext({ workspace_id: "ws-1" });
    const enc = await encryptGitToken("ghp_testtoken1234567890", ctx);
    const plain = await decryptGitToken(enc.token_ciphertext, enc.token_iv, ctx);
    assert.equal(plain, "ghp_testtoken1234567890");
    assert.match(tokenPrefix("ghp_testtoken1234567890"), /^ghp_test/);
  } finally {
    if (prev === undefined) delete process.env.ALLOW_DEV_GIT_TOKEN_KEY;
    else process.env.ALLOW_DEV_GIT_TOKEN_KEY = prev;
  }
});

test("isRepoAllowedForWorkspace checks registry", async () => {
  const prev = process.env.ALLOW_ANY_GITHUB_REPO;
  delete process.env.GITHUB_ALLOWED_REPOS;
  delete process.env.ALLOW_ANY_GITHUB_REPO;

  const sr = {
    entities: {
      Repository: {
        async filter(q) {
          if (q.workspace_id === "ws1" && q.full_name === "acme/app" && q.status === "active") {
            return [{ id: "repo-1" }];
          }
          return [];
        },
      },
    },
  };

  assert.equal(await isRepoAllowedForWorkspace(sr, "ws1", "acme/app"), true);
  assert.equal(await isRepoAllowedForWorkspace(sr, "ws1", "other/thing"), false);

  if (prev === undefined) delete process.env.ALLOW_ANY_GITHUB_REPO;
  else process.env.ALLOW_ANY_GITHUB_REPO = prev;
});
