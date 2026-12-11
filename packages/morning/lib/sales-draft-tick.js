/**
 * THE SALES EMPLOYEE'S DRAFTING, ON AN IDLE MAC — PROPOSED, NEVER SENT.
 *
 * The same shape as lib/plan-tick.js, for the Sales employee:
 *
 *   1. `sales_draft_work` — the plane names one batch of leads that need a
 *      first email or a follow-up, with the offer, their name and company and
 *      the unsubscribe line. No email address travels (lib/sales-draft.js).
 *   2. `proposeSalesDrafts` — their own `claude` writes one short email per
 *      lead; under --demo the scripted drafter (demo/sales-drafter.js) does,
 *      with no model and no key. A deterministic floor drops what fails.
 *   3. `sales_draft_submit` — the plane checks every draft again and raises
 *      ONE card in Needs You. Silence on that card sends nothing. Only them yes
 *      turns a draft into an email, sent from their Gmail by the plane.
 *
 * Nothing in this file or anything it calls can send an email.
 *
 * WHEN: idle cycles only (drafting holds `claude` for up to 90 s and a
 * claimed mission must never wait on it), at most once a minute across every
 * `morning watch` on this Mac, and at most twice an hour per objective — a
 * drafter that keeps failing on one objective must not spend their subscription
 * every cycle. The journal is MORNING_HOME/sales-drafts.json, written by temp
 * file and rename, read-modify-written against the file as it is now (the
 * plan journal's two scars, audit F260 and review 2026-09-24).
 *
 * ON BY DEFAULT. MORNING_SALES=0 turns it off.
 *
 * Fails soft: every failure is a return value and a line for the watch log,
 * never a thrown error into the loop. A plane refusal is reported with the
 * plane's own sentence.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { morningHome } from "./paths.js";
import { loadCloudConfig, cloudTimeoutMs } from "./cloud.js";
import { planeBaseFor } from "./plane.js";
import { proposeSalesDrafts, runSalesDrafter } from "./sales-draft.js";
import { runScriptedSalesDrafter } from "../demo/sales-drafter.js";

export const SALES_TICK_MIN_INTERVAL_MS = 60_000;
export const SALES_OBJECTIVE_WINDOW_MS = 60 * 60_000;
export const SALES_MAX_ATTEMPTS_PER_WINDOW = 2;

export function salesTickEnabled(env = process.env) {
  return String(env.MORNING_SALES ?? "") !== "0";
}

export function salesJournalPath() {
  return join(morningHome(), "sales-drafts.json");
}

function readJournal(path) {
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    return j && typeof j === "object" ? { last_tick_ms: 0, objectives: {}, ...j } : { last_tick_ms: 0, objectives: {} };
  } catch {
    return { last_tick_ms: 0, objectives: {} };
  }
}

function writeJournal(path, j) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

function updateJournal(path, change) {
  const j = readJournal(path);
  if (!j.objectives || typeof j.objectives !== "object") j.objectives = {};
  if (change(j) === false) return j;
  writeJournal(path, j);
  return j;
}

export function salesCredential(env = process.env) {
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
    if (!res.ok || data.error) return { ok: false, status: res.status, error: String(data.error || `HTTP ${res.status}`), data };
    return { ok: true, status: res.status, data };
  } catch (err) {
    return { ok: false, status: null, error: err?.name === "AbortError" ? "timed out" : (err?.message || String(err)) };
  } finally {
    clearTimeout(t);
  }
}

/** A failed POST: a refusal when the plane answered, an error when it did not. */
function failed(action, r) {
  return r.status
    ? { ran: true, refused: { action, status: r.status, reason: r.error } }
    : { ran: true, error: `${action}: ${r.error}` };
}

/**
 * @returns {Promise<{ran: boolean, why?: string, reason?: string|null,
 *   submitted?: {objective_id: string, step: string, drafter: string, drafts: number, approval_id: string|null,
 *                batch_id: string|null, dropped: {lead_id: string, reason: string}[],
 *                plane_refused: {lead_id: string, reason: string}[], neutral?: true},
 *   declined?: {objective_id: string, reason: string},
 *   refused?: {action: string, status: number, reason: string}, error?: string}>}
 */
export async function salesDraftTick({
  idle,
  demo = false,
  env = process.env,
  credential = salesCredential(env),
  fetchImpl = globalThis.fetch,
  timeoutMs = cloudTimeoutMs(env),
  propose = proposeSalesDrafts,
  run = demo ? runScriptedSalesDrafter : runSalesDrafter,
  journalPath = salesJournalPath(),
  nowMs = Date.now(),
  ignoreCooldown = false,
} = {}) {
  if (!salesTickEnabled(env)) return { ran: false, why: "MORNING_SALES=0" };
  if (!idle) return { ran: false, why: "a mission is running" };
  if (!credential) return { ran: false, why: "not linked" };
  let cooling = false;
  updateJournal(journalPath, (j) => {
    if (!ignoreCooldown && nowMs - Number(j.last_tick_ms || 0) < SALES_TICK_MIN_INTERVAL_MS) {
      cooling = true;
      return false;
    }
    j.last_tick_ms = nowMs;
    return true;
  });
  if (cooling) return { ran: false, why: "cooldown" };

  const listed = await post(fetchImpl, credential, { action: "sales_draft_work" }, timeoutMs);
  if (!listed.ok) return failed("sales_draft_work", listed);
  const work = listed.data?.work;
  if (!work || typeof work !== "object" || !Array.isArray(work.leads) || work.leads.length === 0) {
    return { ran: true, ...nothingToDraft(listed.data) };
  }
  const objectiveId = String(work.objective_id || "").trim();
  if (!objectiveId) return { ran: true, error: "sales_draft_work: the work names no objective" };

  let capped = false;
  updateJournal(journalPath, (j) => {
    const rec = j.objectives[objectiveId] || {};
    const recent = (Array.isArray(rec.attempts_ms) ? rec.attempts_ms : [])
      .map(Number)
      .filter((t) => Number.isFinite(t) && nowMs - t < SALES_OBJECTIVE_WINDOW_MS);
    if (recent.length >= SALES_MAX_ATTEMPTS_PER_WINDOW) {
      capped = true;
      return false;
    }
    j.objectives[objectiveId] = { ...rec, attempts_ms: [...recent, nowMs] };
    return true;
  });
  if (capped) {
    return { ran: true, why: `objective ${objectiveId} was already drafted for twice in the last hour` };
  }

  const drafter = demo ? "script" : "claude";
  const proposed = await propose({ work, run, env });
  if (!proposed?.ok) {
    return { ran: true, declined: { objective_id: objectiveId, reason: String(proposed?.reason || "no drafts") } };
  }

  const step = work.step === "follow_up" ? "follow_up" : "first";
  const submit = (drafts) => post(fetchImpl, credential, {
    action: "sales_draft_submit",
    objective_id: objectiveId,
    step,
    drafter,
    ...(work.work_id !== undefined && work.work_id !== null ? { work_id: String(work.work_id) } : {}),
    drafts: drafts.map((d) => ({ lead_id: d.lead_id, subject: d.subject, body: d.body })),
  }, timeoutMs);
  let chosen = proposed;
  let sent = await submit(chosen.drafts);
  let neutral = false;
  /* THE PLANE'S OWN FALLBACK, UNDER --demo ONLY. The plane's template keeps an
   * optional part (greeting, the lead's company, the offer's title and
   * description) only where its check passes it, and falls back to a neutral
   * draft. This worker cannot run that check, so when the plane refuses EVERY
   * scripted draft on its check — a 422 that stored nothing — it submits once
   * more in the neutral form the plane falls back to. Never for their Claude's
   * drafts: a refused model draft is reported, not rewritten by a script. */
  if (!sent.ok && demo && sent.status === 422 && sent.data?.reason === "draft_refused_by_check") {
    const retry = await propose({ work, run: runNeutral, env });
    if (retry?.ok) {
      chosen = retry;
      neutral = true;
      sent = await submit(chosen.drafts);
    }
  }
  if (!sent.ok) return failed("sales_draft_submit", sent);
  const approvalId = sent.data?.approval_id ? String(sent.data.approval_id) : null;
  const batchId = sent.data?.batch_id ? String(sent.data.batch_id) : null;
  updateJournal(journalPath, (j) => {
    j.objectives[objectiveId] = { ...j.objectives[objectiveId], last_submitted_ms: nowMs, approval_id: approvalId };
  });
  /* The card carries what the plane ACCEPTED, which can be fewer than were
   * submitted: the plane names each draft its check refused. */
  const planeRefused = (Array.isArray(sent.data?.refused) ? sent.data.refused : [])
    .map((x) => ({ lead_id: String(x?.lead_id ?? ""), reason: String(x?.reason || "refused") }));
  const onCard = Array.isArray(sent.data?.accepted) ? sent.data.accepted.length : chosen.drafts.length;
  return {
    ran: true,
    submitted: {
      objective_id: objectiveId,
      step,
      drafter,
      drafts: onCard,
      approval_id: approvalId,
      batch_id: batchId,
      dropped: chosen.dropped || [],
      plane_refused: planeRefused,
      ...(neutral ? { neutral: true } : {}),
    },
  };
}

/** The scripted drafter in the neutral form (demo/sales-drafter.js). */
function runNeutral(prompt, opts = {}) {
  return runScriptedSalesDrafter(prompt, { ...opts, neutral: true });
}

/**
 * The plane answered `work: null`. It says why (`reason`, `why` — e.g.
 * no_offer, "The founder has not written their offer yet."), and that sentence
 * is what the user is shown: "no lead needs a draft" is true for only one of the
 * plane's reasons, and is a lie for a founder who imported leads and has not
 * written their offer.
 */
function nothingToDraft(data) {
  const reason = String(data?.reason ?? "").trim() || null;
  const why = String(data?.why ?? "").trim();
  if (why) return { why, reason };
  if (reason) return { why: `the plane named no work (${reason})`, reason };
  return { why: "the plane named no work and gave no reason", reason: null };
}

/** The watch-log line, or null when there is nothing worth a line. */
export function salesDraftTickLine(r) {
  if (!r?.ran) return null;
  if (r.submitted) {
    const s = r.submitted;
    const who = s.drafter === "script" ? "the scripted drafter" : "their Claude";
    const card = s.approval_id ? `approval ${s.approval_id}` : "the plane returned no approval id";
    const left = s.dropped.length ? `; ${s.dropped.length} lead(s) left out by the floor` : "";
    const refusedByPlane = s.plane_refused?.length ? `; ${s.plane_refused.length} draft(s) refused by the plane's check` : "";
    const form = s.neutral ? " in the neutral form (the plane's check refused the fuller drafts)" : "";
    return `  ✉ ${s.drafts} ${s.step === "follow_up" ? "follow-up" : "first"} email draft(s) for objective ${s.objective_id}, written by ${who}${form} — waiting for them in Needs You (${card}); nothing was sent${left}${refusedByPlane}`;
  }
  if (r.declined) return `  ✉ no sales drafts for objective ${r.declined.objective_id}: ${r.declined.reason} — nothing submitted, nothing sent`;
  if (r.refused) return `  ✉ the plane refused ${r.refused.action} (HTTP ${r.refused.status}): ${r.refused.reason}`;
  if (r.error) return `  ✉ sales drafting skipped: ${r.error}`;
  return null;
}
