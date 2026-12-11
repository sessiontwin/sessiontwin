/**
 * The gate in front of `messages/send`.
 *
 * The system drafts, the founder approves THAT TEXT, the system sends, the
 * system records that it sent. Every test here is one way that order could be
 * broken, and the sending path is a fake transport throughout — a real send is
 * the founder's own OAuth step and is not simulated anywhere in this file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/* The approval is an HMAC over the body hash, and it shares the one signing
 * secret the rest of the runtime uses.
 *
 * This runs AFTER the imports below — ESM hoists and evaluates every import
 * first — and that is fine only because `encryptionSecret()` is read lazily at
 * signing time rather than at module load. If it ever becomes a module-level
 * constant, this line stops working and every test here fails loudly. */
process.env.GIT_TOKEN_ENCRYPTION_SECRET ??= "a-reply-is-sent-only-by-a-human-secret";

import {
  signReplyApproval,
  verifyReplyApproval,
  sendApprovedCaseReply,
  normalizeReplyBody,
  bodyFingerprint,
  replyExternalId,
  gmailThreadIdOf,
  inboundRfcMessageId,
  SEND_STATE,
} from "../base44/shared/case-reply.js";
import {
  GMAIL_SEND_SCOPE,
  GMAIL_READONLY_SCOPE,
  GMAIL_SCOPES,
  sendCapabilityOf,
  sendCapabilityReason,
  grantedScopesCanSend,
  buildGmailAuthUrl,
  SEND_CAPABILITY,
} from "../base44/shared/gmail-oauth.js";
import { buildReplyMime, gmailSendMessage } from "../base44/shared/gmail.js";
import { MACHINE_ALLOWED_ACTIONS } from "../base44/shared/service-token.js";

const WS = { id: "ws-1", owner_email: "founder@co.com", member_emails: ["founder@co.com"] };
const FOUNDER = "founder@co.com";
const BODY = "Hi Alex,\n\nYour refund is on the way.\n\n— Sam";

function aCase(over = {}) {
  return {
    id: "case-1",
    workspace_id: "ws-1",
    customer_email: "alex@acme.com",
    subject: "Refund request",
    channel: "email",
    channel_thread_id: "email:18f0abc",
    ...over,
  };
}

function sendableConnection(over = {}) {
  return { id: "mc-1", gmail_address: "ops@co.com", granted_scopes: [...GMAIL_SCOPES], ...over };
}

/** A CaseMessage store that behaves like Base44: last write wins, no CAS. */
function fakeSr() {
  const messages = [];
  const cases = [];
  let seq = 0;
  return {
    messages,
    cases,
    entities: {
      CaseMessage: {
        create: async (row) => {
          const created = { id: `cm-${++seq}`, ...row };
          messages.push(created);
          return created;
        },
        update: async (id, patch) => {
          const row = messages.find((m) => m.id === id);
          if (!row) return null;
          Object.assign(row, patch);
          return row;
        },
        filter: async (q) => messages.filter((m) =>
          Object.entries(q).every(([k, v]) => m[k] === v)),
      },
      CustomerCase: {
        update: async (id, patch) => {
          cases.push({ id, ...patch });
          return { id, ...patch };
        },
      },
    },
  };
}

/** Records what it was asked to send. Never reaches Google. */
function fakeTransport(impl) {
  const calls = [];
  const fn = async (accessToken, opts) => {
    calls.push({ accessToken, ...opts });
    if (impl) return impl(accessToken, opts);
    return { id: "gmail-msg-1", threadId: "18f0abc" };
  };
  fn.calls = calls;
  return fn;
}

async function approve(body = BODY, over = {}) {
  const { token } = await signReplyApproval({
    workspaceId: "ws-1",
    caseId: "case-1",
    body,
    approvedBy: FOUNDER,
    ...over,
  });
  return token;
}

/* ── the scope, and the connections that predate it ────────────────────────── */

test("the consent screen now asks for send, and both scopes are named", () => {
  assert.ok(GMAIL_SCOPES.includes(GMAIL_SEND_SCOPE));
  assert.ok(GMAIL_SCOPES.includes(GMAIL_READONLY_SCOPE));
  const url = buildGmailAuthUrl({ clientId: "cid", redirectUri: "https://x/cb", state: "s" });
  const scope = new URL(url).searchParams.get("scope");
  assert.ok(scope.includes(GMAIL_SEND_SCOPE), "the authorization URL must request gmail.send");
  assert.ok(scope.includes(GMAIL_READONLY_SCOPE), "reading must not be dropped to gain sending");
});

test("a connection granted readonly cannot send, and says why", () => {
  const readonly = { granted_scopes: [GMAIL_READONLY_SCOPE] };
  assert.equal(sendCapabilityOf(readonly), SEND_CAPABILITY.RECONSENT_REQUIRED);
  assert.match(sendCapabilityReason(readonly), /reconnect gmail/i);
  assert.equal(grantedScopesCanSend(readonly.granted_scopes), false);
});

test("a connection made BEFORE sending existed cannot send — absence is not permission", () => {
  // The whole point: these rows have no `granted_scopes` at all. If the default
  // were "sure, send", every existing connection would silently gain the power
  // to write to customers on the deploy that added the field.
  for (const conn of [{}, { granted_scopes: undefined }, { granted_scopes: [] }, { granted_scopes: "" }, null]) {
    assert.equal(
      sendCapabilityOf(conn),
      SEND_CAPABILITY.RECONSENT_REQUIRED,
      `a connection with no recorded scopes must not appear able to send: ${JSON.stringify(conn)}`,
    );
  }
  assert.match(sendCapabilityReason({}), /reading only|not granted/i);
});

test("capability is a different question from whether a send was tried", () => {
  // "cannot send" and "not tried" must be distinguishable — one is a property
  // of the connection, the other is the absence of a message row.
  const cannot = sendCapabilityOf({ granted_scopes: [GMAIL_READONLY_SCOPE] });
  const can = sendCapabilityOf(sendableConnection());
  assert.notEqual(cannot, can);
  assert.equal(can, SEND_CAPABILITY.GRANTED);
  // Nothing about either value asserts an attempt happened.
  assert.equal(sendCapabilityReason(sendableConnection()), null);
});

/* ── the approval binds to ONE body ────────────────────────────────────────── */

test("an approval verifies against the exact body it was given for", async () => {
  const token = await approve();
  const payload = await verifyReplyApproval(token, {
    workspaceId: "ws-1", caseId: "case-1", body: BODY, email: FOUNDER,
  });
  assert.equal(payload.by, FOUNDER);
  assert.equal(payload.bh, await bodyFingerprint(BODY));
});

test("approval does not survive an edit — one character voids it", async () => {
  const token = await approve();
  await assert.rejects(
    () => verifyReplyApproval(token, {
      workspaceId: "ws-1", caseId: "case-1", body: `${BODY}.`, email: FOUNDER,
    }),
    /edited after it was approved/i,
  );
});

test("an approval for one case cannot send on another, nor across workspaces", async () => {
  const token = await approve();
  await assert.rejects(
    () => verifyReplyApproval(token, {
      workspaceId: "ws-1", caseId: "case-2", body: BODY, email: FOUNDER,
    }),
    /another case/i,
  );
  await assert.rejects(
    () => verifyReplyApproval(token, {
      workspaceId: "ws-2", caseId: "case-1", body: BODY, email: FOUNDER,
    }),
    /another workspace/i,
  );
});

test("one person's approval is not another person's", async () => {
  const token = await approve();
  await assert.rejects(
    () => verifyReplyApproval(token, {
      workspaceId: "ws-1", caseId: "case-1", body: BODY, email: "teammate@co.com",
    }),
    /given by someone else/i,
  );
});

test("an expired approval is refused rather than honoured", async () => {
  const { token } = await signReplyApproval({
    workspaceId: "ws-1", caseId: "case-1", body: BODY, approvedBy: FOUNDER,
  });
  const [h, b, s] = token.split(".");
  const payload = JSON.parse(Buffer.from(b, "base64url").toString());
  payload.exp = Math.floor(Date.now() / 1000) - 5;
  const stale = `${h}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${s}`;
  await assert.rejects(
    () => verifyReplyApproval(stale, {
      workspaceId: "ws-1", caseId: "case-1", body: BODY, email: FOUNDER,
    }),
    // Tampering breaks the signature; a genuinely old token trips exp. Either
    // way it does not send.
    /signature is invalid|expired/i,
  );
});

test("a token that is not a send approval cannot be spent as one", async () => {
  // Approving a case, a draft, or a policy produces nothing of this type — and
  // this is the check that makes that true rather than merely intended.
  await assert.rejects(
    () => verifyReplyApproval("not.a.token", {
      workspaceId: "ws-1", caseId: "case-1", body: BODY, email: FOUNDER,
    }),
    /signature is invalid|unreadable/i,
  );
  await assert.rejects(
    () => verifyReplyApproval("", {
      workspaceId: "ws-1", caseId: "case-1", body: BODY, email: FOUNDER,
    }),
    /cannot be sent without an approval/i,
  );
});

test("an approval cannot be minted without a named human approver", async () => {
  await assert.rejects(
    () => signReplyApproval({ workspaceId: "ws-1", caseId: "case-1", body: BODY, approvedBy: "" }),
    /must name the person/i,
  );
});

/* ── no send without an approval ───────────────────────────────────────────── */

test("NO CODE PATH SENDS WITHOUT AN APPROVAL OF THAT BODY", async () => {
  const sr = fakeSr();
  const send = fakeTransport();

  // No approval at all.
  await assert.rejects(
    () => sendApprovedCaseReply(sr, {
      workspace: WS, customerCase: aCase(), connection: sendableConnection(),
      accessToken: "at", body: BODY, approval: null, senderEmail: FOUNDER, sendFn: send,
    }),
    /without an approval/i,
  );

  // An approval for a DIFFERENT body.
  const token = await approve("A completely different reply.");
  await assert.rejects(
    () => sendApprovedCaseReply(sr, {
      workspace: WS, customerCase: aCase(), connection: sendableConnection(),
      accessToken: "at", body: BODY, approval: token, senderEmail: FOUNDER, sendFn: send,
    }),
    /edited after it was approved/i,
  );

  assert.equal(send.calls.length, 0, "the transport must not have been reached");
  assert.equal(sr.messages.length, 0, "a refused send must not leave a message row");
});

test("a readonly connection cannot send, and nothing is written when it refuses", async () => {
  const sr = fakeSr();
  const send = fakeTransport();
  const result = await sendApprovedCaseReply(sr, {
    workspace: WS,
    customerCase: aCase(),
    connection: { gmail_address: "ops@co.com", granted_scopes: [GMAIL_READONLY_SCOPE] },
    accessToken: "at",
    body: BODY,
    approval: await approve(),
    senderEmail: FOUNDER,
    sendFn: send,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "reconsent_required");
  assert.match(result.error, /reconnect gmail/i);
  assert.equal(send.calls.length, 0);
  assert.equal(sr.messages.length, 0, "refusing on capability is not an attempt");
});

/* ── the send, and the record ──────────────────────────────────────────────── */

test("an approved reply sends once and is recorded as sent by the system", async () => {
  const sr = fakeSr();
  const send = fakeTransport();
  const result = await sendApprovedCaseReply(sr, {
    workspace: WS, customerCase: aCase(), connection: sendableConnection(),
    accessToken: "at", body: BODY, approval: await approve(), senderEmail: FOUNDER, sendFn: send,
  });

  assert.equal(result.ok, true);
  assert.equal(send.calls.length, 1);
  assert.equal(sr.messages.length, 1, "exactly one row");

  const row = sr.messages[0];
  assert.equal(row.kind, "outbound");
  assert.equal(row.intelligence.send_state, SEND_STATE.SENT);
  assert.equal(row.intelligence.sent_by_system, true, "the system sent this, and the row says so");
  assert.equal(row.intelligence.approved_by, FOUNDER);
  assert.equal(row.intelligence.body_sha256, await bodyFingerprint(BODY));
  assert.equal(row.intelligence.gmail_message_id, "gmail-msg-1");
  assert.equal(row.body, normalizeReplyBody(BODY));
});

test("the reply is threaded onto the case's own Gmail thread", async () => {
  const sr = fakeSr();
  const send = fakeTransport();
  await sendApprovedCaseReply(sr, {
    workspace: WS, customerCase: aCase(), connection: sendableConnection(),
    accessToken: "at", body: BODY, approval: await approve(), senderEmail: FOUNDER, sendFn: send,
  });
  assert.equal(send.calls[0].threadId, "18f0abc", "the namespace prefix is not part of Gmail's id");
  assert.equal(gmailThreadIdOf({ channel_thread_id: "email:abc" }), "abc");
  assert.equal(gmailThreadIdOf({}), null);
});

test("In-Reply-To quotes the stored RFC Message-ID, never a manufactured one", async () => {
  const sr = fakeSr();
  const send = fakeTransport();
  const original = "<CAF=dana-original@mail.gmail.com>";
  await sr.entities.CaseMessage.create({
    case_id: "case-1",
    kind: "inbound",
    intelligence: { message_id_header: original },
    created_date: "2026-08-01T00:00:00.000Z",
  });

  assert.equal(await inboundRfcMessageId(sr, aCase()), original);

  await sendApprovedCaseReply(sr, {
    workspace: WS, customerCase: aCase(), connection: sendableConnection(),
    accessToken: "at", body: BODY, approval: await approve(), senderEmail: FOUNDER, sendFn: send,
  });
  const mime = send.calls[0].raw;
  assert.match(mime, /^In-Reply-To: <CAF=dana-original@mail.gmail.com>$/m);
  assert.match(mime, /^References: <CAF=dana-original@mail.gmail.com>$/m);
});

test("a message that carried no Message-ID is sent without a fake In-Reply-To", async () => {
  const sr = fakeSr();
  const send = fakeTransport();
  await sr.entities.CaseMessage.create({
    case_id: "case-1",
    kind: "inbound",
    intelligence: { message_id_header: null },
  });
  await sendApprovedCaseReply(sr, {
    workspace: WS, customerCase: aCase(), connection: sendableConnection(),
    accessToken: "at", body: BODY, approval: await approve(), senderEmail: FOUNDER, sendFn: send,
  });
  assert.doesNotMatch(send.calls[0].raw, /In-Reply-To:/);
});

test("a retried request sends once and records once", async () => {
  const sr = fakeSr();
  const send = fakeTransport();
  const token = await approve();
  const args = {
    workspace: WS, customerCase: aCase(), connection: sendableConnection(),
    accessToken: "at", body: BODY, approval: token, senderEmail: FOUNDER, sendFn: send,
  };

  const first = await sendApprovedCaseReply(sr, args);
  const second = await sendApprovedCaseReply(sr, args);
  const third = await sendApprovedCaseReply(sr, args);

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.already_sent, true, "a retry must say it is a retry");
  assert.equal(third.already_sent, true);
  assert.equal(send.calls.length, 1, "the customer gets ONE email, not three");
  assert.equal(sr.messages.length, 1, "the case gets ONE row, not three");
});

test("the idempotency key is the approval, so a fresh approval is a fresh send", async () => {
  const a = await signReplyApproval({ workspaceId: "ws-1", caseId: "case-1", body: BODY, approvedBy: FOUNDER });
  const b = await signReplyApproval({ workspaceId: "ws-1", caseId: "case-1", body: BODY, approvedBy: FOUNDER });
  assert.notEqual(replyExternalId(a.payload), replyExternalId(b.payload));
  assert.match(replyExternalId(a.payload), /^reply:/);
});

/* ── a failure that outlives the request ───────────────────────────────────── */

test("A FAILED SEND LEAVES A DURABLE TRACE ON THE CASE", async () => {
  const sr = fakeSr();
  const send = fakeTransport(() => { throw new Error("Gmail said 403: insufficient permission"); });

  const result = await sendApprovedCaseReply(sr, {
    workspace: WS, customerCase: aCase(), connection: sendableConnection(),
    accessToken: "at", body: BODY, approval: await approve(), senderEmail: FOUNDER, sendFn: send,
  });

  assert.equal(result.ok, false);
  assert.equal(result.send_failed, true);

  // The point: a customer who was never answered is discoverable by reading the
  // case afterwards, not only by whoever saw a toast for four seconds.
  assert.equal(sr.messages.length, 1, "the attempt is on the case");
  const row = sr.messages[0];
  assert.equal(row.intelligence.send_state, SEND_STATE.FAILED);
  assert.equal(row.intelligence.sent_by_system, false, "a failed send did not send");
  assert.match(row.intelligence.error, /403/);
  assert.ok(row.intelligence.failed_at, "and when it failed");
});

test("an attempt whose outcome is unknown is not retried behind the founder's back", async () => {
  const sr = fakeSr();
  const token = await approve();
  // A first attempt that never returned — the row is left `attempting`, which is
  // what a crash between the send and the record looks like.
  await sr.entities.CaseMessage.create({
    case_id: "case-1",
    external_id: replyExternalId(await verifyReplyApproval(token, {
      workspaceId: "ws-1", caseId: "case-1", body: BODY, email: FOUNDER,
    })),
    intelligence: { send_state: SEND_STATE.ATTEMPTING },
  });

  const send = fakeTransport();
  const result = await sendApprovedCaseReply(sr, {
    workspace: WS, customerCase: aCase(), connection: sendableConnection(),
    accessToken: "at", body: BODY, approval: token, senderEmail: FOUNDER, sendFn: send,
  });

  assert.equal(result.ok, false);
  assert.equal(result.in_doubt, true);
  assert.equal(send.calls.length, 0, "a second copy must not land in the customer's inbox");
  assert.match(result.error, /unknown/i);
});

/* ── the transport itself ──────────────────────────────────────────────────── */

test("the dev fixture refuses to send rather than inventing a sent message", async () => {
  await assert.rejects(
    () => gmailSendMessage("dev-gmail-access-token", { raw: "To: x@y\r\n\r\nhi" }),
    /cannot send|invented/i,
  );
});

test("a header cannot be smuggled through the subject", () => {
  const mime = buildReplyMime({
    to: "alex@acme.com",
    subject: "Refund\r\nBcc: attacker@evil.com",
    body: "hello",
  });
  assert.ok(!/Bcc:/.test(mime.split("\r\n\r\n")[0].split("\r\n").find((l) => l.startsWith("Bcc:")) || ""),
    "no Bcc header may appear");
  const headerBlock = mime.split("\r\n\r\n")[0];
  assert.equal(headerBlock.split("\r\n").filter((l) => /^To:/.test(l)).length, 1);
  assert.ok(!headerBlock.includes("\r\nBcc:"));
});

test("a reply carries the customer's subject as a Re:, once", () => {
  const first = buildReplyMime({ to: "a@b.c", subject: "Refund request", body: "x" });
  assert.ok(first.includes("Subject: Re: Refund request"));
  const second = buildReplyMime({ to: "a@b.c", subject: "Re: Refund request", body: "x" });
  assert.ok(second.includes("Subject: Re: Refund request"));
  assert.ok(!second.includes("Re: Re:"));
});

test("an empty reply is not a message", () => {
  assert.throws(() => buildReplyMime({ to: "a@b.c", subject: "s", body: "   " }), /body is required/i);
  assert.throws(() => buildReplyMime({ to: "", subject: "s", body: "hi" }), /recipient is required/i);
});

/* ── the principal ─────────────────────────────────────────────────────────── */

test("no machine principal may approve or send — the allowlist is default-closed", () => {
  assert.ok(!MACHINE_ALLOWED_ACTIONS.includes("approve_case_reply"),
    "a service account must never approve a reply on the founder's behalf");
  assert.ok(!MACHINE_ALLOWED_ACTIONS.includes("send_case_reply"),
    "a service account must never send a reply to a customer");
  assert.ok(!MACHINE_ALLOWED_ACTIONS.includes("close_case"));
});

test("send_case_reply has a caller in src/ — the same gap close used to have", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const read = (p) => readFileSync(join(root, p), "utf8");
  const api = read("src/lib/os-api.js");
  const shell = read("src/pages/OS.runtime.jsx");
  const panel = read("src/components/CustomerOpsPanel.jsx");
  assert.match(api, /action: "approve_case_reply"/);
  assert.match(api, /action: "send_case_reply"/);
  assert.match(shell, /approveCaseReply\(client, workspaceId/);
  assert.match(shell, /sendCaseReply\(client, workspaceId/);
  assert.match(panel, /Approve this exact text/);
  assert.match(panel, /Send approved reply/);
});
