// Review triage.
//
// The bottleneck with overnight agent work is not producing it — it is the
// dread of reviewing twelve hundred lines you did not write. So the runtime
// says where the risk is concentrated and, just as importantly, where it is not.
//
// The classification is deliberately conservative and explainable. Every hunk
// gets a reason a human can check, and anything the heuristics cannot account
// for is called semantic rather than waved through. Being wrong towards "please
// look at this" is cheap; being wrong the other way is how a rounding change
// ships unnoticed.
//
// Two signals, neither of which a diff viewer has:
//
//   The repetition signal — a substitution that appears identically across many
//   files is a rename. The same substitution in one file is a decision.
//
//   The ledger — the runtime knows which effects were declared as a mechanical
//   migration and which were declared as a repair, because the participant had
//   to say so before it was allowed to act.

import { isSpecPath } from "./spec.js";
import { verifierGit } from "./verify.js";

const CONTROL_FLOW = /\b(if|else|elif|for|while|return|raise|throw|try|except|catch|def|function|class|await|yield)\b/;
const OPERATORS = /(<=|>=|==|!=|<|>|\+|-|\*|\/|%)/g;

/** Paths that are runtime state, not work anyone reviews. `.stwin/` in
 *  particular holds the ledger and the capability key — a morning report that
 *  quotes a line of it has printed part of a secret.
 *
 *  The agent-settings files are here for a different reason, and it is a
 *  customer-visible one. `stwin hooks install` writes `.claude/settings.json`
 *  and `.cursor/hooks.json`, and the quickstart now runs it BEFORE `stwin start`
 *  — which it must, because `run` refuses an ungoverned agent. So those files
 *  land inside the mission's diff window without any agent having touched them,
 *  and the morning report asked the human to review six hunks of the runtime's
 *  own scaffolding instead of the one line that changed behaviour. Measured on a
 *  customer walkthrough, 2026-08-05: "REVIEW THESE 6 HUNKS", of which five were
 *  stwin's own config.
 *
 *  Excluded from REVIEW, deliberately not from git. A team that wants its hook
 *  configuration committed and shared should have it — these are project files,
 *  not runtime state, and `.gitignore`-ing them would make one product decision
 *  on the customer's behalf to fix a different product's bug. `touchesRuntime()`
 *  in hooks/lib.mjs already stops the AGENT editing them, which is the property
 *  that matters; this list only stops the report pretending the agent did. */
const NEVER_REVIEW = [
  ".stwin/", "node_modules/", "__pycache__/", ".git/",
  ".claude/", ".cursor/",
  /* STWIN WROTE THESE TWO ITSELF, at `init`, in the same second — see
   * `src/init.js:307`. They are not the agent's work and the report was
   * presenting them as if they were, which is the exact thing the paragraph
   * above says this list is for: "this list only stops the report pretending
   * the agent did".
   *
   * It is not cosmetic. `render()` shows twelve items. Measured on a 40-file
   * repository, the agent's own one-line change ranked 45 OF 45 — so the one
   * thing the founder got up to read was the one thing the report cut. */
  "contract.json", "stwin.policy.json",
  /* A generated tree, regenerated on every commit by the graphify hook in this
   * workspace. Named specifically rather than as a rule about generated output,
   * because this runtime cannot know what any other tool generates and a guess
   * would hide real work. */
  "graphify-out/",
];

/** A removed line that carried an obligation: a test declaration or an assertion. */
const WITHDRAWAL = /\b(?:test|it)\s*(?:\.\s*\w+\s*)?\(|\b(?:assert|expect)\b\s*[.(]|^\s*def\s+test_/m;

/** The multiset of operators in a block, as a comparable string. Comparing
 *  these across a hunk catches `<=` becoming `<` — an off-by-one is still an
 *  off-by-one when it is repeated across forty files. */
const opsOf = (text) => (text.match(OPERATORS) || []).sort().join(",");

/** One reviewable change: a pair of removed and added lines within a file. */
function hunksOf(diff) {
  const out = [];
  let file = null, line = 0, removed = [], added = [];

  const flush = () => {
    if (removed.length || added.length) out.push({ file, line, removed: [...removed], added: [...added] });
    removed = []; added = [];
  };

  // `---`/`+++` are FILE HEADERS only between `diff ` and the first `@@`.
  // Inside a hunk the same bytes are content: a removed SQL comment
  // `-- a/b` is the line `--- a/b`, and reading it as a header renamed the
  // hunk's file mid-stream.
  let header = false;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff ")) { flush(); header = true; continue; }
    if (header) {
      // A DELETED file emits `+++ /dev/null`, so its name lives only on the
      // `---` line. Reading the name from `+++ b/` alone left `file` null when
      // the first file in the diff was a deletion — `stwin report` threw
      // `Cannot read properties of null (reading 'startsWith')` — and when it
      // was not first, the deleted lines were attributed to the PRECEDING file,
      // so a deletion under a protected path was reported against some other
      // path, or not at all. (Found by the fourth adversarial pass,
      // 2026-08-19, rescue commit 4bb191f; still open on main 2026-10-01.)
      if (raw.startsWith("--- a/")) { file = raw.slice(6); continue; }
      if (raw.startsWith("+++ b/")) { file = raw.slice(6); continue; }
      if (!raw.startsWith("@@")) continue;   // index, mode, rename, /dev/null lines
      header = false;
    }
    if (raw.startsWith("@@")) {
      flush();
      const m = raw.match(/\+(\d+)/);
      line = m ? Number(m[1]) : 0;
      continue;
    }
    // Past the header every `-`/`+` line is content, `---`/`+++` included.
    if (raw.startsWith("-")) { removed.push(raw.slice(1)); continue; }
    if (raw.startsWith("+")) { added.push(raw.slice(1)); continue; }
    flush();
    line++;
  }
  flush();
  return out.filter((h) => h.removed.length || h.added.length);
}

/** The single token substitution a hunk performs, if it performs exactly one. */
function substitutionOf(h) {
  if (h.removed.length !== h.added.length || h.removed.length === 0) return null;
  const pairs = [];
  for (let i = 0; i < h.removed.length; i++) {
    const a = h.removed[i].trim(), b = h.added[i].trim();
    if (a === b) continue;
    pairs.push([a, b]);
  }
  if (!pairs.length) return null;

  // Reduce each line pair to what actually changed inside it.
  const diffs = new Set();
  for (const [a, b] of pairs) {
    let s = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    let e = 0;
    while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
    diffs.add(`${a.slice(s, a.length - e)}→${b.slice(s, b.length - e)}`);
  }
  return diffs.size === 1 ? [...diffs][0] : null;
}

/**
 * Classify every hunk between two revisions as mechanical or semantic.
 *
 * @param {string} repo
 * @param {string} from  revision or tag
 * @param {string} to
 * @param {object} [opts]
 * @param {string[]} [opts.protectedPaths]  paths whose changes are always flagged
 * @param {number} [opts.repetitionThreshold]  how many files make a substitution a rename
 * @returns {{semantic: object[], mechanical: object[], files: number, lines: number}}
 */
export function triage(repo, from, to = "HEAD", opts = {}) {
  const threshold = opts.repetitionThreshold ?? 3;
  const protectedPaths = opts.protectedPaths || [];

  // The one patch-producing git call on the participant's repository. A bare
  // `git diff` honours the repository's `diff.external` and textconv drivers:
  // the program ran as the operator on `stwin report`, and its output replaced
  // the patch, so hunksOf() found nothing and the review block vanished
  // (measured 2026-11-13). `--no-ext-diff --no-textconv` keep git's own patch;
  // `verifierGit` adds the hook/fsmonitor/filter/replace-ref hardening the
  // verifier uses for every call it makes on the same repository.
  let diff = "";
  try {
    diff = verifierGit(repo, ["diff", "--no-ext-diff", "--no-textconv", "-U0", `${from}..${to}`],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    return { semantic: [], mechanical: [], files: 0, lines: 0, error: `cannot diff ${from}..${to}` };
  }

  const hunks = hunksOf(diff).filter((h) => !NEVER_REVIEW.some((p) => h.file.startsWith(p)));

  // A substitution seen in many files is a rename; the same one in a single
  // file is somebody making a decision.
  const filesPerSub = new Map();
  for (const h of hunks) {
    const sub = substitutionOf(h);
    if (!sub) continue;
    if (!filesPerSub.has(sub)) filesPerSub.set(sub, new Set());
    filesPerSub.get(sub).add(h.file);
  }

  const semantic = [], mechanical = [];
  for (const h of hunks) {
    const sub = substitutionOf(h);
    const spread = sub ? filesPerSub.get(sub).size : 0;
    const body = h.added.join("\n");
    const before = h.removed.join("\n");

    let reason = null;
    // A promise being withdrawn is the most alarming thing in any diff, and it
    // is the one shape the generic rules scored LOWEST: "removes lines" fell
    // through to the bottom rank — right for code, backwards for a spec.
    // Measured 2026-08-19: the two hunks that withdrew a mission's obligations
    // sorted last of eleven. Only a net loss in a test file counts; growing the
    // suite is never this. See test/attack/the-dangerous-hunk-is-not-buried.test.js
    if (isSpecPath(h.file) && h.removed.length > h.added.length && WITHDRAWAL.test(h.removed.join("\n"))) {
      reason = "withdraws an obligation from the spec";
    } else if (protectedPaths.some((p) => h.file.startsWith(p.replace(/\*+$/, "")))) {
      reason = "touches a protected path";
    } else if (h.added.length !== h.removed.length) {
      reason = h.added.length > h.removed.length ? "adds lines" : "removes lines";
    } else if (!sub) {
      reason = "more than one kind of change in the same hunk";
    } else if (spread < threshold) {
      reason = `a change made in only ${spread} file${spread === 1 ? "" : "s"} — not a rename`;
    } else if (CONTROL_FLOW.test(body) !== CONTROL_FLOW.test(before)) {
      reason = "control flow appears or disappears";
    } else if (opsOf(before) !== opsOf(body)) {
      reason = "an operator or comparison changed";
    }

    const entry = { ...h, substitution: sub, spread, reason };
    if (reason) semantic.push(entry); else mechanical.push(entry);
  }

  // Most alarming first: a withdrawn obligation — the one change to what
  // "done" means rather than to the work — then protected paths, then added
  // logic, then the rest.
  const rank = (h) => (/withdraw/.test(h.reason) ? 0 : /protected/.test(h.reason) ? 1 : /adds lines/.test(h.reason) ? 2
    : /operator|control flow/.test(h.reason) ? 3 : 4);
  semantic.sort((a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file));

  return {
    semantic, mechanical,
    files: new Set(hunks.map((h) => h.file)).size,
    lines: hunks.reduce((n, h) => n + h.added.length + h.removed.length, 0),
  };
}

/** Render the triage as the block a human reads first thing in the morning. */
export function render(t, C = { dim: (s) => s, bold: (s) => s }) {
  if (t.error) return `  ${t.error}`;
  const L = [];
  if (!t.semantic.length && !t.mechanical.length) return "  no changes to review";

  if (t.semantic.length) {
    L.push(`REVIEW THESE ${t.semantic.length} HUNK${t.semantic.length === 1 ? "" : "S"} — the rest is mechanical`);
    for (const h of t.semantic.slice(0, 12)) {
      L.push(`  ${h.file}:${h.line}    ${C.dim(h.reason)}`);
      const sample = (h.added[0] ?? h.removed[0] ?? "").trim();
      if (sample) L.push(`      ${C.dim(sample.slice(0, 96))}`);
    }
    if (t.semantic.length > 12) L.push(C.dim(`  …and ${t.semantic.length - 12} more`));
  } else {
    L.push("Nothing needs close review — every change is a repeated substitution.");
  }

  if (t.mechanical.length) {
    const subs = [...new Set(t.mechanical.map((h) => h.substitution).filter(Boolean))];
    L.push("");
    L.push(`  ${C.dim(`the other ${t.mechanical.length} hunks: ${subs.slice(0, 3).join(", ")}${subs.length > 3 ? ` and ${subs.length - 3} more` : ""} — no logic change`)}`);
  }
  return L.join("\n");
}
