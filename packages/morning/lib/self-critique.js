/**
 * THE FIRST WRITER — DERIVED FROM THE LEDGER, NOT A JUDGMENT.
 *
 * `cloud.js`'s `selfCritiqueEvidence` has been a reader since it shipped: it
 * looks for `<repo>/.sessiontwin/self-critique.md` and reports it if the file
 * is there, and nothing ever wrote it, so `self_critique_path` /
 * `self_critique_digest` reached the cloud on 0 of 43 rows
 * (docs/ACCEPTANCE-23.md row 15). NOW.md is explicit about where a model
 * belongs on this plane: the Verdict, the status words, and every fact on the
 * ledger are never a model's, and this plane pays for none. So the FIRST
 * writer cannot be a model looking at its own work and describing it — that
 * is exactly the thing the law forbids one paragraph later. It has to be a
 * deterministic fold over data this run already produced: the contract it was
 * given, the goal it was handed, the effects it proposed, and the files git
 * says its own commits touched. No adjective in this file is earned by
 * anything but a count.
 *
 * WHERE THIS SITS: `run.js`'s `syncToCloud`, after the participant's own work
 * is done and `pushCloudDelta`/`cloudClose` have already landed, but BEFORE
 * `verifyEvidence` builds the body `cloudVerify` sends. `verifyEvidence` calls
 * `selfCritiqueEvidence(repo)` unconditionally; this function's only job is to
 * make sure that reader finds something real when it looks, using the exact
 * SAME evidence window (`events.slice(evidenceFromIndex)`) the cost and head
 * evidence already use — this mission's own life, never a prior mission's
 * ledger tail and never `pushCloudDelta`'s unrelated push cursor.
 *
 * FOUR SECTIONS, EACH BOUNDED TO WHAT THE LEDGER/CONTRACT/SNAPSHOT ALREADY
 * HOLD — nothing here calls a model, scores anything, or writes a word this
 * skill (`.claude/skills/one-run-proves-nothing`) or honest-display would
 * flag as a judgment standing in for a measurement:
 *
 *   Asked                the goal text and the contract this mission was
 *                        actually held to (outcomes, invariants) — both come
 *                        off the ledger's own `MissionCreated` event, the
 *                        SAME record `stwin start` froze before a single
 *                        effect could run, not a live re-read of
 *                        `contract.json` that could have drifted since.
 *   Done                 files changed, by name only, from `git diff
 *                        --name-only <baseRev>..HEAD` — `baseRev` is the same
 *                        field `MissionCreated` recorded and `triage()`
 *                        already reads elsewhere in this runtime — plus a
 *                        tally of effects the participant proposed, by kind,
 *                        straight off `EffectProposed`/`DecisionQueued`/
 *                        `EffectDenied`, with how many of each actually ran
 *                        (`EffectStarted`/`EffectResolved`) and how many were
 *                        refused, plus repairs used against the contract's
 *                        own `maxRepairs`.
 *   Not checked           every contract outcome whose `run` string never
 *                        RAN as a `test.run`/`build.run` effect — proposed
 *                        and denied is not ran (audit F220) — i.e. the
 *                        participant never ran its own grade —
 *                        ending in the one sentence this document exists to
 *                        make impossible to miss: verification is the
 *                        verifier's, not this document's.
 *   Cost                 `attemptCostEvidence` on the SAME window, or "not
 *                        measured" — never a zero standing in for a number
 *                        nobody measured.
 *
 * NEVER THROWS. A self-critique document that could not be built is strictly
 * worse than a verify call sent without one — the same rule `cloudVerify`'s
 * own header states for every one of its five fields — so every failure here
 * returns `null` rather than interrupting the close path that calls it.
 */
import { mkdirSync, writeFileSync, existsSync, lstatSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "./git.js";
import { attemptCostEvidence } from "./ledger.js";
import { SELF_CRITIQUE_RELATIVE_PATH } from "./cloud.js";

const HERE = dirname(fileURLToPath(import.meta.url));

function morningVersion() {
  try {
    const req = createRequire(import.meta.url);
    return req(join(HERE, "..", "package.json")).version || "unknown";
  } catch {
    return "unknown";
  }
}

function eventType(e) {
  return e?.type || e?.event || "";
}

function eventData(e) {
  return e?.data || e?.payload || {};
}

/** The mission's own `MissionCreated` event, if the window has one. */
function missionCreatedEvent(events) {
  return (Array.isArray(events) ? events : []).find((e) => eventType(e) === "MissionCreated") || null;
}

/**
 * Files this mission's own commits touched, names only, no contents.
 * `baseRev` absent (a ledger written before `MissionCreated` carried one, or
 * a mission that never got as far as a commit) means "cannot tell" — reported
 * as such, never as an empty list standing in for "nothing changed".
 */
function filesChanged(repo, baseRev) {
  if (!repo || !baseRev) return { ok: false, files: [] };
  try {
    const out = git(repo, ["diff", "--name-only", `${baseRev}`, "HEAD"], {
      encoding: "utf8",
    });
    const files = out.split("\n").map((l) => l.trim()).filter(Boolean);
    return { ok: true, files };
  } catch {
    return { ok: false, files: [] };
  }
}

const COUNTED_KINDS = ["test.run", "build.run", "pkg.install", "vcs.commit"];

/**
 * Effects the participant proposed, tallied by kind — straight off
 * `EffectProposed`, because "proposed" is the thing the PARTICIPANT did —
 * and, beside that, how many of them actually ran (an `EffectStarted` or
 * `EffectResolved` for the same id) and how many the runtime refused
 * (`EffectDenied`). A proposal is not a run (audit F220): a denied
 * `npm test` never executed, so it never makes an outcome "checked".
 */
function effectTally(events) {
  const denied = new Set();
  const ran = new Set();
  for (const e of events) {
    const type = eventType(e);
    const id = eventData(e).id;
    if (!id) continue;
    if (type === "EffectDenied") denied.add(id);
    if (type === "EffectStarted" || type === "EffectResolved") ran.add(id);
  }
  const proposed = events.filter((e) => eventType(e) === "EffectProposed");
  const counts = {};
  const runs = {};
  const refusals = {};
  const shellIds = new Set();
  const testAndBuildCommands = new Set();
  for (const e of proposed) {
    const p = eventData(e);
    const kind = typeof p.kind === "string" ? p.kind : null;
    if (!kind) continue;
    counts[kind] = (counts[kind] || 0) + 1;
    const didRun = Boolean(p.id) && ran.has(p.id) && !denied.has(p.id);
    if (didRun) runs[kind] = (runs[kind] || 0) + 1;
    if (p.id && denied.has(p.id)) refusals[kind] = (refusals[kind] || 0) + 1;
    if (kind === "shell.run" && p.id) shellIds.add(p.id);
    if ((kind === "test.run" || kind === "build.run") && didRun) {
      const cmd = p.target?.command ?? p.target?.cmd;
      if (typeof cmd === "string" && cmd.trim()) testAndBuildCommands.add(cmd.trim());
    }
  }
  let shellQueued = 0;
  let shellRefused = 0;
  for (const e of events) {
    const type = eventType(e);
    const p = eventData(e);
    if (type === "DecisionQueued" && shellIds.has(p.effectId)) shellQueued++;
    if (type === "EffectDenied" && shellIds.has(p.id)) shellRefused++;
  }
  const repairs = events.filter((e) => eventType(e) === "RepairStarted").length;
  return { counts, runs, refusals, shellQueued, shellRefused, testAndBuildCommands, repairs };
}

function renderOutcomeLine(o) {
  const id = typeof o?.id === "string" && o.id ? o.id : "(unnamed outcome)";
  const run = typeof o?.run === "string" ? o.run : "";
  return `- ${id}: \`${run}\``;
}

function renderInvariantLine(inv) {
  const id = typeof inv?.id === "string" && inv.id ? inv.id : "(unnamed invariant)";
  const assertion = typeof inv?.assert === "string" ? inv.assert : "";
  const paths = Array.isArray(inv?.paths) && inv.paths.length ? ` paths=[${inv.paths.join(", ")}]` : "";
  return `- ${id}: ${assertion}${paths}`;
}

function renderCost(cost) {
  if (!cost || !Object.keys(cost).length) return "not measured";
  const lines = [];
  if (typeof cost.wall_seconds === "number") lines.push(`wall_seconds: ${cost.wall_seconds}`);
  if (typeof cost.usd === "number") lines.push(`usd: ${cost.usd}`);
  if (typeof cost.input_tokens === "number") lines.push(`input_tokens: ${cost.input_tokens}`);
  if (typeof cost.output_tokens === "number") lines.push(`output_tokens: ${cost.output_tokens}`);
  return lines.length ? lines.join("\n") : "not measured";
}

/**
 * Write `<repo>/.sessiontwin/self-critique.md`, derived only from what this
 * mission's own ledger, contract and snapshot already hold.
 *
 * @param {string} repo
 * @param {{goal?:string, contract?:object, events?:object[], snapshot?:object|null}} args
 *   `events` MUST be this mission's own window (`events.slice(evidenceFromIndex)`
 *   in `run.js`), the same slice `verifyEvidence` receives — never the whole
 *   repo ledger.
 * @returns {{path:string, absPath:string}|null}
 */
export function writeSelfCritique(repo, { goal = null, contract = null, events = [], snapshot = null } = {}) {
  try {
    if (!repo) return null;
    const list = Array.isArray(events) ? events : [];
    const created = missionCreatedEvent(list);
    const createdData = created ? eventData(created) : {};
    const askedGoal = typeof goal === "string" && goal ? goal : (typeof createdData.goal === "string" ? createdData.goal : "");
    const askedContract = contract && typeof contract === "object" ? contract : (createdData.contract && typeof createdData.contract === "object" ? createdData.contract : {});
    const outcomes = Array.isArray(askedContract.outcomes) ? askedContract.outcomes : [];
    const invariants = Array.isArray(askedContract.invariants) ? askedContract.invariants : [];
    const maxRepairs = typeof askedContract.maxRepairs === "number" ? askedContract.maxRepairs : 3;
    const baseRev = typeof createdData.baseRev === "string" ? createdData.baseRev : null;

    const { ok: diffOk, files } = filesChanged(repo, baseRev);
    const { counts, runs, refusals, shellQueued, shellRefused, testAndBuildCommands, repairs } = effectTally(list);
    const cost = attemptCostEvidence(list);

    const notChecked = outcomes.filter((o) => {
      const run = typeof o?.run === "string" ? o.run.trim() : "";
      return !run || !testAndBuildCommands.has(run);
    });

    const lines = [];
    lines.push(`derived from the ledger by morning ${morningVersion()}; no model was consulted`);
    lines.push("");
    lines.push("## Asked");
    lines.push("");
    lines.push(`goal: ${askedGoal || "(none recorded)"}`);
    lines.push("");
    lines.push("outcomes:");
    lines.push(...(outcomes.length ? outcomes.map(renderOutcomeLine) : ["- (none recorded)"]));
    lines.push("");
    lines.push("invariants:");
    lines.push(...(invariants.length ? invariants.map(renderInvariantLine) : ["- (none recorded)"]));
    lines.push("");
    lines.push("## Done");
    lines.push("");
    lines.push(`files changed (${baseRev ? `${baseRev}..HEAD` : "base revision not recorded"}):`);
    if (!baseRev) {
      lines.push("- (not measured — no base revision recorded)");
    } else if (!diffOk) {
      // The revision WAS recorded; git could not diff it (history rewritten,
      // shallow clone, git error) — a different reason (audit F221).
      lines.push(`- (NOT_MEASURED — git could not diff ${baseRev}..HEAD)`);
    } else if (!files.length) {
      lines.push("- (none)");
    } else {
      lines.push(...files.map((f) => `- ${f}`));
    }
    lines.push("");
    lines.push("commands proposed:");
    for (const kind of COUNTED_KINDS) {
      lines.push(`- ${kind}: ${counts[kind] || 0} proposed (${runs[kind] || 0} run, ${refusals[kind] || 0} refused)`);
    }
    lines.push(`- shell.run: ${counts["shell.run"] || 0} proposed (${shellQueued} queued, ${shellRefused} refused)`);
    lines.push("");
    lines.push(`repairs: ${repairs} of ${maxRepairs} attempts used`);
    lines.push("");
    lines.push("## Not checked by the worker");
    lines.push("");
    lines.push(...(notChecked.length ? notChecked.map(renderOutcomeLine) : ["- (every contract outcome was executed at least once by the participant)"]));
    lines.push("");
    lines.push("verification is the verifier's, not this document's.");
    lines.push("");
    lines.push("## Cost");
    lines.push("");
    lines.push(renderCost(cost));
    lines.push("");

    /* This runs as the OPERATOR, in a directory the participant could write
     * (audit F218): a `.sessiontwin` or `self-critique.md` it planted as a
     * symlink would otherwise make this write land on any file the operator
     * can write. `.sessiontwin` must be a real directory this uid owns, and
     * the document is written to a fresh exclusive temp file ("wx" never
     * follows a link) then renamed over whatever is at the path — rename
     * replaces a link, it does not write through it. */
    const dir = join(repo, ".sessiontwin");
    if (!existsSync(dir)) mkdirSync(dir);
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) return null;
    const absPath = join(dir, "self-critique.md");
    const tmp = join(dir, `.self-critique.${process.pid}.${Date.now()}.tmp`);
    try {
      writeFileSync(tmp, lines.join("\n"), { flag: "wx" });
      renameSync(tmp, absPath);
    } catch {
      rmSync(tmp, { force: true });
      return null;
    }
    return { path: SELF_CRITIQUE_RELATIVE_PATH, absPath };
  } catch {
    return null;
  }
}
