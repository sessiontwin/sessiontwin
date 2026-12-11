/**
 * Edge IAM helpers — enforce service-token scopes + owner vs member.
 *
 * Intentionally thinner than base44/shared/access.js (no full §3 matrix).
 * S0b reuses requireMachineCredential / requireScope on report.
 *
 * THREE PRINCIPALS, AND WHAT EACH ONE IS (2026-09-17).
 *
 *   · user_jwt      a person at a browser. Owner or member, decided by the
 *                   live workspace row. No scopes — owner/member IS the grant.
 *   · service_token `stsa_…`, minted per purpose with an explicit scope list
 *                   (`service_tokens.scopes`). Fails closed on a scope it does
 *                   not carry. May reach the owner-only actions in
 *                   SERVICE_TOKEN_OWNER_ACTIONS and no others.
 *   · cli_token     `stwin_…`, the ONE workspace-bound machine credential a
 *                   linked Mac carries (`morning link`). It has no scopes
 *                   column and no owner; its powers are the FIXED set below,
 *                   CLI_TOKEN_SCOPES and CLI_TOKEN_OWNER_ACTIONS, derived from
 *                   what `morning` actually sends with it.
 *
 * UNTIL 2026-09-17 THE THIRD ONE WAS THE FOUNDER. `requireOwner` opened with
 * `if (auth.mode === "cli_token") return { ok: true }` above the owner check,
 * and `requireScope` returned ok for it unconditionally — the file called
 * this "legacy full capability", and it was a documented posture rather than
 * a slip. Executed against the real handlers (handler-gate-probe.mjs,
 * 2026-09-17): a `stwin_` token posting `{action:"invite"}` got 200 and added
 * a HUMAN member that `revoke_cli_token` does not remove; the same token got
 * past billing's owner gate to `create_checkout` (501 "Stripe is not
 * configured" — past the gate, stopped only by a missing env var). A worker's
 * machine credential could change who is in the company and what the company
 * pays for. docs/open/DECISIONS-2026-09-06.md #7 decided it: a machine
 * credential does not change WHO is in the company. This file is that
 * decision.
 *
 * The CLI token now goes through the SAME fail-closed path as a service
 * token: `requireOwner` admits it only to the actions named in
 * CLI_TOKEN_OWNER_ACTIONS, and `requireScope` checks the requested scope
 * against CLI_TOKEN_SCOPES — a constant, never a field on the auth object, so
 * a doctored principal cannot carry a scope in. Nothing widened: every
 * capability the worker needs is listed, with the morning call that needs it.
 */
import type { AuthOk } from "./auth.ts";
import { HOSTED_WORKER_PURPOSE } from "./hosted-worker-token.ts";

/** Scopes a service token may carry (subset of Base44 grantableScopes). */
export const KNOWN_SCOPES = Object.freeze([
  "workspace:read",
  "mission:read",
  "mission:enqueue",
  "mission:answer",
  "mission:claim_lease",
  "mission:abort_lease",
  "case:read",
  "case:reply",
  "case:spawn_mission",
  "integration:use",
  /* Changing the plan or moving money. Listed so it is a scope and not a
   * floating string: `requireScope` fails closed for a service token that does
   * not carry it, and billing gates the same actions on owner as well — one
   * scope is not the whole answer for money. */
  "billing:manage",
  /* AN EMPLOYEE MAY FILL AN HOUR THE FOUNDER ALREADY DECLARED.
   *
   * Added 2026-09-06 by founder ruling. `20260822140000_social_slot.sql:6` says
   * "founder still writes every post; the slot only decides which hour" — this
   * scope REVERSES that, deliberately and reversibly, because an employee that
   * cannot put its work on the calendar is an assistant, not an employee.
   *
   * It is narrow on purpose. A token carrying it may create a post ONLY with
   * `use_next_slot`, never with an arbitrary `scheduled_at`: the employee writes
   * WHAT, and the rhythm the founder set decides WHEN. Two consequences follow
   * and both are the point — a founder who has declared no hours cannot be
   * posted for at all, and deleting their slots stops every employee at once
   * without revoking anything.
   *
   * NOT MINTABLE TODAY, AND THAT IS THE HONEST STATUS. Measured 2026-09-06:
   * `auth.ts` only ever SELECTs from `service_tokens`, no edge function inserts
   * one, and the single mint on this plane is `supabase/scripts/cutover-morning.mjs`,
   * which hardcodes `["workspace:read","mission:read","mission:enqueue"]`. So no
   * token carrying this scope can exist yet: the gate is real and correct, and
   * nothing can pass through it.
   *
   * RE-MEASURED 2026-10-12: one edge function now inserts a service token —
   * `workspace` `mint_hosted_worker_token` (Company OS stage 2) — and it takes
   * no scope list: it writes HOSTED_WORKER_SCOPES, the linked Mac's fixed set,
   * which does not carry this scope. So "no edge function inserts one" is no
   * longer true, and "no token carrying `social:fill_slot` can exist yet" still is.
   *
   * That is deliberately recorded here rather than left for someone to discover.
   * A capability that is expressible and unreachable is this repository's most
   * repeated defect — the same shape as the department graders, which exist and
   * which no dispatch path can name. What is missing is a mint that takes a
   * scope list, and it is a founder's decision what may be granted. */
  "social:fill_slot",
] as const);

export type Scope = (typeof KNOWN_SCOPES)[number] | string;

/** Founder mutations members must not perform (Wave 0 owner/member split). */
export const OWNER_ONLY_WORKSPACE_ACTIONS = Object.freeze([
  "hire_agent",
  "create_objective",
  "founder_instruct",
  "employee_chat_append",
  "employee_chat_effect",
  "start_machine_mission",
  // Fanning the machine out into parallel writers on one repo. Owner-only for
  // the same reason `start_machine_mission` is, and deliberately absent from
  // SERVICE_TOKEN_OWNER_ACTIONS below: a machine token enqueues one goal; it
  // does not decide to run two agents at once inside the founder's checkout.
  // Flip that by adding the name there — one line, and a test says so.
  "start_fleet_mission",
  // Scanning a repo enqueues machine work and produces the company map the
  // whole formation flow feeds on — the founder's to start. Deliberately
  // absent from SERVICE_TOKEN_OWNER_ACTIONS: nothing automatic starts a scan
  // yet, and when a refresh schedule does, it will go through schedules_due.
  "start_repo_scan",
  "assign_agent_environment",
  "create_device_pair",
  // Approving a Mac by the code on its screen (RFC 8628 shape). Approval arms
  // the pair that mints the company's one machine credential, so it is the
  // founder's alone, and the handler additionally refuses every non-browser
  // principal: a machine credential connecting another machine is the worker
  // handing out the company (§19). `device_code_lookup` is a READ in this list
  // for the reason `founder_rulings` is: it tells the reader which stranger's
  // Mac is waiting, and each wrong code it is asked about is counted against
  // the approver. Absent from SERVICE_TOKEN_OWNER_ACTIONS and
  // CLI_TOKEN_OWNER_ACTIONS.
  "device_code_lookup",
  "device_code_approve",
  "device_code_deny",
  "advance",
  "register_repo",
  // Retiring a repository changes what the company will route work to — the
  // same class of decision as registering one, so it sits beside `register_repo`
  // and NOT in SERVICE_TOKEN_OWNER_ACTIONS: a machine token enqueues against a
  // repo, it does not decide to stop routing to one. Named here for the reason
  // the whole list exists — `requireOwner` returns ok for any action it has not
  // been told is owner-only, so a `retire_repo` handler without this line would
  // let every member retire a repo. A gate whose subject is not in its own list
  // is no gate. (That exact hole — an action gated under a name absent from this
  // array — shipped once this week.)
  "retire_repo",
  // Listing what a pasted GitHub token can see. It writes nothing, but what it
  // feeds is `register_repo`, and it sends a credential to a third party on the
  // caller's behalf — neither is a member's or a machine's to do. Absent from
  // SERVICE_TOKEN_OWNER_ACTIONS and CLI_TOKEN_OWNER_ACTIONS: a worker has no
  // business using this plane as a GitHub proxy.
  "github_repos",
  // GitHub sign-in for the same picker (A3). Start writes a one-time state
  // bound to them; callback consumes it and signs in to GitHub AS them; status
  // is asked only by the page that offers the other two. Absent from
  // SERVICE_TOKEN_OWNER_ACTIONS and CLI_TOKEN_OWNER_ACTIONS for the reason
  // `github_repos` is, and the handler refuses every non-browser principal.
  "github_oauth_status",
  "github_oauth_start",
  "github_oauth_callback",
  "invite_signup",
  "revoke_signup_invite",
  "list_signup_invites",
  // Adding a person to the company. Same class as `invite_signup` (it grants
  // that too), plus it writes `member_emails` — the array `workspaceForEmail`
  // reads to decide whose company a stranger lands in. Deliberately absent from
  // SERVICE_TOKEN_OWNER_ACTIONS: a machine token enqueues work, it does not
  // decide who is on the payroll.
  "invite",
  // Taking a person OFF the company — `invite`'s other half. It writes
  // `member_emails` (the array that decides whose company a session lands in)
  // and revokes the signup invite this owner granted that address, so it is
  // the same class of decision as `invite`: who is on the payroll. Until
  // 2026-10-07 the handler gated itself under `invite`'s name because this
  // line was missing, and `requireOwner` returns ok for any name it has not
  // been told. The handler also refuses every non-browser principal and
  // re-checks the owner on the live row; this line makes the gate it calls
  // under its OWN name a gate. Absent from SERVICE_TOKEN_OWNER_ACTIONS and
  // CLI_TOKEN_OWNER_ACTIONS: a machine credential does not decide who leaves.
  "remove_member",
  // Cutting the machine credential. Owner-only for the obvious reason, and the
  // handler additionally refuses every non-browser principal: a worker revoking
  // the workspace's own credential would be the worker acting as the Governor
  // (§19). Absent from SERVICE_TOKEN_OWNER_ACTIONS for the same reason.
  "revoke_cli_token",
  // DELETING THE COMPANY. Owner-only for the obvious reason; the handler
  // additionally refuses every non-browser principal and requires the company
  // name typed back (`confirm`). Absent from SERVICE_TOKEN_OWNER_ACTIONS and
  // CLI_TOKEN_OWNER_ACTIONS for the reason `revoke_cli_token` is: a machine
  // credential deleting the company it works for is the worker acting as the
  // Governor (§19), and this one cannot be undone.
  "delete_workspace",
  // DELETING THE ACCOUNT — the person, not only the company. Listed so the gate
  // this handler calls under this exact name is a gate: a member of another
  // founder's company is refused `owner_only`, and a session with no company
  // owns the placeholder `resolveAuth` builds from their own address. The handler
  // refuses every non-browser principal before the gate, as delete_workspace
  // does. Absent from SERVICE_TOKEN_OWNER_ACTIONS and CLI_TOKEN_OWNER_ACTIONS: a
  // machine credential deleting a person is the worker acting as the Governor
  // (§19), and this one cannot be undone either.
  "delete_account",
  //
  // NOT here: "create". This plane serves no `create` handler — a session
  // resolves to its workspace by email, so a second workspace would be
  // unreachable the moment it existed. A name in this list with no handler
  // behind it is a gate on nothing, and supabase/test/iam.test.mjs says so.
  "create_policy",
  "retire_policy",
  // Standing rules for what the company asks them about. A subscription is a
  // rule that a change of one kind should raise a question for one department
  // — it cannot start work, but it CAN put cards in the one queue them
  // attention is spent on, and deciding what is allowed to interrupt them is
  // theirs alone. Both are absent from SERVICE_TOKEN_OWNER_ACTIONS: a machine
  // token enqueues work, it does not decide what the company is allowed to
  // ask about. Named here for the reason the whole list exists — `requireOwner`
  // returns ok for any action it has not been told is owner-only, so a
  // handler without these two lines would let every member wire the company's
  // interrupt rules.
  "department_subscription_create",
  "department_subscription_retire",
  // Registering a phone IS handing the company a way to reach the founder, so
  // it is theirs to grant and theirs to revoke. Deliberately absent from
  // SERVICE_TOKEN_OWNER_ACTIONS below: a machine token enqueues work, it does
  // not decide which devices get woken at 3am.
  //
  // These names exist here because `requireOwner` enforces only the actions it
  // has been TOLD are owner-only — an action name absent from this list returns
  // ok for every member. A gate whose subject is not in its own list is not a
  // gate, so an action added to the surface without a line here fails open.
  "register_push",
  "unregister_push",
  //
  // ELEVEN THAT CALLED THIS GATE UNDER A NAME IT HAD NEVER BEEN TOLD.
  //
  // Each of the handlers below already reads `requireOwnerMutation(auth, action,
  // workspace)` — the line that announces "this is the founder's" — and each
  // action name was absent from this list, so the call returned ok for every
  // member and, because the early return sits above `requireScope` too, for a
  // service token carrying no scope. Exactly the failure the paragraph above
  // predicted, eleven times over. A test now asserts the property rather than
  // these names (an-owner-gate-not-in-its-own-list-is-not-a-gate.test.mjs), so
  // the twelfth handler fails loudly instead of open.
  //
  // Social first, because these are outward-facing and unrecallable: the key is
  // the company's publishing credential, and a scheduled post is published by
  // pg_cron under the company's own accounts with no further human step.
  "social_connect_key",
  "social_disconnect",
  "social_slot_create",
  "social_slot_retire",
  "social_media_upload_url",
  "social_media_confirm",
  "social_post_create",
  "social_post_reschedule",
  // A standing instruction runs an employee every day without the founder at
  // the keyboard — creating or retiring one is the same class of decision as
  // `start_machine_mission`, made recurring. `schedules_due` (the clock's
  // door) is deliberately NOT here: like `social_publish_due` it is gated
  // inline on requireMachineCredential + requireScope("mission:enqueue") —
  // one token, one power.
  "schedule_create",
  "schedule_retire",
  // The model lane's language half drafts a command in the founder's own
  // grammar — drafting in their voice is theirs to invoke. Not in
  // SERVICE_TOKEN_OWNER_ACTIONS: a machine token never asks a model to
  // speak for them.
  "compose_command",
  // The routing half reads the founder's own sentence to an employee and
  // names which ledger question the user asked. Same reason as the line above and
  // the same exclusion from SERVICE_TOKEN_OWNER_ACTIONS: their words go to a
  // model only when the user is the one who typed them, never on a machine's turn.
  "route_question",
  // Stopping the company and redefining what success means are the two halves of
  // the founder's authority over an objective. `create_objective` was already
  // here; cancelling and clarifying one were not.
  "cancel_objective",
  "clarify_objective",
  // Stopping ONE mission — the control `cancel_objective`'s note pointed at
  // and that did not exist until 2026-09-17 (found live 2026-08-26: clearing a
  // zombie mission took a service-role write). Owner-only for the reason
  // `cancel_objective` is, and the handler additionally refuses every
  // non-browser principal: a machine credential stopping the mission it may
  // be running is the worker acting as the Governor (§19). Deliberately absent
  // from SERVICE_TOKEN_OWNER_ACTIONS for the same reason.
  "cancel_mission",
  // Declaring a customer's case answered is a statement to the outside world
  // about work the company did.
  "close_case",
  /* The other four names on `close_case`'s OWN dispatch head
   * (workspace/index.ts:6649-6654). All five share ONE
   * `requireOwnerMutation(auth, action, workspace)` call, and that function
   * opens `if (!isOwnerOnlyAction(action)) return { ok: true }` — so until
   * 2026-09-06 the gate was decorative for four of the five names it appeared
   * to cover, and a member or a zero-scope service token passed straight
   * through it. Three of them send or act on mail in the company's name.
   *
   * Nothing shipped broken: that handler writes nothing today (0 insert /
   * update / upsert / delete in its body — every path returns an `omitted`
   * refusal), which is also why no suite could notice. It was found by the
   * gate enumeration only after that scan learned to read a MULTI-LINE
   * dispatch head; the old per-line matcher attributed the whole five-way
   * head to `close_case` alone and reported full coverage. */
  "sync_gmail_cases",
  "approve_case_reply",
  "send_case_reply",
  "spawn_case_mission",
  // Writing, granting and retiring a SKILL — the instruction every employee
  // carries into every mission. This is the company's method, and changing it
  // changes how every future mission is worked, so it is the founder's in the
  // same way `create_policy` is. Deliberately absent from
  // SERVICE_TOKEN_OWNER_ACTIONS below: a machine token enqueues work; it does
  // not decide what the workers are told to be good at, and a worker that could
  // grant itself a skill is the worker writing its own brief (§19).
  //
  // Read (`skills`) is NOT here and must not be: seeing the company's method is
  // member-wide, the same split `social_slots` and `schedules` already make.
  "skill_create",
  "skill_grant",
  "skill_retire",
  // Creating a whole employee from a role template: `skill_create` × N,
  // `hire_agent`, `skill_grant` × N and `schedule_create` in one call. It is
  // owner-only because every one of those is, and a composition that was not
  // would be the way around all four. Deliberately absent from
  // SERVICE_TOKEN_OWNER_ACTIONS for the same reason `hire_agent` is: a machine
  // token enqueues work; it does not decide who is on the payroll or what the
  // company's method is. Naming it here is not optional — `requireOwner`
  // enforces only the actions it has been TOLD are owner-only, and the handler
  // calls the gate under this exact string.
  "employee_create",
  // Letting an employee go — `hire_agent` run backwards. Owner-only for the
  // reason `hire_agent` is (who is on the payroll is theirs), and deliberately
  // absent from SERVICE_TOKEN_OWNER_ACTIONS and CLI_TOKEN_OWNER_ACTIONS: a
  // machine credential does not decide who is on the payroll in either
  // direction. The handler writes one reversible status flip, never a delete.
  "retire_agent",
  // Bringing a retired employee back — `retire_agent` run backwards, and a
  // seat taken again, so it runs the free-plan cap `hire_agent` runs. Absent
  // from both machine-token lists for the reason `retire_agent` is.
  "restore_agent",
  // Binding the employees hired before `agents.roster_slug` existed to the
  // roster agent each runs as (ROSTER-WIRING.md §7). Which method an employee
  // works by is theirs to confirm — the dry run is a read of who the user employs and
  // the write changes it — so owner-only in both halves, and absent from both
  // machine-token lists: a worker does not re-staff the company.
  "roster_backfill",
  // Archiving a machine off the company's list, and bringing it back. Which
  // machines the company works on is theirs to decide; a worker's credential —
  // quite possibly running ON the machine in question — does not get to hide
  // it. Soft and reversible (`archived_at`), never a delete. Absent from both
  // machine-token lists.
  "archive_environment",
  "restore_environment",
  // RECORDING A JUDGEMENT ON THE COMPANY'S OWN WORK, and READING the record.
  //
  // `founder_rulings` (20260830120000) is the corpus a non-code artifact is
  // later diffed against, and its whole value rests on every row being a human
  // act — the migration spends five enforcements on that one rule. The handler
  // additionally refuses every non-browser principal before this gate is
  // reached, because `ruled_by` must be an `auth.users` id and a machine
  // credential resolves to no such row; this line is the OTHER half, the one
  // that stops an invited teammate filing rulings in the founder's corpus.
  //
  // `founder_rulings` is a READ in a list whose header says "founder mutations",
  // and that is deliberate rather than sloppy: the split `skills` makes (read
  // member-wide, write owner-only) is wrong here. These rows are the founder's
  // accumulated judgement — the migration calls them "the most valuable thing
  // the company owns" and denies both browser roles at the RLS layer — so the
  // read is theirs too. Neither name is in SERVICE_TOKEN_OWNER_ACTIONS: a machine
  // token enqueues work, it does not rule on it, and a worker that could file a
  // ruling on its own output is the worker grading itself (§19).
  "founder_ruling",
  "founder_rulings",
  // WHAT THE COMPANY SPENT ON THE ONE THING IT PAYS A MODEL FOR.
  //
  // `model_lane_usage` returns the per-use token tallies of every LLM call this
  // plane has made. That is company spend, and it is the founder's in the same
  // way `founder_rulings` is a READ in a list of mutations: the split `skills`
  // makes — read member-wide, write owner-only — is wrong for a number an
  // invited teammate has no business reading off the company's bill.
  //
  // Named here because `requireOwner` enforces only the actions it has been
  // TOLD are owner-only, and the handler calls the gate under this exact
  // string. Without this line the call returns ok for every member — the
  // eleven-handler defect above, which the property test only catches for
  // `requireOwnerMutation` sites. This is a `requireOwner` site, so the list is
  // the ONLY thing holding it; see the handoff for the missing property test.
  //
  // Not in SERVICE_TOKEN_OWNER_ACTIONS: a machine token enqueues work, it does
  // not read the company's invoice.
  "model_lane_usage",
  //
  // THE WORKER PULSE — a READ, owner-only by design, for the reason
  // `model_lane_usage` is: it returns the prefixes and expiry dates of the
  // company's machine credentials and when each of its Macs was last seen.
  // The handler says so in its own words ("members cannot read the worker
  // pulse"), refuses every machine principal (the worker does not read its own
  // report card), and checks the owner on the live row. A member's read is not
  // a member-wide read like `skills`: a credential's prefix and expiry are
  // what someone holding a leaked token would want confirmed. Listed so the
  // owner gate the handler calls under this name is not a no-op. Absent from
  // SERVICE_TOKEN_OWNER_ACTIONS and CLI_TOKEN_OWNER_ACTIONS.
  "worker_pulse",
  //
  // `label_company_map` SPENDS. It packs up to 40 caller-supplied area paths
  // into a prompt, calls `callModelLane`, and meters the call against the
  // workspace's own lane — so it costs the company money on every request.
  // It announced an owner gate (`requireOwner(auth, action, workspace)`) under
  // a name this list had never been told, and `requireOwner` opens with
  // `if (!isOwnerOnlyAction(action)) return { ok: true }` — so it returned ok
  // before any owner branch ran. Executed 2026-09-05: a member and a
  // zero-scope service token both got {"ok":true}; `close_case` under the same
  // harness correctly refused both. It slipped through the exact gap the
  // comment above describes, and the property test now covers `requireOwner`
  // sites as well as `requireOwnerMutation` ones, with "must be listed"
  // derived from whether the handler writes or spends.
  //
  // Not in SERVICE_TOKEN_OWNER_ACTIONS, for the same reason compose_command
  // and route_question are excluded: a machine token enqueues work, it does
  // not draft in the founder's name on their lane.
  "label_company_map",
  //
  // The support case doors (Company OS stage 1, _shared/support-cases-edge.ts).
  // `case_intake` opens cases, `case_draft` puts a reply in Needs You,
  // `case_send_approved` sends it to a customer through the connector, and
  // `case_close` writes the case's verdict. Each handler refuses every machine
  // principal before this gate, as delete_workspace does, so a member and any
  // token are refused twice. Absent from SERVICE_TOKEN_OWNER_ACTIONS and
  // CLI_TOKEN_OWNER_ACTIONS: a worker's credential never writes to a customer.
  // `case_list` is a read, open to a member, and a machine principal needs
  // `case:read` for it (scope-gated inline in the handler).
  "case_intake",
  "case_draft",
  "case_send_approved",
  "case_close",
  //
  // The hosted worker's credential (Company OS stage 2,
  // _shared/hosted-worker-token.ts). Minting hands out a machine credential and
  // revoking cuts one, so both are the owner's browser session alone: each
  // handler refuses every machine principal by name before this gate
  // (`browser_owner_required`, as revoke_cli_token does), and a member is
  // refused here. Absent from SERVICE_TOKEN_OWNER_ACTIONS and
  // CLI_TOKEN_OWNER_ACTIONS: a worker's credential does not mint its own
  // successor or cut a sibling's.
  "mint_hosted_worker_token",
  "revoke_hosted_worker_token",
  //
  // NONE of these is in SERVICE_TOKEN_OWNER_ACTIONS, deliberately. A machine
  // token enqueues work; it does not publish under the company's name, stop the
  // founder's objectives, or tell a customer their case is closed.
] as const);

export type OwnerOnlyAction = (typeof OWNER_ONLY_WORKSPACE_ACTIONS)[number];

/** Service tokens may enqueue/advance. They are not the founder. */
export const SERVICE_TOKEN_OWNER_ACTIONS = Object.freeze([
  "start_machine_mission",
  "founder_instruct",
  "advance",
] as const);

/**
 * THE CLI TOKEN'S SCOPES — FIXED, AND DERIVED FROM WHAT `morning` SENDS.
 *
 * `stwin_…` has no scopes column: `resolveAuth` trades it for the workspace
 * row and nothing else. So its scopes cannot be minted narrower or wider per
 * token; they are this constant, and `requireScope` reads THIS constant for
 * `cli_token` mode, never `auth.scopes`. The inventory that produced the list
 * (morning/lib/cloud.js, run.js, watch.js, decision-bridge.js, doctor.js,
 * fleet.js, scan-claim.js, fleet-claim.js — every POST the linked token
 * makes, 2026-09-17):
 *
 *   report   status · pending · claim · start · steps · close · release ·
 *            learnings · skills_carried · scan_result
 *   verify   (cloudVerify)
 *   workspace os · advance (driveManagementTick, when no stsa_ is set) ·
 *            create_approval · list_approvals (decision-bridge)
 *
 * and what each gate on those doors asks for:
 *
 *   mission:enqueue     report `pending`/`start`; workspace `advance` and
 *                       `create_approval` (gated under `start_machine_mission`,
 *                       then `requireScope("mission:enqueue")`)
 *   mission:claim_lease report `claim`/`steps`/`close`/`release`/
 *                       `skills_carried`/`scan_result` — every claim-token
 *                       operation about a lease this worker holds. There is
 *                       no `scan:result` scope and none is added: a scan
 *                       result rides the claim token like a step does, and
 *                       report/index.ts already asks claim_lease for it.
 *   mission:abort_lease report `release` is the abort of a lease in the §3
 *                       vocabulary. report/index.ts asks claim_lease for it
 *                       today; the word is carried so a gate that asks for it
 *                       tomorrow does not strand `cloudRelease`.
 *   mission:answer      verify (verify/index.ts:67) and report `learnings`
 *                       — both AFTER a governed close, about finished work.
 *                       NOT the `answer` handler: morning reads answers
 *                       (list_approvals) and never gives one, so answer/
 *                       index.ts refuses `cli_token` by principal.
 *   workspace:read      `os`, report `status`, `list_approvals`,
 *                       `objectives_to_plan`, `connection_health` — every read
 *                       in MACHINE_READ_SCOPES below. Asked for since
 *                       2026-09-28; until then no gate asked for either read
 *                       scope, and a service token minted with NO scopes read
 *                       the whole company.
 *   mission:read        `mission_detail`.
 *   mission:answer      also `settle_approval` — closing a question the
 *                       worker's own bridge raised is an answer, and it was
 *                       the one write in the four plan/approval doors that
 *                       asked for no scope at all.
 *   mission:enqueue     also `propose_plan` — a proposed decomposition is
 *                       work offered to the queue, the power `advance` and
 *                       `create_approval` already ask for.
 *   mission:enqueue     also workspace `sales_draft_work` (with
 *                       workspace:read) and `sales_draft_submit`
 *                       (morning/lib/sales-draft-tick.js, 2026-10-20) — the
 *                       work is taken in order to store a draft and raise them
 *                       card, the power `create_approval` asks for. Nothing
 *                       either door does sends an email.
 *
 * Deliberately ABSENT, with the morning call that would need it (none):
 *   billing:manage      the token that does the work does not buy the plan
 *   integration:use     `social_publish_due` — the token that runs code does
 *                       not post on the company's LinkedIn
 *   case:*              no worker path touches customer cases
 *
 * A subset of the base44 law's LEGACY_CLI_TOKEN_SCOPES (base44/shared/
 * access.js:124) — a narrowing, never a widening, and
 * a-machine-token-is-not-the-founder.test.mjs asserts that direction.
 */
export const CLI_TOKEN_SCOPES = Object.freeze([
  "workspace:read",
  "mission:read",
  "mission:enqueue",
  "mission:answer",
  "mission:claim_lease",
  "mission:abort_lease",
] as const);

/**
 * THE HOSTED WORKER'S SCOPES ARE THE LINKED MAC'S — THE SAME FROZEN LIST.
 *
 * A hosted worker (`service_tokens.purpose = 'hosted_worker'`, minted by
 * `workspace` `mint_hosted_worker_token`) runs the same `morning` the Mac runs
 * and makes the same calls, so it needs exactly what CLI_TOKEN_SCOPES was
 * derived from and nothing more. It is the same object, not a copy: a scope
 * added to the Mac's set reaches the hosted worker, and nothing can be added
 * to the hosted worker's set alone. Never wider — no billing, no integration,
 * no customer case.
 *
 * Its owner-only reach is the Mac's too (`requireOwner` below reads
 * CLI_TOKEN_OWNER_ACTIONS for it, not SERVICE_TOKEN_OWNER_ACTIONS), so a
 * hosted token cannot `founder_instruct` where a purpose-less `stsa_` token
 * minted by hand still can.
 */
export const HOSTED_WORKER_SCOPES = CLI_TOKEN_SCOPES;

/**
 * SCOPES NO MINT MAY ISSUE YET, AND WHAT MUST BE TRUE FIRST (legal audit
 * 2026-11-13, L-16).
 *
 * `social:fill_slot` lets a machine put an AI-written post into an hour the
 * founder declared, and the publish clock then sends it out under the
 * customer's brand. Today that path has no per-post human review, no
 * SALES_FICTION screen and no AI marking — which contradicts
 * src/lib/department-templates.js (founder-brand: "nothing you write reaches
 * an audience until they send it themselves") and carries
 * fake-review / endorsement exposure (FTC 16 CFR 465) and the loss of the EU AI
 * Act Art. 50(4) human-review position. It is safe only because NOTHING CAN
 * MINT IT (the comment on KNOWN_SCOPES above). This map turns that accident
 * into a rule: a scope named here may not appear in any list a mint issues
 * until its condition is met in code AND the founder removes it from here.
 *
 * Enforced twice:
 *   · at module load, below, over the two fixed lists this file owns
 *     (CLI_TOKEN_SCOPES, HOSTED_WORKER_SCOPES): a planted scope makes every
 *     function that imports iam.ts refuse to start, rather than mint it;
 *   · by supabase/test/social-fill-slot-is-minted-by-no-door.test.mjs over
 *     every OTHER mint path — each `service_tokens` insert in the edge
 *     functions, each migration, and the cutover script — including a mint
 *     that takes a scope list it cannot read, which is how this scope would
 *     really arrive.
 */
export const NOT_MINTABLE_SCOPES: Readonly<Record<string, string>> = Object.freeze({
  "social:fill_slot":
    "social:fill_slot may be minted only once the social publish path requires a per-post human "
    + "approval of the post text (or, if the founder and counsel choose it instead, a content screen "
    + "plus an ai_generated marking on every machine-written post) — legal audit 2026-11-13 L-16. "
    + "Build that, prove it with a test, then remove this entry.",
});

/** Throws, naming the condition, if `scopes` carries a scope no mint may issue yet. */
export function assertMintableScopes(scopes: readonly string[], where: string): void {
  for (const scope of scopes) {
    if (Object.prototype.hasOwnProperty.call(NOT_MINTABLE_SCOPES, scope)) {
      throw new Error(`${where} would mint ${scope}: ${NOT_MINTABLE_SCOPES[scope]}`);
    }
  }
}

assertMintableScopes(CLI_TOKEN_SCOPES, "CLI_TOKEN_SCOPES");
assertMintableScopes(HOSTED_WORKER_SCOPES, "HOSTED_WORKER_SCOPES");

/**
 * THE COMPANY'S WORKER CREDENTIALS, BY PRINCIPAL: the linked Mac's `stwin_`
 * token, and an `stsa_` token whose row says it was minted for a hosted worker.
 *
 * WHY THIS EXISTS (verifier, 2026-10-12, reproduced against the real handlers).
 * Two doors refuse the worker by PRINCIPAL rather than by scope, because the
 * scope they would ask for is one the worker needs elsewhere:
 *   · answer   — `mission:answer` is on CLI_TOKEN_SCOPES for `verify`, report
 *                `learnings` and `settle_approval`, so `requireScope` cannot
 *                refuse the worker there; answer named `auth.mode ===
 *                "cli_token"`.
 *   · billing  — named `auth.mode === "cli_token"` and admits every
 *                service_token as a reader of the bill.
 * A hosted token is a service_token BY MODE and carries the same scopes, so it
 * walked through both: it answered a high-risk operational approval
 * (200, lease released, `answered_by` null) and read the bill — wider than the
 * Mac it is meant to equal. Both doors now ask this, so a door that refuses
 * "the worker" refuses every worker credential, not one shape of it.
 *
 * Not a scope check, and not "any machine": a purpose-less `stsa_` token the
 * owner minted on purpose with `mission:answer` is the documented machine
 * answerer (answer/index.ts header) and stays one.
 */
export function isWorkerCredential(auth: Pick<AuthOk, "mode" | "tokenPurpose"> | null | undefined): boolean {
  if (!auth) return false;
  if (auth.mode === "cli_token") return true;
  return auth.mode === "service_token" && auth.tokenPurpose === HOSTED_WORKER_PURPOSE;
}

/**
 * The owner-only actions a CLI token may still reach. Two, and each names
 * the morning call that needs it:
 *
 *   advance                `driveManagementTick` (morning/lib/watch.js) posts
 *                          `{action:"advance"}` with the linked token whenever
 *                          no SESSIONTWIN_SERVICE_TOKEN is set — the company
 *                          clock on a Mac with nothing else configured.
 *   start_machine_mission  NOT because morning starts missions this way (it
 *                          uses report `start`), but because `create_approval`
 *                          — which decision-bridge.js DOES send with the
 *                          linked token, to mirror a local decision into
 *                          Needs You — calls the owner gate under this exact
 *                          name (workspace/index.ts, `create_approval`).
 *                          The gate cannot tell the two apart, so refusing
 *                          the name would strand the mirror. The residual is
 *                          named rather than hidden: a CLI token may also
 *                          enqueue one goal directly, which is exactly the
 *                          power an `stsa_` token with mission:enqueue has.
 *
 * NOT here, and each was reachable before 2026-09-17: invite, hire_agent,
 * create_device_pair, revoke_cli_token, skill_create/grant/retire,
 * employee_create, register_repo, founder_instruct, every social_* — the
 * whole of OWNER_ONLY_WORKSPACE_ACTIONS minus these two. A worker's
 * credential does not decide who is on the payroll, what the company is told
 * to be good at, or what it publishes.
 *
 * Never wider than SERVICE_TOKEN_OWNER_ACTIONS: a credential that was never
 * scoped must not reach further than one that was. The property test holds
 * that line.
 */
export const CLI_TOKEN_OWNER_ACTIONS = Object.freeze([
  "start_machine_mission",
  "advance",
] as const);

/**
 * THE READ SCOPES, AND THE READS THAT ASK FOR THEM.
 *
 * KNOWN_SCOPES has carried `workspace:read` and `mission:read` since the
 * start, every mint on this plane grants them (supabase/scripts/
 * cutover-morning.mjs, the clock in 20260924100000), and until 2026-09-28 no
 * gate ever asked for either. A read action that is not owner-only returns ok
 * from `requireOwner` for every principal, so an `stsa_` token minted with
 * `scopes: []` — or with only `integration:use`, the social-publish clock's
 * whole grant — could read the OS snapshot, the missions, the repositories,
 * the connections and the environments of the company it belonged to. A scope
 * list that nothing reads is not a grant; it is a comment.
 *
 * `requireReadScope(auth, action)` runs once, at the top of the workspace
 * handler, before any action. It is a no-op for a browser session (owner /
 * member is the grant there, as `requireScope` already says) and for an action
 * not in this map — which is why the map is held complete by
 * supabase/test/a-read-scope-is-asked-for.test.mjs: every workspace action a
 * machine credential can reach must be refused to it, gated on a named scope
 * inline, or listed here. A new read added without a line here fails that
 * test instead of failing open.
 *
 * The CLI token carries both read scopes (CLI_TOKEN_SCOPES), so nothing
 * `morning` or the MCP server sends with it changes.
 */
export const MACHINE_READ_SCOPES: Readonly<Record<string, Scope>> = Object.freeze({
  get: "workspace:read",
  list: "workspace:read",
  ensure: "workspace:read",
  os: "workspace:read",
  brief: "workspace:read",
  founder_query: "workspace:read",
  twin: "workspace:read",
  twin_deltas: "workspace:read",
  employee_chat_list: "workspace:read",
  skills: "workspace:read",
  social_slots: "workspace:read",
  schedules: "workspace:read",
  social_post_list: "workspace:read",
  social_accounts: "workspace:read",
  company_map: "workspace:read",
  model_lane_status: "workspace:read",
  list_environments: "workspace:read",
  department_subscriptions: "workspace:read",
  list_repositories: "workspace:read",
  list_repos: "workspace:read",
  list_github_repos: "workspace:read",
  list_connections: "workspace:read",
  connection_health: "workspace:read",
  /* Named for completeness, not as the gate: the handler also refuses EVERY
   * machine principal by mode (403 browser_member_required), scope or no
   * scope — the company state is a person's read. */
  company_state: "workspace:read",
  mission_detail: "mission:read",
});

export type IamDeny = { ok: false; status: number; error: string; reason: string };
export type IamAllow = { ok: true };
export type IamResult = IamAllow | IamDeny;

/**
 * EVERY ACTION THE WORKSPACE DISPATCHER SERVES, AND THE ONE GATE IT IS
 * DECLARED UNDER (SEC-24, security audit 2026-11-13).
 *
 * Until this table the IAM was a deny-list: `requireOwner` returned ok for any
 * name it had not been told was owner-only, and `requireReadScope` returned ok
 * for any name MACHINE_READ_SCOPES did not carry. A new handler, or a gate
 * called under a misspelt name, was therefore OPEN by default — the shape that
 * shipped twice (`retire_repo`, `remove_member`; see the owner list above).
 *
 * Now every dispatched action is named here with exactly one gate kind:
 *
 *   owner          the company's owner (browser), or a machine credential only
 *                  where SERVICE_TOKEN_/CLI_TOKEN_OWNER_ACTIONS say so. Every
 *                  OWNER_ONLY_WORKSPACE_ACTIONS name is `owner` here.
 *   member_read    any member of the company (browser), or a machine
 *                  credential carrying the scope MACHINE_READ_SCOPES names.
 *                  A handler may refuse further; it may not write ungated.
 *   machine_scope  a machine credential only (`requireMachineCredential`) with
 *                  the scope the handler asks for. A browser is refused.
 *   pre_auth       a door served BEFORE any credential is read; its capability
 *                  is in the request itself (a device_code, an exchange token)
 *                  or it says nothing about any company.
 *
 * FAIL CLOSED, IN TWO PLACES. The dispatcher (`workspace/index.ts`) answers
 * `unknown action` (400) for any name not in this table before it runs a
 * single handler, and `requireOwner` / `requireReadScope` refuse
 * (`action_undeclared`) any name not in it — so a handler that forgets to be
 * declared is unreachable, and a gate called under a name nobody declared is a
 * refusal rather than a pass.
 *
 * `supabase/test/every-dispatched-action-declares-one-gate.test.mjs`
 * enumerates the dispatch heads in workspace/index.ts and asserts this table
 * names each of them, names nothing else, and that each head's code agrees
 * with its declared kind.
 *
 * SCOPE (rule 10): this is the WORKSPACE dispatcher only. report, verify,
 * answer, billing, notify, health and stripe-webhook each dispatch a handful
 * of actions under their own explicit gates and are not in this table.
 */
export const ACTION_GATE_KINDS = Object.freeze(["owner", "member_read", "machine_scope", "pre_auth"] as const);
export type ActionGate = (typeof ACTION_GATE_KINDS)[number];

export const WORKSPACE_ACTION_GATES: Readonly<Record<string, ActionGate>> = Object.freeze({
  /* pre_auth — before resolveAuth */
  signup_status: "pre_auth",
  device_code_start: "pre_auth",
  device_code_poll: "pre_auth",
  complete_device_pair: "pre_auth",

  /* machine_scope — requireMachineCredential, then the handler's scope */
  schedules_due: "machine_scope",
  social_publish_due: "machine_scope",
  list_approvals: "machine_scope",
  settle_approval: "machine_scope",
  objectives_to_plan: "machine_scope",
  propose_plan: "machine_scope",
  sales_draft_work: "machine_scope",
  sales_draft_submit: "machine_scope",

  /* member_read */
  get: "member_read",
  list: "member_read",
  ensure: "member_read",
  os: "member_read",
  brief: "member_read",
  founder_query: "member_read",
  twin: "member_read",
  twin_deltas: "member_read",
  employee_chat_list: "member_read",
  skills: "member_read",
  social_slots: "member_read",
  schedules: "member_read",
  social_post_list: "member_read",
  social_accounts: "member_read",
  company_map: "member_read",
  model_lane_status: "member_read",
  list_environments: "member_read",
  department_subscriptions: "member_read",
  list_repositories: "member_read",
  list_repos: "member_read",
  list_github_repos: "member_read",
  list_connections: "member_read",
  connection_health: "member_read",
  company_state: "member_read",
  mission_detail: "member_read",
  /* Not in MACHINE_READ_SCOPES: the handler asks `case:read` itself. */
  case_list: "member_read",
  /* The signed-in PERSON's own agreement to the Terms (legal audit L-03). Served
   * after resolveAuth and before company creation; the handler refuses every
   * credential but a browser session (403 person_required) and writes only
   * their own row in terms_acceptances, never a company's. Declared here so
   * SEC-24's fail-closed dispatcher does not answer "unknown action" for it —
   * on the merged audit branches it did, and every acceptance went unrecorded. */
  terms_acceptance: "member_read",

  /* owner — every OWNER_ONLY_WORKSPACE_ACTIONS name, plus `create_approval`,
   * which the handler gates under `start_machine_mission`'s name (the worker
   * raising a question is the same reach as the worker starting a mission). */
  ...Object.fromEntries(OWNER_ONLY_WORKSPACE_ACTIONS.map((a) => [a, "owner" as const])),
  create_approval: "owner",
});

/** The gate an action is declared under, or null when nothing declared it. */
export function declaredGate(action: string): ActionGate | null {
  return Object.prototype.hasOwnProperty.call(WORKSPACE_ACTION_GATES, action)
    ? WORKSPACE_ACTION_GATES[action]
    : null;
}

function undeclared(action: string): IamDeny {
  return {
    ok: false,
    status: 403,
    error: `action ${JSON.stringify(String(action))} is not declared with a gate — refused`,
    reason: "action_undeclared",
  };
}

function normEmail(email: unknown): string {
  return String(email || "").trim().toLowerCase();
}

export function isWorkspaceOwner(
  workspace: Record<string, unknown> | null | undefined,
  email: unknown,
): boolean {
  const owner = normEmail(workspace?.owner_email);
  const who = normEmail(email);
  if (!owner || !who) return false;
  return owner === who;
}

export function isOwnerOnlyAction(action: string): action is OwnerOnlyAction {
  return (OWNER_ONLY_WORKSPACE_ACTIONS as readonly string[]).includes(action);
}

/**
 * Owner-only gate for human JWT members.
 * CLI / service tokens are machine principals for the workspace (not "members").
 * Pass the live workspace row (after ensure/refresh), not a stale auth snapshot.
 *
 * A CLI token is refused with the plane's ordinary `owner_only` shape — the
 * same code a member gets — and the error names the mode, so a worker reading
 * the refusal knows it was its credential and not a missing membership.
 */
export function requireOwner(
  auth: AuthOk,
  action: string,
  workspace: Record<string, unknown> = auth.workspace,
): IamResult {
  /* Fail closed (SEC-24): a name nobody declared is not "not owner-only". */
  if (declaredGate(action) === null) return undeclared(action);
  if (!isOwnerOnlyAction(action)) return { ok: true };
  if (auth.mode === "cli_token") {
    if ((CLI_TOKEN_OWNER_ACTIONS as readonly string[]).includes(action)) return { ok: true };
    return {
      ok: false,
      status: 403,
      error: `owner only — a workspace CLI token (cli_token) cannot ${action}`,
      reason: "owner_only",
    };
  }
  if (auth.mode === "service_token") {
    /* A hosted worker's token reaches what the linked Mac reaches — never the
     * wider service-token set (see HOSTED_WORKER_SCOPES). */
    const reach: readonly string[] = auth.tokenPurpose === HOSTED_WORKER_PURPOSE
      ? CLI_TOKEN_OWNER_ACTIONS
      : SERVICE_TOKEN_OWNER_ACTIONS;
    if (reach.includes(action)) return { ok: true };
    return {
      ok: false,
      status: 403,
      error: `service token cannot ${action}`,
      reason: "service_action_denied",
    };
  }
  if (isWorkspaceOwner(workspace, auth.email)) return { ok: true };
  return {
    ok: false,
    status: 403,
    error: `owner only — members cannot ${action}`,
    reason: "owner_only",
  };
}

/**
 * Machine principals must carry the scope (fail closed on empty/missing).
 *   service_token — the scopes minted onto its row (`auth.scopes`).
 *   cli_token     — CLI_TOKEN_SCOPES, the constant. `auth.scopes` is ignored
 *                   for this mode on purpose: the set is fixed by this file,
 *                   not by whatever object reached the gate.
 * User JWT does not use scopes — requireOwner covers human mutate rights.
 */
export function requireScope(auth: AuthOk, scope: Scope): IamResult {
  if (auth.mode === "user_jwt") return { ok: true };
  if (auth.mode !== "service_token" && auth.mode !== "cli_token") {
    return { ok: false, status: 403, error: "unauthorized principal", reason: "bad_mode" };
  }
  /* A hosted worker's token holds what its ROW says AND what the Mac holds —
   * the intersection, so a row widened after the mint (by hand, by a later
   * script) still cannot carry the hosted worker past HOSTED_WORKER_SCOPES. */
  const rowScopes: string[] = Array.isArray(auth.scopes) ? auth.scopes.map(String) : [];
  const scopes: readonly string[] = auth.mode === "cli_token"
    ? CLI_TOKEN_SCOPES
    : auth.tokenPurpose === HOSTED_WORKER_PURPOSE
      ? rowScopes.filter((s) => (HOSTED_WORKER_SCOPES as readonly string[]).includes(s))
      : rowScopes;
  if (scopes.includes(String(scope))) return { ok: true };
  return {
    ok: false,
    status: 403,
    error: `missing scope ${scope}`,
    reason: "scope_not_granted",
  };
}

/**
 * CAN THIS CREDENTIAL CLAIM A LEASE? Stamped on every step `report` writes as
 * `principal_can_claim_leases`, beside `principal_role` and after the payload
 * spread (audit v2 F4).
 *
 * A credential that can claim a lease can do everything a worker does — claim
 * a mission, write its work, close it — so `verdictAttestation` never lets it
 * vouch, whatever seat it sits in and wherever it lives. The plane cannot see
 * where a token lives; it can see this. Read by `requireScope`'s own rule, so
 * the stamp and the gate on `claim`/`steps`/`close` cannot disagree.
 *
 * Null for a browser session or no credential: not a machine, not asked.
 */
export function credentialCanClaimLeases(
  auth: Pick<AuthOk, "mode" | "scopes" | "tokenPurpose"> | null | undefined,
): boolean | null {
  if (auth?.mode !== "cli_token" && auth?.mode !== "service_token") return null;
  return requireScope(auth as AuthOk, "mission:claim_lease").ok;
}

/**
 * The read gate. Machine principals must carry the scope MACHINE_READ_SCOPES
 * names for this action; an action it does not name is not a read this gate
 * decides (see the map's comment for what holds that list complete).
 */
export function requireReadScope(auth: AuthOk, action: string): IamResult {
  /* Fail closed (SEC-24): an undeclared action is not a read nobody gates. */
  if (declaredGate(action) === null) return undeclared(action);
  const scope = Object.prototype.hasOwnProperty.call(MACHINE_READ_SCOPES, action)
    ? MACHINE_READ_SCOPES[action]
    : null;
  if (!scope) return { ok: true };
  return requireScope(auth, scope);
}

/**
 * Combined gate for owner-only workspace mutations that also need mission:enqueue
 * when called with a service token.
 */
export function requireOwnerMutation(
  auth: AuthOk,
  action: string,
  workspace: Record<string, unknown> = auth.workspace,
  scope: Scope = "mission:enqueue",
): IamResult {
  const owner = requireOwner(auth, action, workspace);
  if (!owner.ok) return owner;
  if (!isOwnerOnlyAction(action)) return { ok: true };
  return requireScope(auth, scope);
}

/** Machine claim/step/close — never browser JWT. Exported for S0b report. */
export function requireMachineCredential(auth: AuthOk): IamResult {
  if (auth.mode === "cli_token" || auth.mode === "service_token") return { ok: true };
  return {
    ok: false,
    status: 403,
    error: "machine credential required — browser JWT cannot claim or close leases",
    reason: "jwt_forbidden_for_machine",
  };
}
