/**
 * A REMOVED FIXED HOUR, ADDED BACK.
 *
 * On /os → Social → Fixed hours the user adds Tuesday 09:00, removes it (×), and
 * adds it again. `social_slot_retire` sets `active = false` and never deletes;
 * the table is `unique (workspace_id, weekday, hour, minute)` with no WHERE
 * clause (20260822140000_social_slot.sql), so the retired row still holds the
 * key. supabase-fake.js does not enforce UNIQUE, so this probe models exactly
 * that constraint on `social_slot` inserts, with Postgres's 23505 sentence.
 * Driven through the REAL handler (workspace-probe-kit.mjs).
 *
 *   · readd  — create, retire, create the same hour again.
 *   · twice  — create, create the same ACTIVE hour again (the guard the
 *              constraint exists for: pressing Add twice).
 *
 * Prints one JSON object; a throw is a harness failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/slot-readd-probe.mjs
 */
import { dump, resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";
import { faultableClient, loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

const handler = await loadWorkspaceHandler("slot-readd-probe");
const { setFaults } = faultableClient();
const call = workspaceCaller(handler);
const OWNER = "founder@example.com";
const HOUR = { weekday: 2, hour: 9, minute: 0, timezone: "UTC", networks: ["linkedin"] };

/* The migration's constraint: any row, active or not, holds its key. */
const UNIQUE_SLOT = {
  table: "social_slot",
  op: "insert",
  code: "23505",
  message: 'duplicate key value violates unique constraint "social_slot_workspace_id_weekday_hour_minute_key"',
  when: ({ payload }) => dump("social_slot").some((r) => r.workspace_id === payload?.workspace_id
    && Number(r.weekday) === Number(payload?.weekday) && Number(r.hour) === Number(payload?.hour)
    && Number(r.minute) === Number(payload?.minute)),
};

async function scenario(retireBetween) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  setFaults([UNIQUE_SLOT]);
  const create = await call({ action: "social_slot_create", workspace_id: ws.id, ...HOUR }, OWNER);
  let retire = null;
  if (retireBetween) {
    retire = await call({ action: "social_slot_retire", workspace_id: ws.id, slot_id: create.body.slot?.id }, OWNER);
  }
  const again = await call({ action: "social_slot_create", workspace_id: ws.id, ...HOUR }, OWNER);
  const listed = await call({ action: "social_slots", workspace_id: ws.id }, OWNER);
  setFaults([]);
  return {
    create_status: create.status,
    retire_status: retire?.status ?? null,
    again_status: again.status,
    again_reason: again.body.reason ?? null,
    again_error: again.body.error ?? null,
    again_slot_id: again.body.slot?.id ?? null,
    first_slot_id: create.body.slot?.id ?? null,
    rows: dump("social_slot").length,
    active_listed: (listed.body.slots || []).filter((s) => s.active).map((s) => s.label),
  };
}

console.log(JSON.stringify({ readd: await scenario(true), twice: await scenario(false) }));
