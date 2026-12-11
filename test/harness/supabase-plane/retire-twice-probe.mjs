/**
 * RETIRING A SKILL OR A RULE TWICE — which `retired_at` survives?
 *
 * `retired_at` is the answer to "was this instruction in force when that
 * verdict was written". Driven through the REAL handler
 * (workspace-probe-kit.mjs): retire, wait, retire again (a double click, a
 * retry, a second tab), and read the row back.
 *
 * Prints one JSON object; a throw is a harness failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/retire-twice-probe.mjs
 */
import { dump, resetSupabaseFake, seedSkill, seedTenantRow, seedWorkspace } from "./supabase-fake.js";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

const handler = await loadWorkspaceHandler("retire-twice-probe");
faultableClient();
const call = workspaceCaller(handler);
const OWNER = "founder@example.com";
const pause = () => new Promise((r) => setTimeout(r, 25));

async function twice(table, seed, body) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const row = seed(ws.id);
  const first = await call({ workspace_id: ws.id, ...body(row) }, OWNER);
  const t1 = dump(table).find((r) => r.id === row.id)?.retired_at ?? null;
  await pause();
  const second = await call({ workspace_id: ws.id, ...body(row) }, OWNER);
  const t2 = dump(table).find((r) => r.id === row.id)?.retired_at ?? null;
  const missing = await call({ workspace_id: ws.id, ...body({ id: crypto.randomUUID() }) }, OWNER);
  return {
    first_status: first.status,
    second_status: second.status,
    second_already_retired: second.body.already_retired ?? null,
    second_answer_retired_at: second.body.skill?.retired_at ?? second.body.policy?.retired_at ?? null,
    t1,
    t2,
    missing_status: missing.status,
  };
}

console.log(JSON.stringify({
  skill: await twice(
    "skills",
    (ws) => seedSkill(ws, { slug: "house-style", title: "House style", trigger: "t", body: "b" }),
    (row) => ({ action: "skill_retire", skill_id: row.id }),
  ),
  policy: await twice(
    "policies",
    (ws) => seedTenantRow("policies", ws, {
      schema: "sessiontwin.policy.v1", kind: "ask_before_repo", params: { repo: "acme/billing" },
      note: null, status: "active",
    }),
    (row) => ({ action: "retire_policy", policy_id: row.id }),
  ),
}));
