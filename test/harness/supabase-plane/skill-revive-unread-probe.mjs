/**
 * RE-CREATING A RETIRED SKILL WHEN ITS OLD CARRIERS CANNOT BE READ.
 *
 * `skill_create` on a retired slug brings it back, and the bindings that were
 * never cut make every former carrier pick it up on their next claim. The
 * response says how many (`grants_revived`) and what that means (`next`).
 * Driven through the REAL handler (workspace-probe-kit.mjs):
 *
 *   · read      — three former carriers, the grants read answers.
 *   · unread    — the same, the grants read fails.
 *   · fresh     — a slug that never existed: nobody carries it.
 *
 * Prints one JSON object; a throw is a harness failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/skill-revive-unread-probe.mjs
 */
import { grantSkill, resetSupabaseFake, seedAgent, seedSkill, seedWorkspace } from "./supabase-fake.js";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

const handler = await loadWorkspaceHandler("skill-revive-unread-probe");
const { setFaults } = faultableClient();
const call = workspaceCaller(handler);
const OWNER = "founder@example.com";
const SKILL = { slug: "house-style", title: "House style", trigger: "before writing copy", body: "Short sentences." };

async function revive({ retired, failing }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  if (retired) {
    const sk = seedSkill(ws.id, { ...SKILL, status: "retired", retired_at: new Date().toISOString() });
    for (const name of ["A", "B", "C"]) grantSkill(ws.id, seedAgent(ws.id, { display_name: name }).id, sk.id);
  }
  setFaults(failing ? [{ table: "employee_skills", op: "select" }] : []);
  const res = await call({ action: "skill_create", workspace_id: ws.id, ...SKILL }, OWNER);
  setFaults([]);
  return {
    status: res.status,
    created: res.body.created ?? null,
    has_grants_revived: Object.prototype.hasOwnProperty.call(res.body, "grants_revived"),
    grants_revived: res.body.grants_revived ?? null,
    next: res.body.next ?? null,
  };
}

console.log(JSON.stringify({
  read: await revive({ retired: true, failing: false }),
  unread: await revive({ retired: true, failing: true }),
  fresh: await revive({ retired: false, failing: false }),
}));
