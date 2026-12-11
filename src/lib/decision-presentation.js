/**
 * A runtime gate arrives as one sentence with four facts welded together:
 *
 *   shell.run on {"command":"graphify update . --no-cluster 2>&1 | tail -5"}
 *   — intent was influenced by untrusted content effect: shell.run
 *   if nobody answers: deny at 2026-08-23T20:53:45.454Z decision: dec_12bf4d7b
 *
 * Rendered as a title, that is a wall of text with a JSON blob in the middle,
 * and the founder has to parse it themselves to find the one thing the user is being
 * asked about. Worse, on a list of four it repeats — the shape is identical
 * every time, so the differences (which command, which reason) are the part
 * that gets lost.
 *
 * This splits the known shape into fields the card already has slots for. It
 * is deliberately conservative: anything that does not match returns the
 * title untouched, so an unrecognised gate loses nothing. No fact is dropped —
 * the id and the deadline move to a `ref` line rather than disappearing.
 */

const GATE = /^(\S+)\s+on\s+(\{.*?\})\s*—\s*(.*)$/s;
const TAIL = /\s*effect:\s*\S+\s*/;
const FALLBACK = /if nobody answers:\s*(\w+)(?:\s+at\s+(\S+))?/;
const REF = /decision:\s*(\S+)/;

/** `{"command":"npm test"}` → `npm test`; falls back to the raw blob. */
function readTarget(blob) {
  try {
    const o = JSON.parse(blob);
    for (const k of ["command", "path", "file", "url", "target"]) {
      if (typeof o?.[k] === "string" && o[k]) return { key: k, value: o[k] };
    }
    const only = Object.values(o || {}).find((v) => typeof v === "string");
    return only ? { key: null, value: only } : null;
  } catch {
    return null;
  }
}

/**
 * @returns {{structured: boolean, action?: string, target?: string,
 *            mono?: boolean, why?: string, fallback?: string, ref?: string,
 *            title: string}}
 */
export function decisionHeadline(item) {
  const title = String(item?.title || "").trim();
  const m = GATE.exec(title);
  if (!m) return { structured: false, title };

  const [, action, blob, rest] = m;
  const target = readTarget(blob);
  if (!target) return { structured: false, title };

  const fb = FALLBACK.exec(rest);
  const ref = REF.exec(rest);

  // Whatever is left after the machine clauses are lifted out is the reason.
  const why = rest
    .replace(TAIL, " ")
    .replace(FALLBACK, " ")
    .replace(REF, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/, "");

  return {
    structured: true,
    action,
    target: target.value,
    mono: target.key === "command",
    why: why || undefined,
    fallback: fb ? (fb[2] ? `${fb[1]} at ${fb[2]}` : fb[1]) : undefined,
    ref: ref ? ref[1] : undefined,
    title,
  };
}
