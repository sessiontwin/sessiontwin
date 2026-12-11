// What travels, when the machine does not.
//
// MEASURED 2026-08-19: a fresh `git clone` of a mission repository contains no
// mission. `.stwin/` is gitignored by design, and the tracked-ledger finding is
// why that design is right — a live ledger committed into git goes stale and
// becomes somebody else's false evidence, which was measured overturning a true
// requirement (`stwin status` now warns about it, src/log.js).
//
// So the two facts pull against each other, and the resolution is the whole
// idea here:
//
//   LIVE LEDGER   local, mutable, hash-chained, never committed.
//   HANDOFF       explicit, immutable, STAMPED with mission id and commit,
//                 produced at a moment somebody chose. Safe to commit or send
//                 precisely because a reader can tell whose it is and when it
//                 stopped being true.
//
// A copy nobody stamped is a rumour. The runtime already draws this line
// elsewhere: an adapter is proven when a recorded observation names the ledger
// entry proving it, never when a field claims it.
//
// Plain markdown on purpose. The brief is model-agnostic because it is compiled
// from events rather than from anyone's context window, and a handoff that
// needed this runtime to read it would not survive the thing it exists for.
//
// Ported 2026-10-01 from the archived rescue branch (7220f92, with the honest
// guarantee wording of 591fd98).

import { fold, frontier, UNREADABLE_RECORD } from "./state.js";
import { compileBrief } from "./brief.js";
import { ungraded } from "./constraint.js";
import { starved, unmeasuredFiles } from "./spec.js";

/** Stamped into every handoff so a reader knows what they are holding. */
export const HANDOFF_FORMAT = "stwin.handoff.v1";

/**
 * A self-contained handoff for a successor on another machine.
 *
 * @param {object[]} events the mission's ledger
 * @param {{head?: string|null}} [opts] the commit this describes
 * @returns {string} markdown
 */
export function compileHandoff(events, { head = null } = {}) {
  const s = fold(events);
  const L = [];

  L.push(`<!-- ${HANDOFF_FORMAT} -->`);
  L.push(`# HANDOFF — ${s.goal || "(no goal recorded)"}`);
  L.push("");
  // The stamp comes FIRST. A reader who has the wrong mission needs to know
  // before they have read anything they might act on.
  L.push(`- format: \`${HANDOFF_FORMAT}\``);
  L.push(`- mission: \`${s.id || "(none)"}\``);
  L.push(`- describes commit: \`${head || "(unknown — not a git repository, or no commit yet)"}\``);
  L.push(`- mission began at: \`${s.baseRev || "(unknown)"}\``);
  L.push(`- compiled from: ${events.length} ledger event(s)`);
  L.push("");
  L.push("> If the mission id above is not the mission you are working on, STOP: this handoff");
  L.push("> describes somebody else's work. A ledger recovered from git history was measured");
  L.push("> overturning a true requirement on exactly this mistake.");
  L.push("");

  // The compiled brief is the model-agnostic core, reused rather than
  // reimplemented — two documents describing one mission would drift, and the
  // drift would land on the successor.
  L.push(compileBrief(events));
  L.push("");

  L.push("## RECORDED KNOWLEDGE — in full, because this is the copy that travels");
  if (!s.decisions.length && !s.ruledOut.length) {
    L.push("_Nothing was recorded on this mission._ That is a fact about the handoff, not a");
    L.push("statement that nothing was learned.");
    L.push("");
  }
  for (const d of s.decisions) {
    L.push(`### decision · seq ${d.seq}`);
    L.push(d.choice ?? UNREADABLE_RECORD);
    if (d.rationale) { L.push(""); L.push(d.rationale); }
    L.push("");
  }
  for (const r of s.ruledOut) {
    L.push(`### ruled out · seq ${r.seq}`);
    L.push(r.approach ?? UNREADABLE_RECORD);
    if (r.why) { L.push(""); L.push(r.why); }
    L.push("");
  }

  const honour = ungraded(s.constraints, s.contract?.invariants);
  if (honour.length) {
    L.push("## ON YOUR HONOUR — declared, and no predicate measures them");
    honour.forEach((t) => L.push(`- ${t}`));
    L.push("");
  }

  // WHAT THE VERIFIER WILL ACTUALLY DO — which is not always "refuse".
  //
  // The rescue's first version promised flatly that "the verifier will refuse"
  // a removed obligation, and an adversarial pass showed a mission where ten of
  // eleven were deleted, the verdict was PASS, and this sentence was still
  // printed underneath (591fd98). A handoff that overstates the guard teaches
  // its reader to stop checking exactly where the guard stops seeing.
  L.push("## THE EXAM — what this mission is graded against");
  const ex = s.spec?.executed || null;
  if (!s.baseRev && !ex) {
    L.push("No baseline was recorded for this mission, so the verifier cannot tell you whether a");
    L.push("test was removed, emptied or skipped. Read the diff yourself.");
  } else {
    if (s.baseRev) L.push(`- the files: every test declaration as committed at \`${s.baseRev}\``);
    if (ex) {
      const n = Array.isArray(ex.names) ? `${ex.names.length} named obligation(s)` : `a tally of ${ex.counts?.tests ?? 0} (names dropped for size)`;
      L.push(`- the runner: ${n} reported by the start-check`);
    }
    L.push("");
    L.push("Adding to these is progress. Removing one is an amendment to the contract.");
    if (starved(ex)) {
      const files = unmeasuredFiles(ex);
      L.push("");
      L.push(`⚠ ${files.length} test file(s) produced no obligations when this baseline was taken ` +
             `(${files.join(", ")}), so the runner never counted their obligations. The verifier falls back ` +
             `to reading the files, which catches a deletion but cannot see a test that stops running for any ` +
             `other reason. Treat this as the floor, not the whole exam.`);
    } else {
      L.push("The verifier refuses a decrease on either axis it measured — the files and the runner's own");
      L.push("tally. It cannot see a promise that keeps its name, its count and its assertions while its");
      L.push("meaning is weakened; that judgement is yours.");
    }
  }
  L.push("");

  const open = frontier(s);
  L.push("## STILL OPEN");
  if (!open.length) L.push("_Nothing._");
  open.forEach((o) => L.push(`- ${o.kind}: ${o.id || ""} ${o.detail || ""}`.trimEnd()));
  L.push("");
  return L.join("\n");
}
