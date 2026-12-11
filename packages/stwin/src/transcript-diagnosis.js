// Why the participant did nothing, read out of the transcript it already wrote.
//
// MEASURED 2026-08-19, on this runtime. A governed `claude-code` launch returned
// `moved:false, inert:true`. The supervisor did everything right — refused the
// completion claim, swapped the participant, abandoned with an accurate reason —
// and every surface a founder reads said the agent had done nothing.
//
// The cause was already on disk, in the transcript this runtime had captured
// itself, repeated on nine consecutive tool calls:
//
//     Error: EACCES: permission denied, open '/private/tmp/gov/src/add.js'
//
// The agent was not idle. Every write it attempted was refused by the operating
// system. Those two states want opposite responses — "swap the model" versus
// "fix the path" — and the runtime reported the one that leads nowhere. Finding
// the real cause took forty minutes of reading a file the runtime owns.
//
// This codebase's rule is that a refusal which does not name the way out is a
// dead end. "It did nothing", printed next to a file that says why, is that
// defect with a different subject.
//
// DELIBERATELY NARROW. Only the DOMINANT repeated error is reported. One error
// is an agent having a bad turn; the same error many times is the mission's
// actual blocker, and at 3am only the second one is worth a founder's attention.
// It is a diagnosis, never a verdict: nothing here can change PASS or FAIL.

import { readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";

/** Enough of the tail to see a pattern, bounded so a 200MB log cannot be inhaled. */
const TAIL_BYTES = 512 * 1024;
/** Below this, a repeated failure is indistinguishable from a bad turn. */
const MIN_REPEATS = 2;

function tail(path) {
  const size = statSync(path).size;
  if (size <= TAIL_BYTES) return readFileSync(path, "utf8");
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(TAIL_BYTES);
    readSync(fd, buf, 0, TAIL_BYTES, size - TAIL_BYTES);
    // The first line is almost certainly severed; JSON.parse rejects it and the
    // caller skips it, which is the whole handling this needs.
    return buf.toString("utf8");
  } finally { closeSync(fd); }
}

/**
 * The shape of a failure, with the parts that vary between instances removed —
 * paths, ids, numbers, quoted strings. Two refusals to write two different files
 * are ONE blocker, and counting them separately is how a pattern hides.
 */
export function errorSignature(message) {
  return String(message)
    .replace(/'[^']*'|"[^"]*"/g, "…")
    .replace(/\/[^\s'"]+/g, "…")
    .replace(/\b[0-9a-f]{7,}\b/gi, "…")
    .replace(/\b\d+\b/g, "…")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/** Every error string this line carries, whatever shape the vendor used. */
function errorsIn(event) {
  const out = [];
  const push = (v) => { if (typeof v === "string" && v.trim()) out.push(v.trim()); };
  if (event?.tool_use_result && typeof event.tool_use_result === "string" &&
      /error/i.test(event.tool_use_result)) push(event.tool_use_result);
  const content = event?.message?.content;
  if (Array.isArray(content)) {
    for (const b of content) {
      if (b?.is_error) push(typeof b.content === "string" ? b.content : JSON.stringify(b.content));
    }
  }
  return out;
}

/**
 * The one failure that best explains an inert launch, or `null`.
 *
 * Never throws: this runs on the abandon path, where an exception would replace
 * an accurate reason with a stack trace — the exact trade this module exists to
 * improve.
 *
 * @param {string} transcriptPath
 * @returns {{message: string, count: number, signature: string}|null}
 */
export function dominantToolError(transcriptPath) {
  let text;
  try { text = tail(transcriptPath); } catch { return null; }

  /** @type {Map<string, {message: string, count: number}>} */
  const seen = new Map();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }   // severed or malformed: skip
    // One tool call is ONE failure. A vendor line carries the same error twice —
    // once as `tool_use_result`, once inside `message.content[].is_error` — and
    // counting both turned a single bad turn into a "repeated" blocker.
    const perEvent = new Set();
    for (const msg of errorsIn(e)) {
      const sig = errorSignature(msg);
      if (!sig || perEvent.has(sig)) continue;
      perEvent.add(sig);
      const hit = seen.get(sig);
      if (hit) hit.count += 1;
      else seen.set(sig, { message: msg.slice(0, 300), count: 1 });
    }
  }

  let best = null;
  for (const [signature, v] of seen) {
    if (v.count < MIN_REPEATS) continue;
    if (!best || v.count > best.count) best = { ...v, signature };
  }
  return best;
}

/** The sentence a founder is owed beside "it did nothing". */
export function inertReason(diag) {
  if (!diag) return null;
  return `every attempt failed the same way ${diag.count}× — ${diag.message.split("\n")[0].slice(0, 160)}`;
}
