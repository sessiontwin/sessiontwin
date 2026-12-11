/**
 * The os snapshot keeps a Needs You card about a cancelled objective out of
 * the queue only if that objective's id is in `terminalObjectiveIds`. That set
 * was built from the newest 40 objectives of ANY status, and a FAILED
 * objectives read made it the empty set — either way the dead card came back.
 *
 * Drives the REAL `workspace/index.ts` (`os`) on the supabase-fake. A failed
 * read is injected the way `founder-visible-reads-probe.mjs` does it: the
 * table's SELECTs resolve `{ data: null, error }`, as PostgREST does when the
 * database refuses. Prints one JSON line; a throw is a harness failure.
 */
import {
  resetSupabaseFake, seedWorkspace, seedObjective, seedApproval, createClient,
} from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...args) => { throw new Error(`dead-objective probe: unexpected real fetch — ${args[0]}`); };
let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=dead-objective-card");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const client = createClient();
const realFrom = client.from;
let failingTable = null;
client.from = (name) => {
  const b = realFrom(name);
  if (name !== failingTable) return b;
  const realSelect = b.select.bind(b);
  let isSelect = false;
  b.select = (...a) => { isSelect = true; realSelect(...a); return b; };
  const realThen = b.then.bind(b);
  b.then = (ok, ko) => (isSelect
    ? Promise.resolve({ data: null, error: { code: "57014", message: "probe: canceling statement due to statement timeout" } }).then(ok, ko)
    : realThen(ok, ko));
  return b;
};

const OWNER = "founder@example.com";
const ago = (ms) => new Date(Date.now() - ms).toISOString();

async function scenario({ newerObjectives, failObjectives }) {
  resetSupabaseFake();
  failingTable = null;
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const dead = seedObjective(ws.id, { statement: "Old outcome the user cancelled", status: "cancelled", created_at: ago(90 * 86400_000) });
  const live = seedObjective(ws.id, { statement: "Old outcome still running", status: "executing", created_at: ago(89 * 86400_000) });
  seedApproval(ws.id, {
    objective_id: dead.id, kind: "judgment", pattern: "super agent escalation: recovery_exhausted",
    question: "This objective failed 2 times — approve another retry?", created_at: ago(60_000),
  });
  seedApproval(ws.id, {
    objective_id: live.id, kind: "judgment", pattern: "super agent escalation: recovery_exhausted",
    question: "The running objective failed 2 times — approve another retry?", created_at: ago(30_000),
  });
  for (let i = 0; i < newerObjectives; i++) {
    seedObjective(ws.id, { statement: `Newer ${i}`, status: "achieved", created_at: ago((newerObjectives - i) * 3600_000) });
  }
  if (failObjectives) failingTable = "objectives";
  const realLog = console.log;
  const realError = console.error;
  console.log = () => {};
  console.error = () => {};
  let res;
  try {
    res = await handler(new Request("http://fn/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
      body: JSON.stringify({ action: "os", workspace_id: ws.id }),
    }));
  } finally {
    console.log = realLog;
    console.error = realError;
    failingTable = null;
  }
  const body = await res.json();
  const items = body?.judgment?.items || [];
  return {
    status: res.status,
    dead_in_needs_you: items.some((i) => String(i.objective_id || "") === dead.id),
    live_in_needs_you: items.some((i) => String(i.objective_id || "") === live.id),
    items: items.length,
    judgment_omitted: body?.judgment?.omitted === true,
    judgment_reason: body?.judgment?.reason ?? null,
    headline: body?.brief?.headline?.primary ?? null,
  };
}

console.log(JSON.stringify({
  control_38_newer: await scenario({ newerObjectives: 38, failObjectives: false }),
  cap_40_newer: await scenario({ newerObjectives: 40, failObjectives: false }),
  failed_read: await scenario({ newerObjectives: 1, failObjectives: true }),
}));
