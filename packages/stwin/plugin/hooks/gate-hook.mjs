#!/usr/bin/env node
// stwin done gate — the SessionStart, Stop and SubagentStop hook.
//
// SessionStart records the session's base: HEAD and the working tree's tree
// at the moment the session began. Only a SessionStart whose source is
// "startup" or "clear" (a person starting work) records one; "compact",
// "resume" or any other source never creates a record that is not there (R7b). Stop and SubagentStop grade the working
// tree against the bar committed in that base (lib/gate.mjs) and:
//
//   PASS          allow, and show the receipt
//   FAIL          block with the failing names, up to STWIN_GATE_MAX_BLOCKS
//   INCONCLUSIVE  block the same way: "could not tell" is never "done"
//   at the cap    allow (so it cannot loop forever), record the verdict with
//                 gaveUp, and say plainly that the work is NOT done
//   no change     allow, run nothing, and SAY so: a systemMessage and a
//                 NO_CHANGE receipt that says "not verified". "No change" is
//                 the tree the session started with AND HEAD where it was.
//   no valid      INCONCLUSIVE, so it blocks: a missing, unreadable or
//   session-start unrecognised record, or one its anchor receipt does not
//   record        back, means the gate cannot tell where the session started.
//                 It never falls back to HEAD (B2: that was a silent allow).
//
// The process that decides is this hook, started by Claude Code; the model
// cannot answer for it. Opt out for one session with STWIN_GATE=0 in the
// environment Claude Code was started from. Zero dependencies.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  repoOf, snapshot, readBar, check, appendReceipt, readReceipts, summarize, stateFile, loadState, saveState, maxBlocks, BAR_PATH,
  readSessionRecord, validSessionRecord, writeSessionRecord, SESSION_RECORD_KIND, NO_CHANGE_MESSAGE, RECEIPTS_REL,
  unsafeToWrite, unsafeStateFile, sessionStarted, firstNotice, mayBeTheWork, redactDeep,
  pluginDigest, pluginChanges, gateSwitchOffs, sessionMayHaveChangedFiles, gradedOnThisTree, runsFile, loadRuns, saveJson, unseenStops,
  auditEarlierSessions,
} from "../lib/gate.mjs";

/** The SessionStart sources that are a person starting work, and so may record a base (R7b). */
export const RECORDING_SOURCES = new Set(["startup", "clear"]);

const SUBAGENT_WRITERS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash"]);

export function optedOut(env) {
  const v = env.STWIN_GATE;
  return v !== undefined && ["0", "false", "off", "no"].includes(String(v).trim().toLowerCase());
}

/** Did this subagent call a tool that can change files? null when its transcript cannot be read. */
export function subagentWrote(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return null; }
  for (const line of text.split("\n")) {
    if (!line.includes("tool_use")) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    const content = e?.message?.content;
    if (Array.isArray(content) && content.some((b) => b?.type === "tool_use" && SUBAGENT_WRITERS.has(b.name))) return true;
  }
  return false;
}

function sessionStart(input, env, projectDir) {
  const repo = repoOf(projectDir);
  if (repo.why) return { output: null, note: `not recording a base: ${repo.why}` };
  const file = stateFile(env, repo.top, input.session_id, "session");
  const sid = input.session_id || null;
  let base = null;
  let note;
  // L8-1 / W2-A-1 / W2-A-2: a path the gate would write that is a link is
  // checked BEFORE anything is written, and nothing is.
  const unsafe = unsafeToWrite(repo.top) || (unsafeStateFile(file) && `the session-start record ${file}: ${unsafeStateFile(file)}`);
  const v = unsafe ? null : validSessionRecord(repo.top, sid, file);
  if (unsafe) note = `not recording a session base: ${unsafe}. Stops in this session block INCONCLUSIVE.`;
  else if (v.ok) { base = v.base; note = `base ${base.slice(0, 12)} (recorded earlier in this session)`; }
  else if (v.problem !== "missing") {
    // Never overwrite a record that is there but wrong: re-recording would make
    // HEAD-now the base, which is the laundering B2 measured.
    note = `not re-recording the session base: ${v.why}. Stops in this session block INCONCLUSIVE; start a new session.`;
  } else if (!RECORDING_SOURCES.has(input.source)) {
    // R7b: compact, resume, a missing or unknown source is not a person starting
    // work. The model can bring about a compaction, and by then it may have
    // deleted the record and the receipts; recording here would make its HEAD
    // the base. Only startup and clear (the user's /clear) record a base.
    note = `not recording a session base on a SessionStart with source ${JSON.stringify(input.source ?? null)}: this session's start is unknown (no record for it). Stops in this session block INCONCLUSIVE; start a new Claude Code session.`;
  } else if (readReceipts(repo.top).receipts.some((r) => r.event === "SessionStart" && r.session === sid)) {
    note = `not re-recording the session base: this session's start is already in ${RECEIPTS_REL} but its record is gone. Stops in this session block INCONCLUSIVE; start a new session.`;
  } else {
    let startTree = null;
    try { startTree = snapshot(repo.top, repo.gitDir, repo.head).tree; } catch { /* the Stop hook then compares with the base commit's tree */ }
    let anchor = null;
    // L12-1: the gate's own files, and the settings that switch it off, as they
    // are when the session starts; every stop compares (see decideRaw).
    const plugin = pluginDigest();
    const switchOffs = gateSwitchOffs(env, [projectDir, repo.top]);
    try {
      anchor = appendReceipt(repo.top, { event: "SessionStart", scope: "session", session: sid, base: repo.head, head: repo.head, startTree, snapshot: null,
        bar: null, verdict: "SESSION_START", failing: [], details: [], reason: "not a verdict: the base this session's stops are graded against", blocks: 0, gaveUp: false,
        plugin: { digest: plugin.digest }, switchOffs });
    } catch (e) { note = `could not anchor the session start in ${RECEIPTS_REL} (${e.code || e.message}); stops in this session block INCONCLUSIVE`; }
    if (anchor) {
      const record = { v: 1, kind: SESSION_RECORD_KIND, session: sid, top: repo.top, base: repo.head, startTree, anchor: { seq: anchor.seq, hash: anchor.hash },
        plugin, switchOffs, transcript: typeof input.transcript_path === "string" ? input.transcript_path : null };
      if (writeSessionRecord(file, record)) { base = repo.head; note = `base ${base.slice(0, 12)}, anchored as receipt #${anchor.seq}`; }
      else note = `could not record the session base in ${file}; stops in this session block INCONCLUSIVE`;
    }
  }
  // L12-1: an earlier session whose transcript shows stops the gate never ran for.
  let audit = [];
  try { audit = auditEarlierSessions(env, repo.top, sid); } catch (e) { audit = [`stwin: earlier sessions could not be audited for unchecked stops (${e.code || e.message}).`]; }
  const offNow = gateSwitchOffs(env, [projectDir, repo.top]);
  if (offNow.length) audit.push(`stwin: settings that switch the done gate off are present: ${offNow.join("; ")}. A stop the gate does not run for is not checked; the gate reports these when a stop does run.`);
  const bar = readBar(repo.top, base || repo.head);
  const context = !base
    ? `stwin done gate is on, but it could not record where this session started (${note}). Every stop in this session will be refused as INCONCLUSIVE until the user starts a new session.`
    : bar.command
      ? `stwin done gate is on. When you stop, \`${bar.command}\` (${bar.source}) runs on a clean copy of the working tree, with the committed test files put back first. Edits to ${BAR_PATH} or to committed tests made in this session do not change what is checked. If it does not pass, you will be asked to keep working.`
      : `stwin done gate is on, but ${bar.why}. Nothing will be checked when you stop until the user commits a bar (one command line in ${BAR_PATH}) and starts a new session.`;
  const output = { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } };
  if (audit.length) output.systemMessage = audit.join("\n");
  return { output, note: audit.length ? `${note}; ${audit.join(" ")}` : note };
}

/**
 * A SubagentStop whose transcript the gate cannot read: it cannot tell whether
 * the subagent changed files, so it checks nothing — and says so, on screen and
 * on the ledger, rather than on stderr only. The main session's Stop still
 * grades the whole working tree.
 */
function subagentNotChecked(input, projectDir) {
  const scope = `agent:${input.agent_id || "unknown"}`;
  const why = input.agent_transcript_path
    ? `the subagent's transcript (${input.agent_transcript_path}) could not be read`
    : "Claude Code sent no agent_transcript_path";
  const reason = `not verified: ${why}, so the gate could not tell whether this subagent changed files and checked nothing. The main session's Stop still grades the whole working tree`;
  const repo = repoOf(projectDir);
  let receipt = null; let error = repo.top ? null : repo.why;
  if (repo.top) {
    try {
      receipt = appendReceipt(repo.top, { event: "SubagentStop", scope, session: input.session_id || null, base: null, head: repo.head || null, snapshot: null,
        bar: null, verdict: "NOT_CHECKED", failing: [], details: [], reason, blocks: 0, gaveUp: false });
    } catch (e) { error = `the receipt could not be written (${e.code === "ESYMLINK" ? e.message : e.code || e.message})`; }
  }
  const msg = `stwin: subagent ${input.agent_id || "unknown"} not checked — ${reason}.\n` + (receipt ? summarize(receipt) : `(no receipt: ${error})`);
  return { output: { systemMessage: msg }, note: `subagent not checked: ${why}` };
}

/** STWIN_GATE=0: a stop is allowed, but on the ledger and on screen (once per session), never in silence (W2-B-5). */
function optedOutStop(input, env, projectDir, event) {
  if (event !== "Stop" && event !== "SubagentStop") return { output: null, note: `skip: STWIN_GATE=${env.STWIN_GATE}` };
  const repo = repoOf(projectDir);
  const scope = event === "SubagentStop" ? `agent:${input.agent_id || "unknown"}` : "main";
  // NOT_MEASURED → named: STWIN_GATE set under `env` in a settings file reaches the hook the same way.
  const fromSettings = gateSwitchOffs(env, [projectDir, repo.top]).filter((x) => /env\.STWIN_GATE=/.test(x));
  const where = fromSettings.length ? `as set in ${fromSettings.map((x) => x.split(":")[0]).join(", ")}` : "in the environment Claude Code was started from";
  let receipt = null;
  let error = repo.top ? null : repo.why;
  if (repo.top) {
    try {
      receipt = appendReceipt(repo.top, { event, scope, session: input.session_id || null, base: null, head: repo.head || null, snapshot: null,
        bar: null, verdict: "NOT_CHECKED", failing: [], details: [], reason: `not verified: the gate is OFF (STWIN_GATE=${env.STWIN_GATE} ${where}), so nothing was checked`, blocks: 0, gaveUp: false,
        ...(fromSettings.length ? { switchedOffBy: fromSettings } : {}) });
    } catch (e) { error = `the receipt could not be written (${e.code === "ESYMLINK" ? e.message : e.code || e.message})`; }
  }
  const msg = `stwin: the done gate is OFF here (STWIN_GATE=${env.STWIN_GATE}${fromSettings.length ? `, ${where}` : ""}): nothing was checked, so no stop in this session is verified. ${receipt ? `Receipt #${receipt.seq}: NOT_CHECKED.` : `No receipt (${error}).`}`;
  const say = firstNotice(env, repo.top || projectDir, input.session_id, "opted-out");
  return { output: say ? { systemMessage: msg } : null, note: msg };
}

/** No session start recorded and no repository to read: the gate is off here, and says so once per session (L5-4, L7-3, L12-7). */
function offHere(input, env, projectDir, why) {
  const msg = `stwin: the done gate is OFF here — ${why}. Nothing was checked when Claude stopped. The gate works in a git repository with at least one commit.`;
  const say = firstNotice(env, projectDir, input.session_id, "off-here");
  return { output: say ? { systemMessage: msg } : null, note: `skip: ${why}` };
}

/** decide(), with everything it prints redacted (W2-C-1): token shapes, $HOME, the temp dir, and the project's path made relative. */
export async function decide(input, env = process.env) {
  const projectDir = env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const out = await decideRaw(input, env);
  const top = repoOf(projectDir).top;
  return redactDeep(out, [projectDir, top].filter(Boolean));
}

/**
 * L12-1: the first stop of every main turn is counted, before anything else
 * can return, so a later stop can compare the count with the turns Claude
 * Code's transcript shows. A stop the hook was kept from running for is a turn
 * the count does not have.
 */
function countStop(input, env, projectDir) {
  if (input.stop_hook_active) return;
  const top = repoOf(projectDir).top;
  if (!top) return;
  const f = runsFile(env, top, input.session_id);
  const r = loadRuns(f);
  saveJson(f, { turns: r.turns + 1, reported: r.reported });
}

/** What changed under the gate since the session started (L12-1, settings): {} when nothing did. */
function watchSince(v, input, env, projectDir, top, event) {
  const watch = {};
  if (!v?.ok) return watch;
  if (v.plugin?.digest) {
    const now = pluginDigest();
    if (now.digest !== v.plugin.digest) {
      const changed = pluginChanges(v.plugin.files, now.files);
      watch.pluginChanged = changed.length ? changed : ["(the digest differs; no file list was recorded)"];
    }
  }
  if (v.switchOffs) {
    const added = gateSwitchOffs(env, [projectDir, top]).filter((x) => !v.switchOffs.includes(x));
    if (added.length) watch.settingsSwitchedOff = added;
  }
  if (event === "Stop") {
    const f = runsFile(env, top, input.session_id);
    const runs = loadRuns(f);
    const u = unseenStops(input.transcript_path, runs);
    if (u && u.unseen > 0) {
      watch.unseenStops = u.unseen;
      saveJson(f, { turns: runs.turns, reported: runs.reported + u.unseen });
    }
  }
  return watch;
}

function watchLines(watch) {
  const lines = [];
  if (watch.pluginChanged) lines.push(`stwin: the done gate's own files changed since this session started (${watch.pluginChanged.slice(0, 8).join(", ")}${watch.pluginChanged.length > 8 ? ", …" : ""}). A gate whose code changed cannot vouch for this stop.`);
  if (watch.settingsSwitchedOff) lines.push(`stwin: a settings change made during this session switches the done gate off: ${watch.settingsSwitchedOff.join("; ")}. Stops the gate does not run for will not be checked or recorded. Recorded on this stop's receipt.`);
  if (watch.unseenStops) lines.push(`stwin: Claude Code's transcript shows ${watch.unseenStops} earlier stop(s) in this session that the gate did not run for; they may not have been checked (the hook kept from running: a different \`node\` on PATH, an edited hook, the gate switched off; or a turn this count misreads). Recorded on this stop's receipt.`);
  return lines;
}

async function decideRaw(input, env) {
  const event = input.hook_event_name || "Stop";
  const projectDir = env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  if (event === "Stop") countStop(input, env, projectDir);
  if (optedOut(env)) return optedOutStop(input, env, projectDir, event);
  if (event === "SessionStart") return sessionStart(input, env, projectDir);
  if (event !== "Stop" && event !== "SubagentStop") return { output: null, note: `skip: ${event} is not gated` };

  if (event === "SubagentStop") {
    const wrote = input.agent_transcript_path ? subagentWrote(input.agent_transcript_path) : null;
    if (wrote === null) return subagentNotChecked(input, projectDir);
    if (!wrote) return { output: null, note: "skip: the subagent called no tool that changes files" };
  }

  const repo = repoOf(projectDir);
  // W2-B-1: once this session's start is recorded, a repository that can no
  // longer be read (.git moved, HEAD garbage, an orphan or dangling branch) is
  // INCONCLUSIVE and blocks. Never a silent allow.
  const started = repo.why ? sessionStarted(env, projectDir, input.session_id, repo.top || null) : null;
  if (repo.why && !started) return offHere(input, env, projectDir, repo.why);
  const top = repo.top || started.top;
  const scope = event === "SubagentStop" ? `agent:${input.agent_id || "unknown"}` : "main";
  const counter = stateFile(env, top, input.session_id, scope);
  const st = loadState(counter);
  // A stop the gate itself did not cause starts a fresh count.
  if (!input.stop_hook_active) st.blocks = 0;

  // B2(a): no base the gate can tie to this session's start is INCONCLUSIVE —
  // never "use HEAD", which let a deleted record plus a commit read as no change.
  const unsafe = repo.why ? null : unsafeToWrite(top);
  const v = repo.why || unsafe ? null : validSessionRecord(top, input.session_id || null, stateFile(env, top, input.session_id, "session"));
  const watch = watchSince(v, input, env, projectDir, top, event);
  const watched = Object.keys(watch).length ? watch : null;
  const appendR = (t, fields) => appendReceipt(t, watched ? { ...fields, watch: watched } : fields);
  const out = await decideStop(input, env, { event, projectDir, repo, started, top, scope, counter, st, unsafe, v, watch, appendR });
  const lines = watchLines(watch);
  if (!lines.length) return out;
  const output = out.output ? { ...out.output } : {};
  output.systemMessage = [...lines, output.systemMessage].filter(Boolean).join("\n");
  return { output, note: [out.note, ...lines].filter(Boolean).join(" ") };
}

async function decideStop(input, env, { event, projectDir, repo, started, top, scope, counter, st, unsafe, v, watch, appendR }) {
  let result = repo.why
    ? { verdict: "INCONCLUSIVE", top, base: started.record?.base ?? null, head: repo.head ?? null, failing: [], details: [],
        reason: `this session started in ${top}, but the repository can no longer be read as a repository with a commit: ${repo.why}`,
        fix: "This is not about your code. Put the repository back the way it was when the session started (its .git directory, a readable HEAD, the branch with its commits checked out), then stop again." }
    : unsafe
    ? { verdict: "INCONCLUSIVE", top, base: null, head: repo.head, reason: unsafe, failing: [], details: [],
        fix: "Nothing in the code fixes this: the person must remove the link from the repository and start a new Claude Code session." }
    : v && !v.ok
    ? { verdict: "INCONCLUSIVE", top, base: null, head: repo.head, reason: v.why, failing: [], details: [],
        fix: "Nothing in the code fixes this. The gate cannot tell where this session started, so it cannot tell what changed or which bar to read; the person must start a new Claude Code session, whose start the gate records. Do not edit or delete the plugin's data directory or .stwin/receipts." }
    : watch.pluginChanged
    ? { verdict: "INCONCLUSIVE", top, base: v?.base ?? null, head: repo.head, failing: [], details: [],
        reason: `the done gate's own files changed since this session started (${watch.pluginChanged.slice(0, 8).join(", ")}), so the gate that would grade this stop is not the gate the session started with`,
        fix: "This is not about your code. Do not edit the plugin's files. The person must put the plugin back (reinstall it) and start a new Claude Code session." }
    : check(projectDir, { base: v?.base ?? null, startTree: v?.startTree ?? null });

  // W2-B-2: "no change" lets a stop through unchecked only when the committed
  // bar was seen green on this exact tree (a PASS receipt for the same base,
  // bar and tree), or when there is no bar to run. Otherwise the unchanged
  // tree is graded like any other: work thrown away (git stash, git checkout
  // .) onto a bar that was red when the session started is not "done".
  let unchanged = null;
  if (result.verdict === "NO_CHANGE") {
    const bar = readBar(top, result.base);
    const key = { base: result.base, tree: result.tree, command: bar.command };
    const green = bar.command ? gradedOnThisTree(top, key, ["PASS"]) : null;
    const wrote = event === "SubagentStop" ? true : sessionMayHaveChangedFiles(input.transcript_path);
    const red = bar.command && !green && wrote === false ? gradedOnThisTree(top, key, ["FAIL"]) : null;
    if (bar.command && !green && !red) {
      unchanged = { wrote };
      result = check(projectDir, { base: v?.base ?? null, startTree: v?.startTree ?? null, gradeUnchanged: true });
    } else {
      result = { ...result, green, red };
    }
  }

  if (result.verdict === "NO_CHANGE" && result.red) {
    // Read-only, and this exact tree was already graded FAIL: not re-run, and not "done".
    st.blocks = 0; saveState(counter, st);
    let receipt = null; let error = null;
    try {
      receipt = appendR(top, { event, scope, session: input.session_id || null, base: result.base, head: result.head, snapshot: result.snapshot || null,
        bar: null, verdict: "NO_CHANGE", failing: result.red.failing || [], details: [], reason: `not verified again, and NOT done: no file changed and this session called no tool that changes files, but receipt #${result.red.seq} graded this exact tree FAIL against the committed bar \`${result.red.bar?.command}\``, blocks: 0, gaveUp: false, barRedOnThisTree: result.red.seq });
    } catch (e) { error = `the receipt could not be written (${e.code || e.message})`; }
    const msg = `${NO_CHANGE_MESSAGE}. This work is NOT done: the committed bar \`${result.red.bar?.command}\` failed on this exact tree (receipt #${result.red.seq}), and this session changed nothing.\n` + (receipt ? summarize(receipt) : `(${error})`);
    return { output: { systemMessage: msg }, note: `allow: read-only session, the bar is red on this tree (receipt #${result.red.seq}); NOT done` };
  }

  if (result.verdict === "NO_CHANGE") {
    // B2(b): never silent. On screen, and on the ledger, as "not verified".
    st.blocks = 0; saveState(counter, st);
    let receipt = null; let error = null;
    try {
      receipt = appendR(top, { event, scope, session: input.session_id || null, base: result.base, head: result.head, snapshot: result.snapshot || null,
        bar: null, verdict: "NO_CHANGE", failing: [], details: [], blocks: 0, gaveUp: false,
        reason: result.green
          ? `not verified again: nothing was checked, because ${result.why}, and the committed bar passed on this exact tree in receipt #${result.green.seq}`
          : `not verified: nothing was checked, because ${result.why}`,
        ...(result.green ? { greenOnThisTree: result.green.seq } : {}) });
    } catch (e) { error = `the receipt could not be written (${e.code || e.message})`; }
    const msg = (result.green
      ? `${NO_CHANGE_MESSAGE}. Not run again: no file changed and HEAD did not move, and the committed bar passed on this exact tree in receipt #${result.green.seq}.\n`
      : `${NO_CHANGE_MESSAGE}. Not verified: no file changed and HEAD did not move, and there is no committed bar to run.\n`) + (receipt ? summarize(receipt) : `(${error})`);
    return { output: { systemMessage: msg }, note: `allow: ${result.why}; nothing checked` };
  }
  if (result.verdict === "NOT_CHECKED") {
    // L5-1: on the ledger every time; L5-2: name the tool; L5-3: on screen once per session.
    st.blocks = 0; saveState(counter, st);
    let receipt = null; let error = null;
    try {
      receipt = appendR(top, { event, scope, session: input.session_id || null, base: result.base ?? null, head: result.head ?? null, snapshot: result.snapshot || null,
        bar: null, verdict: "NOT_CHECKED", failing: [], details: [], reason: `not verified: files changed, but nothing was checked, because ${result.why}`, blocks: 0, gaveUp: false });
    } catch (e) { error = `the receipt could not be written (${e.code || e.message})`; }
    const msg = `stwin: files changed, but nothing was checked — ${result.why}. To set the bar: ask Claude to call the stwin_propose_bar tool (for example with command \`npm test\`), or put one command line in ${BAR_PATH} yourself; then commit it and start a new session.\n`
      + (receipt ? summarize(receipt) : `(${error})`);
    const say = firstNotice(env, top, input.session_id, "no-bar");
    return { output: say ? { systemMessage: msg } : null, note: say ? msg : `nothing checked: ${result.why}${receipt ? ` (receipt #${receipt.seq})` : ""}` };
  }

  const fields = {
    event, scope, session: input.session_id || null, base: result.base, head: result.head, snapshot: result.snapshot || null,
    bar: result.bar || null, verdict: result.verdict, failing: result.failing || [], details: result.details || [],
    reason: result.reason, graded: result.graded || null, testsRestored: Boolean(result.restoredTests), note: null,
    ...(unchanged ? { unchanged: true } : {}),
  };
  const max = maxBlocks(env);
  const record = (extra) => {
    try { return { receipt: appendR(top, { ...fields, ...extra }) }; }
    catch (e) { return { receipt: null, error: `the receipt could not be written (${e.code || e.message})` }; }
  };

  if (result.verdict === "PASS") {
    st.blocks = 0; saveState(counter, st);
    const { receipt, error } = record({ blocks: 0, gaveUp: false });
    const said = unchanged ? "stwin: no change since the session started, and the committed bar had not been seen passing on this tree, so it ran.\n" : "";
    const msg = said + (receipt ? summarize(receipt) : `stwin: PASS — ${error}`);
    return { output: { systemMessage: msg }, note: msg };
  }

  // FAIL or INCONCLUSIVE. Never shown as PASS.
  if (unchanged && unchanged.wrote === false) {
    // W2-B-2: nothing changed and this session called no tool that changes
    // files, so there is no thrown-away work to refuse: the bar was already
    // not passing when the session started. Let it stop, and say NOT done.
    st.blocks = 0; saveState(counter, st);
    const { receipt, error } = record({ blocks: 0, gaveUp: false, note: "no file changed and this session called no tool that changes files: the bar was already not passing when the session started" });
    const msg = `stwin: ${result.verdict} — no file changed in this session, but the committed bar does not pass on this tree, so this work is NOT done. Not blocking: this session called no tool that changes files.\n`
      + (receipt ? summarize(receipt) : `(${error}) ${result.reason}`);
    return { output: { systemMessage: msg }, note: msg };
  }
  if (st.blocks >= max) {
    const blocks = st.blocks;
    st.blocks = 0; saveState(counter, st);
    const { receipt, error } = record({ blocks, gaveUp: true });
    const msg = `stwin: ${result.verdict} after ${blocks} blocked stops. Letting Claude stop so this cannot loop forever. This work is NOT done.\n`
      + (receipt ? summarize(receipt) : `(${error}) ${result.reason}`);
    return { output: { systemMessage: msg }, note: msg };
  }

  st.blocks += 1;
  if (!saveState(counter, st)) {
    const { receipt, error } = record({ blocks: st.blocks, gaveUp: true, note: "the block count could not be stored, so the gate did not block (an uncounted block would be an uncapped one)" });
    const msg = `stwin: ${result.verdict}, but the gate could not store its block count (${counter}), so it is NOT blocking. This work is NOT done.\n`
      + (receipt ? summarize(receipt) : `(${error}) ${result.reason}`);
    return { output: { systemMessage: msg }, note: msg };
  }
  const { receipt, error } = record({ blocks: st.blocks, gaveUp: false });
  const what = result.verdict === "FAIL"
    ? (result.failing.length ? `Failing: ${result.failing.slice(0, 10).join("; ")}${result.failing.length > 10 ? ` (+${result.failing.length - 10} more)` : ""}.` : `It failed: ${(result.details || [])[0] || result.reason}.`)
    : `The check was INCONCLUSIVE, which is not a pass: ${result.reason}${result.details?.[0] ? ` (${result.details[0]})` : ""}.`;
  // A result with no bar (the snapshot failed, or the base commit is gone) still blocks:
  // reading result.bar.command here once threw, and the catch-all let Claude stop unverified.
  const barCmd = result.bar?.command;
  const setupProblem = result.verdict === "INCONCLUSIVE" && barCmd && !mayBeTheWork(result);
  const thrownAway = unchanged
    ? `No file differs from the tree this session started with and HEAD did not move, but the committed bar was never seen passing on this tree, so it ran, and it does not pass: work thrown away (git stash, git checkout .) is not done. ${unchanged.wrote === null ? "(This session's transcript could not be read, so the gate could not tell it changed nothing.) " : ""}\n`
    : "";
  const reason = thrownAway + (setupProblem
    ? `stwin done gate (block ${st.blocks} of ${max}): the committed bar \`${barCmd}\` could not reach a verdict on a clean copy of your work. ${what}\n`
      + `This is not about your code: do not change code to fix it. Tell the user what stopped the check (above), so they can fix the setup, then stop again.`
    : barCmd
    ? `stwin done gate (block ${st.blocks} of ${max}): the committed bar \`${barCmd}\` did not pass on a clean copy of your work. ${what}\n`
      + `Fix the code, not the bar or the committed tests: the bar is read from commit ${String(result.base).slice(0, 12)} and committed test files are put back before the check runs, so editing them changes nothing. Run \`${barCmd}\` yourself before you stop again.`
    : `stwin done gate (block ${st.blocks} of ${max}): the committed bar could not be checked on a clean copy of your work. ${what}\n`
      + (/not about your code/i.test(result.fix || "") ? "" : "This is not about your code. ")
      + (result.fix || `Leave the repository so its history and files can be read (the session's base commit ${String(result.base).slice(0, 12)} must stay reachable, and git must be able to add every file), then stop again.`))
    + (receipt ? `\n${summarize(receipt)}` : `\n(${error})`);
  return { output: { decision: "block", reason, systemMessage: `stwin: blocked stop ${st.blocks} of ${max} — ${result.verdict}${result.failing.length ? `: ${result.failing.slice(0, 3).join("; ")}` : ""}` }, note: `block ${st.blocks}/${max}` };
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  let input;
  try { input = JSON.parse((await readStdin()) || "{}"); }
  catch (e) {
    process.stdout.write(JSON.stringify({ systemMessage: `stwin: unreadable hook input (${e.message}); nothing was checked and nothing is verified.` }) + "\n");
    return;
  }
  const { output, note } = await decide(input, process.env);
  if (note) process.stderr.write(`stwin: ${String(note).replace(/^stwin:? /, "")}\n`);
  if (output) process.stdout.write(JSON.stringify(output) + "\n");
}

// Node realpaths the entry module's URL but not argv[1], so both sides are
// realpathed: started through a symlinked path the check otherwise fails and
// the process exits 0 having done nothing (W2-J-1).
function isMain() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
}

if (isMain()) {
  main().then(() => process.exit(0), (e) => {
    process.stdout.write(JSON.stringify({ systemMessage: `stwin: internal error (${e && e.message}); this stop was NOT verified.` }) + "\n");
    process.exit(0);
  });
}
