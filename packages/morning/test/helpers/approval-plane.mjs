/**
 * The approvals half of the plane, faked once (debt T11).
 *
 * Four decision-bridge suites each carried their own copy of the same fake
 * `workspace` endpoint (create_approval / list_approvals / settle_approval) and
 * of the same "a ledger that queued one question" fixture. Copies drift: one
 * answered an action it did not serve with an empty 200, another threw. This
 * is the one copy, and it is strict: an action it does not serve throws, so a
 * bridge that starts calling something new is a red test, not a silent 200.
 *
 * The shapes are the plane's own (`supabase/functions/workspace/index.ts`):
 * `create_approval` answers `{ok, approval_id}`, `list_approvals` answers the
 * answered rows with `answered_only: true`, `settle_approval` answers the
 * approval it settled, or a 409 carrying the answer that was already there.
 */
import { join } from "node:path";

import { Log } from "stwin";
import { queue } from "stwin/decisions";
import { effectId } from "stwin/effects";

/** A workspace credential no request can ever reach a real host with. */
export const FAKE_CREDENTIAL = Object.freeze({
  token: "stwin_fake",
  workspaceId: "ws",
  url: "https://cloud.invalid/workspace",
});

/**
 * A fresh hash-chained ledger in `<repo>/.stwin` that proposes `command` as a
 * `shell.run` and queues the question the hook + CLI would, deny by default.
 * The effect id is the runtime's content hash, so the same command mints the
 * same decision id in every ledger (the premise several suites rely on).
 *
 * @returns {{log: Log, decisionId: string}}
 */
export function ledgerQueuing(repo, missionLocalId, { command = "rm -rf dist" } = {}) {
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", { id: missionLocalId, goal: "g" });
  const target = { command };
  const id = effectId("shell.run", "hook:shell:fixedkey", target);
  log.append("EffectProposed", { id, kind: "shell.run", target });
  const q = queue(log, {
    effectId: id,
    question: `shell.run on ${JSON.stringify(target)} — shell.run needs a human`,
    byDefault: "deny", deadlineMs: 300_000, reason: "policy",
  });
  return { log, decisionId: q.id };
}

/**
 * A fake approvals plane that records every body it is sent.
 *
 * @param {{settleStatus?: 200|409, answered?: object[]}} [opts]
 *   `settleStatus: 409` answers every settle as "already answered" (approve);
 *   `answered` is the rows `list_approvals` returns.
 * @returns {{fetchImpl: Function, calls: object[], settles: object[]}}
 */
export function approvalPlane({ settleStatus = 200, answered = [] } = {}) {
  const calls = [];
  const settles = [];
  let n = 0;
  const ok = (json) => ({ ok: true, status: 200, json: async () => json });
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (body.action === "create_approval") {
      n += 1;
      return ok({ ok: true, approval_id: `apr_${n}` });
    }
    if (body.action === "list_approvals") {
      return ok({ ok: true, approvals: answered, answered_only: true });
    }
    if (body.action === "settle_approval") {
      settles.push(body);
      if (settleStatus === 409) {
        return { ok: false, status: 409, statusText: "Conflict", json: async () => ({ error: "already answered", answer: "approve" }) };
      }
      return ok({ ok: true, approval_id: body.approval_id, answer: body.choice, answered_by: "policy" });
    }
    throw new Error(`the bridge called an action this fake does not serve: ${body.action}`);
  };
  return { fetchImpl, calls, settles };
}
