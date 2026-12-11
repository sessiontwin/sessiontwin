/**
 * The verifier. A different function, therefore a different isolate, therefore
 * genuinely not the process that produced the work.
 *
 * That distinction is usually asserted in a README and implemented as a method
 * call inside the same call stack. Here the separation is structural: the
 * worker agent has no tool for this function and no tool for `Verdict`, so the
 * only path from work to verdict runs through a process the worker cannot
 * reach, cannot influence, and cannot skip.
 *
 * It reads the contract and the work from storage rather than being handed
 * them, for the same reason. A verifier that accepts the work as an argument
 * is a verifier the caller can lie to.
 *
 * Gated by internalAuthorized (fail closed unless INTERNAL_SECRET/CRON_SECRET).
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { runContract, VerifierRefused } from "./shared/verify.js";
import { appendStep } from "./shared/steps.js";
import { runtimeIdentity } from "./shared/identity.js";
import { internalAuthorized, internalArgs } from "./shared/internal.js";
import { canMutateMission, can, sessionPrincipal } from "./shared/access.js";

const VERIFIER = "fn://verify";

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    // Authenticated like every other function here. This one writes to the
    // signed ledger and can terminally refuse a mission — leaving it open while
    // the rest of the app checks would be the one unlocked door in the corridor.
    const user = await base44.auth.me().catch(() => null);

    const sr = base44.asServiceRole;
    const req_body = await req.json();
    const { mission_id } = req_body;
    if (!mission_id) return Response.json({ error: "mission_id is required" }, { status: 400 });

    const mission = await sr.entities.Mission.get(mission_id);

    // Reachable two ways: the orchestrator (`advance`, cron) carries the shared
    // internal secret; a person carries a session and must own or share the
    // mission. A signed-in stranger with someone else's mission_id gets nothing —
    // this function writes verdicts and closes missions.
    if (!internalAuthorized(req, req_body)) {
      if (!user?.email) return Response.json({ error: "Unauthorized" }, { status: 401 });
      const ws = mission.workspace_id
        ? await sr.entities.Workspace.get(mission.workspace_id).catch(() => null)
        : null;
      if (mission.workspace_id && !ws && user.role !== "admin") {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      if (!canMutateMission(mission, user.email, ws) && user.role !== "admin") {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      // Tenant role must also carry mission:answer (IAM §3 "Answer / verify / close").
      if (
        ws
        && user.role !== "admin"
        && !can(sessionPrincipal(user, ws), "mission:answer", { workspace: ws, resource: mission })
      ) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
    }

    const [contract] = await sr.entities.Contract.filter({ mission_id }, "-created_date", 1);
    if (!contract) return Response.json({ error: "this mission has no contract, so there is nothing to verify against" }, { status: 409 });

    // The work is read out of the ledger, not passed in.
    const steps = await sr.entities.Step.filter({ mission_id }, "-seq", 200);
    const workStep = steps.find((s) => s.kind === "edit" && (s.payload?.code || s.payload?.output !== undefined));
    const executor = workStep?.payload?.executor ?? "agent://worker";

    const identity = await runtimeIdentity();

    // A repository mission is judged by GitHub Actions. This function does not
    // compute that verdict, it reads it — the tests ran on somebody else's
    // machine, on a clean checkout, with no token of ours involved.
    let ci = null;
    if (mission?.repo && mission?.head_sha) {
      const res = await sr.functions.invoke("repo", internalArgs({ action: "checks", repo: mission.repo, sha: mission.head_sha }));
      ci = res?.data ?? res;
      if (ci?.error) {
        // Could not reach GitHub. That is not a failing test — it is no test,
        // and saying otherwise would convict the work for the network.
        await appendStep(sr, { mission_id, owner_email: mission?.owner_email, kind: "refuse", title: "Could not read the verdict from CI", detail: ci.error }, identity);
        return Response.json({ ok: false, refused: true, reason: `CI unreachable: ${ci.error}` });
      }
    }

    let verdict;

    try {
      verdict = runContract(
        contract,
        { code: workStep?.payload?.code, output: workStep?.payload?.output, artifacts: workStep?.payload?.artifacts, ci },
        { executor, verifier: VERIFIER, attempt: (mission.attempts ?? 0) + 1 },
      );
    } catch (e) {
      if (e instanceof VerifierRefused) {
        // Refusing is a first-class outcome, not an error path. A runtime that
        // returned "failed" here would let a broken verifier look like bad work.
        await appendStep(sr, {
          mission_id, owner_email: mission?.owner_email, kind: "refuse",
          title: "Verification refused",
          detail: e.message,
        }, identity);
        await sr.entities.Mission.update(mission_id, { status: "refused", closed_at: new Date().toISOString() });
        return Response.json({ ok: false, refused: true, reason: e.message });
      }
      throw e;
    }

    // Still running is not a verdict. Recording one would burn a repair round on
    // work nothing has finished testing, and the next tick would ask the worker
    // to fix a failure that had not happened.
    const stillRunning = verdict.results.some((r) => r.pending);
    if (stillRunning) {
      return Response.json({ ok: true, pending: true, passed: false, results: verdict.results });
    }

    const stored = await sr.entities.Verdict.create({
      mission_id,
      owner_email: mission?.owner_email,
      workspace_member_emails: mission?.workspace_member_emails ?? null,
      workspace_id: mission?.workspace_id ?? null,
      acl_epoch: mission?.acl_epoch ?? null,
      ...verdict,
    });

    const failed = verdict.results.filter((r) => !r.passed);
    await appendStep(sr, {
      mission_id,
      owner_email: mission?.owner_email,
      workspace_member_emails: mission?.workspace_member_emails ?? null,
      workspace_id: mission?.workspace_id ?? null,
      acl_epoch: mission?.acl_epoch ?? null,
      kind: "verify",
      title: verdict.passed
        ? `Verified — ${verdict.results.length}/${verdict.results.length} checks passed`
        : `Rejected — ${failed.length} of ${verdict.results.length} checks failed`,
      detail: verdict.results
        .map((r) => `${r.passed ? "✓" : "✗"} ${r.id}${r.detail ? `\n   ${r.detail}` : ""}`)
        .join("\n"),
      payload: { verdict_id: stored.id, passed: verdict.passed, verifier: VERIFIER, executor },
    }, identity);

    return Response.json({ ok: true, passed: verdict.passed, verdict_id: stored.id, results: verdict.results });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
