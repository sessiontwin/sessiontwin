/**
 * decision-bridge — carry a blocking question out to the founder, and carry them
 * answer back to the runtime that asked it.
 *
 * THE MEASURED PROBLEM (2026-08-16/17). A mission's blocking decisions exist in
 * exactly one place: `.stwin/events.jsonl` on this Mac. `stwin decisions` prints
 * them to a terminal nobody is sitting at. `morning` pushes ledger events to
 * Mission Control as *steps* — prose that renders as history — and never as a
 * question anyone can answer. Meanwhile the cloud has had an approvals surface
 * the whole time (`workspace` action `create_approval`, rendered as "Needs You"
 * in /os and on the phone) that nothing on this machine has ever written to.
 *
 * So the founder cannot answer, from anywhere but this keyboard, the questions
 * that are actually stopping their company. The decision still resolves — stwin's
 * declared default applies at the deadline (src/decisions.js, applyDefaults) —
 * which means the company's judgment calls are being made by a timer because
 * the only person allowed to make them could not see them. That is §7 with the
 * founder removed from the loop entirely rather than taken out of it.
 *
 * WHAT THIS FILE IS, AND — MORE IMPORTANTLY — WHAT IT IS NOT.
 *
 * It is a relay. Two directions, one key.
 *
 *   OUT   an OPEN local decision becomes one cloud approval, carrying the
 *         question, the effect kind, the declared default and the deadline
 *         VERBATIM as the ledger stated them.
 *   BACK  an answered approval becomes one `stwin decide <id> --approve|--deny`
 *         — the real CLI, in the real repo. The RUNTIME performs the
 *         transition. This file does not touch the ledger.
 *
 * IT NEVER DECIDES. There is no default-answering here, no "the user usually
 * approves", no timeout that answers on their behalf, and no path where a cloud
 * failure produces a choice. If nothing comes back, nothing happens here, and
 * the local deadline and the local default do exactly what they already did.
 * That is the difference between a bridge and a second governor (§19).
 *
 * §21 lives here too, in a smaller form: this file never invents urgency or
 * risk. `create_approval` accepts `risk` and `kind` enums; the stwin ledger
 * states neither, so this sends NEITHER and lets the server apply its own
 * documented defaults. A "high risk" badge nobody measured is a fabricated
 * verdict wearing a smaller hat.
 *
 * EVERYTHING FROM THE NETWORK IS DATA. Nothing off the wire is ever executed,
 * interpolated into a shell, or used to name a decision. The decision id handed
 * to the CLI is read from the LOCAL journal — a cloud answer selects one of our
 * own records; it never supplies an identifier. The choice must be exactly
 * "approve" or "deny", byte for byte, after trimming. The CLI is invoked as an
 * argv array through `lib/stwin.js` (spawnSync, no shell). An answer naming an
 * approval this machine never mirrored, or one belonging to a different mission
 * or repository, is REFUSED OUT LOUD — never guessed at, never applied to the
 * nearest plausible decision.
 *
 * IT FAILS SOFT FOR THE MISSION. A cloud outage may not kill or stall a running
 * mission. Every network call is bounded and every tick is wrapped: the bridge
 * records what it could not do, says so in the watch log, and the mission keeps
 * working — the same discipline `flushPendingCloud` and `recordWatchFailure`
 * already follow one layer up.
 *
 * ── THE TWO DOORS, AND THE ONE THAT IS NOT ASSUMED ─────────────────────────
 *
 * OUT   `workspace` action `create_approval`. A linked CLI token may call it
 *       (iam.ts — `cli_token` passes `requireOwner` and `requireScope`).
 *
 * BACK  `workspace` action `list_approvals` — machine-credential only, answered
 *       rows only, `answered_by` verbatim. It exists because this bridge needed
 *       it: a worker could RAISE a question and never learn what the user said,
 *       since `os` drops answered rows by construction and `answer` is the door
 *       a machine may never walk through.
 *
 * BUT AN ENDPOINT IN THE REPOSITORY IS NOT AN ENDPOINT ON THE WIRE. The tip
 * this machine talks to may predate it, and the day it deploys must not be
 * assumed to have already happened. So `readCloudAnswers` keeps four distinct
 * outcomes, and none of them may read as "the user said nothing":
 *
 *   ok                     rows, possibly zero — the server looked.
 *   no_read_path           HTTP 400 `unknown action`: an older deploy.
 *   no_approvals_relation  HTTP 503: the table itself is not there. A different
 *                          fact, needing a different sentence.
 *   unreadable             a 5xx, a timeout, a refusal.
 *
 * On the last three, the watch log says so in one line and NOTHING is decided.
 * UNKNOWN is UNKNOWN (§38): a missing answer is not a deny, not an approve, and
 * not a reason to wait — the local deadline and default are untouched.
 *
 * ── AND WHO ANSWERED IS PART OF THE ANSWER ─────────────────────────────────
 *
 * `answered_by` is carried verbatim precisely so this file can refuse a row it
 * did not come from a person. See HUMAN_AUTHOR below: relaying a `twin` or
 * `policy` answer would write `author: "human"` into the ledger and into the
 * Twin's own precedent store — a machine's judgement laundered into the
 * founder's, cited as evidence by the next decision of that class. §19 is not
 * a rule about who types; it is a rule about whose name ends up on the record.
 */
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { morningHome } from "./paths.js";

import { loadCloudConfig, cloudTimeoutMs } from "./cloud.js";
import { planeBaseFor } from "./plane.js";
import { readLocalEvents, redactSecrets } from "./ledger.js";
import { resolveRepoIdentity } from "./repo.js";
import { stwin } from "./stwin.js";

/**
 * The only two answers this bridge can relay, because they are the only two
 * `stwin decide` accepts (`bin/stwin.js`, cmdDecide). A ledger may queue a
 * decision with richer options; if the founder picks one of those, this refuses
 * loudly rather than mapping it onto the nearest flag.
 */
export const ANSWER_CHOICES = Object.freeze(["approve", "deny"]);

/**
 * The only author whose answer this bridge will carry into the runtime.
 *
 * `approvals.answered_by` is written verbatim and is not always a person: the
 * cloud's own precedent fold discriminates on exactly this value
 * (`twin-edge.ts`, `os-brief-edge.ts` — `a.answered_by === "human"`), which is
 * to say a `twin` or `policy` answer is a shape that really occurs on that
 * table. Carrying one into `stwin decide` would launder a machine's judgement
 * into a human one: the ledger would record `author: "human"`, the Twin's local
 * precedent store would remember it as a founder decision, and the next
 * decision of that class would cite it. A worker is not the governor (§19), and
 * a machine answer wearing a founder's name is the most expensive way to break
 * that rule — it is not caught later, it becomes evidence.
 *
 * The Twin already has its own local path to decide through. It does not need
 * this one, and must not have it.
 *
 * Whitelist, not blacklist: an author this machine does not recognise — a new
 * value, an empty string, a missing field — is NOT a human (§38).
 */
export const HUMAN_AUTHOR = "human";

/**
 * The same cadence the evidence sync already runs at (`lib/run.js`, syncDelta,
 * 12s). Deliberately not a new number: this rides beside that sync, on the same
 * mission, over the same link, and inventing a second interval would just be a
 * second thing to get wrong.
 */
export const DECISION_BRIDGE_INTERVAL_MS = Number(process.env.MORNING_DECISION_BRIDGE_MS) > 0
  ? Number(process.env.MORNING_DECISION_BRIDGE_MS)
  : 12_000;

/** A stwin decision id, as `decisionId()` mints them. Local shape, never network. */
const DECISION_ID = /^dec_[0-9a-f]{8}$/;

/* ─────────────────────────────────────────── the local side of the ledger ── */

/**
 * The decisions this mission is BLOCKED ON right now.
 *
 * Folded from the events file directly rather than shelling out to
 * `stwin decisions`, whose output is a coloured human list with no machine
 * contract. A decision is open when it was queued and not yet resolved; the
 * runtime's own fold does exactly this (src/state.js, decisions_pending).
 *
 * The effect kind is looked up from the `EffectProposed` event the decision
 * names. When there is no such event the kind is `null` — the state "the ledger
 * did not say" — and it is rendered as UNKNOWN rather than guessed from the
 * question text.
 *
 * @param {string} repo
 * @returns {Array<{id: string, question: string, byDefault: string, deadline: string,
 *                  options: string[], reason: string|null, effectId: string|null,
 *                  effectKind: string|null}>}
 */
export function openLocalDecisions(repo) {
  const events = readLocalEvents(repo);
  const queued = new Map();
  const resolved = new Set();
  const effectKinds = new Map();

  for (const e of events) {
    const type = e?.type || e?.event || "";
    const p = e?.payload || e?.data || {};
    if (type === "EffectProposed" && p.id) {
      if (!effectKinds.has(p.id)) effectKinds.set(p.id, p.kind ?? null);
    } else if (type === "DecisionQueued" && p.id) {
      queued.set(String(p.id), p);
    } else if (type === "DecisionResolved" && p.id) {
      resolved.add(String(p.id));
    }
  }

  const open = [];
  for (const [id, p] of queued) {
    if (resolved.has(id)) continue;
    open.push({
      id,
      question: typeof p.question === "string" ? p.question : "",
      byDefault: p.byDefault == null ? null : String(p.byDefault),
      deadline: p.deadline == null ? null : String(p.deadline),
      options: Array.isArray(p.options) && p.options.length
        ? p.options.map(String)
        : [...ANSWER_CHOICES],
      reason: p.reason == null ? null : String(p.reason),
      effectId: p.effectId == null ? null : String(p.effectId),
      effectKind: p.effectId != null && effectKinds.has(p.effectId)
        ? effectKinds.get(p.effectId)
        : null,
    });
  }
  // Soonest deadline first — the same order `pending()` returns, so the founder
  // sees them in the order the runtime will settle them.
  open.sort((a, b) => String(a.deadline).localeCompare(String(b.deadline)));
  return open;
}

/**
 * Every decision the ledger has settled, and how: `{ choice, author, rationale }`
 * off the DecisionResolved event itself. `author` is "default" when stwin's
 * deadline sweep applied the declared default, "human" when `stwin decide`
 * did, and whatever else the ledger wrote otherwise — copied, never inferred.
 *
 * @param {string} repo
 * @returns {Map<string, {choice: string|null, author: string|null, rationale: string|null}>}
 */
export function resolvedLocalDecisions(repo) {
  const out = new Map();
  for (const e of readLocalEvents(repo)) {
    const type = e?.type || e?.event || "";
    const p = e?.payload || e?.data || {};
    if (type !== "DecisionResolved" || !p.id) continue;
    out.set(String(p.id), {
      choice: p.choice == null ? null : String(p.choice),
      author: p.author == null ? null : String(p.author),
      rationale: p.rationale == null ? null : String(p.rationale),
    });
  }
  return out;
}

/**
 * The question as the founder will read it on their phone.
 *
 * Every line under the question is copied from the ledger. Nothing is
 * summarised, re-worded, or ranked. `byDefault` and `deadline` are here because
 * without them "approve this?" is a question with an invisible clock attached —
 * the user is entitled to know what happens if the user says nothing, and when.
 *
 * UNKNOWN is written as UNKNOWN. A missing deadline does not become "soon".
 *
 * The question is the runtime's `<kind> on <JSON target>`, so a queued shell
 * command arrives with whatever it carried. It goes through the same
 * `redactSecrets` as a step title before it leaves the Mac — Needs You, the
 * approvals table and the push body are all read (audit F181).
 */
export function approvalQuestion(decision) {
  const q = redactSecrets(String(decision?.question || "").trim()) || "(the ledger queued a decision with no question)";
  const kind = decision?.effectKind ? String(decision.effectKind) : "UNKNOWN — the ledger did not name one";
  const dflt = decision?.byDefault ? String(decision.byDefault) : "UNKNOWN — the ledger declared none";
  const deadline = decision?.deadline ? String(decision.deadline) : "UNKNOWN — the ledger declared none";
  return [
    q,
    "",
    `effect: ${kind}`,
    `if nobody answers: ${dflt} at ${deadline}`,
    `decision: ${decision?.id || "UNKNOWN"}`,
  ].join("\n").slice(0, 1000);
}

/**
 * The `create_approval` body for one open decision.
 *
 * No `risk`. No `kind`. The ledger states neither and this file does not
 * measure them — the server's documented defaults are its own claim to make,
 * and a badge invented here would be indistinguishable from a measured one.
 */
export function approvalRequestFor(decision, { missionId, workspaceId } = {}) {
  return {
    action: "create_approval",
    ...(workspaceId ? { workspace_id: String(workspaceId) } : {}),
    ...(missionId ? { mission_id: String(missionId) } : {}),
    question: approvalQuestion(decision),
    options: Array.isArray(decision?.options) && decision.options.length
      ? decision.options.map(String)
      : [...ANSWER_CHOICES],
  };
}

/**
 * Which ledger this is: the hash of its first event, or null when there is no
 * ledger (or it carries no hash chain).
 *
 * A decision id is NOT a ledger-scoped key. stwin mints it as a pure hash of
 * (effectId, question), and effectId as a pure hash of (kind, command,
 * target) — so the same command in the same repository has the same `dec_` id
 * in every ledger it is ever asked in. The first event's hash covers its
 * timestamp and the MissionCreated payload, so it differs from one ledger to
 * the next; a journal record carries it so the bridge can tell which ledger a
 * record was written against (audit F184).
 *
 * @param {string} repo
 * @returns {string|null}
 */
export function localLedgerIdentity(repo) {
  const first = readLocalEvents(repo)[0];
  return typeof first?.hash === "string" && first.hash ? first.hash : null;
}

/**
 * Whether a journal record was written against `ledger`. A record from before
 * records carried a ledger is taken to be the current one — the behaviour it
 * was written under.
 */
function sameLedger(record, ledger) {
  return record?.ledger == null || record.ledger === ledger;
}

/* ────────────────────────────────────────────────────────── the journal ──
 *
 * The mapping between a local decision id and a cloud approval id lives HERE,
 * on this machine, and nowhere else. That is what makes both halves idempotent
 * and what makes an unknown answer refusable: the cloud cannot name a local
 * decision, it can only select a record we wrote.
 *
 * Beside the locks and the management journal in `~/.morning/`, deliberately
 * not in `.stwin/` — that is the directory an operator archives to clear a
 * mission, and losing this file would re-mirror every decision as a duplicate.
 */

function missionKey(missionId) {
  return String(missionId || "unknown").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "unknown";
}

export function decisionJournalPath(missionId) {
  return join(morningHome(), "decisions", `${missionKey(missionId)}.json`);
}

export function readDecisionJournal(missionId) {
  try {
    const j = JSON.parse(readFileSync(decisionJournalPath(missionId), "utf8"));
    return j && typeof j === "object" ? { decisions: {}, ...j } : { decisions: {} };
  } catch {
    return { decisions: {} };
  }
}

/**
 * Replace the journal whole or not at all: a temp file beside it, fsync,
 * rename over. It was rewritten in place (O_TRUNC, then write), and
 * readDecisionJournal reads an unparseable file as empty — so one write cut
 * short by a full disk dropped every approval id it held, the next tick
 * re-raised each open decision as a duplicate Needs You card, and their answers
 * to the old cards had no record to land on. The shape is plan-tick.js
 * `writeJournal` and receipt.js `writeAtomic`. A failed write removes its temp
 * file and throws; the journal on disk is the last one that was whole.
 */
function writeDecisionJournal(path, journal) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  let fd = null;
  try {
    fd = openSync(tmp, "wx", 0o600);
    writeFileSync(fd, `${JSON.stringify(journal, null, 2)}\n`);
    try {
      fsyncSync(fd);
    } catch (err) {
      // A filesystem without fsync still orders the rename; a failed flush does not.
      if (err?.code !== "EINVAL" && err?.code !== "ENOTSUP") throw err;
    }
    closeSync(fd);
    fd = null;
    renameSync(tmp, path);
  } catch (err) {
    if (fd !== null) try { closeSync(fd); } catch { /* already failing */ }
    try { unlinkSync(tmp); } catch { /* never created, or already gone */ }
    throw err;
  }
}

/** Merge one decision's record. Never rewrites a field it was not given. */
function patchDecisionRecord(missionId, decisionId, patch) {
  const p = decisionJournalPath(missionId);
  const journal = readDecisionJournal(missionId);
  const decisions = { ...(journal.decisions || {}) };
  decisions[decisionId] = { ...(decisions[decisionId] || {}), ...patch };
  const next = { ...journal, mission_id: String(missionId || ""), decisions };
  writeDecisionJournal(p, next);
  return next;
}

/**
 * Move a record written against an EARLIER ledger out of its decision id's
 * slot, so the same `dec_` id asked again in this ledger gets a record — and a
 * card — of its own. The old record is kept under a key that is not a stwin
 * decision id: a late close is still sent from it (settleClosedApprovals), and
 * an answer to its card can never be handed to `stwin decide` (audit F183).
 */
function supersedeDecisionRecord(missionId, decisionId) {
  const p = decisionJournalPath(missionId);
  const journal = readDecisionJournal(missionId);
  const decisions = { ...(journal.decisions || {}) };
  const old = decisions[decisionId];
  if (!old) return;
  decisions[`${decisionId}@${String(old.ledger || "unknown").slice(0, 12)}`] = old;
  delete decisions[decisionId];
  writeDecisionJournal(p, { ...journal, decisions });
}

/* ──────────────────────────────────────────────────────────── transport ── */

/**
 * One bounded POST. The shape is `postJson` in lib/watch.js and `cloudPost` in
 * lib/cloud.js: a 2xx whose body cannot be read is NOT a success, and a
 * transport failure is named rather than thrown.
 */
async function postJson(fetchImpl, url, token, body, timeoutMs) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { ok: false, status: null, error: err?.message || String(err), transport: true };
  }
  let data = {};
  let bodyError = null;
  try {
    data = await res.json();
  } catch (err) {
    bodyError = err?.message || String(err);
  }
  if (!res.ok) {
    return { ok: false, status: res.status, error: data?.error || res.statusText || `HTTP ${res.status}`, data };
  }
  if (bodyError) {
    return { ok: false, status: res.status, error: `unreadable body: ${bodyError}`, unreadable: true };
  }
  return { ok: true, status: res.status, data };
}

/** The linked machine credential and where to send it. Null when unlinked. */
function bridgeCredential(env = process.env) {
  const cfg = loadCloudConfig(env);
  const token = String(cfg?.token || "").trim();
  const workspaceId = String(cfg?.workspace_id || "").trim();
  if (!token || !workspaceId) return null;
  // No plane in the link or the configuration: nowhere to send it (lib/plane.js).
  const base = planeBaseFor(cfg, env);
  if (!base) return null;
  return { token, workspaceId, url: `${base}/workspace` };
}

/* ────────────────────────────────────────────────────────────────── OUT ── */

/**
 * Mirror every OPEN local decision to the cloud as one approval.
 *
 * IDEMPOTENT ON THE LOCAL DECISION ID. A decision that already has an
 * `approval_id` in the journal is skipped without a network call — so a bridge
 * that ticks every twelve seconds for an hour raises one Needs You item, not
 * three hundred. The key is the decision id and never the question text: two
 * decisions can legitimately ask the same words about different effects.
 *
 * BUT ONLY WITHIN ONE LEDGER. The same command asked again on a fresh ledger —
 * a re-claim of the same mission after the first was archived — has the same
 * `dec_` id. A record written against another ledger is not this decision's
 * record: it is set aside and the decision is raised as a new card (F183).
 *
 * A failure to mirror is recorded and returned; it never throws.
 */
export async function mirrorOpenDecisions({
  repo,
  missionId,
  credential = bridgeCredential(),
  fetchImpl = globalThis.fetch,
  timeoutMs = cloudTimeoutMs(),
  now = () => new Date().toISOString(),
} = {}) {
  const open = openLocalDecisions(repo);
  const result = { open: open.length, mirrored: [], skipped: [], failed: [] };
  if (!open.length) return result;
  if (!credential) {
    result.failed.push({ id: null, error: "not linked — no CLI token on this machine" });
    return result;
  }
  if (typeof fetchImpl !== "function") {
    result.failed.push({ id: null, error: "this runtime has no fetch" });
    return result;
  }

  const repoId = resolveRepoIdentity(repo);
  const ledger = localLedgerIdentity(repo);
  for (const decision of open) {
    const journal = readDecisionJournal(missionId);
    const record = journal.decisions?.[decision.id];
    if (record?.approval_id && sameLedger(record, ledger)) {
      result.skipped.push({ id: decision.id, approval_id: record.approval_id });
      continue;
    }
    let posted;
    try {
      posted = await postJson(
        fetchImpl,
        credential.url,
        credential.token,
        approvalRequestFor(decision, { missionId, workspaceId: credential.workspaceId }),
        timeoutMs,
      );
    } catch (err) {
      // Belt and braces: postJson already names its own failures, but a bridge
      // that can throw is a bridge that can take a mission down with it.
      posted = { ok: false, status: null, error: err?.message || String(err), transport: true };
    }
    const approvalId = posted.ok
      ? String(posted.data?.approval_id || posted.data?.approval?.id || "").trim()
      : "";
    if (!posted.ok || !approvalId) {
      result.failed.push({
        id: decision.id,
        status: posted.status ?? null,
        error: posted.ok ? "create_approval answered ok but named no approval" : posted.error,
      });
      continue;
    }
    if (record) supersedeDecisionRecord(missionId, decision.id);
    patchDecisionRecord(missionId, decision.id, {
      approval_id: approvalId,
      question: decision.question,
      mirrored_at: now(),
      repo: repoId,
      mission_id: String(missionId || ""),
      ledger,
      applied_at: null,
      applied_choice: null,
    });
    result.mirrored.push({ id: decision.id, approval_id: approvalId });
  }
  return result;
}

/* ───────────────────────────────────────────────────────────────── BACK ── */

/** How many answered rows one cycle will look at. The server caps at 200. */
export const ANSWER_READ_LIMIT = 50;

/**
 * Read the answered approvals for this mission.
 *
 * `workspace` action `list_approvals` — machine-credential only, answered rows
 * only, `answered_by` verbatim. Scoped to `mission_id` so an answer belonging
 * to another mission does not even cross the wire; that is narrowing, NOT the
 * guard. The guard is in `applyCloudAnswers` and stays there, because a filter
 * the server applies is a filter the server can stop applying.
 *
 * FOUR OUTCOMES, AND THEY ARE NOT INTERCHANGEABLE. The one thing this function
 * must never do is let any of them read as "the user said nothing":
 *
 *   ok                     rows, possibly zero. Zero here IS a fact: the server
 *                          looked and the user has answered nothing yet.
 *   no_read_path           HTTP 400 `unknown action` — this backend predates
 *                          `list_approvals`. The endpoint existing in the
 *                          repository is not the endpoint being deployed, and
 *                          the day it ships must not be assumed to have already
 *                          happened. Live branch, not dead code.
 *   no_approvals_relation  HTTP 503 — the table itself is not deployed. A
 *                          different fact from a backend that is merely old,
 *                          and it needs a different sentence to the operator.
 *   unreadable             anything else: a 5xx, a timeout, a refusal.
 */
export async function readCloudAnswers({
  missionId = null,
  credential = bridgeCredential(),
  fetchImpl = globalThis.fetch,
  timeoutMs = cloudTimeoutMs(),
  limit = ANSWER_READ_LIMIT,
} = {}) {
  if (!credential) {
    return { ok: false, unreadable: true, reason: "not linked — no CLI token on this machine" };
  }
  if (typeof fetchImpl !== "function") {
    return { ok: false, unreadable: true, reason: "this runtime has no fetch" };
  }
  const res = await postJson(fetchImpl, credential.url, credential.token, {
    action: "list_approvals",
    ...(missionId ? { mission_id: String(missionId) } : {}),
    limit,
  }, timeoutMs);

  if (!res.ok) {
    const reason = String(res.data?.reason || "");
    if (reason === "no_approvals_relation" || res.status === 503) {
      return {
        ok: false,
        unreadable: true,
        no_approvals_relation: true,
        status: res.status ?? null,
        reason: "the approvals relation is not deployed on this cloud — there is nowhere"
          + " for an answer to have been recorded, which is not the same as them not answering",
      };
    }
    // An older deploy does not know the action at all. `list_approvals` exists
    // in the repository; that is not the same as it existing on the tip this
    // machine is talking to, and only the answer on the wire can tell us which.
    if (res.status === 400 && /unknown action/i.test(String(res.error || ""))) {
      return {
        ok: false,
        unreadable: true,
        no_read_path: true,
        status: res.status,
        reason: "this cloud does not serve `list_approvals` — it has no machine-readable"
          + " answered-approval read, so an answer cannot cross back yet",
      };
    }
    return { ok: false, unreadable: true, reason: res.error, status: res.status ?? null };
  }

  const rows = res.data?.approvals;
  if (!Array.isArray(rows)) {
    // A 200 that carries no array is a backend answering a question we did not
    // ask. Not zero answers — no answer to the question of what the user answered.
    return {
      ok: false,
      unreadable: true,
      no_read_path: true,
      status: res.status ?? null,
      reason: "`list_approvals` answered ok and carried no approvals array — this cloud"
        + " has no machine-readable answered-approval read, so an answer cannot cross back",
    };
  }
  return { ok: true, rows, answered_only: res.data?.answered_only === true };
}

/**
 * The choice, or null. Exactly "approve" or "deny" after trimming and
 * lower-casing — no prefix matching, no "y", no truthiness. Anything else is a
 * thing this bridge cannot relay, and saying so is the correct outcome.
 */
export function normaliseChoice(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  return ANSWER_CHOICES.includes(s) ? s : null;
}

/**
 * One line of rationale for the ledger. Bounded, single-line, control-free.
 *
 * This is the only network-shaped string that reaches the CLI, and it reaches
 * it as one argv element, never a shell word. Control characters go first: a
 * newline inside a ledger rationale makes the ledger's own reader disagree
 * with it about where one record ends. Then the length bound.
 */
export function boundedReason(text) {
  return String(text ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/**
 * Apply the founder's answers to the local runtime.
 *
 * THE FOUR THINGS THAT MUST BE TRUE BEFORE THE CLI IS RUN, in order:
 *
 *   1. the approval is ANSWERED — an open question is not an answer, and there
 *      is no branch here that acts on silence;
 *   2. its id is one this machine mirrored, found in the journal;
 *   3. the record it names belongs to THIS mission and THIS repository;
 *   4. the answer is exactly one of `approve` / `deny`.
 *
 * Failing any of them is a refusal that says which one. Nothing is guessed at
 * the nearest decision, and the run continues either way.
 *
 * IDEMPOTENT ON THE LOCAL DECISION ID: a record carrying `applied_at` is
 * skipped, so a bridge that reads the same answered approval on every tick runs
 * `stwin decide` once. The runtime would refuse the second one anyway ("no
 * pending decision"), but relying on a downstream refusal to enforce your own
 * contract is how a double-decide becomes a surprise.
 */
export async function applyCloudAnswers({
  repo,
  missionId,
  answers,
  runCli = stwin,
  now = () => new Date().toISOString(),
} = {}) {
  const result = { answered: 0, applied: [], skipped: [], refused: [], failed: [] };
  const rows = Array.isArray(answers) ? answers : [];
  const repoId = resolveRepoIdentity(repo);
  const ledger = localLedgerIdentity(repo);
  const openIds = new Set(openLocalDecisions(repo).map((d) => d.id));

  for (const row of rows) {
    if (row?.answered !== true) continue;
    result.answered += 1;

    const approvalId = String(row?.id ?? "").trim();
    const journal = readDecisionJournal(missionId);
    const entries = Object.entries(journal.decisions || {});
    const hit = entries.find(([, rec]) => rec?.approval_id && String(rec.approval_id) === approvalId);

    if (!approvalId || !hit) {
      result.refused.push({
        approval_id: approvalId || null,
        why: "this machine never mirrored that approval — refusing to guess which decision it means",
      });
      continue;
    }
    const [decisionId, record] = hit;

    /* THE RECORD MUST BE ABOUT THIS MISSION, IN THIS REPOSITORY.
     *
     * Two directions, and both have to be checked. The journal is keyed by
     * mission id, so a record found here USUALLY belongs here — but "usually"
     * is not a guard: the same mission id can be journaled from a second
     * checkout, and a repository can move under a journal that outlives it.
     * And the cloud row carries its own `mission_id`, which is untrusted data;
     * if it disagrees with the record we wrote, something is wrong upstream and
     * the right answer is to say so rather than to pick the version we prefer. */
    const rowMission = String(row?.mission_id ?? "").trim();
    if (String(record.mission_id || "") !== String(missionId || "")
        || String(record.repo || "") !== String(repoId || "")
        || (rowMission && rowMission !== String(record.mission_id || ""))) {
      result.refused.push({
        approval_id: approvalId,
        decision_id: decisionId,
        why: `that answer belongs to mission ${rowMission || record.mission_id || "UNKNOWN"}`
          + ` on ${record.repo || "UNKNOWN"},`
          + ` not mission ${missionId || "UNKNOWN"} on ${repoId || "UNKNOWN"}`,
      });
      continue;
    }
    /* AND ABOUT THIS LEDGER. The same `dec_` id is minted again when a re-claim
     * asks the same command on a fresh ledger; a card raised by the earlier
     * ledger showed that ledger's question and deadline, and their answer to it
     * is not an answer to the decision open now (F183). */
    if (!sameLedger(record, ledger)) {
      result.refused.push({
        approval_id: approvalId,
        decision_id: decisionId,
        why: "that approval was raised by an earlier ledger of this mission — it is not"
          + " the decision open now, which has its own card",
      });
      continue;
    }
    // The id we are about to hand the CLI is ours, off the journal — never the
    // network's. This asserts that rather than assuming it.
    if (!DECISION_ID.test(decisionId)) {
      result.refused.push({
        approval_id: approvalId,
        decision_id: decisionId,
        why: "the journal record is not a stwin decision id — refusing to pass it to the CLI",
      });
      continue;
    }
    if (record.applied_at) {
      result.skipped.push({ decision_id: decisionId, applied_at: record.applied_at, choice: record.applied_choice });
      continue;
    }
    // This machine closed that approval itself (settleClosedApprovals): the
    // row is its own report coming back, not an answer to relay or refuse.
    if (record.cloud_settled_at) {
      result.skipped.push({ decision_id: decisionId, settled_at: record.cloud_settled_at, choice: record.cloud_settled_choice });
      continue;
    }
    /* WHO ANSWERED. See HUMAN_AUTHOR: a `twin` or `policy` row is a machine's
     * judgement, and relaying it would write `author: "human"` into the ledger
     * and into the Twin's precedent store — a machine citing itself through a
     * human's name. The Twin decides through its own local path or not at all. */
    const author = String(row?.answered_by ?? "").trim().toLowerCase();
    if (author !== HUMAN_AUTHOR) {
      result.refused.push({
        approval_id: approvalId,
        decision_id: decisionId,
        why: `that answer was authored by "${boundedReason(row?.answered_by) || "UNKNOWN"}", not a human`
          + " — a machine's judgement does not become the founder's by crossing this bridge",
      });
      continue;
    }
    const choice = normaliseChoice(row?.answer);
    if (!choice) {
      result.refused.push({
        approval_id: approvalId,
        decision_id: decisionId,
        why: `"${boundedReason(row?.answer)}" is not one of ${ANSWER_CHOICES.join("/")}`
          + " — `stwin decide` has no flag for it, and this bridge will not pick the nearer one",
      });
      continue;
    }
    if (!openIds.has(decisionId)) {
      result.refused.push({
        approval_id: approvalId,
        decision_id: decisionId,
        why: "that decision is no longer open locally — the runtime already settled it,"
          + " and an answer does not reopen a settled decision",
      });
      continue;
    }

    const who = boundedReason(row?.answered_by_email || row?.answered_by || "the founder");
    const why = boundedReason(`answered "${choice}" in SessionTwin by ${who} (approval ${approvalId})`);
    let ran;
    try {
      // argv array, no shell (lib/stwin.js → spawnSync). Nothing off the wire
      // reaches this call except `why`, which is bounded, single-line text
      // passed as one argument.
      // `--relayed-from plane`: stwin records this answer as "plane-relay", not
      // "human" — it cannot verify the relay, so it is applied and labelled, and
      // is not Twin precedent (stwin SEC-03, bin/stwin.js cmdDecide).
      ran = await runCli(["decide", decisionId, `--${choice}`, "--why", why, "--relayed-from", "plane"], { repo });
    } catch (err) {
      ran = { ok: false, status: 1, stderr: err?.message || String(err) };
    }
    if (!ran?.ok) {
      result.failed.push({
        decision_id: decisionId,
        approval_id: approvalId,
        choice,
        error: (ran?.stderr || ran?.stdout || `stwin decide exited ${ran?.status ?? "?"}`).trim().slice(0, 300),
      });
      continue;
    }
    patchDecisionRecord(missionId, decisionId, {
      applied_at: now(),
      applied_choice: choice,
      applied_from_approval: approvalId,
    });
    result.applied.push({ decision_id: decisionId, approval_id: approvalId, choice });
  }
  return result;
}

/* ───────────────────────────────────────────────────────── one full cycle ── */

/**
 * OUT then BACK, once. Never throws: the caller is a running mission.
 */
/* ───────────────────────────────────────────── SETTLED HERE, CLOSED THERE ── */

/**
 * Close the cloud approval for every mirrored decision the Mac settled
 * without them — the declared default after the wait ran out, or anything else
 * that resolved it locally while the approval was still open in Needs You.
 *
 * Measured 2026-09-23: those approvals stayed open, so the page kept offering
 * the buttons, and a late click answered `ok: true` while `applyCloudAnswers`
 * refused it here as "no longer open locally". `settle_approval` closes the
 * one approval named, for this mission, only while it is still open; if them
 * answer got there first the server says 409 and that is recorded, not retried.
 *
 * A decision this bridge applied FROM the cloud (`applied_at`) is not settled
 * back — the cloud already holds that answer.
 *
 * THE ANSWER IS READ FROM THE LEDGER THAT RAISED THE CARD, AND KEPT. A record
 * is matched only against the ledger it was mirrored from (`sameLedger`): the
 * same `dec_` id resolved in a LATER mission's ledger is that mission's answer,
 * not this card's. And the first time the resolution is seen it is written
 * into the record (`resolved_choice`, `resolved_author`), so a close that
 * fails is retried from the record — after the ledger that said it has been
 * archived by the next claim, which is exactly when a retry is needed
 * (audit F184).
 */
export async function settleClosedApprovals({
  repo,
  missionId,
  credential = bridgeCredential(),
  fetchImpl = globalThis.fetch,
  timeoutMs = cloudTimeoutMs(),
  now = () => new Date().toISOString(),
} = {}) {
  const result = { settled: [], already: [], failed: [] };
  const isPending = ([, rec]) => rec?.approval_id && !rec.applied_at && !rec.cloud_settled_at;
  const pending = Object.entries(readDecisionJournal(missionId).decisions || {}).filter(isPending);
  if (!pending.length) return result;
  const ledger = localLedgerIdentity(repo);
  const resolved = resolvedLocalDecisions(repo);
  for (const [decisionId, rec] of pending) {
    if (rec.resolved_seen_at || !sameLedger(rec, ledger) || !resolved.has(decisionId)) continue;
    const how = resolved.get(decisionId);
    patchDecisionRecord(missionId, decisionId, {
      resolved_seen_at: now(),
      resolved_choice: how.choice,
      resolved_author: how.author,
    });
  }
  const due = Object.entries(readDecisionJournal(missionId).decisions || {})
    .filter((e) => isPending(e) && e[1].resolved_seen_at);
  if (!due.length) return result;
  if (!credential) {
    result.failed.push({ id: null, error: "not linked — no CLI token on this machine" });
    return result;
  }
  for (const [decisionId, rec] of due) {
    const how = { choice: rec.resolved_choice ?? null, author: rec.resolved_author ?? null };
    let posted;
    try {
      posted = await postJson(fetchImpl, credential.url, credential.token, {
        action: "settle_approval",
        ...(credential.workspaceId ? { workspace_id: String(credential.workspaceId) } : {}),
        mission_id: String(missionId || ""),
        approval_id: String(rec.approval_id),
        choice: how.choice || "UNKNOWN",
        author: how.author || "UNKNOWN",
      }, timeoutMs);
    } catch (err) {
      posted = { ok: false, status: null, error: err?.message || String(err) };
    }
    if (posted.ok) {
      patchDecisionRecord(missionId, decisionId, { cloud_settled_at: now(), cloud_settled_choice: how.choice, cloud_settled_author: how.author });
      result.settled.push({ id: decisionId, approval_id: rec.approval_id, choice: how.choice, author: how.author });
    } else if (posted.status === 409) {
      patchDecisionRecord(missionId, decisionId, { cloud_settled_at: now(), cloud_settled_choice: null, cloud_settled_author: "already answered in the cloud" });
      result.already.push({ id: decisionId, approval_id: rec.approval_id });
    } else {
      result.failed.push({ id: decisionId, status: posted.status ?? null, error: posted.error });
    }
  }
  return result;
}

export async function syncDecisions({
  repo,
  missionId,
  credential = bridgeCredential(),
  fetchImpl = globalThis.fetch,
  timeoutMs = cloudTimeoutMs(),
  runCli = stwin,
  now = () => new Date().toISOString(),
} = {}) {
  const out = { ok: true, mirror: null, answers: null, apply: null, settle: null, error: null };
  try {
    out.mirror = await mirrorOpenDecisions({ repo, missionId, credential, fetchImpl, timeoutMs, now });
  } catch (err) {
    out.ok = false;
    out.error = err?.message || String(err);
  }
  try {
    const read = await readCloudAnswers({ missionId, credential, fetchImpl, timeoutMs });
    out.answers = read;
    if (read.ok) {
      out.apply = await applyCloudAnswers({ repo, missionId, answers: read.rows, runCli, now });
    }
  } catch (err) {
    out.ok = false;
    out.error = out.error || err?.message || String(err);
  }
  try {
    out.settle = await settleClosedApprovals({ repo, missionId, credential, fetchImpl, timeoutMs, now });
  } catch (err) {
    out.ok = false;
    out.error = out.error || err?.message || String(err);
  }
  return out;
}

/* ───────────────────────────────────────────────────── the watch log voice ── */

/**
 * What to say out loud, or null when there is genuinely nothing new.
 *
 * A quiet mission with no open questions prints nothing — the log is for things
 * that happened. Everything that DID happen is named, including the failures:
 * a bridge that fails silently is the same defect this file was built to fix,
 * one layer over.
 */
export function decisionBridgeLines(r) {
  if (!r) return [];
  const lines = [];
  const m = r.mirror;
  if (m?.mirrored?.length) {
    for (const x of m.mirrored) {
      lines.push(`  ⏸ asked the founder: ${x.id} → Needs You (approval ${x.approval_id})`);
    }
  }
  for (const f of m?.failed || []) {
    lines.push(`  ⏸ could not ask the founder about ${f.id || "an open decision"}`
      + `${f.status ? ` (HTTP ${f.status})` : ""}: ${f.error} — the mission carries on and the local default still applies`);
  }
  const a = r.apply;
  for (const x of a?.applied || []) {
    lines.push(`  ✓ founder answered ${x.decision_id}: ${x.choice} — applied by \`stwin decide\``);
  }
  for (const x of a?.refused || []) {
    lines.push(`  ⛔ refused an answer${x.decision_id ? ` for ${x.decision_id}` : ""}: ${x.why}`);
  }
  for (const x of a?.failed || []) {
    lines.push(`  ⛔ \`stwin decide ${x.decision_id} --${x.choice}\` failed: ${x.error}`);
  }
  const st = r.settle;
  for (const x of st?.settled || []) {
    lines.push(`  ⏲ ${x.id} was settled here (${x.author || "UNKNOWN"}: ${x.choice || "UNKNOWN"})`
      + ` — closed approval ${x.approval_id} in Needs You so it stops asking`);
  }
  for (const x of st?.failed || []) {
    lines.push(`  ⏸ could not close the approval for ${x.id || "a settled decision"}`
      + `${x.status ? ` (HTTP ${x.status})` : ""}: ${x.error} — Needs You may still show it; retried on the next bridge or idle sweep`);
  }
  const waiting = m?.mirrored?.length || m?.skipped?.length;
  if (r.answers && r.answers.no_approvals_relation) {
    lines.push("  ⏸ the approvals relation is not deployed on this cloud — there is nowhere"
      + " an answer could have been recorded; this is not their staying silent,"
      + " and the local deadline and default are unchanged");
  } else if (r.answers && r.answers.no_read_path && waiting) {
    lines.push("  ⏸ a question is waiting in Needs You and this cloud does not serve"
      + " `list_approvals` — their answer cannot cross back yet;"
      + " the local deadline and default are unchanged");
  } else if (r.answers && !r.answers.ok && !r.answers.no_read_path) {
    lines.push(`  ⏸ could not read answers from the cloud${r.answers.status ? ` (HTTP ${r.answers.status})` : ""}:`
      + ` ${r.answers.reason} — nothing was decided here`);
  }
  if (r.error) lines.push(`  ⏸ decision bridge error: ${r.error} — the mission is unaffected`);
  return lines;
}

/* ───────────────────────────────────────────────── the wiring watch uses ── */

/**
 * Run `syncDecisions` beside a mission until `stop()`.
 *
 * Non-overlapping by construction: a slow tick does not queue a second one
 * behind it. `stop()` cancels the timer and returns the tally — it deliberately
 * does NOT run a final cycle.
 *
 * THE CLAIM BELOW USED TO BE ASPIRATIONAL, NOT MEASURED. `applyDefaults()`
 * (stwin/src/decisions.js) is called from inside `src/supervise.js`'s own run
 * loop, so a decision's declared default really is applied at its deadline
 * FOR AS LONG AS A MISSION IS RUNNING — but the moment nothing is running,
 * nothing called it. Measured on sessiontwin's own `.stwin/events.jsonl`: ten
 * `DecisionQueued` events with deadlines roughly two days past, and zero
 * `DecisionResolved`. That repository was not sitting idle in the sense this
 * file used to assume — `morning watch` was refusing a new claim every cycle
 * because the ledger already held a non-terminal mission (`phase: "start"`,
 * `localLedgerOccupant`, lib/run.js) — so the fix could not live behind an
 * `empty` check. It is true now, not by assumption: `watchLoop` (lib/watch.js)
 * calls `sweepExpiredDecisions` below on EVERY cycle, unconditionally, right
 * beside `driveManagementTick` — running the real `stwin sweep` against the
 * repo being watched, whether or not a decision bridge is even active for it,
 * and whatever phase the cycle landed in. So once the runtime has exited, any
 * decision still open gets settled by its declared default the next time
 * `morning watch` polls this repo — within one interval, for a repo it is
 * actually watching. `stop()` still runs no final cycle of its own: raising a
 * Needs You item for a question the next poll is about to answer with the
 * declared default would be asking the founder for a decision the user is about to
 * no longer have.
 */
export function startDecisionBridge({
  repo,
  missionId,
  intervalMs = DECISION_BRIDGE_INTERVAL_MS,
  log = console.error,
  /* Injected the way `launchctl`, `sleepFn` and `rotateLog` are injected in
   * watch.js: so the crash path below can be watched refusing. A guard nobody
   * has seen fire is a guard nobody knows they have. */
  sync = syncDecisions,
  /* The close stop() runs — injected for the same reason `sync` is. */
  settle = settleClosedApprovals,
  ...rest
} = {}) {
  const tally = { cycles: 0, mirrored: 0, applied: 0, refused: 0, failed: 0 };
  if (!repo || !missionId) {
    return { stop: async () => tally, tally, tick: async () => null };
  }
  let running = false;
  let stopped = false;

  /* A CLOSED LOG MUST NOT STOP A MISSION.
   *
   * `console.error` is the watch log, and a watch log is a file that can go
   * away: launchd rotates it, an operator truncates it, a detached terminal
   * makes the write EPIPE. That throw would land in the tick's catch, whose own
   * first act is to log — the same broken write, this time with nothing left to
   * catch it, inside a timer callback, which Node ends the process for. Saying
   * nothing is a bad outcome; taking the mission down to say it is worse. */
  const say = (line) => {
    try { log(line); } catch { /* the mission outranks the sentence about it */ }
  };

  async function tick() {
    if (running || stopped) return null;
    running = true;
    try {
      const r = await sync({ repo, missionId, ...rest });
      tally.cycles += 1;
      tally.mirrored += r.mirror?.mirrored?.length || 0;
      tally.applied += r.apply?.applied?.length || 0;
      tally.refused += r.apply?.refused?.length || 0;
      tally.failed += (r.mirror?.failed?.length || 0) + (r.apply?.failed?.length || 0) + (r.settle?.failed?.length || 0);
      tally.settled = (tally.settled || 0) + (r.settle?.settled?.length || 0);
      for (const line of decisionBridgeLines(r)) say(line);
      return r;
    } catch (err) {
      /* The last line of the fail-soft contract, and the one that matters most:
       * `setInterval` drives this, so an escaping rejection is an unhandled
       * rejection in a timer callback — which is to say, a dead `morning watch`
       * and a mission killed by its own status reporter. Nothing above SHOULD
       * reach here (syncDecisions has its own catch); this is here so that a
       * later change inside it cannot quietly acquire that power. */
      tally.failed += 1;
      say(`  ⏸ decision bridge crashed: ${err?.message || err} — the mission is unaffected`);
      return null;
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => { void tick(); }, intervalMs);
  timer.unref?.();

  return {
    tally,
    tick,
    async stop() {
      clearInterval(timer);
      const first = !stopped;
      stopped = true;
      /* One last CLOSE, never a last cycle. A decision settled in the mission's
       * final seconds (its default at the deadline, or the Twin) would leave its
       * card open in Needs You (review 2026-09-24) — so its card is closed. But
       * nothing is mirrored or applied after the runtime exits: asking them then
       * would be asking for a decision the user no longer has. */
      if (first) {
        try {
          const r = await settle({ repo, missionId, ...rest });
          tally.settled = (tally.settled || 0) + (r?.settled?.length || 0);
          tally.failed += r?.failed?.length || 0;
          for (const line of decisionBridgeLines({ settle: r })) say(line);
        } catch (err) {
          tally.failed += 1;
          say(`  ⏸ closing settled questions failed: ${err?.message || err} — the mission is unaffected`);
        }
      }
      return tally;
    },
  };
}

/**
 * Close the cards of decisions this repository's ledger settled while no
 * mission's bridge was running — the idle `stwin sweep` applying overdue
 * defaults is the case measured on 2026-09-03 (ten decisions two days past
 * their deadline). Every mission journal in ~/.morning/decisions/ whose records
 * belong to THIS repository is settled; others are left to their own worker.
 * Nothing pending means no network call. Fails soft.
 */
export async function settleAllClosedForRepo({ repo, settle = settleClosedApprovals, dir = join(morningHome(), "decisions") } = {}) {
  const out = { settled: 0, failed: 0 };
  if (!repo) return out;
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return out; }
  const repoId = resolveRepoIdentity(repo);
  for (const f of files) {
    let j;
    try { j = JSON.parse(readFileSync(join(dir, f), "utf8")); } catch { continue; }
    const recs = Object.values(j?.decisions || {});
    if (!j?.mission_id || !recs.some((r) => r?.repo === repoId && r?.approval_id && !r.applied_at && !r.cloud_settled_at)) continue;
    try {
      const r = await settle({ repo, missionId: j.mission_id });
      out.settled += r?.settled?.length || 0;
      out.failed += r?.failed?.length || 0;
    } catch {
      out.failed += 1;
    }
  }
  return out;
}

/* ─────────────────────────────────────────────── the between-cycle sweep ── */

/**
 * Settle every decision whose deadline has passed — while nothing is running.
 *
 * THE MEASURED GAP. `applyDefaults()` (stwin/src/decisions.js) is called from
 * every one of its real call sites inside `src/supervise.js`'s own run loop —
 * so a decision resolves at its deadline for exactly as long as a mission is
 * actively running this repository. The instant nothing is running — which,
 * for a worker sitting between missions, is most of the time — nothing calls
 * it. `stwin sweep` (bin/stwin.js, cmdSweep) exists precisely to be invoked
 * from outside a mission; before this function nothing ever invoked it.
 * Measured on sessiontwin's own `.stwin/events.jsonl`: ten `DecisionQueued`
 * events with deadlines roughly two days past their declared deadline and
 * zero `DecisionResolved` events — while the live `morning watch` on that
 * repo sat at `phase: "start"`, not idle: `localLedgerOccupant` (lib/run.js)
 * was refusing a new claim every cycle because the ledger already held a
 * non-terminal mission. `watchLoop` therefore calls this every cycle,
 * unconditionally — see its call site for why "only when idle" would have
 * missed the exact repository this was measured on.
 *
 * Runs the REAL CLI, exactly as `applyCloudAnswers` runs the real `stwin
 * decide` — never `applyDefaults` a second time from this file. A local
 * reimplementation of "which decisions are due" is the second-implementation
 * drift `repo-lock.js`'s header refuses, and `stwin sweep` already refused a
 * `--dry-run` for the same reason: one predicate, one place to get it right.
 *
 * IDEMPOTENT BY CONSTRUCTION, NOT BY A FLAG: `stwin sweep` recomputes the due
 * set from the ledger on every call, so calling this every cycle is not
 * "sweeping too often" — a call that finds nothing due writes nothing to the
 * ledger and says nothing to the log.
 *
 * FAILS SOFT: like every other function in this file, a failure here is a
 * watch-log line, never a crashed loop. `watchLoop` wraps its call to this in
 * its own try/catch (belt and braces, the same discipline `startDecisionBridge`'s
 * `tick()` follows, and the one already applied to `managementTick` beside
 * it), and this function catches a throwing `runCli` itself so neither guard
 * is load-bearing alone.
 *
 * @returns {Promise<{ok: boolean, ran: boolean, settled?: boolean, raw?: string,
 *                     status?: number|null, error?: string}>}
 */
export async function sweepExpiredDecisions({
  repo,
  runCli = stwin,
  log = console.error,
} = {}) {
  if (!repo) return { ok: true, ran: false };
  // No ledger, or an empty one: nothing can be due, so there is nothing to ask.
  // `stwin sweep` refuses exactly this case ("no mission here", bin/stwin.js
  // NO_MISSION), and that refusal used to be logged as "`stwin sweep` failed"
  // every cycle on every idle worker — a failure line that was not a failure,
  // hundreds an hour, burying the ones that are (measured 2026-10-01).
  const ledger = join(repo, ".stwin", "events.jsonl");
  if (!existsSync(ledger) || !readFileSync(ledger, "utf8").trim()) return { ok: true, ran: false };
  let ran;
  try {
    ran = await runCli(["sweep"], { repo });
  } catch (err) {
    const error = err?.message || String(err);
    log(`  ⏸ decision sweep crashed: ${error} — the loop continues`);
    return { ok: false, ran: true, error };
  }
  if (!ran?.ok) {
    const error = (ran?.stderr || ran?.stdout || `stwin sweep exited ${ran?.status ?? "?"}`).trim().slice(0, 300);
    log(`  ⏸ \`stwin sweep\` failed: ${error}`);
    return { ok: false, ran: true, status: ran?.status ?? null, error };
  }
  const out = String(ran.stdout || "");
  // Only the ledger's own words say whether anything happened — echoed, never
  // restated, the same rule cmdSweep itself follows against its own ledger.
  const settled = /\bsettled\b/.test(out);
  if (settled) {
    for (const line of out.split("\n").map((l) => l.trim()).filter(Boolean)) {
      log(`  ⏲ ${line}`);
    }
  }
  return { ok: true, ran: true, settled, raw: out };
}
