/**
 * THE CALENDAR THE USER SCHEDULES AGAINST, DRIVEN THROUGH THE REAL HANDLER.
 *
 * Imports the real `workspace/index.ts` with `Deno.serve` intercepted, over
 * the in-memory client beside this file, and drives the social actions the
 * way the SPA and the clock call them. Every scenario records the rows the
 * handler wrote and the answer it gave — never source text.
 *
 * Scenarios, one per audit finding (the Node suite that grades each is named):
 *   listCap — 500 older posts, then one scheduled for tomorrow: is it listed?
 *             (a-post-the-user-just-scheduled-is-on-their-calendar.test.mjs)
 *   slotRead — their fixed hours cannot be read: what is the user told?
 *             (an-unreadable-fixed-hour-is-not-no-fixed-hours.test.mjs)
 *   slotRace — two fills of "the next fixed hour" at once: one instant or two?
 *             (two-fills-of-one-fixed-hour-hold-two-hours.test.mjs)
 *   createNext — the sentence the user is shown after scheduling, per account state
 *             (scheduled-says-what-will-happen-to-the-post.test.mjs)
 *   moveRace — the user moves a due post while the tick is mid-batch, and moves a
 *             post the tick took between their read and their write
 *             (a-post-the-user-moved-is-not-published-at-the-old-time.test.mjs)
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as a failure, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/social-calendar-probe.mjs
 */
import { createClient, resetSupabaseFake, seedWorkspace, seedTenantRow, dump } from "./supabase-fake.js";
import { SOCIAL_DEPARTMENT_ID } from "../../../supabase/functions/_shared/social-lead-edge.ts";
import { encryptToken } from "../../../supabase/functions/_shared/social-account-edge.ts";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

/* The publisher, when a scenario installs one; otherwise any fetch is a
 * harness defect. */
let publisher = null;
globalThis.fetch = (...args) => {
  if (publisher) return publisher(...args);
  throw new Error(`social-calendar-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=social-calendar-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/* One named table can be made to fail its reads, resolved the way postgrest
 * resolves a failure — `{ data: null, error }` — never thrown. */
const sr = createClient();
const realFrom = sr.from;
const unreadable = new Set();
/* One-shot: runs right after the next `.maybeSingle()` on that table
 * resolves — the gap between a handler's read and its write. */
const afterRead = new Map();
sr.from = (name) => {
  const b = realFrom(name);
  if (afterRead.has(name)) {
    const single = b.maybeSingle;
    b.maybeSingle = async () => {
      const out = await single();
      const hook = afterRead.get(name);
      afterRead.delete(name);
      if (hook) await hook(out);
      return out;
    };
  }
  if (!unreadable.has(name)) return b;
  const fail = { data: null, error: { code: "57014", message: `probe: ${name} read timed out` } };
  b.then = (ok, ko) => Promise.resolve(fail).then(ok, ko);
  b.maybeSingle = async () => fail;
  return b;
};

const MIN = 60 * 1000;
const OWNER = "founder@example.com";

async function call(ws, body, bearer = OWNER) {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ workspace_id: ws.id, ...body }),
  }));
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 200) }; }
  return { status: res.status, body: parsed };
}

function company() {
  resetSupabaseFake();
  unreadable.clear();
  afterRead.clear();
  publisher = null;
  return seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
}

const results = {};

/* ── listCap · the calendar after 500 posts ────────────────────────────── */
{
  const ws = company();
  const base = Date.now() - 200 * 24 * 60 * MIN;
  for (let i = 0; i < 500; i += 1) {
    seedTenantRow("social_post", ws.id, {
      status: "live",
      body: `old ${i}`,
      networks: ["linkedin"],
      media_ids: [],
      permalink: `https://example.test/${i}`,
      external_post_id: `e${i}`,
      scheduled_at: new Date(base + i * 8 * 60 * MIN).toISOString(),
    });
  }
  const created = await call(ws, {
    action: "social_post_create",
    body: "tomorrow's launch post",
    networks: ["linkedin"],
    scheduled_at: new Date(Date.now() + 24 * 60 * MIN).toISOString(),
    timezone: "UTC",
  });
  const list = await call(ws, { action: "social_post_list" });
  const posts = list.body.posts || [];
  results.listCap = {
    createStatus: created.status,
    listStatus: list.status,
    listed: posts.length,
    stored: dump("social_post").length,
    newPostListed: posts.some((p) => p.body === "tomorrow's launch post"),
    truncated: list.body.truncated ?? null,
    total: list.body.total ?? null,
    newestLiveListed: posts.some((p) => p.body === "old 499"),
    ascending: posts.every((p, i) => i === 0
      || String(posts[i - 1].scheduled_at || "") <= String(p.scheduled_at || "")),
  };
}

/* ── slotRead · their fixed hours could not be read ──────────────────────── */
async function slotRead(fail) {
  const ws = company();
  for (let weekday = 0; weekday < 7; weekday += 1) {
    seedTenantRow("social_slot", ws.id, {
      weekday, hour: 9, minute: 0, timezone: "UTC", networks: ["linkedin"], active: true,
    });
  }
  if (fail) unreadable.add(fail);
  const created = await call(ws, {
    action: "social_post_create",
    use_next_slot: true,
    body: "into the next fixed hour",
    networks: ["linkedin"],
    timezone: "UTC",
  });
  unreadable.clear();
  return {
    status: created.status,
    reason: created.body.reason ?? null,
    error: created.body.error ?? null,
    keys: Object.keys(created.body).sort(),
    posts: dump("social_post").length,
    slots_in_table: dump("social_slot").length,
  };
}
results.slotRead = {
  control: await slotRead(null),
  slotsFailed: await slotRead("social_slot"),
  bookedFailed: await slotRead("social_post"),
};

/* ── slotRace · two fills of the next fixed hour, at once ──────────────── */
{
  const ws = company();
  for (let weekday = 0; weekday < 7; weekday += 1) {
    seedTenantRow("social_slot", ws.id, {
      weekday, hour: 9, minute: 0, timezone: "UTC", networks: ["linkedin"], active: true,
    });
  }
  const fill = (body) => call(ws, {
    action: "social_post_create", use_next_slot: true, body, networks: ["linkedin"], timezone: "UTC",
  });
  // A double-submit, two tabs, or two employees holding social:fill_slot.
  const [one, two] = await Promise.all([fill("post one"), fill("post two")]);
  const rows = dump("social_post");
  // Then the user drags one of them away: its hour is theirs to fill again.
  const moved = rows[0]
    ? await call(ws, {
      action: "social_post_reschedule",
      post_id: rows[0].id,
      scheduled_at: new Date(Date.now() + 30 * 24 * 60 * MIN).toISOString(),
    })
    : null;
  const third = await fill("post three");
  const after = dump("social_post");
  results.slotRace = {
    statuses: [one.status, two.status],
    slotsUsed: [one.body.slot_used ?? null, two.body.slot_used ?? null],
    instants: rows.map((r) => r.scheduled_at),
    distinct: new Set(rows.map((r) => r.scheduled_at)).size,
    movedStatus: moved ? moved.status : null,
    thirdStatus: third.status,
    thirdSlot: third.body.slot_used ?? null,
    freedInstant: rows[0] ? rows[0].scheduled_at : null,
    afterDistinctScheduled: new Set(after.filter((r) => r.status === "scheduled").map((r) => r.scheduled_at)).size,
    afterScheduled: after.filter((r) => r.status === "scheduled").length,
  };
}

/* ── createNext · what the user is told the moment a post is scheduled ────── */
async function createNext({ account = null, publisher = true, fail = null } = {}) {
  const ws = company();
  seedTenantRow("agents", ws.id, {
    display_name: "Sol", status: "active", hire_phase: "ready",
    outcome_owner: true, leads_department_id: SOCIAL_DEPARTMENT_ID,
  });
  if (account) {
    seedTenantRow("social_account", ws.id, {
      network: "linkedin", adapter: "ayrshare", token_ciphertext: "sealed", ...account,
    });
  }
  if (publisher) Deno.env.set("AYRSHARE_API_KEY", "probe-publisher-key");
  else Deno.env.delete("AYRSHARE_API_KEY");
  if (fail) unreadable.add(fail);
  const created = await call(ws, {
    action: "social_post_create",
    body: "a post with a lead on the calendar",
    networks: ["linkedin"],
    scheduled_at: new Date(Date.now() + 24 * 60 * MIN).toISOString(),
    timezone: "UTC",
  });
  unreadable.clear();
  Deno.env.delete("AYRSHARE_API_KEY");
  return { status: created.status, next: created.body.next ?? null, posts: dump("social_post").length };
}
results.createNext = {
  connected: await createNext({ account: { status: "connected" } }),
  notConnected: await createNext(),
  needsReconnect: await createNext({ account: { status: "needs_reconnect" } }),
  noPublisher: await createNext({ account: { status: "connected" }, publisher: false }),
  accountsUnread: await createNext({ account: { status: "connected" }, fail: "social_account" }),
};

/* ── moveRace · the user moves a post while the clock is working ───────────── */
Deno.env.set("SOCIAL_ACCOUNT_SECRET", "social-calendar-probe-secret");
const RAW_CLOCK = "stsa_social_calendar_probe_clock";

async function dueCompany() {
  const ws = company();
  seedTenantRow("agents", ws.id, {
    display_name: "Sol", status: "active", hire_phase: "ready",
    outcome_owner: true, leads_department_id: SOCIAL_DEPARTMENT_ID,
  });
  seedTenantRow("social_account", ws.id, {
    network: "linkedin", adapter: "ayrshare", status: "connected",
    token_ciphertext: await encryptToken("tenant-own-key"),
  });
  seedTenantRow("service_tokens", ws.id, {
    token_hash: await hashServiceToken(RAW_CLOCK), scopes: ["integration:use"], expires_at: null,
  });
  return ws;
}
const duePost = (ws, id, body, minutesAgo) => seedTenantRow("social_post", ws.id, {
  id, body, status: "scheduled", networks: ["linkedin"], media_ids: [], created_by: `u-${OWNER}`,
  scheduled_at: new Date(Date.now() - minutesAgo * MIN).toISOString(),
});
const published = [];
function installPublisher(onFirst) {
  published.length = 0;
  let first = onFirst;
  publisher = async (_url, init) => {
    const sent = JSON.parse(String(init?.body || "{}"));
    published.push(sent.post);
    if (first) { const h = first; first = null; await h(); }
    const n = published.length;
    return new Response(JSON.stringify({ id: `x-${n}`, postIds: [{ id: `x-${n}`, postUrl: `https://example.test/x-${n}` }] }),
      { status: 200, headers: { "content-type": "application/json" } });
  };
}

async function midBatchMove(withMove) {
  const ws = await dueCompany();
  duePost(ws, "post-1", "first due post", 12);
  duePost(ws, "post-2", "second due post — the user moves this one", 11);
  const nextWeek = new Date(Date.now() + 7 * 24 * 60 * MIN).toISOString();
  let move = null;
  // While post-1 is with the network, the user drags post-2 to next week.
  installPublisher(withMove
    ? async () => { move = await call(ws, { action: "social_post_reschedule", post_id: "post-2", scheduled_at: nextWeek }); }
    : null);
  Deno.env.set("AYRSHARE_API_KEY", "probe-publisher-key");
  const tick = await call(ws, { action: "social_publish_due" }, RAW_CLOCK);
  Deno.env.delete("AYRSHARE_API_KEY");
  const p2 = dump("social_post").find((p) => p.id === "post-2") || {};
  return {
    tickStatus: tick.status,
    tickResults: tick.body.results ?? null,
    moveStatus: move ? move.status : null,
    moveOk: move ? Boolean(move.body.ok) : null,
    publishedBodies: [...published],
    post2Status: p2.status ?? null,
    post2MovedToNextWeek: p2.scheduled_at === nextWeek,
  };
}

async function moveAfterClaim() {
  const ws = await dueCompany();
  duePost(ws, "post-3", "a post the clock already sent", 5);
  // Their reschedule reads the post while it is still `scheduled`; before them
  // write lands, a tick claims it and it goes out.
  afterRead.set("social_post", async () => {
    await realFrom("social_post").update({
      status: "live", permalink: "https://example.test/sent", external_post_id: "sent-1",
    }).eq("id", "post-3");
  });
  const move = await call(ws, {
    action: "social_post_reschedule", post_id: "post-3",
    scheduled_at: new Date(Date.now() + 2 * 24 * 60 * MIN).toISOString(),
  });
  const p3 = dump("social_post").find((p) => p.id === "post-3") || {};
  return { moveStatus: move.status, moveReason: move.body.reason ?? null, post3Status: p3.status ?? null };
}

results.moveRace = {
  control: await midBatchMove(false),
  moved: await midBatchMove(true),
  afterClaim: await moveAfterClaim(),
};

console.log(JSON.stringify(results));
