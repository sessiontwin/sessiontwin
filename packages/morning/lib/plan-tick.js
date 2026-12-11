/**
 * PROPOSE A PLAN FOR AN OBJECTIVE THAT HAS NONE — ON THIS MAC, FOR THEM TO APPROVE.
 *
 * `objective-plan.js` could already decompose an objective into 2–12 validated
 * steps through their own `claude`, and nothing called it: an objective with no
 * founder-written plan still became one mission, "Advance objective: …".
 *
 * Founder's rulings, 2026-09-23/24: Claude on the company's Mac plans (them
 * subscription, not ours), and the user approves the plan before any of it runs.
 * So this tick only PROPOSES:
 *
 *   1. `objectives_to_plan` — open objectives with no plan, no proposal, no
 *      decision and no mission of their own (the plane decides eligibility);
 *   2. `proposePlan` — the existing planner, unchanged, with its own floor;
 *   3. `propose_plan` — the plane validates again, stores a PROPOSAL beside the
 *      plan and raises one approval. Only their answer makes it the plan.
 *
 * WHEN: only on an idle cycle (planning holds `claude` for up to 90 s and must
 * never delay a claimed mission), at most one objective per cycle, at most once
 * a minute, and at most twice per objective an hour apart — a planner that
 * keeps failing on one objective must not spend their subscription every cycle.
 *
 * ON BY DEFAULT HERE, OFF IN THE LIBRARY. `objective-plan.js`'s `planEnabled`
 * stays off by default (its own test pins that); the founder turned planning on
 * for the worker, so this tick passes MORNING_PLAN=1 unless the operator set
 * MORNING_PLAN=0, which turns it off.
 *
 * Fails soft: every failure is a line for the watch log and a return value,
 * never a thrown error into the loop.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { morningHome } from "./paths.js";
import { loadCloudConfig, cloudTimeoutMs } from "./cloud.js";
import { planeBaseFor } from "./plane.js";
import { proposePlan } from "./objective-plan.js";
import { resolveRepoIdentity } from "./repo.js";

export const PLAN_TICK_MIN_INTERVAL_MS = 60_000;
export const PLAN_RETRY_AFTER_MS = 60 * 60_000;
export const PLAN_MAX_ATTEMPTS = 2;

export function planTickEnabled(env = process.env) {
  return String(env.MORNING_PLAN ?? "") !== "0";
}

export function planJournalPath() {
  return join(morningHome(), "plans.json");
}

function readJournal(path) {
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    return j && typeof j === "object" ? { last_tick_ms: 0, objectives: {}, ...j } : { last_tick_ms: 0, objectives: {} };
  } catch {
    return { last_tick_ms: 0, objectives: {} };
  }
}

/* Written to a temp file and renamed over: several `morning watch` processes
 * (one per repo) share this file, and a torn read parsed as empty would reset
 * the attempt counts that cap what planning spends (review 2026-09-24). That
 * prevents torn reads only; `updateJournal` below prevents lost updates. */
function writeJournal(path, j) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

/* Read-modify-write against the file as it is NOW, never against a copy read
 * before an await. A copy held across the planner (up to 90 s) and
 * propose_plan was renamed over the attempts another watch recorded meanwhile,
 * and the per-objective cap stopped holding (audit F260). `change` returning
 * false writes nothing. */
function updateJournal(path, change) {
  const j = readJournal(path);
  if (!j.objectives || typeof j.objectives !== "object") j.objectives = {};
  if (change(j) === false) return j;
  writeJournal(path, j);
  return j;
}

function planCredential(env = process.env) {
  const cfg = loadCloudConfig(env);
  const token = String(cfg?.token || "").trim();
  const workspaceId = String(cfg?.workspace_id || "").trim();
  if (!token || !workspaceId) return null;
  // No plane in the link or the configuration: nowhere to send it (lib/plane.js).
  const base = planeBaseFor(cfg, env);
  if (!base) return null;
  return { token, workspaceId, url: `${base}/workspace` };
}

async function post(fetchImpl, credential, body, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(credential.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential.token}` },
      body: JSON.stringify({ workspace_id: credential.workspaceId, ...body }),
      signal: ctl.signal,
    });
    const data = await res.json().catch(() => null);
    if (!data) return { ok: false, status: res.status, error: `HTTP ${res.status} with no readable body` };
    if (!res.ok || data.error) return { ok: false, status: res.status, error: String(data.error || `HTTP ${res.status}`) };
    return { ok: true, status: res.status, data };
  } catch (err) {
    return { ok: false, status: null, error: err?.name === "AbortError" ? "timed out" : (err?.message || String(err)) };
  } finally {
    clearTimeout(t);
  }
}

/**
 * @returns {Promise<{ran: boolean, why?: string, proposed?: {objective_id: string, approval_id: string, steps: number},
 *                    refused?: {objective_id: string, reason: string}, error?: string}>}
 */
export async function planTick({
  repo,
  idle,
  env = process.env,
  credential = planCredential(env),
  fetchImpl = globalThis.fetch,
  timeoutMs = cloudTimeoutMs(env),
  propose = proposePlan,
  journalPath = planJournalPath(),
  nowMs = Date.now(),
} = {}) {
  if (!planTickEnabled(env)) return { ran: false, why: "MORNING_PLAN=0" };
  if (!idle) return { ran: false, why: "a mission is running" };
  if (!credential) return { ran: false, why: "not linked" };
  let cooling = false;
  updateJournal(journalPath, (j) => {
    if (nowMs - Number(j.last_tick_ms || 0) < PLAN_TICK_MIN_INTERVAL_MS) {
      cooling = true;
      return false;
    }
    j.last_tick_ms = nowMs;
    return true;
  });
  if (cooling) return { ran: false, why: "cooldown" };

  const listed = await post(fetchImpl, credential, { action: "objectives_to_plan" }, timeoutMs);
  if (!listed.ok) return { ran: true, error: `objectives_to_plan: ${listed.error}` };
  const candidates = Array.isArray(listed.data?.objectives) ? listed.data.objectives : [];
  // Chosen from the journal as it is after that await, and recorded in the
  // same read-modify-write, so an attempt another watch made meanwhile counts.
  let due = null;
  updateJournal(journalPath, (j) => {
    due = candidates.find((o) => {
      const rec = j.objectives[o.id];
      if (!rec) return true;
      if (Number(rec.attempts || 0) >= PLAN_MAX_ATTEMPTS) return false;
      return nowMs - Number(rec.last_ms || 0) >= PLAN_RETRY_AFTER_MS;
    });
    if (!due) return false;
    const rec = j.objectives[due.id] || { attempts: 0 };
    j.objectives[due.id] = { attempts: Number(rec.attempts || 0) + 1, last_ms: nowMs };
    return true;
  });
  // `truncated`: the plane stopped scanning before its rows ran out, so an
  // empty list is "none among those it read", not "none" (audit F201).
  if (!due) {
    return {
      ran: true,
      why: candidates.length
        ? "every objective waiting was already tried"
        : listed.data?.truncated
          ? "no objective the plane scanned needs a plan — it did not read them all"
          : "no objective needs a plan",
    };
  }

  const plan = propose({
    statement: String(due.statement || ""),
    repo: repo ? resolveRepoIdentity(repo) : "",
    env: { ...env, MORNING_PLAN: "1" },
  });
  if (!plan?.ok) return { ran: true, refused: { objective_id: due.id, reason: String(plan?.reason || "no plan") } };

  const sent = await post(fetchImpl, credential, { action: "propose_plan", objective_id: due.id, plan: plan.plan }, timeoutMs);
  if (!sent.ok) return { ran: true, error: `propose_plan: ${sent.error}` };
  updateJournal(journalPath, (j) => {
    j.objectives[due.id] = { ...j.objectives[due.id], proposed: true, approval_id: sent.data.approval_id };
  });
  return { ran: true, proposed: { objective_id: due.id, approval_id: String(sent.data.approval_id), steps: Number(sent.data.steps) } };
}

export function planTickLine(r) {
  if (!r?.ran) return null;
  if (r.proposed) {
    return `  ✎ proposed a ${r.proposed.steps}-step plan for objective ${r.proposed.objective_id} — waiting for them in Needs You (approval ${r.proposed.approval_id})`;
  }
  if (r.refused) return `  ✎ no plan proposed for objective ${r.refused.objective_id}: ${r.refused.reason} — it runs as one mission, as before`;
  if (r.error) return `  ✎ planning skipped: ${r.error}`;
  return null;
}
