/**
 * notify — the buzz. Web Push to the devices this workspace registered.
 *
 * The founder's test: the company pings their phone when it needs their judgement,
 * and is silent when it does not. This function is the ping and nothing more.
 *
 * THREE ACTIONS, AND ONLY THREE
 *   · `config` — the PUBLIC VAPID key, so a browser can create a subscription,
 *     plus whether push is configured at all. The private half is never in a
 *     response, never in a log line, never in the client bundle.
 *   · `send`   — deliver one existing approval to this workspace's devices.
 *   · `send_objective` — tell those devices that ONE objective closed on its
 *     own verdict evidence. A COURTESY, not a decision: it is not "Needs you",
 *     it asks nothing of them, it rides the quiet urgency channel, and it is
 *     refused unless this function READS a row that is already `achieved` and
 *     already cites the Verdicts that closed it (§21 — the system never
 *     manufactures a PASS, and a caller's claim that something succeeded is
 *     not evidence that it did).
 *
 * WHAT IT IS NOT
 *   · Not a second way to answer. `send` reads an approval that already exists
 *     and cannot create, change or answer one; the payload carries no
 *     notification buttons; a tap opens `/os?view=needs-you`. `answer` remains
 *     the only door (THE-COMPANY.md §7 — the founder gives judgement, and the user
 *     gives it in one place).
 *   · Not a source of state. With no VAPID key it refuses with
 *     `reason: "not_configured"` and `sent: 0`. There is no branch that reports
 *     a delivery it did not make (§21 / §38).
 *   · Not a cost. No vendor, no cron, no poll — the browser's own push service
 *     delivers, and it is free.
 *
 * DEPLOY (same shape as workspace / verify — `resolveAuth` is the real gate, and
 * a `stwin_` CLI token is not a JWT the gateway could check):
 *
 *   npx supabase functions deploy notify --no-verify-jwt
 *
 * It answers 401 to a request with no bearer, and 503 with `not_configured`
 * until VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT are set.
 */
import { resolveAuth, json, corsPreflight } from "../_shared/auth.ts";
import { requireOwnerMutation } from "../_shared/iam.ts";
import { isFounderBlockingApproval } from "../_shared/judgment.ts";
import {
  fanoutHttpStatus,
  OBJECTIVE_ACHIEVED_STATUS,
  objectiveVerdictIds,
  publicFanout,
  pushApprovalToWorkspace,
  pushObjectiveToWorkspace,
  readVapidConfig,
  VAPID_ENV_KEYS,
} from "../_shared/web-push.ts";
import { logged } from "../_shared/log.ts";
import { readJsonBody } from "../_shared/request-body.ts";
/* A server failure names no table: the client gets a code and a sentence,
 * the function log gets the database's own words. See `_shared/client-error.ts`. */
import { internalError } from "../_shared/client-error.ts";

Deno.serve(logged("notify", async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const read = await readJsonBody(req);
  if (!read.ok) return read.response;
  const body = read.body;
  const action = String(body.action || "config");

  const auth = await resolveAuth(req);
  /* Signed in, but their company could not be looked up (C4): a degraded
   * plane, not "who are you". Its own status and reason, so the SPA shows the
   * outage instead of an empty company or a sign-in wall. */
  if (auth.mode === "none" && auth.status) return json({ error: auth.error, reason: auth.reason }, auth.status);
  if (auth.mode === "none") return json({ error: auth.error || "Unauthorized" }, 401);
  const { sr, workspace } = auth;
  const workspaceId = String(workspace?.id || "");
  if (!workspaceId) return json({ error: "workspace required" }, 400);
  if (body.workspace_id && String(body.workspace_id) !== workspaceId) {
    return json({ error: "workspace_id does not match token" }, 403);
  }

  try {
    /* The half a browser is supposed to have. `VAPID_PUBLIC_KEY` is an
     * application server identity, not a secret: `pushManager.subscribe` needs
     * it. `VAPID_PRIVATE_KEY` is read here ONLY to answer whether signing is
     * possible — its value is never placed in the response. */
    if (action === "config") {
      const vapid = readVapidConfig();
      if (!vapid.ok) {
        return json({
          ok: true,
          configured: false,
          public_key: null,
          reason: vapid.reason,
          missing: vapid.missing,
          do: vapid.do,
          note: "Push is off until the VAPID secrets are set. Needs You still works in the app.",
        });
      }
      return json({
        ok: true,
        configured: true,
        public_key: vapid.config.publicKey,
        subject_set: true,
        secret_names: [VAPID_ENV_KEYS.publicKey, VAPID_ENV_KEYS.subject],
      });
    }

    if (action === "send") {
      /* Same gate `create_approval` uses. Raising a judgement call and buzzing
       * about one are the same authority, so they read the same rule rather
       * than a second one that could drift. */
      const iam = requireOwnerMutation(auth, "start_machine_mission", workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);

      const approvalId = String(body.approval_id || "").trim();
      if (!approvalId) return json({ error: "approval_id is required" }, 400);

      const { data: approval, error: loadErr } = await sr
        .from("approvals")
        .select("id, workspace_id, question, kind, risk, answered")
        .eq("id", approvalId)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (loadErr) return json(internalError("notify.approval_read", loadErr, "approval could not be read"), 500);
      if (!approval) return json({ error: "no such approval" }, 404);
      if (approval.answered === true) {
        /* The user already decided. Buzzing about it would be the company asking a
         * question it has the answer to. */
        return json({
          ok: true,
          configured: null,
          sent: 0,
          reason: "already_answered",
          approval_id: approvalId,
        });
      }

      /* ONLY A FOUNDER-BLOCKING APPROVAL BUZZES THE PHONE.
       *
       * 2026-08-21 · W3A (handoff from U5): `send` fired pushApprovalToWorkspace
       * for every approval regardless of kind — the same defect as
       * create_approval's push, one door over. An `operational` approval is
       * routine worker traffic the Twin might answer (judgment.ts), and the OS
       * Needs You queue already withholds it; buzzing their phone about it here
       * would contradict the queue. Gate with the SAME predicate: payment and
       * judgment buzz; a missing or unknown kind BUZZES too (fail toward waking
       * them). The withheld case is reported honestly (§21/§38), never a silent
       * `sent: 0` dressed as a delivery. */
      if (!isFounderBlockingApproval(approval)) {
        return json({
          ok: true,
          configured: null,
          sent: 0,
          reason: "not_founder_blocking",
          kind: approval.kind ?? null,
          approval_id: approvalId,
        });
      }

      const fanout = await pushApprovalToWorkspace(sr, workspaceId, approval);
      return json({
        ok: fanout.ok,
        approval_id: approvalId,
        ...publicFanout(fanout),
        /* A devices read that failed is a 503 too, not a 200 (audit F114). */
      }, fanoutHttpStatus(fanout));
    }

    /* THE COURTESY DOOR.
     *
     * THE-COMPANY.md §17: there is ONE queue of things that require the
     * founder, and this is not it — nothing here enters Needs You, nothing
     * here can be answered, and a tap opens the objective's own screen. §15:
     * it says ONE thing about ONE row. It never counts objectives, never
     * reports a night's work, never adds an adjective.
     *
     * §21 / §38 are why the row is re-read here instead of trusted: the caller
     * says "objective_id", and everything the notification asserts —
     * "achieved", and the verdicts behind it — comes from the row this function
     * loaded, never from the request. An objective that is not achieved, or is
     * achieved with no verdict cited, is REFUSED (4xx) rather than announced
     * more softly. There is no third answer here that says less and sends
     * anyway.
     */
    if (action === "send_objective") {
      /* The same gate `send` uses. Whose phone this workspace may reach is one
       * authority, and it is the owner's — a machine token enqueues work, it
       * does not decide what the founder is told. */
      const iam = requireOwnerMutation(auth, "start_machine_mission", workspace);
      if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);

      const objectiveId = String(body.objective_id || "").trim();
      if (!objectiveId) return json({ error: "objective_id is required" }, 400);

      const { data: objective, error: objErr } = await sr
        .from("objectives")
        .select("id, workspace_id, statement, status, outcome_evidence")
        .eq("id", objectiveId)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (objErr) return json(internalError("notify.objective_read", objErr, "objective could not be read"), 500);
      if (!objective) return json({ error: "no such objective" }, 404);

      const status = String(objective.status ?? "");
      if (status !== OBJECTIVE_ACHIEVED_STATUS) {
        /* Still running, blocked, failed or cancelled. Saying anything about
         * it on their phone would be the company reporting an outcome it does
         * not have (§38 — objective success is on the never-fabricate list). */
        return json({
          error: `objective status is "${status || "unknown"}" — only an achieved objective is announced`,
          reason: "not_achieved",
          objective_id: objectiveId,
          status: status || null,
          sent: 0,
          blocked: {
            missing: "achieved status",
            why: "send_objective only announces a close the row already records — this objective is not there yet",
            do: "Wait for the objective to reach achieved status before calling send_objective",
          },
        }, 409);
      }

      const verdictIds = objectiveVerdictIds(objective);
      if (!verdictIds.length) {
        /* The status word alone is not evidence. `outcome_evidence.verdict_ids`
         * is what makes an achieved objective auditable (migration
         * 20260821090000_objective_terminal_close.sql), and a close nobody can
         * audit is exactly the close this product refuses to celebrate. */
        return json({
          error: "objective is achieved but cites no verdict — an unevidenced close is not announced",
          reason: "no_verdict_evidence",
          objective_id: objectiveId,
          status,
          sent: 0,
          blocked: {
            missing: "verdict evidence",
            why: "outcome_evidence.verdict_ids must be populated — an achieved objective without audit trail is not announced",
            do: "Ensure the objective close wrote verdict_ids into outcome_evidence before calling send_objective",
          },
        }, 409);
      }

      const fanout = await pushObjectiveToWorkspace(sr, workspaceId, objective);
      return json({
        ok: fanout.ok,
        objective_id: objectiveId,
        verdict_ids: verdictIds,
        ...publicFanout(fanout),
        /* A devices read that failed is a 503 too, not a 200 (audit F114). */
      }, fanoutHttpStatus(fanout));
    }

    return json({
      error: `unknown action ${action}`,
      actions: ["config", "send", "send_objective"],
    }, 400);
  } catch (e) {
    return json(internalError("notify", e), 500);
  }
}));
