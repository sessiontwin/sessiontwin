/**
 * WHO CARRIES A LISTED SKILL, IN A COMPANY WITH MANY GRANTS.
 *
 * The `skills` action lists one page of skills (SKILLS_LIST_CAP) and, beside
 * each, `granted_to` — the employees carrying it. Driven through the REAL
 * handler (workspace-probe-kit.mjs):
 *
 *   · offpage — 500 grant rows on an old skill that is NOT on the page, then
 *               one grant of a listed skill. Does the listed skill show its
 *               carrier?
 *   · crowded — more grant rows on listed skills than one read returns. Is
 *               the cut said out loud?
 *
 * Prints one JSON object; a throw is a harness failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/skills-granted-to-probe.mjs
 */
import { grantSkill, resetSupabaseFake, seedAgent, seedSkill, seedWorkspace } from "./supabase-fake.js";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

const handler = await loadWorkspaceHandler("skills-granted-to-probe");
faultableClient();
const call = workspaceCaller(handler);
const OWNER = "founder@example.com";
const at = (n) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString();

async function offpage() {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const agents = Array.from({ length: 100 }, (_, i) => seedAgent(ws.id, { display_name: `A${i}` }));
  const old = seedSkill(ws.id, { slug: "old-skill", title: "old", created_at: at(0) });
  for (let i = 0; i < 500; i += 1) grantSkill(ws.id, agents[i % 100].id, old.id);
  const listed = Array.from({ length: 50 }, (_, i) => seedSkill(ws.id, { slug: `s-${i}`, title: `s${i}`, created_at: at(10 + i) }));
  const carrier = seedAgent(ws.id, { display_name: "Carrier" });
  grantSkill(ws.id, carrier.id, listed[0].id);
  const res = await call({ action: "skills", workspace_id: ws.id }, OWNER);
  const row = (res.body.skills || []).find((s) => s.id === listed[0].id) || null;
  return {
    status: res.status,
    listed: (res.body.skills || []).length,
    old_on_page: (res.body.skills || []).some((s) => s.id === old.id),
    granted_to: row ? row.granted_to : null,
    carrier: carrier.id,
    capped: res.body.capped ?? null,
    grants_capped: res.body.grants_capped ?? null,
  };
}

async function crowded() {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const agents = Array.from({ length: 101 }, (_, i) => seedAgent(ws.id, { display_name: `B${i}` }));
  const skills = Array.from({ length: 5 }, (_, i) => seedSkill(ws.id, { slug: `c-${i}`, title: `c${i}`, created_at: at(i) }));
  for (const sk of skills) for (const a of agents) grantSkill(ws.id, a.id, sk.id);
  const res = await call({ action: "skills", workspace_id: ws.id }, OWNER);
  const carried = (res.body.skills || []).reduce((n, s) => n + (s.granted_to || []).length, 0);
  return { status: res.status, grants_seeded: 505, grants_shown: carried, grants_capped: res.body.grants_capped ?? null };
}

console.log(JSON.stringify({ offpage: await offpage(), crowded: await crowded() }));
