import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isDevGmailToken,
  gmailAccessTokenFromRefresh,
  gmailProfile,
  gmailListMessages,
  buildEmailQueryFromInstruction,
  validateGmailRefreshToken,
} from "../base44/shared/gmail.js";

test("isDevGmailToken recognizes local dev refresh token", () => {
  assert.equal(isDevGmailToken("dev_gmail_refresh"), true);
  assert.equal(isDevGmailToken("1//real-token"), false);
});

test("dev refresh token yields profile and inbox samples", async () => {
  const access = await gmailAccessTokenFromRefresh("dev_gmail_refresh");
  assert.equal(access, "dev-gmail-access-token");
  const profile = await gmailProfile(access);
  assert.equal(profile.emailAddress, "dev-inbox@localhost");
  const inbox = await gmailListMessages(access, { maxResults: 5 });
  assert.ok(inbox.messages.length >= 2);
  assert.match(inbox.messages[0].subject, /insurance|Invoice|deploy/i);
});

test("buildEmailQueryFromInstruction picks insurance terms", () => {
  const q = buildEmailQueryFromInstruction("Check insurance emails and activate coverage");
  assert.match(q, /insurance/);
});

test("validateGmailRefreshToken resolves dev inbox address", async () => {
  const v = await validateGmailRefreshToken("dev_gmail_refresh");
  assert.equal(v.gmail_address, "dev-inbox@localhost");
  assert.equal(v.access_token, "dev-gmail-access-token");
});

test("gmailListMessages filters dev samples by query", async () => {
  const inbox = await gmailListMessages("dev-gmail-access-token", {
    q: "invoice",
    maxResults: 5,
  });
  assert.ok(inbox.messages.some((m) => /invoice/i.test(m.subject)));
});
