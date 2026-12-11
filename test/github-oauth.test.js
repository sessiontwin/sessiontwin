import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildGitHubAuthUrl,
  signGitHubOAuthState,
  verifyGitHubOAuthState,
  githubRedirectUri,
  githubOAuthConfigured,
} from "../base44/shared/github-oauth.js";

test("githubRedirectUri builds callback path", () => {
  assert.equal(githubRedirectUri("https://sessiontwin.ai"), "https://sessiontwin.ai/github/callback");
  assert.equal(githubRedirectUri("http://localhost:5173"), "http://localhost:5173/github/callback");
});

test("buildGitHubAuthUrl includes repo scope", () => {
  const url = buildGitHubAuthUrl({
    clientId: "Iv1.example",
    redirectUri: "https://sessiontwin.ai/github/callback",
    state: "signed-state",
  });
  const u = new URL(url);
  assert.equal(u.hostname, "github.com");
  assert.match(u.searchParams.get("scope") || "", /repo/);
  assert.match(u.searchParams.get("scope") || "", /read:user/);
  assert.equal(u.searchParams.get("state"), "signed-state");
});

test("sign and verify GitHub OAuth state JWT", async () => {
  process.env.GIT_TOKEN_ENCRYPTION_SECRET = "test-oauth-secret";
  const state = await signGitHubOAuthState({
    workspaceId: "ws-test",
    email: "Founder@Co.com",
    origin: "http://localhost:5173",
  });
  const payload = await verifyGitHubOAuthState(state, { email: "founder@co.com" });
  assert.equal(payload.ws, "ws-test");
  assert.equal(payload.email, "founder@co.com");
  assert.equal(payload.origin, "http://localhost:5173");
  delete process.env.GIT_TOKEN_ENCRYPTION_SECRET;
});

test("verifyGitHubOAuthState rejects email mismatch", async () => {
  process.env.GIT_TOKEN_ENCRYPTION_SECRET = "test-oauth-secret";
  const state = await signGitHubOAuthState({
    workspaceId: "ws-test",
    email: "a@co.com",
    origin: "http://localhost:5173",
  });
  await assert.rejects(
    () => verifyGitHubOAuthState(state, { email: "b@co.com" }),
    /email mismatch/,
  );
  delete process.env.GIT_TOKEN_ENCRYPTION_SECRET;
});

test("githubOAuthConfigured reflects env vars", () => {
  delete process.env.GITHUB_CLIENT_ID;
  delete process.env.GITHUB_CLIENT_SECRET;
  assert.equal(githubOAuthConfigured(), false);
  process.env.GITHUB_CLIENT_ID = "id";
  process.env.GITHUB_CLIENT_SECRET = "secret";
  assert.equal(githubOAuthConfigured(), true);
  delete process.env.GITHUB_CLIENT_ID;
  delete process.env.GITHUB_CLIENT_SECRET;
});

test("githubPatHarnessAllowed is fail-closed in production", async () => {
  const { githubPatHarnessAllowed } = await import("../base44/shared/github-oauth.js");
  const prevAllow = process.env.ALLOW_GITHUB_PAT;
  const prevEnv = process.env.NODE_ENV;
  delete process.env.ALLOW_GITHUB_PAT;
  process.env.NODE_ENV = "production";
  assert.equal(githubPatHarnessAllowed(), false);
  process.env.ALLOW_GITHUB_PAT = "1";
  assert.equal(githubPatHarnessAllowed(), true);
  if (prevAllow === undefined) delete process.env.ALLOW_GITHUB_PAT;
  else process.env.ALLOW_GITHUB_PAT = prevAllow;
  if (prevEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prevEnv;
});
