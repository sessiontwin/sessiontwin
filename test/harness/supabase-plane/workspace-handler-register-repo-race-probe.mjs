/**
 * DO TWO IN-FLIGHT REGISTRATIONS OF ONE REPOSITORY BOTH GET A REGISTERED ANSWER?
 *
 * `register_repo` reads the registry, then asks GitHub about the repository
 * (seconds, unauthenticated), then inserts. A double submit of Settings →
 * GitHub → Advanced, or two tabs, sends both requests past the read; the
 * database's `unique (workspace_id, full_name)` (20260812190000) keeps one row
 * and the loser's insert fails 23505 — which the handler answered as a 500
 * "register_repo failed" about a repository that is registered (audit F160).
 *
 * Driven through the REAL `workspace/index.ts` with `Deno.serve` intercepted.
 * The fake does not enforce UNIQUE, so the constraint is modelled on
 * `repositories` inserts with Postgres's own 23505 shape. GitHub is
 * unreachable (every fetch rejects after a short wait), so both requests
 * interleave the way the real observation's network I/O makes them.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling Node suite must treat as NOT_MEASURED, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-register-repo-race-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, createClient, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = async (...args) => {
  await new Promise((r) => setTimeout(r, 5));
  throw new Error(`register-repo-race-probe: GitHub is unreachable in this probe — ${args[0]}`);
};

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=register-repo-race-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/* unique (workspace_id, full_name) — 20260812190000_control_plane.sql. */
const sr = createClient();
const realFrom = sr.from;
sr.from = (name) => {
  const b = realFrom(name);
  if (name !== "repositories") return b;
  const realInsert = b.insert;
  b.insert = (row) => {
    const clash = dump("repositories").find((r) =>
      r.workspace_id === row.workspace_id && r.full_name === row.full_name);
    if (!clash) return realInsert(row);
    const err = {
      code: "23505",
      message: 'duplicate key value violates unique constraint "repositories_workspace_id_full_name_key"',
    };
    const dead = {
      select: () => dead,
      maybeSingle: async () => ({ data: null, error: err }),
      then: (ok, bad) => Promise.resolve({ data: null, error: err }).then(ok, bad),
    };
    return dead;
  };
  return b;
};

const OWNER = "founder@example.com";

const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
};

resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
const register = () => call({ action: "register_repo", workspace_id: ws.id, full_name: "acme/billing" });
const [a, b] = await Promise.all([register(), register()]);

const shape = (r) => ({
  status: r.status,
  ok: r.body?.ok ?? null,
  error: r.body?.error ?? null,
  code: r.body?.code ?? null,
  already_registered: r.body?.already_registered ?? null,
  repository: r.body?.repository?.full_name ?? null,
  repository_id: r.body?.repository?.id ?? null,
});

console.log(JSON.stringify({
  a: shape(a),
  b: shape(b),
  rows: dump("repositories").map((r) => ({ id: r.id, full_name: r.full_name, status: r.status })),
}));
