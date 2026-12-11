// Which exact `shell.run` commands has the owner already approved often enough
// that the user might pre-authorise them themselves?
//
// `shell.run` is IRREVERSIBLE, so R1 in twin.js abstains on it at any
// confidence and no amount of precedent ever shortens that approval. The only
// lever that reaches it is an envelope a human mints (`stwin preauth`), and the
// narrowest safe envelope is an exact-set one over named command strings.
//
// This module only READS. It derives candidates from the same evidence the Twin
// uses — `preferences()`: human decisions in this mission's ledger plus sealed
// precedent from earlier missions — and prints the envelope a human would have
// to issue. It issues nothing, so the two-loop rule holds: a recommendation,
// never an update.

import { MIN_SUPPORT, preferences, targetClass } from "./twin.js";

export const SUGGEST_KIND = "shell.run";

const COMPOUND = /[;&|`$<>(){}\n\\]/;

/**
 * The exact command behind each `shell.run` target class in this mission's
 * ledger — only for effects a HUMAN decided. An undecided effect is authored by
 * the participant alone, so letting it resolve a stored key would let the
 * participant choose which string a key the owner approved stands for.
 * @returns {Map<string, Set<string>>}
 */
export function exactCommands(state, events) {
  const queued = new Map();
  const decided = new Set();
  for (const e of Array.isArray(events) ? events : []) {
    if (e?.type === "DecisionQueued") queued.set(e.payload?.id, e.payload?.effectId);
    else if (e?.type === "DecisionResolved" && e.payload?.author === "human"
      && (e.payload.choice === "approve" || e.payload.choice === "deny") && queued.has(e.payload.id)) {
      decided.add(queued.get(e.payload.id));
    }
  }
  const out = new Map();
  for (const id of decided) {
    const e = state?.effects?.get?.(id);
    if (e?.kind !== SUGGEST_KIND || typeof e.target?.command !== "string") continue;
    const t = targetClass(e.target, e.kind);
    if (!out.has(t)) out.set(t, new Set());
    out.get(t).add(e.target.command);
  }
  return out;
}

/**
 * Recover the exact command string behind a Twin class key, or say why not.
 *
 * The key is `kind|target|reversibility|hour`, and only the target can contain
 * `|`. When this mission's ledger still holds the effect, the command is read
 * from the effect — exact. A key from the precedent store of an earlier mission
 * carries only the target class, `command=<bytes>` plus `;key=*` for any other
 * target key, and a command may itself contain `;`. So a stored key is read
 * only when its target contains no `;` at all — then it has exactly one key and
 * the bytes are the command. Anything else is skipped as ambiguous: a wrong
 * guess would suggest an envelope over a string the owner never approved.
 *
 * @param {string} key
 * @param {Map<string, Set<string>>} [exact]  from `exactCommands(state, events)`
 * @returns {{command: string} | {skip: string}}
 */
export function commandFromClassKey(key, exact = new Map()) {
  if (typeof key !== "string") return { skip: "unreadable" };
  const first = key.indexOf("|");
  const last = key.lastIndexOf("|");
  const mid = last > 0 ? key.lastIndexOf("|", last - 1) : -1;
  if (first < 0 || mid <= first) return { skip: "unreadable" };
  if (key.slice(0, first) !== SUGGEST_KIND) return { skip: "other-kind" };

  const target = key.slice(first + 1, mid);
  // `command=*` is a pre-2026-08-10 generalised class: it names no command.
  if (target === "command=*") return { skip: "generalised" };
  const known = exact.get(target);
  if (known && known.size === 1) return { command: [...known][0] };
  if (known && known.size > 1) return { skip: "ambiguous" };

  if (!target.startsWith("command=")) return { skip: "no-command" };
  const rest = target.slice("command=".length);
  if (rest.includes(";")) return { skip: "ambiguous" };
  if (!rest.trim()) return { skip: "empty" };
  return { command: rest };
}

/**
 * @param {object} state   the folded mission
 * @param {object[]} events the mission's ledger
 * @param {{repo?: string|null, secret?: string|null, minSupport?: number}} [opts]
 * @returns {{minSupport: number, candidates: Array<{command: string, approvals: number, lastTs: string, compound: boolean, evidence: Array<number|string>}>, withDenial: number, belowSupport: number, vetoedBySkippedDenial: number, skipped: Record<string, number>}}
 */
export function suggestEnvelopes(state, events, { repo = null, secret = null, minSupport = MIN_SUPPORT } = {}) {
  if (!Number.isInteger(minSupport) || minSupport < MIN_SUPPORT) {
    throw new Error(`minSupport must be a whole number of at least ${MIN_SUPPORT}, got ${JSON.stringify(minSupport)}`);
  }
  const byCommand = new Map();
  const skipped = {};
  const deniedKeys = [];
  const exact = exactCommands(state, events);
  for (const rec of preferences(state, events, repo, secret).values()) {
    if (typeof rec.key === "string" && rec.key.startsWith(`${SUGGEST_KIND}|`) && rec.deny > 0) deniedKeys.push(rec.key);
    const parsed = commandFromClassKey(rec.key, exact);
    if (parsed.skip === "other-kind") continue;
    if (parsed.skip) { skipped[parsed.skip] = (skipped[parsed.skip] || 0) + 1; continue; }
    const agg = byCommand.get(parsed.command) || { command: parsed.command, approve: 0, deny: 0, lastTs: rec.lastTs, evidence: [] };
    agg.approve += rec.approve;
    agg.deny += rec.deny;
    agg.evidence.push(...rec.evidence);
    if (rec.lastTs > agg.lastTs) agg.lastTs = rec.lastTs;
    byCommand.set(parsed.command, agg);
  }

  // A denial filed under a key the parser skips still names its command. Any
  // denied key containing `command=<C>` vetoes C — over-excluding is the safe
  // direction; a denial lost to parsing would read as "never denied".
  const vetoed = (c) => deniedKeys.some((k) => k.includes(`command=${c}`));
  const all = [...byCommand.values()];
  const clean = all.filter((a) => a.deny === 0 && !vetoed(a.command));
  const candidates = clean
    .filter((a) => a.approve >= minSupport)
    .sort((a, b) => b.approve - a.approve || (a.command < b.command ? -1 : 1))
    .map((a) => ({ command: a.command, approvals: a.approve, lastTs: a.lastTs, compound: COMPOUND.test(a.command), evidence: a.evidence }));
  return {
    minSupport,
    candidates,
    withDenial: all.filter((a) => a.deny > 0).length,
    belowSupport: clean.filter((a) => a.approve < minSupport).length,
    vetoedBySkippedDenial: all.filter((a) => a.deny === 0 && vetoed(a.command)).length,
    skipped,
  };
}

/** Quote one argument for a POSIX shell, so the printed line can be pasted as-is. */
export function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** The exact-set matcher for these commands, foreground only, in the shape the policy matcher reads. */
export function coversFor(commands) {
  return { kind: { eq: SUGGEST_KIND }, "target.command": { in: [...commands] }, "target.background": { exists: false } };
}

/** The line a human would run to issue the envelope. Printed, never executed. */
export function envelopeCommand(commands, { ttl = "12h", maxUses = 20 } = {}) {
  if (!commands.length) return null;
  return `stwin preauth --covers ${shellQuote(JSON.stringify(coversFor(commands)))} --ttl ${ttl} --max-uses ${maxUses}`;
}
