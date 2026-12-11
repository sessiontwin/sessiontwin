/**
 * A POST CLAIMED FOR PUBLISHING AND NEVER FINISHED MUST GET AN ANSWER.
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted.
 *
 * `social_publish_due` claims a due post with a compare-and-set to
 * `publishing`, then does the network calls. Everything that can kill the
 * isolate happens after the claim. Before this, `publishing` had no reader
 * anywhere in the product: the due select takes only `scheduled`, nothing ages
 * it, and `reschedule` refuses to move it. The row sat there and their calendar
 * said "Going out now." for ever — §38 fiction, since nothing measured says it
 * is going out.
 *
 * WHAT THIS PROBE READS, AND WHY IT IGNORES THE RESPONSE. The fake client in
 * this directory implements exactly the operators the e2e chain calls, and
 * `.lte()` — used by the due-post select a few lines after the reaper — is not
 * one of them, on purpose (see that file's header: a missing operator throws
 * rather than silently no-opping). So the tick dies at the select and the
 * handler's outer catch answers 500. That is fine and is not what is being
 * measured: the reaper runs BEFORE the select, and this probe asserts on the
 * ROW it wrote. If the reaper is ever moved after the select, the row stops
 * changing and the suite goes red — which is the correct answer, because a
 * reaper downstream of a failed read never runs.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-stuck-publish-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, createClient, dump } from "./supabase-fake.js";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`stuck-publish-probe: unexpected real fetch — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=stuck-publish-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const MIN = 60 * 1000;

/**
 * How old a stranded post must be before the tick stops calling it in flight —
 * read from the handler rather than typed here, so this probe cannot drift from
 * the threshold it is testing.
 */
const SRC = await Deno.readTextFile(new URL("functions/workspace/index.ts", ROOT));
const STUCK_MS = (() => {
  const m = SRC.match(/const SOCIAL_PUBLISHING_STUCK_MS = ([0-9 */+]+);/);
  if (!m) throw new Error("could not read SOCIAL_PUBLISHING_STUCK_MS from the handler");
  // Only digits and * + / and spaces reach here — the regex above allows nothing else.
  const ms = Number(new Function(`return (${m[1]});`)());
  if (!Number.isFinite(ms) || ms < MIN) throw new Error(`implausible stuck threshold: ${ms}`);
  return ms;
})();

const RAW_SERVICE_TOKEN = "stsa_stuck_publish_probe_0001";

async function tick(seedPosts) {
  resetSupabaseFake();
  const ws = seedWorkspace({
    owner_email: "founder@example.com",
    member_emails: ["founder@example.com"],
    plan: "founder",
  });
  const sr = createClient();
  /* The clock's own credential: a machine token carrying `integration:use`.
   * Publishing under the company's connected accounts is gated on both. */
  await sr.from("service_tokens").insert({
    id: "tok-stuck-publish-probe",
    workspace_id: ws.id,
    token_hash: await hashServiceToken(RAW_SERVICE_TOKEN),
    scopes: ["integration:use"],
    expires_at: null,
  });
  await seedPosts({ sr, ws });
  let status = null;
  try {
    const res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${RAW_SERVICE_TOKEN}`,
      },
      body: JSON.stringify({ action: "social_publish_due", workspace_id: ws.id }),
    }));
    status = res.status;
  } catch (err) {
    // The due-post select's unsupported operator, if the handler ever stops
    // catching it. Recorded, never swallowed.
    status = `threw: ${String(err?.message || err)}`;
  }
  return {
    status,
    posts: dump("social_post").map((p) => ({
      id: p.id,
      status: p.status,
      blocked_reason: p.blocked_reason ?? null,
    })),
  };
}

const seedPost = (sr, ws, over) =>
  sr.from("social_post").insert({
    workspace_id: ws.id,
    body: "hello world",
    networks: ["linkedin"],
    scheduled_at: new Date(Date.now() - 60 * MIN).toISOString(),
    ...over,
  });

const results = { stuckMs: STUCK_MS };

/* 1 — claimed long ago and never heard from again. Must stop saying it is
 * going out, and must say the true word: unknown. */
results.stranded = await tick(async ({ sr, ws }) => {
  await seedPost(sr, ws, {
    id: "post-stranded",
    status: "publishing",
    updated_at: new Date(Date.now() - STUCK_MS - 5 * MIN).toISOString(),
  });
});

/* 2 — claimed a moment ago. A tick that is genuinely mid-publish must be left
 * alone; reaping it would overwrite a live publish with "unknown". */
results.inFlight = await tick(async ({ sr, ws }) => {
  await seedPost(sr, ws, {
    id: "post-in-flight",
    status: "publishing",
    updated_at: new Date(Date.now() - 1 * MIN).toISOString(),
  });
});

/* 3 — an unreadable clock is not evidence of a stall. A row whose updated_at
 * cannot be parsed must not be reaped on a guess. */
results.noClock = await tick(async ({ sr, ws }) => {
  await seedPost(sr, ws, {
    id: "post-no-clock",
    status: "publishing",
    updated_at: "not a timestamp",
  });
});

/* 4 — control. An ordinary scheduled post is not touched by the reaper.
 * It is scheduled for tomorrow: until 2026-09-29 the fake threw on the due
 * select's `.lte()`, so a past-due control was never even offered to the
 * publisher and passed for that reason alone. Not due is the only state in
 * which "untouched" is the reaper's doing. */
results.scheduled = await tick(async ({ sr, ws }) => {
  await seedPost(sr, ws, {
    id: "post-scheduled",
    status: "scheduled",
    scheduled_at: new Date(Date.now() + 24 * 60 * MIN).toISOString(),
    updated_at: new Date(Date.now() - STUCK_MS - 5 * MIN).toISOString(),
  });
});

/* 5 — a post that already landed. Old, terminal, and none of the reaper's
 * business: rewriting a `live` row would un-publish a published post. */
results.live = await tick(async ({ sr, ws }) => {
  await seedPost(sr, ws, {
    id: "post-live",
    status: "live",
    external_post_id: "x-1",
    permalink: "https://example.test/x-1",
    updated_at: new Date(Date.now() - STUCK_MS - 5 * MIN).toISOString(),
  });
});

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));
