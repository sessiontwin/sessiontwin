import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildGmailAuthUrl,
  signGmailOAuthState,
  verifyGmailOAuthState,
  gmailRedirectUri,
  googleOAuthConfigured,
} from "../base44/shared/gmail-oauth.js";

test("gmailRedirectUri builds callback path", () => {
  assert.equal(gmailRedirectUri("https://sessiontwin.ai"), "https://sessiontwin.ai/gmail/callback");
  assert.equal(gmailRedirectUri("http://localhost:5173"), "http://localhost:5173/gmail/callback");
});

test("buildGmailAuthUrl includes offline consent params", () => {
  const url = buildGmailAuthUrl({
    clientId: "client-id.apps.googleusercontent.com",
    redirectUri: "https://sessiontwin.ai/gmail/callback",
    state: "signed-state",
  });
  const u = new URL(url);
  assert.equal(u.hostname, "accounts.google.com");
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("prompt"), "consent");
  assert.match(u.searchParams.get("scope") || "", /gmail\.readonly/);
});

test("sign and verify Gmail OAuth state JWT", async () => {
  process.env.GIT_TOKEN_ENCRYPTION_SECRET = "test-oauth-secret";
  const state = await signGmailOAuthState({
    workspaceId: "ws-test",
    email: "Founder@Co.com",
    origin: "http://localhost:5173",
  });
  const payload = await verifyGmailOAuthState(state, { email: "founder@co.com" });
  assert.equal(payload.ws, "ws-test");
  assert.equal(payload.email, "founder@co.com");
  assert.equal(payload.origin, "http://localhost:5173");
  delete process.env.GIT_TOKEN_ENCRYPTION_SECRET;
});

test("verifyGmailOAuthState rejects email mismatch", async () => {
  process.env.GIT_TOKEN_ENCRYPTION_SECRET = "test-oauth-secret";
  const state = await signGmailOAuthState({
    workspaceId: "ws-test",
    email: "a@co.com",
    origin: "http://localhost:5173",
  });
  await assert.rejects(
    () => verifyGmailOAuthState(state, { email: "b@co.com" }),
    /email mismatch/,
  );
  delete process.env.GIT_TOKEN_ENCRYPTION_SECRET;
});

test("googleOAuthConfigured reflects env vars", () => {
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  assert.equal(googleOAuthConfigured(), false);
  process.env.GOOGLE_CLIENT_ID = "id";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  assert.equal(googleOAuthConfigured(), true);
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});
