/**
 * DOES THEIR ANSWER TO A POLICY CARD DO ANYTHING?
 *
 * Driven through the REAL `workspace/index.ts` and `answer/index.ts` with
 * `Deno.serve` intercepted, the same way the other probes beside this file
 * drive them. No network, no database — `deno.json` in this directory remaps
 * the supabase-js specifier onto `supabase-fake.js`.
 *
 * The world: one workspace, one engineer, one open engineering objective with
 * no mission yet, and one policy the user wrote — ask before any work in
 * engineering. Four scenarios:
 *
 *   control — the same world with no policy. The tick must start a mission,
 *     or the fixture proves nothing about the policy.
 *   approve — tick 1 asks; the user approves in Needs You; tick 2 must start the
 *     work and ask nothing more. Then that mission fails, and the retry is a
 *     NEW enqueue their one approve did not cover: tick 3 must ask again and
 *     start nothing.
 *   deny    — tick 1 asks; the user denies; tick 2 must start nothing and must not
 *     ask the same question again.
 *   machine — tick 1 asks; the card is answered "approve" by something that
 *     is not them (answered_by null, the word answer/index.ts writes for a
 *     machine token). The rule the user wrote to be asked is not answered by a
 *     machine: tick 2 starts nothing and asks THEM again.
 *
 * Then three TWO-RULE worlds (twoRepo, twoCap, twoDeny — see the comment
 * above them): their answer to one rule's card is never an answer to another.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-policy-answer-probe.mjs
 */
import {
  resetSupabaseFake,
  seedWorkspace,
  seedRepository,
  seedAgent,
  seedObjective,
  createClient,
  dump,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

/* PROJECTION, for `approvals` only. The fake returns the whole row whatever
 * `.select("a, b")` names (supabase-fake.js, "NOT SIMULATED"). The fix reads
 * `answered_by` off the tick's answered-approvals read, and on the real plane a
 * column the select does not name is simply absent — so without this, a tick
 * that forgot to select it would pass here and never release anything live.
 * A flat column list is projected exactly as PostgREST would; `*` and embeds
 * pass through untouched. */
{
  const client = createClient();
  const realFrom = client.from;
  client.from = (name) => {
    const b = realFrom(name);
    if (name !== "approvals") return b;
    let cols = null;
    const realSelect = b.select;
    b.select = (c, o) => { cols = c; realSelect(c, o); return b; };
    const project = (row) => {
      if (!row || typeof cols !== "string" || cols.includes("*") || cols.includes("(")) return row;
      const keep = cols.split(",").map((s) => s.trim()).filter(Boolean);
      return Object.fromEntries(keep.filter((k) => k in row).map((k) => [k, row[k]]));
    };
    const shape = (res) => ({
      ...res,
      data: Array.isArray(res?.data) ? res.data.map(project) : project(res?.data ?? null),
    });
    const realThen = b.then;
    b.then = (ok, bad) => realThen.call(b, (res) => shape(res)).then(ok, bad);
    const realMaybe = b.maybeSingle;
    b.maybeSingle = async () => shape(await realMaybe.call(b));
    return b;
  };
}

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`policy-answer-probe: unexpected real fetch — ${args[0]}`);
};

const handlers = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "answer"]) {
  let captured = null;
  Deno.serve = (h) => { captured = h; return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=policy-answer-probe");
  Deno.serve = realServe;
  if (!captured) throw new Error(`${name} never called Deno.serve`);
  handlers.set(name, captured);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const OWNER = "founder@example.com";

const call = async (fn, body, bearer = OWNER) => {
  const res = await handlers.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
};

function world({ policy = true } = {}) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedRepository(ws.id, "acme/app");
  seedAgent(ws.id, {
    display_name: "Ada",
    executor_uri: "cli://claude-code",
    repo: "acme/app",
    department_id: "engineering",
  });
  const obj = seedObjective(ws.id, {
    statement: "Ship the pricing page",
    target: "page live",
    status: "open",
    department_id: "engineering",
  });
  return { ws, obj, policy };
}

const DEPARTMENT_RULE = { kind: "ask_before_department", params: { department_id: "engineering" } };

async function setup(opts, rules = [DEPARTMENT_RULE]) {
  const w = world(opts);
  if (w.policy) {
    for (const rule of rules) {
      const created = await call("workspace", { action: "create_policy", ...rule });
      if (created.status !== 200) throw new Error(`create_policy ${rule.kind} answered ${created.status}`);
    }
  }
  return w;
}

const policyCards = () => dump("approvals").filter((a) => String(a.pattern || "").startsWith("policy:"));
const missionsFor = (objId) => dump("missions").filter((m) => m.objective_id === objId);

async function tick(obj) {
  const res = await call("workspace", { action: "advance" });
  const mine = (list) => (list || []).filter((e) => e.objective_id === obj.id);
  return {
    status: res.status,
    cards: policyCards().length,
    open: policyCards().filter((a) => a.answered === false).length,
    missions: missionsFor(obj.id).length,
    escalated: mine(res.body?.escalated).map((e) => e.reason),
    skipped: mine(res.body?.skipped).map((e) => e.why),
    blocked: mine(res.body?.blocked).map((e) => e.why),
  };
}

const openCard = () => policyCards().find((a) => a.answered === false) || null;
/* Which rule the open card is asking about — the policy id in its pattern. */
const openCardRule = () => {
  const pattern = String(openCard()?.pattern || "");
  const hit = dump("policies").find((p) => pattern.startsWith(`policy:${p.id}:`) || pattern === `policy:${p.id}`);
  return hit ? hit.kind : null;
};
const answerOpen = async (word) => {
  const card = openCard();
  if (!card) return null;
  const ans = await call("answer", { approval_id: card.id, answer: word });
  return { status: ans.status, answered_by: ans.body?.answered_by ?? null };
};
const failLatest = async (objId) => {
  const list = missionsFor(objId);
  const last = list[list.length - 1];
  if (last && last.status !== "failed") {
    await createClient().from("missions").update({ status: "failed", summary: "tests failed" }).eq("id", last.id);
  }
};

const results = {};

/* control — no policy: the same world starts a mission on the first tick. */
{
  const { obj } = await setup({ policy: false });
  results.control = { tick1: await tick(obj) };
}

/* approve, then a re-hold on the next enqueue. */
{
  const { obj } = await setup();
  const r = { tick1: await tick(obj) };
  const card = openCard();
  r.firstPattern = card?.pattern ?? null;
  if (card) {
    const ans = await call("answer", { approval_id: card.id, answer: "approve" });
    r.answer = { status: ans.status, answered_by: ans.body?.answered_by ?? null };
  }
  r.tick2 = await tick(obj);
  /* The mission their approve started fails. A retry is a new enqueue; their one
   * approve was for the one the user was asked about. */
  const sr = createClient();
  const started = missionsFor(obj.id)[0];
  if (started) {
    await sr.from("missions").update({ status: "failed", summary: "tests failed" }).eq("id", started.id);
  }
  r.tick3 = await tick(obj);
  r.secondPattern = openCard()?.pattern ?? null;
  results.approve = r;
}

/* deny. */
{
  const { obj } = await setup();
  const r = { tick1: await tick(obj) };
  const card = openCard();
  if (card) {
    const ans = await call("answer", { approval_id: card.id, answer: "deny" });
    r.answer = { status: ans.status, answered_by: ans.body?.answered_by ?? null };
  }
  r.tick2 = await tick(obj);
  r.tick3 = await tick(obj);
  results.deny = r;
}

/* machine — an approve that is not theirs. */
{
  const { obj } = await setup();
  const r = { tick1: await tick(obj) };
  const card = openCard();
  if (card) {
    const at = new Date().toISOString();
    await createClient().from("approvals")
      .update({ answered: true, answer: "approve", answered_by: null, answered_at: at, updated_at: at })
      .eq("id", card.id);
  }
  r.tick2 = await tick(obj);
  results.machine = r;
}

/* TWO RULES, ONE ANSWER EACH (review of 3325c0b). applyPolicies names only
 * the FIRST rule that holds. An approve of that rule's card is their answer to
 * that rule and to nothing else: every other rule that holds the same
 * enqueue must still raise its own card before anything starts. */

/* department + repo — both hold the very first enqueue. */
{
  const { obj } = await setup({}, [
    DEPARTMENT_RULE,
    { kind: "ask_before_repo", params: { repo: "acme/app" } },
  ]);
  const r = { tick1: await tick(obj) };
  r.firstRule = openCardRule();
  r.answer1 = await answerOpen("approve");
  r.tick2 = await tick(obj);
  r.secondRule = openCardRule();
  r.answer2 = await answerOpen("approve");
  r.tick3 = await tick(obj);
  r.tick4 = await tick(obj);
  results.twoRepo = r;
}

/* department + cap_attempts{1} — the cap holds only the retry. */
{
  const { obj } = await setup({}, [
    DEPARTMENT_RULE,
    { kind: "cap_attempts", params: { max_attempts: 1 } },
  ]);
  const r = { tick1: await tick(obj) };
  r.answer1 = await answerOpen("approve");
  r.tick2 = await tick(obj);
  await failLatest(obj.id);
  /* The retry: the department rule asks again (a new enqueue). */
  r.tick3 = await tick(obj);
  r.retryFirstRule = openCardRule();
  r.answer3 = await answerOpen("approve");
  /* Their department approve is not an answer to their cap. */
  r.tick4 = await tick(obj);
  r.retrySecondRule = openCardRule();
  r.answer4 = await answerOpen("approve");
  r.tick5 = await tick(obj);
  results.twoCap = r;
}

/* department + repo, the user approves the first and denies the second. */
{
  const { obj } = await setup({}, [
    DEPARTMENT_RULE,
    { kind: "ask_before_repo", params: { repo: "acme/app" } },
  ]);
  const r = { tick1: await tick(obj) };
  r.answer1 = await answerOpen("approve");
  r.tick2 = await tick(obj);
  r.answer2 = await answerOpen("deny");
  r.tick3 = await tick(obj);
  r.tick4 = await tick(obj);
  results.twoDeny = r;
}

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));
