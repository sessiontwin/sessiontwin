/**
 * One tick of work. This is the function that makes "close your laptop" true.
 *
 * It is driven by an automation on a schedule, not by anybody's browser. A tick
 * reads how far the mission got, does one unit of work, writes the result, and
 * ends. Nothing is held in memory between ticks and no process is long-lived,
 * so there is nothing whose death could lose the mission — the furthest a crash
 * can set you back is one tick.
 *
 * It never decides whether the work is good. It invokes `verify`, which is a
 * separate function, and does as it is told.
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { appendStep, parseReply } from "./shared/steps.js";
import { runtimeIdentity } from "./shared/identity.js";
import { precedent, isOpen, loadWorkspaceApprovalHistory, missingContractDecision, diversifyByWorkspace } from "./shared/twin.js";
import { ask, body, AgentSaidNothing } from "./shared/agent.js";
import { cronAuthorized, internalArgs } from "./shared/internal.js";
import { canMutateMission, can, sessionPrincipal } from "./shared/access.js";
import { promptFor, runtimeCodeContext, contractIsOutputOnly } from "./shared/worker-prompt.js";
import { loadVerdictsForMissions } from "./shared/os-snapshot.js";
import { selectVerdicts } from "./shared/os-brief.js";
import { tickSuperAgents } from "./shared/super-agent-tick.js";
import { tickCompanyBrain } from "./shared/company-brain-tick.js";
import { tickCustomerOps, recordOutcomesForManaged } from "./shared/customer-ops-super-agent.js";
import { tickEngineering } from "./shared/engineering-super-agent.js";

const EXECUTOR = "agent://worker";

/**
 * How many missions one invocation will attempt.
 *
 * A function has five minutes. Each mission here costs an agent round trip plus
 * a nested `verify` invoke — call it 20-40s. Twenty in series does not fit, and
 * the failure is not a clean timeout: the run is killed part-way through, and
 * whichever mission it was holding is left in `verifying` with no verdict.
 */
const MAX_PER_TICK = 4;

/**
 * A tick claims a mission for this long. The schedule is every five minutes and
 * a tick can legitimately run for several, so without a claim two invocations
 * overlap on the same mission: two Steps take the same `seq`, and the
 * read-modify-write on `attempts` loses an increment, which quietly raises the
 * repair budget above the contract's cap.
 *
 * Kept shorter than the cron period so a hard-killed tick does not strand
 * hire_first_work / verifying missions for a full five minutes.
 */
const LEASE_MS = 2 * 60 * 1000;

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    const sr = base44.asServiceRole;
    const req_body = await req.json().catch(() => ({}));
    const only = req_body.mission_id ?? req_body.args?.mission_id ?? null;

    if (only) {
      const mission = await sr.entities.Mission.get(only).catch(() => null);
      if (!mission) return Response.json({ error: "mission not found" }, { status: 404 });
      const cronOk = cronAuthorized(req, req_body);
      const ws = mission.workspace_id
        ? await sr.entities.Workspace.get(mission.workspace_id).catch(() => null)
        : null;
      if (!cronOk && mission.workspace_id && !ws && user?.role !== "admin") {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      // A tick MUTATES, and heavily: it spends the owner's model budget, appends
      // permanent signed Steps to their ledger (Step is update:false/delete:false),
      // increments `attempts` toward the contract's repair cap, and for a repo
      // mission pushes a branch and opens a PR under the platform identity.
      //
      // `canReadMission` is therefore the wrong gate: it returns true on
      // `is_public` BEFORE it ever tests membership, so any signed-in account
      // could drive the front-page exhibit on the owner's tenant. Public read,
      // private write — `canMutateMission` ignores `is_public` by design, which
      // is exactly why the sibling `verify` handler uses it.
      if (!cronOk && !canMutateMission(mission, user?.email, ws)) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      // Tenant role must also carry mission:enqueue (IAM §3, "run missions").
      // No `is_public` exemption: a public mission is still somebody's tenant,
      // and the exhibit is the single most discoverable mission_id we publish.
      // Unscoped legacy missions (no workspace row) keep the row ACL as their
      // only test — there is no tenant to resolve a role against.
      if (
        !cronOk
        && ws
        && user?.role !== "admin"
        && !can(sessionPrincipal(user, ws), "mission:enqueue", { workspace: ws, resource: mission })
      ) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
    } else if (!cronAuthorized(req, req_body) && user?.role !== "admin") {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }

    let running;
    if (only) {
      running = [await sr.entities.Mission.get(only).catch(() => null)].filter(Boolean);
    } else {
      // `verifying` is included deliberately. A tick that dies between writing
      // the work and reading the verdict leaves the mission in that state, and
      // a scheduler that only ever selects `running` would strand it there
      // forever with nothing in the logs to say so.
      const [run, ver] = await Promise.all([
        sr.entities.Mission.filter({ status: "running" }, "created_date", 40),
        sr.entities.Mission.filter({ status: "verifying" }, "created_date", 40),
      ]);
      // Round-robin across workspaces so one busy tenant cannot consume the
      // whole MAX_PER_TICK budget. Soft lease remains LWW (Base44 has no CAS).
      running = diversifyByWorkspace([...run, ...ver], MAX_PER_TICK);
    }

    const advanced = [];
    for (const mission of running) {
      advanced.push(await tick(sr, mission).catch((e) => ({
        mission: mission.id,
        error: e?.response?.data?.error ?? e?.response?.data?.message ?? e.message ?? String(e),
        where: e?.name ?? "Error",
      })));
    }

    /**
     * The management layer, on the clock that already exists.
     *
     * A Super Agent has to observe and recover WITHOUT a human — that is the
     * whole point of it — so it cannot live behind a button. It runs here, after
     * the mission loop, because this is the tick the product already promises is
     * running when the laptop is shut. A second scheduler would be a second thing
     * to notice had stopped.
     *
     * Only on the unscoped path. `?mission_id=` is a founder or a webhook driving
     * one specific mission through the gate above it; running every objective in
     * the tenant off the back of that call would be a privilege escalation
     * wearing a convenience.
     *
     * It is also wrapped: the manager is new, the mission loop is not, and a bug
     * in the newer layer must never stop missions from advancing.
     */
    let super_agents = null;
    let customer_ops = null;
    let self_build = null;
    let brain = null;
    if (!only) {
      const identity = await runtimeIdentity().catch(() => null);

      /* Customer Operations runs FIRST, and creates no missions.
       *
       * It POLLS the connected inbox before it does anything else. Until that
       * existed this tick ran every five minutes and never looked at Gmail: the
       * only thing that turned a customer's email into a case was the founder
       * pressing "Sync Gmail → Cases" in their browser, which is the opposite of
       * the promise that work continues once the user closes the laptop.
       *
       * It turns a real CustomerCase into an Objective — or into a row in the
       * founder's existing queue, or into nothing at all — and the objective
       * tick below then plans it, selects an employee and delegates through the
       * one funnel. Running it first means a customer who wrote in has work
       * moving within this same five minutes instead of the next one. Wrapped
       * for the same reason as the layer below: a bug in the newest code must
       * never stop missions from advancing. */
      customer_ops = await tickCustomerOps(sr, {
        caseId: req_body.case_id ?? req_body.args?.case_id ?? null,
        identity,
      }).catch((e) => ({ error: e?.message ?? String(e), where: e?.name ?? "Error" }));

      /* THE COMPANY BRAIN runs between ingest and management, and the position
       * is the whole design.
       *
       * After Customer Operations, because a customer who wrote in three minutes
       * ago is part of what is happening in the company, and a Brain that
       * decided before the inbox was read would be reasoning about yesterday.
       *
       * Before the Super Agent, because the manager below manages one outcome at
       * a time and can only reach four of them per tick — and which four is
       * currently decided by `created_date`, which has nothing to do with what
       * matters. The Brain decides WHAT THE COMPANY SHOULD SPEND THIS TICK ON;
       * the manager then decides the next step of each thing it reaches. Neither
       * can do the other's job.
       *
       * It orders and it records. It creates no mission, answers no approval and
       * blocks nothing — deliberately: every refusal the manager needs, the
       * manager already performs, and it attaches an answerable Approval to each
       * one. An upstream veto could only delete the question.
       *
       * Wrapped, and the failure mode is chosen: on error `order` is null, which
       * `tickSuperAgents` reads as NO OPINION, so a bug in the newest layer
       * degrades to exactly the behaviour that existed before it. */
      brain = await tickCompanyBrain(sr, {
        objectiveId: req_body.objective_id ?? req_body.args?.objective_id ?? null,
        identity,
        invokeManager: false,
      }).catch((e) => ({ error: e?.message ?? String(e), where: e?.name ?? "Error", order: null }));

      super_agents = await tickSuperAgents(sr, {
        objectiveId: req_body.objective_id ?? req_body.args?.objective_id ?? null,
        objectivePriority: Array.isArray(brain?.order) ? brain.order : null,
        appendStepFn: appendStep,
        identity,
      }).catch((e) => ({ error: e?.message ?? String(e), where: e?.name ?? "Error" }));

      /* An objective that closed just now belongs on its customer's timeline
       * now, not in five minutes. Targeted: it is handed the objectives this
       * tick finished and reads nothing else. */
      if (Array.isArray(super_agents?.managed) && customer_ops && !customer_ops.error) {
        customer_ops.outcomes = await recordOutcomesForManaged(sr, super_agents.managed, { identity })
          .catch((e) => ({ error: e?.message ?? String(e) }));
      }

      /* The internal company, reported LAST because it reports on what just
       * happened. The Engineering Super Agent owns the outcome "the backlog is
       * empty and the suite is green"; the objective tick above is what actually
       * delegated, observed the verdict and recovered. This writes nothing — it
       * reads the objective and its plan back and says where the backlog stands,
       * with UNKNOWN where it is unknown. A manager that wrote rows on a timer
       * would be a loop that looks like a company building itself. */
      self_build = await tickEngineering(sr, {
        objectiveId: req_body.objective_id ?? req_body.args?.objective_id ?? null,
      }).catch((e) => ({ error: e?.message ?? String(e), where: e?.name ?? "Error" }));
    }

    return Response.json({ ok: true, advanced, brain, super_agents, customer_ops, self_build });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});

async function tick(sr, mission) {
  // Finished is finished. Nothing below this line should run for a mission that
  // has already reached a verdict, and until now nothing said so.
  if (!isOpen(mission)) {
    return { mission: mission.id, skipped: `already ${mission.status}` };
  }

  // CLI missions are reported by morning/stwin on the founder's machine. This
  // cloud worker must never lease them — doing so would start a second agent
  // (platform-billed) against work that already has an owner.
  if (mission.source === "cli") {
    return { mission: mission.id, skipped: "cli mission — local runtime owns it" };
  }

  if (mission.fleet_role === "parent") {
    return { mission: mission.id, skipped: "chain parent — secretary rollup only" };
  }
  if (mission.chain_specialist) {
    return { mission: mission.id, skipped: "chain specialist — orchestrator owns execution" };
  }
  if (mission.parent_mission_id && mission.chain_state === "queued") {
    return { mission: mission.id, skipped: "chain step queued" };
  }

  const identity = await runtimeIdentity();

  // Claim with a holder token: both ticks may pass the TTL check, but only the
  // writer whose token remains after re-read proceeds.
  const heldFor = Date.now() - new Date(mission.leased_at ?? 0).getTime();
  if (mission.leased_at && heldFor < LEASE_MS) {
    return { mission: mission.id, skipped: "another tick holds the lease" };
  }
  const leaseHolder = crypto.randomUUID();
  await sr.entities.Mission.update(mission.id, {
    leased_at: new Date().toISOString(),
    lease_holder: leaseHolder,
  });
  const claimed = await sr.entities.Mission.get(mission.id).catch(() => null);
  if (!claimed || claimed.lease_holder !== leaseHolder) {
    return { mission: mission.id, skipped: "lost lease race" };
  }

  try {
  const [contract] = await sr.entities.Contract.filter({ mission_id: mission.id }, "-created_date", 1);
  if (!contract) {
    const decision = missingContractDecision(mission);
    if (decision.action === "skip") {
      await sr.entities.Mission.update(mission.id, { leased_at: null, lease_holder: null }).catch(() => {});
      return { mission: mission.id, skipped: decision.reason };
    }
    // A mission with no contract can never be judged, so it must not sit in the
    // queue forever pretending to be work in progress.
    await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse", title: "No contract was ever frozen", detail: "The mission cannot be verified against anything, so it is closed rather than left running." }, identity).catch(() => {});
    await sr.entities.Mission.update(mission.id, { status: "refused", closed_at: new Date().toISOString() });
    return { mission: mission.id, refused: "no contract" };
  }

  const steps = await sr.entities.Step.filter({ mission_id: mission.id }, "-seq", 300);

  // A repo mission that keeps calling the worker but never reaches a pull request
  // is burning spend on a loop. Refuse once the ledger shows it clearly.
  if (mission.repo && !mission.pr_number && steps.length >= 12) {
    const edits = steps.filter((s) => s.kind === "edit");
    if (edits.length >= 3 && !mission.head_sha) {
      await appendStep(sr, {
        mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse",
        title: "Stuck before a pull request",
        detail: `${edits.length} edits were recorded but no branch was ever opened for CI to judge. Stopping rather than calling the worker again.`,
      }, identity);
      await sr.entities.Mission.update(mission.id, { status: "refused", closed_at: new Date().toISOString() });
      return { mission: mission.id, refused: "stuck before PR" };
    }
  }

  // The stops, checked before doing anything rather than after. A budget
  // enforced only on the way out is a budget that has already been exceeded.
  const budget = contract.budget ?? {};
  if (steps.length >= (budget.max_steps ?? 60)) {
    await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse", title: "Step budget exhausted", detail: `${steps.length} steps against a cap of ${budget.max_steps ?? 60}` }, identity);
    await sr.entities.Mission.update(mission.id, { status: "refused", closed_at: new Date().toISOString() });
    return { mission: mission.id, refused: "step budget" };
  }
  if ((mission.attempts ?? 0) >= (budget.max_attempts ?? 4)) {
    await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse", title: "Repair budget exhausted", detail: `${mission.attempts} attempts did not satisfy the contract. Stopping rather than continuing to spend.` }, identity);
    await sr.entities.Mission.update(mission.id, { status: "refused", closed_at: new Date().toISOString() });
    return { mission: mission.id, refused: "attempt budget" };
  }

  // Work already submitted and waiting on CI. Read the verdict; do not ask the
  // worker for anything.
  //
  // Without this the next tick starts a fresh round while a pull request is
  // still being tested. The worker produces the same file, the commit is a
  // no-op, and the runtime scores that as "changed nothing" and spends a repair
  // attempt — so a fix that was passing CI at that very moment burned its whole
  // budget waiting to be noticed.
  if (mission.status === "verifying" && mission.head_sha) {
    const verdict = body(await sr.functions.invoke("verify", internalArgs({ mission_id: mission.id })));

    if (verdict?.pending) return { mission: mission.id, waiting: "ci" };
    if (verdict?.refused) return { mission: mission.id, refused: verdict.reason };

    if (verdict?.passed) {
      await sr.entities.Mission.update(mission.id, {
        status: "completed",
        closed_at: new Date().toISOString(),
        summary: summarise(mission, steps.length, true),
      });
      return { mission: mission.id, completed: true };
    }

    // CI failed. Back to the worker, with the real log.
    await sr.entities.Mission.update(mission.id, { status: "running", attempts: (mission.attempts ?? 0) + 1 });
    return { mission: mission.id, repairing: true, failed: verdict?.results?.filter((r) => !r.passed).length ?? null };
  }

  // An unanswered approval blocks the mission. This is the one place the
  // product is allowed to need you.
  const [pending] = await sr.entities.Approval.filter({ mission_id: mission.id, answered: false }, "-created_date", 1);
  if (pending) return { mission: mission.id, waiting: "approval" };

  const conversation = await conversationFor(sr, mission);

  /* WHICH FAILURE THE WORKER IS SENT BACK TO FIX.
   *
   * This was `Verdict.filter({mission_id}, "-created_date", 1)` — the
   * newest-WRITTEN row. The dashboard grades on the highest ATTEMPT, and the two
   * are the same row only while verdicts are written in attempt order. They are
   * not when one is backfilled, or when `report/entry.js`'s repair path mints a
   * Verdict after the fact for a mission that closed without one. So the worker
   * could be briefed on a superseded failure while the founder's card reported
   * the current grade — and this call site is the one that changes what gets
   * BUILT, not what gets displayed.
   *
   * Same loader and same selection rule as `os-snapshot.js` and
   * `mission_detail`. `promptFor` wants the one standing verdict, so the series
   * is read and `selectVerdicts` picks from it, rather than the query picking. */
  const { verdicts: verdictSeries } = await loadVerdictsForMissions(sr, [mission.id]);
  const lastVerdict = selectVerdicts(verdictSeries).get(mission.id)?.verdict ?? null;

  // The real file, fetched from the real repository, handed to the worker in
  // its prompt. Until this existed the worker was given a description and
  // returned a snippet nobody could run — work that looked real about a
  // codebase that did not exist.
  let file = null;
  if (mission.repo && mission.path) {
    const readRes = await sr.functions.invoke("repo", internalArgs({ action: "read", repo: mission.repo, path: mission.path, branch: mission.branch }));
    file = body(readRes);
    if (readRes?.status >= 400 || file?.error) {
      const detail = file?.error ?? `repo read failed (${readRes?.status ?? "unknown"})`;
      await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse", title: "Could not read the file", detail: `${mission.repo}/${mission.path}: ${detail}` }, identity);
      await sr.entities.Mission.update(mission.id, { status: "refused", closed_at: new Date().toISOString() });
      return { mission: mission.id, refused: detail };
    }
    await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "read", title: `Read ${mission.path}`, detail: `${file.lines} lines from ${mission.repo}` }, identity);
  }

  let text;
  try {
    const codeContext = runtimeCodeContext(steps);
    text = await ask(sr, conversation, promptFor(mission, contract, lastVerdict, file, codeContext));
  } catch (e) {
    if (e instanceof AgentSaidNothing) {
      // A silent agent is a delivery failure, not bad work. Scoring it as bad
      // work sends the worker to repair a bug that does not exist.
      await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse", title: "The worker returned nothing", detail: e.message }, identity);
      await sr.entities.Mission.update(mission.id, { status: "running", attempts: (mission.attempts ?? 0) + 1 });
      return { mission: mission.id, no_work: e.message };
    }
    const detail = e?.response?.data?.error ?? e?.response?.data?.message ?? e.message ?? String(e);
    await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse", title: "The worker could not be reached", detail }, identity);
    await sr.entities.Mission.update(mission.id, { status: "running", attempts: (mission.attempts ?? 0) + 1 });
    return { mission: mission.id, error: detail };
  }

  const reply = parseReply(text);

  // Everything the worker narrated becomes signed ledger rows, written here.
  // The worker has no create tool for Step, so there is no path by which an
  // unsigned row — one the audit would later report as tampering — can exist.
  for (const line of reply.narration.slice(0, 8)) {
    await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: kindOf(line), title: line }, identity);
  }

  if (reply.refusal) {
    await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse", title: "The worker refused", detail: reply.refusal }, identity);
    await sr.entities.Mission.update(mission.id, { status: "refused", closed_at: new Date().toISOString() });
    return { mission: mission.id, refused: reply.refusal };
  }

  let outputOnlyDelivered = false;
  if (!reply.code) {
    if (contractIsOutputOnly(contract, mission) && reply.output && typeof reply.output === "object") {
      await appendStep(sr, {
        mission_id: mission.id,
        owner_email: mission.owner_email,
        kind: "edit",
        title: "Delivered contract answers (output-only)",
        detail: JSON.stringify(reply.output).slice(0, 4000),
        payload: {
          output: reply.output,
          executor: EXECUTOR,
          attempt: (mission.attempts ?? 0) + 1,
          output_only: true,
        },
      }, identity);
      outputOnlyDelivered = true;
    } else {
      // A delivery failure, named as one. Scoring it as bad work would send the
      // worker to repair a bug that does not exist and burn a repair round doing it.
      await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse", title: "No work was delivered", detail: reply.reason }, identity);
      await sr.entities.Mission.update(mission.id, { status: "running", attempts: (mission.attempts ?? 0) + 1 });
      return { mission: mission.id, no_work: reply.reason };
    }
  }

  if (!outputOnlyDelivered) {
    const code = reply.code;
    await appendStep(sr, {
      mission_id: mission.id,
      owner_email: mission.owner_email,
      kind: "edit",
      title: `Wrote ${code.split("\n").length} lines toward the contract`,
      detail: code,
      payload: { code, output: reply.output, executor: EXECUTOR, attempt: (mission.attempts ?? 0) + 1 },
    }, identity);

    // The gate sits here: after the work is recorded, before it is judged.
    //
    // Blocking earlier discarded whatever the worker had written in the same
    // reply — it had done the work and the record simply lost it, which is the
    // one thing a ledger may not do. Blocking later would mean acting on a
    // verdict for work whose premise you have not yet approved.
    if (reply.approval) {
      const raised = await raiseApproval(sr, mission, reply.approval, identity);
      if (raised.blocked) return { mission: mission.id, waiting: "approval", question: reply.approval };
      // The Twin answered it. Keep going — not interrupting is the entire point,
      // so this path must not stop to tell you about it either.
    }

    if (mission.repo && mission.path) {
      const branch = mission.branch ?? `sessiontwin/${String(mission.id).replace(/[^a-zA-Z0-9]/g, "")}`;
      const res = await sr.functions.invoke("repo", internalArgs({
        action: "propose",
        repo: mission.repo,
        path: mission.path,
        content: code,
        branch,
        title: `sessiontwin: ${String(mission.title ?? mission.goal).slice(0, 60)}`,
        body: `Opened by [sessiontwin](https://sessiontwin.ai) for mission \`${mission.id}\`.\n\nThe contract for this mission was frozen before any work began, and this pull request is judged by this repository's own tests — not by the agent that wrote it.`,
      }));
      const p = res?.data ?? res;

      if (p?.ok === false && p?.unchanged) {
        // The worker returned the file it was given on a branch that still matches
        // main. No commit, no CI run, and a pull request nothing would check.
        await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse", title: "The worker changed nothing", detail: p.error }, identity);
        await sr.entities.Mission.update(mission.id, { status: "running", attempts: (mission.attempts ?? 0) + 1 });
        return { mission: mission.id, no_work: "unchanged" };
      }
      if (p?.error && p?.ok !== true) {
        await appendStep(sr, { mission_id: mission.id, owner_email: mission.owner_email, kind: "refuse", title: "Could not open the pull request", detail: p.error }, identity);
        await sr.entities.Mission.update(mission.id, { status: "running", attempts: (mission.attempts ?? 0) + 1 });
        return { mission: mission.id, error: p.error };
      }

      await sr.entities.Mission.update(mission.id, { branch, pr_number: p.pr_number, pr_url: p.pr_url, head_sha: p.head_sha });
      await appendStep(sr, {
        mission_id: mission.id, owner_email: mission.owner_email, kind: "command",
        title: p.reused
          ? `Reusing pull request #${p.pr_number}`
          : (p.created ? `Opened pull request #${p.pr_number}` : `Pushed to pull request #${p.pr_number}`),
        detail: `${p.pr_url}\n\nThe repository's own tests decide from here. Nothing in this runtime can influence them.`,
        payload: { pr_url: p.pr_url, pr_number: p.pr_number, head_sha: p.head_sha },
      }, identity);
      mission = { ...mission, branch, pr_number: p.pr_number, pr_url: p.pr_url, head_sha: p.head_sha };
    }
  }

  await sr.entities.Mission.update(mission.id, { status: "verifying", cursor: (mission.cursor ?? 0) + 1 });

  // Handed to a different function. This process does not get an opinion.
  // `body()` unwraps the SDK's { data } envelope — reading the wrong level here
  // returns undefined rather than throwing, so a mission that fully passed would
  // simply never complete.
  const verdict = body(await sr.functions.invoke("verify", internalArgs({ mission_id: mission.id })));

  if (verdict?.refused) {
    // The verifier terminally refused. Do not resurrect the mission — that would
    // overwrite a considered refusal with another lap of the same loop.
    return { mission: mission.id, refused: verdict.reason };
  }

  if (verdict?.pending) {
    // The tests have not finished. Leave the mission in `verifying`; the
    // scheduler selects that status, so the next tick reads the result rather
    // than asking the worker to fix something nothing has judged.
    return { mission: mission.id, waiting: "ci" };
  }

  if (verdict?.passed) {
    await sr.entities.Mission.update(mission.id, {
      status: "completed",
      closed_at: new Date().toISOString(),
      summary: summarise(mission, steps.length + 2, true),
    });
    return { mission: mission.id, completed: true };
  }

  await sr.entities.Mission.update(mission.id, { status: "running", attempts: (mission.attempts ?? 0) + 1 });
  return { mission: mission.id, repairing: true, failed: verdict?.results?.filter((r) => !r.passed).length ?? null };

  } finally {
    // Only the holder may clear — a long tick past LEASE_MS must not wipe a
    // newer claim and open the door to overlapping Steps.
    const fresh = await sr.entities.Mission.get(mission.id).catch(() => null);
    if (fresh?.lease_holder === leaseHolder) {
      await sr.entities.Mission.update(mission.id, { leased_at: null, lease_holder: null }).catch(() => {});
    }
  }
}

/**
 * Ask the Twin first. Only interrupt if it has no answer it has earned.
 *
 * This ordering is the product. A runtime that raises every question and learns
 * afterwards is an approval queue; the difference is that this one consults
 * what it already knows *before* deciding whether you get woken up.
 */
async function raiseApproval(sr, mission, question, identity) {
  const history = await loadWorkspaceApprovalHistory(sr, mission);
  const known = precedent(question, history);

  const approval = await sr.entities.Approval.create({
    mission_id: mission.id,
    workspace_id: mission.workspace_id || null,
    owner_email: mission.owner_email,
    workspace_member_emails: mission.workspace_member_emails ?? null,
    acl_epoch: mission.acl_epoch != null ? Number(mission.acl_epoch) : null,
    question,
    options: ["approve", "deny"],
    risk: "medium",
    pattern: known.pattern,
    answered: known.confident,
    ...(known.confident
      ? {
          answer: known.answer,
          answered_by: "twin",
          answered_at: new Date().toISOString(),
          twin_confidence: { agreed: known.agreed, opposed: known.opposed, examples: known.examples, reason: known.reason },
        }
      : {}),
  });

  if (known.confident) {
    // Visible and reversible, never silent. An automatic decision you cannot
    // see afterwards is indistinguishable from the system doing whatever it
    // liked, which is the failure mode that makes people stop trusting it.
    await appendStep(sr, {
      mission_id: mission.id,
      owner_email: mission.owner_email,
      kind: "approval",
      title: `Twin answered for you: ${known.answer}`,
      detail: `${question}\n\n${known.reason}\n\nLearned from:\n${known.examples.map((e) => `• ${e}`).join("\n")}`,
      payload: { approval_id: approval.id, answer: known.answer, by: "twin", agreed: known.agreed },
    }, identity);
    return { blocked: false, approval };
  }

  await sr.entities.Mission.update(mission.id, { status: "awaiting_approval" });
  return { blocked: true, approval };
}

/**
 * Which kind of step a narrated line is. Only used to pick the glyph the live
 * view shows, so a wrong guess costs a slightly odd icon and nothing else —
 * which is exactly why it is a lookup here rather than another thing the worker
 * is asked to get right.
 */
function kindOf(line) {
  const l = line.toLowerCase();
  if (/^(read|opened|looked|inspect)/.test(l)) return "read";
  if (/^(wrote|edit|rewr|updat|chang|fix)/.test(l)) return "edit";
  if (/^(ran|run|test)/.test(l)) return "test";
  if (/^(commit|deploy|delete|migrat|install)/.test(l)) return "command";
  if (/^(plan|first|next|then)/.test(l)) return "plan";
  return "think";
}

async function conversationFor(sr, mission) {
  // The id is stored on the mission rather than searched for. `listConversations`
  // takes its filter nested under `q`, and passing the wrong shape does not
  // error — it returns everything, the lookup misses, and the worker gets a
  // brand-new empty conversation on every repair round. It would then "fix" a
  // rejection it has no memory of ever causing, forever.
  if (mission.conversation_id) {
    const found = await sr.agents.getConversation(mission.conversation_id).catch(() => null);
    if (found) return found;
  }
  const convo = await sr.agents.createConversation({
    agent_name: "worker",
    metadata: { mission_id: mission.id },
  });
  await sr.entities.Mission.update(mission.id, { conversation_id: convo.id });
  return convo;
}

function summarise(mission, steps, passed) {
  return passed
    ? `Mission completed. ${steps} steps, ${(mission.attempts ?? 0) + 1} attempt${mission.attempts ? "s" : ""}, verified by a process that did not write the code.`
    : `Mission stopped without meeting its contract after ${steps} steps.`;
}
