/**
 * Archiving a machine — the pure half of workspace `archive_environment` and
 * `restore_environment`.
 *
 * WHY THIS EXISTS. `environments` could only grow. Probes and harness runs
 * registered machines under fixture labels that then stayed in the Setup
 * view's list for good, and `supabase/scripts/retire-smoke-fixtures.mjs` could
 * only print them: there was no action that forgot one.
 *
 * SOFT, NEVER A DELETE. One column, `archived_at`
 * (20260928100000_a_machine_can_be_archived_and_brought_back.sql): NULL is a
 * listed machine, a timestamp is an archived one. Agents and missions that
 * reference the row keep resolving it, and `restore_environment` sets the
 * column back to NULL — the step back is the same size as the step.
 */

import { readRefusal, readRow } from "./read-or-refuse.ts";

export type EnvironmentRow = Record<string, unknown>;

export type ArchiveDecision =
  | { kind: "not_found" }
  | { kind: "already_archived"; row: EnvironmentRow }
  | { kind: "archive"; row: EnvironmentRow; patch: { archived_at: string } };

export type RestoreEnvironmentDecision =
  | { kind: "not_found" }
  | { kind: "not_archived"; row: EnvironmentRow }
  | { kind: "restore"; row: EnvironmentRow; patch: { archived_at: null } };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The environment id off a request body, or null when it is not a uuid. */
export function environmentIdFrom(value: unknown): string | null {
  const s = typeof value === "string" ? value.trim() : "";
  return UUID_RE.test(s) ? s : null;
}

export function isArchivedEnvironment(row: EnvironmentRow | null | undefined): boolean {
  return !!row && row.archived_at != null && String(row.archived_at) !== "";
}

/** The machines a list shows: every row whose `archived_at` is unset. */
export function listedEnvironments<T extends EnvironmentRow>(rows: T[] | null | undefined): T[] {
  return (rows || []).filter((r) => !isArchivedEnvironment(r));
}

export function archiveEnvironmentDecision(
  row: EnvironmentRow | null | undefined,
  nowIso: string,
): ArchiveDecision {
  if (!row) return { kind: "not_found" };
  if (isArchivedEnvironment(row)) return { kind: "already_archived", row };
  return { kind: "archive", row, patch: { archived_at: nowIso } };
}

export function restoreEnvironmentDecision(
  row: EnvironmentRow | null | undefined,
): RestoreEnvironmentDecision {
  if (!row) return { kind: "not_found" };
  if (!isArchivedEnvironment(row)) return { kind: "not_archived", row };
  return { kind: "restore", row, patch: { archived_at: null } };
}

/** The fields of an environment row an archive/restore response may show. */
export function publicArchivedEnvironment(row: EnvironmentRow | null | undefined) {
  return {
    id: row?.id != null ? String(row.id) : null,
    label: typeof row?.label === "string" ? row.label : null,
    archived_at: row?.archived_at != null ? String(row.archived_at) : null,
  };
}

/** What a door answers when the machine it was handed is archived (F9). */
export const ARCHIVED_ENVIRONMENT_REFUSAL = Object.freeze({
  error: "That machine is archived. Bring it back with restore_environment (Settings → Connections), or pick a listed machine.",
  reason: "environment_archived",
});

/**
 * THE ONE BY-ID MACHINE CHECK, FOR EVERY DOOR THAT TAKES A MACHINE BY ID.
 *
 * `hire_agent`, `employee_create`, `start_machine_mission`,
 * `start_fleet_mission` and `assign_agent_environment` each wrote the same
 * fourteen lines by hand (register W5): read `environments` by id, scoped to
 * this company; refuse a failed read; refuse an id this company does not
 * have; refuse an archived machine. Three outcomes, and a null when the
 * machine is listed:
 *
 *   500 `environment_read_failed` — the read failed: UNKNOWN, never "not
 *       found". `unreadSentence` is the door's own ("…so nothing was started").
 *   404 — no such machine in this company.
 *   409 `environment_archived` — the user archived it; the sentence names the way back.
 */
export async function requireListedEnvironment(
  // deno-lint-ignore no-explicit-any
  sr: { from: (table: string) => any },
  workspaceId: string,
  environmentId: string,
  unreadSentence: string,
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const env = await readRow(sr.from("environments").select("id, archived_at")
    .eq("id", environmentId).eq("workspace_id", workspaceId).maybeSingle());
  if (env.error) {
    return {
      status: 500,
      body: readRefusal({ reason: "environment_read_failed", fault: env.error, sentence: unreadSentence }),
    };
  }
  if (!env.row) return { status: 404, body: { error: "environment not found in this workspace" } };
  if (isArchivedEnvironment(env.row)) return { status: 409, body: { ...ARCHIVED_ENVIRONMENT_REFUSAL } };
  return null;
}
