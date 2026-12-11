/**
 * Execution Worker (Environment) ≠ Tool (executor URI) ≠ Employee (Agent).
 * Control-plane helpers — no provider billing, BYOK stays on the customer machine.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 2). `parseExecutor`
 * still comes from `./departments.js`, which already lives here as a
 * first-class copy (2026-08-30, cutover step 1) — so this import resolves
 * locally without touching base44. The `base44/shared/execution-environment.js`
 * copy still exists and is still the one every other current importer
 * (base44/functions/report/entry.js, base44/functions/workspace/entry.js, and
 * base44/shared/hire-agent.js) reads — this file is not yet referenced by
 * them. Keep the two in sync until every importer is repointed here and the
 * base44 copy can be removed.
 */
import { parseExecutor } from "./departments.js";

/** Legacy default tool when a machine mission has no declared cli:// executor. */
export const WORKSPACE_DEFAULT_CLI_EXECUTOR = "cli://claude-code";

export const KNOWN_CLI_EXECUTORS = new Set([
  "cli://claude-code",
  "cli://codex",
  "cli://cursor",
  "cli://gemini",
  "cli://script",
]);

/**
 * THE NAME THE VERIFIER SIGNS ITS VERDICTS WITH, AND NOBODY ELSE MAY WEAR.
 *
 * `Verdict.json` states the invariant this exists to make true: *"If these two
 * are ever equal, the verdict is void and the runtime refuses rather than
 * reporting a pass."* `shared/verify.js` enforces it for the cloud path. The
 * CLI close path did not: it hardcodes `verifier: "cli://local"` and took
 * `executor` from the request body, unvalidated, and compared nothing.
 *
 * The exploit was one field. `resolveMachineExecutor` prefixes any bare string
 * with `cli://`, so `executor: "local"` (or `"cli://local"` directly) produced
 * a stored `Verdict{passed: true, verifier: "cli://local", executor: "cli://local"}` —
 * the same party executing and verifying — which the OS then rendered as
 * independently verified. That is the one claim the whole product rests on.
 *
 * WHY A RESERVED NAME AND NOT AN ALLOWLIST. `KNOWN_CLI_EXECUTORS` was the
 * obvious gate and it is the wrong one: it is a list of the tools that existed
 * when it was written, so the first customer to bring a tool nobody here has
 * heard of gets refused for a reason that has nothing to do with the invariant.
 * The invariant is not "the executor is a tool we know"; it is "the executor is
 * not the verifier". Reserving exactly one name enforces exactly that, and
 * cannot produce a false refusal for any honest client.
 */
export const CLI_VERIFIER_URI = "cli://local";

/**
 * Is this close's executor independent of the verifier that will judge it?
 *
 * Comparison is on the normalised, case-folded name, because `CLI://Local` and
 * `cli://local` are the same claim and a check that only catches the exact
 * spelling is a check an attacker reads once.
 *
 * AN ABSENT EXECUTOR IS ALLOWED, and the first version of this guard refused
 * it — which was wrong, and the existing suite caught it within a minute.
 * A mission started locally by `stwin` (rather than enqueued by the cloud) has
 * no `mission.executor` and its client sends none, so refusing silence broke a
 * path that works, on machines that cannot be upgraded from here.
 *
 * It is also the wrong shape of fix. "Unattributed" and "self-verified" are
 * different failures: this system already has a name for the first — such a
 * verdict is recorded UNBOUND and rendered as a verdict with a named gap in its
 * evidence, never as an independent one. The second has no name and no
 * treatment, and is the actual hole. So this refuses exactly the void condition
 * `Verdict.json` states and leaves attribution to the machinery that already
 * describes it honestly.
 *
 * @param {string|null|undefined} executor
 * @returns {{ok:true}|{ok:false, error:string, blocked:object}}
 */
export function verdictExecutorIsIndependent(executor) {
  const name = String(executor || "").trim().toLowerCase();
  if (!name) return { ok: true, attributed: false };
  if (name === CLI_VERIFIER_URI) {
    return {
      ok: false,
      error: `executor may not be ${CLI_VERIFIER_URI} — that name belongs to the verifier, and a verdict `
        + "whose executor and verifier are the same party is void",
      blocked: {
        missing: "an independent executor",
        why: "The worker that did the work must not also be the thing that says it passed. "
          + "Verdict.json: if these two are ever equal, the verdict is void.",
        do: "Name the tool that ran the work, e.g. cli://claude-code.",
      },
    };
  }
  return { ok: true, attributed: true };
}

/** Online if seen within 2 minutes; stale until 15 minutes; else offline. */
export const ENV_ONLINE_MS = 2 * 60 * 1000;
export const ENV_STALE_MS = 15 * 60 * 1000;

/**
 * WHEN SILENCE STOPS BEING A GAP AND BECOMES AN ABSENCE.
 *
 * A laptop that closed three minutes ago and a probe that last spoke two days
 * ago are both `offline`, and the founder's machine list therefore read
 * "2 online of 6" — a fleet with four problems, rather than two laptops and
 * four ghosts. Four of those six rows were test artefacts (`probe`,
 * `probe-rate-limit`, `claimdig-probe`, an e2e leftover) and nothing in the
 * snapshot could tell them from a machine that might come back this minute.
 *
 * DORMANCY IS A SECOND DIMENSION, NOT A FOURTH STATUS, and the distinction is
 * the whole design. `status` answers "can this worker take work right now",
 * and every caller reads it that way — `connection-health` looks for an online
 * or stale worker, `hireRunState` refuses to show a hire working unless its
 * machine is online, `ops-snapshot` counts `online`. Renaming a long-silent
 * machine's status would have silently changed all of their answers to a
 * question none of them asked. Dormancy answers a different question — "is this
 * machine still part of the company" — and it is reported beside the status,
 * never instead of it.
 *
 * THE ROW IS NEVER DELETED, which is the point: the retirement pattern the
 * policies already use is retired-not-deleted, with the date, because a deleted
 * row cannot say when it went quiet. So dormancy always carries `quiet_since` —
 * the machine's own last heartbeat — and a founder who wants the ghost gone
 * still gets to see when it died.
 */
export const ENV_DORMANT_MS = 24 * 60 * 60 * 1000;

/**
 * Has this machine been quiet long enough to be an absence rather than a gap?
 *
 * NEVER-REPORTED IS NOT DORMANT, and this deliberately refuses to collapse the
 * two. A row with no `last_seen_at` has not gone quiet — it never spoke, so
 * there is no date to report and no duration to compute. Calling it dormant
 * would mean printing a "quiet for N days" derived from a timestamp that does
 * not exist, which is the §38 failure exactly. It reports `never_seen` and
 * leaves the duration null.
 *
 * A HEARTBEAT FROM THE FUTURE is also not a duration. `environmentPresence`
 * already treats negative age as offline rather than as freshly online; here it
 * yields UNKNOWN for the same reason — a clock we cannot trust cannot tell us
 * how long anything has been quiet, and inventing a number from it would be
 * worse than saying nothing.
 *
 * @param {object|null} env
 * @param {number} [nowMs]
 * @returns {{dormant:boolean, never_seen:boolean, quiet_since:string|null,
 *            quiet_for_ms:number|null, quiet_for_days:number|null,
 *            label:string, source:string}}
 */
export function environmentDormancy(env, nowMs = Date.now()) {
  const raw = env?.last_seen_at || null;
  const seen = raw ? Date.parse(raw) : NaN;
  if (!Number.isFinite(seen)) {
    return {
      dormant: false,
      never_seen: true,
      quiet_since: null,
      quiet_for_ms: null,
      quiet_for_days: null,
      label: "Never reported",
      source: "environment.last_seen_at:absent",
    };
  }
  const quietForMs = nowMs - seen;
  if (quietForMs < 0) {
    return {
      dormant: false,
      never_seen: false,
      quiet_since: raw,
      quiet_for_ms: null,
      quiet_for_days: null,
      label: "Last heartbeat is in the future — clock unusable",
      source: `environment.last_seen_at:${raw}`,
    };
  }
  const dormant = quietForMs >= ENV_DORMANT_MS;
  const days = Math.floor(quietForMs / (24 * 60 * 60 * 1000));
  return {
    dormant,
    never_seen: false,
    quiet_since: raw,
    quiet_for_ms: quietForMs,
    quiet_for_days: days,
    label: dormant
      ? `Dormant · quiet ${days === 1 ? "1 day" : `${days} days`}`
      : "Recently active",
    source: `environment.last_seen_at:${raw}`,
  };
}

/** @param {string|null|undefined} uri */
export function isCliExecutor(uri) {
  return String(uri || "").startsWith("cli://");
}

/**
 * Resolve tool for a machine_queue mission.
 * Priority: explicit mission/body override → agent.executor_uri (if cli) → workspace default.
 * Never invents a cloud agent:// route for machine Start.
 */
export function resolveMachineExecutor({
  bodyExecutor = null,
  agentExecutorUri = null,
  missionExecutor = null,
  workspaceDefault = WORKSPACE_DEFAULT_CLI_EXECUTOR,
} = {}) {
  for (const candidate of [bodyExecutor, missionExecutor, agentExecutorUri]) {
    const raw = String(candidate || "").trim();
    if (!raw) continue;
    const normalized = raw.includes("://") ? raw : `cli://${raw}`;
    if (!isCliExecutor(normalized)) continue;
    /* The verifier's reserved name is never a resolvable executor. Without this
     * an enqueue with `executor: "local"` pinned the mission to the verifier's
     * own name, and every verdict it produced was self-verified. Skipped rather
     * than refused, so the next candidate — or the workspace default — answers,
     * which is what an honest caller wanted anyway. */
    if (normalized.toLowerCase() === CLI_VERIFIER_URI) continue;
    return normalized;
  }
  const def = String(workspaceDefault || WORKSPACE_DEFAULT_CLI_EXECUTOR);
  return isCliExecutor(def) ? def : WORKSPACE_DEFAULT_CLI_EXECUTOR;
}

/** stwin --failover slug from executor URI. */
export function failoverSlugFromExecutor(executorUri) {
  const parsed = parseExecutor(executorUri || WORKSPACE_DEFAULT_CLI_EXECUTOR);
  const id = parsed.id || "claude-code";
  if (id === "claude" || id === "claudecode") return "claude-code";
  return id;
}

/** Founder-facing tool label (Using: …). */
export function toolLabelFromExecutor(executorUri) {
  const parsed = parseExecutor(executorUri || "");
  const map = {
    "claude-code": "Claude Code",
    claude: "Claude Code",
    codex: "Codex",
    cursor: "Cursor",
    gemini: "Gemini",
    script: "Script",
    worker: "Cloud worker",
  };
  return map[parsed.id] || parsed.name || "Tool";
}

/** @param {object|null} env @param {number} [nowMs] */
export function environmentPresence(env, nowMs = Date.now()) {
  if (!env?.last_seen_at) {
    return { status: "offline", label: "Offline" };
  }
  const age = nowMs - Date.parse(env.last_seen_at);
  if (!Number.isFinite(age) || age < 0) return { status: "offline", label: "Offline" };
  if (age <= ENV_ONLINE_MS) return { status: "online", label: "Online" };
  if (age <= ENV_STALE_MS) return { status: "stale", label: "Stale" };
  return { status: "offline", label: "Offline" };
}

export function publicEnvironment(env, nowMs = Date.now()) {
  if (!env) return null;
  const presence = environmentPresence(env, nowMs);
  const dormancy = environmentDormancy(env, nowMs);
  return {
    id: env.id,
    workspace_id: env.workspace_id,
    label: env.label,
    machine_fingerprint: env.machine_fingerprint,
    tools: Array.isArray(env.tools) ? env.tools : [],
    status: presence.status,
    status_label: presence.label,
    last_seen_at: env.last_seen_at || null,
    /* Beside the status, never instead of it. `status` still answers "can this
     * take work now" for every caller that already asks; these answer "is this
     * still a machine of ours", so a two-day-old probe stops reading like a
     * laptop that just closed its lid. The row stays — `quiet_since` is the
     * date a deleted row could not have told anyone. */
    dormant: dormancy.dormant,
    never_seen: dormancy.never_seen,
    quiet_since: dormancy.quiet_since,
    quiet_for_ms: dormancy.quiet_for_ms,
    quiet_for_days: dormancy.quiet_for_days,
    dormancy_label: dormancy.label,
    dormancy_source: dormancy.source,
  };
}

/**
 * Union worker tool advertisements — a partial heartbeat must not erase a tool
 * the worker already declared (e.g. pending with Codex, then claim with Claude only).
 */
export function mergeWorkerToolAdvertisements(prior = [], incoming = []) {
  const seen = new Set();
  const out = [];
  for (const raw of [...(Array.isArray(prior) ? prior : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    const n = String(raw || "").trim().slice(0, 80);
    if (!isCliExecutor(n)) continue;
    const key = n.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out.slice(0, 12);
}

/**
 * Upsert Environment from a linked worker heartbeat/claim.
 * Scoped to workspace — never crosses tenants.
 */
export async function upsertEnvironmentFromWorker(sr, {
  workspace,
  members,
  machineFingerprint,
  label = null,
  tools = null,
  now = new Date().toISOString(),
}) {
  if (!sr?.entities?.Environment || !workspace?.id || !machineFingerprint) {
    return { ok: false, error: "environment upsert unavailable" };
  }
  const fp = String(machineFingerprint).slice(0, 160);
  const owner = String(workspace.owner_email || "").toLowerCase();
  const memberList = members?.length ? members : [owner];
  const incomingTools = Array.isArray(tools) && tools.length
    ? tools.map((t) => String(t).slice(0, 80)).filter(isCliExecutor).slice(0, 12)
    : [WORKSPACE_DEFAULT_CLI_EXECUTOR];

  const existing = await sr.entities.Environment.filter(
    { workspace_id: workspace.id, machine_fingerprint: fp },
    "-created_date",
    1,
  ).catch((e) => {
    // NOT `[]`. A failed lookup that reads as "there is no prior Environment
    // row" does not merely display something false — the branch below it
    // INSERTS, so a transient read failure creates a DUPLICATE row for a
    // machine that already had one, and no later read repairs it. That is
    // corrupted state rather than a display fiction, which is why this one
    // throws where the readers in this file degrade.
    throw new Error(`environment_lookup_failed: ${e?.message || e}`);
  });
  const presence = environmentPresence({ last_seen_at: now }, Date.parse(now) || Date.now());

  if (existing[0]?.id) {
    const toolList = mergeWorkerToolAdvertisements(existing[0].tools, incomingTools);
    const updated = await sr.entities.Environment.update(existing[0].id, {
      last_seen_at: now,
      status: presence.status,
      tools: toolList,
      label: label ? String(label).slice(0, 120) : existing[0].label,
      member_emails: memberList,
      acl_epoch: Number(workspace.acl_epoch) || 0,
    });
    return { ok: true, environment: updated, created: false };
  }

  const created = await sr.entities.Environment.create({
    workspace_id: workspace.id,
    owner_email: owner,
    member_emails: memberList,
    label: String(label || fp.split(":")[0] || "Linked machine").slice(0, 120),
    machine_fingerprint: fp,
    tools: incomingTools,
    status: presence.status,
    last_seen_at: now,
    acl_epoch: Number(workspace.acl_epoch) || 0,
  });
  return { ok: true, environment: created, created: true };
}

/**
 * Claim gate: mission pinned to an environment must match the claiming worker.
 */
export function environmentClaimAllowed(mission, claimingEnvironmentId) {
  if (!mission?.environment_id) return { ok: true };
  if (!claimingEnvironmentId) {
    return {
      ok: false,
      error: "mission is pinned to an environment — worker must identify itself",
    };
  }
  if (String(mission.environment_id) !== String(claimingEnvironmentId)) {
    return {
      ok: false,
      error: "executor environment mismatch — this mission is assigned to another worker",
    };
  }
  return { ok: true };
}

/**
 * Claim gate: a worker may only claim a CLI mission for a tool it declares.
 *
 * THE POLARITY WAS INVERTED, and it is worth stating which way round because
 * the old shape reads as caution. `workerTools == null` returned `ok: true`
 * "for legacy clients" — so the EXPLICIT empty answer (`tools: []`, "I have no
 * tools") was refused while the ABSENT one was waved through. And the caller
 * collapses every non-array to null (`report/entry.js`: `Array.isArray(body.tools)
 * ? … : null`), so `tools: "cli://codex"` — a plausible typo — was
 * indistinguishable from omitting the field. Measured against a mission pinned
 * to `cli://codex`: `['cli://codex']` allowed, `['cli://claude-code']` refused,
 * `[]` refused, and OMITTED **allowed**. A worker with only Claude Code
 * installed claimed a mission pinned to Codex, and §25 vendor neutrality was
 * silently not enforced.
 *
 * Absent and empty are now the same answer, and it is no. A worker that will
 * not say which tool it has cannot be checked against the mission's tool, and
 * an unenforceable gate must refuse rather than pass (rule 11: a check that
 * stops being a check is worse than one that fails). This deliberately breaks
 * an old client that never sent `tools` — for CLI missions only, where the
 * alternative is running the wrong vendor's agent — so the refusal names the
 * way out rather than merely saying no.
 */
export function executorClaimAllowed(mission, workerTools) {
  const need = String(mission?.executor || "");
  if (!need || !isCliExecutor(need)) return { ok: true };
  if (!Array.isArray(workerTools) || workerTools.length === 0) {
    return {
      ok: false,
      error: `worker must declare its tools to claim a CLI mission — this one needs ${need}`,
      blocked: {
        missing: "tools[]",
        why: "A claim that does not say which tools the machine has cannot be checked "
          + "against the tool the mission is pinned to.",
        do: `Send tools: ["${need}"] with the claim (upgrade morning if it does not).`,
      },
    };
  }
  const ok = workerTools.some((t) => String(t) === need);
  if (!ok) {
    return {
      ok: false,
      error: `executor mismatch — mission needs ${need}; worker tools: ${workerTools.join(", ")}`,
    };
  }
  return { ok: true };
}
