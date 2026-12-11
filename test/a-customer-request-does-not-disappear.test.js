/**
 * A customer request does not disappear.
 *
 * The readiness audit (§9) named six places a real customer email could vanish
 * between the inbox and the company, plus one place the company could spend real
 * money twice on the same bug. Every test below asserts the DISTINGUISHING
 * OBSERVABLE for one of them — the state that differs between "the message
 * survived" and "the message was lost". A test that only proves an ingest
 * returned 200 proves nothing: the old code returned 200 while dropping message
 * twenty-one on the floor.
 *
 *   1. Nothing polls the mailbox   → a case exists after a CRON TICK and no click
 *   2. No pagination               → 25 messages in the window, none lost, twice
 *   3. The message is never stored → the case carries the report, not the preview
 *   4. Thread identity discarded   → two threads from one address are two cases
 *   5. Stale-case starvation       → the OLDEST open case is still in the scan
 *   6. Nothing can close a case    → a person closes one and Resolved moves
 *   +. Two dispatchers, one bug    → one dedupe key, refused from both ends
 *   +. The dev fixture             → six invented customers cannot reach prod
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.GIT_TOKEN_ENCRYPTION_SECRET ??= "a-customer-request-secret";
process.env.GOOGLE_CLIENT_ID ??= "test-client-id";
process.env.GOOGLE_CLIENT_SECRET ??= "test-client-secret";

const {
  ingestCaseMessage,
  syncChannelMessagesToCases,
  buildCustomerOpsView,
  closeCase,
  engineeringDispatchForCase,
  spawnEngineeringMissionFromCase,
  threadKeyFor,
  isRealClosure,
  MERGED_DUPLICATE,
  MAX_ENGINEERING_DISPATCH_ATTEMPTS,
} = await import("../base44/shared/customer-ops.js");
const {
  syncMailboxes,
  openCases,
  routeOneCase,
  tickCustomerOps,
} = await import("../base44/shared/customer-ops-super-agent.js");
const {
  gmailAccessTokenFromRefresh,
  gmailListMessages,
  gmailListAllMessages,
  devGmailFixturesEnabled,
  extractMessageText,
} = await import("../base44/shared/gmail.js");
const { encryptGitToken, mailConnectionTokenContext } = await import("../base44/shared/git-token.js");

/* ── a store that behaves like the platform ────────────────────────────────── */

function makeStore() {
  const tables = new Map();
  let seq = 0;
  const t = (n) => {
    if (!tables.has(n)) tables.set(n, []);
    return tables.get(n);
  };
  const handler = (n) => ({
    async get(id) {
      const row = t(n).find((r) => r.id === id);
      if (!row) throw Object.assign(new Error(`${n} ${id} not found`), { status: 404 });
      return { ...row };
    },
    async filter(q = {}, sort = "-created_date", limit = 50) {
      let rows = t(n).filter((r) =>
        Object.entries(q).every(([k, v]) => v === undefined || r[k] === v));
      if (sort) {
        const desc = sort.startsWith("-");
        const key = sort.replace(/^[-+]/, "");
        rows = [...rows].sort((a, b) => {
          const x = a?.[key];
          const y = b?.[key];
          const c = x === y ? 0 : (x > y ? 1 : -1);
          return desc ? -c : c;
        });
      }
      return rows.slice(0, limit).map((r) => ({ ...r }));
    },
    async create(row) {
      seq += 1;
      const rec = {
        id: `${n.toLowerCase()}-${seq}`,
        created_date: new Date(1_700_000_000_000 + seq).toISOString(),
        ...row,
      };
      t(n).push(rec);
      return { ...rec };
    },
    async update(id, patch) {
      const row = t(n).find((r) => r.id === id);
      if (!row) throw Object.assign(new Error(`${n} ${id} not found`), { status: 404 });
      Object.assign(row, patch);
      return { ...row };
    },
  });
  return {
    sr: { entities: new Proxy({}, { get: (_x, n) => handler(String(n)) }) },
    dump: (n) => t(n).map((r) => ({ ...r })),
    seed: (n, row) => { t(n).push(row); return row; },
  };
}

/* ── a Gmail that paginates like the real one ──────────────────────────────── */

const b64url = (s) => Buffer.from(s, "utf8").toString("base64url");

/**
 * @param {{id:string, threadId:string, subject:string, from:string, snippet:string, text?:string}[]} inbox
 * @param {{pageSize?:number}} [opts]
 */
function installGmail(inbox, { pageSize = 10 } = {}) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    calls.push(href);
    if (href.startsWith("https://oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "real-access-token" }), { status: 200 });
    }
    const detail = href.match(/\/messages\/([^?]+)\?/);
    if (detail) {
      const m = inbox.find((x) => x.id === decodeURIComponent(detail[1]));
      if (!m) return new Response(JSON.stringify({ error: { message: "no message" } }), { status: 404 });
      /* The real API honours `format`. `metadata` returns headers and the
       * snippet and NO body — which is exactly why asking for it was the bug.
       * A fake that returns the body regardless would make the fix untestable. */
      const wantsFull = /format=full/.test(href);
      if (!wantsFull) {
        return new Response(JSON.stringify({
          id: m.id,
          threadId: m.threadId,
          snippet: m.snippet,
          payload: {
            headers: [
              { name: "Subject", value: m.subject },
              { name: "From", value: m.from },
            ],
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        id: m.id,
        threadId: m.threadId,
        snippet: m.snippet,
        internalDate: "1700000000000",
        payload: {
          mimeType: "multipart/alternative",
          headers: [
            { name: "Subject", value: m.subject },
            { name: "From", value: m.from },
            { name: "Message-ID", value: `<${m.id}@mail>` },
          ],
          parts: m.text === undefined ? [] : [
            { mimeType: "text/plain", body: { data: b64url(m.text) } },
          ],
        },
      }), { status: 200 });
    }
    if (href.includes("/users/me/messages?")) {
      const params = new URL(href).searchParams;
      const start = Number(params.get("pageToken") || 0);
      const size = Math.min(pageSize, Number(params.get("maxResults") || pageSize));
      const page = inbox.slice(start, start + size);
      const next = start + size < inbox.length ? String(start + size) : undefined;
      return new Response(JSON.stringify({
        messages: page.map((m) => ({ id: m.id, threadId: m.threadId })),
        ...(next ? { nextPageToken: next } : {}),
      }), { status: 200 });
    }
    if (init) { /* unused */ }
    return new Response(JSON.stringify({ error: { message: `unexpected ${href}` } }), { status: 500 });
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function seedMailbox(store, { workspaceId = "ws-1", ownerEmail = "alice@example.com" } = {}) {
  store.seed("Workspace", {
    id: workspaceId,
    owner_email: ownerEmail,
    member_emails: [ownerEmail],
    acl_epoch: 0,
  });
  const enc = await encryptGitToken("1//a-real-looking-refresh-token",
    mailConnectionTokenContext({ workspace_id: workspaceId }));
  store.seed("MailConnection", {
    id: `mc-${workspaceId}`,
    workspace_id: workspaceId,
    owner_email: ownerEmail,
    member_emails: [ownerEmail],
    provider: "gmail",
    status: "active",
    gmail_address: "support@company.test",
    token_ciphertext: enc.token_ciphertext,
    token_iv: enc.token_iv,
    created_date: new Date(1_700_000_000_000).toISOString(),
  });
  return { workspaceId, ownerEmail };
}

const msg = (n, over = {}) => ({
  id: `g${n}`,
  threadId: `t${n}`,
  subject: `Request ${n}`,
  from: `customer${n} <c${n}@acme.test>`,
  snippet: `short preview ${n}`,
  text: `The full report for request ${n}.`,
  ...over,
});

/* ── 1. nothing polls the mailbox ──────────────────────────────────────────── */

describe("1 · the mailbox is polled by the cron, not by a founder pressing a button", () => {
  it("a cron tick with nobody at the keyboard turns a real email into a case", async () => {
    const store = makeStore();
    await seedMailbox(store);
    const gmail = installGmail([msg(1, { subject: "The export button does nothing", text: "Clicking export does nothing at all." })]);
    try {
      // The distinguishing observable, stated first: before the tick the company
      // has never heard of this customer.
      assert.equal(store.dump("CustomerCase").length, 0);

      // No `sync_gmail_cases` call. No click. This is `advance`'s own tick.
      const tick = await tickCustomerOps(store.sr, {});

      const cases = store.dump("CustomerCase");
      assert.equal(cases.length, 1, "the cron tick did not ingest the mailbox");
      assert.equal(cases[0].subject, "The export button does nothing");
      assert.equal(cases[0].workspace_id, "ws-1");
      assert.equal(tick.mail.mailboxes[0].synced, 1, JSON.stringify(tick.mail));
      // And it was routed in the SAME tick, not the next one.
      assert.ok(tick.routed.some((r) => r.case === cases[0].id), JSON.stringify(tick.routed));
    } finally {
      gmail.restore();
    }
  });

  it("a second tick re-reads the same window and creates nothing new", async () => {
    const store = makeStore();
    await seedMailbox(store);
    const gmail = installGmail([msg(1)]);
    try {
      await syncMailboxes(store.sr, {});
      const afterFirst = store.dump("CaseMessage").length;
      const second = await syncMailboxes(store.sr, {});
      assert.equal(second.mailboxes[0].synced, 0);
      assert.equal(second.mailboxes[0].skipped, 1, "the window is re-read; the ingest deduplicates");
      assert.equal(store.dump("CustomerCase").length, 1);
      assert.equal(store.dump("CaseMessage").length, afterFirst);
    } finally {
      gmail.restore();
    }
  });

  it("a mailbox whose workspace is gone is REPORTED, never silently skipped", async () => {
    const store = makeStore();
    const enc = await encryptGitToken("1//orphan", mailConnectionTokenContext({ workspace_id: "ws-gone" }));
    store.seed("MailConnection", {
      id: "mc-orphan", workspace_id: "ws-gone", status: "active",
      token_ciphertext: enc.token_ciphertext, token_iv: enc.token_iv,
      created_date: new Date().toISOString(),
    });
    // CustomerCase.create must exist for the sync to be considered available.
    store.seed("CustomerCase", { id: "seed-noop", workspace_id: "ws-other", status: "closed" });
    const gmail = installGmail([msg(1)]);
    try {
      const out = await syncMailboxes(store.sr, {});
      assert.equal(out.mailboxes[0].error, "workspace_missing");
      assert.equal(store.dump("CustomerCase").length, 1, "no case was written without a tenant");
    } finally {
      gmail.restore();
    }
  });

  it("two tenants' inboxes never bleed into each other", async () => {
    const store = makeStore();
    await seedMailbox(store, { workspaceId: "ws-1", ownerEmail: "alice@example.com" });
    await seedMailbox(store, { workspaceId: "ws-2", ownerEmail: "bob@example.com" });
    const gmail = installGmail([msg(1), msg(2)]);
    try {
      await syncMailboxes(store.sr, {});
      const cases = store.dump("CustomerCase");
      assert.equal(cases.length, 4, "each tenant ingests its own copy of its own inbox");
      for (const ws of ["ws-1", "ws-2"]) {
        const mine = cases.filter((c) => c.workspace_id === ws);
        assert.equal(mine.length, 2);
        assert.ok(mine.every((c) => c.owner_email === (ws === "ws-1" ? "alice@example.com" : "bob@example.com")));
      }
      const messages = store.dump("CaseMessage");
      const caseWorkspace = new Map(cases.map((c) => [c.id, c.workspace_id]));
      assert.ok(
        messages.every((m) => caseWorkspace.get(m.case_id) === m.workspace_id),
        "a message landed on a case in another workspace",
      );
    } finally {
      gmail.restore();
    }
  });
});

/* ── 2. pagination — the decisive one ──────────────────────────────────────── */

describe("2 · more than twenty messages in the window, and none is lost across two syncs", () => {
  it("all 25 arrive on the first sync, and the second adds nothing and loses nothing", async () => {
    const store = makeStore();
    await seedMailbox(store);
    const inbox = Array.from({ length: 25 }, (_v, i) => msg(i + 1));
    const gmail = installGmail(inbox, { pageSize: 10 });
    try {
      const first = await syncMailboxes(store.sr, {});
      const box = first.mailboxes[0];
      assert.equal(box.fetched, 25, `only ${box.fetched} of 25 were fetched — pagination stopped early`);
      assert.equal(box.synced, 25);
      assert.ok(box.pages >= 3, `expected several pages, saw ${box.pages}`);
      assert.equal(box.truncated, false);
      assert.equal(box.next_page_token, null);

      /* THE observable. The old code sliced the first page to 20 and dropped
       * nextPageToken, and because the next sync re-ran the same query, ids 21
       * to 25 were never ingested by ANY sync. So the assertion is per-id, not a
       * count: every single message the mailbox held is on a case. */
      const ingested = new Set(store.dump("CaseMessage").map((m) => m.external_id));
      const missing = inbox.map((m) => `email:${m.id}`).filter((x) => !ingested.has(x));
      assert.deepEqual(missing, [], `these messages were never ingested: ${missing.join(", ")}`);

      const second = await syncMailboxes(store.sr, {});
      assert.equal(second.mailboxes[0].synced, 0);
      assert.equal(second.mailboxes[0].skipped, 25);
      const stillThere = new Set(store.dump("CaseMessage").map((m) => m.external_id));
      assert.deepEqual(
        inbox.map((m) => `email:${m.id}`).filter((x) => !stillThere.has(x)), [],
        "a message present after sync one was gone after sync two",
      );
    } finally {
      gmail.restore();
    }
  });

  it("a drain stopped by its own bound SAYS so — a silent cap is data loss", async () => {
    const inbox = Array.from({ length: 30 }, (_v, i) => msg(i + 1));
    const gmail = installGmail(inbox, { pageSize: 10 });
    try {
      const access = await gmailAccessTokenFromRefresh("1//real");
      const bounded = await gmailListAllMessages(access, { q: "newer_than:14d", maxPages: 2, perPage: 10 });
      assert.equal(bounded.messages.length, 20);
      assert.equal(bounded.truncated, true, "the bound bit and the drain did not admit it");
      assert.ok(bounded.next_page_token, "the resume point must be reported, not discarded");

      const full = await gmailListAllMessages(access, { q: "newer_than:14d", perPage: 10 });
      assert.equal(full.messages.length, 30);
      assert.equal(full.truncated, false);
      assert.equal(full.next_page_token, null);
    } finally {
      gmail.restore();
    }
  });

  it("one page still reports the token that says there is more", async () => {
    const gmail = installGmail(Array.from({ length: 12 }, (_v, i) => msg(i + 1)), { pageSize: 10 });
    try {
      const page = await gmailListMessages("real-access-token", { q: "x", maxResults: 10 });
      assert.equal(page.messages.length, 10);
      assert.ok(page.next_page_token, "nextPageToken was dropped — the remainder is unreachable");
    } finally {
      gmail.restore();
    }
  });
});

/* ── 3. the customer's actual message ──────────────────────────────────────── */

describe("3 · the case carries the customer's report, not Gmail's preview of it", () => {
  const REPORT = "Every invoice line rounds DOWN, so the total is short by a cent. "
    + "Our finance team reconciles 400 invoices a day and every one of them is wrong. "
    + "It started after your release on Tuesday and it does not happen on the old plan.";

  it("the full text/plain body reaches the case, and the snippet does not stand in for it", async () => {
    const store = makeStore();
    await seedMailbox(store);
    const gmail = installGmail([msg(1, {
      subject: "Invoice totals are wrong",
      snippet: "Every invoice line rounds DOWN, so the total is sho",
      text: REPORT,
    })]);
    try {
      await syncMailboxes(store.sr, {});
      const [message] = store.dump("CaseMessage");

      // The distinguishing sentence lives ONLY in the full body. Under
      // format=metadata the case held the snippet and this line was never
      // stored anywhere in the company.
      assert.match(message.body, /reconciles 400 invoices a day/);
      assert.match(message.body, /does not happen on the old plan/);
      assert.equal(message.intelligence.body_source, "full",
        "the case must say whether it holds the report or a preview of it");

      // And it is asked for as `full`. A metadata request cannot return a body,
      // so the URL is part of the observable.
      assert.ok(gmail.calls.some((u) => /\/messages\/g1\?format=full/.test(u)),
        `messages.get was not asked for the body: ${gmail.calls.join(" ")}`);
      assert.ok(!gmail.calls.some((u) => /format=metadata/.test(u)));
    } finally {
      gmail.restore();
    }
  });

  it("a message with no text part falls back to the snippet and SAYS it is a preview", async () => {
    const store = makeStore();
    await seedMailbox(store);
    const gmail = installGmail([msg(1, { text: undefined, snippet: "only a preview exists" })]);
    try {
      await syncMailboxes(store.sr, {});
      const [message] = store.dump("CaseMessage");
      assert.match(message.body, /only a preview exists/);
      assert.equal(message.intelligence.body_source, "snippet",
        "a preview presented as the report is the same lie as no report");
    } finally {
      gmail.restore();
    }
  });

  it("an html-only message is decoded rather than handed on as markup", () => {
    const text = extractMessageText({
      mimeType: "multipart/alternative",
      parts: [{ mimeType: "text/html", body: { data: b64url("<p>Hello<br>world &amp; co</p>") } }],
    });
    assert.equal(text, "Hello\nworld & co");
  });
});

/* ── 4. thread identity ────────────────────────────────────────────────────── */

describe("4 · two unrelated threads from one address are two cases", () => {
  it("the second thread does not overwrite the first one's subject", async () => {
    const store = makeStore();
    await seedMailbox(store);
    const gmail = installGmail([
      { id: "g1", threadId: "thread-A", subject: "Export button is broken", from: "Dana <dana@acme.test>", snippet: "a", text: "The export button does nothing." },
      { id: "g2", threadId: "thread-B", subject: "How do I add a teammate?", from: "Dana <dana@acme.test>", snippet: "b", text: "Where is the invite screen?" },
    ]);
    try {
      await syncMailboxes(store.sr, {});
      const cases = store.dump("CustomerCase");

      // THE observable. With threadId discarded both messages collapsed onto one
      // case and the newer subject overwrote the older — Dana's bug report
      // silently became a question about teammates.
      assert.equal(cases.length, 2, `two threads became ${cases.length} case(s)`);
      const subjects = cases.map((c) => c.subject).sort();
      assert.deepEqual(subjects, ["Export button is broken", "How do I add a teammate?"]);
      assert.deepEqual(
        cases.map((c) => c.channel_thread_id).sort(),
        ["email:thread-A", "email:thread-B"],
      );
      assert.equal(threadKeyFor("email", "thread-A"), "email:thread-A");
    } finally {
      gmail.restore();
    }
  });

  it("a reply ON the same thread joins its own case and opens no third one", async () => {
    const store = makeStore();
    await seedMailbox(store);
    let gmail = installGmail([
      { id: "g1", threadId: "thread-A", subject: "Export button is broken", from: "Dana <dana@acme.test>", snippet: "a", text: "The export button does nothing." },
      { id: "g2", threadId: "thread-B", subject: "How do I add a teammate?", from: "Dana <dana@acme.test>", snippet: "b", text: "Where is the invite screen?" },
    ]);
    try {
      await syncMailboxes(store.sr, {});
    } finally {
      gmail.restore();
    }
    gmail = installGmail([
      { id: "g3", threadId: "thread-A", subject: "Re: Export button is broken", from: "Dana <dana@acme.test>", snippet: "c", text: "Still broken on Chrome too." },
    ]);
    try {
      await syncMailboxes(store.sr, {});
      const cases = store.dump("CustomerCase");
      assert.equal(cases.length, 2, "a reply opened a new case instead of joining its thread");
      const threadA = cases.find((c) => c.channel_thread_id === "email:thread-A");
      const onA = store.dump("CaseMessage").filter((m) => m.case_id === threadA.id);
      assert.equal(onA.length, 2, "the reply did not land on its own thread's timeline");
      assert.match(onA[1].body, /Still broken on Chrome too/);
    } finally {
      gmail.restore();
    }
  });

  it("the duplicate merge no longer swallows a second live thread", async () => {
    // Concurrency dedupe used to merge every open case from one address. With
    // threads that is not deduplication, it is deleting one of two problems.
    const store = makeStore();
    store.seed("CustomerCase", {
      id: "case-A", workspace_id: "ws-1", customer_email: "dana@acme.test",
      channel_thread_id: "email:thread-A", subject: "Thread A", status: "open",
      created_date: new Date(1).toISOString(), open_issues: [], linked_mission_ids: [],
    });
    const out = await ingestCaseMessage(store.sr, {
      workspace: { id: "ws-1" },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      customerEmail: "dana@acme.test",
      channel: "email",
      subject: "Thread B",
      body: "A different problem entirely",
      threadKey: "email:thread-B",
    });
    assert.notEqual(out.case.id, "case-A");
    const a = store.dump("CustomerCase").find((c) => c.id === "case-A");
    assert.equal(a.status, "open", "the other live thread was closed as a duplicate");
    assert.equal(a.subject, "Thread A");
  });
});

/* ── 5. stale-case starvation ──────────────────────────────────────────────── */

describe("5 · the oldest open case cannot fall off the scan forever", () => {
  function backlog(n) {
    const store = makeStore();
    for (let i = 0; i < n; i++) {
      store.seed("CustomerCase", {
        id: `case-${String(i).padStart(4, "0")}`,
        workspace_id: `ws-${i % 3}`,
        status: "open",
        // Oldest first: case-0000 has waited the longest.
        last_message_at: new Date(1_700_000_000_000 + i * 60_000).toISOString(),
      });
    }
    return store;
  }

  it("with 130 open cases and a scan of 120, case number one is STILL scanned", async () => {
    const store = backlog(130);
    const scanned = (await openCases(store.sr, { cap: 120 })).map((c) => c.id);

    // THE observable. A single `-last_message_at` window of 120 returns the 120
    // NEWEST, and nothing ever touches an unrouted case, so its timestamp never
    // moves and it sinks further every time a newer message arrives. The oldest
    // customer waits forever and nothing anywhere says so.
    assert.ok(scanned.includes("case-0000"),
      "the longest-waiting customer is not in the scan — the user is starved");
    assert.ok(scanned.includes("case-0129"), "and the newest is still scanned too");
    assert.ok(scanned.length <= 120, `the cap must still hold, saw ${scanned.length}`);
  });

  it("the oldest end is scanned BEFORE the newest, so it actually gets the budget", async () => {
    const store = backlog(400);
    const scanned = (await openCases(store.sr, { cap: 120 })).map((c) => c.id);
    assert.equal(scanned[0], "case-0000", "the starving end must be at the front of the queue");
  });

  it("a row with no tenant is dropped rather than routed", async () => {
    const store = backlog(3);
    store.seed("CustomerCase", { id: "orphan", status: "open", last_message_at: new Date(0).toISOString() });
    const scanned = (await openCases(store.sr, { cap: 120 })).map((c) => c.id);
    assert.ok(!scanned.includes("orphan"));
  });

  it("closed cases are not scanned at all", async () => {
    const store = backlog(3);
    store.seed("CustomerCase", {
      id: "done", workspace_id: "ws-0", status: "resolved",
      last_message_at: new Date(0).toISOString(),
    });
    const scanned = (await openCases(store.sr, { cap: 120 })).map((c) => c.id);
    assert.ok(!scanned.includes("done"));
  });
});

/* ── 6. closure ────────────────────────────────────────────────────────────── */

describe("6 · a case can be closed, and Resolved counts only real closures", () => {
  const openCase = (over = {}) => ({
    id: "case-1",
    workspace_id: "ws-1",
    customer_email: "dana@acme.test",
    case_number: "CS-0001",
    subject: "Export button",
    status: "open",
    open_issues: ["bug_report"],
    resolved_issues: [],
    ...over,
  });

  it("a founder closing a case moves the Resolved tile off zero", async () => {
    const store = makeStore();
    store.seed("CustomerCase", openCase());
    const ws = { id: "ws-1", owner_email: "alice@example.com", member_emails: ["alice@example.com"] };

    const before = buildCustomerOpsView(store.dump("CustomerCase"), []);
    assert.equal(before.stats.resolved, 0);
    assert.equal(before.stats.open, 1);

    const out = await closeCase(store.sr, {
      workspace: ws,
      customerCase: store.dump("CustomerCase")[0],
      closedBy: "Alice@Example.com",
      note: "Replied from my own mailbox; the user confirmed it works.",
    });
    assert.equal(out.ok, true, out.error);

    const after = buildCustomerOpsView(store.dump("CustomerCase"), []);
    assert.equal(after.stats.resolved, 1, "the Resolved tile is still pinned at zero");
    assert.equal(after.stats.open, 0);

    const row = store.dump("CustomerCase")[0];
    assert.equal(row.status, "resolved");
    assert.equal(row.closed_reason, "answered_by_human");
    assert.equal(row.closed_by, "alice@example.com", "a resolution names the person who made it");
    assert.ok(row.resolved_at);
    assert.deepEqual(row.open_issues, []);
    assert.deepEqual(row.resolved_issues, ["bug_report"]);
  });

  it("closing sends nothing — the scope is read-only and the note says so", async () => {
    const store = makeStore();
    store.seed("CustomerCase", openCase());
    await closeCase(store.sr, {
      workspace: { id: "ws-1", owner_email: "alice@example.com" },
      customerCase: store.dump("CustomerCase")[0],
      closedBy: "alice@example.com",
    });
    const messages = store.dump("CaseMessage");
    assert.equal(messages.length, 1);
    assert.equal(messages[0].kind, "note");
    assert.notEqual(messages[0].kind, "outbound", "nothing may claim a reply was sent");
    assert.match(messages[0].body, /Nothing was sent from this system/);
    assert.equal(messages[0].intelligence.sent_by_system, false);
  });

  it("a close with no human closer is refused — a status nobody earned is fabricated", async () => {
    const store = makeStore();
    store.seed("CustomerCase", openCase());
    const out = await closeCase(store.sr, {
      workspace: { id: "ws-1" },
      customerCase: store.dump("CustomerCase")[0],
      closedBy: "",
    });
    assert.equal(out.ok, false);
    assert.match(out.error, /human closer/);
    assert.equal(store.dump("CustomerCase")[0].status, "open");
  });

  it("a case in another workspace cannot be closed through a forged id", async () => {
    const store = makeStore();
    store.seed("CustomerCase", openCase({ workspace_id: "ws-bob" }));
    const out = await closeCase(store.sr, {
      workspace: { id: "ws-1", owner_email: "alice@example.com" },
      customerCase: store.dump("CustomerCase")[0],
      closedBy: "alice@example.com",
    });
    assert.equal(out.ok, false);
    assert.equal(store.dump("CustomerCase")[0].status, "open");
  });

  it("a merged duplicate is CLOSED but was never resolved, and is not counted", () => {
    const merged = {
      id: "dup", workspace_id: "ws-1", status: "closed",
      closed_reason: MERGED_DUPLICATE, subject: "x [merged duplicate]",
    };
    const answered = {
      id: "real", workspace_id: "ws-1", status: "resolved",
      closed_reason: "answered_by_human", closed_by: "alice@example.com",
    };
    assert.equal(isRealClosure(merged), false);
    assert.equal(isRealClosure(answered), true);
    const view = buildCustomerOpsView([merged, answered], []);
    assert.equal(view.stats.resolved, 1, "the duplicate merge is inflating the Resolved tile");
    assert.equal(view.stats.merged_duplicates, 1);
  });

  it("the merge itself stamps the reason, so the count cannot drift back", async () => {
    const store = makeStore();
    // The concurrency shape: an earlier ingest already created a case for this
    // customer, and THIS ingest's lookup missed it (both ticks read before
    // either wrote), so it creates a second and the merge runs afterwards.
    store.seed("CustomerCase", {
      id: "dup-1", workspace_id: "ws-1", customer_email: "dana@acme.test", status: "open",
      subject: "Same problem", created_date: new Date(1).toISOString(),
      open_issues: [], linked_mission_ids: [],
    });
    const blind = {
      entities: new Proxy({}, {
        get(_x, name) {
          const real = store.sr.entities[String(name)];
          if (String(name) !== "CustomerCase") return real;
          return {
            ...real,
            get: real.get.bind(real),
            create: real.create.bind(real),
            update: real.update.bind(real),
            // The lost race: the pre-create lookup sees nothing.
            filter: async (q, sort, limit) =>
              (String(sort || "").startsWith("-last_message_at") ? [] : real.filter(q, sort, limit)),
          };
        },
      }),
    };
    await ingestCaseMessage(blind, {
      workspace: { id: "ws-1" },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      customerEmail: "dana@acme.test",
      channel: "email",
      subject: "Same problem",
      body: "again",
    });
    const closedRows = store.dump("CustomerCase").filter((c) => c.status === "closed");
    assert.equal(closedRows.length, 1, "the merge did not run");
    assert.equal(closedRows[0].closed_reason, MERGED_DUPLICATE);
    // The whole point: a merged row is CLOSED and is not a resolution.
    assert.equal(buildCustomerOpsView(store.dump("CustomerCase"), []).stats.resolved, 0);
    assert.equal(buildCustomerOpsView(store.dump("CustomerCase"), []).stats.merged_duplicates, 1);
  });
});

/* ── the money one: two dispatchers, one bug ───────────────────────────────── */

describe("+ · one customer bug can only ever dispatch one engineering session", () => {
  function engineeringStore() {
    const store = makeStore();
    store.seed("Workspace", {
      id: "ws-1", owner_email: "alice@example.com",
      member_emails: ["alice@example.com"], acl_epoch: 1,
    });
    store.seed("Repository", {
      id: "repo-1", workspace_id: "ws-1", full_name: "acme/billing", status: "active",
    });
    store.seed("CustomerCase", {
      id: "case-1", workspace_id: "ws-1", case_number: "CS-0001",
      customer_email: "dana@acme.test", subject: "API timeout", status: "open",
      category: "technical", needs_engineering: true, intent: "bug_report",
      linked_mission_ids: [], open_issues: [],
    });
    return store;
  }

  it("the founder presses the button, then the tick finds the work already dispatched", async () => {
    const store = engineeringStore();
    const spawned = await spawnEngineeringMissionFromCase(store.sr, {
      workspace: { id: "ws-1", owner_email: "alice@example.com", member_emails: ["alice@example.com"], acl_epoch: 1 },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      customerCase: store.dump("CustomerCase")[0],
      appendStepFn: async () => {},
      repo: "acme/billing",
    });
    assert.ok(spawned.mission?.id, JSON.stringify(spawned).slice(0, 200));
    const m1 = spawned.mission.id;
    assert.equal(store.dump("Mission").filter((m) => m.kind === "machine_queue").length, 1);

    // Five minutes later, the cron.
    const routed = await routeOneCase(store.sr, store.dump("CustomerCase").find((c) => c.id === "case-1"));

    /* THE observable. Before the shared key, this branch saw no Objective, made
     * one, and the objective tick delegated m2 — two real Claude Code sessions
     * billed against one customer bug. */
    assert.equal(routed.route, "engineering");
    assert.equal(routed.created_objective, false, "a second dispatcher opened an objective");
    assert.equal(routed.already_dispatched, true, JSON.stringify(routed));
    assert.equal(routed.mission_id, m1);
    assert.equal(store.dump("Objective").length, 0, "no Objective may exist alongside the founder's mission");
    assert.equal(store.dump("Mission").filter((m) => m.kind === "machine_queue").length, 1,
      "a second machine mission was enqueued for one bug");
  });

  it("and from the other end: an Objective already owns it, so the button spends nothing", async () => {
    const store = engineeringStore();
    const objective = await store.sr.entities.Objective.create({
      workspace_id: "ws-1", customer_case_id: "case-1", status: "executing",
      source: "customer_case", statement: "Resolve CS-0001",
    });
    await store.sr.entities.CustomerCase.update("case-1", { linked_objective_id: objective.id });

    const spawned = await spawnEngineeringMissionFromCase(store.sr, {
      workspace: { id: "ws-1", owner_email: "alice@example.com", member_emails: ["alice@example.com"], acl_epoch: 1 },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      customerCase: store.dump("CustomerCase")[0],
      appendStepFn: async () => { throw new Error("must not reach the funnel"); },
      repo: "acme/billing",
    });
    assert.equal(spawned.mission, null);
    assert.equal(spawned.already_linked, true);
    assert.equal(spawned.dispatched_via, "objective");
    assert.equal(spawned.objective_id, objective.id);
    assert.match(spawned.reason, /second Claude Code session/);
    assert.equal(store.dump("Mission").length, 0, "the button enqueued a mission on top of an objective");
  });

  it("the key is ONE function, and both callers read the same answer", async () => {
    const store = engineeringStore();
    const before = await engineeringDispatchForCase(store.sr, store.dump("CustomerCase")[0], { workspaceId: "ws-1" });
    assert.deepEqual(
      { dispatched: before.dispatched, via: before.via },
      { dispatched: false, via: null },
    );

    const mission = await store.sr.entities.Mission.create({ workspace_id: "ws-1", status: "running", kind: "machine_queue" });
    await store.sr.entities.CustomerCase.update("case-1", { linked_mission_ids: [mission.id] });
    const withMission = await engineeringDispatchForCase(
      store.sr, store.dump("CustomerCase")[0], { workspaceId: "ws-1" },
    );
    assert.equal(withMission.via, "mission");
    assert.equal(withMission.mission.id, mission.id);

    // A finished mission does not hold the case.
    await store.sr.entities.Mission.update(mission.id, { status: "completed" });
    const done = await engineeringDispatchForCase(store.sr, store.dump("CustomerCase")[0], { workspaceId: "ws-1" });
    assert.equal(done.dispatched, false);
  });

  it("a live mission in ANOTHER workspace never counts as this case's dispatch", async () => {
    const store = engineeringStore();
    const foreign = await store.sr.entities.Mission.create({ workspace_id: "ws-bob", status: "running" });
    await store.sr.entities.CustomerCase.update("case-1", { linked_mission_ids: [foreign.id] });
    const out = await engineeringDispatchForCase(store.sr, store.dump("CustomerCase")[0], { workspaceId: "ws-1" });
    assert.equal(out.dispatched, false, "a cross-tenant pointer must not satisfy the dedupe");
  });

  it("an Objective in another workspace does not own this case either", async () => {
    const store = engineeringStore();
    await store.sr.entities.Objective.create({
      workspace_id: "ws-bob", customer_case_id: "case-1", status: "executing",
    });
    const out = await engineeringDispatchForCase(store.sr, store.dump("CustomerCase")[0], { workspaceId: "ws-1" });
    assert.equal(out.dispatched, false);
  });
});

/* ── the fabrication path ──────────────────────────────────────────────────── */

describe("+ · six invented customers cannot reach a production inbox scan", () => {
  const saved = {};
  before(() => {
    saved.allow = process.env.STWIN_ALLOW_DEV_GMAIL;
    saved.ctx = process.env.NODE_TEST_CONTEXT;
    saved.env = process.env.NODE_ENV;
  });
  after(() => {
    if (saved.allow === undefined) delete process.env.STWIN_ALLOW_DEV_GMAIL;
    else process.env.STWIN_ALLOW_DEV_GMAIL = saved.allow;
    if (saved.ctx === undefined) delete process.env.NODE_TEST_CONTEXT;
    else process.env.NODE_TEST_CONTEXT = saved.ctx;
    if (saved.env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved.env;
  });
  beforeEach(() => {
    // A deployed Base44 function: no opt-in, no test runner, no NODE_ENV.
    process.env.STWIN_ALLOW_DEV_GMAIL = "0";
    delete process.env.NODE_TEST_CONTEXT;
    delete process.env.NODE_ENV;
  });

  it("the gate is closed by default in a deployed function", () => {
    assert.equal(devGmailFixturesEnabled(), false);
  });

  it("the literal dev token is REFUSED rather than exchanged for a fake inbox", async () => {
    await assert.rejects(
      () => gmailAccessTokenFromRefresh("dev_gmail_refresh"),
      /dev fixtures are disabled/i,
    );
  });

  it("and no case is ever written from the six samples", async () => {
    const store = makeStore();
    store.seed("Workspace", { id: "ws-1", owner_email: "alice@example.com", member_emails: [] });
    const enc = await encryptGitToken("dev_gmail_refresh", mailConnectionTokenContext({ workspace_id: "ws-1" }));
    store.seed("MailConnection", {
      id: "mc-dev", workspace_id: "ws-1", status: "active",
      token_ciphertext: enc.token_ciphertext, token_iv: enc.token_iv,
      created_date: new Date().toISOString(),
    });
    store.seed("CustomerCase", { id: "seed-noop", workspace_id: "ws-other", status: "closed" });

    // An empty query, so the six samples would all match — the fixture filters
    // itself by the query string, and a test that silently matched none of them
    // would pass whether or not the gate exists.
    const out = await syncMailboxes(store.sr, { query: "" });

    /* THE observable. The Settings page sends `dev_gmail_refresh` when the token
     * field is left empty, so this is exactly the shape a real deploy produces —
     * and it used to record Sam, Alex and Jordan as real customers with real
     * cases. The failure is now loud and empty-handed. */
    assert.equal(store.dump("CustomerCase").length, 1, "invented customers were written to the store");
    assert.equal(store.dump("CaseMessage").length, 0, "fabricated messages reached a real timeline");
    assert.match(String(out.mailboxes[0].error), /dev fixtures are disabled/i);
  });

  it("the dev fixture still works when a dev run asks for it", async () => {
    process.env.STWIN_ALLOW_DEV_GMAIL = "1";
    assert.equal(devGmailFixturesEnabled(), true);
    const access = await gmailAccessTokenFromRefresh("dev_gmail_refresh");
    const inbox = await gmailListMessages(access, { maxResults: 6 });
    assert.ok(inbox.messages.length >= 2);
  });

  it("the fake access token alone is not a way back in", async () => {
    await assert.rejects(
      () => gmailListMessages("dev-gmail-access-token", { maxResults: 6 }),
      /dev fixtures are disabled/i,
    );
  });
});

/* ── four more ways the work went quiet ────────────────────────────────────── */

describe("7 · a polite follow-up does not lower a case's assessed severity", () => {
  /* Classification reads ONE message. "thanks, any update?" scores as positive,
   * matches no urgency pattern, and used to be written straight onto the case —
   * so the GDPR complaint above it came back `normal`/`low` and left the founder
   * queue because the customer had manners. */
  async function ingest(store, { body, thread }) {
    return ingestCaseMessage(store.sr, {
      workspace: { id: "ws-1" },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      customerEmail: "dana@acme.test",
      channel: "email",
      subject: "About my account",
      body,
      threadKey: thread,
    });
  }

  it("the risk a first message earned survives the second one", async () => {
    const store = makeStore();
    const first = await ingest(store, {
      body: "This is a GDPR data deletion request and I expect it honoured.",
      thread: threadKeyFor("email", "t-sev"),
    });
    assert.equal(first.case.risk_level, "high");
    assert.equal(first.case.priority, "high");

    const second = await ingest(store, {
      body: "thanks, any update?",
      thread: threadKeyFor("email", "t-sev"),
    });

    // THE observable: same case, and the severity did not decay.
    assert.equal(second.case.id, first.case.id, "the follow-up joined a different case");
    assert.equal(second.case.risk_level, "high", "a courteous follow-up erased the risk");
    assert.equal(second.case.priority, "high", "a courteous follow-up erased the priority");
  });

  it("so the case is still in the founder's queue after the follow-up", async () => {
    const store = makeStore();
    await ingest(store, {
      body: "Escalating to our lawyer — this is a privacy violation.",
      thread: threadKeyFor("email", "t-queue"),
    });
    assert.equal(buildCustomerOpsView(store.dump("CustomerCase"), []).founder_queue.length, 1);

    await ingest(store, { body: "thank you, checking in", thread: threadKeyFor("email", "t-queue") });

    const view = buildCustomerOpsView(store.dump("CustomerCase"), []);
    assert.equal(
      view.founder_queue.length, 1,
      "the case dropped out of the founder queue because the customer was polite",
    );
  });

  it("but severity still RISES on a later message, because the ratchet only goes up", async () => {
    const store = makeStore();
    const calm = await ingest(store, {
      body: "Quick question about how to export data.",
      thread: threadKeyFor("email", "t-rise"),
    });
    assert.equal(calm.case.priority, "normal");

    const angry = await ingest(store, {
      body: "This is unacceptable, the API is down and I am furious. Get me a human.",
      thread: threadKeyFor("email", "t-rise"),
    });
    assert.equal(angry.case.priority, "critical", "a worse message must still raise the case");
    assert.equal(angry.case.risk_level, "high");
  });
});

describe("8 · merging a duplicate carries the customer's timeline, or refuses", () => {
  /**
   * The merge only fires on the race it exists for: another ingest created a
   * peer case between this one's lookup and its create. The store reproduces
   * exactly that by hiding the peers from the FIRST lookup only.
   */
  function racingStore({ breakHistoryMove = false } = {}) {
    const store = makeStore();
    store.seed("CustomerCase", {
      id: "case-a", workspace_id: "ws-1", customer_email: "dana@acme.test",
      case_number: "CS-A", subject: "Original", status: "open",
      channel_thread_id: "email:t-dup", created_date: "2023-01-01T00:00:00.000Z",
      priority: "normal", risk_level: "low", open_issues: [],
    });
    store.seed("CustomerCase", {
      id: "case-b", workspace_id: "ws-1", customer_email: "dana@acme.test",
      case_number: "CS-B", subject: "Duplicate", status: "open",
      channel_thread_id: "email:t-dup", created_date: "2023-01-02T00:00:00.000Z",
      priority: "critical", risk_level: "high", open_issues: [],
    });
    // The losing case already holds two of the customer's messages.
    store.seed("CaseMessage", {
      id: "cm-b1", case_id: "case-b", workspace_id: "ws-1", kind: "inbound",
      body: "first thing I told you", created_date: "2023-01-02T00:01:00.000Z",
    });
    store.seed("CaseMessage", {
      id: "cm-b2", case_id: "case-b", workspace_id: "ws-1", kind: "inbound",
      body: "second thing I told you", created_date: "2023-01-02T00:02:00.000Z",
    });

    const real = store.sr.entities;
    let lookups = 0;
    const sr = {
      entities: new Proxy({}, {
        get(_x, name) {
          const table = real[String(name)];
          if (name === "CustomerCase") {
            return {
              ...table,
              async filter(...args) {
                lookups += 1;
                // Call 1 is the pre-create lookup — the peer is not visible yet.
                return lookups === 1 ? [] : table.filter(...args);
              },
            };
          }
          if (name === "CaseMessage" && breakHistoryMove) {
            return { ...table, update: undefined };
          }
          return table;
        },
      }),
    };
    return { store, sr };
  }

  it("the losing case's messages move to the keeper, so the timeline is whole", async () => {
    const { store, sr } = racingStore();
    await ingestCaseMessage(sr, {
      workspace: { id: "ws-1" },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      customerEmail: "dana@acme.test",
      channel: "email",
      subject: "Duplicate",
      body: "and a third thing",
      threadKey: "email:t-dup",
    });

    const cases = store.dump("CustomerCase");
    const b = cases.find((c) => c.id === "case-b");
    assert.equal(b.status, "closed", "the duplicate was not merged away");
    assert.equal(b.closed_reason, MERGED_DUPLICATE);

    // THE observable: no message is left pointing at the closed case.
    const stranded = store.dump("CaseMessage").filter((m) => m.case_id === "case-b");
    assert.deepEqual(stranded, [], "the merge orphaned the customer's messages on a closed case");
    const onKeeper = store.dump("CaseMessage").filter((m) => m.case_id === "case-a");
    assert.equal(onKeeper.length, 3, "the keeper is missing history the customer wrote");
  });

  it("and the merged case's severity is kept, not the keeper's milder one", async () => {
    const { store, sr } = racingStore();
    await ingestCaseMessage(sr, {
      workspace: { id: "ws-1" },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      customerEmail: "dana@acme.test",
      channel: "email",
      subject: "Duplicate",
      body: "and a third thing",
      threadKey: "email:t-dup",
    });
    const keeper = store.dump("CustomerCase").find((c) => c.id === "case-a");
    assert.equal(keeper.priority, "critical", "the merge threw away the worse assessment");
    assert.equal(keeper.risk_level, "high");
  });

  it("when the history cannot be carried the merge is REFUSED and says so", async () => {
    const { store, sr } = racingStore({ breakHistoryMove: true });
    await ingestCaseMessage(sr, {
      workspace: { id: "ws-1" },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      customerEmail: "dana@acme.test",
      channel: "email",
      subject: "Duplicate",
      body: "and a third thing",
      threadKey: "email:t-dup",
    });

    // THE observable: an untidy pair of open cases beats a tidy closed one whose
    // messages nobody will read again.
    const b = store.dump("CustomerCase").find((c) => c.id === "case-b");
    assert.notEqual(b.status, "closed", "a lossy merge was completed anyway");
    assert.equal(store.dump("CaseMessage").filter((m) => m.case_id === "case-b").length, 2);

    const note = store.dump("CaseMessage").find((m) => m.intelligence?.merge_refused);
    assert.ok(note, "the refusal was silent — the founder has two open cases and no reason");
    assert.match(note.body, /merge refused/i);
  });
});

describe("9 · an escalation count nothing writes reads UNKNOWN, not zero", () => {
  it("stats.escalated is null, because no code path writes that status", () => {
    const view = buildCustomerOpsView([
      { id: "c1", status: "open", priority: "normal", risk_level: "low" },
      { id: "c2", status: "human_required", priority: "high", risk_level: "medium" },
    ], []);

    // THE observable: not 0. A 0 on an escalations tile reads as "nothing is
    // escalated", which is the flattering reading of a number never measured.
    assert.equal(view.stats.escalated, null);
    assert.notEqual(view.stats.escalated, 0);
  });

  it("and the count that IS real is still reported next to it", () => {
    const view = buildCustomerOpsView([
      { id: "c1", status: "human_required", priority: "high", risk_level: "low" },
      { id: "c2", status: "human_required", priority: "normal", risk_level: "low" },
      { id: "c3", status: "open", priority: "normal", risk_level: "low" },
    ], []);
    assert.equal(view.stats.human_required, 2, "the real escalation count must stay available");
    assert.equal(view.stats.escalated, null);
  });
});

describe("10 · a failed engineering attempt is retried, and the retries are bounded", () => {
  function dispatchStore() {
    const store = makeStore();
    store.seed("Workspace", {
      id: "ws-1", owner_email: "alice@example.com",
      member_emails: ["alice@example.com"], acl_epoch: 1,
    });
    store.seed("CustomerCase", {
      id: "case-1", workspace_id: "ws-1", case_number: "CS-0001",
      customer_email: "dana@acme.test", subject: "API timeout", status: "open",
      category: "technical", needs_engineering: true, intent: "bug_report",
      linked_mission_ids: [], open_issues: [],
    });
    return store;
  }
  const failedObjective = (store, n) => store.seed("Objective", {
    id: `obj-failed-${n}`, workspace_id: "ws-1", customer_case_id: "case-1",
    status: "failed", source: "customer_case", statement: "Resolve CS-0001",
  });

  it("a failed objective does not own the case forever", async () => {
    const store = dispatchStore();
    failedObjective(store, 1);
    const out = await engineeringDispatchForCase(
      store.sr, store.dump("CustomerCase")[0], { workspaceId: "ws-1" },
    );
    // THE observable: before this, one dead attempt buried the case for good.
    assert.equal(out.dispatched, false, "a failed attempt still blocks the retry");
    assert.equal(out.failed_attempts, 1);
    assert.equal(out.attempts_exhausted, false);
  });

  it("but an ACHIEVED or CANCELLED objective still does — those settled the case", async () => {
    for (const status of ["achieved", "cancelled", "executing", "planning", "blocked"]) {
      const store = dispatchStore();
      store.seed("Objective", {
        id: "obj-1", workspace_id: "ws-1", customer_case_id: "case-1",
        status, source: "customer_case", statement: "Resolve CS-0001",
      });
      const out = await engineeringDispatchForCase(
        store.sr, store.dump("CustomerCase")[0], { workspaceId: "ws-1" },
      );
      assert.equal(out.dispatched, true, `${status} must keep owning the case`);
      assert.equal(out.via, "objective");
    }
  });

  it("the retry is bounded, and the bound is a named number", async () => {
    const store = dispatchStore();
    for (let n = 1; n <= MAX_ENGINEERING_DISPATCH_ATTEMPTS; n += 1) failedObjective(store, n);
    const out = await engineeringDispatchForCase(
      store.sr, store.dump("CustomerCase")[0], { workspaceId: "ws-1" },
    );
    assert.equal(out.failed_attempts, MAX_ENGINEERING_DISPATCH_ATTEMPTS);
    assert.equal(out.attempts_exhausted, true, "the retry had no ceiling");
  });

  it("exhaustion escalates to a person instead of going quiet", async () => {
    const store = dispatchStore();
    for (let n = 1; n <= MAX_ENGINEERING_DISPATCH_ATTEMPTS; n += 1) failedObjective(store, n);

    const routed = await routeOneCase(store.sr, store.dump("CustomerCase")[0]);

    assert.equal(routed.attempts_exhausted, true, JSON.stringify(routed));
    assert.equal(routed.created_objective, false, "an unbounded retry opened attempt four");
    assert.equal(routed.escalated_to_human, true);

    /* THE observable: the case is in a human's queue and the timeline says why.
     * A case that merely stops being dispatched is the original defect with a
     * counter attached — nobody is working it and nobody knows. */
    const c = store.dump("CustomerCase")[0];
    assert.equal(c.status, "human_required");
    assert.equal(c.needs_founder, true);
    const note = store.dump("CaseMessage").find((m) => m.intelligence?.engineering_attempts_exhausted);
    assert.ok(note, "engineering gave up without telling anyone");
    assert.match(note.body, /gave up/i);
    assert.equal(note.intelligence.max_attempts, MAX_ENGINEERING_DISPATCH_ATTEMPTS);
  });

  it("and it is told once, not once per tick", async () => {
    const store = dispatchStore();
    for (let n = 1; n <= MAX_ENGINEERING_DISPATCH_ATTEMPTS; n += 1) failedObjective(store, n);
    await routeOneCase(store.sr, store.dump("CustomerCase")[0]);
    await routeOneCase(store.sr, store.dump("CustomerCase")[0]);
    const notes = store.dump("CaseMessage").filter((m) => m.intelligence?.engineering_attempts_exhausted);
    assert.equal(notes.length, 1, "the five-minute tick spammed the customer's timeline");
  });
});

describe("11 · a reply can thread in the CUSTOMER's client, not just in ours", () => {
  it("the ingest keeps the RFC Message-ID a reply has to quote", async () => {
    const store = makeStore();
    await syncChannelMessagesToCases(store.sr, {
      workspace: { id: "ws-1" },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      messages: [{
        id: "g1",
        threadId: "t1",
        from: "Dana <dana@acme.test>",
        subject: "API timeout",
        body_text: "the API times out on every call",
        body_source: "full",
        message_id_header: "<CAF=dana-original@mail.gmail.com>",
      }],
      channel: "email",
    });

    /* THE observable. `threadId` is Gmail's id for OUR copy and threads nothing
     * in the customer's mail client — `In-Reply-To` must quote this header.
     * Ingest used to drop it; a reply then arrived detached from the request
     * the customer actually sent. */
    const msg = store.dump("CaseMessage").find((m) => m.kind === "inbound");
    assert.equal(msg.intelligence.message_id_header, "<CAF=dana-original@mail.gmail.com>");
  });

  it("a message that carried no such header stores null, not a manufactured one", async () => {
    const store = makeStore();
    await syncChannelMessagesToCases(store.sr, {
      workspace: { id: "ws-1" },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      messages: [{
        id: "g2", threadId: "t2", from: "Dana <dana@acme.test>",
        subject: "no header", body_text: "hello", body_source: "full",
      }],
      channel: "email",
    });
    // A header built from the Gmail message id would thread nothing while
    // looking like it should. UNKNOWN is stored as null.
    const msg = store.dump("CaseMessage").find((m) => m.kind === "inbound");
    assert.equal(msg.intelligence.message_id_header, null);
  });
});

/* ── the bridge keeps its old promises ─────────────────────────────────────── */

describe("+ · the ingest still refuses what it always refused", () => {
  it("a message with no From address is skipped and named, not guessed at", async () => {
    const store = makeStore();
    const out = await syncChannelMessagesToCases(store.sr, {
      workspace: { id: "ws-1" },
      ownerEmail: "alice@example.com",
      members: ["alice@example.com"],
      messages: [{ id: "g1", from: "", subject: "who?", body_text: "hello" }],
      channel: "email",
    });
    assert.equal(out.synced, 0);
    assert.equal(out.results[0].reason, "no_from_email");
    assert.equal(store.dump("CustomerCase").length, 0, "a case with no customer is not a case");
  });
});
