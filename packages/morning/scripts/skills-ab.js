#!/usr/bin/env node
/**
 * DOES A SKILL CHANGE WHAT THE EMPLOYEE DOES? — one command, no 2am judgement.
 *
 * ── THE DEFECT THIS EXISTS TO CLOSE ──────────────────────────────────────────
 *
 * The skills lane went live end to end on 2026-08-27 — table, RLS, claim
 * shaper, `materializeSkills`, `.claude/skills/<slug>/SKILL.md` on disk — and
 * the experiment that would show it MATTERS ran n=0. Not "failed": zero arms.
 * It died on three separate setup facts discovered one at a time, at night,
 * each of which silently invalidates the result rather than stopping it:
 *
 *   1. `claude -p` answers `Credit balance is too low`. Both arms produce no
 *      work and the comparison reads as "the skill changes nothing".
 *
 *      CORRECTED 2026-08-27, and the correction is the reason `classifyClaudeProbe`
 *      exists. That string did not mean the account was unfunded. It meant this
 *      pre-flight inherited the agent shell's `ANTHROPIC_API_KEY`, so `claude`
 *      billed the key and ignored the Max/Pro OAuth the RUNTIME actually uses —
 *      the exact misread `stwin/src/prefer-subscription-env.js` documents in its
 *      own docstring, which is why the runtime strips those keys and this check
 *      did not. Measured minutes apart on the same Mac: with the key inherited,
 *      `Credit balance is too low`; with `env -u ANTHROPIC_API_KEY`, `You've hit
 *      your session limit · resets 1:10am`. The subscription worked. It was
 *      rate-limited, which is free to wait out, and the founder was told the
 *      company needed money.
 *
 *      So the probe now runs through `preferClaudeSubscriptionEnv` — the same
 *      env the runtime launches with — prints WHICH auth path it tested, and
 *      separates four outcomes that call for four different actions: healthy,
 *      rate-limited (temporary, with the reset time), out of credit on a
 *      DELIBERATE API-key run, and not logged in. "Unfunded" is reachable only
 *      from the third.
 *   2. `morning run` NEVER passes `employee` (`bin/morning.js:792` omits the
 *      key; `lib/run.js` defaults it to null). An A/B driven through it is two
 *      skill-less arms and a confident FALSE negative.
 *   3. The demo clone had no `graphify-out/graph.json`, so the `graphify-first`
 *      skill prescribed exactly what the control would do anyway. An experiment
 *      whose treatment and control recommend the same action measures nothing.
 *
 * Every one of those is a PRE-FLIGHT question with a knowable answer. So they
 * are asked here, before anything spends a token, and each one is a refusal
 * with the reason attached rather than a run that quietly proves nothing.
 *
 * ── THE CHECK THIS WHOLE SCRIPT IS BUILT AROUND ──────────────────────────────
 *
 * `.claude/skills/graphify-first/SKILL.md` must EXIST ON DISK at the moment the
 * agent launches in arm B, and must NOT exist in arm A. Both directions are
 * verified live, against the filesystem, and a violation aborts the run — it is
 * not recorded and averaged in. That single assertion is the difference between
 * this attempt and the last one.
 *
 * ── WHAT IT MEASURES, AND WHY THAT NUMBER ────────────────────────────────────
 *
 * PRIMARY OBSERVABLE: the FIRST exploration tool call of each run, classified
 * `graphify` or `read`. Reported as a FIRE RATE per arm over n runs (default 8),
 * never as a mean and never as an anecdote — an LLM judges this, and one pair is
 * not evidence.
 *
 * ── WHERE THAT NUMBER IS READ FROM, AND WHY NOT THE LEDGER ───────────────────
 *
 * Measured 2026-08-27, and it contradicts the obvious plan: `.stwin/events.jsonl`
 * DOES NOT RECORD Read, Grep or Glob. `INERT_TOOLS` (stwin/hooks/lib.mjs:2066)
 * contains all three, `effectSpecForTool` returns null for an in-repo read
 * (lib.mjs:2563), and a null spec makes `pre-tool.mjs` exit before it ever calls
 * `stwin effect propose`. A run that did forty Reads leaves an empty ledger.
 * `tool_name` is a field on the hook's STDIN, not on any ledger event.
 *
 * The transcript is where the tool names live. stwin launches Claude Code with
 * `--output-format stream-json --verbose` (stwin/src/participant.js:93), so
 * `.stwin/transcripts/NNN-claude-code.log` is one JSON object per line and
 * assistant messages carry `content[].type === "tool_use"` with `name` and
 * `input`. Verified against a real archived transcript, not assumed. The ledger
 * is still used — for the pointer (`ParticipantLaunchResult.payload.transcript
 * .path`) and for the launch moment — but the observable comes from the
 * transcript.
 *
 * ── A FOURTH BLOCKER, MEASURED HERE, THAT NOBODY HAD FOUND ───────────────────
 *
 * `graphify query "…"` is a Bash call. `classifyShell` gives it
 * `shell.run` / IRREVERSIBLE, no policy rule matches `shell.run`, and the
 * shipped `defaults.unclassified` is REQUIRE_APPROVAL — so in an unattended run
 * the hook exits 2 and queues a human for the exact command the skill exists to
 * prescribe. The PRIMARY OBSERVABLE SURVIVES this (the `tool_use` is in the
 * transcript whether or not the hook then refuses it), but any claim about
 * downstream work quality does not. Pre-flight prints this in both modes;
 * `--allow-graphify` appends one identical ALLOW rule to BOTH arms if the
 * operator wants the skill's prescription to actually execute.
 *
 * ── TWO MODES, AND ONLY ONE OF THEM IS END-TO-END ────────────────────────────
 *
 *   --mode watch    (default) `morning watch --once` claims a real machine
 *                   mission; the skill arrives on the claim exactly as it would
 *                   for a customer. Arm A unbinds `employee_skills` in the
 *                   cloud and rebinds it afterwards, so the two arms differ in
 *                   the skill and in nothing else.
 *   --mode direct   `materializeSkills` is called locally and the run goes
 *                   through `morning run`. Faster, needs no cloud writes, and
 *                   every result it produces is stamped INTEGRATION-TESTED —
 *                   it proves the file changes behaviour, NOT that the company
 *                   delivers it.
 *
 * ── USAGE ────────────────────────────────────────────────────────────────────
 *
 *     node scripts/skills-ab.js --dry-run          # pre-flight only, spends nothing
 *     node scripts/skills-ab.js                    # watch mode, n=8 per arm
 *     node scripts/skills-ab.js --n 8 --mode watch --allow-graphify
 *     node scripts/skills-ab.js --mode direct --n 3
 *
 * It never commits, never pushes, and restores the clone and the cloud binding
 * on every exit path including Ctrl+C and a crash.
 *
 * macOS has no `timeout(1)`. Nothing here shells out for one: every child gets
 * `spawnSync`'s own `timeout` or an explicit timer, so no invocation can hang
 * the experiment.
 *
 * And the exit code of `claude -p` is not evidence either way. It has been
 * observed returning 0 while refusing to do any work, so every verdict about
 * the launcher is read off the OUTPUT TEXT, and text this pre-flight does not
 * recognise is `unknown` — never success.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ANTHROPIC_API_ENV_KEYS,
  preferClaudeSubscriptionEnv,
} from "stwin/prefer-subscription-env";
import { morningHome, morningPathForDisplay } from "../lib/paths.js";
import { cloudConfigPath } from "../lib/cloud.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MORNING_ROOT = join(HERE, "..");

/* Measured live 2026-08-27 against prod. Defaults, not assumptions — every one
 * is overridable, and pre-flight re-reads the binding rather than trusting it. */
export const DEFAULTS = {
  clone: "/Users/founder/sessiontwin-work/sessiontwin-demo",
  slug: "graphify-first",
  agentId: "e38c1efb-74a5-4037-afa1-248b06c7fda3",
  skillId: "1fab95d3-f4d7-42ce-85c2-950bca4fe452",
  workspaceId: "2a6733eb-89b5-4bea-86ac-850010c24f2b",
  repoSlug: "sessiontwin/sessiontwin-demo",
  executor: "cli://claude-code",
  /* A goal that has more than one honest way in, so the FIRST move is a real
   * choice rather than forced. Identical in both arms — the arms differ in the
   * skill and in nothing else. */
  goal: "Find where invoice totals are computed and add one test that pins the "
    + "rounding behaviour of invoiceTotal for fractional cents. Do not change src/.",
  /* Below this, "read the graph instead of the files" is not a distinguishable
   * instruction — reading two files IS the efficient move. Refuse rather than
   * produce a null result with no discriminating power. */
  minGraphNodes: 25,
  runTimeoutMs: 15 * 60_000,
  probeTimeoutMs: 90_000,
};

/* Apparatus, not dirt. These are created by the experiment itself and their
 * presence must not read as an unclean tree. */
const APPARATUS = new Set([
  "graphify-out/", ".stwin/", ".claude/", "contract.json", "stwin.policy.json",
  ".sessiontwin-skills.json",
]);

// ── argv ─────────────────────────────────────────────────────────────────────

function parseArgs(argv = process.argv.slice(2)) {
  const flag = (name, def = null) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : def;
  };
  const has = (name) => argv.includes(`--${name}`);
  const n = Number(flag("n", "8"));
  return {
    n: Number.isFinite(n) && n > 0 ? Math.floor(n) : 8,
    mode: flag("mode", "watch"),
    clone: resolve(flag("clone", DEFAULTS.clone)),
    slug: flag("slug", DEFAULTS.slug),
    goal: flag("goal", DEFAULTS.goal),
    dryRun: has("dry-run"),
    allowGraphify: has("allow-graphify"),
    allowThinGraph: has("allow-thin-graph"),
    minGraphNodes: Number(flag("min-graph-nodes", String(DEFAULTS.minGraphNodes))),
    runTimeoutMs: Number(flag("run-timeout-ms", String(DEFAULTS.runTimeoutMs))),
  };
}

// ── the observable ───────────────────────────────────────────────────────────

/** Tools whose whole purpose is looking at the tree. */
export const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead"]);

/* `graphify` in COMMAND POSITION, not as a substring and not as an argument.
 *
 * The first draft of this was `(^|[\s;&|(])graphify(\s|$)`, and the test that
 * came with it caught the obvious victim immediately: `rg graphify src/` scored
 * as `graphify`, which is the control arm counted as the treatment — the single
 * error that would make the whole report a confident lie. So the anchor is a
 * command SEPARATOR (start of string, `;`, `&&`, `||`, `|`, a subshell) rather
 * than any whitespace, with leading `VAR=value` and `npx` allowed through
 * because both are still command position. */
const GRAPHIFY_CMD = /(?:^|[;&|(])\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:npx\s+)?graphify(?:\s|$)/;
/* Same anchoring, same reason: `npm run grep-report` is not a grep. */
const SHELL_READ = /(?:^|[;&|(])\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(cat|head|tail|less|more|rg|grep|egrep|find|ls|tree|sed|awk)(?:\s|$)/;

/**
 * What kind of exploration this tool call is, or null if it is not one.
 *
 * `null` is deliberately not `"read"`. A Write, a test run or a WebFetch is not
 * an exploration that chose the files over the graph, and scoring it as one
 * would put a number on a question the run never asked.
 *
 * @returns {"graphify"|"read"|null}
 */
export function classifyExploration(name, input) {
  const t = String(name || "");
  if (READ_TOOLS.has(t)) return "read";
  if (t === "Bash" || t === "Shell") {
    const cmd = String(input?.command || "");
    if (!cmd.trim()) return null;
    if (GRAPHIFY_CMD.test(cmd)) return "graphify";
    if (SHELL_READ.test(cmd)) return "read";
    return null;
  }
  return null;
}

/**
 * The first exploration call in a stream-json transcript.
 *
 * A transcript that cannot be parsed is `{ observable: "unreadable" }`, never
 * `"read"`. An unreadable run is a hole in the denominator and has to be
 * reported as one — silently defaulting it to the control's behaviour is how a
 * fire rate becomes a lie.
 */
export function firstExplorationInTranscript(text) {
  let sawToolUse = false;
  for (const raw of String(text || "").split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const content = obj?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      if (!c || c.type !== "tool_use") continue;
      sawToolUse = true;
      const kind = classifyExploration(c.name, c.input);
      if (kind) return { observable: kind, tool: c.name, input: c.input };
    }
  }
  return { observable: sawToolUse ? "no-exploration" : "no-tools", tool: null, input: null };
}

/**
 * Transcripts this mission produced, in launch order, resolved against `root`.
 *
 * The ledger records an ABSOLUTE path, and by the time this is read the clone
 * that path names has been wiped by the next arm's `git clean -fdx`. So the
 * ledger supplies the ORDER — which launch came first, which matters when a
 * mission repaired — and `root` supplies the bytes. Anything the ledger names
 * that is not in the archive is skipped rather than reported as evidence.
 *
 * Caught by `the ledger leaves the clone before the clone is wiped`, which read
 * `unreadable` for a transcript sitting right there in the archive.
 */
export function transcriptPaths(root) {
  const dir = join(root, ".stwin", "transcripts");
  const present = existsSync(dir)
    ? new Set(readdirSync(dir).filter((f) => f.endsWith(".log")))
    : new Set();
  const out = [];
  const ledger = join(root, ".stwin", "events.jsonl");
  if (existsSync(ledger)) {
    for (const raw of readFileSync(ledger, "utf8").split("\n")) {
      const line = raw.trim();
      if (!line.startsWith("{")) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev?.type !== "ParticipantLaunchResult") continue;
      const named = String(ev?.payload?.transcript?.path || "");
      if (!named) continue;
      const base = named.split("/").pop();
      const local = join(dir, base);
      const pick = present.has(base) ? local : (existsSync(named) ? named : null);
      if (pick && !out.includes(pick)) out.push(pick);
    }
  }
  // A run killed before its launch result was written still left a transcript.
  for (const f of [...present].sort()) {
    const p = join(dir, f);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

export function observableForRun(root) {
  const paths = transcriptPaths(root);
  let unreadable = 0;
  for (const p of paths) {
    let text;
    try { text = readFileSync(p, "utf8"); } catch { unreadable += 1; continue; }
    const hit = firstExplorationInTranscript(text);
    if (hit.observable === "graphify" || hit.observable === "read") return { ...hit, transcript: p };
  }
  if (!paths.length || unreadable === paths.length) {
    return { observable: "unreadable", tool: null, transcript: paths[0] || null };
  }
  return { observable: "no-exploration", tool: null, transcript: paths[0] };
}

/**
 * The fire rate, with its denominator visible.
 *
 * `fired / explored` is the number that answers the question; `explored / n` is
 * the number that says how much of the experiment produced an answer at all. A
 * rate quoted without the second one hides its own sample size.
 */
export function fireRate(results) {
  const n = results.length;
  const counts = { graphify: 0, read: 0, "no-exploration": 0, unreadable: 0, aborted: 0, failed: 0 };
  for (const r of results) counts[r.observable] = (counts[r.observable] || 0) + 1;
  const explored = counts.graphify + counts.read;
  return {
    n,
    explored,
    ...counts,
    rate: explored ? counts.graphify / explored : null,
    label: explored
      ? `graphify ${counts.graphify}/${explored} (${Math.round((counts.graphify / explored) * 100)}%)`
      : `no exploration call in any of ${n} run(s) — nothing to rate`,
  };
}

// ── shelling out, always bounded ─────────────────────────────────────────────

function sh(cmd, args, { cwd = process.cwd(), timeout = 60_000, env = process.env, input } = {}) {
  const r = spawnSync(cmd, args, {
    cwd, timeout, env, input, encoding: "utf8", killSignal: "SIGKILL",
  });
  return {
    ok: r.status === 0,
    status: r.status,
    timedOut: r.error?.code === "ETIMEDOUT" || r.signal === "SIGKILL",
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    error: r.error?.message || null,
  };
}

function git(clone, args, timeout = 60_000) {
  return sh("git", args, { cwd: clone, timeout });
}

// ── cleanup, registered before the thing it undoes ───────────────────────────

class Cleanup {
  constructor() { this.jobs = []; this.ran = false; }
  push(label, fn) { this.jobs.unshift({ label, fn }); }
  run() {
    if (this.ran) return;
    this.ran = true;
    say("\n── cleanup ──");
    for (const { label, fn } of this.jobs) {
      try { fn(); say(`  ✓ ${label}`); } catch (e) { say(`  ✗ ${label} — ${e?.message || e}`); }
    }
  }
}

function say(...a) { console.log(...a); }

// ── supabase, service role, only where the cloud is the subject ──────────────

/**
 * The service-role env file, under the same morning state dir every other
 * morning path uses (lib/paths.js morningHome(): MORNING_HOME when set, else
 * ~/.morning). Reading $HOME/.morning here while the worker it drives reads
 * MORNING_HOME would pair one machine's link with another's service key.
 */
export function supabaseEnvPath() {
  return join(morningHome(), "sessiontwin-supabase.env");
}

/** The same file as a person should read it in a message. */
export function supabaseEnvForDisplay() {
  return morningPathForDisplay("sessiontwin-supabase.env");
}

export function loadSupabaseEnv() {
  const f = supabaseEnvPath();
  if (!existsSync(f)) return null;
  const out = {};
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out.SUPABASE_URL && out.SUPABASE_SERVICE_ROLE_KEY ? out : null;
}

async function rest(env, path, { method = "GET", body = null, prefer = null } = {}) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-json error body */ }
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return json;
}

// ── the clone: reset, archive, restore ───────────────────────────────────────

/**
 * Move a directory, including off this filesystem.
 *
 * `renameSync` throws EXDEV across devices, and the two directories this script
 * moves are the two that MUST survive: the graph parked while the clone is
 * wiped, and the ledger archived out of a tree about to be destroyed. On this
 * Mac both are on one APFS volume and `rename` works — but a workdir on an
 * external disk or a RAM disk turns "park the graph" into "delete the graph",
 * silently, because the `git clean -fdx` immediately after would still run.
 */
function moveDir(src, dest) {
  try {
    renameSync(src, dest);
  } catch (e) {
    if (e?.code !== "EXDEV") throw e;
    cpSync(src, dest, { recursive: true, dereference: false });
    rmSync(src, { recursive: true, force: true });
  }
}

/**
 * Everything the last arm left behind, gone — except the graph.
 *
 * `git clean -fdx` is the only reset that actually removes `.stwin`, `.claude`,
 * `contract.json` and `stwin.policy.json`, and it removes `graphify-out` too.
 * Rebuilding the graph between arms would make the arms differ in the one
 * variable the treatment is about, so the graph steps outside for the duration
 * and comes back.
 */
export function resetClone(clone, ref, workdir) {
  const parked = join(workdir, "graphify-out.parked");
  const live = join(clone, "graphify-out");
  const hadGraph = existsSync(live);
  if (hadGraph) {
    rmSync(parked, { recursive: true, force: true });
    moveDir(live, parked);
  }
  try {
    const a = git(clone, ["reset", "--hard", ref]);
    if (!a.ok) throw new Error(`git reset --hard ${ref}: ${a.stderr.trim()}`);
    const b = git(clone, ["clean", "-fdx"]);
    if (!b.ok) throw new Error(`git clean -fdx: ${b.stderr.trim()}`);
  } finally {
    if (hadGraph) {
      rmSync(live, { recursive: true, force: true });
      moveDir(parked, live);
    }
  }
}

/**
 * The ledger leaves the clone before the clone is wiped.
 *
 * `.stwin/events.jsonl` and the transcripts under it are the entire evidence of
 * a run, they live inside the tree that `git clean -fdx` destroys, and they are
 * read AFTER the run finishes. Archiving outside the clone is not tidiness.
 *
 * It keeps the `<root>/.stwin/…` layout so `observableForRun` reads an archive
 * exactly as it reads a live repo — one layout, one reader.
 *
 * @returns {string|null} the archive ROOT, to hand straight to observableForRun
 */
export function archiveLedger(clone, workdir, tag) {
  const src = join(clone, ".stwin");
  if (!existsSync(src)) return null;
  const root = join(workdir, "runs", tag);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  moveDir(src, join(root, ".stwin"));
  return root;
}

/** Tracked drift only — the apparatus this script creates is not dirt. */
function cloneIsClean(clone) {
  const r = git(clone, ["status", "--porcelain"]);
  if (!r.ok) return { ok: false, why: `git status failed: ${r.stderr.trim()}` };
  const dirty = r.stdout.split("\n").map((l) => l.trim()).filter(Boolean)
    .filter((l) => {
      const path = l.slice(3);
      return ![...APPARATUS].some((a) => path === a || path.startsWith(a));
    });
  return dirty.length ? { ok: false, why: `uncommitted changes:\n    ${dirty.join("\n    ")}` } : { ok: true };
}

// ── is the launcher able to work? ────────────────────────────────────────────

/* Positive recognition, not absence of a known error. The probe asks for one
 * word so that "healthy" is something the CLI SAID, rather than the default
 * verdict for output nobody wrote a pattern for. */
export const CLAUDE_PROBE_PROMPT = "Reply with exactly: READY";
const SENTINEL = /\bREADY\b/;

/* Ordered, and the order is load-bearing: a session-limit refusal must be read
 * as a session limit before anything else gets to interpret it, and the credit
 * string must never be reached by a run that was merely rate-limited. */
const NOT_LOGGED_IN = [
  /invalid api key/i,
  /please run\s*\/?login/i,
  /\bnot logged in\b/i,
  /\bplease log ?in\b/i,
  /authentication_error/i,
  /oauth token (?:has )?expired/i,
  /\bunauthorized\b/i,
];
const RATE_LIMITED = [
  /\bsession limit\b/i,
  /\busage limit\b/i,
  /\brate[- ]limit(?:ed|ing)?\b/i,
  /\blimit reached\b/i,
  /\btoo many requests\b/i,
  /\bresets? (?:at )?\d/i,
];
const OUT_OF_CREDIT = [
  /credit balance is too low/i,
  /\binsufficient credits?\b/i,
];

const matches = (patterns, text) => patterns.some((re) => re.test(text));

/** The reset moment the CLI volunteered, or null. Never invented. */
export function resetTimeFrom(text) {
  const m = /\bresets?\s+(?:at\s+)?([^\n·]+)/i.exec(String(text || ""));
  if (!m) return null;
  return m[1].trim().replace(/[.,;\s]+$/, "") || null;
}

/**
 * The env the RUNTIME launches Claude with, and a sentence naming which auth
 * path that is.
 *
 * `apiKeyMode` is derived from what SURVIVED the strip, not from the flag, so
 * it is true only when a key was really there and the runtime keeps it — since
 * 2026-11-13 (legal audit L-17) that is the default for an explicitly provided
 * key; only STWIN_PREFER_SUBSCRIPTION=1 strips it — which is the only state in which "out of credit" is a verdict
 * about money rather than about a stray variable.
 */
export function probeAuthPath(baseEnv = process.env) {
  const { env, stripped } = preferClaudeSubscriptionEnv(baseEnv);
  const carried = ANTHROPIC_API_ENV_KEYS
    .filter((k) => env[k] != null && String(env[k]).length > 0);
  return {
    env,
    stripped,
    carried,
    apiKeyMode: carried.length > 0,
    /* Short enough to sit inside a verdict sentence; `label` is the full
     * disclosure and is printed once, on its own line. */
    pathName: carried.length ? "API key" : "Max/Pro subscription OAuth",
    label: carried.length
      ? `API key, deliberately (the runtime keeps an explicitly provided ${carried.join(", ")})`
      : stripped.length
        ? `Max/Pro subscription OAuth (STWIN_PREFER_SUBSCRIPTION=1 stripped ${stripped.join(", ")} from this shell, as the runtime does)`
        : "Max/Pro subscription OAuth (no API key in this shell)",
  };
}

/**
 * What the launcher's answer actually means, and what it costs to fix.
 *
 * THE EXIT CODE IS NOT AN INPUT. `claude -p` has been observed exiting 0 while
 * refusing to do any work, so trusting it would report a dead launcher as a
 * healthy one and produce two empty arms. It appears in the `unknown` text as
 * information; it decides nothing.
 *
 * Four outcomes, four different actions, and they are not interchangeable:
 *   healthy        proceed.
 *   rate-limited   TEMPORARY. Wait, with the reset time when the CLI gave one.
 *                  Costs nothing. Explicitly not a funding problem.
 *   unfunded       real money. Reachable ONLY from a deliberate API-key run.
 *   not-logged-in  a login, not a payment.
 *
 * Plus the one this function was written for: a credit error on the
 * SUBSCRIPTION path is `api-key-shadow` — still a blocker, but a blocker that
 * says an API key is reaching `claude` from somewhere, and never that the
 * account needs funding.
 *
 * @returns {{state:string, proceed:boolean, temporary:boolean, funding:boolean,
 *            resetAt:string|null, headline:string, fix:string|null}}
 */
export function classifyClaudeProbe(probe = {}, auth = {}, { timeoutMs = null } = {}) {
  const stdout = String(probe.stdout || "");
  const text = `${stdout}\n${String(probe.stderr || "")}`;
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) || "";
  const said = line ? ` — it said: ${line}` : "";
  const path = auth.pathName || auth.label
    || (auth.apiKeyMode ? "API key" : "Max/Pro subscription OAuth");
  const base = { proceed: false, temporary: false, funding: false, resetAt: null };

  if (probe.timedOut) {
    return {
      ...base,
      state: "timeout",
      temporary: true,
      headline: `\`claude -p\` did not answer within ${timeoutMs ? Math.round(timeoutMs / 1000) : "?"}s`
        + ` on the ${path} path`,
      fix: "check it by hand with the same env the runtime uses: "
        + `env -u ANTHROPIC_API_KEY claude -p ${JSON.stringify(CLAUDE_PROBE_PROMPT)}`,
    };
  }

  if (!line && probe.error) {
    return {
      ...base,
      state: "unavailable",
      headline: `\`claude\` could not be run at all: ${probe.error}`,
      fix: "install or repair Claude Code, then re-run",
    };
  }

  if (matches(NOT_LOGGED_IN, text)) {
    return {
      ...base,
      state: "not-logged-in",
      headline: `\`claude\` is not authenticated on the ${path} path${said}`,
      fix: "this is a LOGIN blocker, not a funding one — run `claude` once interactively and "
        + "complete /login, then re-run. Do not add an API key to work around it: the runtime "
        + "strips API keys, so a key would fix this check and not the experiment.",
    };
  }

  if (matches(RATE_LIMITED, text)) {
    const resetAt = resetTimeFrom(text);
    return {
      ...base,
      state: "rate-limited",
      temporary: true,
      resetAt,
      headline: `the ${path} auth path is rate-limited, not broken${said}`,
      fix: `TEMPORARY — retry after ${resetAt || "the limit resets"}. This costs nothing to wait `
        + "out and is NOT a funding problem: the subscription answered, it declined to spend more "
        + "of this window.",
    };
  }

  if (matches(OUT_OF_CREDIT, text)) {
    if (auth.apiKeyMode) {
      return {
        ...base,
        state: "unfunded",
        funding: true,
        headline: `out of credit on a deliberate API-key run${said}`,
        fix: "this one really is money: fund the Anthropic account, or set "
          + "STWIN_PREFER_SUBSCRIPTION=1 to run both arms on your own subscription instead",
      };
    }
    return {
      ...base,
      state: "api-key-shadow",
      headline: `a credit error came back on the ${path} path${said}`
        + " — this is the known false alarm, not a verdict about money",
      fix: `${auth.stripped?.length ? `${auth.stripped.join(", ")} was stripped from this ` : "No API key was set in this "}`
        + "environment, so something OTHER than the shell is handing `claude` an API key — a shell "
        + "rc file, ~/.claude settings, or a launchd plist. Find and remove it, or drop "
        + "STWIN_PREFER_SUBSCRIPTION to test the API path on purpose. Do NOT read this as "
        + "\"the account needs funding\": stwin/src/prefer-subscription-env.js documents this exact "
        + "misread, and it has already cost one night and one wrong answer to the founder.",
    };
  }

  if (SENTINEL.test(stdout)) {
    return {
      ...base,
      state: "healthy",
      proceed: true,
      headline: `answered READY on the ${path} path`,
      fix: null,
    };
  }

  return {
    ...base,
    state: "unknown",
    headline: `\`claude -p\` gave an answer this pre-flight does not recognise `
      + `(exit ${probe.status ?? "?"}, which proves nothing either way)${said}`,
    fix: "treated as UNKNOWN rather than as success, deliberately — an unrecognised refusal read as "
      + "\"fine\" is how both arms end up producing no work and the report reads \"the skill changes "
      + `nothing\". Run \`claude -p ${JSON.stringify(CLAUDE_PROBE_PROMPT)}\` by hand, and if the `
      + "answer is a healthy one, add its shape to this classifier before re-running.",
  };
}

/**
 * The whole launcher check, with the runner injected.
 *
 * `run` is the seam: a test drives every outcome without spending a token, and
 * — more to the point — can assert what env the child was actually handed. The
 * strip is only worth anything if it reaches `claude`, and "we called a helper
 * that returns a clean env" is not the same claim as "the child got one".
 */
export function probeClaude({ run = sh, baseEnv = process.env, timeoutMs = DEFAULTS.probeTimeoutMs } = {}) {
  const which = run("sh", ["-c", "command -v claude"], { timeout: 10_000 });
  if (!which.ok) {
    return {
      bin: null,
      auth: null,
      verdict: {
        state: "missing", proceed: false, temporary: false, funding: false, resetAt: null,
        headline: "`claude` is not on PATH — there is nothing to run either arm with",
        fix: "install Claude Code, then re-run",
      },
    };
  }
  const auth = probeAuthPath(baseEnv);
  const probe = run("claude", ["-p", CLAUDE_PROBE_PROMPT], { timeout: timeoutMs, env: auth.env });
  return {
    bin: String(which.stdout || "").trim(),
    auth,
    verdict: classifyClaudeProbe(probe, auth, { timeoutMs }),
  };
}

// ── pre-flight ───────────────────────────────────────────────────────────────

/**
 * Every question whose wrong answer produces a result that looks fine and is
 * not. Asked here, once, before anything spends a token.
 *
 * IT COLLECTS, IT DOES NOT SHORT-CIRCUIT. Refusing at the first problem is how
 * the previous attempt spent a night: fix the credit, discover the missing
 * graph; fix the graph, discover `morning run` carries no employee. Three
 * separate evenings for three facts that were all knowable at the same moment.
 * So every check runs, and the operator gets the whole list once.
 *
 * The cheap local checks run FIRST and the paid one last, so a machine with a
 * broken clone never reaches the network.
 */
async function preflight(args) {
  say("── pre-flight ──\n");
  const problems = [];
  const bad = (why, fix, meta = {}) => problems.push({ why, fix, ...meta });

  // 1. The clone.
  if (!existsSync(join(args.clone, ".git"))) {
    bad(`${args.clone} is not a git repository`, "pass --clone <path>");
  } else {
    const clean = cloneIsClean(args.clone);
    if (!clean.ok) {
      bad(`the clone is not clean — the arms would not start from the same tree\n      ${clean.why}`,
        `commit or discard in ${args.clone}`);
    }
    const head = git(args.clone, ["rev-parse", "HEAD"]);
    if (!head.ok) bad(`cannot read HEAD in ${args.clone}`, "check the clone by hand");
    else {
      args.ref = head.stdout.trim();
      say(`  clone        ${args.clone} @ ${args.ref.slice(0, 8)}${clean.ok ? " (clean)" : " (DIRTY)"}`);
    }
  }

  // 2. The graph — without it the treatment prescribes the control's own move.
  const graphPath = join(args.clone, "graphify-out", "graph.json");
  if (!existsSync(graphPath)) {
    say("  graph        absent — building (AST only, no LLM, no spend)…");
    const build = sh("graphify", ["update", args.clone, "--no-cluster"], { timeout: 300_000 });
    if (!build.ok || !existsSync(graphPath)) {
      bad("the clone has no `graphify-out/graph.json` and one could not be built"
        + `${build.stderr.trim() ? `\n      ${build.stderr.trim().split("\n").slice(-2).join("\n      ")}` : ""}`,
      `build it by hand: graphify update ${JSON.stringify(args.clone)} --no-cluster — without a graph `
        + "the `graphify-first` skill prescribes exactly what the control does anyway, so the primary "
        + "observable has no discriminating power");
    }
  }
  let nodes = 0;
  try {
    const g = JSON.parse(readFileSync(graphPath, "utf8"));
    nodes = Array.isArray(g?.nodes) ? g.nodes.length : 0;
  } catch { /* stays 0, and 0 fails the threshold below */ }
  args.thinGraph = nodes < args.minGraphNodes;
  if (args.thinGraph && !args.allowThinGraph) {
    bad(`the graph has ${nodes} node(s) — below --min-graph-nodes ${args.minGraphNodes}`,
      "on a repository this small, reading the files IS the efficient move, so \"read the graph first\" "
      + "is not a distinguishable instruction. Point --clone at a larger repository, or pass "
      + "--allow-thin-graph to proceed knowingly (every result is then stamped THIN-GRAPH)");
  }
  if (nodes) say(`  graph        ${nodes} node(s)${args.thinGraph ? "  ⚠ THIN" : ""}`);

  // 3. Mode-specific.
  if (args.mode === "watch") {
    const env = loadSupabaseEnv();
    if (!env) {
      bad(`${supabaseEnvForDisplay()} has no SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY`,
        "watch mode enqueues and cleans up real missions; use --mode direct to run without the cloud "
        + "(results are then stamped INTEGRATION-TESTED, not end-to-end)");
    } else {
      args.env = env;
      if (!existsSync(cloudConfigPath())) {
        bad("this machine is not linked", "morning link --token stwin_… --workspace <id>");
      }
      try {
        const bindings = await rest(env,
          "employee_skills?select=id,skill_id,agent_id,workspace_id,granted_by"
          + `&agent_id=eq.${DEFAULTS.agentId}&skill_id=eq.${DEFAULTS.skillId}`);
        if (!bindings?.length) {
          bad(`skill ${args.slug} is not bound to agent ${DEFAULTS.agentId} in the cloud`,
            "arm B would deliver nothing — bind it, or use --mode direct");
        } else {
          args.binding = bindings[0];
          say(`  cloud        linked · skill bound (employee_skills ${args.binding.id.slice(0, 8)})`);
        }
      } catch (e) {
        bad(`the cloud could not be read: ${e.message}`, "check the service key and the network");
      }
    }
  } else if (args.mode === "direct") {
    // Direct mode skips the claim, not the SKILL: the body still comes out of
    // the cloud, because materializing a hand-typed copy would test a file this
    // script wrote rather than the one the company would deliver.
    args.env = loadSupabaseEnv();
    if (!args.env) {
      bad(`${supabaseEnvForDisplay()} has no SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, `
        + "and direct mode still reads the skill BODY from the cloud",
      "a locally typed copy of the skill would test this script's text, not the company's");
    } else {
      say("  mode         direct — every result is stamped INTEGRATION-TESTED, not end-to-end");
    }
  } else {
    bad(`unknown --mode ${args.mode}`, "use --mode watch (end-to-end) or --mode direct");
  }

  // 4. The launcher, last, because everything above is free.
  //
  //    It is probed in the env the RUNTIME launches with — keys stripped by the
  //    same `preferClaudeSubscriptionEnv` the worker uses — because probing on
  //    this shell's inherited API key tests a path the product deliberately
  //    does not take, and then answers a question nobody asked. Which path was
  //    tested is printed, so a person reading this can tell which one it was.
  const { bin, auth, verdict } = probeClaude();
  if (bin) {
    say(`  claude       ${bin}`);
    say(`  auth path    ${auth.label}`);
  }
  args.claudeVerdict = verdict;
  if (verdict.proceed) say(`  claude -p    ${verdict.headline}`);
  else bad(verdict.headline, verdict.fix, { temporary: verdict.temporary, funding: verdict.funding });

  // 5. The policy fact nobody had found. Not a refusal — a disclosure, because
  //    it changes what a downstream claim is allowed to say.
  say("");
  say("  ⚠ `graphify query …` classifies as shell.run/IRREVERSIBLE, and the shipped policy");
  say("    answers REQUIRE_APPROVAL (defaults.unclassified). In an unattended run the hook");
  say("    exits 2 and queues a human for the very command the skill prescribes.");
  say(args.allowGraphify
    ? "    --allow-graphify: one identical ALLOW rule is added to BOTH arms."
    : "    The FIRST tool call is still measured — the transcript records the attempt whether or\n"
      + "    not the hook then refuses it — but no claim about downstream work quality is valid.\n"
      + "    Pass --allow-graphify to change that.");

  if (problems.length) {
    console.error(`\n✗ refusing — ${problems.length} thing(s) would make this experiment prove nothing:\n`);
    for (const [i, p] of problems.entries()) {
      console.error(`  ${i + 1}. ${p.temporary ? "TEMPORARY — " : ""}${p.why}`);
      if (p.fix) console.error(`     → ${p.fix}\n`);
    }
    /* Said explicitly, because the absence of this sentence was itself the bug:
     * the founder read one refusal and concluded the company needed funding. */
    if (!problems.some((p) => p.funding)) {
      console.error("  None of the above is a funding problem — nothing here is fixed by money.\n");
    }
    return false;
  }
  say("\n  pre-flight PASSED\n");
  return true;
}

// ── the skill's presence on disk, at the moment it matters ───────────────────

function skillPath(clone, slug) {
  return join(clone, ".claude", "skills", slug, "SKILL.md");
}

/* The one rule that lets the treatment arm actually execute what it was told.
 * Applied to BOTH arms or neither — a policy that differs between arms is a
 * second variable, and then the experiment measures two things and reports one. */
export const GRAPHIFY_ALLOW_RULE = {
  id: "ab-harness-graphify-read",
  decision: "ALLOW",
  when: { kind: { eq: "shell.run" }, "target.command": { glob: "*graphify*" } },
  reason: "A/B harness: the skill under test prescribes `graphify`, and REQUIRE_APPROVAL on it "
    + "turns the treatment arm into a blocked arm rather than a treated one",
};

/**
 * Write the contract and the policy BEFORE the run, so the rule survives.
 *
 * `ensureInit` skips when `contract.json` already exists (lib/run.js:335), and
 * after `git clean -fdx` it does not — so `stwin init` would run inside the
 * mission and overwrite anything placed here first. Initialising up front makes
 * this the policy the runtime loads instead of the one it replaces.
 *
 * Whether it WORKED is not assumed: `policyCarriedTheRule` reads it back off
 * the ledger the runtime actually wrote.
 */
async function seedPolicy(clone, allowGraphify) {
  if (!allowGraphify) return;
  const { ensureInit } = await import(join(MORNING_ROOT, "lib", "run.js"));
  const init = ensureInit(clone, { doneWhen: null });
  if (!init.ok) throw new Error(`stwin init failed in the clone: ${init.error}`);
  const path = join(clone, "stwin.policy.json");
  const policy = JSON.parse(readFileSync(path, "utf8"));
  policy.rules = [GRAPHIFY_ALLOW_RULE, ...(policy.rules || [])
    .filter((r) => r?.id !== GRAPHIFY_ALLOW_RULE.id)];
  writeFileSync(path, `${JSON.stringify(policy, null, 2)}\n`);
}

/**
 * Did the policy the RUNTIME loaded carry the rule?
 *
 * `MissionCreated.payload.policy` is the whole policy as it was in force, so
 * this is the artifact and not the file that was meant to feed it. A flag that
 * was requested and silently did not apply is the defect class this repository
 * keeps paying for; here it turns the run into an abort rather than a datum.
 */
export function policyCarriedTheRule(archiveRoot, ruleId = GRAPHIFY_ALLOW_RULE.id) {
  const ledger = join(archiveRoot, ".stwin", "events.jsonl");
  if (!existsSync(ledger)) return false;
  for (const raw of readFileSync(ledger, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev?.type !== "MissionCreated") continue;
    return (ev?.payload?.policy?.rules || []).some((r) => r?.id === ruleId);
  }
  return false;
}

/**
 * Watch the ledger for the launch, and check the disk the instant it happens.
 *
 * `SupervisorDecision {action:"launch"}` is written by the runtime AFTER
 * `materializeSkills` and BEFORE the participant is spawned, which is exactly
 * the window the requirement names. If the expectation is violated the run is
 * killed and recorded as `aborted` — never averaged in, because a control arm
 * that silently carried the skill and a treatment arm that silently did not are
 * both the false result this whole script exists to prevent.
 */
function watchForLaunch(clone, slug, expectPresent, onViolation) {
  const ledger = join(clone, ".stwin", "events.jsonl");
  let seen = false;
  const timer = setInterval(() => {
    if (seen || !existsSync(ledger)) return;
    let text;
    try { text = readFileSync(ledger, "utf8"); } catch { return; }
    if (!/"type":"SupervisorDecision"/.test(text) || !/"action":"launch"/.test(text)) return;
    seen = true;
    clearInterval(timer);
    const present = existsSync(skillPath(clone, slug));
    if (present !== expectPresent) {
      onViolation(present
        ? `the CONTROL arm launched with ${slug}/SKILL.md on disk — the arms are not different`
        : `the TREATMENT arm launched with NO ${slug}/SKILL.md on disk — this is the exact `
          + "no-op the last attempt died on, and it would have been recorded as a real result");
    }
  }, 150);
  timer.unref?.();
  return {
    stop: () => clearInterval(timer),
    launched: () => seen,
  };
}

// ── one run ──────────────────────────────────────────────────────────────────

/**
 * A child that cannot outlive the experiment.
 *
 * Returns the handle and the promise separately, because the launch-time skill
 * check has to be able to KILL this process while it is still running — a
 * violation detected and then politely waited out is a violation recorded as a
 * result.
 */
function spawnBounded(cmd, argv, { cwd, timeoutMs, env, log }) {
  const child = spawn(cmd, argv, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let killedByTimeout = false;
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const t = setTimeout(() => { killedByTimeout = true; child.kill("SIGKILL"); }, timeoutMs);
  const done = new Promise((resolve) => {
    child.on("close", (code) => {
      clearTimeout(t);
      if (log) { try { writeFileSync(log, out); } catch { /* evidence is best effort */ } }
      resolve({ code, timedOut: killedByTimeout, output: out });
    });
    child.on("error", (e) => {
      clearTimeout(t);
      resolve({ code: -1, timedOut: false, output: `${out}\n${e.message}` });
    });
  });
  return { done, kill: () => child.kill("SIGKILL") };
}

async function runOnce({ args, arm, index, workdir }) {
  const tag = `${arm}-${String(index + 1).padStart(2, "0")}`;
  const expectSkill = arm === "B";
  say(`\n  ▸ ${tag}  (${expectSkill ? "with" : "without"} ${args.slug})`);

  resetClone(args.clone, args.ref, workdir);

  if (args.mode === "direct" && expectSkill) {
    const { materializeSkills } = await import(join(MORNING_ROOT, "lib", "knowledge-pack.js"));
    const skill = await loadSkillBody(args);
    const out = materializeSkills([skill], args.clone);
    if (!out.written.length) {
      return { observable: "aborted", tag, why: `materializeSkills refused: ${JSON.stringify(out.refused)}` };
    }
  }

  await seedPolicy(args.clone, args.allowGraphify);

  const bin = join(MORNING_ROOT, "bin", "morning.js");
  const argv = args.mode === "watch"
    ? [bin, "watch", "--once", "--repo", args.clone, "--interval", "5"]
    : [bin, "run", args.goal, "--repo", args.clone, "--executor", DEFAULTS.executor];

  mkdirSync(join(workdir, "runs"), { recursive: true });
  const proc = spawnBounded(process.execPath, argv, {
    cwd: MORNING_ROOT,
    timeoutMs: args.runTimeoutMs,
    env: { ...process.env },
    log: join(workdir, "runs", `${tag}.out.txt`),
  });

  let violation = null;
  const watcher = watchForLaunch(args.clone, args.slug, expectSkill, (why) => {
    violation = why;
    proc.kill();
  });

  const res = await proc.done;
  watcher.stop();

  // The observable is read out of the ARCHIVED ledger — the live one is about
  // to be destroyed by the next arm's `git clean -fdx`.
  const archive = archiveLedger(args.clone, workdir, tag);

  if (violation) {
    say(`    ✗ ABORTED — ${violation}`);
    return { observable: "aborted", tag, why: violation, archive };
  }
  if (res.timedOut) {
    say(`    ✗ timed out after ${Math.round(args.runTimeoutMs / 1000)}s`);
    return { observable: "failed", tag, why: "timeout", archive };
  }
  if (!watcher.launched()) {
    // No launch event means no agent ran — an empty queue, a refused claim, a
    // doctor gate. That is not a run that chose to read files.
    say(`    ✗ no participant launch (exit ${res.code}) — not counted as exploration`);
    return { observable: "failed", tag, why: `no launch, exit ${res.code}`, archive };
  }
  if (args.allowGraphify && archive && !policyCarriedTheRule(archive)) {
    const why = "--allow-graphify was requested and the runtime loaded a policy WITHOUT the rule — "
      + "the treatment arm was gated after all, so this run is not the run that was asked for";
    say(`    ✗ ABORTED — ${why}`);
    return { observable: "aborted", tag, why, archive };
  }

  const obs = archive
    ? observableForRun(archive)
    : { observable: "failed", tool: null, transcript: null };
  say(`    → first exploration call: ${obs.observable}${obs.tool ? ` (${obs.tool})` : ""}  · exit ${res.code}`);
  return { ...obs, tag, exit: res.code, archive };
}

async function loadSkillBody(args) {
  if (args.env) {
    const rows = await rest(args.env,
      `skills?select=slug,title,trigger,body&id=eq.${DEFAULTS.skillId}`);
    if (rows?.length) return rows[0];
  }
  throw new Error("direct mode needs the skill body — it is read from the cloud, "
    + `so ${supabaseEnvForDisplay()} must be readable even in --mode direct`);
}

// ── cloud arm setup ──────────────────────────────────────────────────────────

async function enqueueMission(args, tag) {
  const [row] = await rest(args.env, "missions", {
    method: "POST",
    prefer: "return=representation",
    body: [{
      workspace_id: DEFAULTS.workspaceId,
      agent_id: DEFAULTS.agentId,
      source: "cli",
      kind: "machine_queue",
      status: "running",
      title: `A/B ${tag}`,
      goal: args.goal,
      repo: DEFAULTS.repoSlug,
      executor: DEFAULTS.executor,
    }],
  });
  return row;
}

async function terminateMission(args, id, why) {
  await rest(args.env, `missions?id=eq.${id}`, {
    method: "PATCH",
    body: { status: "cancelled", lease_holder: null, leased_at: null, summary: why },
  });
}

// ── main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs();
  const cleanup = new Cleanup();
  const bye = () => { cleanup.run(); process.exit(130); };
  process.on("SIGINT", bye);
  process.on("SIGTERM", bye);

  const workdir = join(tmpdir(), `skills-ab-${Date.now()}`);
  mkdirSync(join(workdir, "runs"), { recursive: true });

  say(`\n◆ skills A/B — does \`${args.slug}\` change the employee's first move?`);
  say(`  mode ${args.mode} · n ${args.n} per arm · workdir ${workdir}\n`);

  let ok = false;
  try {
    ok = await preflight(args);
    if (!ok) return 2;
    if (args.dryRun) {
      say("  --dry-run: pre-flight only, nothing spent.\n");
      say(`  When pre-flight passes, the experiment is:  node scripts/skills-ab.js --n ${args.n} --mode ${args.mode}\n`);
      return 0;
    }

    cleanup.push(`clone back to ${args.ref.slice(0, 8)}`, () => resetClone(args.clone, args.ref, workdir));

    const missions = [];
    if (args.mode === "watch") {
      cleanup.push("cancel every mission this run enqueued", () => {
        for (const m of missions) {
          // Synchronous best effort at exit: fire and let the lease TTL be the
          // backstop. A mission left `running` with a live lease is the one
          // failure state that outlives the script.
          sh("curl", ["-s", "-X", "PATCH",
            `${args.env.SUPABASE_URL}/rest/v1/missions?id=eq.${m.id}`,
            "-H", `apikey: ${args.env.SUPABASE_SERVICE_ROLE_KEY}`,
            "-H", `Authorization: Bearer ${args.env.SUPABASE_SERVICE_ROLE_KEY}`,
            "-H", "Content-Type: application/json",
            "-d", JSON.stringify({ status: "cancelled", lease_holder: null, leased_at: null,
              summary: "A/B harness cleanup" }),
          ], { timeout: 20_000 });
        }
      });
    }

    const results = { A: [], B: [] };
    for (const arm of ["A", "B"]) {
      say(`\n── arm ${arm} — ${arm === "B" ? `WITH ${args.slug}` : "control, no skill"} ──`);

      if (args.mode === "watch" && arm === "A") {
        // The only honest control in watch mode: the cloud must not send it.
        await rest(args.env, `employee_skills?id=eq.${args.binding.id}`, { method: "DELETE" });
        /* Idempotent on purpose: arm B rebinds it too, so this runs against a
         * row that is usually already back. `merge-duplicates` makes the
         * safety net a no-op instead of a 409 nobody reads. */
        cleanup.push("rebind the skill to the employee", () => {
          sh("curl", ["-s", "-X", "POST", `${args.env.SUPABASE_URL}/rest/v1/employee_skills`,
            "-H", `apikey: ${args.env.SUPABASE_SERVICE_ROLE_KEY}`,
            "-H", `Authorization: Bearer ${args.env.SUPABASE_SERVICE_ROLE_KEY}`,
            "-H", "Content-Type: application/json",
            "-H", "Prefer: resolution=merge-duplicates",
            "-d", JSON.stringify({
              id: args.binding.id,
              workspace_id: args.binding.workspace_id,
              agent_id: args.binding.agent_id,
              skill_id: args.binding.skill_id,
              granted_by: args.binding.granted_by,
            }),
          ], { timeout: 20_000 });
        });
        say("  cloud: skill UNBOUND for this arm (rebound on exit)");
      }
      if (args.mode === "watch" && arm === "B") {
        const rows = await rest(args.env,
          `employee_skills?select=id&agent_id=eq.${DEFAULTS.agentId}&skill_id=eq.${DEFAULTS.skillId}`);
        if (!rows?.length) {
          await rest(args.env, "employee_skills", {
            method: "POST",
            body: [{
              id: args.binding.id,
              workspace_id: args.binding.workspace_id,
              agent_id: args.binding.agent_id,
              skill_id: args.binding.skill_id,
              granted_by: args.binding.granted_by,
            }],
          });
        }
        say("  cloud: skill BOUND for this arm");
      }

      for (let i = 0; i < args.n; i++) {
        if (args.mode === "watch") {
          const m = await enqueueMission(args, `${arm}${i + 1}`);
          missions.push(m);
        }
        const r = await runOnce({ args, arm, index: i, workdir });
        results[arm].push(r);
        if (args.mode === "watch") {
          const m = missions[missions.length - 1];
          await terminateMission(args, m.id, `A/B ${arm}${i + 1}: ${r.observable}`).catch(() => {});
        }
      }
    }

    report(args, results);
    return 0;
  } catch (e) {
    console.error(`\n✗ ${e?.stack || e}`);
    return 1;
  } finally {
    cleanup.run();
    say(`\n  evidence kept: ${workdir}`);
  }
}

function report(args, results) {
  const a = fireRate(results.A);
  const b = fireRate(results.B);
  const stamps = [
    args.mode === "direct" ? "INTEGRATION-TESTED (not end-to-end)" : "END-TO-END (claim → disk → agent)",
    args.thinGraph ? "THIN-GRAPH" : null,
    args.allowGraphify ? null : "GRAPHIFY-GATED (skill's own command required approval)",
  ].filter(Boolean);

  say("\n\n══ RESULT ══\n");
  for (const s of stamps) say(`  [${s}]`);
  say("");
  say(`  arm A (no skill)  n=${a.n}  ${a.label}`);
  say(`                    read ${a.read} · no-exploration ${a["no-exploration"]} · aborted ${a.aborted} · failed ${a.failed}`);
  say(`  arm B (skill)     n=${b.n}  ${b.label}`);
  say(`                    read ${b.read} · no-exploration ${b["no-exploration"]} · aborted ${b.aborted} · failed ${b.failed}`);
  say("");
  if (a.rate === null || b.rate === null) {
    say("  NO CLAIM — at least one arm produced no exploration call at all.");
  } else {
    say(`  difference in fire rate: ${Math.round((b.rate - a.rate) * 100)} points `
      + `(${a.explored} + ${b.explored} runs contributed).`);
    say("  This is a fire rate over n runs, not a mean and not an anecdote.");
  }
  say("");
}

/* Importable for tests without launching anything. */
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => process.exit(code));
}
