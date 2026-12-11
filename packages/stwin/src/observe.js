// Watching the worker.
//
// The runtime's workers are the tools the operator already uses — Claude Code,
// Cursor — driven remotely instead of by hand in twenty terminals. Until this
// file existed the supervisor launched one with `stdio: "inherit"` and learned
// exactly three things about it: that it exited, with what code, and whether the
// ledger moved while it ran. Its transcript went to the operator's terminal and
// nowhere else, so nothing downstream could read what the tool said, what it
// spent, which model actually answered, or how to continue the conversation.
//
// THE LAW THIS FILE DOES NOT TOUCH.
//
//   Super Agent decides · Runtime governs · Worker executes · Verifier decides
//   whether it actually worked.
//
// Everything here is observation and control. Not one function in this file
// decides whether an effect may happen — that path is unchanged and unchangeable
// from here: tool call → hooks/pre-tool.mjs → policy → twin → capability →
// execute → independent verify → ledger. Reading what a worker said can never
// become permission for what it did.
//
// Three primitives, each closing a gap that was measured rather than imagined:
//
//   TranscriptSink   tee, don't swallow. The operator keeps their live view AND
//                    the runtime keeps the bytes, under a hard cap so a runaway
//                    tool cannot fill the disk or the heap.
//   parseAgentResult the tool's OWN accounting — session id, tokens, cost, stop
//                    reason — read from the format it was asked to emit.
//   attributedModel  which model actually answered, from the usage table and
//                    never from the model's self-report.

import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
// One money formatter for the whole runtime. This file printed `toFixed(4)`
// while `budget.fmt()` and the brief printed `toFixed(0)`, which is how the
// same mission could read `$0.0199` to the operator and `$0` to the model.
// `src/budget.js` imports nothing, so there is no cycle here.
import { fmtUsd } from "./budget.js";

/**
 * Where a mission's per-launch transcripts live.
 *
 * `.stwin/` is already the mission home — the ledger, the head cache, the
 * compiled brief and the installed hooks are all there, and both `verify()`
 * (src/verify.js:38) and the code indexer (src/graph.js:35) skip it, so a
 * transcript can never leak into the tree the verifier grades. That property is
 * the reason this is not `logs/` or a temp directory: an artifact the verifier
 * can see is an artifact that can change a verdict.
 */
export function transcriptDir(repo) {
  return join(repo, ".stwin", "transcripts");
}

/**
 * The default cap on ONE launch's stored transcript.
 *
 * Not a guess at how much a tool says — a bound on how much damage a tool that
 * says too much can do. Above it the sink stops writing the middle and keeps the
 * head and the tail, which is the shape that preserves both halves anyone reads:
 * the head says how the launch started, the tail carries the tool's own result
 * object.
 */
export const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024;

/**
 * The tail kept in memory, for two purposes at once: the elided-middle recovery
 * above, and the window `parseAgentResult` reads. It is a FIXED ceiling — the
 * ring drops the oldest chunk rather than growing — so an infinite stdout costs
 * this many bytes of heap and no more. That is the whole answer to "a runaway
 * output must not exhaust memory".
 */
export const TAIL_BYTES = 512 * 1024;

/**
 * A bounded tee.
 *
 * Bytes go three places and the three are deliberately not the same:
 *
 *   the operator   unbounded, live, exactly as before. A human watching a run
 *                  must still see it — swallowing the transcript to capture it
 *                  would trade one blindness for another. A terminal is a
 *                  stream, not a store, so there is nothing here to bound.
 *   the file       bounded head, then nothing, then the tail at close.
 *   the ring       bounded tail, always, so the parser has a window whether or
 *                  not the cap was reached.
 *
 * `bytes` counts what the child PRODUCED, not what was stored — a truncated
 * transcript that reported its own truncated size would understate the runaway
 * it exists to survive.
 */
export class TranscriptSink {
  /**
   * @param {string|null} path        file to write, or null for memory only
   * @param {object} [opts]
   * @param {number} [opts.maxBytes]  total stored cap
   * @param {number} [opts.tailBytes] the in-memory window
   * @param {(s:string)=>void|null} [opts.tee]  the operator's live view
   */
  constructor(path, { maxBytes = MAX_TRANSCRIPT_BYTES, tailBytes = TAIL_BYTES, tee = null } = {}) {
    // A cap that is not a positive number is not a cap. `maxBytes: NaN` would
    // make every `written < headBudget` comparison false — which does not fail
    // the bound, it deletes it, and nothing goes red (rule 11). Refuse the
    // argument rather than carry it.
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error(`maxBytes must be a positive number, got ${maxBytes}`);
    if (!Number.isFinite(tailBytes) || tailBytes <= 0) throw new Error(`tailBytes must be a positive number, got ${tailBytes}`);

    this.path = path;
    this.maxBytes = maxBytes;
    this.tailBytes = Math.min(tailBytes, maxBytes);
    this.headBudget = Math.max(0, maxBytes - this.tailBytes);
    this.tee = tee;

    this.bytes = 0;          // produced by the child
    this.stored = 0;         // written to the head
    this.truncated = false;
    this.tail = [];          // Buffer[] — the ring
    this.tailLen = 0;
    this.stream = null;
    this.error = null;

    if (path) {
      try {
        mkdirSync(join(path, ".."), { recursive: true });
        this.stream = createWriteStream(path, { flags: "w", mode: 0o600 });
        // A write error must not take the mission down with it. A transcript is
        // evidence, and losing evidence is a fact to record — never an exception
        // thrown out of the supervisor's watch loop, which is a supervised
        // process halting the process supervising it.
        this.stream.on("error", (e) => { this.error = String(e?.message || e); });
      } catch (e) {
        this.error = String(e?.message || e);
        this.stream = null;
      }
    }
  }

  /** @param {Buffer|string} chunk */
  write(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    if (!buf.length) return;
    this.bytes += buf.length;

    if (this.tee) { try { this.tee(buf.toString("utf8")); } catch { /* the view is not the record */ } }

    // Head, while there is budget. A chunk that straddles the boundary is split
    // rather than dropped whole, so the cap is a byte count and not a chunk
    // count — a tool emitting one enormous line would otherwise store nothing.
    if (this.stream && this.stored < this.headBudget) {
      const room = this.headBudget - this.stored;
      const head = buf.length <= room ? buf : buf.subarray(0, room);
      try { this.stream.write(head); } catch (e) { this.error = String(e?.message || e); }
      this.stored += head.length;
      if (head.length < buf.length) this.truncated = true;
    } else if (this.stream) {
      this.truncated = true;
    }

    // Tail ring: append, then drop from the front until it fits. Fixed ceiling.
    this.tail.push(buf);
    this.tailLen += buf.length;
    while (this.tailLen > this.tailBytes && this.tail.length > 1) {
      this.tailLen -= this.tail.shift().length;
    }
    if (this.tailLen > this.tailBytes && this.tail.length === 1) {
      const only = this.tail[0];
      this.tail[0] = only.subarray(only.length - this.tailBytes);
      this.tailLen = this.tailBytes;
    }
  }

  /** The last `tailBytes` the child produced, as text. */
  tailText() { return Buffer.concat(this.tail, this.tailLen).toString("utf8"); }

  /**
   * `tailWhole` says whether `tailText()` still holds EVERY byte the child
   * produced. It is not `!truncated`: a launch that wrote more than the ring
   * holds but less than the cap is stored in full (`truncated: false`), and its
   * ring is still only the last `tailBytes`. A tally read off the ring covers
   * the whole launch only when this is true.
   *
   * @returns {Promise<{path:string|null,bytes:number,stored:number,truncated:boolean,elided:number,tailWhole:boolean,error:string|null}>}
   */
  async close() {
    // OUTPUT THAT OUTRAN THE HEAD IS NOT THEREFORE OUTPUT THAT WAS LOST.
    //
    // `truncated` is set the moment the head budget (maxBytes − tailBytes) is
    // spent, but everything after the head is still in the ring until the ring
    // itself has to drop something. Writing the whole ring after the head then
    // stored its overlap with the head twice, under a banner announcing "0
    // byte(s) elided", and reported `truncated: true` for a launch that never
    // reached the cap. So when the ring still holds every byte the head did
    // not, only those bytes are written, and nothing was truncated. (Which
    // window a tool tally covers is a different question — the ring's, not
    // the file's — and `tailWhole` below answers it.)
    const rest = this.bytes - this.stored;
    if (this.stream && this.truncated && rest <= this.tailLen) {
      const ring = Buffer.concat(this.tail, this.tailLen);
      try { this.stream.write(ring.subarray(ring.length - rest)); } catch (e) { this.error = String(e?.message || e); }
      this.stored += rest;
      this.truncated = false;
    }
    const elided = this.truncated ? Math.max(0, this.bytes - this.stored - this.tailLen) : 0;
    if (this.stream) {
      if (this.truncated) {
        // Say what is missing, in the file, where whoever reads it is looking.
        // A transcript that silently drops its middle is a transcript that lies
        // by omission — and the tail below is the half that carries the tool's
        // own result object, so it is not optional.
        try {
          this.stream.write(`\n\n… [stwin: ${elided} byte(s) elided — transcript capped at ${this.maxBytes}] …\n\n`);
          this.stream.write(Buffer.concat(this.tail, this.tailLen));
        } catch (e) { this.error = String(e?.message || e); }
      }
      await new Promise((r) => this.stream.end(r));
    }
    return {
      path: this.path, bytes: this.bytes, stored: this.stored,
      truncated: this.truncated, elided, tailWhole: this.bytes <= this.tailLen, error: this.error,
    };
  }
}

/**
 * The last JSON object in a block of text.
 *
 * Line-oriented and bounded, because that is what the tools emit: `claude
 * --output-format json` prints one object, `--output-format stream-json` prints
 * one per line and the LAST one is the result. Scanning candidate `{` positions
 * across the whole buffer would be quadratic on exactly the runaway output the
 * cap above exists to survive.
 *
 * @param {string} text
 * @param {(o:object)=>boolean} [want]  which object counts
 */
export function lastJsonObject(text, want = () => true) {
  const lines = String(text || "").split("\n");
  const from = Math.max(0, lines.length - MAX_SCAN_LINES);
  for (let i = lines.length - 1; i >= from; i--) {
    const s = lines[i].trim();
    if (!s.startsWith("{") || !s.endsWith("}")) continue;
    try { const o = JSON.parse(s); if (o && typeof o === "object" && want(o)) return o; } catch { /* prose */ }
  }
  // A pretty-printed object spans lines, so try the whole (already bounded)
  // window once as well. Last, not first: the cheap exact case must not pay for
  // the rare one.
  const whole = String(text || "").trim();
  if (whole.startsWith("{") && whole.endsWith("}")) {
    try { const o = JSON.parse(whole); if (o && typeof o === "object" && want(o)) return o; } catch { /* not JSON */ }
  }
  return null;
}

const MAX_SCAN_LINES = 4000;

/**
 * Which model ACTUALLY answered.
 *
 * NEVER the model's self-report. Measured against the real CLI: asked twice with
 * an identical prompt, the same request said "claude-sonnet-5" once and
 * "claude-sonnet-4-6" the next, while the usage table said sonnet-5 both times.
 * Self-report is generation; the usage table is accounting. For a product whose
 * ledger claims per-mission model provenance, only the latter is evidence.
 *
 * And never `Object.keys(modelUsage)[0]` either. The CLI runs a small helper
 * model of its own alongside the one you asked for, so the table routinely holds
 * two entries and the order is not a promise.
 *
 * The prototype this was lifted from ranked by output tokens, and that rule is
 * WRONG on real data. Measured on this machine, 2026-08-10, one `claude -p`:
 *
 *     claude-opus-4-8[1m]        in 2    out 4    cost $0.019935   ← the answer
 *     claude-haiku-4-5-20251001  in 441  out 13   cost $0.000506   ← housekeeping
 *
 * The helper generated MORE output tokens than the model that answered, so
 * "most output tokens" names the helper. The ladder below is ordered by how much
 * each rung is accounting rather than heuristic:
 *
 *   1. the entry whose in/out counts EQUAL the top-level `usage` block. That
 *      block is the answering model's own accounting (2/4 above, matching opus
 *      exactly), so this is an identity, not a ranking. It is the rung that
 *      would have caught the defect above.
 *   2. an explicit `--model` that appears in the table — the operator said so
 *   3. cost. A helper is a cheap model doing a small job; a rank by money is
 *      wrong only if a 20×-cheaper model does 20× the work.
 *   4. the requested name, so the field is never invented and never empty.
 *
 * RUNGS 1 AND 2 USED TO BE THE OTHER WAY ROUND, and that ordering credited the
 * wrong model whenever the requested name appeared in the table only as the CLI
 * HELPER — `--model haiku` on a run the router answered with opus would be
 * recorded as a haiku mission, with the accounting sitting right there saying
 * otherwise. `--model` is INTENT; the in/out identity is what happened. The
 * whole point of this function is that accounting outranks assertion, and an
 * operator's flag is still an assertion. It survives at rung 2, which is where
 * it belongs: it answers when the accounting cannot.
 *
 * Reachability today is low — no built-in adapter sets `model` — and that is
 * exactly why it was worth fixing before routing exists rather than after.
 *
 * @param {object|null|undefined} modelUsage  the CLI's per-model table
 * @param {{requested?:string|null, usage?:object|null}} [ctx]
 * @returns {string|null}
 */
export function attributedModel(modelUsage, { requested = null, usage = null } = {}) {
  const table = modelUsage && typeof modelUsage === "object" && !Array.isArray(modelUsage) ? modelUsage : null;
  const keys = table ? Object.keys(table) : [];
  if (!keys.length) return requested || null;

  const num = (v) => (Number.isFinite(v) ? v : null);
  const inOf = (k) => num(table[k]?.inputTokens) ?? num(table[k]?.input_tokens);
  const outOf = (k) => num(table[k]?.outputTokens) ?? num(table[k]?.output_tokens);
  const costOf = (k) => num(table[k]?.costUSD) ?? num(table[k]?.costUsd) ?? null;

  // 1 — the accounting identity. Ahead of `requested`, because this is the
  // rung that is evidence rather than intent.
  const ui = num(usage?.input_tokens) ?? num(usage?.inputTokens);
  const uo = num(usage?.output_tokens) ?? num(usage?.outputTokens);
  if (ui !== null && uo !== null) {
    const exact = keys.filter((k) => inOf(k) === ui && outOf(k) === uo);
    // Exactly one, deliberately. Two entries that both match are two entries
    // this rule cannot tell apart, and picking either would be a guess wearing
    // an identity's clothes — fall through to the next rung instead.
    if (exact.length === 1) return exact[0];
  }

  // 2 — the operator said so, and the accounting could not answer.
  if (requested && keys.includes(requested)) return requested;

  // 3 — money. `null` costs sort below any real one rather than comparing
  // false-y against 0, so a table with no cost data falls to rung 4 intact.
  const priced = keys.filter((k) => costOf(k) !== null);
  if (priced.length) {
    return priced.reduce((best, k) => (costOf(k) > costOf(best) ? k : best), priced[0]);
  }
  return requested || keys[0];
}

/**
 * Every other model that saw this prompt. Recorded, not hidden — an audit trail
 * that omits a model which read the brief is not an audit trail.
 */
export function helperModels(modelUsage, ctx = {}) {
  const table = modelUsage && typeof modelUsage === "object" && !Array.isArray(modelUsage) ? modelUsage : null;
  if (!table) return [];
  const attributed = attributedModel(table, ctx);
  return Object.keys(table).filter((k) => k !== attributed);
}

/**
 * Token counts, or `null` — never a zero nobody measured.
 *
 * `src/budget.js` already draws this line for money and for tokens
 * (`isMeasuredTokens`, `fmtTokens`): an unmeasured sum displayed as 0 is
 * indistinguishable from a free mission, which is how a budget dimension quietly
 * stops being enforced while still appearing on the dashboard. So a result whose
 * usage block is missing, malformed, or negative reports `null` and is counted
 * as unmeasured — it does not report `{input: 0, output: 0}`.
 *
 * CACHE CREATION IS AN INPUT TOKEN. `cache_creation_input_tokens` was read by
 * nothing here, and on a long agentic run it is routinely the largest single
 * component of the bill — 50,000 of them vanished from a measured launch while
 * the meter reported `{input:100, output:10, cachedInput:900}` and looked
 * healthy doing it. It is folded into `input` rather than exposed as a fourth
 * field for two reasons, and only the second is about tests:
 *
 *   · the measuring participant wrapper under `bin/` already computes
 *     `input = input_tokens + cache_creation_input_tokens`. (Named obliquely on
 *     purpose: a test under `test/` asserts that no file in `src/` mentions it
 *     by name, because the day the runtime knows its participants' models the
 *     two-loop boundary has a hole. The rule holds for a comment too.) Two
 *     meters in one repository disagreeing about what an input token IS is a
 *     worse defect than either being wrong, because no reader can tell which
 *     number they are holding. One definition, both meters.
 *   · a fourth key would change this function's return shape, and the shape is
 *     what `state.js` folds and what the ledger stores. Old ledgers would then
 *     carry a field new readers expect and old ones do not — for a number that
 *     is, definitionally, part of the input.
 *
 * The price difference (cache creation bills at 1.25× input) is a MONEY
 * question, and money is measured by the provider, not derived here. The token
 * ceiling counts tokens.
 *
 * Cache READ tokens stay in their own field, as before: they bill at ~0.1× and
 * `consumed()` has never counted them against the ceiling.
 *
 * A cache field that is PRESENT but unreadable makes the whole measurement
 * unmeasured, rather than silently contributing zero. Same law as the rest of
 * the file: a measurement is whole or it does not exist.
 */
export function tokensFrom(usage) {
  if (!usage || typeof usage !== "object") return null;
  const n = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
  const base = n(usage.input_tokens) ?? n(usage.inputTokens);
  const output = n(usage.output_tokens) ?? n(usage.outputTokens);
  if (base === null || output === null) return null;
  // `present` is asked before `readable`, so an absent field is the documented
  // default (0) while a malformed one is a broken measurement. `x ?? 0` cannot
  // tell those apart, and that is the whole reason 50,000 tokens could vanish.
  const part = (...keys) => {
    const k = keys.find((key) => usage[key] !== undefined && usage[key] !== null);
    if (k === undefined) return 0;
    return n(usage[k]);
  };
  const created = part("cache_creation_input_tokens", "cacheCreationInputTokens");
  const cached = part("cache_read_input_tokens", "cacheReadInputTokens");
  if (created === null || cached === null) return null;
  return { input: base + created, output, cachedInput: cached };
}

/**
 * Read a worker's own account of the launch out of its captured stdout.
 *
 * Formats are DECLARED by the adapter (`result:` in the descriptor), never
 * sniffed. Sniffing would make the runtime's reading of a transcript depend on
 * what the transcript happens to contain, and the transcript is written by the
 * supervised process — the same provenance that made `requires` an injection
 * vector (K0.2). An adapter that declares no format is read as `null`, which is
 * "this tool does not report", not "this tool reported nothing".
 *
 * @param {string} text     captured stdout (the bounded tail is enough)
 * @param {string|null} format
 * @param {{requested?:string|null}} [ctx]
 * @returns {null | {
 *   sessionId: string|null, model: string|null, helperModels: string[],
 *   tokens: {input:number,output:number,cachedInput:number}|null,
 *   costUsd: number|null, stopReason: string|null, numTurns: number|null,
 *   toolDurationMs: number|null, isError: boolean, resultText: string|null,
 * }}
 */
export function parseAgentResult(text, format, { requested = null } = {}) {
  if (format !== "claude-json") return null;
  const o = lastJsonObject(text, (x) => x.type === "result" || typeof x.session_id === "string");
  if (!o) return null;

  const usage = o.usage && typeof o.usage === "object" ? o.usage : null;
  const cost = Number.isFinite(o.total_cost_usd) && o.total_cost_usd >= 0 ? o.total_cost_usd : null;

  return {
    // A session id is only carried forward if it LOOKS like one. See
    // `isSessionId` — this value reaches a child process's argv.
    sessionId: isSessionId(o.session_id) ? o.session_id : null,
    model: attributedModel(o.modelUsage, { requested, usage }),
    helperModels: helperModels(o.modelUsage, { requested, usage }),
    tokens: tokensFrom(usage),
    costUsd: cost,
    stopReason: typeof o.stop_reason === "string" ? o.stop_reason
              : typeof o.subtype === "string" ? o.subtype : null,
    numTurns: Number.isFinite(o.num_turns) ? o.num_turns : null,
    toolDurationMs: Number.isFinite(o.duration_ms) ? o.duration_ms : null,
    // `=== true` and not truthiness: `is_error: "no"` is truthy, and a result
    // object is written by the process being supervised.
    isError: o.is_error === true,
    resultText: typeof o.result === "string" ? o.result.slice(0, 4000) : null,
  };
}

/**
 * Is this a session id this runtime will put on a command line?
 *
 * The value is read out of a transcript the supervised process wrote, and it is
 * about to become an argv word next to `--resume`. `spawn` without a shell means
 * it cannot become a second command — but it CAN become a second FLAG:
 * `--dangerously-skip-permissions` is a perfectly good string, and a worker that
 * can choose its successor's flags is a worker that can disarm the thing
 * watching it.
 *
 * Every tool this runtime resumes uses a UUID, so the check is the shape rather
 * than a denylist of flags — a denylist against a vendor CLI that adds flags on
 * its own schedule is the wrong shape, exactly as `governed()` says of the hook
 * bypass flags.
 */
/**
 * THE MOST TOOL NAMES ONE LAUNCH'S TALLY WILL CARRY.
 *
 * A bound on damage, not a guess at behaviour: a participant that invents a new
 * tool name on every call must not be able to grow a ledger row without limit.
 * Above it the tally keeps the most-used names and says how many it dropped, so
 * a reader is never shown a short list that looks complete.
 */
export const MAX_TOOL_NAMES = 40;

/** The most invocations of ONE tool the tally will count before it stops. */
export const MAX_TOOL_USES = 10_000;

/**
 * WHICH TOOLS THE PARTICIPANT ACTUALLY USED, counted from its own stream.
 *
 * WHY THIS EXISTS. `skill_carries` on the control plane records that a skill
 * was GRANTED into a claim and that the worker reported it MATERIALIZED to
 * disk. Its own table comment says there is no column for whether the model
 * FIRED it, "because nothing in this architecture can observe that decision".
 * That was true of the DATABASE and of the Edge. It was never quite true here:
 * `--output-format stream-json` prints every `tool_use` block the model emits,
 * with the tool's NAME, and `renderStreamEvent` has been showing them to the
 * operator all along. Nobody counted them.
 *
 * WHAT A COUNT HERE PROVES, exactly: that a tool with this name was invoked
 * this many times in this launch. It does NOT prove the model followed what
 * the tool told it, and for a skill it does not prove the skill's rule changed
 * a single line of the work — only that the model went and read it. The
 * distance between "invoked" and "followed" is not measurable by anything in
 * this system, so nothing here is named "used".
 *
 * A malformed line is skipped rather than guessed at, and skipping is counted:
 * a tally over a stream half of which could not be parsed must not read as a
 * tally over the stream.
 *
 * @param {string} text   raw stream-json, whole or tail
 * @returns {{uses: Array<{name: string, count: number}>, total: number, skills: Array<{name: string, count: number}>, dropped: number, unparsed: number}}
 */
export function toolUsesFrom(text) {
  const counts = new Map();
  const skills = new Map();
  let total = 0;
  let unparsed = 0;
  for (const line of String(text ?? "").split("\n")) {
    const t = line.trim();
    if (!t || !t.startsWith("{")) continue;          // prose, a banner, a blank — not an event
    let o;
    try { o = JSON.parse(t); } catch { unparsed += 1; continue; }
    if (o?.type !== "assistant") continue;
    for (const b of o.message?.content || []) {
      if (b?.type !== "tool_use") continue;
      const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 64) : "(unnamed)";
      const n = counts.get(name) ?? 0;
      if (n < MAX_TOOL_USES) counts.set(name, n + 1);
      total += 1;
      /* A skill invocation names WHICH skill in its own input. The key is read
       * defensively — this is the participant's output, and the shape belongs
       * to a vendor that may change it — and an invocation whose skill cannot
       * be named still counts as a Skill use above. */
      if (name === "Skill") {
        const raw = b.input?.skill ?? b.input?.name ?? b.input?.command;
        const slug = typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 64) : null;
        if (slug) skills.set(slug, (skills.get(slug) ?? 0) + 1);
      }
    }
  }
  const rank = (m) => [...m.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const all = rank(counts);
  return {
    uses: all.slice(0, MAX_TOOL_NAMES),
    dropped: Math.max(0, all.length - MAX_TOOL_NAMES),
    total,
    skills: rank(skills).slice(0, MAX_TOOL_NAMES),
    unparsed,
  };
}

export function isSessionId(v) {
  return typeof v === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/**
 * The operator's live view of a stream the runtime asked to be machine-readable.
 *
 * `--output-format stream-json` is what makes a launch legible to the RUNTIME.
 * On its own it makes the launch illegible to the HUMAN, and trading one
 * blindness for the other would not be a fix — the brief for this work says tee,
 * don't swallow, and a wall of JSON is a swallow with extra steps.
 *
 * So the bytes go to the transcript raw (evidence must not be pre-digested) and
 * through here to the terminal (a person must be able to watch). What the
 * operator sees is BETTER than what `stdio: "inherit"` gave them, not merely
 * different: plain `claude -p` prints its answer when the turn is over, whereas
 * these events arrive as the agent works.
 *
 * THE RULE THAT MAKES THIS SAFE: a line this renderer cannot parse is printed
 * VERBATIM. A renderer that drops what it does not understand is a renderer that
 * hides the one line that mattered — the stack trace, the auth failure, the
 * vendor's new event type. Rendering is a courtesy; showing is the contract.
 *
 * @param {string|null} format
 * @param {(s:string)=>void} write   where the human is looking
 * @returns {(s:string)=>void}       feed it raw chunks
 */
export function liveRenderer(format, write) {
  if (format !== "claude-json") return write;      // nothing to render; pass through
  let buf = "";
  const line = (s) => {
    const t = s.trim();
    if (!t) return;
    if (!t.startsWith("{")) { write(s + "\n"); return; }      // not an event: show it
    let o;
    try { o = JSON.parse(t); } catch { write(s + "\n"); return; }   // unparseable: show it
    const out = renderStreamEvent(o);
    // `null` is "deliberately quiet" (the result object, which the supervisor
    // summarises itself); `undefined` is "I do not know this event", and an
    // unknown event is shown rather than dropped.
    if (out === null) return;
    if (out === undefined) { write(s + "\n"); return; }
    if (out) write(out + "\n");
  };
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); }
    // A partial line is held, not printed twice. It is flushed by the next chunk
    // or, if the child dies mid-line, lost from the VIEW only — the transcript
    // has every byte, which is the half that has to be complete.
    if (buf.length > 64 * 1024) { write(buf); buf = ""; }   // a line that never ends is still shown
  };
}

/** @returns {string|null|undefined} text to show · null to stay quiet · undefined for "unknown" */
function renderStreamEvent(o) {
  switch (o?.type) {
    case "assistant": {
      const parts = [];
      for (const b of o.message?.content || []) {
        if (b?.type === "text" && b.text) parts.push(b.text);
        else if (b?.type === "tool_use") parts.push(`  ⚙ ${b.name} ${clip(JSON.stringify(b.input), 160)}`);
        else if (b?.type === "thinking") parts.push("  … thinking");
      }
      return parts.join("\n");
    }
    case "user": {
      // Tool results coming back. Clipped hard: this is the noisiest event in
      // the stream and the transcript keeps it in full.
      const b = (o.message?.content || []).find((x) => x?.type === "tool_result");
      if (!b) return null;
      const body = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
      return `  ↩ ${clip(String(body).replace(/\s+/g, " "), 160)}`;
    }
    case "system":
      return o.subtype === "init"
        ? `  ▸ session ${o.session_id ?? "?"}${o.model ? ` · ${o.model}` : ""}`
        : null;
    case "result":
      return null;                          // the supervisor prints the summary
    case "rate_limit_event":
      return o.rate_limit_info?.status && o.rate_limit_info.status !== "allowed"
        ? `  ⚠ rate limit: ${o.rate_limit_info.status}` : null;
    case "stream_event":
      return null;                          // partial deltas, off by default
    default:
      return undefined;                     // unknown: show the raw line
  }
}

const clip = (s, n) => (String(s ?? "").length > n ? String(s).slice(0, n) + "…" : String(s ?? ""));

/**
 * A human line for a launch that has just ended, for the operator watching.
 *
 * The transcript is the evidence and this is the summary; they are different
 * jobs and this one must never be the only thing written. Rule 7's shape: a
 * timeout says TIMEOUT, never a quiet nothing.
 */
export function renderLaunchResult(r) {
  const bits = [];
  // `TIMEOUT` on its own asserts the participant was stopped. When the kill was
  // refused it was not, so the summary must not be the one place that still says
  // it was — same rule as the line above, one step further.
  bits.push(
    r.kill_refused
      ? `${r.reason.toUpperCase()} · NOT KILLED (${r.kill_refused}) · still running as pid ${r.orphan_pid ?? "unknown"}`
      : r.reason === "exit" ? `exit ${r.code}${r.signal ? ` (${r.signal})` : ""}` : r.reason.toUpperCase(),
  );
  if (Number.isFinite(r.durationMs)) bits.push(`${Math.round(r.durationMs / 1000)}s`);
  if (r.model) bits.push(r.model);
  if (r.helperModels?.length) bits.push(`+${r.helperModels.length} helper`);
  if (r.tokens) bits.push(`${(r.tokens.input + r.tokens.output).toLocaleString("en-US")} tok`);
  else bits.push("tokens —");
  // `fmtUsd` returns "$—" for anything that is not a finite number, which is
  // the same dash every other unmeasured surface prints.
  bits.push(fmtUsd(r.costUsd));
  if (r.sessionId) bits.push(`session ${r.sessionId.slice(0, 8)}`);
  if (r.transcript?.truncated) bits.push(`transcript TRUNCATED (${r.transcript.elided}B elided)`);
  return bits.join(" · ");
}
