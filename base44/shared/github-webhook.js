/**
 * GitHub webhook — installation, per-workspace verification, and event dispatch.
 * - Install the hook on register_repo, so one founder action does the whole job.
 * - Verify a delivery against the secret of a workspace that registered the repo.
 * - Wake advance on check_run.completed / PR synchronize (cloud missions).
 * - Enqueue machine_queue on non-draft PR opened / ready_for_review / reopened.
 *
 * ## The rule this file is built around
 *
 * A hook the product *thinks* it installed is worse than no hook, because it
 * converts a visible gap into an invisible one. So every state recorded here is
 * derived from something that happened — a 201 from GitHub carrying a hook id,
 * a signed delivery that verified — and never from something that was
 * configured to happen. Where nothing has been observed, the recorded value is
 * absent and reads downstream as UNKNOWN.
 */
import {
  normalizeRepo,
  isRepoAllowedForWebhook,
  findActiveReposByFullName,
} from "./github-allow.js";
import { internalArgs } from "./internal.js";
import { timingSafeEqualStr } from "./constant-time.js";
import { enqueueMachineMission } from "./enqueue-machine-mission.js";
import { appendStep } from "./steps.js";
import { runtimeIdentity } from "./identity.js";
import { reserveMissionRun, releaseMissionRun } from "./billing.js";
import {
  githubCreateRepoHook,
  githubGetRepoHook,
  githubListRepoHooks,
  githubUpdateRepoHook,
} from "./git-github.js";
import {
  hookCapabilityOf,
  hookCapabilityReason,
  refreshGrantedScopes,
  HOOK_CAPABILITY,
  SCOPE_LEARN_OUTCOME,
} from "./github-oauth.js";
import {
  decryptGitToken,
  encryptGitToken,
  webhookSecretContext,
  decryptAndUpgradeGitToken,
  gitConnectionTokenContext,
} from "./git-token.js";
import { webhookPresenceIsStale, WEBHOOK_PRESENCE_STALE_MS } from "./connection-health.js";

function envGet(k) {
  try { if (typeof Deno !== "undefined" && Deno.env?.get) return Deno.env.get(k); } catch {}
  if (typeof process !== "undefined" && process.env) return process.env[k];
  return undefined;
}

/** Verify X-Hub-Signature-256: sha256=<hex> */
export async function verifyGitHubWebhookSignature(rawBody, signatureHeader, secret) {
  if (!secret || !signatureHeader?.startsWith("sha256=")) return false;
  const expected = signatureHeader.slice(7).trim().toLowerCase();
  if (!expected) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const computed = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");

  return timingSafeEqualStr(computed, expected);
}

/** Wake lane — cloud verifying missions only (not cli/machine_queue). */
async function missionsForCheckRun(sr, repo, headSha) {
  const name = normalizeRepo(repo);
  if (!name || !headSha) return [];
  const verifying = await sr.entities.Mission.filter({ status: "verifying" }, "-created_date", 80);
  return verifying.filter((m) => normalizeRepo(m.repo) === name && m.head_sha === headSha && m.source !== "cli");
}

async function missionsForPullRequest(sr, repo, prNumber) {
  const name = normalizeRepo(repo);
  if (!name || !prNumber) return [];
  const [verifying, running] = await Promise.all([
    sr.entities.Mission.filter({ status: "verifying" }, "-created_date", 80),
    sr.entities.Mission.filter({ status: "running" }, "-created_date", 80),
  ]);
  const open = [...verifying, ...running];
  return open.filter((m) => normalizeRepo(m.repo) === name && m.pr_number === prNumber && m.source !== "cli");
}

/** Dedupe lane — any open mission for this PR including machine_queue. */
async function openMissionsForPrAnySource(sr, repo, prNumber) {
  const name = normalizeRepo(repo);
  if (!name || !prNumber) return [];
  const [verifying, running] = await Promise.all([
    sr.entities.Mission.filter({ status: "verifying" }, "-created_date", 80),
    sr.entities.Mission.filter({ status: "running" }, "-created_date", 80),
  ]);
  return [...verifying, ...running].filter(
    (m) => normalizeRepo(m.repo) === name && Number(m.pr_number) === Number(prNumber),
  );
}

function memberEmails(workspace, ownerEmail) {
  const set = new Set(workspace?.member_emails || []);
  if (workspace?.owner_email) set.add(workspace.owner_email);
  if (ownerEmail) set.add(ownerEmail);
  return [...set];
}

async function enqueueFromPullRequest(sr, { repo, pr, action }) {
  const rows = await findActiveReposByFullName(sr, repo);
  if (!rows.length) {
    return { ok: true, ignored: true, reason: "no_registered_workspace" };
  }

  const open = await openMissionsForPrAnySource(sr, repo, pr.number);
  if (open.length) {
    return { ok: true, ignored: true, reason: "already_open", missions: open.length };
  }

  const identity = await runtimeIdentity();
  const enqueued = [];
  const errors = [];
  const deduped = [];

  for (const row of rows.slice(0, 5)) {
    const ws = await sr.entities.Workspace.get(row.workspace_id).catch(() => null);
    if (!ws) {
      errors.push({ workspace_id: row.workspace_id, error: "workspace missing" });
      continue;
    }
    const ownerEmail = ws.owner_email || row.owner_email;
    const members = memberEmails(ws, ownerEmail);
    const reserved = await reserveMissionRun(sr, ws);
    if (!reserved.ok) {
      errors.push({ workspace_id: ws.id, error: reserved.error || "billing", status: reserved.status });
      continue;
    }
    const goal = `GitHub PR #${pr.number}: ${String(pr.title || "pull request").slice(0, 160)}`;
    try {
      const enq = await enqueueMachineMission(sr, {
        workspace: ws,
        ownerEmail,
        members,
        goal,
        title: goal.slice(0, 120),
        repo,
        // `null`, not prose. This was the sentence
        //   "Pull request checks are green and the change is ready to merge"
        // — a description of done, never a runnable command, sent down the wire in
        // the field the machine treats as one. Since G-4 the machine resolves
        // `done_when` against a fixed verifier vocabulary and fails closed on
        // anything else, so this string would have refused **every** GitHub PR
        // mission at claim time. The server-side quarantine added alongside that
        // rescues it, but relying on a rescue is not the same as not sending it.
        //
        // `null` is honest: this enqueue path genuinely does not know the repo's
        // test command, and the verdict for a PR mission comes from GitHub Actions
        // rather than from a local predicate. The machine applies its own default
        // verifier, which is the behaviour that was actually wanted.
        doneWhen: null,
        appendStep,
        identity,
        // Webhook redelivery is the real duplicate-enqueue source. The
        // openMissionsForPrAnySource pre-check above is a TOCTOU read under LWW;
        // this key makes the enqueue itself idempotent per (workspace, PR).
        dedupeKey: `gh:pr:${normalizeRepo(repo)}:${pr.number}:${ws.id}`,
      });
      if (enq.ok && enq.deduped) {
        // Someone else already owns this PR's work item — give the slot back.
        await releaseMissionRun(sr, reserved.workspace || ws).catch(() => {});
        deduped.push({ workspace_id: ws.id, mission_id: enq.mission_id });
        continue;
      }
      if (!enq.ok) {
        await releaseMissionRun(sr, reserved.workspace || ws).catch(() => {});
        errors.push({ workspace_id: ws.id, error: enq.error || "enqueue failed" });
        continue;
      }
      await sr.entities.Mission.update(enq.mission_id, {
        pr_number: pr.number,
        head_sha: pr.head?.sha || null,
        summary: `Queued from GitHub ${action} · PR #${pr.number}`,
      }).catch(() => {});
      enqueued.push({
        workspace_id: ws.id,
        mission_id: enq.mission_id,
        kind: "machine_queue",
      });
    } catch (e) {
      await releaseMissionRun(sr, reserved.workspace || ws).catch(() => {});
      errors.push({ workspace_id: ws.id, error: e?.message || String(e) });
    }
  }

  if (!enqueued.length) {
    if (deduped.length && !errors.length) {
      return {
        ok: true,
        ignored: true,
        reason: "already_open",
        missions: deduped.length,
        deduped,
      };
    }
    return {
      ok: errors.length === 0,
      ignored: true,
      reason: errors[0]?.error || "enqueue_failed",
      errors,
    };
  }
  return {
    ok: true,
    event: "pull_request",
    action,
    enqueued: enqueued.length,
    missions: enqueued,
    errors: errors.length ? errors : undefined,
  };
}

/** @param {string} eventType @param {object} event @param {object} sr */
export async function applyGitHubEvent(eventType, event, sr) {
  const repo = normalizeRepo(event?.repository?.full_name);
  if (!repo) return { ok: true, ignored: true, reason: "no_repo" };
  if (!(await isRepoAllowedForWebhook(sr, repo))) {
    return { ok: true, ignored: true, reason: "repo_not_allowed" };
  }

  // A delivery got here, which means it carried a signature that verified. That
  // is the ONLY evidence anywhere in this system that events actually flow for
  // this repository, so record it before deciding whether we care about this
  // particular event — an ignored `pull_request.labeled` still proves the wire
  // works. Best-effort: a storage failure must never drop a real event.
  await recordWebhookDelivery(sr, repo, { eventType }).catch(() => {});

  if (eventType === "check_run") {
    const action = event?.action;
    const run = event?.check_run;
    const sha = run?.head_sha;
    if (action !== "completed" || !sha) {
      return { ok: true, ignored: true, reason: "check_run_not_completed" };
    }

    const missions = await missionsForCheckRun(sr, repo, sha);
    if (!missions.length) return { ok: true, ignored: true, reason: "no_matching_missions" };

    const advanced = [];
    for (const mission of missions) {
      const res = await sr.functions.invoke("advance", internalArgs({ mission_id: mission.id }));
      advanced.push({ mission_id: mission.id, result: res?.data ?? res });
    }
    return { ok: true, event: "check_run", missions: advanced.length, advanced };
  }

  if (eventType === "pull_request") {
    const action = event?.action;
    const pr = event?.pull_request;
    if (!pr?.number) return { ok: true, ignored: true, reason: "no_pr" };

    if (action === "synchronize") {
      const missions = await missionsForPullRequest(sr, repo, pr.number);
      if (!missions.length) return { ok: true, ignored: true, reason: "no_matching_missions" };

      const headSha = pr.head?.sha;
      const updated = [];
      for (const mission of missions) {
        if (headSha && mission.head_sha !== headSha) {
          await sr.entities.Mission.update(mission.id, { head_sha: headSha });
        }
        if (mission.status === "verifying") {
          const res = await sr.functions.invoke("advance", internalArgs({ mission_id: mission.id }));
          updated.push({ mission_id: mission.id, result: res?.data ?? res });
        } else {
          updated.push({ mission_id: mission.id, synced_head: headSha });
        }
      }
      return { ok: true, event: "pull_request", action, missions: updated.length, updated };
    }

    if (["opened", "ready_for_review", "reopened"].includes(action)) {
      if (action === "opened" && pr.draft) {
        return { ok: true, ignored: true, reason: "draft_pr" };
      }
      return enqueueFromPullRequest(sr, { repo, pr, action });
    }

    return { ok: true, ignored: true, reason: `pull_request_${action || "unknown"}` };
  }

  return { ok: true, ignored: true, reason: eventType || "unknown_event" };
}

export function githubWebhookSecret() {
  return envGet("GITHUB_WEBHOOK_SECRET") || null;
}

/* ── installing the hook ──────────────────────────────────────────────────────
 *
 * Before this block, `POST /repos/{repo}/hooks` appeared nowhere in the
 * backend: installing the webhook was a manual instruction living inside a
 * docstring. A founder who connected a repo got a product that looked
 * connected and received nothing, and no surface anywhere could tell them.
 */

/** The events we ask GitHub to deliver. Anything else is noise we would ignore. */
export const GITHUB_HOOK_EVENTS = Object.freeze(["check_run", "pull_request"]);

/**
 * What we know about a repository's hook. These are recorded states, so each
 * one has to be reachable from an observation:
 *
 *   installed            GitHub answered with a hook id (201/200 on our POST/PATCH).
 *   reconsent_required   the connection may not manage hooks — nothing attempted.
 *   not_configured       no delivery URL to point a hook at — nothing attempted.
 *   failed               we attempted and GitHub refused. The error is kept.
 *   unknown              nothing above has happened. The default for every repo
 *                        registered before this code existed.
 */
export const WEBHOOK_INSTALL_STATE = Object.freeze({
  INSTALLED: "installed",
  RECONSENT_REQUIRED: "reconsent_required",
  NOT_CONFIGURED: "not_configured",
  FAILED: "failed",
  UNKNOWN: "unknown",
});

/**
 * Where GitHub should deliver. There is no default and no guess: the address
 * depends on the Base44 app id and the deployment, and a wrong one would
 * install a hook that silently delivers into the void — the exact failure this
 * lane exists to remove. Unset means UNKNOWN, and UNKNOWN means we do not
 * install.
 */
export function githubWebhookDeliveryUrl() {
  const url = String(envGet("GITHUB_WEBHOOK_URL") || "").trim();
  return url || null;
}

/** 256 bits of CSPRNG, hex. Same shape as `openssl rand -hex 32`. */
export function newWebhookSecret() {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The workspace's own webhook secret, or null when it has never had one.
 *
 * Never mints. A caller that wants one calls `ensureWorkspaceWebhookSecret`.
 * The split matters on the verification path: minting a secret while checking
 * a signature would create a value that matches nothing and looks like a
 * rotation.
 */
export async function loadWorkspaceWebhookSecret(workspace) {
  const ct = workspace?.webhook_secret_ciphertext;
  const iv = workspace?.webhook_secret_iv;
  if (!ct || !iv) return null;
  return decryptGitToken(ct, iv, webhookSecretContext(workspace));
}

/**
 * The workspace's secret, minting and persisting one on first use.
 *
 * A blob that will not decrypt is an error, never a reason to mint a
 * replacement: rotating here would leave every hook already installed on
 * GitHub signing with a secret this deployment no longer holds, and every
 * delivery would then fail verification — silently, since a rejected delivery
 * looks exactly like an absent one.
 *
 * @param {object} sr @param {object} workspace
 * @returns {Promise<{ secret: string, minted: boolean }>}
 */
export async function ensureWorkspaceWebhookSecret(sr, workspace) {
  if (!workspace?.id) throw new Error("workspace is required for a webhook secret");
  const existing = await loadWorkspaceWebhookSecret(workspace);
  if (existing) return { secret: existing, minted: false };

  const secret = newWebhookSecret();
  const enc = await encryptGitToken(secret, webhookSecretContext(workspace));
  await sr.entities.Workspace.update(workspace.id, {
    webhook_secret_ciphertext: enc.token_ciphertext,
    webhook_secret_iv: enc.token_iv,
  });
  // Keep the in-memory row consistent with storage so a caller that installs
  // two repos in one request does not mint twice.
  workspace.webhook_secret_ciphertext = enc.token_ciphertext;
  workspace.webhook_secret_iv = enc.token_iv;
  return { secret, minted: true };
}

/** The patch that records "we have not verified anything about this hook". */
function unknownHookPatch(state, extra = {}) {
  return {
    webhook_install_state: state,
    webhook_hook_id: null,
    webhook_installed_at: null,
    webhook_present_on_github: null,
    webhook_checked_at: null,
    webhook_check_source: null,
    ...extra,
  };
}

async function stampRepository(sr, repository, patch) {
  if (!repository?.id || typeof sr?.entities?.Repository?.update !== "function") return false;
  try {
    await sr.entities.Repository.update(repository.id, patch);
    return true;
  } catch {
    return false;
  }
}

/**
 * Install (or re-point) the webhook for one registered repository.
 *
 * Called from `register_repo`, so the founder's single action does the whole
 * job. Every early return below is a state we can defend, and none of them is
 * `installed`:
 *
 *   - the connection was not granted `admin:repo_hook`  → reconsent_required
 *   - no delivery URL is configured                     → not_configured
 *   - GitHub refused                                    → failed, with its answer
 *
 * Idempotent: an existing hook already pointing at our delivery URL is patched
 * with the current secret rather than duplicated, so re-registering a repo does
 * not accumulate hooks.
 *
 * @param {object} sr
 * @param {{
 *   workspace: object, connection: object, token: string, repository: object,
 *   deliveryUrl?: string|null, fetchImpl?: typeof fetch, now?: Date,
 * }} opts
 */
export async function ensureRepoWebhook(sr, {
  workspace,
  connection,
  token,
  repository,
  deliveryUrl,
  fetchImpl,
  now,
}) {
  const at = (now instanceof Date ? now : new Date()).toISOString();
  const fullName = normalizeRepo(repository?.full_name);
  const url = deliveryUrl === undefined ? githubWebhookDeliveryUrl() : deliveryUrl;

  if (hookCapabilityOf(connection) !== HOOK_CAPABILITY.GRANTED) {
    const reason = hookCapabilityReason(connection);
    await stampRepository(sr, repository, unknownHookPatch(WEBHOOK_INSTALL_STATE.RECONSENT_REQUIRED, {
      webhook_install_error: reason,
      webhook_install_attempted_at: at,
    }));
    return {
      state: WEBHOOK_INSTALL_STATE.RECONSENT_REQUIRED,
      installed: false,
      hook_id: null,
      delivery_url: url,
      reason,
    };
  }

  if (!url) {
    const reason = "Operator: GITHUB_WEBHOOK_URL is not set, so there is no address to "
      + "deliver to. No webhook was installed — this repo receives no events.";
    await stampRepository(sr, repository, unknownHookPatch(WEBHOOK_INSTALL_STATE.NOT_CONFIGURED, {
      webhook_install_error: reason,
      webhook_install_attempted_at: at,
    }));
    return {
      state: WEBHOOK_INSTALL_STATE.NOT_CONFIGURED,
      installed: false,
      hook_id: null,
      delivery_url: null,
      reason,
    };
  }

  try {
    const { secret } = await ensureWorkspaceWebhookSecret(sr, workspace);

    // Re-point rather than duplicate. A repo re-registered after a secret
    // rotation must end with exactly one hook, signing with the current secret.
    let existing = null;
    try {
      const hooks = await githubListRepoHooks(token, fullName, { fetchImpl });
      existing = hooks.find((h) => h && h.url === url) || null;
    } catch {
      // Listing is an optimisation. If it fails we still try to create; a
      // duplicate hook is a smaller harm than no hook, and GitHub rejects an
      // exact duplicate config itself.
      existing = null;
    }

    const hook = existing?.id
      ? await githubUpdateRepoHook(token, fullName, existing.id, {
        url, secret, events: [...GITHUB_HOOK_EVENTS],
      }, { fetchImpl })
      : await githubCreateRepoHook(token, fullName, {
        url, secret, events: [...GITHUB_HOOK_EVENTS],
      }, { fetchImpl });

    if (!hook?.id) {
      // GitHub answered 2xx without a hook id. We have no handle to check
      // later, so this is not an install.
      throw new Error("GitHub accepted the request but returned no hook id");
    }

    const persisted = await stampRepository(sr, repository, {
      webhook_install_state: WEBHOOK_INSTALL_STATE.INSTALLED,
      webhook_hook_id: String(hook.id),
      webhook_installed_at: at,
      webhook_delivery_url: url,
      webhook_events: hook.events?.length ? hook.events : [...GITHUB_HOOK_EVENTS],
      webhook_install_error: null,
      webhook_install_attempted_at: at,
      // GitHub just told us this hook exists, with an id. That is a
      // measurement, and it is stamped with when it was taken — not with
      // "configured", which would still read true a year after someone
      // deleted the hook by hand.
      webhook_present_on_github: "yes",
      webhook_checked_at: at,
      webhook_check_source: "install",
    });

    return {
      state: WEBHOOK_INSTALL_STATE.INSTALLED,
      installed: true,
      hook_id: String(hook.id),
      delivery_url: url,
      events: hook.events?.length ? hook.events : [...GITHUB_HOOK_EVENTS],
      reused: Boolean(existing?.id),
      persisted,
      reason: null,
    };
  } catch (e) {
    const status = e?.status ?? null;
    const reason = status === 404
      // GitHub hides endpoints a credential may not reach, so 404 on the hooks
      // endpoint of a repo we just read successfully is a permission answer.
      ? `GitHub refused to install the webhook on ${fullName} (404). The connected `
        + "account most likely lacks admin rights on this repository — a webhook "
        + "can only be installed by someone who administers the repo."
      : `GitHub refused to install the webhook on ${fullName}: ${e?.message || String(e)}`;
    await stampRepository(sr, repository, unknownHookPatch(WEBHOOK_INSTALL_STATE.FAILED, {
      webhook_install_error: reason,
      webhook_install_attempted_at: at,
    }));
    return {
      state: WEBHOOK_INSTALL_STATE.FAILED,
      installed: false,
      hook_id: null,
      delivery_url: url,
      status,
      reason,
      error: e?.message || String(e),
    };
  }
}

/**
 * The answers a presence probe can produce. Five words, because collapsing any
 * two of them is how a transport failure becomes a missing hook.
 *
 *   present           GitHub returned the hook. Measured.
 *   absent            GitHub says the hook is not there, AND we could see the
 *                     repo's hook list to corroborate it. Measured.
 *   refused           we may not ask — no scope, or GitHub hides the hooks
 *                     endpoint from this credential. Nothing was learned about
 *                     the hook, and nothing is written.
 *   unreachable       we asked and could not find out. A rate limit, a 5xx, a
 *                     401 that blames the credential. Nothing is written.
 *   no_hook_recorded  no id was ever stored, so there is nothing to look up.
 *
 * Only `present` and `absent` may write a presence value. The other three leave
 * the last real measurement exactly where it was.
 */
export const WEBHOOK_PRESENCE_OUTCOME = Object.freeze({
  PRESENT: "present",
  ABSENT: "absent",
  REFUSED: "refused",
  UNREACHABLE: "unreachable",
  NO_HOOK_RECORDED: "no_hook_recorded",
});

/**
 * Ask GitHub whether the hook we recorded is still there, and record the
 * answer with the time it was taken.
 *
 * This is the only thing in the system entitled to say a hook exists. Nothing
 * reads configuration and concludes presence.
 *
 * ## Why a 404 is not immediately an absence
 *
 * `GET /repos/{repo}/hooks/{id}` returns 404 for two completely different
 * worlds: the hook was deleted, and the credential may not administer this
 * repository's hooks — GitHub hides endpoints a credential cannot reach, which
 * is the same behaviour `ensureRepoWebhook` already reads as a permission
 * answer on install. Writing `no` from a bare 404 means a founder losing admin
 * on a repo is reported to them as "someone deleted your webhook", and the hook
 * that is still sitting there working is reported as gone.
 *
 * So a 404 is corroborated against the repo's hook list before it becomes an
 * absence. A list that answers and does not contain the id is a real absence. A
 * list that is itself 404 means we cannot see hooks here at all — refused, not
 * absent. A list that fails any other way means we could not find out.
 *
 * @returns {Promise<{ checked: boolean, present: "yes"|"no"|"unknown",
 *   outcome: string, checked_at: string|null, reason?: string }>}
 */
export async function checkRepoWebhook(sr, { connection, token, repository, fetchImpl, now }) {
  const at = (now instanceof Date ? now : new Date()).toISOString();
  const fullName = normalizeRepo(repository?.full_name);
  const hookId = repository?.webhook_hook_id;

  if (!hookId) {
    return {
      checked: false,
      present: "unknown",
      outcome: WEBHOOK_PRESENCE_OUTCOME.NO_HOOK_RECORDED,
      checked_at: null,
      reason: "no hook id was ever recorded for this repository — nothing to look up",
    };
  }
  if (hookCapabilityOf(connection) !== HOOK_CAPABILITY.GRANTED) {
    // Reading a hook needs the same scope as writing one. Without it we cannot
    // find out, and cannot-find-out is UNKNOWN, not absent.
    return {
      checked: false,
      present: "unknown",
      outcome: WEBHOOK_PRESENCE_OUTCOME.REFUSED,
      checked_at: null,
      reason: hookCapabilityReason(connection),
    };
  }

  let res;
  try {
    res = await githubGetRepoHook(token, fullName, hookId, { fetchImpl });
  } catch (e) {
    // A rate limit is not a revocation and an error is not an absence. Record
    // nothing; the last real measurement stands, with its own timestamp.
    return {
      checked: false,
      present: "unknown",
      outcome: WEBHOOK_PRESENCE_OUTCOME.UNREACHABLE,
      checked_at: null,
      status: e?.status ?? null,
      reason: `could not reach GitHub to check the webhook: ${e?.message || String(e)}`,
    };
  }

  if (res.found) {
    await stampRepository(sr, repository, {
      webhook_present_on_github: "yes",
      webhook_checked_at: at,
      webhook_check_source: "probe",
    });
    return {
      checked: true,
      present: "yes",
      outcome: WEBHOOK_PRESENCE_OUTCOME.PRESENT,
      checked_at: at,
      hook: res.hook,
    };
  }

  // 404 on the hook. Corroborate before calling it gone.
  let hooks;
  try {
    hooks = await githubListRepoHooks(token, fullName, { fetchImpl });
  } catch (e) {
    if (e?.status === 404) {
      // Both the hook and the whole hook list are hidden from this credential.
      // That is GitHub saying "not yours to administer", not "not there".
      return {
        checked: false,
        present: "unknown",
        outcome: WEBHOOK_PRESENCE_OUTCOME.REFUSED,
        checked_at: null,
        status: 404,
        reason: `GitHub will not show ${fullName}'s webhooks to this connection. The account `
          + "most likely no longer administers the repository — which is a permission answer, "
          + "not evidence that the hook was removed.",
      };
    }
    return {
      checked: false,
      present: "unknown",
      outcome: WEBHOOK_PRESENCE_OUTCOME.UNREACHABLE,
      checked_at: null,
      status: e?.status ?? null,
      reason: `GitHub did not return the webhook, and the hook list could not be read to `
        + `corroborate it: ${e?.message || String(e)}`,
    };
  }

  const stillListed = (hooks || []).some((h) => h && String(h.id) === String(hookId));
  if (stillListed) {
    // The single-hook read 404'd but the list has it. Believe the list — and
    // never turn a disagreement between two GitHub reads into an absence.
    await stampRepository(sr, repository, {
      webhook_present_on_github: "yes",
      webhook_checked_at: at,
      webhook_check_source: "probe",
    });
    return {
      checked: true,
      present: "yes",
      outcome: WEBHOOK_PRESENCE_OUTCOME.PRESENT,
      checked_at: at,
      hook: (hooks || []).find((h) => String(h.id) === String(hookId)) || null,
    };
  }

  await stampRepository(sr, repository, {
    webhook_present_on_github: "no",
    webhook_checked_at: at,
    webhook_check_source: "probe",
    // Someone deleted it. "installed" is no longer true of the world.
    webhook_install_state: WEBHOOK_INSTALL_STATE.UNKNOWN,
  });
  return {
    checked: true,
    present: "no",
    outcome: WEBHOOK_PRESENCE_OUTCOME.ABSENT,
    checked_at: at,
    hook: null,
  };
}

/* ── making presence fresh, without making a rate limit look like an absence ──
 *
 * `checkRepoWebhook` was on-demand only, so `hook_present_on_github` read
 * `unknown` indefinitely and the freshest evidence most repos would ever have
 * was the stamp written at install time — a record of an intention, not a fact
 * about now.
 *
 * The reason nobody added a caller was correct and still holds: a health page
 * that calls GitHub on every render reports a rate limit as a missing hook. So
 * the caller is not the render. It is a sweep — invoked on a cadence, bounded
 * in how much it may ask, and structured so that the failure modes it will
 * actually meet cannot produce a false absence:
 *
 *   - it only looks at repos whose answer is already stale, so a fresh answer
 *     costs nothing and a busy workspace does not re-ask about everything;
 *   - it spends at most `budget` GitHub calls per run, so one sweep cannot
 *     become a rate limit for the founder's own missions;
 *   - the first `unreachable` on a credential quarantines that credential for
 *     the rest of the run. Rate limits are per-credential and per-hour: the
 *     second call in a limited window is guaranteed to fail too, and N failures
 *     read like an outage where there is one;
 *   - and only `absent` — GitHub answering, corroborated — ever writes "no".
 */

/** Default GitHub calls one sweep may spend. Deliberately small. */
export const WEBHOOK_SWEEP_DEFAULT_BUDGET = 5;

/**
 * Re-measure the presence of hooks whose recorded answer has gone stale.
 *
 * @param {object} sr
 * @param {{
 *   repositories: object[],
 *   resolveConnection: (repo: object) => Promise<{ connection: object, token: string }|null>,
 *   now?: Date, nowMs?: number, budget?: number, ttlMs?: number,
 *   fetchImpl?: typeof fetch, refreshScopes?: boolean, entity?: object,
 *   scanTruncated?: boolean|null,
 * }} opts `resolveConnection` is injected rather than read here because
 *   decrypting a credential is the caller's business and this module must stay
 *   testable without one.
 *
 *   `scanTruncated` is the caller stating whether `repositories` is everything
 *   there was. It defaults to `null` — UNKNOWN — because a caller that did not
 *   say has not said "no", and a sweep that quietly assumed it had seen the
 *   whole estate would report a partial pass as a complete one. See `complete`.
 */
export async function sweepRepoWebhooks(sr, {
  repositories = [],
  resolveConnection,
  now,
  nowMs,
  budget = WEBHOOK_SWEEP_DEFAULT_BUDGET,
  ttlMs = WEBHOOK_PRESENCE_STALE_MS,
  fetchImpl,
  refreshScopes = true,
  entity,
  scanTruncated = null,
} = {}) {
  const at = now instanceof Date ? now : new Date();
  const clock = Number.isFinite(nowMs) ? nowMs : at.getTime();
  const cap = Math.max(0, Number(budget) || 0);

  const tally = {
    considered: repositories.length,
    eligible: 0,
    checked: 0,
    present: 0,
    absent: 0,
    refused: 0,
    unreachable: 0,
    skipped_fresh: 0,
    skipped_no_hook: 0,
    skipped_no_connection: 0,
    skipped_quarantined: 0,
    skipped_budget: 0,
    scopes_learned: 0,
    budget: cap,
    swept_at: at.toISOString(),
    /* Was the list handed in everything there was? `null` where the caller did
     * not say. Not `false` — "nobody told me" is not "no". */
    scan_truncated: scanTruncated === true ? true : scanTruncated === false ? false : null,
  };
  const results = [];
  /** Credentials that already failed once this run. */
  const quarantined = new Set();
  /** Credentials whose scopes have already been read from GitHub this run. */
  const scopesAsked = new Set();

  for (const repo of repositories) {
    const full_name = normalizeRepo(repo?.full_name) || repo?.full_name || null;

    if (!repo?.webhook_hook_id) {
      // No handle to look up. Not staleness, and not something a probe fixes.
      tally.skipped_no_hook += 1;
      continue;
    }
    if (!webhookPresenceIsStale(repo, clock, ttlMs)) {
      tally.skipped_fresh += 1;
      continue;
    }
    tally.eligible += 1;

    if (tally.checked >= cap) {
      // Out of budget. The repo stays stale and SAYS it is stale — which is the
      // honest state, and different from having been checked and found missing.
      tally.skipped_budget += 1;
      results.push({ full_name, outcome: "skipped_budget" });
      continue;
    }

    const resolved = await (typeof resolveConnection === "function"
      ? resolveConnection(repo).catch(() => null)
      : Promise.resolve(null));
    if (!resolved?.connection || !resolved?.token) {
      tally.skipped_no_connection += 1;
      results.push({
        full_name,
        outcome: "skipped_no_connection",
        reason: "the GitHub connection this repo was registered under is gone — we cannot ask.",
      });
      continue;
    }

    const credential = String(resolved.connection.id ?? full_name);
    if (quarantined.has(credential)) {
      tally.skipped_quarantined += 1;
      results.push({
        full_name,
        outcome: "skipped_quarantined",
        reason: "an earlier call on this same GitHub credential could not be completed this run.",
      });
      continue;
    }

    /* Ask GitHub what this credential carries before asking it to act. A
     * connection that already holds admin:repo_hook learns it here and becomes
     * checkable without a founder action; one that does not stays refused.
     *
     * Once per credential, not once per repository. Scopes are a property of
     * the token, so twenty repos on one connection asking twenty times would
     * double this sweep's cost against the very rate limit the budget exists to
     * stay under — and would spend it re-reading an answer that cannot have
     * changed between two calls in the same loop. */
    let learned = null;
    if (refreshScopes && !scopesAsked.has(credential)) {
      scopesAsked.add(credential);
      learned = await refreshGrantedScopes(
        entity || sr?.entities?.GitConnection,
        resolved.connection,
        resolved.token,
        { fetchImpl },
      );
      if (learned.outcome === SCOPE_LEARN_OUTCOME.UNREACHABLE) {
        // We could not even ask who we are. Do not spend the probe.
        quarantined.add(credential);
        tally.unreachable += 1;
        tally.checked += 1;
        results.push({ full_name, outcome: "unreachable", reason: learned.reason });
        continue;
      }
      if (learned.changed) tally.scopes_learned += 1;
    }

    const check = await checkRepoWebhook(sr, {
      connection: resolved.connection,
      token: resolved.token,
      repository: repo,
      fetchImpl,
      now: at,
    });
    tally.checked += 1;

    if (check.outcome === WEBHOOK_PRESENCE_OUTCOME.PRESENT) tally.present += 1;
    else if (check.outcome === WEBHOOK_PRESENCE_OUTCOME.ABSENT) tally.absent += 1;
    else if (check.outcome === WEBHOOK_PRESENCE_OUTCOME.REFUSED) tally.refused += 1;
    else if (check.outcome === WEBHOOK_PRESENCE_OUTCOME.UNREACHABLE) {
      tally.unreachable += 1;
      quarantined.add(credential);
    }

    results.push({
      full_name,
      outcome: check.outcome,
      present: check.present,
      checked_at: check.checked_at,
      ...(check.reason ? { reason: check.reason } : {}),
      ...(learned && learned.changed
        ? { granted_scopes: learned.granted_scopes, gained_hook_scope: learned.gained_hook_scope }
        : {}),
    });
  }

  /* ── did this sweep actually reach everything? ──────────────────────────────
   *
   * A cap that is silent is how a partial answer becomes a confident one. The
   * counts above already say WHY each repo was not reached, but a caller has to
   * add five of them up to learn THAT one was not — and a caller that forgets
   * reads a run which probed two of forty as a clean bill of health.
   *
   * So the sweep states it once, in the shape `missions_truncated` and
   * `hours_is_floor` already use in this repository: a single field the reader
   * cannot miss, and UNKNOWN where it is unknown.
   *
   *   unreached  eligible repos this run ended with no fresh answer for — out
   *              of budget, on a quarantined credential, no credential at all,
   *              or asked and could not find out. NOT `absent`: an absence is
   *              an answer.
   *   complete   true  — every eligible repo answered, and the caller confirmed
   *                      the list it handed in was the whole estate
   *              false — something was left unreached, or the list was cut short
   *              null  — nothing was left unreached in what we were GIVEN, and
   *                      nobody said whether that was everything
   *
   * `null` is deliberately not `true`. The workspace action reads 100 repo rows
   * and does not say so; until it does, a sweep on that path can honestly say
   * "I finished what I was handed" and must not say "I finished".
   */
  const unreached = tally.skipped_budget
    + tally.skipped_quarantined
    + tally.skipped_no_connection
    + tally.unreachable;
  const complete = unreached > 0 || tally.scan_truncated === true
    ? false
    : tally.scan_truncated === false
      ? true
      : null;

  return { ...tally, unreached, complete, results };
}

/* ── putting the sweep on a clock, and the arithmetic behind the cadence ──────
 *
 * `sweepRepoWebhooks` was written, tested, and then deliberately left with no
 * caller, because choosing when it runs means choosing how much of the
 * FOUNDER'S OWN GitHub rate limit a health field is allowed to eat. That limit
 * is shared with `register_repo`, the OAuth flows and the webhook receiver — a
 * sweep that competes with them can make the product's primary functions fail
 * in order to keep a freshness band green. So the cadence is argued here rather
 * than assumed.
 *
 * THE CADENCE IS NOT WHAT GOVERNS THE SPEND. The staleness TTL is. A repo is
 * eligible only once its answer is older than `WEBHOOK_PRESENCE_STALE_MS` (24h),
 * and the moment it is probed it is fresh again and costs nothing for another
 * day. So N repos cost at most N probes per 24 hours no matter how often this
 * runs. Invoking it four times an hour instead of once a day changes how
 * quickly a stale answer becomes fresh; it does not change the bill.
 *
 * WHAT THE CADENCE DOES GOVERN IS THE BURST, and that is what `budget` caps: at
 * most `budget` probes in one run, each one `GET /repos/{r}/hooks/{id}` plus a
 * second call only where a 404 needs corroborating, plus at most one `GET /user`
 * per credential per run for scope learning.
 *
 * AND WHEN NOTHING IS STALE IT COSTS ZERO GITHUB CALLS — one Repository query
 * and a timestamp comparison per row. That is the property that makes running
 * on every tick affordable rather than merely defensible.
 *
 * The scale, stated relative to something already in this file rather than to a
 * number from GitHub's documentation that nothing here has measured: a full
 * day's sweep of N repositories spends about what `ensureRepoWebhook` spends
 * registering N repositories once. Registering a repo is a thing a founder does
 * without anyone calling it a rate-limit risk.
 *
 * WHERE IT RUNS. On `advance`'s unscoped tick, LAST, after missions and after
 * the objectives — the same clock the rest of the company runs on, for the
 * reason `super-agent-tick.js` gives for living there: a second scheduler is a
 * second thing to notice has stopped. Running last means that when the tick's
 * five minutes are consumed by real work, the sweep is what does not happen —
 * which is the correct priority, and degrades to a stale answer that SAYS it is
 * stale rather than to a mission that did not advance.
 */

/**
 * How many active Repository rows one tick's scan reads.
 *
 * Not a budget — the GitHub budget is `budget` — but a bound on the entity read,
 * and therefore a place a silent cap could hide. It is read as `cap + 1` so that
 * "there were more than this" is OBSERVED, and reported as `scan_truncated`.
 */
export const WEBHOOK_SWEEP_SCAN_CAP = 200;

/**
 * Interleave rows by workspace so one tenant cannot spend the whole budget.
 *
 * The scan is ordered by `-created_date`, which has nothing to do with whose
 * repos they are. Without this, a tenant holding the newest two hundred repos
 * would absorb every probe of every sweep and a second tenant's hook would stay
 * `unknown` forever — the same starvation `diversifyObjectives` exists to stop,
 * one floor down. Reorders; never drops.
 */
export function roundRobinByWorkspace(rows = []) {
  const byWorkspace = new Map();
  for (const r of rows) {
    const key = r?.workspace_id || "__none__";
    if (!byWorkspace.has(key)) byWorkspace.set(key, []);
    byWorkspace.get(key).push(r);
  }
  const queues = [...byWorkspace.values()];
  const out = [];
  let i = 0;
  while (queues.some((q) => q.length)) {
    const q = queues[i % queues.length];
    if (q.length) out.push(q.shift());
    i++;
  }
  return out;
}

/**
 * The sweep, on the tick: scan every tenant's active repositories, and
 * re-measure the ones whose answer has gone stale.
 *
 * Service-role and cross-tenant, which is why the credential is resolved here
 * rather than handed in: tenancy has to be re-checked against the live
 * `GitConnection` row, because `connection_id` is a stored string and a
 * credential belonging to another workspace must read as NO credential — never
 * as one worth trying.
 *
 * @param {object} sr service-role client
 * @param {{ now?: Date, nowMs?: number, budget?: number, ttlMs?: number,
 *   scanCap?: number, fetchImpl?: typeof fetch, refreshScopes?: boolean }} [opts]
 */
export async function sweepDueRepoWebhooks(sr, {
  now,
  nowMs,
  budget = WEBHOOK_SWEEP_DEFAULT_BUDGET,
  ttlMs = WEBHOOK_PRESENCE_STALE_MS,
  scanCap = WEBHOOK_SWEEP_SCAN_CAP,
  fetchImpl,
  refreshScopes = true,
} = {}) {
  if (typeof sr?.entities?.Repository?.filter !== "function") {
    // Not "nothing is stale" — we could not look. Says so.
    return { available: false, reason: "no Repository entity on this client — nothing was swept" };
  }
  const at = now instanceof Date ? now : new Date();
  const clock = Number.isFinite(nowMs) ? nowMs : at.getTime();
  const cap = Math.max(0, Number(scanCap) || 0);

  const scanned = await sr.entities.Repository
    .filter({ status: "active" }, "-created_date", cap + 1)
    .catch(() => null);
  if (!Array.isArray(scanned)) {
    return {
      available: false,
      reason: "the repository scan failed — nothing was swept and nothing was concluded",
    };
  }
  const scan_truncated = scanned.length > cap;
  const rows = scan_truncated ? scanned.slice(0, cap) : scanned;

  /* One decrypt per credential, not per repository, and the result is cached
   * even when it is `null`: a connection that is gone stays gone for the rest
   * of this run, and re-reading the row to be told so again is a database call
   * spent learning nothing. */
  const credentials = new Map();

  const sweep = await sweepRepoWebhooks(sr, {
    repositories: roundRobinByWorkspace(rows),
    budget,
    ttlMs,
    fetchImpl,
    refreshScopes,
    now: at,
    nowMs: clock,
    scanTruncated: scan_truncated,
    async resolveConnection(repo) {
      const key = `${repo?.workspace_id || ""}:${repo?.connection_id || ""}`;
      if (credentials.has(key)) return credentials.get(key);
      let resolved = null;
      try {
        const conn = typeof sr?.entities?.GitConnection?.get === "function"
          ? await sr.entities.GitConnection.get(repo.connection_id).catch(() => null)
          : null;
        if (conn && conn.workspace_id === repo?.workspace_id && conn.status === "active") {
          const { token } = await decryptAndUpgradeGitToken(
            sr.entities.GitConnection,
            conn,
            gitConnectionTokenContext(conn),
          );
          if (token) resolved = { connection: conn, token };
        }
      } catch {
        resolved = null;
      }
      credentials.set(key, resolved);
      return resolved;
    },
  });

  return { available: true, scanned: rows.length, scan_cap: cap, ...sweep };
}

/* ── verifying a delivery against the right tenant's secret ───────────────────
 *
 * The secret used to be one global value. A shared secret makes a per-workspace
 * hook impossible, and worse: one tenant's leaked secret forges another
 * tenant's events, because a forged body naming any repository would verify.
 *
 * Now each workspace holds its own, and the candidates for a delivery are only
 * the workspaces that actually registered the repository the delivery names.
 * The operator's `GITHUB_WEBHOOK_SECRET` remains as a last candidate so
 * env-allowlisted repos and the harness keep working.
 */

/**
 * @returns {Promise<{ workspace_id: string|null, secret: string, source: "workspace"|"operator_env" }[]>}
 */
export async function resolveWebhookSecretCandidates(sr, repoFullName) {
  const out = [];
  const seen = new Set();
  const name = normalizeRepo(repoFullName);

  if (name && typeof sr?.entities?.Workspace?.get === "function") {
    const rows = await findActiveReposByFullName(sr, name).catch(() => []);
    for (const row of rows || []) {
      const wsId = row?.workspace_id;
      if (!wsId || seen.has(String(wsId))) continue;
      seen.add(String(wsId));
      const ws = await sr.entities.Workspace.get(wsId).catch(() => null);
      if (!ws) continue;
      const secret = await loadWorkspaceWebhookSecret(ws).catch(() => null);
      if (secret) out.push({ workspace_id: String(ws.id), secret, source: "workspace" });
    }
  }

  const env = githubWebhookSecret();
  if (env) out.push({ workspace_id: null, secret: env, source: "operator_env" });
  return out;
}

/**
 * Verify a delivery.
 *
 * `repoFullName` comes from parsing the body BEFORE the signature is checked,
 * which is safe and unavoidable for multi-tenant routing: the name only selects
 * which secrets to try. A forged body naming someone else's repository selects
 * that workspace's secret — which the forger does not hold — and fails. Nothing
 * downstream of this function runs on an unverified body.
 *
 * @returns {Promise<{ ok: boolean, workspace_id: string|null, source: string|null, candidates: number }>}
 */
export async function verifyGitHubWebhookDelivery(sr, { rawBody, signatureHeader, repoFullName }) {
  const candidates = await resolveWebhookSecretCandidates(sr, repoFullName);
  for (const cand of candidates) {
    if (await verifyGitHubWebhookSignature(rawBody, signatureHeader, cand.secret)) {
      return {
        ok: true,
        workspace_id: cand.workspace_id,
        source: cand.source,
        candidates: candidates.length,
      };
    }
  }
  return { ok: false, workspace_id: null, source: null, candidates: candidates.length };
}

/**
 * Record that a verified delivery arrived for this repository.
 *
 * This is what makes "is anything actually reaching us?" a measured question.
 * A configured hook proves an intention; a stamped `webhook_last_event_at`
 * proves the wire.
 */
export async function recordWebhookDelivery(sr, repoFullName, { eventType, now } = {}) {
  if (typeof sr?.entities?.Repository?.update !== "function") return 0;
  const at = (now instanceof Date ? now : new Date()).toISOString();
  const rows = await findActiveReposByFullName(sr, repoFullName).catch(() => []);
  let stamped = 0;
  for (const row of rows || []) {
    if (!row?.id) continue;
    const ok = await stampRepository(sr, row, {
      webhook_last_event_at: at,
      webhook_last_event_type: eventType ? String(eventType).slice(0, 40) : null,
      webhook_event_count: Number(row.webhook_event_count || 0) + 1,
    });
    if (ok) stamped += 1;
  }
  return stamped;
}
