/**
 * A RECEIPT A REVIEWER CAN CARRY AWAY FROM THIS MAC.
 *
 * Teams review work through pull requests, and until this file the work and its
 * verdict stayed in one checkout on one machine: the ledger is `.stwin/
 * events.jsonl`, and nobody outside this Mac reads it. A receipt is the short,
 * portable statement of what was graded and how — written beside the ledger
 * after a mission is graded, as JSON (`receipt.json`) and as a few lines of
 * markdown (`receipt.md`) that can be pasted into a PR body.
 *
 * WHAT IT IS: a FOLD OF THE LEDGER. Every field except five is computed from
 * the ledger by `buildReceipt` and nothing else, so anyone holding the ledger
 * can recompute it (`checkReceipt`, `morning receipt <mission> --check`). The
 * five that the ledger does not hold are kept apart under `observed`, each
 * named for where it came from:
 *
 *   cloud_mission_id  the Mission Control row this run reported to (null when
 *                     it reported to none)
 *   head_commit       `git rev-parse HEAD` when the receipt was written. The
 *                     verifier grades "clean worktree @ HEAD" and stwin does
 *                     not write that commit into the verdict, so the receipt
 *                     says where its head commit came from rather than
 *                     implying the ledger recorded it.
 *   stwin_version     the version of the stwin package this morning runs
 *   written_at        when the receipt was written
 *   agent_git_config_withheld
 *                     the git configuration morning did NOT hand the agent
 *                     (lib/stwin.js: git configuration reaches the agent by
 *                     allowlist) — `git config <key>` and git's own GIT_*
 *                     names, NAMES ONLY, never a value, read from morning's
 *                     environment when it launched the mission; null when
 *                     the receipt was not written by the run that launched it
 *   agent             ONLY when the hire named a roster agent: which text
 *                     (slug + sha256 of the body) this machine handed the
 *                     participant, how, or the named reason it refused the
 *                     slug (lib/roster-agent.js). Absent otherwise, so an
 *                     unbound mission's receipt is unchanged.
 *
 * WHAT IT IS NOT, and the receipt says so in its own words: a signature. The
 * hash chain recomputes or it does not, and `chain_recomputes` reports which —
 * but whoever can write this machine's files can rewrite the ledger and
 * recompute every hash in it. So no receipt calls itself tamper-proof, and none
 * calls its verifier independent: stwin names its grader "independent-verifier"
 * because it is not the participant's process, but it runs on the same Mac
 * and, for most bars, executes the participant's own code
 * (stwin/docs/FINDING-2026-08-25-verifier-executes-participant-code.md —
 * mitigated, not closed). The verifier's raw name is therefore not copied in.
 *
 * THE LABEL. A PASS whose graded commands ran code from the repository being
 * graded reads `PASS (participant-executed)` — the same label the repo-tests
 * bar already carries (`REPO_TESTS_PASS_LABEL`). Only a bar whose every graded
 * command is morning's own typed verifier (`path-exists`, `grep-q`: it reads
 * one file and runs none of the repository's code) reads a bare `PASS`. A
 * command morning cannot see inside is counted as participant-executed: the
 * label may understate a PASS, never overstate one.
 */
import { writeFileNoFollowWithin } from "./fs-trust.js";
import { existsSync, readFileSync, readdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync } from "node:fs";
import { createRequire } from "node:module";
import { git, spawnGit } from "./git.js";
import { join } from "node:path";
import { homedir } from "node:os";
import { hashEvent } from "stwin";
import { inferOutcome, evidenceResults } from "./ledger.js";
import { REPO_TESTS_PASS_LABEL } from "./done-when.js";

export const RECEIPT_SCHEMA = "morning.receipt/1";
export const RECEIPT_JSON = "receipt.json";
export const RECEIPT_MD = "receipt.md";
export const LEDGER_FILE = "events.jsonl";

/** The receipt's own statement of what it is. One sentence, in every receipt. */
export const RECEIPT_STATEMENT = "Recomputed from the mission's local stwin ledger; anyone holding that ledger can "
  + "recompute it. It is not a signature: whoever can write the files on the machine that ran the mission can "
  + "rewrite the ledger and recompute every hash in it.";

const GENESIS = "0".repeat(64);
/** Typed verifiers whose program is morning's own and which run no repository code. */
// `department` reads the deliverable and the files it cites with
// lib/department/department-grade.js, and runs none of the repository's code:
// it spawns no process at all — not even git, whose repository config
// (core.fsmonitor) runs a program on an index read. Held by
// test/a-department-bar-is-graded-in-the-customers-own-checkout.test.js.
const READ_ONLY_TYPED = new Set(["path-exists", "grep-q", "department"]);

function bodyOf(e) {
  return e?.payload || e?.data || {};
}
function typeOf(e) {
  return e?.type || e?.event || null;
}
function str(v) {
  return typeof v === "string" && v.trim() ? v : null;
}
/** `observed.agent_git_config_withheld` as stored: a list of names, or null when none was recorded. */
function withheldNames(v) {
  return Array.isArray(v) ? v.filter((n) => typeof n === "string" && n.trim()) : null;
}
/**
 * The names as they may be written into a receipt a reviewer carries away: a
 * key can hold a path (`url./Users/<name>/mirror/.insteadOf`), and a receipt
 * shows no home directory (test/a-receipt-shows-no-home-directory.test.js).
 */
function portableNames(names) {
  if (!Array.isArray(names)) return null;
  const home = homedir();
  return names.map((n) => (home && home !== "/" ? String(n).split(home).join("~") : String(n)));
}

/**
 * Parse a ledger file's text. A line that does not parse is counted, never
 * skipped in silence — `readLocalEvents` drops them, which is right for a step
 * mirror and wrong for a receipt that reports whether the chain holds.
 */
export function parseLedger(text) {
  const events = [];
  let unparsed = 0;
  for (const line of String(text || "").split("\n")) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { unparsed += 1; }
  }
  return { events, unparsed };
}

export function readLedger(stwinDir) {
  const path = join(stwinDir, LEDGER_FILE);
  if (!existsSync(path)) return null;
  return parseLedger(readFileSync(path, "utf8"));
}

/** Does every event link to the one before it, and does every hash recompute? */
function chainRecomputes(events, unparsed) {
  if (unparsed > 0 || !events.length) return false;
  let prev = GENESIS;
  for (const ev of events) {
    if (!ev || typeof ev !== "object") return false;
    const { prev: p, hash, ...core } = ev;
    if (p !== prev || typeof hash !== "string") return false;
    if (hashEvent(p, core) !== hash) return false;
    prev = hash;
  }
  return true;
}

/**
 * Which graded commands ran code the participant could have written?
 * @returns {{executed: boolean, reasons: string[]}}
 */
function participantExecution(contract, verdict) {
  const executed = [];
  let readOnlyTyped = 0;
  const predicates = [
    ...(Array.isArray(contract?.outcomes) ? contract.outcomes : []),
    ...(Array.isArray(contract?.invariants) ? contract.invariants : []),
  ];
  for (const p of predicates) {
    if (!p || typeof p !== "object") continue;
    const id = str(p.id) || "(unnamed)";
    if (str(p.pass_label)) {
      executed.push(`"${id}" carries the label ${p.pass_label}`);
      continue;
    }
    if (!str(p.run)) continue;
    const typed = p.typed && typeof p.typed === "object" ? p.typed.verifier : null;
    if (READ_ONLY_TYPED.has(typed) && p.run.includes("typed-verifier.js")) {
      readOnlyTyped += 1;
      continue;
    }
    executed.push(`"${id}" runs a command in the graded checkout`);
  }
  const setup = bodyOf(verdict).setup;
  if (setup && typeof setup === "object") {
    executed.push(`the verifier ran an install step in the graded checkout${str(setup.run) ? ` (${setup.run})` : ""}`);
  }
  if (executed.length) return { executed: true, reasons: executed };
  return {
    executed: false,
    reasons: [readOnlyTyped
      ? "every graded command was morning's typed verifier (path-exists / grep-q / department), which reads files and runs none of the repository's code"
      : "no graded predicate ran a command"],
  };
}

function contractBar(contract) {
  const outcomes = (Array.isArray(contract?.outcomes) ? contract.outcomes : [])
    .filter((o) => o && typeof o === "object")
    .map((o) => ({
      id: str(o.id),
      run: str(o.run),
      typed: o.typed && typeof o.typed === "object" ? o.typed : null,
      pass_label: str(o.pass_label),
    }));
  const invariants = (Array.isArray(contract?.invariants) ? contract.invariants : [])
    .filter((i) => i && typeof i === "object")
    .map((i) => ({ id: str(i.id), assert: str(i.assert) || (str(i.run) ? "run" : null) }));
  const primary = outcomes.find((o) => o.id === "done-when") || outcomes.find((o) => o.run) || null;
  return {
    done_when: primary?.run || null,
    typed_verifier: primary?.typed?.verifier || null,
    typed: primary?.typed || null,
    outcomes,
    invariants,
  };
}

/**
 * The receipt for a graded ledger, or null when there is nothing to receipt:
 * no mission on the ledger, or a mission no verifier ever graded. A receipt
 * for an ungraded mission would be a document about a verdict that never
 * happened.
 *
 * Pure: the same ledger and the same `observed` give the same receipt, byte
 * for byte, which is what `checkReceipt` relies on.
 *
 * @param {{events: object[], unparsed?: number}} ledger
 * @param {{cloud_mission_id?: string|null, head_commit?: string|null, stwin_version?: string|null, written_at?: string|null, agent?: object|null}} [observed]
 */
export function buildReceipt(ledger, observed = {}) {
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  const unparsed = Number.isInteger(ledger?.unparsed) ? ledger.unparsed : 0;
  const created = events.find((e) => typeOf(e) === "MissionCreated");
  const verdicts = events.filter((e) => typeOf(e) === "VerificationVerdict");
  const verdict = verdicts[verdicts.length - 1];
  if (!created || !verdict) return null;

  const obs = {
    cloud_mission_id: str(observed.cloud_mission_id) || null,
    head_commit: str(observed.head_commit) || null,
    stwin_version: str(observed.stwin_version) || null,
    written_at: str(observed.written_at) || null,
    agent_git_config_withheld: withheldNames(observed.agent_git_config_withheld),
  };
  // The roster agent this machine handed the participant (lib/roster-agent.js).
  // Not in the ledger — stwin records no agent — so it is an observation, kept
  // under `observed` like the head commit, and present ONLY when there was a
  // slug: an unbound mission's receipt is byte for byte the receipt before this.
  const agent = observedAgent(observed.agent);
  if (agent) obs.agent = agent;

  const c = bodyOf(created);
  const v = bodyOf(verdict);
  const word = typeof v.verdict === "string" ? v.verdict.toUpperCase() : null;
  const exec = participantExecution(c.contract, verdict);
  const label = word === "PASS" ? (exec.executed ? REPO_TESTS_PASS_LABEL : "PASS") : (word || "NO VERDICT WORD");
  const outcome = inferOutcome(events);
  const completed = events.find((e) => typeOf(e) === "MissionCompleted");
  const last = events[events.length - 1];

  const resolutions = events.filter((e) => typeOf(e) === "DecisionResolved");
  const byAuthor = (a) => resolutions.filter((e) => bodyOf(e).author === a).length;

  return {
    schema: RECEIPT_SCHEMA,
    what_this_is: RECEIPT_STATEMENT,
    mission: {
      local_id: str(c.id),
      cloud_id: obs.cloud_mission_id,
      goal: typeof c.goal === "string" ? c.goal : null,
    },
    bar: contractBar(c.contract),
    verdict: {
      word,
      label,
      participant_executed: word === "PASS" ? exec.executed : null,
      label_reasons: exec.reasons,
      mission_status: outcome.status,
      mission_summary: outcome.summary,
      graded_in: str(v.checkout),
      results: (evidenceResults(v.results) || []).map((r) => ({ id: r.id || null, status: r.status || null })),
    },
    ledger: {
      file: `.stwin/${LEDGER_FILE}`,
      events: events.length,
      unparsed_lines: unparsed,
      head_seq: Number.isInteger(last?.seq) ? last.seq : null,
      head_hash: str(last?.hash),
      verdict_seq: Number.isInteger(verdict.seq) ? verdict.seq : null,
      verdict_hash: str(verdict.hash),
      chain_recomputes: chainRecomputes(events, unparsed),
    },
    commits: {
      base: str(c.baseRev),
      base_source: "MissionCreated.baseRev in the ledger",
      head: obs.head_commit,
      head_source: "git rev-parse HEAD when this receipt was written — the ledger does not record the graded commit",
    },
    human_interventions: {
      count: byAuthor("human"),
      what_counts: "queued decisions a person answered (DecisionResolved, author human)",
      settled_by_default: byAuthor("default"),
      settled_by_twin: byAuthor("twin"),
    },
    timestamps: {
      mission_created: str(created.ts),
      verdict: str(verdict.ts),
      mission_completed: str(completed?.ts),
      ledger_last_event: str(last?.ts),
      receipt_written: obs.written_at,
    },
    stwin: { version: obs.stwin_version },
    ...(agent ? { agent } : {}),
    observed: obs,
  };
}

/** A copy of the observed agent record, or null. Plain JSON only, so a recompute agrees with what was stored. */
function observedAgent(a) {
  if (!a || typeof a !== "object" || Array.isArray(a) || !str(a.slug)) return null;
  try { return JSON.parse(JSON.stringify(a)); } catch { return null; }
}

/** The receipt.md row for the roster agent, or null when there was none. */
function agentRow(a) {
  if (!a) return null;
  if (a.applied === true) {
    return `| Employee agent | roster ${code(a.slug)} · body sha256 ${code(a.body_sha256)} · ${cell(a.delivery)}`
      + `${a.main_thread_agent === false ? " — not launched as the main-thread agent" : ""}`
      + " (this machine's observation; the ledger does not record it) |";
  }
  return `| Employee agent | roster ${code(a.slug)} REFUSED — ${cell(a.refused)}: ${cell(a.reason)}; ran with the department template only |`;
}

function cell(v, cap = 300) {
  const s = String(v ?? "—").replace(/\s+/g, " ").trim();
  const capped = s.length > cap ? `${s.slice(0, cap)}…` : s;
  return capped.replace(/\|/g, "\\|") || "—";
}
function code(v, cap = 300) {
  if (v === null || v === undefined || v === "") return "—";
  const s = cell(v, cap).replace(/`/g, "'");
  return `\`${s}\``;
}

/**
 * The Done-when cell for a reader who is not on this Mac. A bar that is
 * morning's own typed verifier is stored (and graded) as the absolute argv this
 * machine runs — node's path and typed-verifier.js's path, both under the
 * customer's home directory. receipt.json keeps that argv, because it is what
 * the verifier ran and the JSON must recompute from the ledger; the markdown,
 * which becomes a PR body, says the bar in plain words instead. Only when the
 * command really is morning's verifier program (the test `participantExecution`
 * applies): a typed NAME on any other command is shown as the command it is.
 * @returns {string|null} the plain words, or null to show the command
 */
function typedBarWords(bar) {
  const t = bar?.typed;
  if (!t || !READ_ONLY_TYPED.has(t.verifier)) return null;
  if (!str(bar.done_when) || !bar.done_when.includes("typed-verifier.js")) return null;
  if (!str(t.path)) return null;
  if (t.verifier === "path-exists") return `path-exists: ${cell(t.path)}`;
  if (t.verifier === "department") {
    return str(t.department) ? `department: ${cell(t.department)} document ${cell(t.path)}` : null;
  }
  if (typeof t.pattern !== "string" || !t.pattern) return null;
  return `grep-q: ${cell(t.path)} contains ${cell(JSON.stringify(t.pattern))}`;
}

/** The markdown a reviewer reads — and the body of a draft PR. */
export function receiptMarkdown(r) {
  const lines = [];
  lines.push("## Mission receipt");
  lines.push("");
  lines.push(`**Verdict:** ${r.verdict.label} · **mission:** ${r.verdict.mission_status}`);
  if (r.verdict.word === "PASS") {
    lines.push("");
    lines.push(r.verdict.participant_executed
      ? "The verifier ran code from the repository it was grading, so this PASS rests on the participant's own code: "
        + r.verdict.label_reasons.join("; ") + "."
      : `Why the label is a bare PASS: ${r.verdict.label_reasons.join("; ")}.`);
  }
  lines.push("");
  lines.push("| | |");
  lines.push("|---|---|");
  lines.push(`| Goal | ${cell(r.mission.goal, 500)} |`);
  lines.push(`| Mission | ${code(r.mission.local_id)}${r.mission.cloud_id ? ` · Mission Control ${code(r.mission.cloud_id)}` : ""} |`);
  const words = typedBarWords(r.bar);
  if (words) {
    lines.push(`| Done-when | ${words} (morning's typed verifier) |`);
  } else {
    lines.push(`| Done-when | ${code(r.bar.done_when)} |`);
    lines.push(`| Typed verifier | ${r.bar.typed ? code(JSON.stringify(r.bar.typed)) : "none"} |`);
  }
  const results = r.verdict.results.map((x) => `${x.id ?? "?"} ${x.status ?? "?"}`).join(", ");
  lines.push(`| Graded | ${cell(results || "no per-predicate results on the verdict")} · ${cell(r.verdict.graded_in)} |`);
  lines.push(`| Base commit | ${code(r.commits.base)} |`);
  lines.push(`| Head commit | ${code(r.commits.head)} (read from git when this receipt was written; the ledger does not record it) |`);
  lines.push(`| Human interventions | ${r.human_interventions.count} — queued decisions answered by a person |`);
  lines.push(`| Ledger head | seq ${r.ledger.head_seq ?? "—"} · ${code(r.ledger.head_hash)} · hash chain ${r.ledger.chain_recomputes ? "recomputes" : "does NOT recompute"} |`);
  lines.push(`| Started → graded | ${cell(r.timestamps.mission_created)} → ${cell(r.timestamps.verdict)} |`);
  lines.push(`| stwin | ${cell(r.stwin.version)} |`);
  const withheld = r.observed?.agent_git_config_withheld;
  lines.push(`| Git config withheld from the agent | ${!Array.isArray(withheld) ? "not recorded (this receipt was not written by the run that launched the agent)"
    : withheld.length ? `${withheld.length} — ${withheld.map((n) => code(n, 200)).join(", ")} (names only; no value is recorded)` : "none"} |`);
  const agent = agentRow(r.agent);
  if (agent) lines.push(agent);
  lines.push("");
  lines.push(`_${r.what_this_is} Recompute: \`morning receipt ${r.mission.local_id ?? "<mission>"} --check\`._`);
  lines.push("");
  lines.push(`_${OBSERVED_STATEMENT}_`);
  return lines.join("\n") + "\n";
}

function canonicalJson(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
}

/** Field paths where `a` and `b` differ (leaves only). */
function differences(a, b, at = "") {
  if (canonicalJson(a) === canonicalJson(b)) return [];
  const objects = a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b);
  if (!objects) return [at || "(root)"];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].sort().flatMap((k) => differences(a[k], b[k], at ? `${at}.${k}` : k));
}

/**
 * Recompute a stored receipt from a ledger, with the receipt's own `observed`
 * inputs. `ok` only when every field agrees AND the chain recomputes — a
 * receipt that agrees with a ledger whose hashes do not hold has agreed with
 * nothing in particular.
 */
export function checkReceipt(receipt, ledger) {
  const again = buildReceipt(ledger, receipt?.observed || {});
  if (!again) return { ok: false, differences: ["(the ledger holds no graded mission)"], chain_recomputes: false };
  const diff = differences(receipt, again);
  return { ok: diff.length === 0 && again.ledger.chain_recomputes, differences: diff, chain_recomputes: again.ledger.chain_recomputes };
}

/** What a recompute cannot reach, said in every receipt's markdown. */
export const OBSERVED_STATEMENT = "Not in the ledger, so a recompute cannot check them: the Mission Control id, the "
  + "head commit, the stwin version, the time the receipt was written and the git config withheld from the agent. "
  + "`morning receipt` checks the head commit against this repository's git history and the written time against the "
  + "verdict; the Mission Control id, the stwin version and the withheld git config are the receipt file's own statement.";

function gitStatus(repo, args) {
  const r = spawnGit(repo, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return r.error ? null : r.status;
}

/**
 * The `observed` fields, checked against what is not the receipt file.
 *
 * `checkReceipt` rebuilds a receipt WITH its own `observed` inputs, so those
 * four fields agree with the ledger by construction: a forged head commit or
 * Mission Control id recomputed as faithfully as a true one. Two of them can
 * still be held to something on this machine:
 *   head_commit   must be a commit in `repo`, descending from the base commit
 *                 the ledger records (MissionCreated.baseRev) when that base
 *                 is in `repo` too
 *   written_at    must be a time, and not before the verdict it receipts
 * The other two have no witness here, and are returned as `unchecked`: the
 * Mission Control id (the ledger records none; only Mission Control could
 * confirm it) and the stwin version.
 *
 * @returns {{differences: string[], checked: string[], unchecked: string[]}}
 */
export function checkObserved(receipt, repo) {
  const obs = receipt?.observed || {};
  const differences = [];
  const checked = [];
  const unchecked = [];
  const head = str(obs.head_commit);
  if (head) {
    if (!/^[0-9a-f]{40,64}$/.test(head)) {
      differences.push("observed.head_commit (not a commit id)");
    } else if (gitStatus(repo, ["rev-parse", "--git-dir"]) !== 0) {
      unchecked.push(`head commit ${head.slice(0, 12)} (${repo} has no git repository to look it up in)`);
    } else if (gitStatus(repo, ["cat-file", "-e", `${head}^{commit}`]) !== 0) {
      differences.push("observed.head_commit (no such commit in this repository)");
    } else {
      const base = str(receipt?.commits?.base);
      if (base && /^[0-9a-f]{40,64}$/.test(base) && gitStatus(repo, ["cat-file", "-e", `${base}^{commit}`]) === 0) {
        const anc = gitStatus(repo, ["merge-base", "--is-ancestor", base, head]);
        if (anc === 0) checked.push(`head commit ${head.slice(0, 12)} is in this repository and descends from the base commit the ledger records`);
        else if (anc === 1) differences.push("observed.head_commit (does not descend from the base commit the ledger records)");
        else unchecked.push(`head commit ${head.slice(0, 12)} (git could not say whether it descends from the base commit)`);
      } else {
        checked.push(`head commit ${head.slice(0, 12)} is in this repository`);
        unchecked.push(`whether head commit ${head.slice(0, 12)} descends from the base commit (the base commit is not in this repository)`);
      }
    }
  }
  const written = str(obs.written_at);
  if (written) {
    const t = Date.parse(written);
    const verdictAt = Date.parse(receipt?.timestamps?.verdict ?? "");
    if (Number.isNaN(t)) differences.push("observed.written_at (not a time)");
    else if (!Number.isNaN(verdictAt) && t < verdictAt) differences.push("observed.written_at (before the verdict it receipts)");
  }
  if (str(obs.cloud_mission_id)) unchecked.push(`Mission Control id ${obs.cloud_mission_id}`);
  if (str(obs.stwin_version)) unchecked.push(`stwin version ${obs.stwin_version}`);
  if (Array.isArray(obs.agent_git_config_withheld)) {
    unchecked.push(`git config withheld from the agent (${obs.agent_git_config_withheld.length} names)`);
  }
  if (obs.agent && str(obs.agent.slug)) {
    unchecked.push(`employee agent ${obs.agent.slug}${str(obs.agent.body_sha256) ? ` (body sha256 ${obs.agent.body_sha256.slice(0, 12)})` : ""} — the ledger does not record which agent text was handed over`);
  }
  return { differences, checked, unchecked };
}

export function stwinVersion() {
  try {
    return createRequire(import.meta.url)("stwin/package.json").version || null;
  } catch { return null; }
}

function gitHead(repo) {
  try {
    const out = git(repo, ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return /^[0-9a-f]{40,64}$/.test(out) ? out : null;
  } catch { return null; }
}

function writeAtomic(dest, contents) {
  const tmp = `${dest}.${process.pid}.tmp`;
  const fd = openSync(tmp, "w", 0o644);
  try {
    writeFileSync(fd, contents);
    try { fsyncSync(fd); } catch { /* unsupported — the rename still orders it */ }
  } finally { closeSync(fd); }
  renameSync(tmp, dest);
}

/**
 * Write `receipt.json` and `receipt.md` beside the repo's ledger. Skips —
 * writing nothing — when the ledger holds no graded mission.
 *
 * @returns {{ok: true, receipt: object, markdown: string, path: string, mdPath: string}
 *          | {ok: false, skipped: true, reason: string}}
 */
export function writeReceipt(repo, { cloudMissionId = null, now = new Date(), headCommit, agentGitConfigWithheld = null, agent = null } = {}) {
  const dir = join(repo, ".stwin");
  const ledger = readLedger(dir);
  if (!ledger) return { ok: false, skipped: true, reason: "no ledger" };
  const receipt = buildReceipt(ledger, {
    cloud_mission_id: cloudMissionId,
    head_commit: headCommit === undefined ? gitHead(repo) : headCommit,
    stwin_version: stwinVersion(),
    written_at: now.toISOString(),
    agent_git_config_withheld: portableNames(agentGitConfigWithheld),
    ...(agent ? { agent } : {}),
  });
  if (!receipt) return { ok: false, skipped: true, reason: "the ledger holds no graded mission" };
  const markdown = receiptMarkdown(receipt);
  const path = join(dir, RECEIPT_JSON);
  const mdPath = join(dir, RECEIPT_MD);
  // Never through a symlink at, or above, the receipt (SEC-09 class).
  writeFileNoFollowWithin(repo, path, JSON.stringify(receipt, null, 2) + "\n", { mode: 0o644, dirMode: 0o755 });
  writeFileNoFollowWithin(repo, mdPath, markdown, { mode: 0o644, dirMode: 0o755 });
  return { ok: true, receipt, markdown, path, mdPath };
}

/**
 * Every receipt this repository holds for `mission` — the live ledger's and
 * every archived one's (`<git-dir>/morning/archives/*`, or an in-tree
 * `.stwin.*` where there was no git directory). `mission` is a local stwin id
 * (`mi_…`) or a Mission Control id, exact or a unique prefix of 6+ characters.
 *
 * @param {string|null} archiveRoot  `ledgerArchiveRoot(repo)` — passed in so
 *   this module does not import run.js.
 * @returns {{matches: {dir: string, receipt: object}[], known: string[]}}
 */
function ledgerDirs(repo, archiveRoot) {
  const dirs = [join(repo, ".stwin")];
  const list = (root) => { try { return readdirSync(root); } catch { return []; } };
  if (archiveRoot) for (const n of list(archiveRoot)) dirs.push(join(archiveRoot, n));
  for (const n of list(repo)) if (n.startsWith(".stwin.")) dirs.push(join(repo, n));
  return dirs;
}

export function findReceipts(repo, mission, archiveRoot = null) {
  const dirs = ledgerDirs(repo, archiveRoot);
  const all = [];
  for (const dir of dirs) {
    const p = join(dir, RECEIPT_JSON);
    if (!existsSync(p)) continue;
    try {
      const receipt = JSON.parse(readFileSync(p, "utf8"));
      if (receipt?.schema === RECEIPT_SCHEMA) all.push({ dir, receipt });
    } catch { /* unreadable — not a receipt */ }
  }
  const want = String(mission || "").trim();
  const ids = (r) => [r.mission?.local_id, r.observed?.cloud_mission_id].filter((x) => typeof x === "string" && x);
  let matches = all.filter(({ receipt }) => ids(receipt).includes(want));
  if (!matches.length && want.length >= 6) {
    matches = all.filter(({ receipt }) => ids(receipt).some((id) => id.startsWith(want)));
  }
  matches.sort((a, b) => String(b.receipt.observed?.written_at || "").localeCompare(String(a.receipt.observed?.written_at || "")));
  return { matches, known: all.flatMap(({ receipt }) => ids(receipt)) };
}

/**
 * A receipt for a graded mission that never had one WRITTEN — recomputed now
 * from its ledger. `runMission` writes `receipt.json` after a verdict, but a
 * mission can be graded on a path that returns before that line (a claimed
 * mission whose lease was lost after the run, a ledger from a morning older
 * than lib/receipt.js); its ledger still holds the whole fold.
 *
 * Found by the ledger's own local id (`MissionCreated.id`, exact or a unique
 * prefix of 6+ characters). Not by a Mission Control id: the ledger does not
 * record one, and only a written receipt's `observed.cloud_mission_id` does.
 * The four `observed` inputs are null — the cloud id, the graded head commit
 * and the stwin version that ran are not in the ledger, and reading today's
 * git HEAD or today's stwin version into them would state what was not
 * observed at grading time.
 *
 * @returns {{matches: {dir: string, receipt: object}[]}}
 */
export function receiptsFromLedgers(repo, mission, archiveRoot = null) {
  const want = String(mission || "").trim();
  const all = [];
  for (const dir of ledgerDirs(repo, archiveRoot)) {
    const ledger = readLedger(dir);
    if (!ledger) continue;
    const receipt = buildReceipt(ledger, {});
    if (receipt?.mission?.local_id) all.push({ dir, receipt });
  }
  let matches = all.filter(({ receipt }) => receipt.mission.local_id === want);
  if (!matches.length && want.length >= 6) matches = all.filter(({ receipt }) => receipt.mission.local_id.startsWith(want));
  return { matches };
}
