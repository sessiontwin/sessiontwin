/**
 * A POST LIVE ON ONE NETWORK IS NEVER POSTED THERE TWICE.
 *
 * Measured on main (sessiontwin a39fdc8), through the real `workspace`
 * handler: a post names LinkedIn and X. The clock's tick sends it; LinkedIn
 * answers with an id and a URL, X answers 503. `publishPost` folds that to
 * `failed` — correctly, the post did not go out everywhere — and
 * `postUpdateFromOutcome` wrote the failure with `permalink: null`,
 * `external_post_id: null` and the row's `networks` untouched. `failed` is a
 * state `social_post_reschedule` accepts, so the user moved the card, and the next
 * due tick sent it to BOTH networks again: LinkedIn got the same post a second
 * time, under their brand, and the row no longer held the link to the first one.
 * A published post cannot be recalled.
 *
 * The fix lives in the two shared modules (`_shared/social-publish-edge.ts`,
 * `_shared/social-post-edge.ts`):
 *
 *   · a partly-live outcome keeps its status word (`failed` / `unknown` — the
 *     table's CHECK knows six and no migration is needed), narrows the row's
 *     `networks` to the ones still owed, and a `failed` row keeps the first
 *     live permalink and post id;
 *   · `reschedule` moves only the owed networks, takes a `liveNetworks` list
 *     from a caller that read `social_publish_attempt`, and refuses with
 *     `nothing_left_to_publish` when nothing is owed.
 *
 * The handler half runs a probe written to a temp directory under Deno, over
 * the in-memory client in `test/harness/supabase-plane/` (read, never
 * edited). `deno` missing is NOT_MEASURED, never a quiet pass.
 */
import { it, after } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHARED = join(ROOT, "supabase", "functions", "_shared");
const HARNESS = join(ROOT, "test", "harness", "supabase-plane");
const pub = await import(pathToFileURL(join(SHARED, "social-publish-edge.ts")).href);
const cal = await import(pathToFileURL(join(SHARED, "social-post-edge.ts")).href);

const LI_LINK = "https://linkedin.example/feed/li-1";
const LI_ID = "urn:li:share:1";
const ACCOUNTS = [
  { network: "linkedin", status: "connected", token_expires_at: null },
  { network: "x", status: "connected", token_expires_at: null },
];
const POST = {
  id: "p-two",
  body: "Launching today.",
  networks: ["linkedin", "x"],
  media_ids: [],
  created_by: "user-1",
  scheduled_at: "2026-10-11T09:00:00Z",
  status: "scheduled",
};

/** LinkedIn lands; X answers whatever `x` says. */
function adapterFor(x) {
  const calls = [];
  const fn = async ({ network }) => {
    calls.push(network);
    if (network === "linkedin") return { ok: true, post_id: LI_ID, permalink: LI_LINK };
    return x;
  };
  return { fn, calls };
}

describe("the outcome of a pass that landed on one network of two", () => {
  it("a failed partial keeps LinkedIn's link and owes only X", async () => {
    const { fn } = adapterFor({ ok: false, retryable: true, error: "platform returned 503" });
    const outcome = await pub.publishPost({ post: POST, accounts: ACCOUNTS, networks: POST.networks, adapter: fn });
    assert.equal(outcome.status, "failed", "the fold stays pessimistic: not live everywhere is not live");
    const update = pub.postUpdateFromOutcome(outcome);
    assert.equal(update.status, "failed");
    assert.ok(cal.SOCIAL_POST_STATUSES.includes(update.status), "a status word the table and the calendar know");
    assert.equal(update.permalink, LI_LINK, "the link to the copy that went out was erased from the row");
    assert.equal(update.external_post_id, LI_ID);
    assert.deepEqual(update.networks, ["x"], "the row still names LinkedIn, so moving it posts there again");
    assert.match(update.blocked_reason, /linkedin/i);
    assert.match(update.blocked_reason, /503/);
  });

  it("an unknown partial owes only X and still carries no link", async () => {
    const { fn } = adapterFor({ ok: null, error: "no id" });
    const outcome = await pub.publishPost({ post: POST, accounts: ACCOUNTS, networks: POST.networks, adapter: fn });
    assert.equal(outcome.status, "unknown");
    const update = pub.postUpdateFromOutcome(outcome);
    assert.equal(update.status, "unknown");
    assert.equal(update.permalink, null, "Unknown must never carry a link");
    assert.deepEqual(update.networks, ["x"], "a partly unknown post follows the same rule");
  });

  it("control: a pass that landed nowhere leaves the row's networks alone", async () => {
    const outcome = await pub.publishPost({
      post: POST, accounts: ACCOUNTS, networks: POST.networks,
      adapter: async () => ({ ok: false, retryable: true, error: "platform returned 503" }),
    });
    const update = pub.postUpdateFromOutcome(outcome);
    assert.equal(update.status, "failed");
    assert.equal(update.permalink, null);
    assert.equal("networks" in update, false, "nothing went out, so nothing is narrowed");
  });

  it("the pass that finishes X keeps the first link, LinkedIn's", async () => {
    const outcome = await pub.publishPost({
      post: { ...POST, networks: ["x"], status: "scheduled", permalink: LI_LINK, external_post_id: LI_ID },
      accounts: ACCOUNTS,
      networks: ["x"],
      adapter: async () => ({ ok: true, post_id: "x-1", permalink: "https://x.example/x-1" }),
    });
    const update = pub.postUpdateFromOutcome(outcome);
    assert.equal(update.status, "live");
    assert.equal(update.permalink, LI_LINK);
    assert.equal(update.external_post_id, LI_ID);
  });
});

describe("reschedule moves only what is owed", () => {
  const WHEN = "2026-10-12T09:00:00Z";

  it("narrows to the networks with no live attempt, read by the caller", () => {
    const r = cal.reschedule({ status: "failed", networks: ["linkedin", "x"] }, WHEN, ["linkedin"]);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.row.networks, ["x"]);
  });

  it("refuses, by name, when every network it named already has it", () => {
    const r = cal.reschedule({ status: "unknown", networks: ["linkedin", "x"] }, WHEN, ["linkedin", "x"]);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "nothing_left_to_publish");
  });

  it("refuses a row that carries a live link and owes nothing", () => {
    const r = cal.reschedule(
      { status: "failed", networks: [], permalink: LI_LINK, external_post_id: LI_ID },
      WHEN,
    );
    assert.equal(r.ok, false);
    assert.equal(r.reason, "nothing_left_to_publish");
  });

  it("control: a post that went out nowhere is moved with every network", () => {
    const r = cal.reschedule({ status: "failed", networks: ["linkedin", "x"] }, WHEN);
    assert.equal(r.ok, true);
    assert.equal("networks" in r.row, false);
  });
});

/* ── The handler: tick, move, tick ─────────────────────────────────────── */

const PROBE = String.raw`
import { createClient, resetSupabaseFake, seedWorkspace, seedTenantRow, dump } from "${pathToFileURL(join(HARNESS, "supabase-fake.js")).href}";
import { SOCIAL_DEPARTMENT_ID } from "${pathToFileURL(join(SHARED, "social-lead-edge.ts")).href}";
import { encryptToken } from "${pathToFileURL(join(SHARED, "social-account-edge.ts")).href}";
import { hashServiceToken } from "${pathToFileURL(join(SHARED, "service-token.ts")).href}";

let publisher = null;
globalThis.fetch = (...args) => {
  if (publisher) return publisher(...args);
  throw new Error("partly-live probe: unexpected real fetch — " + args[0]);
};
let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import("${pathToFileURL(join(ROOT, "supabase", "functions", "workspace", "index.ts")).href}?v=partly-live-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SOCIAL_ACCOUNT_SECRET", "partly-live-probe-secret");
createClient();

const OWNER = "founder@example.com";
const CLOCK = "stsa_partly_live_probe_clock";
const MIN = 60 * 1000;

async function call(ws, body, bearer = OWNER) {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
    body: JSON.stringify({ workspace_id: ws.id, ...body }),
  }));
  const text = await res.text();
  try { return { status: res.status, body: JSON.parse(text) }; }
  catch { return { status: res.status, body: { unparsed: text.slice(0, 200) } }; }
}

const calls = [];
let xAnswers = [];
function install() {
  calls.length = 0;
  publisher = async (_url, init) => {
    const sent = JSON.parse(String(init?.body || "{}"));
    const network = String((sent.platforms || [])[0] || "");
    calls.push(network);
    if (network === "linkedin") {
      return new Response(JSON.stringify({ postIds: [{ id: "${LI_ID}", postUrl: "${LI_LINK}" }] }),
        { status: 200, headers: { "content-type": "application/json" } });
    }
    const n = calls.filter((c) => c === network).length;
    const status = xAnswers[n - 1] ?? 503;
    if (status === 200) {
      return new Response(JSON.stringify({ postIds: [{ id: "x-" + n, postUrl: "https://x.example/x-" + n }] }),
        { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ message: "unavailable" }),
      { status, headers: { "content-type": "application/json" } });
  };
}

async function scenario(answers) {
  resetSupabaseFake();
  xAnswers = answers;
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedTenantRow("agents", ws.id, {
    display_name: "Sol", status: "active", hire_phase: "ready",
    outcome_owner: true, leads_department_id: SOCIAL_DEPARTMENT_ID,
  });
  for (const network of ["linkedin", "x"]) {
    seedTenantRow("social_account", ws.id, {
      network, adapter: "ayrshare", status: "connected",
      token_ciphertext: await encryptToken("tenant-own-key-" + network),
    });
  }
  seedTenantRow("service_tokens", ws.id, {
    token_hash: await hashServiceToken(CLOCK), scopes: ["integration:use"], expires_at: null,
  });
  seedTenantRow("social_post", ws.id, {
    id: "post-two", body: "launching today", status: "scheduled", networks: ["linkedin", "x"],
    media_ids: [], created_by: "u-" + OWNER,
    scheduled_at: new Date(Date.now() - 5 * MIN).toISOString(),
  });
  install();
  Deno.env.set("AYRSHARE_API_KEY", "probe-publisher-key");
  const tick1 = await call(ws, { action: "social_publish_due" }, CLOCK);
  const afterTick1 = { ...(dump("social_post").find((p) => p.id === "post-two") || {}) };
  const move = await call(ws, {
    action: "social_post_reschedule", post_id: "post-two",
    scheduled_at: new Date(Date.now() - 1000).toISOString(),
  });
  const afterMove = { ...(dump("social_post").find((p) => p.id === "post-two") || {}) };
  const tick2 = await call(ws, { action: "social_publish_due" }, CLOCK);
  Deno.env.delete("AYRSHARE_API_KEY");
  const end = dump("social_post").find((p) => p.id === "post-two") || {};
  const pick = (r) => ({ status: r.status ?? null, networks: r.networks ?? null,
    permalink: r.permalink ?? null, external_post_id: r.external_post_id ?? null,
    blocked_reason: r.blocked_reason ?? null });
  return {
    tick1Status: tick1.status,
    tick2Status: tick2.status,
    tick2Results: tick2.body.results ?? null,
    moveStatus: move.status,
    moveReason: move.body.reason ?? null,
    calls: [...calls],
    afterTick1: pick(afterTick1),
    afterMove: pick(afterMove),
    end: pick(end),
    liveAttempts: dump("social_publish_attempt").filter((a) => a.status === "live").map((a) => a.network),
  };
}

console.log(JSON.stringify({
  xFailsTwice: await scenario([503, 503]),
  xLandsSecond: await scenario([503, 200]),
}));
`;

const DIR = mkdtempSync(join(tmpdir(), "partly-live-probe-"));
after(() => rmSync(DIR, { recursive: true, force: true }));

let probed = null;
function probe() {
  if (probed) return probed;
  const file = join(DIR, "probe.mjs");
  writeFileSync(file, PROBE);
  let stdout;
  try {
    stdout = execFileSync("deno", ["run", "-A", "--config", join(HARNESS, "deno.json"), file], {
      cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) {
      assert.fail("NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass");
    }
    throw err;
  }
  probed = JSON.parse(stdout.trim().split("\n").pop());
  return probed;
}

describe("through the real handler: LinkedIn live, X 503, the user moves it, the clock ticks", () => {
  for (const name of ["xFailsTwice", "xLandsSecond"]) {
    it(`${name}: the first tick reached both networks and kept LinkedIn's link`, () => {
      const R = probe()[name];
      assert.equal(R.tick1Status, 200, JSON.stringify(R));
      assert.deepEqual(R.calls.slice(0, 2), ["linkedin", "x"], "control: the first tick sent to both — " + JSON.stringify(R));
      assert.equal(R.afterTick1.status, "failed", JSON.stringify(R));
      assert.equal(R.afterTick1.permalink, LI_LINK, "the row lost the link to the copy that is live: " + JSON.stringify(R));
      assert.deepEqual(R.afterTick1.networks, ["x"], JSON.stringify(R));
    });

    it(`${name}: the move is accepted, for X only`, () => {
      const R = probe()[name];
      assert.equal(R.moveStatus, 200, JSON.stringify(R));
      assert.equal(R.afterMove.status, "scheduled");
      assert.deepEqual(R.afterMove.networks, ["x"], "moving the card put LinkedIn back on the clock: " + JSON.stringify(R));
    });

    it(`${name}: the next due tick never calls the publisher for LinkedIn again`, () => {
      const R = probe()[name];
      assert.equal(R.tick2Status, 200, JSON.stringify(R));
      const linkedin = R.calls.filter((c) => c === "linkedin").length;
      assert.equal(linkedin, 1, `LinkedIn was sent the same post ${linkedin} times: ` + JSON.stringify(R.calls));
      assert.equal(R.calls.filter((c) => c === "x").length, 2, "X, which never got it, was retried: " + JSON.stringify(R.calls));
      assert.deepEqual(R.liveAttempts.filter((n) => n === "linkedin"), ["linkedin"]);
    });

    it(`${name}: the row still holds LinkedIn's permalink at the end`, () => {
      const R = probe()[name];
      assert.equal(R.end.permalink, LI_LINK, JSON.stringify(R.end));
      assert.equal(R.end.external_post_id, LI_ID, JSON.stringify(R.end));
    });
  }

  it("xFailsTwice ends failed, xLandsSecond ends live", () => {
    const P = probe();
    assert.equal(P.xFailsTwice.end.status, "failed", JSON.stringify(P.xFailsTwice.end));
    assert.equal(P.xLandsSecond.end.status, "live", JSON.stringify(P.xLandsSecond.end));
  });
});
