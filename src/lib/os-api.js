import { invoke } from "./api.js";

/**
 * TWO ACTIONS THIS APP SENDS THAT THE SUPABASE CONTROL PLANE DOES NOT SERVE.
 *
 * Both exist on the Base44 plane (`base44/functions/workspace/entry.js`) and
 * neither can be ported without inventing the thing it reports on, so the
 * honest move is to refuse at the door rather than let the founder press a
 * button and collect `unknown action: …` from a 400:
 *
 *   · `export_evidence` assembles `sessiontwin.evidence.v1` — ECDSA signatures
 *     under named public keys, a Merkle root over the exported leaves, and
 *     inclusion against witnessed checkpoints. The Supabase schema has
 *     `mission_steps`, and no identities, no checkpoints, no signatures. A
 *     bundle emitted from it would carry the format's claims over material
 *     that cannot support them — the exact "beautiful lie" the format's own
 *     `does_not_prove` list exists to prevent (§21, §38).
 *
 *   · `set_founder_priorities` writes `workspaces.founder_priorities`, which
 *     `base44/shared/os-brief.js` reads into the Brief's `priorities_used`.
 *     On this plane the column does not exist and `_shared/os-brief-edge.ts`
 *     reads nothing of the kind, so saving would rank nothing. A control that
 *     stores a preference no code consults is a screen pretending to steer the
 *     company (§14).
 *
 * The refusal shape matches what an edge handler returns — `{ error }` — so
 * every caller's existing error path renders it, and each sentence names the
 * way out rather than stopping at "no".
 */
export const NOT_ON_SUPABASE_PLANE = Object.freeze({
  export_evidence:
    "Evidence export is not on this control plane. The signed ledger the bundle recomputes"
    + " — identities, checkpoints, Merkle root — does not exist here, so there is nothing a"
    + " stranger could check. Open a mission to read its steps and verdict instead.",
  set_founder_priorities:
    "Company priorities are not stored on this control plane. Nothing here reads them, so"
    + " saving would change this screen and not the work. State direction as an Objective —"
    + " that is the field the tick actually plans from.",
});

/**
 * `{ error, blocked }` when this plane cannot serve `action`, otherwise null.
 * Unknown platform (Base44, dev harness, tests) is NOT refused — only the plane
 * that is known to lack the handler.
 */
export function planeRefusal(client, action) {
  const platform = String(client?.platform || "").toLowerCase();
  if (platform !== "supabase") return null;
  const why = NOT_ON_SUPABASE_PLANE[action];
  if (!why) return null;
  return {
    error: why,
    blocked: { missing: action, plane: "supabase", why: "handler_not_on_plane" },
  };
}

/**
 * Founder download of sessiontwin.evidence.v1 for this workspace.
 * The bundle is checkable by a stranger; it does not prove isolation LIVE,
 * enterprise security, or tamper-proof storage.
 */
export async function fetchEvidenceExport(client, workspaceId, { mission_id } = {}) {
  const refusal = planeRefusal(client, "export_evidence");
  if (refusal) return refusal;
  return invoke(client, "workspace", {
    action: "export_evidence",
    workspace_id: workspaceId,
    ...(mission_id ? { mission_id } : {}),
  });
}

/**
 * THE COMPANY IN ONE READ (Company OS stage 3).
 *
 * `company_state` answers with the verbatim body of `action:"os"` plus a
 * `company` object (supabase/functions/_shared/company-state.ts), so the
 * screens that read the `os` body today read the same fields from it, and the
 * Brief can take the machines' health from the same answer.
 *
 * A plane that does not serve the action yet — the deployed plane before this
 * release, the Base44 plane, the local dev client — says so in one of three
 * exact sentences, and ONLY those mean "ask the old way". A 403, a 500, a
 * timeout or a network failure is an answer about the company, not about the
 * action, and it is rethrown exactly as the `os` read would have thrown it: a
 * refused read retried under another name would turn a refusal into a screen.
 */
export const COMPANY_STATE_ACTION = "company_state";

/** The sentences each plane uses for an action it has no handler for. */
const UNKNOWN_COMPANY_STATE = Object.freeze([
  /* supabase/functions/workspace/index.ts — `unknown action: ${action}`, 400 */
  `unknown action: ${COMPANY_STATE_ACTION}`,
  /* base44/functions/workspace/entry.js — `{ error: "unknown action" }`, 400 */
  "unknown action",
  /* src/lib/dev-client.js invokeWorkspace — thrown, no status */
  `dev preview: unsupported workspace action "${COMPANY_STATE_ACTION}"`,
]);

function planeLacksCompanyState(err) {
  const status = err?.cause?.response?.status ?? err?.response?.status;
  if (status != null && Number(status) !== 400) return false;
  const said = err?.data && typeof err.data === "object" && typeof err.data.error === "string"
    ? err.data.error
    : err?.message;
  return typeof said === "string" && UNKNOWN_COMPANY_STATE.includes(said.trim());
}

export async function fetchOSSnapshot(client, workspaceId, windowHours = 24) {
  try {
    return await invoke(client, "workspace", {
      action: "company_state",
      workspace_id: workspaceId,
      window_hours: windowHours,
    });
  } catch (err) {
    if (!planeLacksCompanyState(err)) throw err;
  }
  return invoke(client, "workspace", {
    action: "os",
    workspace_id: workspaceId,
    window_hours: windowHours,
  });
}

export async function fetchBrief(client, workspaceId, windowHours = 24) {
  const res = await invoke(client, "workspace", {
    action: "brief",
    workspace_id: workspaceId,
    window_hours: windowHours,
  });
  return res?.brief ?? null;
}

export async function fetchFounderQuery(client, workspaceId, query, windowHours = 24) {
  return invoke(client, "workspace", {
    action: "founder_query",
    workspace_id: workspaceId,
    query,
    window_hours: windowHours,
  });
}

/*
 * A chat mission may carry its own definition of done.
 *
 * `founder_instruct` on the Edge has gated and stored `done_when` since
 * 2026-08-17, but this function never sent the field — so a chat mission was
 * verified against whatever `contract.json` is committed in the repo. MEASURED
 * live: an employee did exactly what the founder asked and could never pass
 * verification for it, because the repo's contract named an unrelated outcome.
 *
 * `doneWhen` is forwarded verbatim; it is NOT executed here and NOT interpreted.
 * The handler runs `doneWhenGate` on it and either accepts a verifier NAME or
 * returns a 400 whose `accepted` array is the exact set a linked machine knows
 * (G-4: a string off the network is never run — the wire only chooses among
 * verifiers the machine already owns). Parsing "Done when: …" out of them
 * sentence, and showing that accepted set when it names none, is the caller's
 * job — this seam only makes the field reachable. Omitted entirely when empty,
 * so an instruction with no "done when" is byte-for-byte the request it always
 * was, and the machine falls back to its own default.
 */
export async function fetchFounderInstruct(
  client,
  workspaceId,
  instruction,
  windowHours = 24,
  agentId = null,
  doneWhen = null,
) {
  const dw = typeof doneWhen === "string" ? doneWhen.trim() : "";
  return invoke(client, "workspace", {
    action: "founder_instruct",
    workspace_id: workspaceId,
    instruction,
    window_hours: windowHours,
    ...(agentId ? { agent_id: agentId } : {}),
    ...(dw ? { done_when: dw } : {}),
  });
}

export async function fetchEmployeeChat(client, workspaceId, agentId, limit = 80) {
  return invoke(client, "workspace", {
    action: "employee_chat_list",
    workspace_id: workspaceId,
    agent_id: agentId,
    limit,
  });
}

export async function appendEmployeeChatMessage(client, workspaceId, {
  agentId,
  text,
  cite,
}) {
  return invoke(client, "workspace", {
    action: "employee_chat_append",
    workspace_id: workspaceId,
    agent_id: agentId,
    role: "founder",
    text,
    ...(cite != null ? { cite } : {}),
  });
}

export async function appendEmployeeChatEffect(client, workspaceId, {
  agentId,
  text,
  cite,
  effect,
  role = "employee",
}) {
  return invoke(client, "workspace", {
    action: "employee_chat_effect",
    workspace_id: workspaceId,
    agent_id: agentId,
    text,
    role,
    ...(cite != null ? { cite } : {}),
    ...(effect != null ? { effect } : {}),
  });
}

export async function approveDecision(client, approvalId, answer = "approve") {
  return invoke(client, "answer", { approval_id: approvalId, answer });
}

export async function fetchMissionDetail(client, workspaceId, missionId) {
  return invoke(client, "workspace", {
    action: "mission_detail",
    workspace_id: workspaceId,
    mission_id: missionId,
  });
}

/** Intentionally hire an AI employee into a department. */
/* ── Social calendar (docs/SOCIAL-SUPER-AGENT.md §5) ─────────────────────── *
 *
 * Three verbs, and there will not be a fourth called approve: the time IS the
 * approval (§4).
 */

/**
 * Connected accounts, and every network this deployment can offer.
 *
 * Returns a row per connectable network whether or not one is connected, so
 * the four buttons can be honest about which are Blocked rather than showing
 * only what already exists (§5.3).
 */
export async function listSocialAccounts(client, workspaceId) {
  return invoke(client, "workspace", {
    action: "social_accounts",
    workspace_id: workspaceId,
  });
}

/**
 * Connect with a publisher key. §6 — the founder links their pages with the
 * publisher; this product holds one key and asks what it can reach. Rows are
 * written only for networks the publisher actually reports.
 */
export async function connectSocialKey(client, workspaceId, apiKey) {
  return invoke(client, "workspace", {
    action: "social_connect_key",
    workspace_id: workspaceId,
    api_key: apiKey,
  });
}

/** Drop the credential for one network. The row stays, so the history does. */
export async function disconnectSocialNetwork(client, workspaceId, network) {
  return invoke(client, "workspace", {
    action: "social_disconnect",
    workspace_id: workspaceId,
    network,
  });
}

/** The founder's fixed hours. */
export async function listSocialSlots(client, workspaceId) {
  return invoke(client, "workspace", { action: "social_slots", workspace_id: workspaceId });
}

export async function createSocialSlot(client, workspaceId, slot) {
  return invoke(client, "workspace", {
    action: "social_slot_create",
    workspace_id: workspaceId,
    ...slot,
  });
}

export async function retireSocialSlot(client, workspaceId, slotId) {
  return invoke(client, "workspace", {
    action: "social_slot_retire",
    workspace_id: workspaceId,
    slot_id: slotId,
  });
}

/**
 * Upload one photo or video.
 *
 * Two round trips on purpose: the bytes go straight to Storage through a signed
 * URL (a 200 MB video must not pass through an edge function), and the second
 * call is where the server LOOKS for the object before calling it ready. A
 * cancelled upload therefore fails here rather than at the post's own hour.
 */
export async function uploadSocialMedia(client, workspaceId, file) {
  const opened = await invoke(client, "workspace", {
    action: "social_media_upload_url",
    workspace_id: workspaceId,
    mime_type: file.type,
    byte_size: file.size,
  });
  if (opened?.error) return opened;
  const put = await fetch(opened.upload.url, {
    method: "PUT",
    headers: { "Content-Type": file.type },
    body: file,
  });
  if (!put.ok) {
    return { error: `The upload did not go through (${put.status}). Nothing was attached.` };
  }
  return invoke(client, "workspace", {
    action: "social_media_confirm",
    workspace_id: workspaceId,
    media_id: opened.media.id,
  });
}

/** Every post in this workspace, oldest scheduled first. */
export async function listSocialPosts(client, workspaceId) {
  return invoke(client, "workspace", {
    action: "social_post_list",
    workspace_id: workspaceId,
  });
}

/** What + when + networks. Persisted immediately; nothing publishes here. */
export async function createSocialPost(client, workspaceId, post) {
  return invoke(client, "workspace", {
    action: "social_post_create",
    workspace_id: workspaceId,
    ...post,
  });
}

/** Drag-to-reschedule. A new time is a new approval, not a request for one. */
export async function rescheduleSocialPost(client, workspaceId, postId, scheduledAt) {
  return invoke(client, "workspace", {
    action: "social_post_reschedule",
    workspace_id: workspaceId,
    post_id: postId,
    scheduled_at: scheduledAt,
  });
}

/**
 * Hire, carrying the department's role template so the employee arrives with
 * its standard of work and its skills.
 *
 * THE WIRE THAT WAS MISSING. Until 2026-09-05 `hire_agent` granted no skills
 * and nothing in the product ever sent a template, so every department was the
 * same generic employee. Everything past this call was already built: the grant
 * rows reach the claim payload, the payload reaches the worker, and
 * `materializeSkills` writes each skill into the customer's own
 * `.claude/skills/<slug>/`, where their Claude Code reads it before it works.
 *
 * IT SITS HERE, NOT AT A CALL SITE, because there are three of them — the /os
 * hire panel, /formation, and the connect preview — and a template resolved at
 * one door and not the others is the two-doors divergence this codebase was
 * just bitten by. One place, so they cannot disagree.
 *
 * THE IMPORT IS DYNAMIC, AND THAT IS LOAD-BEARING. The catalogue is ~415 KB of
 * instruction text needed at exactly one moment. A static import here puts it
 * in the main chunk and every visitor downloads it to look at a landing page.
 * `test/every-department-template-composes.test.js` guards the static form.
 *
 * A caller may pass its own `template` and it wins; a department with no
 * template in the catalogue hires exactly as before, with no skills, which is
 * the behaviour every hire had until today.
 */
export async function hireAgent(client, workspaceId, hire) {
  let template = hire?.template;
  if (!template && hire?.department_id) {
    try {
      const { templateForDepartment } = await import("./department-templates.js");
      template = templateForDepartment(hire.department_id) || undefined;
    } catch {
      /* The catalogue failing to load must not cost the founder the hire. The user
       * gets the employee the user asked for, without its bundle, and the server
       * reports `skills_granted: 0` rather than implying it carries them. */
      template = undefined;
    }
  }
  return invoke(client, "workspace", {
    action: "hire_agent",
    workspace_id: workspaceId,
    ...hire,
    ...(template ? { template } : {}),
  });
}

/**
 * True when a hire_agent call ended without an answer — the request was
 * stopped, so the employee may or may not have been written. `invoke()` wraps
 * the client's error, so the flag is read on it and on its cause. A refusal
 * the plane answered is a known outcome and returns false.
 */
export function hireOutcomeUnknown(err) {
  return Boolean(err?.outcome_unknown || err?.cause?.outcome_unknown);
}

/**
 * Queue work for the linked machine (morning watch claims it).
 * Founder must not type `morning run` after this.
 */
export async function startMachineMission(client, workspaceId, body) {
  return invoke(client, "workspace", {
    action: "start_machine_mission",
    workspace_id: workspaceId,
    ...body,
  });
}

/**
 * A DRAFT PULL REQUEST, ASKED FOR FROM EMPLOYEE CHAT (`missions.draft_pr`).
 *
 * `start_machine_mission` takes `draft_pr: true` and nothing that only looks
 * like it (`_shared/draft-pr.ts`); the claim hands it to the worker, and
 * `morning/lib/draft-pr.js` — after a PASS only — pushes a NEW branch named
 * for the mission to the repository's remote and runs `gh pr create --draft`
 * with the receipt as the body. That is the one thing a verified run
 * otherwise never does: it sends their code somewhere. So the words below say
 * so, before the user ticks and after the user sends, and the after is read off the
 * plane's answer rather than off the box the user ticked.
 */
export const DRAFT_PR_LABEL = "Open a draft pull request when it passes";
export const DRAFT_PR_PUSHES = "pushes a new branch to your repo's remote";
export const DRAFT_PR_EXPLAIN =
  "Only after a PASS: the machine that runs this pushes a new branch named for the mission to the "
  + "repo's remote and opens a draft pull request with the receipt as its body. It needs a remote "
  + "and gh signed in there — if either is missing, the run says which and pushes nothing.";
export const DRAFT_PR_NOT_HERE =
  "A draft pull request only attaches to build work for Claude on a machine — nothing else in this "
  + "chat can open one. Say what to build, or untick it and send this as it is.";

/** The bar the user stated, with their draft-PR answer beside it. Only `true` asks. */
export function withDraftPr(bar, asked) {
  return { ...bar, draftPr: asked === true };
}

/**
 * The line the queued reply carries when the user asked. Read off what the PLANE
 * answered (`draft_pr` on the start_machine_mission reply is the stored row),
 * so a plane that did not keep the request is never reported as having it.
 */
export function draftPrQueuedLine(res) {
  return res?.draft_pr === true
    ? "Draft pull request: asked for — opened only if this passes, by the machine that runs it."
    : "Draft pull request: not recorded with this mission, so none will be opened.";
}

/** Stage 5 — free prose → a proposed typed command. The send stays theirs. */
export async function composeCommand(client, workspaceId, text) {
  return invoke(client, "workspace", {
    action: "compose_command",
    workspace_id: workspaceId,
    text,
  });
}

/**
 * Stage 6 — free prose → the NAME of a ledger question, or null.
 * The answer is composed here on the client from rows we already hold; the
 * lane only says which of them the user asked for.
 */
export async function routeQuestion(client, workspaceId, text) {
  return invoke(client, "workspace", {
    action: "route_question",
    workspace_id: workspaceId,
    text,
  });
}

/** Stage 3/4 — the stored company map for a registered repo, newest first. */
export async function fetchCompanyMap(client, workspaceId, repo) {
  return invoke(client, "workspace", {
    action: "company_map",
    workspace_id: workspaceId,
    repo,
  });
}

/**
 * The repositories a pasted GitHub token can see — the picker's list on the
 * Supabase plane, which has no GitHub sign-in. The token rides in this one
 * request and the handler stores it nowhere (`_shared/github-repos-edge.ts`);
 * callers should drop their copy once this settles. Registers nothing: picking
 * fills owner/name, and `register_repo` is still the only write.
 */
export async function fetchGithubRepos(client, workspaceId, token) {
  return invoke(client, "workspace", {
    action: "github_repos",
    workspace_id: workspaceId,
    token,
  });
}

/**
 * GitHub sign-in for the same picker (A3) — no token pasted. `status` says
 * whether GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET are set on the plane;
 * `start` returns GitHub's authorize URL and a single-use `state`; `finish`
 * posts the `code` and `state` GitHub sent back, under their own session, and
 * gets back repository NAMES — never a token (`_shared/github-oauth-edge.ts`).
 */
export async function fetchGithubOAuthStatus(client, workspaceId) {
  return invoke(client, "workspace", { action: "github_oauth_status", workspace_id: workspaceId });
}

export async function startGithubOAuth(client, workspaceId) {
  return invoke(client, "workspace", { action: "github_oauth_start", workspace_id: workspaceId });
}

export async function finishGithubOAuth(client, workspaceId, { code, state }) {
  return invoke(client, "workspace", {
    action: "github_oauth_callback",
    workspace_id: workspaceId,
    code,
    state,
  });
}

/** Stage 3 — enqueue a deterministic local scan (dedupe: one per repo per day). */
export async function startRepoScan(client, workspaceId, repo) {
  return invoke(client, "workspace", {
    action: "start_repo_scan",
    workspace_id: workspaceId,
    repo,
  });
}

/* ── THE TWIN ──────────────────────────────────────────────────────────────
 *
 * Both of these are READS. Neither folds: a GET that quietly recomputed and
 * stored company state would make the number the user is looking at depend on the
 * fact that the user looked. Folding happens in `advance`, on the clock, and
 * nowhere else.
 */

/** The newest company-level snapshot, or a named reason there is none. */
export async function fetchTwin(client, workspaceId) {
  return invoke(client, "workspace", {
    action: "twin",
    workspace_id: workspaceId,
  });
}

/** What changed across the last N snapshots, newest first. */
export async function fetchTwinDeltas(client, workspaceId, limit = 20) {
  return invoke(client, "workspace", {
    action: "twin_deltas",
    workspace_id: workspaceId,
    limit,
  });
}

/** The standing rules for what a change is allowed to ask them about. */
export async function listDepartmentSubscriptions(client, workspaceId) {
  return invoke(client, "workspace", {
    action: "department_subscriptions",
    workspace_id: workspaceId,
  });
}

export async function createDepartmentSubscription(client, workspaceId, body) {
  return invoke(client, "workspace", {
    action: "department_subscription_create",
    workspace_id: workspaceId,
    ...body,
  });
}

export async function retireDepartmentSubscription(client, workspaceId, subscriptionId) {
  return invoke(client, "workspace", {
    action: "department_subscription_retire",
    workspace_id: workspaceId,
    subscription_id: subscriptionId,
  });
}

/** Stage 2 — a standing instruction. Typed command = declared intent. */
export async function createSchedule(client, workspaceId, body) {
  return invoke(client, "workspace", {
    action: "schedule_create",
    workspace_id: workspaceId,
    ...body,
  });
}

export async function listSchedules(client, workspaceId) {
  return invoke(client, "workspace", {
    action: "schedules",
    workspace_id: workspaceId,
  });
}

export async function retireSchedule(client, workspaceId, scheduleId) {
  return invoke(client, "workspace", {
    action: "schedule_retire",
    workspace_id: workspaceId,
    schedule_id: scheduleId,
  });
}

/**
 * The founder states an outcome — the one thing the user still does (§7).
 *
 * Nothing runs here and the UI must not imply it does: the handler answers
 * `state: "planning"`, and the Super Agent plans, selects an employee and
 * delegates on its next tick. The statement is sent verbatim, in their words.
 */
export async function createObjective(client, workspaceId, { statement, target, horizon, department_id, plan }) {
  /* THEIR STEPS, WHEN THE USER WROTE ANY. `create_objective` has accepted `plan` since
   * it was written — twelve steps maximum, each `done_when` gated to a verifier
   * NAME before a row exists — and this function never sent it, so
   * `planObjective`'s founder branch was unreachable from the product and every
   * objective became one step carrying the whole statement. Omitted entirely
   * when empty, so an objective with no plan is byte-for-byte the request it
   * has always been. */
  const steps = Array.isArray(plan) ? plan.filter((s) => String(s?.goal || "").trim()) : [];
  return invoke(client, "workspace", {
    action: "create_objective",
    workspace_id: workspaceId,
    statement,
    ...(target ? { target } : {}),
    ...(horizon ? { horizon } : {}),
    ...(department_id ? { department_id } : {}),
    ...(steps.length ? { plan: steps } : {}),
  });
}

/** The founder stops an outcome. The counterpart of stating one. */
export async function cancelObjective(client, workspaceId, objectiveId) {
  return invoke(client, "workspace", {
    action: "cancel_objective",
    workspace_id: workspaceId,
    objective_id: objectiveId,
  });
}

/**
 * The founder stops ONE mission. The control `cancel_objective`'s answer points
 * at ("open each one in Mission Control and press Stop"). The plane releases
 * the machine lease and records the stop; it does not kill a tool session on
 * their Mac and never writes a verdict — the response's `note` says both.
 * `reason` is optional and travels only when the user typed one.
 */
export async function cancelMission(client, workspaceId, missionId, reason) {
  const text = String(reason || "").trim();
  return invoke(client, "workspace", {
    action: "cancel_mission",
    workspace_id: workspaceId,
    mission_id: missionId,
    ...(text ? { reason: text } : {}),
  });
}

/**
 * Founder sets what success means on an existing objective (Brain / no_target).
 * Does not start work — next Super Agent tick plans.
 */
export async function clarifyObjective(client, workspaceId, { objective_id, target }) {
  return invoke(client, "workspace", {
    action: "clarify_objective",
    workspace_id: workspaceId,
    objective_id,
    target,
  });
}

/**
 * Persist founder priorities for Daily Brief ranking (workspace-scoped).
 * Refused at the door on the Supabase plane — see NOT_ON_SUPABASE_PLANE. The
 * editor itself is not rendered there either (src/pages/OS.runtime.jsx passes
 * no `onSavePriorities`); this is the second half of the same refusal, so a
 * caller that reaches the function anyway gets a sentence rather than a 400.
 */
export async function setFounderPriorities(client, workspaceId, founder_priorities) {
  const refusal = planeRefusal(client, "set_founder_priorities");
  if (refusal) return refusal;
  return invoke(client, "workspace", {
    action: "set_founder_priorities",
    workspace_id: workspaceId,
    founder_priorities,
  });
}

/**
 * The founder writes a rule the company reads before it starts work.
 *
 * Only ever a constraint — `shared/policy.js` has no verdict that says
 * "proceed without asking", deliberately.
 */
export async function createPolicy(client, workspaceId, { kind, params, note }) {
  return invoke(client, "workspace", {
    action: "create_policy",
    workspace_id: workspaceId,
    kind,
    params: params || {},
    ...(note ? { note } : {}),
  });
}

/** Stop enforcing one. Retired, never deleted — the date it stopped is a fact. */
export async function retirePolicy(client, workspaceId, policyId) {
  return invoke(client, "workspace", {
    action: "retire_policy",
    workspace_id: workspaceId,
    policy_id: policyId,
  });
}

/**
 * A person says the customer was answered, so the case gets an ending.
 *
 * `close_case` has been complete, tenancy-checked and authorized on the server
 * since it was written, and had ZERO callers in `src/` — the server could close
 * a case and the product could not, so a case had no ending a founder could
 * reach. This is that missing wire and nothing more: it invents no field the
 * handler does not already accept.
 *
 * It sends no email. The handler answers `sent: false` and a `hint` saying so
 * in its own words, and callers surface THAT rather than composing a cheerier
 * sentence beside it — the same reason `createObjective` repeats the handler's
 * `next` instead of writing "started".
 *
 * `status` is the handler's own pair: "resolved" (default) or "closed".
 */
export async function closeCase(client, workspaceId, { case_id, note, status } = {}) {
  return invoke(client, "workspace", {
    action: "close_case",
    workspace_id: workspaceId,
    case_id,
    ...(note ? { note } : {}),
    ...(status ? { status } : {}),
  });
}

/**
 * A person reading one body says yes to it. Does not send.
 *
 * The token commits to a SHA-256 of the exact text. Editing the reply afterwards
 * voids it. Approving and sending are two round trips on purpose — a single call
 * that did both would make the caller the approver.
 */
export async function approveCaseReply(client, workspaceId, { case_id, body } = {}) {
  return invoke(client, "workspace", {
    action: "approve_case_reply",
    workspace_id: workspaceId,
    case_id,
    body,
  });
}

/**
 * Send a reply that was already approved, and record that it sent.
 *
 * `approval` is the token from `approveCaseReply`. Without it the handler
 * refuses. A retry of the same approval returns `already_sent` rather than
 * mailing a second copy.
 */
export async function sendCaseReply(client, workspaceId, { case_id, body, approval } = {}) {
  return invoke(client, "workspace", {
    action: "send_case_reply",
    workspace_id: workspaceId,
    case_id,
    body,
    approval,
  });
}

/**
 * THE FOUNDER RULES ON ONE PIECE OF EMPLOYEE OUTPUT — AND NOTHING ELSE DOES.
 *
 * `public.founder_rulings` has existed since migration 20260830120000
 * (`a_model_generated_row_cannot_become_a_founder_ruling.sql`) and has never
 * held a row, because no surface in this product could write one. That is not a
 * cosmetic gap: docs/ACCEPTANCE-23.md row 22 ("improve employee") reads
 * NOT MET with the parenthesis *(no ruling has ever been made)*, and the whole
 * corpus §8 of docs/PLAN-EMPLOYEES.md wants to diff non-code work against is
 * downstream of a human pressing one of four buttons.
 *
 * EVERY CONSTANT AND EVERY REFUSAL BELOW WAS READ OFF THE SQL, NOT GUESSED.
 * The migration is the authority and it is quoted by line-shape here so a
 * reader can diff the two without leaving this file:
 *
 *   subject_kind  check (subject_kind in
 *                   ('mission','verdict','learning','skill','document'))
 *   ruling        check (ruling in
 *                   ('accepted','edited','overridden','rejected'))
 *   reason        check (reason is null or char_length(reason) between 12 and 600)
 *   founder_rulings_override_is_a_verdict
 *                 check (ruling <> 'overridden' or subject_kind = 'verdict')
 *   founder_rulings_disagreement_carries_a_reason
 *                 check (ruling not in ('overridden','rejected') or reason is not null)
 *   founder_rulings_one_subject
 *                 'mission' → subject_mission_id not null, EVERY other subject
 *                             column null, mission_id null
 *                 'verdict' → subject_verdict_id not null, same
 *                 'skill'   → subject_skill_id AND subject_skill_version
 *                             not null, every other subject column null;
 *                             mission_id may carry provenance (never sent
 *                             from here — see rulingSubject)
 *   founder_rulings_delta_belongs_to_an_edit
 *                 check (delta is null or ruling = 'edited')
 *
 * THREE COLUMNS THIS MODULE DELIBERATELY NEVER PUTS ON THE WIRE.
 *
 *   `ruled_by`   The migration's own honest-gap paragraph says it: "A handler
 *                that takes `ruled_by` from the verified JWT is correct; one
 *                that takes it from the request body is a forgery surface."
 *                A browser that offers the field invites the handler to read
 *                it. So the field does not exist in this body, and a handler
 *                that wants it has to reach for the session.
 *
 *   `workspace_id` IS sent, and that is not a contradiction. Every other call
 *                this app makes sends it, the Supabase client injects it when
 *                absent (src/lib/supabase-os-client.js:106), and the column
 *                comment is an instruction to the HANDLER — "resolved by the
 *                Edge from the authenticated session, never taken from the
 *                request body". Omitting it here would not make a handler
 *                that trusts the body safe; it would only make this one call
 *                shaped unlike every other. The tenancy check is edge-hand's,
 *                and the trigger backstops it in the database.
 *
 *   `standing`   An allow-list of one, defaulted in the schema. A client that
 *                names it is a client that can get it wrong, and the one word
 *                it could send is the one word the default already writes.
 *
 * AND `delta`, WHICH IS NOT A COLUMN THIS SCREEN CAN HONESTLY FILL. It is
 * digests and counts over the bytes the user shipped versus the bytes the employee
 * produced. A browser looking at a mission page has neither side. The
 * migration says exactly what NULL means there — "a ruling whose difference was
 * not captured", UNKNOWN, and explicitly not "nothing changed" — so the honest
 * move is to send no key at all rather than an invented zero. `edited` is still
 * offered, because "the user changed it before shipping" is a true fact about the
 * work whether or not anything measured the change.
 */

/**
 * The action name this posts to `workspace` with: `action: "founder_ruling"`.
 *
 * NOT a dedicated Edge function — `edge-hand` wired this in as two actions on
 * the existing `workspace` function (`founder_ruling` to write,
 * `founder_rulings` to list), the shape 43 of the other calls in this file
 * already use. `workspace/index.ts` is what proves a human is on the other
 * end: `action === "founder_ruling"` refuses any `auth.mode !== "user_jwt"`
 * before it reads a byte of the body, so a machine credential cannot reach
 * this write regardless of which function name carries the request.
 */
export const FOUNDER_RULING_ACTION = "founder_ruling";
export const FOUNDER_RULINGS_LIST_ACTION = "founder_rulings";

/** `check (ruling in ('accepted','edited','overridden','rejected'))`. */
export const RULING_WORDS = Object.freeze([
  "accepted",
  "edited",
  "overridden",
  "rejected",
]);

/** `check (subject_kind in ('mission','verdict','learning','skill','document'))`. */
export const SUBJECT_KINDS = Object.freeze([
  "mission",
  "verdict",
  "learning",
  "skill",
  "document",
]);

/** `check (reason is null or char_length(reason) between 12 and 600)`. */
export const REASON_MIN = 12;
export const REASON_MAX = 600;

/**
 * The button label for each word, and the sentence under it.
 *
 * The LABEL is an imperative because it is a button; the WORD it writes is the
 * database's, unchanged. They are kept in one place so a reader can see that
 * "Override" writes `overridden` and not some friendlier synonym — a fifth word
 * would be REFUSED by the CHECK, not interpreted, and a UI that invented one
 * would produce a 500 the founder cannot read.
 */
export const RULING_LABELS = Object.freeze({
  accepted: Object.freeze({
    label: "Accept",
    means: "Shipped as the employee produced it.",
  }),
  edited: Object.freeze({
    label: "Edit",
    means: "You changed it before shipping. What changed is not captured from here.",
  }),
  overridden: Object.freeze({
    label: "Override",
    means: "You reversed the machine's verdict. Only a verdict can be overridden.",
  }),
  rejected: Object.freeze({
    label: "Reject",
    means: "Not shipped.",
  }),
});

/**
 * The same three words, said about a SKILL. "Shipped as the employee produced
 * it" describes a mission's output, not an instruction, and a sentence under a
 * button that describes some other subject is a sentence the user cannot act on.
 * The WORD written is unchanged — only what it is explained as.
 */
export const SKILL_RULING_MEANS = Object.freeze({
  accepted: "This version of the skill is right as written.",
  edited:
    "You rewrote this skill's text yourself. What changed is not captured from"
    + " here, and filing this ruling does not change the skill.",
  rejected:
    "This version of the skill is wrong — your employees should not work this way."
    + " Filing this ruling does not retire or rewrite the skill.",
});

/** The two words the schema will not accept without a sentence. */
export const RULINGS_NEEDING_REASON = Object.freeze(["overridden", "rejected"]);

/** @param {string} ruling */
export function reasonRequired(ruling) {
  return RULINGS_NEEDING_REASON.includes(ruling);
}

/**
 * WHAT THIS PAGE IS RULING ON, decided by what the page actually read.
 *
 * The migration draws the line and this function does not redraw it. From the
 * `subject_mission_id` column comment: the mission itself is the subject "when
 * a mission has no verdict row at all, which is how UNVERIFIED is expressed
 * (20260830093000: absence, never a row saying so)". So a readable verdict
 * makes this a ruling on the verdict; no verdict makes it a ruling on the
 * mission; and a verdicts read that FAILED makes it neither.
 *
 * That last branch is the one worth naming. A failed read is not an absent
 * verdict — MissionDetailView keeps those two facts a boolean apart on purpose
 * — and filing a ruling against the mission because we could not see its
 * verdict would attach their decision to the wrong row forever. `founder_rulings`
 * rows are not editable (the guard refuses every UPDATE), so there is no
 * undoing it. Refusing to offer the buttons is the only correct move.
 *
 * A SKILL IS THE THIRD SUBJECT, AND IT IS BUILT ONLY WHOLE.
 *
 * `founder-ruling-edge.ts` (`composeFounderRuling`) takes `subject_kind:
 * "skill"` with `subject_skill_id` — a uuid — and REQUIRES
 * `subject_skill_version`, a whole number of 1 or more: "the version you
 * actually read. Without it this ruling would silently re-point at a later
 * rewrite." So a skill subject is built only when both are present in exactly
 * the shape the edge admits, and otherwise NOTHING is built — not a skill
 * subject with the version left off for the edge to refuse, and never a mission
 * subject instead. `mission_id` provenance is not sent: a skill read off the
 * company's list came from no mission this screen knows, and the column says
 * NULL is UNKNOWN. A caller that passes a skill AND a mission or verdict is
 * confused about what the user is ruling on, and is refused rather than picked from.
 *
 * @param {{ missionId?: string|null, verdictId?: string|null, verdictReadable?: boolean,
 *           skillId?: string|null, skillVersion?: number|null }} args
 * @returns {{ subject_kind: string, subject_verdict_id?: string, subject_mission_id?: string,
 *             subject_skill_id?: string, subject_skill_version?: number }|null}
 */
export function rulingSubject({
  missionId,
  verdictId,
  verdictReadable = true,
  skillId,
  skillVersion,
} = {}) {
  if (skillId !== undefined && skillId !== null) {
    return skillRulingSubject({ skillId, skillVersion, missionId, verdictId });
  }
  if (!verdictReadable) return null;
  const vid = typeof verdictId === "string" ? verdictId.trim() : "";
  if (vid) return { subject_kind: "verdict", subject_verdict_id: vid };
  const mid = typeof missionId === "string" ? missionId.trim() : "";
  if (mid) return { subject_kind: "mission", subject_mission_id: mid };
  return null;
}

/** The edge's `UUID_RE` (`founder-ruling-edge.ts`), applied after the same trim + lowercase. */
const RULING_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function skillRulingSubject({ skillId, skillVersion, missionId, verdictId }) {
  const named = (v) => typeof v === "string" ? v.trim() !== "" : v !== undefined && v !== null;
  if (named(missionId) || named(verdictId)) return null;
  const id = typeof skillId === "string" ? skillId.trim().toLowerCase() : "";
  if (!RULING_UUID_RE.test(id)) return null;
  /* A NUMBER, NOT A STRING THAT LOOKS LIKE ONE. The skills read hands back
   * `version` as an integer (`publicSkillRow`), and omits it when the row's
   * version is not tracked; anything else reaching here did not come from that
   * read, so it is not the version the user read. */
  if (typeof skillVersion !== "number" || !Number.isInteger(skillVersion) || skillVersion < 1) {
    return null;
  }
  return { subject_kind: "skill", subject_skill_id: id, subject_skill_version: skillVersion };
}

/**
 * `founder_rulings_override_is_a_verdict`, asked before the button is drawn.
 *
 * "'overridden' means the user reversed a machine's judgement, and the only rows
 * that carry a machine's judgement are verdicts." A mission with no verdict has
 * no judgement to reverse, so the button is not offered — and the vocabulary
 * already covers what the user means: rejecting the work is `rejected`.
 */
export function overrideAvailable(subject) {
  return subject?.subject_kind === "verdict";
}

/** The words that may be offered for a given subject, in schema order. */
export function rulingWordsFor(subject) {
  if (!subject) return [];
  return RULING_WORDS.filter((w) => w !== "overridden" || overrideAvailable(subject));
}

/**
 * WHY THE CHECKS ARE RESTATED IN THE BROWSER, WHEN THE DATABASE ALREADY HAS THEM.
 *
 * Not to be the guard — the database is the guard, and this function could be
 * deleted without weakening a single constraint. It is so the founder gets a
 * sentence naming what is missing instead of a 500 carrying a constraint name.
 * A refusal the user cannot act on is a dead end.
 *
 * @returns {string|null} what is wrong, in words, or null if the row is fileable
 */
export function rulingProblem({ subject, ruling, reason } = {}) {
  if (!subject) {
    return "There is nothing here to rule on yet — this page has not read a"
      + " mission, a verdict or a skill version it could cite.";
  }
  if (!RULING_WORDS.includes(ruling)) {
    return "Choose Accept, Edit, Override or Reject. Those four words are the"
      + " whole vocabulary; anything else is refused rather than interpreted.";
  }
  if (ruling === "overridden" && subject.subject_kind === "skill") {
    return "Override reverses a machine's verdict, and a skill is not a verdict"
      + " — it is an instruction your employees carry. Reject is the word for"
      + " turning this version of the skill down.";
  }
  if (ruling === "overridden" && !overrideAvailable(subject)) {
    return "Override reverses a machine's verdict, and this mission has no"
      + " verdict to reverse. Reject is the word for turning down the work"
      + " itself.";
  }
  const text = typeof reason === "string" ? reason.trim() : "";
  if (reasonRequired(ruling) && !text) {
    return "Say why. When you and the machine disagree the sentence is the"
      + " whole signal — there is no diff to read, only your reason.";
  }
  if (text && text.length < REASON_MIN) {
    return `That is shorter than the ${REASON_MIN} characters a reason has to`
      + " be. A word is a label, not a reason.";
  }
  if (text.length > REASON_MAX) {
    return `That is longer than the ${REASON_MAX} characters a reason may be.`
      + " Trim it here rather than have it refused on arrival.";
  }
  return null;
}

/**
 * The exact JSON this app puts on the wire, built from the migration's own
 * column names. Keys are omitted rather than sent null: `founder_rulings_one_subject`
 * requires the columns of the other kinds to be NULL, and an omitted key and a
 * null both land as NULL — but an omitted key cannot be mistaken by a handler
 * for a value the founder chose.
 *
 * @returns {object}
 */
export function founderRulingBody({ workspaceId, subject, ruling, reason } = {}) {
  const text = typeof reason === "string" ? reason.trim() : "";
  return {
    action: FOUNDER_RULING_ACTION,
    ...(workspaceId ? { workspace_id: workspaceId } : {}),
    ...subject,
    ruling,
    ...(text ? { reason: text } : {}),
  };
}

/**
 * File the ruling. Resolves to the handler's own payload; throws with the
 * handler's own sentence, which is what the caller renders.
 *
 * `rulingProblem` is checked here as well as at the button, because a caller
 * that skipped it would otherwise send a row the database is certain to refuse.
 */
export async function submitFounderRuling(client, { workspaceId, subject, ruling, reason } = {}) {
  const problem = rulingProblem({ subject, ruling, reason });
  if (problem) return { error: problem };
  try {
    const data = await invoke(
      client,
      "workspace",
      founderRulingBody({ workspaceId, subject, ruling, reason }),
    );
    if (data?.error) return { error: String(data.error) };
    return { ok: true, ruling, data };
  } catch (e) {
    /* The handler's sentence, or the transport's, verbatim. Never a cheerier
     * one composed beside it — the same rule `createObjective` follows when it
     * repeats the handler's `next` instead of writing "started". */
    return { error: e?.message || "The ruling was not recorded, and why is unknown." };
  }
}

/**
 * The company's skills, as the `skills` workspace action returns them — so the
 * founder can read a skill's bytes and rule on the version the user read.
 *
 * THREE ANSWERS, NEVER COLLAPSED. `loaded` carries the list the handler read
 * (and `capped`, its own flag that the page was cut); `failed` carries the
 * handler's or the transport's sentence verbatim. A failed read is never an
 * empty list: "no skills" would be a fact about the company that nobody
 * measured (§38) — and a skill that is not drawn is a skill the user cannot rule on.
 *
 * @returns {Promise<{ status: "loaded", skills: object[], capped: boolean }
 *                 | { status: "failed", error: string }>}
 */
export async function fetchSkills(client, workspaceId) {
  try {
    const data = await invoke(client, "workspace", {
      action: "skills",
      workspace_id: workspaceId,
    });
    if (data?.error) return { status: "failed", error: String(data.error) };
    if (!Array.isArray(data?.skills)) {
      return {
        status: "failed",
        error: "The skills read answered without a list, so which skills exist is unknown.",
      };
    }
    return { status: "loaded", skills: data.skills, capped: data.capped === true };
  } catch (e) {
    return {
      status: "failed",
      error: e?.message || "The skills could not be read, and why is unknown.",
    };
  }
}

/**
 * REWRITING A SKILL — ACCEPTANCE-23 CRITERION 22, LINK L3.
 *
 * A founder ruling on a skill cites the version the user read and changes nothing
 * (`SKILL_RULING_MEANS` says so under every button). L3 asks for the step after
 * it: the skill's version rose. The edge half is `skill_create` in
 * `supabase/functions/workspace/index.ts` — an upsert on (workspace, slug) that
 * bumps `version` when the bytes change and, since `skillBytesUnchanged`,
 * writes NOTHING and answers `unchanged: true` when they do not. This is the
 * browser half: the same action, sent only when there is something to write,
 * and read back so a rise is reported only when the plane reports one.
 *
 * THE CAPS ARE THE EDGE'S, RESTATED. `MAX_SKILL_TITLE_CHARS` /
 * `MAX_SKILL_TRIGGER_CHARS` / `MAX_SKILL_BODY_CHARS` in
 * `supabase/functions/_shared/skills-edge.ts` are the database CHECKs; the
 * browser cannot import a Deno module, so the numbers are repeated here and the
 * test pins them to the edge's own exports. They are counted in CHARACTERS —
 * code points, `char_length`'s unit (`_shared/char-length.ts`) — never in
 * `.length`, which counts an emoji twice.
 */
export const SKILL_REWRITE_ACTION = "skill_create";
export const SKILL_REWRITE_MAX_CHARS = Object.freeze({ title: 120, trigger: 400, body: 8_000 });

const SKILL_REWRITE_FIELDS = Object.freeze([
  ["title", "title"],
  ["trigger", "trigger (when the employee should reach for it)"],
  ["body", "instruction"],
]);

/** Code points, the unit `char_length` counts in. */
function skillChars(text) {
  return Array.from(text).length;
}

/** The edge's `str`: text trimmed, and anything that is not text is empty. */
function skillText(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Why THIS SKILL, as read, cannot be rewritten from here — or null. It looks
 * at the skill only, never at a draft, so the list can decide whether to offer
 * the door at all.
 *
 * @param {object} skill a row as `fetchSkills` returned it
 * @returns {string|null}
 */
export function skillRewriteBlocker(skill) {
  if (!skill || typeof skill !== "object") {
    return "No skill was read, so there is nothing to rewrite.";
  }
  if (!skillText(skill.slug) || !skillText(skill.id)) {
    return "This skill has no name or id on record, so a rewrite could not be sent to it.";
  }
  if (skill.version_tracked !== true || !Number.isInteger(skill.version) || skill.version < 1) {
    return "This skill's version is not on record, so a rewrite could not be shown to raise it.";
  }
  if (skill.status !== "active") {
    const status = skillText(skill.status) || "of unknown status";
    return `This skill is ${status}, not active. Bringing a retired skill back is a different act from rewriting it.`;
  }
  return null;
}

/**
 * Why this draft must not be sent, or null when it can be.
 *
 * The last refusal mirrors the edge's `skillBytesUnchanged`: the same three
 * fields, each trimmed, compared with the skill as read. The edge would write
 * nothing and keep the version, so sending it would only produce an answer
 * that says nothing happened.
 *
 * @param {{ skill: object, draft: { title?: string, trigger?: string, body?: string } }} args
 * @returns {string|null}
 */
export function skillRewriteProblem({ skill, draft } = {}) {
  const blocked = skillRewriteBlocker(skill);
  if (blocked) return blocked;
  const d = draft && typeof draft === "object" ? draft : {};
  for (const [key, label] of SKILL_REWRITE_FIELDS) {
    const text = skillText(d[key]);
    if (!text) {
      return `The ${label} is empty. A skill needs a title, a trigger and an instruction.`;
    }
    const n = skillChars(text);
    const cap = SKILL_REWRITE_MAX_CHARS[key];
    if (n > cap) return `The ${label} is ${n} characters; the limit is ${cap}.`;
  }
  const same = (key) => String(skill[key] ?? "").trim() === skillText(d[key]);
  if (same("title") && same("trigger") && same("body")) {
    return "Nothing changed — the version would not rise.";
  }
  return null;
}

/**
 * Send the rewrite, and report a new version ONLY when the plane reports one.
 *
 * FIVE ANSWERS, NEVER COLLAPSED:
 *   · `refused`    — `skillRewriteProblem` answered; nothing was sent.
 *   · `rewritten`  — `ok`, a tracked version, and that version is above the
 *                    one the user read. `previousVersion` and `version` are the
 *                    read's and the response's, never computed here.
 *   · `unchanged`  — the edge found identical bytes, wrote nothing, and kept
 *                    the version. `next` is its own sentence.
 *                    `version` is the plane's own (from the row the edge
 *                    answered with), or null when it reported none — a read
 *                    that is older than the plane can be at 3 while the plane
 *                    already holds the same bytes at 4.
 *   · `unverified` — no rise is on record, and none may be claimed: either the
 *                    save was accepted with no version above the read (the
 *                    edge's fallback for a plane without the `version` column
 *                    answers ok with no version, and that is NOT a rise), or
 *                    the request was stopped before an answer came
 *                    (`outcomeUnknown: true` — the client's `outcome_unknown`,
 *                    see `hireOutcomeUnknown`): the edge may already have
 *                    written the new version, so this is not a failure either.
 *   · `failed`     — the handler's refusal or the transport's error, verbatim.
 *                    `answered` is true only when the plane itself answered a
 *                    refusal (an error body, or a 4xx); anything else is an
 *                    error whose effect on the plane this function did not see.
 *
 * @returns {Promise<{ status: "refused", error: string }
 *   | { status: "rewritten", previousVersion: number, version: number }
 *   | { status: "unchanged", next: string, version: number|null }
 *   | { status: "unverified", error: string, outcomeUnknown?: true }
 *   | { status: "failed", error: string, answered: boolean }>}
 */
export async function rewriteSkill(client, workspaceId, { skill, draft } = {}) {
  const problem = skillRewriteProblem({ skill, draft });
  if (problem) return { status: "refused", error: problem };
  if (!client || !workspaceId) {
    return { status: "refused", error: "No workspace is open here, so the rewrite was not sent." };
  }
  const previousVersion = skill.version;
  let data;
  try {
    data = await invoke(client, "workspace", {
      action: SKILL_REWRITE_ACTION,
      workspace_id: workspaceId,
      slug: skill.slug,
      title: skillText(draft.title),
      trigger: skillText(draft.trigger),
      body: skillText(draft.body),
    });
  } catch (e) {
    if (hireOutcomeUnknown(e)) {
      return {
        status: "unverified",
        outcomeUnknown: true,
        error: e?.message || "The request was stopped before the plane answered, so whether the rewrite was saved is unknown.",
      };
    }
    const httpStatus = e?.cause?.response?.status ?? e?.response?.status;
    return {
      status: "failed",
      answered: Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus < 500,
      error: e?.message || "The rewrite did not complete, and why is unknown.",
    };
  }
  if (data?.error) return { status: "failed", answered: true, error: String(data.error) };
  if (data?.ok !== true) {
    return {
      status: "unverified",
      error: "The plane answered without saying the save succeeded, so whether this skill changed is unknown.",
    };
  }
  if (data.unchanged === true) {
    const kept = data.skill && typeof data.skill === "object" ? data.skill : null;
    return {
      status: "unchanged",
      next: typeof data.next === "string" && data.next
        ? data.next
        : "Nothing changed, so nothing was written and the version stayed where it was.",
      version: kept?.version_tracked === true && Number.isInteger(kept.version) ? kept.version : null,
    };
  }
  const saved = data.skill && typeof data.skill === "object" ? data.skill : null;
  const version = saved?.version;
  if (saved?.version_tracked !== true || !Number.isInteger(version)) {
    return {
      status: "unverified",
      error: "The save was accepted, but the plane reported no version for this skill, so no rise is on record.",
    };
  }
  if (!(version > previousVersion)) {
    return {
      status: "unverified",
      error: `The save was accepted, but the plane reports version ${version}, not above the version ${previousVersion} you read, so no rise is on record.`,
    };
  }
  return { status: "rewritten", previousVersion, version };
}

/**
 * Confirm a Stripe Checkout session from /billing-success.
 *
 * Stripe fires `checkout.session.completed` at the webhook while it redirects
 * the browser here, and the webhook usually wins: it writes the redemption row
 * and moves the plan. The confirm that follows is then answered 409
 * `session_already_redeemed` — correctly, a session moves a plan once — and the
 * page used to tell a customer who had just paid "Could not confirm yet" over a
 * workspace already on Pro (audit F102). On that one reason the plan is re-read,
 * and only a plan that IS pro is reported as Pro. A redeemed session over any
 * other plan (the cancelled customer's bookmark) stays the refusal it was.
 *
 * @returns {Promise<{ alreadyRedeemed: boolean }>} throws the plane's refusal otherwise
 */
export async function confirmCheckout(client, workspaceId, sessionId) {
  try {
    const res = await invoke(client, "billing", {
      action: "confirm_checkout",
      workspace_id: workspaceId,
      session_id: sessionId,
    });
    if (res?.error) throw Object.assign(new Error(res.error), { data: res });
    return { alreadyRedeemed: false };
  } catch (e) {
    /* The page words its failure from what the plane said
     * (billing-failure-copy.js): the body stays on `e.data`, and the HTTP
     * status — which is all a 402 or 403 carries — is lifted onto `e.status`. */
    if (e && typeof e === "object" && !Number.isInteger(e.status)) {
      const status = e.cause?.response?.status;
      if (Number.isInteger(status)) e.status = status;
    }
    if (e?.data?.reason !== "session_already_redeemed") throw e;
    let billing = null;
    try {
      billing = await invoke(client, "billing", { action: "status", workspace_id: workspaceId });
    } catch {
      throw e;
    }
    if (billing?.plan === "pro") return { alreadyRedeemed: true };
    if (typeof billing?.plan === "string" && billing.plan) e.planAfter = billing.plan;
    throw e;
  }
}

/**
 * Delete the company, and read what the plane actually said (audit F120).
 *
 * `invoke()` throws on every non-2xx and its message keeps `data.error` alone,
 * so a caller reading `res.error` / `res.do` / `res.deleted` saw none of them
 * on a refusal. Worse, the plane answers 500 `{ deleted: true, note }` when
 * the company IS gone and only its deletion record could not be written, and
 * that read as "Supabase workspace failed (500)". The thrown error carries the
 * body as `data`, so this reads the body either way.
 *
 * @returns {Promise<{ deleted: true, note: string|null } | { deleted: false, error: string }>}
 *   `note` is the plane's sentence when something about the deletion needs
 *   reading before sign-out (the record not written, a table not emptied),
 *   and null when it was clean.
 */
export async function deleteCompany(client, workspaceId, confirm) {
  let body;
  try {
    body = await invoke(client, "workspace", {
      action: "delete_workspace",
      workspace_id: workspaceId,
      confirm,
    });
  } catch (e) {
    body = e?.data && typeof e.data === "object" ? e.data : null;
    if (!body) return { deleted: false, error: e?.message || "the company was not deleted, and the plane did not say why" };
  }
  if (body?.deleted === true) {
    const remaining = body.remaining && typeof body.remaining === "object" ? Object.keys(body.remaining) : [];
    const clean = body.ok !== false && remaining.length === 0;
    return { deleted: true, note: clean ? null : (body.note || "Deleted, and the plane did not say everything went.") };
  }
  const removed = body?.files_removed && typeof body.files_removed === "object"
    ? Object.entries(body.files_removed).filter(([, n]) => Number(n) > 0).map(([b, n]) => `${b}: ${n}`)
    : [];
  const error = [
    body?.error || body?.next || "the company was not deleted, and the plane did not say why",
    body?.do ? ` — ${body.do}` : "",
    removed.length ? ` (files removed: ${removed.join(", ")})` : "",
  ].join("");
  return { deleted: false, error };
}

/**
 * Take one address off this company's team. Owner only on both planes; the
 * company's owner is refused by the plane (`last_owner`), and Settings never
 * offers it. Returns the plane's own sentences — `note` on success, `error`
 * (and `do`, when it names a way out) on refusal — never a paraphrase.
 */
export async function removeMember(client, workspaceId, email) {
  let body;
  try {
    body = await invoke(client, "workspace", {
      action: "remove_member",
      workspace_id: workspaceId,
      email,
    });
  } catch (e) {
    body = e?.data && typeof e.data === "object" ? e.data : null;
    if (!body) return { removed: false, error: e?.message || "nobody was removed, and the plane did not say why", do: null };
  }
  if (body?.ok === true) {
    return {
      removed: true,
      note: typeof body.note === "string" && body.note ? body.note : null,
      members: Array.isArray(body.members) ? body.members.map(String) : null,
    };
  }
  return {
    removed: false,
    error: typeof body?.error === "string" && body.error ? body.error : "nobody was removed, and the plane did not say why",
    do: typeof body?.do === "string" && body.do ? body.do : null,
  };
}

/**
 * The owner's private read of their workers: last heartbeat, live count,
 * credential expiry (`supabase/functions/_shared/worker-pulse.ts`). Supabase
 * only — Base44 has no such handler, so it is not called there. A refusal
 * comes back as `{ ok: false, error }` with the plane's sentence verbatim.
 */
export async function fetchWorkerPulse(client, workspaceId) {
  try {
    return await invoke(client, "workspace", { action: "worker_pulse", workspace_id: workspaceId });
  } catch (e) {
    const body = e?.data && typeof e.data === "object" ? e.data : null;
    return {
      ok: false,
      error: typeof body?.error === "string" && body.error ? body.error : (e?.message || "the worker pulse was not read, and the plane did not say why"),
      reason: typeof body?.reason === "string" ? body.reason : null,
    };
  }
}

/* ── LETTING AN EMPLOYEE GO, BRINGING THEM BACK, AND FORGETTING A MACHINE ──
 *
 * The plane has had `retire_agent`, `restore_agent` and `archive_environment`
 * since 2026-09-28 — owner-only, workspace-scoped, soft (nothing is deleted)
 * — and this app called none of them. A free-plan founder who hired the wrong
 * employee met "Free plan: 1 employee" and had one way out: pay.
 *
 * Each door answers in the plane's own words: `note` on success (including
 * the "already retired" / "already archived" answers, which are ok and wrote
 * nothing), and `error` + `reason` on a refusal — the 402 free-plan sentence
 * on a restore, a 409 for a hire still provisioning, the owner gate's 403.
 * Never a paraphrase, and never a throw the caller has to remember to catch. */

function planeRefusalBody(e, fallback) {
  const body = e?.data && typeof e.data === "object" ? e.data : null;
  return {
    ok: false,
    error: typeof body?.error === "string" && body.error
      ? body.error
      : `${fallback} (${e?.message || "no answer"})`,
    reason: typeof body?.reason === "string" ? body.reason : null,
  };
}

function noteOf(body) {
  return typeof body?.note === "string" && body.note ? body.note : null;
}

async function workspaceDoor(client, payload, fallback) {
  try {
    const body = await invoke(client, "workspace", payload);
    if (body?.ok === true) return { ok: true, body };
    return {
      ok: false,
      error: typeof body?.error === "string" && body.error ? body.error : fallback,
      reason: typeof body?.reason === "string" ? body.reason : null,
    };
  } catch (e) {
    return planeRefusalBody(e, fallback);
  }
}

/**
 * Retire one employee (owner only). Soft: the row, its missions, chat and
 * grants stay on the record, and `restoreAgent` brings them back.
 *
 * @returns {Promise<{ ok: true, retired: boolean, note: string|null, agent: object|null }
 *   | { ok: false, error: string, reason: string|null }>}
 */
export async function retireAgent(client, workspaceId, agentId) {
  const r = await workspaceDoor(client, {
    action: "retire_agent",
    workspace_id: workspaceId,
    agent_id: agentId,
  }, "nobody was retired, and the plane did not say why");
  if (!r.ok) return r;
  return { ok: true, retired: r.body.retired === true, note: noteOf(r.body), agent: r.body.agent || null };
}

/**
 * Bring a retired employee back (owner only). Coming back takes a seat, so
 * the free plan's one-employee refusal comes back here in its own words.
 *
 * @returns {Promise<{ ok: true, restored: boolean, note: string|null, agent: object|null }
 *   | { ok: false, error: string, reason: string|null }>}
 */
export async function restoreAgent(client, workspaceId, agentId) {
  const r = await workspaceDoor(client, {
    action: "restore_agent",
    workspace_id: workspaceId,
    agent_id: agentId,
  }, "nobody was brought back, and the plane did not say why");
  if (!r.ok) return r;
  return { ok: true, restored: r.body.restored === true, note: noteOf(r.body), agent: r.body.agent || null };
}

/**
 * Archive one machine (owner only): off every list Setup reads, still on the
 * record; `restore_environment` brings it back.
 *
 * @returns {Promise<{ ok: true, archived: boolean, note: string|null }
 *   | { ok: false, error: string, reason: string|null }>}
 */
export async function archiveEnvironment(client, workspaceId, environmentId) {
  const r = await workspaceDoor(client, {
    action: "archive_environment",
    workspace_id: workspaceId,
    environment_id: environmentId,
  }, "the machine was not archived, and the plane did not say why");
  if (!r.ok) return r;
  return { ok: true, archived: r.body.archived === true, note: noteOf(r.body) };
}

/**
 * Is the signed-in person this company's owner — by the plane's own rule
 * (`owner_email`, case-insensitive)? Three-valued, like
 * `onboarding-setup-read.js`: true, false, or null when nobody knows (no
 * client, the sign-in or the company read failed, or the company named no
 * owner). §38: an Unknown is never answered as "you are not the owner".
 *
 * @returns {Promise<boolean|null>}
 */
export async function fetchViewerIsOwner(client, workspaceId) {
  if (!client || !workspaceId) return null;
  try {
    const me = await client.auth?.me?.();
    const mine = String(me?.email || "").trim().toLowerCase();
    if (!mine) return null;
    const res = await invoke(client, "workspace", { action: "get", workspace_id: workspaceId });
    const owner = String(res?.workspace?.owner_email || "").trim().toLowerCase();
    if (!owner) return null;
    return owner === mine;
  } catch {
    return null;
  }
}
