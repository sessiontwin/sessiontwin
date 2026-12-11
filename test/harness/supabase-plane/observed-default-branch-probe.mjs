/**
 * THE DEFAULT BRANCH GITHUB NAMED IS THE ONE STORED — driven through the REAL
 * `workspace/index.ts` handler, `Deno.serve` intercepted exactly as
 * `cancel-mission-probe.mjs` does, with GitHub answered by a fake `fetch`.
 * Audit F94.
 *
 * `observeRepositoryEdge` reads `/repos/<name>` and follows its
 * `default_branch` to read package.json, but `register_repo` stored its own
 * `"main"` — so a public repository whose default branch is `master` was
 * recorded as `main`, and that value reaches every employee's context pack.
 *
 * A PROBE, not a pass/fail harness: prints one JSON object of named results
 * and exits 0 whenever every call completed. A thrown error is a HARNESS
 * failure and exits 1.
 *
 *   deno run -A test/harness/supabase-plane/observed-default-branch-probe.mjs
 *
 *   fresh     — first registration of public acme/legacy (default: master)
 *   backfill  — an active row registered by name only (never observed), then
 *               registered again once GitHub answers
 *   unread    — a repository GitHub will not show: the stored branch stays
 *               the caller's, since nothing was observed
 *   contentsRefQueried — the ?ref= the observer really read package.json at
 */
import { resetSupabaseFake, seedRepository, seedWorkspace, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);

const calls = [];
globalThis.fetch = async (input) => {
  const url = String(input);
  calls.push(url);
  const j = (b) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  if (url === "https://api.github.com/repos/acme/legacy") return j({ private: false, default_branch: "master" });
  if (url === "https://api.github.com/repos/acme/legacy/languages") return j({ Go: 1000 });
  return new Response("{}", { status: 404 });
};

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const captured = [];
const realServe = Deno.serve;
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=observed-default-branch-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("workspace never called Deno.serve");
const workspace = captured[0];

const OWNER = "founder@example.com";
const register = async (wsId, fullName) => {
  const res = await workspace(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ action: "register_repo", workspace_id: wsId, full_name: fullName }),
  }));
  return { status: res.status, body: await res.json() };
};
const stored = (wsId, fullName) =>
  dump("repositories").find((r) => r.workspace_id === wsId && r.full_name === fullName) || null;

const out = {};

resetSupabaseFake();
{
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const r = await register(ws.id, "acme/legacy");
  const row = stored(ws.id, "acme/legacy");
  out.fresh = {
    status: r.status, note: r.body.note, returned_branch: r.body.repository?.default_branch ?? null,
    stored_branch: row?.default_branch ?? null, observed: Boolean(row?.observed_at),
  };
}

resetSupabaseFake();
{
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedRepository(ws.id, "acme/legacy", { default_branch: "main", observed_at: null, understanding: null });
  const r = await register(ws.id, "acme/legacy");
  const row = stored(ws.id, "acme/legacy");
  out.backfill = {
    status: r.status, stored_branch: row?.default_branch ?? null, observed: Boolean(row?.observed_at),
  };
}

resetSupabaseFake();
{
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const r = await register(ws.id, "acme/private-thing");
  const row = stored(ws.id, "acme/private-thing");
  out.unread = { status: r.status, stored_branch: row?.default_branch ?? null, observed: Boolean(row?.observed_at) };
}

out.contentsRefQueried = calls.filter((c) => c.includes("/contents/"));
console.log(JSON.stringify(out));
