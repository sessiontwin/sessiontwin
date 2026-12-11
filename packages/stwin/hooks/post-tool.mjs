#!/usr/bin/env node
// PostToolUse / postToolUse — resolve the stwin effect after the agent acts.
//
// lib.mjs is imported DYNAMICALLY, after the fail-closed handler below exists —
// see the same note in pre-tool.mjs. The tool has already run, so this hook
// cannot stop it; what it owes is the effect pre-tool authorised. Exiting 0 on
// input it could not read left that effect AUTHORIZED with nobody told, and
// exit 2 is how its stderr reaches the participant.
import { resolve, join, dirname } from "node:path";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const HOOK_EVENT = "PostToolUse";

// ── BEGIN cannot-govern ─────────────────────────────────────────────────────
// This block is BYTE-IDENTICAL in pre-tool.mjs and post-tool.mjs, and
// `test/the-cannot-govern-block-is-one-block.test.js` compares the two. It
// cannot live in lib.mjs: it is what runs when lib.mjs is the thing that is
// broken. Node built-ins only. What it must do is pinned by
// `a-guard-that-cannot-read-its-input-does-not-wave-the-call-through`.
//
// THE HOLE (W1.2 (a)-(c), measured 2026-10-19). Claude Code reads a hook's exit
// code: 0 is "no objection", 2 blocks, and ANY OTHER code is a non-blocking
// error — the call runs. So a hook that crashed was a hook that said yes:
//   (a) stdin that is not a hook payload. Unparseable text exited 0, with
//       "invalid JSON on stdin" from pre-tool and nothing at all from
//       post-tool; `null` and a non-string `cwd` threw (exit 1).
//   (b) lib.mjs absent, torn mid-write, or from a build without the names the
//       entry script imports: the static import failed at link time, exit 1.
//   (c) lib.mjs throwing while it evaluates: exit 1.
// None of them proposed anything, and under a mission every one of them let
// `curl … | sh` run.
//
// THE PREMISE is the one `pre-tool.mjs` already uses for a control plane that
// could not answer: `.stwin/events.jsonl` is written by the runtime and nothing
// else, so a non-empty one means this tree IS under a mission. There, no
// verdict means refusal (exit 2). Without one there is nothing to govern, and
// blocking would be the 2026-08-03 lock-out — so that stays a pass-through,
// and now a loud one. The wrong-repository fail-open survives only where no
// mission is found: hooks installed for one tree, invoked in another, pass
// when neither the call's cwd nor the session's project dir is under a mission.

const HOOK_DIR = dirname(fileURLToPath(import.meta.url));

/** The governed tree that is under a mission, found without lib.mjs — or null. */
function treeUnderMission(input) {
  let installed = null;
  try {
    const cfg = JSON.parse(readFileSync(join(HOOK_DIR, "config.json"), "utf8"));
    if (typeof cfg?.repo === "string" && cfg.repo) installed = resolve(cfg.repo);
  } catch { /* a plugin copy, or an install from before config.json */ }
  const cwd = input && typeof input === "object" && typeof input.cwd === "string" && input.cwd
    ? resolve(input.cwd) : null;
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  // The session anchor (HOOKS3): the vendor sets CLAUDE_PROJECT_DIR for every
  // hook it runs, and a session anchored to a mission is governed wherever its
  // call says it is. So this walks UP from the call's cwd AND from the project
  // dir, each by its real path AND as spelled, and any mission either walk
  // finds is a refusal here: this block has no verdict to give.
  //
  // The early `return null` for "a cwd outside the tree config.json names" is
  // gone. It was the wrong-repository fail-open, and with lib.mjs torn it
  // passed a call from OUTSIDE an anchored mission (`cd /elsewhere`, a project
  // install, the mission at CLAUDE_PROJECT_DIR) with nothing proposed. Hooks
  // installed in a tree with no mission still find none and still pass.
  const above = [];
  for (const start of [cwd, process.env.CLAUDE_PROJECT_DIR]) {
    if (typeof start !== "string" || !start) continue;
    for (const s of [real(resolve(start)), resolve(start)]) {
      for (let d = s; d; ) {
        above.push(d);
        const up = dirname(d);
        d = up === d ? null : up;
      }
    }
  }
  for (const c of [installed, ...above, process.env.STWIN_REPO]) {
    if (typeof c !== "string" || !c) continue;
    try {
      if (statSync(join(resolve(c), ".stwin", "events.jsonl")).size > 0) return resolve(c);
    } catch { /* no ledger there */ }
  }
  return null;
}

/** What is wrong with this as a hook payload, or null. */
function payloadProblem(input) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return `is ${input === null ? "null" : Array.isArray(input) ? "an array" : `a ${typeof input}`}, not a hook payload`;
  }
  if (input.cwd !== undefined && input.cwd !== null && typeof input.cwd !== "string") {
    return `names a cwd that is not a path (a ${typeof input.cwd})`;
  }
  for (const k of ["tool_name", "toolName"]) {
    if (input[k] !== undefined && input[k] !== null && typeof input[k] !== "string") {
      return `names a tool that is not a name (${k} is a ${typeof input[k]})`;
    }
  }
  for (const k of ["tool_input", "toolInput"]) {
    if (input[k] !== undefined && input[k] !== null && typeof input[k] !== "object") {
      return `carries a tool input that is not an object (${k} is a ${typeof input[k]})`;
    }
  }
  return null;
}

/** No verdict could be produced. Refuse under a mission; never exit 1. */
function cannotGovern(why, input) {
  const tree = treeUnderMission(input);
  if (!tree) {
    process.stderr.write(`stwin hook: ${why} — no mission is in evidence here, so nothing is being checked\n`);
    if (HOOK_EVENT === "PreToolUse") process.stdout.write("{}");
    process.exit(0);
  }
  process.stderr.write(
    `stwin: refusing — this ${HOOK_EVENT} hook could not govern: ${why}\n` +
    `  ${tree} is under a mission, and a guard that produced no verdict authorised nothing\n` +
    (HOOK_EVENT === "PreToolUse"
      ? "  the tool call is stopped; nothing was proposed\n"
      : "  the tool call has already run; its effect is left unresolved in .stwin/hooks/inflight\n") +
    "  a human repairs the hook outside the mission: `stwin hooks install --claude --force`; " +
    "`stwin status` shows the mission\n");
  process.exit(2);
}

// Anything that throws after this point — in this file or in lib.mjs — is the
// same "no verdict" as a library that would not load, and gets the same
// answer, never node's exit 1. `input` is whatever was parsed by then.
let payloadSeen = null;
const threw = (err) => cannotGovern(
  `it threw while governing (${String(err?.stack || err).split("\n")[0].slice(0, 160)})`, payloadSeen);
process.on("uncaughtException", threw);
process.on("unhandledRejection", threw);

/** stdin, parsed and shape-checked, or a refusal. */
async function readPayload() {
  const raw = await new Promise((res) => {
    let s = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => { s += c; });
    process.stdin.on("end", () => res(s));
    process.stdin.on("error", () => res(s));
  });
  let input;
  try { input = JSON.parse(raw); } catch (e) {
    cannotGovern(`its input is not JSON (${String(e?.message || e).slice(0, 80)})`, null);
  }
  const bad = payloadProblem(input);
  if (bad) cannotGovern(`its input ${bad}`, input);
  payloadSeen = input;
  return input;
}

/** lib.mjs, with every name this entry script needs, or a refusal. */
async function loadLib(input, names) {
  let lib;
  try { lib = await import("./lib.mjs"); } catch (e) {
    cannotGovern(`its library lib.mjs could not be loaded (${String(e?.message || e).split("\n")[0].slice(0, 120)})`, input);
  }
  const missing = names.filter((n) => typeof lib[n] !== "function");
  if (missing.length) {
    cannotGovern(`its library lib.mjs does not provide ${missing.join(", ")}`, input);
  }
  return lib;
}
// ── END cannot-govern ───────────────────────────────────────────────────────

const input = await readPayload();
const {
  repoRoot, hookKey, effectSpecForTool, runStwin, loadInflight, clearInflight,
  saveInflight, listInflight, hookInstallRepo, insideTree, claimCall, releaseCall,
  bindToAnchor, isInertExternalRead,
} = await loadLib(input, [
  "repoRoot", "hookKey", "effectSpecForTool", "runStwin", "loadInflight", "clearInflight",
  "saveInflight", "listInflight", "hookInstallRepo", "insideTree", "claimCall", "releaseCall",
  "bindToAnchor", "isInertExternalRead",
]);

// The same binding as pre-tool — `bindToAnchor` in lib.mjs, one function for
// both (HOOKS3: the session anchor) — or the record pre-tool saved is never
// found.
const cwdRepo = repoRoot(input);
const governs = hookInstallRepo();
const tool = input.tool_name || input.toolName || "";
const toolInput = input.tool_input || input.toolInput || {};
const bound = bindToAnchor(cwdRepo, tool, toolInput, governs, process.env,
  typeof input.cwd === "string" && input.cwd ? input.cwd : cwdRepo);
if (bound.refuse) {
  process.stderr.write(`stwin: ${bound.refuse}\n` +
    "  pre-tool refused every call here for this reason, so nothing it authorised is waiting to be resolved\n");
  process.exit(2);
}
const repo = bound.repo;

/**
 * How many times one effect is worth retrying.
 *
 * The bound is the other half of the fix. An unbounded retry turns a single
 * unresolvable effect into an error on every remaining tool call of the mission
 * — the participant gets a wall of noise about something it cannot fix, which is
 * how a loud failure becomes an ignored one. After this many attempts the record
 * STAYS on disk, unresolved and marked, because the evidence is the point: a
 * live effect with no verdict is exactly what `stwin status` and the morning
 * review exist to surface.
 */
const MAX_RESOLVE_ATTEMPTS = 10;

/**
 * Present the capability for one inflight record.
 *
 * `clearInflight` used to run BEFORE anyone looked at whether `effect resolve`
 * had worked, and the hook exited 0 either way. So a failed resolve deleted the
 * only copy of the capability that could ever settle the effect, left an
 * EffectStarted nothing would close, and reported success — three of this
 * repository's own rules at once (7: refuse loudly rather than fake quietly;
 * 11: a check that ceases to exist; 5: never assert only on side effects).
 *
 * @returns {{ok: true} | {ok: false, attempts: number, message: string, exhausted: boolean}}
 */
function attemptResolve(key, record) {
  const r = runStwin(repo, [
    "effect", "resolve", record.id,
    "--capability", record.capability,
  ]);
  if (r.status === 0) {
    clearInflight(repo, key);
    return { ok: true };
  }
  const attempts = (record.resolveFailed?.attempts || 0) + 1;
  const message = ((r.stderr || r.stdout || "").trim().split("\n")[0]
    || `exit ${r.status}`).slice(0, 200);
  // Kept, not cleared — and marked, because a record with no mark is
  // indistinguishable from one whose tool call is still running, and retrying
  // THAT would settle an effect before it happened.
  saveInflight(repo, key, {
    ...record,
    resolveFailed: { at: new Date().toISOString(), attempts, error: message },
  });
  return { ok: false, attempts, message, exhausted: attempts >= MAX_RESOLVE_ATTEMPTS };
}

const failures = [];

/** Retryable: it has a capability to present, and it has not exhausted the bound. */
const worthTrying = (record) => Boolean(record?.id) && Boolean(record?.capability)
  && (record.resolveFailed?.attempts || 0) < MAX_RESOLVE_ATTEMPTS;

const key = hookKey(input);
// One resolution per call. A second registration of these hooks runs this same
// script on this same payload at the same moment; both would load the record,
// both would present the capability, and the second presentation fails and
// re-saves the record as a failure — a settled effect reported unsettled. The
// claim decides which one resolves; the other leaves this record alone. The
// sweep below is not claimed: it only retries records already marked failed.
// Claimed only when there is a record, so a tree with nothing in flight gets no
// `.stwin/` written into it by this hook.
let inflight = effectSpecForTool(tool, toolInput, repo) ? loadInflight(repo, key) : null;
if (inflight) {
  const resolving = claimCall(repo, key, "post");
  if (resolving.ok) {
    process.on("exit", () => releaseCall(repo, key, resolving.nonce, "post"));
    // Re-read under the claim: a sibling may have settled it in between.
    inflight = loadInflight(repo, key);
  } else if (resolving.sibling) {
    inflight = null;
  }
}
// The bound applies here too. An identical tool call repeats its hook key, so
// without it a participant retrying the same failing call would drive one
// effect's attempt count without limit — the same error loop the sweep is
// bounded against, reached by the other door.
if (worthTrying(inflight)) {
  const r = attemptResolve(key, inflight);
  if (!r.ok) failures.push({ id: inflight.id, ...r });
}

// The retry, and the reason it is bounded to records that have ALREADY failed.
//
// Tool calls can be in flight concurrently, so a sweep that resolved every
// record it found would settle an effect whose write has not happened yet — the
// early-verdict defect `settle-early-verdict-guard` exists for, in a new place.
// A `resolveFailed` mark means the tool call finished, this hook tried, and the
// control plane refused: the only state where retrying is safe.
for (const { key: other, record } of listInflight(repo)) {
  if (other === key) continue;
  if (!record.resolveFailed || !worthTrying(record)) continue;
  const r = attemptResolve(other, record);
  if (!r.ok) failures.push({ id: record.id, ...r });
}

// SEC-18 E5 — external content that no effect carried in. An allowlisted MCP
// read is inert (pre-tool proposed nothing), so the ledger would never learn
// that a Gmail message or an issue body is now in the participant's context,
// and `tainted-escalation` could not fire on the push that follows. Record it.
// Only under a mission: `.stwin/events.jsonl` non-empty is the same evidence
// pre-tool uses, and a repo with hooks but no mission has nothing to taint.
// The tool has already returned, so a failure here cannot take its result
// away; it is reported (exit 2 puts stderr in front of the participant) and
// never silently dropped — a taint the ledger did not get is a supervision
// level the policy will not apply.
let taintFailure = null;
if (isInertExternalRead(tool, toolInput, repo)) {
  let underMission = false;
  try { underMission = statSync(join(repo, ".stwin", "events.jsonl")).size > 0; } catch { /* none */ }
  if (underMission) {
    const t = runStwin(repo, ["taint", "observe", "--tool", tool, "--source", "mcp-read-result"]);
    if (t.status !== 0) {
      taintFailure = ((t.stderr || t.stdout || "").trim().split("\n")[0] || `exit ${t.status}`).slice(0, 200);
    }
  }
}
if (taintFailure) {
  process.stderr.write(
    `stwin: could not record that ${tool} returned external content into this mission: ${taintFailure}\n` +
    "  the tool's result stands; the mission is NOT marked tainted, so tainted-escalation will not gate a later push\n" +
    "  a human should treat this mission as tainted — `stwin status` shows the mission, `stwin log` the ledger\n");
}

// Rule 7 — a verdict nothing acts on is decoration. The exit code is the acting:
// PostToolUse cannot undo the tool call, and exiting 2 is how its stderr reaches
// the participant instead of disappearing into a log nobody opens.
if (failures.length) {
  for (const f of failures) {
    // Worded so it does not read as an instruction to run a subcommand that
    // does not exist: the command is `stwin effect resolve`, and
    // `every-command-stwin-advertises-exists` caught the first version of this
    // line advertising a bare "resolve" that this build would reject.
    process.stderr.write(
      `stwin: \`effect resolve\` FAILED for ${f.id} (attempt ${f.attempts}/${MAX_RESOLVE_ATTEMPTS}): ${f.message}\n`);
  }
  process.stderr.write(
    "  the effect is STARTED and unresolved; its capability is kept in .stwin/hooks/inflight\n" +
    "  the next tool call retries it — `stwin status` shows what is outstanding\n");
  if (failures.some((f) => f.exhausted)) {
    process.stderr.write(
      "  one of these has stopped being retried and is now evidence rather than a task:\n" +
      "  a human resolves or cancels it — `stwin log` shows where it was left\n");
  }
  process.exit(2);
}

process.exit(taintFailure ? 2 : 0);
