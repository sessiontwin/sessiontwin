/**
 * Employee Chat on Supabase — same trust model as base44/shared/employee-chat.js.
 * Client append = founder + recorded only.
 * Effect replies require a verified mission / objective / approval (or bare recorded/refuse).
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
/* A server failure names no table: the client gets this module's sentence,
 * the function log gets the database's words (audit F13). */
import { internalError, logInternalError } from "./client-error.ts";
import { sliceChars } from "./char-length.ts";

const MAX_TEXT = 8000;
const MAX_PER_AGENT = 120;
const MAX_CITE = 500;

export type ChatRole = "founder" | "employee" | "system";
export type ChatStatus = "recorded" | "queued" | "applied" | "refused";

function normalizeText(raw: unknown): string {
  return sliceChars(String(raw || "").trim(), MAX_TEXT);
}

function publicMessage(row: Record<string, unknown>) {
  const role = String(row.role || "");
  return {
    id: row.id || null,
    agent_id: row.agent_id,
    role: role === "founder" ? "user" : role === "system" ? "system" : "employee",
    text: row.text,
    cite: row.cite || "",
    status: row.status || "recorded",
    effect: row.effect || null,
    created_at: row.created_at || null,
  };
}

/**
 * `allowInactive` — for READING their record and for the system Verdict line
 * only (audit F14). `retire_agent` promises "the row, its missions, chat and
 * grants stay on the record"; refusing an archived agent here made that chat
 * unreadable and dropped the Verdict of a mission that finished after the
 * retire. A founder message and every start of work still need a live agent.
 */
export async function resolveWorkspaceAgent(
  sr: SupabaseClient,
  workspaceId: string,
  agentIdRaw: unknown,
  opts: { allowInactive?: boolean } = {},
): Promise<
  | { ok: true; agent: Record<string, unknown> }
  | { ok: false; error: string; status: number; reason?: string }
> {
  const agentId = String(agentIdRaw || "").trim();
  if (!agentId) return { ok: false, error: "agent_id is required", status: 400 };
  const { data: agent, error: agentErr } = await sr
    .from("agents")
    .select("*")
    .eq("id", agentId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  /* A failed read is not "not in this workspace" — that 404 tells them an
   * employee the user can see does not exist. 503, and the caller may retry. */
  if (agentErr) return readFailed({
    reason: "agent_read_failed",
    sentence: "This employee could not be read just now",
    fault: agentErr,
  });
  if (!agent) {
    return { ok: false, error: "agent not found in this workspace", status: 404 };
  }
  if (!opts.allowInactive && (agent.status === "archived" || agent.status === "failed")) {
    return { ok: false, error: "agent is not active", status: 400 };
  }
  return { ok: true, agent };
}

/**
 * A read that FAILED, answered as one: 503 with a named reason. The argument
 * is an object for the reason `readRefusal`'s is: a `reason: "…"` literal is
 * what `every-refusal-this-plane-can-emit-is-named-somewhere` enumerates, and
 * a positional code would hide the refusal from it.
 */
function readFailed(
  { reason, sentence, fault }: { reason: string; sentence: string; fault: { message?: string } | null },
): { ok: false; error: string; status: number; reason: string } {
  if (fault) logInternalError(`employee_chat.${reason}`, fault);
  return { ok: false, error: `${sentence} — nothing is missing; try again in a moment`, status: 503, reason };
}

async function pruneIfNeeded(sr: SupabaseClient, workspaceId: string, agentId: string) {
  /* Unread is not "under the cap" — but it is also not a list to delete
   * from, so a failed read prunes nothing, on purpose. */
  const { data: rows, error: rowsErr } = await sr
    .from("employee_chat_messages")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("agent_id", agentId)
    .order("created_at", { ascending: false })
    .limit(MAX_PER_AGENT + 40);
  if (rowsErr || !rows || rows.length <= MAX_PER_AGENT) return;
  const drop = rows.slice(MAX_PER_AGENT);
  for (const row of drop) {
    await sr
      .from("employee_chat_messages")
      .delete()
      .eq("id", row.id)
      .eq("workspace_id", workspaceId);
  }
}

export async function listEmployeeChat(
  sr: SupabaseClient,
  workspace: Record<string, unknown>,
  agentId: unknown,
  limit = 80,
) {
  const workspaceId = String(workspace.id);
  const resolved = await resolveWorkspaceAgent(sr, workspaceId, agentId, { allowInactive: true });
  if (!resolved.ok) return resolved;
  const cap = Math.min(200, Math.max(1, Number(limit) || 80));
  const { data: rows, error } = await sr
    .from("employee_chat_messages")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("agent_id", resolved.agent.id)
    .order("created_at", { ascending: false })
    .limit(cap);
  if (error) return { ok: false as const, ...internalError("employee_chat_list", error, "the chat could not be read"), status: 500 };
  const chronological = [...(rows || [])].reverse();
  return {
    ok: true as const,
    agent_id: resolved.agent.id,
    agent_name: resolved.agent.display_name || null,
    storage: "supabase",
    messages: chronological.map(publicMessage),
  };
}

export async function appendEmployeeChat(
  sr: SupabaseClient,
  opts: {
    workspace: Record<string, unknown>;
    ownerEmail: string;
    members?: string[];
    agentId: unknown;
    text: unknown;
    cite?: unknown;
  },
) {
  const workspaceId = String(opts.workspace.id);
  const resolved = await resolveWorkspaceAgent(sr, workspaceId, opts.agentId);
  if (!resolved.ok) return resolved;
  const text = normalizeText(opts.text);
  if (!text) return { ok: false as const, error: "text is required", status: 400 };

  const record = {
    workspace_id: workspaceId,
    owner_email: opts.ownerEmail,
    member_emails: opts.members || [],
    agent_id: resolved.agent.id,
    role: "founder" as ChatRole,
    text,
    cite: sliceChars(String(opts.cite || "Chat · founder"), MAX_CITE),
    status: "recorded" as ChatStatus,
    effect: null,
    acl_epoch: Number(opts.workspace.acl_epoch) || 0,
  };

  const { data: row, error } = await sr
    .from("employee_chat_messages")
    .insert(record)
    .select("*")
    .maybeSingle();
  if (error || !row) {
    return { ok: false as const, ...internalError("employee_chat_append", error, "append failed"), status: 500 };
  }
  await pruneIfNeeded(sr, workspaceId, String(resolved.agent.id));
  return {
    ok: true as const,
    storage: "supabase",
    message: publicMessage(row),
    agent_id: resolved.agent.id,
    agent_name: resolved.agent.display_name || null,
  };
}

export async function verifyChatEffect(
  sr: SupabaseClient,
  workspaceId: string,
  agentId: string,
  effect: Record<string, unknown> | null,
): Promise<
  | { ok: true; status: ChatStatus; effect: Record<string, unknown>; forceRole?: "system" }
  | { ok: false; error: string; status: number; reason?: string }
> {
  if (!effect || typeof effect !== "object") {
    return { ok: false, error: "effect is required", status: 400 };
  }
  const missionId = String(effect.parent_mission_id || effect.mission_id || "").trim();
  const objectiveId = String(effect.objective_id || "").trim();
  const approvalId = String(effect.approval_id || "").trim();
  const kind = String(effect.kind || "").trim();

  if (missionId) {
    const { data: mission, error: missionErr } = await sr
      .from("missions")
      .select("*")
      .eq("id", missionId)
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (missionErr) return readFailed({
      reason: "mission_read_failed",
      sentence: "The mission this reply cites could not be read just now",
      fault: missionErr,
    });
    if (!mission) {
      return { ok: false, error: "mission effect not found in this workspace", status: 404 };
    }
    if (agentId && mission.agent_id && mission.agent_id !== agentId) {
      return { ok: false, error: "mission is not targeted at this agent", status: 400 };
    }
    let status: ChatStatus = "queued";
    // Worker `completed` is not a Verdict — stay queued until verify writes one.
    if (mission.status === "refused" || mission.status === "failed") status = "refused";
    return { ok: true, status, effect: { parent_mission_id: missionId, kind: "instruct" } };
  }

  if (objectiveId) {
    const { data: objective, error: objectiveErr } = await sr
      .from("objectives")
      .select("*")
      .eq("id", objectiveId)
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (objectiveErr) {
      return readFailed({
        reason: "objective_read_failed",
        sentence: "The objective this reply cites could not be read just now",
        fault: objectiveErr,
      });
    }
    if (!objective) {
      return { ok: false, error: "objective effect not found in this workspace", status: 404 };
    }
    return {
      ok: true,
      status: "recorded",
      effect: { objective_id: objectiveId, kind: "objective" },
    };
  }
  if (approvalId) {
    const { data: approval, error: approvalErr } = await sr
      .from("approvals")
      .select("*")
      .eq("id", approvalId)
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (approvalErr) {
      return readFailed({
        reason: "approval_read_failed",
        sentence: "The approval this reply cites could not be read just now",
        fault: approvalErr,
      });
    }
    if (!approval) {
      return { ok: false, error: "approval effect not found in this workspace", status: 404 };
    }
    return {
      ok: true,
      status: approval.answered ? "applied" : "queued",
      effect: { approval_id: approvalId, kind: "judgment" },
    };
  }

  if (kind === "refuse" || kind === "recorded") {
    return {
      ok: true,
      status: kind === "refuse" ? "refused" : "recorded",
      effect: { kind },
      forceRole: "system",
    };
  }

  return { ok: false, error: "effect could not be verified", status: 400 };
}

export async function appendEmployeeChatEffect(
  sr: SupabaseClient,
  opts: {
    workspace: Record<string, unknown>;
    ownerEmail: string;
    members?: string[];
    agentId: unknown;
    text: unknown;
    cite?: unknown;
    effect?: Record<string, unknown> | null;
    role?: unknown;
    /* The stored Verdict line only — see `resolveWorkspaceAgent`. */
    allowInactive?: boolean;
  },
) {
  const workspaceId = String(opts.workspace.id);
  const resolved = await resolveWorkspaceAgent(sr, workspaceId, opts.agentId, {
    allowInactive: opts.allowInactive === true,
  });
  if (!resolved.ok) return resolved;
  const text = normalizeText(opts.text);
  if (!text) return { ok: false as const, error: "text is required", status: 400 };

  let role: ChatRole = opts.role === "system" ? "system" : "employee";
  if (role !== "employee" && role !== "system") {
    return { ok: false as const, error: "effect replies must be employee or system", status: 400 };
  }

  const verified = await verifyChatEffect(
    sr,
    workspaceId,
    String(resolved.agent.id),
    opts.effect && typeof opts.effect === "object" ? opts.effect : null,
  );
  if (!verified.ok) return verified;
  if (verified.forceRole === "system") role = "system";

  const record = {
    workspace_id: workspaceId,
    owner_email: opts.ownerEmail,
    member_emails: opts.members || [],
    agent_id: resolved.agent.id,
    role,
    text,
    cite: sliceChars(String(opts.cite || ""), MAX_CITE),
    status: verified.status,
    effect: verified.effect,
    acl_epoch: Number(opts.workspace.acl_epoch) || 0,
  };

  const { data: row, error } = await sr
    .from("employee_chat_messages")
    .insert(record)
    .select("*")
    .maybeSingle();
  if (error || !row) {
    return { ok: false as const, ...internalError("employee_chat_effect", error, "append failed"), status: 500 };
  }
  await pruneIfNeeded(sr, workspaceId, String(resolved.agent.id));
  return {
    ok: true as const,
    storage: "supabase",
    message: publicMessage(row),
    agent_id: resolved.agent.id,
    agent_name: resolved.agent.display_name || null,
  };
}

/** Text from a stored Verdict row only. Never treats worker `completed` as PASS. */
export function formatStoredVerdictChat(stored: {
  passed?: unknown;
  unbound?: unknown;
  verdict?: unknown;
} | null | undefined): string {
  if (stored?.unbound === true) {
    return "Verdict: unbound. The Runtime did not bind this work. Brief has the same row.";
  }
  /* THE SAME DEFECT AS `verifiedLine`'s SILENCE, ONE SURFACE OVER, POINTED THE
   * OTHER WAY.
   *
   * 2026-08-31. `passed` is `verdict === "PASS"` by construction, so a bound
   * row whose verifier honestly reported INCONCLUSIVE — or an attempt that was
   * ABANDONED — arrives here as `passed:false, unbound:false` and fell through
   * to "Verdict: not passed": the sentence for work that ran its checks and
   * failed them, printed into the founder's chat about a verifier that never
   * said that. A verdict word that renders as nothing is worse than one that
   * renders wrong, because nobody can see it to complain — and this line is the
   * mirror of that, a word that renders as somebody ELSE'S word, which the user can
   * see but cannot tell apart from the real thing.
   *
   * Downward-only: only these two words are read, PASS still has to come from
   * `passed === true` above, and a row written before the column existed
   * carries no word and gets the byte-for-byte sentence it always got. */
  /* WHAT THE PARAGRAPH ABOVE STOPPED BEING TRUE ABOUT, AND THE ONE F7 EXPOSURE
   * ON THIS PLANE THAT FAILS TOWARD A LIE INSTEAD OF TOWARD SILENCE.
   *
   * Two sentences above are dated rather than wrong: `passed === true` is no
   * longer "above" (the two demoting words are tested first now, which is the
   * order `verdict-evidence.ts:312-345` already uses — unbound, then the word,
   * then the flag — so one row cannot read one way here and another there), and
   * PASS no longer comes from the flag alone.
   *
   * THE DEFECT THAT WAS HERE. Everything that was neither `passed === true` nor
   * one of the two words fell through to "Verdict: not passed" — the sentence
   * for work that ran its checks and failed them. A row whose `passed` is
   * neither true nor false got it: `verdict-evidence.ts` calls that row
   * `verdict_says_nothing`, and a partial insert, a drifted schema or a dropped
   * column produces one. That sentence asserted a measured failure over a row
   * that measured nothing, and its "Brief has the same row" half was false too —
   * `gradeMission` returns `verdict_source: null` for that row, `verifiedLine`
   * returns null, and `OVERNIGHT_LABELS` (src/lib/brief-overnight.js:64) keys
   * off the exact string, so the Brief has NO row for it. Both halves measured.
   *
   * WHY IT IS URGENT AND NOT MERELY WRONG. Migration 20260901090000 keeps
   * `passed` for one release and a later migration drops it. With the column
   * gone, a genuine `{verdict: "PASS"}` row reaches this function with `passed`
   * undefined. Every other surface on this plane then fails toward silence —
   * `gradeMission` returns no source, the Brief drops the card. This one alone
   * would have told the founder their passing mission did not pass.
   *
   * THE READ IS A GAP-FILL AND NOT A PROMOTION, and the distinction is the
   * whole reason it is allowed to exist beside `verdict-evidence.ts`'s standing
   * law that a word may demote and may never promote. `stored.passed !== false`
   * guards it: a word can only speak where the flag is ABSENT, and an explicit
   * `passed: false` still wins over a PASS word every time. Today the two can
   * never disagree anyway — `verdicts_passed_agrees_with_verdict` holds
   * `(verdict = 'PASS') = passed` in the database (20260901090000) — so this
   * branch is unreachable until the column is dropped, and measurably changes
   * nothing before then.
   *
   * IT GETS ITS OWN SENTENCE rather than the settled one, so the founder can
   * see WHERE the grade came from: the row's word, with no flag beside it.
   *
   * THE OTHER HALF OF THAT SENTENCE CHANGED WITHIN THE HOUR, and the correction
   * is worth more than the tidier file would have been. It first read "The
   * Brief does not carry this row", which was measured and true at the time:
   * `gradeMission` still read `passed`, returned `verdict_source: null` for a
   * word-only row, and `OVERNIGHT_LABELS` dropped the card. `gradeMission` and
   * `missionVerdictState` then took the same guarded gap-fill, and the Brief
   * carries the row — `verified_line` "PASS", `in_Brief` true, measured through
   * `verifiedLine` and the whitelist rather than assumed. A sentence about
   * another surface's behaviour is only as true as the last time it was run,
   * and this one was re-run. */
  const word = typeof stored?.verdict === "string" ? stored.verdict.trim().toUpperCase() : "";
  if (word === "INCONCLUSIVE") {
    return "Verdict: inconclusive. The verifier could not decide. Brief has the same row.";
  }
  if (word === "ABANDONED") {
    return "Verdict: abandoned. The attempt stopped and the work was not graded. Brief has the same row.";
  }
  if (stored?.passed === true) {
    return "Verdict: passed. Brief has the same row.";
  }
  if (stored?.passed === false) {
    return "Verdict: not passed. Brief has the same row.";
  }
  /* The two gap-fills, and they are only reachable with no flag at all. Both
   * were measured against the dropped-column future; the FAIL one was found by
   * running that future against the residual below, which told a genuinely
   * failing row that it "does not say whether it passed" — the residual is the
   * claim-less sentence, not a correct one, and a row that names its own word
   * must be read before anything falls that far. Neither may override the flag:
   * `!== false` and `!== true` are checked, so an explicit grade always wins. */
  if (word === "PASS" && stored?.passed !== false) {
    return "Verdict: passed — the row's own word, with no graded flag beside it. Brief has the same row.";
  }
  if (word === "FAIL" && stored?.passed !== true) {
    return "Verdict: not passed — the row's own word, with no graded flag beside it. Brief has the same row.";
  }
  /* The residual, and it claims the least of any sentence here: what is in hand
   * is a row, and the only thing known about it is that it does not say. The
   * words are the ones `MissionDetailView.jsx:541` settled for the same row —
   * "does not say whether it passed", "that is unreadable" — and no "Brief has
   * the same row" clause, because for this row the Brief has none. */
  return "Verdict: recorded, and the row does not say whether it passed. That is unreadable, not a pass and not a failure.";
}

/**
 * One system line after a stored Verdict. Skip when the mission has no agent.
 * Caller must not fail the Verdict write if this returns !ok.
 */
export async function appendStoredVerdictChat(
  sr: SupabaseClient,
  opts: {
    workspace: Record<string, unknown>;
    mission: { id?: unknown; agent_id?: unknown } | null | undefined;
    /* `verdict` is declared here so the word SURVIVES the call. It is on the
     * row `verify` selects back, and a signature that omitted it would type-
     * erase the one field that separates "could not decide" from "failed"
     * (2026-08-31). */
    stored: { passed?: unknown; unbound?: unknown; verdict?: unknown } | null | undefined;
  },
) {
  const agentId = opts.mission?.agent_id ? String(opts.mission.agent_id) : "";
  if (!agentId || !opts.mission?.id) return { ok: false as const, skipped: "no_agent" };
  return appendEmployeeChatEffect(sr, {
    workspace: opts.workspace,
    ownerEmail: String(opts.workspace.owner_email || ""),
    members: Array.isArray(opts.workspace.member_emails) ? opts.workspace.member_emails.map(String) : [],
    agentId,
    text: formatStoredVerdictChat(opts.stored),
    cite: "Verdict · verify",
    effect: { mission_id: opts.mission.id },
    role: "system",
    allowInactive: true,
  });
}
