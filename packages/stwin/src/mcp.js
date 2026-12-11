// A read-only MCP server over this repository's mission ledger.
//
// Four questions an agent host may ask, and nothing else: what is the mission
// doing (`status`), what happened last (`log_tail`), what did the verifier
// record (`last_verdict`), and what is waiting on a human (`decisions`).
//
// READ-ONLY IS THE WHOLE CONTRACT, and it is not the default of the code this
// reuses. Three ordinary-looking calls in src/log.js write:
//
//   new Log(dir)          mkdirs `.stwin/`, creates an empty `events.jsonl`,
//                         and resolves the ledger key through
//                         `ensureLedgerHmacKeyFile()`, which MINTS
//                         `~/.stwin/keys/ledger-hmac` when it is absent and
//                         chmods it when it is not
//   log.headMeta()        falls through to `rebuildHeadMeta()`, which rewrites
//                         `head.json` whenever the cache disagrees
//   log.append()          takes the lock directory
//
// So this module never constructs a `Log`. It borrows the prototype's pure
// readers — `read()`, `ledgerFormat()`, `verifyChain()` — on an object built
// without the constructor, and it resolves the key by READING: the
// environment, then the key file, and if neither exists it says the head
// authentication was NOT measured instead of creating a key to measure it with.
// `test/mcp-is-read-only.test.js` hashes `.stwin/` and HOME around every call.
//
// Enforcement is not here. This server answers questions; it cannot approve,
// deny, record, verify or decide anything, and a host's own hooks remain the
// only thing that stops a tool call. A `decisions` answer names the CLI command
// a human runs to answer one; it does not offer to run it.
//
// Transport: MCP stdio — one JSON-RPC 2.0 message per line on stdin, one per
// line on stdout, nothing else on stdout. Zero dependencies, like the runtime.
//
// Run:  node src/mcp.js            (serves the repository at STWIN_REPO or cwd)

import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { Log, LedgerCorrupt, ledgerHmacKeyPath, unkeyedLedgerAllowed, resolveLedgerHmacKey } from "./log.js";
import { fold, frontier } from "./state.js";
import { pending } from "./decisions.js";

/** Newest first. The server answers in the client's version when it knows it. */
export const PROTOCOL_VERSIONS = Object.freeze(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);

const SELF = fileURLToPath(import.meta.url);
const VERSION = (() => {
  try { return JSON.parse(readFileSync(join(dirname(SELF), "..", "package.json"), "utf8")).version || "0.0.0"; }
  catch { return "0.0.0"; }
})();

/** Every tool carries the same promise, stated in the protocol's own terms. */
const READ_ONLY = Object.freeze({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });

const LOG_TAIL_MAX = 200;
const PAYLOAD_PREVIEW = 4000;

export const TOOLS = Object.freeze([
  {
    name: "status",
    title: "Mission status",
    description:
      "The mission in this repository: id, goal, phase, participant, effect outcomes, open frontier, " +
      "pending-decision count, last recorded verdict, and the ledger's integrity. Read from .stwin/events.jsonl; " +
      "nothing is written, run or decided.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "Mission status", ...READ_ONLY },
  },
  {
    name: "log_tail",
    title: "Ledger tail",
    description:
      "The last n events of the mission ledger (default 20, at most 200), optionally only effect or decision " +
      "events. Shows a damaged ledger rather than refusing it, the way `stwin log` does.",
    inputSchema: {
      type: "object",
      properties: {
        n: { type: "integer", minimum: 1, maximum: LOG_TAIL_MAX, description: "how many events, newest last" },
        only: { type: "string", enum: ["effects", "decisions"], description: "filter, as `stwin log --effects|--decisions`" },
      },
      additionalProperties: false,
    },
    annotations: { title: "Ledger tail", ...READ_ONLY },
  },
  {
    name: "last_verdict",
    title: "Last verification verdict",
    description:
      "The last VerificationVerdict the ledger recorded, as recorded. This tool re-runs nothing. " +
      "The verifier executes the participant's own code, so a recorded PASS is evidence of what the " +
      "contract command returned, not proof the participant could not influence it.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "Last verification verdict", ...READ_ONLY },
  },
  {
    name: "decisions",
    title: "Decisions waiting on a human",
    description:
      "Questions the mission has queued for a human, soonest deadline first, each with the default that " +
      "applies if nobody answers. Read-only: a human answers with `stwin decide <id> --approve|--deny`.",
    inputSchema: {
      type: "object",
      properties: { include_resolved: { type: "boolean", description: "also list answered decisions (last 50)" } },
      additionalProperties: false,
    },
    annotations: { title: "Decisions waiting on a human", ...READ_ONLY },
  },
]);

// ───────────────────────────────────────────────────────── reading, only ──

/**
 * The ledger key, found without creating anything.
 *
 * Same order as `resolveLedgerHmacKey()` — the operator's unkeyed opt-in, then
 * `STWIN_LEDGER_HMAC_KEY`, then `~/.stwin/keys/ledger-hmac` — except that an
 * absent key file is an answer here ("not measured") rather than an instruction
 * to mint one. A key that exists and cannot be read still throws: an unreadable
 * key store is not the same fact as no key store.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {{key: string|null, source: "unkeyed-allowed"|"env"|"file"|"absent", path?: string}}
 */
export function readLedgerKey(env) {
  if (unkeyedLedgerAllowed(env)) return { key: null, source: "unkeyed-allowed" };
  const fromEnv = resolveLedgerHmacKey(env, { allowFile: false }); // throws on a too-short env key
  if (fromEnv) return { key: fromEnv, source: "env" };
  const path = ledgerHmacKeyPath(env.HOME || homedir());
  let material;
  try { material = readFileSync(path, "utf8").trim(); }
  catch (err) {
    if (err.code === "ENOENT") return { key: null, source: "absent", path };
    throw new Error(`ledger key at ${path} could not be read: ${err.message}`);
  }
  if (material.length < 16) throw new Error(`ledger key at ${path} is too short (<16 chars)`);
  return { key: material, source: "file", path };
}

/**
 * A `Log` that can only read. Built without the constructor, which writes.
 * @param {string} dir @param {string|null} hmacKey
 */
function readOnlyLog(dir, hmacKey) {
  const log = Object.create(Log.prototype);
  log.dir = dir;
  log.file = join(dir, "events.jsonl");
  log.hmacKey = hmacKey;
  log.now = () => new Date().toISOString();
  return log;
}

/** The chain verdict, in words that do not let the two weaker states pass for the strong one. */
function integrity(chain, keyInfo) {
  const out = { ok: chain.ok, events: chain.events ?? null, head: chain.head ?? null };
  if (!chain.ok) {
    return { ...out, integrity: "BROKEN", seq: chain.seq ?? null, reason: chain.reason };
  }
  if (chain.keyed && !chain.legacy_head) return { ...out, integrity: "VERIFIED", key: keyInfo.source };
  const why = keyInfo.source === "absent"
    ? `no ledger key at ${keyInfo.path}; this server reads keys and never mints one, so head authentication was NOT_MEASURED`
    : keyInfo.source === "unkeyed-allowed"
      ? "STWIN_ALLOW_UNKEYED_LEDGER is set; head authentication was NOT_MEASURED"
      : "the ledger is empty, so there is no head to authenticate";
  return { ...out, integrity: "HASH_CHAIN_ONLY", key: keyInfo.source,
    note: `hash chain intact: detects crash and casual edits, NOT a deliberate rewrite — ${why}` };
}

const NO_MISSION = "no mission here — `.stwin/events.jsonl` holds no MissionCreated. A human starts one with `stwin start \"<goal>\"`.";

/**
 * Everything a tool needs, read fresh on every call (the ledger moves while
 * this server runs). Never throws for a damaged ledger: damage is a result.
 * @param {string} repo @param {Record<string, string|undefined>} env
 */
function snapshot(repo, env) {
  const dir = join(repo, ".stwin");
  if (!existsSync(join(dir, "events.jsonl"))) return { absent: true };
  const keyInfo = readLedgerKey(env);
  const log = readOnlyLog(dir, keyInfo.key);
  let events = null, corrupt = null;
  try { events = log.read(); }
  catch (err) {
    if (!(err instanceof LedgerCorrupt)) throw err;
    corrupt = err;
  }
  const chain = integrity(log.verifyChain(), keyInfo);
  if (events && !events.some((e) => e.type === "MissionCreated")) return { absent: true, chain };
  return { log, events, corrupt, chain };
}

// ──────────────────────────────────────────────────────────────── tools ──

/** A tool result. `isError` is the protocol's word for "the tool could not answer". */
function result(value, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], structuredContent: value, isError };
}

/** Status, verdict and decisions are folds; a fold over a history that cannot prove itself is not shown. */
function needIntact(snap, repo) {
  if (snap.absent) return result({ repo, mission: null, why: NO_MISSION, ledger: snap.chain ?? null });
  if (!snap.chain.ok || snap.corrupt) {
    return result({
      repo,
      ledger: snap.chain,
      why: "the ledger failed its integrity check; nothing folded from it is shown. " +
           "Read the damage with the log_tail tool (or `stwin log`). A break is never repaired automatically.",
    }, true);
  }
  return null;
}

function toolStatus(repo, env) {
  const snap = snapshot(repo, env);
  const refused = needIntact(snap, repo);
  if (refused) return refused;
  const s = fold(snap.events);
  const eff = [...s.effects.values()];
  const count = (st) => eff.filter((e) => e.status === st).length;
  return result({
    repo,
    mission: s.id,
    goal: s.goal,
    phase: s.phase,
    phase_reason: s.phaseReason,
    participant: s.participant,
    participant_alive: s.participantAlive,
    effects: {
      proposed: s.effectsProposed,
      committed: count("COMMITTED"),
      failed: count("FAILED"),
      unknown: count("UNKNOWN"),
      deferred: count("DEFERRED"),
      denied: s.denials.length,
    },
    frontier: frontier(s),
    decisions_pending: s.decisions_pending.size,
    last_verdict: s.lastVerdict ?? null,
    repairs: s.repairs,
    quarantine: s.quarantine,
    completed_at: s.completedAt,
    last_attended_at: s.lastAttendedAt,
    ledger: snap.chain,
  });
}

function preview(payload) {
  const text = JSON.stringify(payload ?? null);
  if (text.length <= PAYLOAD_PREVIEW) return payload ?? null;
  return { truncated: true, bytes: Buffer.byteLength(text, "utf8"), preview: text.slice(0, PAYLOAD_PREVIEW) };
}

function toolLogTail(repo, env, args) {
  const n = args.n ?? 20;
  if (!Number.isInteger(n) || n < 1 || n > LOG_TAIL_MAX) {
    return result({ why: `n must be an integer from 1 to ${LOG_TAIL_MAX}; got ${JSON.stringify(args.n)}` }, true);
  }
  if (args.only !== undefined && args.only !== "effects" && args.only !== "decisions") {
    return result({ why: `only must be "effects" or "decisions"; got ${JSON.stringify(args.only)}` }, true);
  }
  const snap = snapshot(repo, env);
  if (snap.absent && !snap.chain) return result({ repo, mission: null, why: NO_MISSION });

  // The one reader that must survive damage: it is how a human finds out what
  // happened. Same choice as `stwin log` — show unparseable records, never skip.
  let events = snap.events;
  if (!events) {
    events = readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8").split("\n").filter((l) => l.trim())
      .map((line, i) => {
        // A line that parses to something other than a record (`null`, `5`,
        // `[]`) is shown as damage too — dereferencing it here crashed the one
        // reader that exists to show damage.
        try { const v = JSON.parse(line); if (v && typeof v === "object" && !Array.isArray(v)) return v; } catch { /* shown below */ }
        return { __unparseable: true, seq: i + 1, line };
      });
  }
  const only = args.only === "effects" ? /^Effect/ : args.only === "decisions" ? /Decision|RuledOut/ : null;
  const kept = events.filter((e) => e.__unparseable || !only || only.test(e.type));
  const tail = kept.slice(-n).map((e) => e.__unparseable
    ? { seq: e.seq, type: "UNPARSEABLE", line: e.line.slice(0, 200) }
    : { seq: e.seq, ts: e.ts, actor: e.actor, type: e.type, payload: preview(e.payload) });
  return result({
    repo,
    total: events.length,
    matching: kept.length,
    shown: tail.length,
    events: tail,
    ledger: snap.chain,
    ...(snap.corrupt ? { damage: snap.corrupt.message } : {}),
  }, !snap.chain.ok || Boolean(snap.corrupt));
}

function toolLastVerdict(repo, env) {
  const snap = snapshot(repo, env);
  const refused = needIntact(snap, repo);
  if (refused) return refused;
  const events = snap.events;
  let at = -1;
  for (let i = events.length - 1; i >= 0; i--) if (events[i].type === "VerificationVerdict") { at = i; break; }
  const startedSince = events.slice(at + 1).some((e) => e.type === "VerificationStarted");
  if (at < 0) {
    return result({ repo, verdict: null, why: "no VerificationVerdict on this ledger — nothing has been verified",
      verification_started_without_verdict: startedSince, ledger: snap.chain });
  }
  const e = events[at];
  const p = e.payload || {};
  return result({
    repo,
    verdict: p.verdict ?? null,
    verifier: p.verifier ?? null,
    seq: e.seq,
    ts: e.ts,
    results: Array.isArray(p.results)
      ? p.results.map((r) => (typeof r?.output === "string" && r.output.length > 2000 ? { ...r, output: r.output.slice(0, 2000) } : r))
      : [],
    results_missing: !Array.isArray(p.results),
    checkout: p.checkout ?? null,
    uncommitted: p.uncommitted ?? null,
    ungraded_constraints: p.ungradedConstraints ?? [],
    spec_checked: p.specChecked ?? null,
    verification_started_without_verdict: startedSince,
    recorded_not_rerun: true,
    ledger: snap.chain,
  });
}

function toolDecisions(repo, env, args) {
  if (args.include_resolved !== undefined && typeof args.include_resolved !== "boolean") {
    return result({ why: `include_resolved must be a boolean; got ${JSON.stringify(args.include_resolved)}` }, true);
  }
  const snap = snapshot(repo, env);
  const refused = needIntact(snap, repo);
  if (refused) return refused;
  const s = fold(snap.events);
  const now = Date.now();
  const open = pending(s).map((d) => {
    const t = new Date(d.deadline).getTime();
    return {
      id: d.id,
      question: d.question,
      options: d.options,
      by_default: d.byDefault,
      deadline: d.deadline,
      // An unreadable deadline is due now, which is how applyDefaults() reads it.
      minutes_left: Number.isFinite(t) ? Math.round((t - now) / 60000) : 0,
      effect: d.effectId ?? null,
      reason: d.reason ?? null,
      queued_at: d.queuedAt ?? null,
      answer_with: `stwin decide ${d.id} --approve|--deny`,
    };
  });
  const out = { repo, pending: open, ledger: snap.chain };
  if (args.include_resolved) {
    out.resolved = s.decisions_resolved.slice(-50).map((d) => ({
      id: d.id, question: d.question ?? null, choice: d.choice, author: d.author, resolved_at: d.resolvedAt,
    }));
  }
  return result(out);
}

const HANDLERS = { status: toolStatus, log_tail: toolLogTail, last_verdict: toolLastVerdict, decisions: toolDecisions };

// ───────────────────────────────────────────────────────────── protocol ──

class RpcError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/**
 * Answer one JSON-RPC message. Returns the response object, or `null` for a
 * notification (which is never answered).
 *
 * @param {any} msg
 * @param {{repo: string, env: Record<string, string|undefined>}} ctx
 */
export function handle(msg, ctx) {
  if (msg === null || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    const id = msg && typeof msg === "object" && (typeof msg.id === "string" || typeof msg.id === "number") ? msg.id : null;
    return { jsonrpc: "2.0", id, error: { code: -32600, message: "invalid request" } };
  }
  const isNotification = !("id" in msg);
  try {
    const value = dispatch(msg.method, msg.params ?? {}, ctx);
    return isNotification ? null : { jsonrpc: "2.0", id: msg.id, result: value };
  } catch (err) {
    if (isNotification) return null;
    const code = err instanceof RpcError ? err.code : -32603;
    return { jsonrpc: "2.0", id: msg.id, error: { code, message: err.message } };
  }
}

function dispatch(method, params, ctx) {
  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "stwin", title: "stwin (read-only)", version: VERSION },
        instructions:
          "Read-only view of this repository's mission ledger (.stwin/events.jsonl). It answers status, ledger tail, last verdict " +
          "and pending decisions. It cannot approve, deny, record or verify anything.",
      };
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return {};
    case "ping":
      return {};
    case "tools/list":
      return { tools: TOOLS };
    case "tools/call": {
      const name = params.name;
      const fn = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : null;
      if (!fn) throw new RpcError(-32602, `unknown tool: ${name}`);
      const args = params.arguments ?? {};
      if (args === null || typeof args !== "object" || Array.isArray(args)) throw new RpcError(-32602, "arguments must be an object");
      const known = Object.keys(TOOLS.find((t) => t.name === name).inputSchema.properties);
      const extra = Object.keys(args).filter((k) => !known.includes(k));
      if (extra.length) return result({ why: `unknown argument(s) for ${name}: ${extra.join(", ")}` }, true);
      try { return fn(ctx.repo, ctx.env, args); }
      catch (err) { return result({ why: err.message }, true); }
    }
    default:
      throw new RpcError(-32601, `method not found: ${method}`);
  }
}

/**
 * Serve MCP over newline-delimited JSON-RPC until the input ends.
 *
 * @param {{repo?: string, env?: Record<string, string|undefined>,
 *          input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream}} [opts]
 * @returns {Promise<void>} resolves when the input closes
 */
export function serve({ repo, env = process.env, input = process.stdin, output = process.stdout } = {}) {
  const ctx = { repo: resolve(repo || env.STWIN_REPO || process.cwd()), env };
  const send = (obj) => { output.write(JSON.stringify(obj) + "\n"); };
  output.on?.("error", () => { /* the client went away; the input closing ends the loop */ });
  const rl = createInterface({ input, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); }
    catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); }
    if (Array.isArray(msg)) {
      // Batches were removed from the protocol in 2025-06-18; older clients may still send one.
      if (!msg.length) return send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request: empty batch" } });
      const out = msg.map((m) => handle(m, ctx)).filter(Boolean);
      if (out.length) send(out);
      return;
    }
    const r = handle(msg, ctx);
    if (r) send(r);
  });
  return new Promise((done) => rl.on("close", done));
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  serve().catch((err) => { process.stderr.write(`stwin mcp: ${err.message}\n`); process.exitCode = 1; });
}
