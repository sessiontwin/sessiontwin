#!/usr/bin/env node
/**
 * Morning — verified agent runs. Your Claude subscription. We check the work.
 *
 * One command before bed, one report in the morning, one bill.
 */
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { createRequire } from "node:module";
import { absolutePathOnly, commandRepoRoots } from "../lib/which.js";

/* SEC-31 (2026-11-13): every command here spawns git, claude, stwin and the
 * like with a cwd inside their repository. A relative PATH entry ('', '.',
 * 'bin') would make a file in that repository the tool that runs — and so
 * would an absolute one inside it (direnv `PATH_add bin`, round 3). Both are
 * dropped before anything else runs; spawned children inherit the result. */
process.env.PATH = absolutePathOnly(process.env.PATH, { outside: commandRepoRoots(process.argv) });
import { fileURLToPath } from "node:url";
import { doctor, doctorAll, checkState, CHECK_SYMBOL, isolationCheck } from "../lib/doctor.js";
import { assertParticipantIsolation } from "stwin/participant-isolate";
import {
  activate,
  recordRun,
  refundRun,
  usage,
  isPaid,
  FREE_RUNS,
  PRICE_LABEL,
  planHasUnlimitedRuns,
} from "../lib/license.js";
import { runMission, morningReport, flushPendingCloud, demoLaunchDisclosure, ledgerArchiveRoot } from "../lib/run.js";
import { findReceipts, receiptsFromLedgers, readLedger, checkReceipt, checkObserved, receiptMarkdown } from "../lib/receipt.js";
import {
  watchLoop,
  installWatchAgent,
  uninstallWatchAgent,
  watchAgentStatus,
  assessWatchTarget,
  listWatchAgents,
  driveManagementTick,
  managementTickLine,
  applyMorningServiceEnv,
  unlinkedRefusal,
  unlinkedRefusalText,
  WATCH_AGENT_PREFIX,
  installSystemdWatchUnit,
  uninstallSystemdWatchUnit,
  systemdUnitStatus,
  systemdLinger,
  systemdPlatformRefusal,
} from "../lib/watch.js";
import { runFleet, morningFleetReport } from "../lib/fleet.js";
import { salesDraftTick, salesDraftTickLine } from "../lib/sales-draft-tick.js";
// `morning fleet status` shells out to `stwin fleet status` and this import was
// never here — the command was advertised in the help and threw
// `ReferenceError: stwin is not defined` on every invocation. The repository's
// own defect class: a correct mechanism, not connected to its caller.
import { stwin } from "../lib/stwin.js";
import { demoRepo, participantScript, morningHome, morningPathForDisplay } from "../lib/paths.js";
import { detectWorkerTools, checkExecutorReady, failoverSlug, watchToolsLine } from "../lib/executor-ready.js";
import { allowCommand, readAllowedCommands, allowedCommandsPath, VERIFIERS } from "../lib/done-when.js";
import {
  saveCloudConfig,
  loadCloudConfig,
  clearCloudConfig,
  isLinked,
  refreshCloudPlan,
  cachedCloudPlan,
  cloudMetaState,
  restoreQuarantinedCredential,
  revokeLocalCredential,
  classifyCloudRefusal,
  linkStatus,
  recordLinkOffice,
} from "../lib/cloud.js";
import { CREDENTIAL_SERVICE, fileSecretPath, tokenTtlMs } from "../lib/credential-store.js";
import { startCompanionServer, isAllowedRedeemBase, pinnedApiBase, companionPlaneProblem } from "../lib/companion.js";
import { missionLinkLine, officeFor, officeToLearn, officeToRecord, settingsPlace } from "../lib/office-link.js";
import { configuredApiBase, normalizeApiBase, planeProblem, planeBaseFor } from "../lib/plane.js";

/** Where the mission can be opened: the office of the plane this machine is linked to (lib/office-link.js). */
function missionLink(missionId) {
  let cfg = null;
  try { cfg = loadCloudConfig(); } catch { /* unlinked or unreadable: the configured plane, if any */ }
  return missionLinkLine(missionId, cfg);
}
import { connectWithDeviceCode, openInBrowser, explicitMachineLabel, machineNoun } from "../lib/device-connect.js";
import { recordReportShown } from "../lib/review-log.js";
import {
  hostedMode,
  hostedRefusal,
  hostedBootstrap,
  hostedToken,
  hostedTokenKind,
  hostedTokenPrefix,
  hostedMachineLabel,
  executorCredentialName,
  applyHostedDefaults,
  holdHostedToken,
  tokenEnvironCheck,
  hostedPlaneCheck,
  HOSTED_TOKEN_ENV,
  HOSTED_EXIT_REFUSED,
} from "../lib/hosted.js";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "web", "index.html");
/** Refresh cached cloud plan when older than this (or missing). */
const PLAN_REFRESH_MS = 24 * 60 * 60 * 1000;
/**
 * The `runMission` phases that stop a run before its participant launches
 * (lib/run.js): nothing ran, so nothing is charged.
 */
const PRE_LAUNCH_PHASES = new Set(["doctor", "done-when", "init", "hooks", "knowledge", "start", "employee"]);

/* HOSTED MODE. `--hosted` anywhere on the command line means MORNING_HOSTED=1,
 * set before any command is dispatched, and the flag itself is taken out of the
 * arguments so it can never be read as a subcommand, a goal word or a value.
 * Without it nothing below changes. */
if (process.argv.slice(2).includes("--hosted")) process.env.MORNING_HOSTED = "1";
applyHostedDefaults(process.env);
/* The plane bearer leaves process.env HERE, before any child is spawned: every
 * child (the agent participant, repo test commands, `claude -p`, git) inherits
 * process.env, and an agent holding this worker's /report bearer could report
 * on its own mission. lib/hosted.js holds it in memory from now on. */
holdHostedToken(process.env);
const [, , cmd, ...argv] = process.argv.filter((a, i) => i < 2 || a !== "--hosted");

/**
 * If linked and plan cache missing/stale (>24h), refresh once. An unreachable
 * plane is a line in the log and the cached plan, never a crash: cloudPost
 * rethrows transport errors, and `usage`, `watch` and `run` all call this
 * (audit F258) — `connect` and `link` already caught the same refresh.
 *
 * `force` skips the age check. A cache written an hour ago, before the user paid,
 * is "fresh" by the 24h rule and still says free — so `run` refused a customer
 * who had just paid with "upgrade", and `usage` told them "0 left". The two
 * places about to say "free, nothing left" on a linked machine ask the plane
 * once more first. Only those two: forcing it on every run would put the plane
 * on the hot path of every paid run for nothing.
 */
async function maybeRefreshCloudPlan({ force = false } = {}) {
  if (!isLinked()) return;
  const { checkedAt } = cachedCloudPlan();
  const checked = checkedAt ? Date.parse(checkedAt) : NaN;
  if (!force && Number.isFinite(checked) && Date.now() - checked <= PLAN_REFRESH_MS) return;
  let r;
  try {
    r = await refreshCloudPlan();
  } catch (e) {
    console.error(`☁ plan refresh failed: ${e?.message || e} (using cached plan)`);
    return;
  }
  if (!r.ok && !r.skipped) {
    console.error(`☁ plan refresh failed: ${r.error || r.status || "unknown"}`);
  }
}

/**
 * The last mission in `repo`'s ledger, as far as the meter needs it: its id,
 * the phase it reached, and whether anything ran under it.
 *
 * "Ran" is read off the ledger, not off the exit code: a `ParticipantLaunchResult`
 * is written for every launch, a crashed one included (stwin supervise.js,
 * `recordLaunchResult`: an absent record is indistinguishable from a launch
 * that never happened), and an `EffectProposed` or `ParticipantDied` means
 * something acted whatever the launch record says. Any of the three counts.
 *
 * `refused` is true when the mission's LAST `SupervisorDecision` is stwin's
 * `refuse-precondition` (stwin 83046da, D11, spec/decisions/B3.json): every
 * participant was skipped for a named, fixable reason, nothing launched, and
 * stwin left the phase where it was — EXECUTING, not ABANDONED — and exited 12.
 * That is the same "no participant could be handed the mission" that used to
 * end ABANDONED; only the phase it leaves behind changed. A later decision of
 * any other kind (a re-run that went on to launch, an abandon) clears it.
 *
 * Returns null — and so refunds nothing — when the ledger is absent or any line
 * of it does not parse: "we could not tell" is never spent as "nothing ran".
 */
function lastLedgerMission(repo) {
  let text;
  try {
    text = readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8");
  } catch {
    return null;
  }
  let m = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return null;
    }
    const body = ev?.payload || {};
    if (ev?.type === "MissionCreated") {
      m = { id: typeof body.id === "string" && body.id ? body.id : null, phase: "DRAFT", ran: 0, refused: false };
    } else if (!m) {
      continue;
    } else if (["ParticipantLaunchResult", "ParticipantDied", "EffectProposed"].includes(ev?.type)) {
      m.ran += 1;
    } else if (ev?.type === "SupervisorDecision") {
      m.refused = body.action === "refuse-precondition";
    } else if (ev?.type === "MissionPhaseChanged" && typeof body.to === "string") {
      m.phase = body.to;
    }
  }
  return m;
}

function die(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

/**
 * The home fence's refusal (lib/watch.js supervisorHomeRefusal, `fenced: true`)
 * and its ONE real remedy. --repo and --force do not move this fence, so none of
 * the target refusal's advice is printed under it (loop backlog #14).
 */
function fenceRefusalText(error) {
  let realHome = null;
  try {
    realHome = userInfo().homedir || null;
  } catch {
    realHome = null;
  }
  return `\n✗ ${error}\n`
    + `  → run this from your real HOME${realHome ? ` (${realHome})` : ""}, without a temporary MORNING_HOME.\n`;
}

/**
 * The bin's own link gate, in the words `watchOnce` / `watchLoop` use.
 *
 * `morning watch` and `morning watch install` check `isLinked()` BEFORE the
 * loop runs, so a worker launchd restarts after its credential expired never
 * reached `unlinkedRefusal` — it printed "not linked — run: morning connect"
 * on a machine linked a month ago, with no date. An expired, revoked or
 * unreadable credential is now named with its date here too, and (for the
 * foreground worker) written where /health and `morning watch status` read
 * it, exactly as the loop would have. A machine that was never linked keeps
 * the original sentence, which is true for it.
 */
async function refuseUnlinked(repo, { install = false, systemd = false } = {}) {
  const r = unlinkedRefusal();
  if (r.credential && !install && repo) {
    try {
      const { recordWatchFailure } = await import("../lib/companion.js");
      recordWatchFailure(repo, r);
    } catch { /* best effort — the refusal below is still printed */ }
  }
  die(unlinkedRefusalText(r, { install, systemd, platform: process.platform }));
}

/**
 * `morning doctor --hosted`: the rows a hosted host can answer, and only those.
 * The plane credential by prefix, the bootstrap's answer, the executor
 * credential by NAME, then the local executor and isolation rows. Nothing here
 * reads cloud.json, the Keychain or launchd.
 */
async function hostedDoctor(repo) {
  const rows = [];
  const token = hostedToken();
  const kind = hostedTokenKind(token);
  rows.push({
    name: "Plane credential",
    state: kind ? "pass" : "fail",
    detail: !token
      ? `${HOSTED_TOKEN_ENV} is not set`
      : kind
        ? `${HOSTED_TOKEN_ENV} from the environment · ${kind === "stsa" ? "hosted worker token" : "CLI token"} · ${hostedTokenPrefix(token)}…`
        : `${HOSTED_TOKEN_ENV} is set but is neither stsa_… nor stwin_… (value not shown)`,
    fix: kind ? null : `set ${HOSTED_TOKEN_ENV} to a hosted worker token minted in Settings`,
  });
  // Before the bootstrap: it re-records the pinned plane, erasing the evidence.
  rows.push(hostedPlaneCheck());
  const refusal = hostedRefusal();
  if (refusal) {
    rows.push({ name: "Hosted bootstrap", state: "fail", detail: `not attempted — ${refusal.error}` });
  } else {
    let b;
    try {
      b = await hostedBootstrap();
    } catch (e) {
      b = { ok: false, error: e?.message || String(e) };
    }
    rows.push({
      name: "Hosted bootstrap",
      state: b.ok ? (b.from_record ? "warn" : "pass") : "fail",
      detail: b.ok
        ? `workspace ${b.workspace_id} · ${b.api_base}${b.from_record ? ` · from hosted.json; ${b.warning}` : ""}`
        : b.error,
    });
  }
  const execName = executorCredentialName();
  rows.push({
    name: "Executor credential",
    state: execName ? "pass" : "warn",
    required: false,
    detail: execName
      ? `${execName} present (value not read)`
      : "absent — neither ANTHROPIC_API_KEY nor CLAUDE_CODE_OAUTH_TOKEN is set; "
        + "a cli://claude-code mission is refused before it is claimed",
  });
  rows.push(tokenEnvironCheck());
  const local = doctor(repo, { buildGraph: false });
  rows.push(...local.checks.filter((c) => c.name !== "Code graph"));
  for (const c of rows) {
    const state = checkState(c);
    console.log(`${CHECK_SYMBOL[state] || "?"} ${c.name} — ${c.detail}`);
    if (c.fix && state !== "pass") console.log(`  → ${c.fix}`);
  }
  const ok = rows.every((c) => c.required === false || checkState(c) !== "fail");
  process.exit(ok ? 0 : 1);
}

function help() {
  console.log(`
  morning — verified agent runs on YOUR repo, YOUR Claude subscription.

    morning demo              60-second proof (no API key) — run this first
    morning run "<goal>"      init + hooks + supervise until verified or stuck
      --done-when "<cmd>"     what proves the work is done; without it, your
                              repo's own tests are the bar, plus a change to
                              the tree when they already pass
      --force                 overwrite an existing contract.json with --done-when
                              instead of refusing when they disagree
      --executor cli://<tool> which agent CLI runs this (default: the one on
                              this machine, if there is exactly one)
      --employee <agent_id>   bind this Mission Control employee to the run —
                              refused runs (not this workspace's, archived, or
                              unknown) stop the run rather than go unbound
      --repo <path>           default: current directory
      --no-cloud              skip Mission Control sync even if linked
      --draft-pr              after a PASS, push branch morning/<mission> and
                              open a DRAFT PR (gh) with the receipt as its body;
                              off unless named
    morning receipt <mission> what a graded mission was graded against, from
                              the receipt beside its ledger (local mi_… id or
                              Mission Control id); printed only when it
                              recomputes from that ledger. A graded mission
                              with no receipt file is recomputed from its
                              ledger (local mi_… id only)
      --check                 say only whether it recomputes from the ledger
      --json                  the receipt as JSON
      --repo <path>           default: current directory
    morning fleet             parallel streams — governed fleet run
      --streams-file <path>   JSON streams definition (required)
      --streams <path>        alias for --streams-file
      --goal "<text>"         override parent goal
      --done-when "<cmd>"     override parent done_when
      --failover <id>         worker participant (default: script — no credits);
                              claude-code runs live, billed Claude Code workers
      --demo                  force the script worker even if --failover is set
      --concurrency <n>       parallel streams, capped at 2 (default 2)
      --repo <path>
      --no-cloud
    morning fleet status      per-stream fleet status
    morning fleet report      fleet morning rollup
    morning report            local report + flush pending Mission Control sync
    morning watch             claim Company OS Start missions and run them (no morning run)
      --once                  claim at most one mission then exit
      --interval <sec>        poll interval (default 15)
      --repo <path>           default: current directory
      --demo                  scripted participant (no Claude key) — for proof harness
      --no-cloud              run claimed work without further sync (not recommended)
      --stay-awake            keep this Mac from idle-sleeping while on shift
                              (idle sleep only — closing the lid still sleeps it)
    morning watch install     stay on shift without a terminal window (macOS launchd)
      --interval <sec>        poll interval baked into the agent (default 15)
      --repo <path>           the repo this worker watches (one worker per repo)
      --force                 install anyway when the target looks implausible
      --systemd               Linux: a systemd USER unit instead of launchd
                              (install, uninstall and status all take it)
    morning watch uninstall   take the worker off shift; releases any held lease
    morning watch status      is a worker running RIGHT NOW? (asks launchd + the kernel)
                              and WHERE every worker on this machine is pointed
    morning tick              drive ONE workspace advance from this machine
                              (POST action=advance, no mission_id — same contract
                              as sessiontwin machine-heartbeat). last_tick_at is
                              the only witness. Unlinked / no token: BLOCKED-ON-OPS.
      --json                  the measurement, verbatim
    morning sales-draft --once  the Sales employee drafts ONE batch of emails for
                              their leads with their Claude and submits it for them yes
                              in Needs You. Sends nothing — only their approval can.
      --demo                  the scripted drafter: no model, no Claude key
    morning allow "<cmd>"     authorise ONE exact done_when for claimed missions
    morning allow --list      show this machine's verifier vocabulary + allowlist
    morning doctor            check this machine AND the link to Mission Control
    morning --version         this package's version and the stwin it runs on
    morning connect           link this ${machineNoun()} to your company — no token to paste:
                              prints a code, you approve it in the product
                              (signed in as the owner), the credential arrives here
      --no-browser            print the address, do not open a browser
      --no-tty                accepted, no longer needed: with no terminal the
                              code and link are printed to the redirected
                              output anyway, with a warning that they are in it
      --label <name>          the name the approval page shows (default: Mac-XXXX
                              on macOS, Linux-XXXX on Linux, random — never the
                              hostname)
    morning link              classic link with a pasted CLI token — only for a
                              plane that mints one from its Settings page; the
                              hosted SessionTwin plane does not: use morning connect
      --token stwin_…         CLI token that plane's Settings page minted
      --workspace <id>        workspace id
      --api <url>             the plane's functions URL (default: the plane
                              configured by MORNING_API_BASE / MORNING_SUPABASE_REF:
                              ${configuredApiBase() || "none is configured — --api is required"})
      --restore-quarantined   undo a LOCAL revocation: put back the token two
                              refusals moved to quarantine (morning doctor names
                              the slot). Only for a refusal you believe was false
    morning companion         local pair server for Connect Mac (no token paste)
      --repo <path>           working tree to watch after pair (default: cwd)
      --port <n>              default 19234
      --run-as-my-user        grant, on this Mac, the page's "run as my user" tick
      --keep-online           grant, on this Mac, the page's "keep online" tick
      --idle-minutes <n>      close after n idle minutes (default 30, 0 = never)
    morning unlink            remove cloud credentials from this machine
    morning usage             free runs left this month
    morning activate <key>    unlock Pro with a legacy morn_ key (${PRICE_LABEL})
    morning upgrade           open SessionTwin billing (settings) — Pro keys
                              (morn2_…) are redeemed there

  Free: ${FREE_RUNS} verified runs/month · Pro: unlimited · ${PRICE_LABEL}
  Models bill to your Anthropic/Cursor account — we never resell tokens.
  SessionTwin records evidence on the dashboard when you \`morning link\`.
  Company OS Start → this machine: keep \`morning watch\` running in your repo.

  Install:  cd morning && npm install && npm link
  Then:     morning demo
`);
}

function flag(name, def = null) {
  const i = argv.indexOf("--" + name);
  if (i < 0) return def;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith("--")) die(`--${name} needs a value`);
  return v;
}

/**
 * `--repo` when it was given; `process.cwd()` only when it was not — and never
 * both.
 *
 * Every command below used to write `flag("repo", process.cwd())`. That is a
 * plain function call, not a lazy default: JavaScript evaluates every argument
 * before `flag` ever runs, so `process.cwd()` was read EVERY time, even when
 * `--repo <path>` was given explicitly and the current directory was never
 * going to be consulted.
 *
 * `process.cwd()` THROWS — synchronously, uncatchably by anything upstream of
 * here — when the directory a shell sits in has been moved, renamed or
 * deleted out from under it (`git worktree remove`, a mission archived with
 * `rm -rf`, a founder renaming a project folder in Finder with the terminal
 * still open behind it). Measured on this machine: `morning doctor`,
 * `morning watch status` and `morning run "…"`, run from such a directory,
 * all die with
 *   Error: ENOENT: no such file or directory, uv_cwd
 *       at process.wrappedCwd [as cwd] (node:internal/...)
 * — a raw Node-internal stack trace, at exactly the moment (`doctor`) a
 * founder is looking for a sentence the user can act on. `main().catch(die)` prints
 * whatever reaches it verbatim; it does not know this failure is nameable.
 *
 * So the read is named here, once: `--repo` is used untouched when present
 * (no filesystem call at all — a moved cwd cannot break a command that never
 * needed it), and a missing/deleted cwd is reported as itself, not relayed as
 * a crash.
 */
function repoFlag() {
  const explicit = flag("repo");
  if (explicit) return explicit;
  try {
    return process.cwd();
  } catch (e) {
    return die(
      `the current directory no longer exists (${e.code || e.message}) — it was likely moved, `
      + "renamed, or deleted while this shell was still inside it.\n"
      + "  → cd into the repository again, or pass --repo <path>",
    );
  }
}

function humanBytes(n) {
  if (!Number.isFinite(n)) return "unknown";
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  if (n < 1024 * 1024 * 1024) return `${Math.round(n / (1024 * 1024))}MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)}GB`;
}

/**
 * Every `run`/`fleet` flag that consumes the NEXT argv token as its value.
 *
 * `positionalGoal` below must skip both the flag and its value, or the value
 * leaks into the goal text it reconstructs — measured: `morning run "fix it"
 * --executor cli://claude-code` produced the goal `"fix it cli://claude-code"`,
 * because only `--repo`/`--done-when` were ever in the skip list and every
 * later value-taking flag (`--executor`, and `fleet`'s `--goal`/`--failover`/
 * `--concurrency`/`--streams-file`/`--streams`) fell straight through as if it
 * were free text. One list, named once, is how a NEW value flag stops being a
 * silent goal-corruption bug by construction instead of by remembering to add
 * it here. Boolean flags (`--force`, `--no-cloud`, `--demo`) need no entry —
 * they carry no value token to skip past.
 */
const VALUE_FLAGS = [
  "--repo", "--done-when", "--executor", "--goal", "--failover",
  "--concurrency", "--streams-file", "--streams", "--employee",
];

function positionalGoal() {
  const goalParts = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      if (VALUE_FLAGS.includes(argv[i])) i++;
      continue;
    }
    goalParts.push(argv[i]);
  }
  return goalParts.join(" ").trim() || null;
}

async function main() {
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    help();
    process.exit(0);
  }

  /* `--version` is the first thing anyone types after an install, and it used to
   * answer `unknown command: --version`. It prints the bundled stwin's version
   * too, because morning IS a driver for that runtime — an installed copy that
   * cannot say which runtime it carries cannot be diagnosed from a bug report.
   * Both versions are read at run time from the packages actually on disk, so
   * this cannot drift from what is installed. */
  if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    const req = createRequire(import.meta.url);
    const self = req("../package.json");
    let runtime = "not installed";
    try {
      runtime = req("stwin/package.json").version;
    } catch (e) {
      runtime = `unresolvable (${e.code || e.message})`;
    }
    console.log(`morning ${self.version} (stwin ${runtime}, node ${process.versions.node})`);
    process.exit(0);
  }

  if (cmd === "doctor" && hostedMode()) {
    await hostedDoctor(repoFlag());
  }

  if (cmd === "doctor") {
    // Local checks AND the link to the company. A skipped cloud probe prints
    // `–` with its reason; it is never a tick.
    //
    // `repoFlag()`, not a bare `doctorAll()`: `doctorAll(repo = process.cwd(),
    // …)`'s own default is exactly the same eager `process.cwd()` call, and it
    // is the single most measured way to reach it — `doctor` is what a founder
    // runs BECAUSE something is wrong, and "the folder this terminal was in is
    // gone" is one of the somethings.
    const d = await doctorAll(repoFlag());
    for (const c of d.checks) {
      const state = checkState(c);
      console.log(`${CHECK_SYMBOL[state] || "?"} ${c.name} — ${c.detail}`);
      if (c.fix && state !== "pass") console.log(`  → ${c.fix}`);
    }
    process.exit(d.ok ? 0 : 1);
  }

  if (cmd === "usage" || cmd === "plan") {
    await maybeRefreshCloudPlan();
    let u = usage();
    // About to say "0 left" to a linked machine: ask the plane once more
    // first, whatever the cache's age — the user may have paid since it was written.
    if (!u.paid && u.remaining === 0 && isLinked()) {
      await maybeRefreshCloudPlan({ force: true });
      u = usage();
    }
    if (u.paid) console.log("Pro — unlimited verified runs");
    else console.log(`Free — ${u.used}/${u.limit} runs this month (${u.remaining} left)`);
    process.exit(0);
  }

  if (cmd === "activate") {
    const key = argv.find((a) => !a.startsWith("--"));
    if (!key) die("usage: morning activate morn_…");
    const r = activate(key);
    if (!r.ok) die(r.error);
    console.log("Pro activated — unlimited verified runs");
    process.exit(0);
  }

  if (cmd === "upgrade") {
    /* Billing lives in the office of the plane this machine uses — the hosted
     * product's only when the plane is the hosted one (lib/office-link.js). With
     * no office known there is no address to give, and a guess would send them
     * to someone else's sign-in page: refuse by name. */
    let cfg = null;
    try { cfg = loadCloudConfig(); } catch { /* unlinked or unreadable */ }
    const office = officeFor(cfg);
    if (!office) {
      const api = planeBaseFor(cfg);
      /* With no plane either, `morning connect` would refuse too — so the fix
       * named is the plane's, not a command that fails the same way. */
      die(api
        ? `no office is known for the plane ${api} — set MORNING_OFFICE_URL=<office URL>, `
          + "or re-link with: morning connect (it records the office the plane's approval page names)"
        : `no office is known for this machine — MORNING_OFFICE_URL=<office URL> names one; and ${planeProblem(process.env, undefined, "this machine")}`);
    }
    /* K3: an office learned from this download's plane.json, for the plane the
     * link names, is recorded with the link — so it outlives this install. */
    if (cfg) {
      let rec = { ok: false };
      try { rec = recordLinkOffice((meta) => officeToLearn(meta, office.url)); } catch (e) {
        console.error(`(could not record the office with this machine's link: ${e?.message || e})`);
      }
      if (rec.ok) console.log(`Recorded ${rec.office_url} as this machine's office (cloud.json office_url)`);
    }
    console.log(`Open billing: ${office.url}/settings`);
    console.log(`Pro key after checkout (morn2_…): redeem it in Settings → Billing, signed in as the owner`);
    // The local mirror redirects to the hosted product, so it is offered only for it.
    if (office.hosted) console.log(`(local mirror: file://${WEB})`);
    process.exit(0);
  }

  /* WHERE THE TOKEN ACTUALLY WENT, as cloud.json recorded it at link time.
   * Not the mode: a keychain write that fails falls back to the 0600 file, so
   * only the store saveCloudConfig recorded is true (loop backlog #17). */
  function credentialStoreLine() {
    const { meta, path } = cloudMetaState();
    const store = meta?.credential_store ?? null;
    if (store === "keychain") return `macOS login Keychain (service ${CREDENTIAL_SERVICE})`;
    if (store === "file" && meta?.workspace_id) {
      const file = fileSecretPath(meta.workspace_id);
      return `${morningPathForDisplay(file.slice(file.lastIndexOf("/") + 1))} (file, 0600)`;
    }
    return `UNKNOWN — ${path} records credential_store ${JSON.stringify(store)}`;
  }
  function tokenTtlLine() {
    const ttl = tokenTtlMs();
    if (ttl == null) return "disabled (MORNING_TOKEN_TTL_MS=0) — server revoke is authoritative";
    const days = ttl / (24 * 60 * 60 * 1000);
    const span = Number.isInteger(days) ? `${days} day${days === 1 ? "" : "s"}` : `${ttl} ms`;
    return `${span} (re-link after expiry; server revoke is authoritative)`;
  }

  if (cmd === "connect") {
    /* NO TOKEN TO PASTE. The plane hands this Mac a code, the user approves it in
     * the product signed in as the owner, and the credential arrives here once
     * and goes where `morning link` puts it (Keychain on macOS, else
     * ~/.morning/cli.token.<workspace> 0600). lib/device-connect.js has the loop.
     *
     * A terminal is NOT required: scripts, CI and redirected output are real
     * ways to run this (issue #32). Without a terminal the code and the link
     * are printed to that redirected output anyway, with a warning that they
     * now sit in a pipe/file/log for whoever can read it. The credential is
     * still never printed, and still arrives only after the owner approves
     * the code in the office. `--no-tty` is still accepted — it is no longer
     * needed, and no longer changes anything. */
    const requested = flag("api", "");
    let api;
    if (requested) {
      if (!isAllowedRedeemBase(requested)) {
        die(`--api ${requested} is not a SessionTwin plane this worker will pair with`);
      }
      api = requested.replace(/\/$/, "");
    } else {
      // The configured plane, else the plane this Mac is already linked to (a
      // re-connect after a refusal). Never a default: none is refused by name.
      api = pinnedApiBase();
      if (!api) die(`✗ ${planeProblem(process.env, undefined, "morning connect")}`);
    }
    const existing = loadCloudConfig();
    if (existing?.token && existing?.workspace_id) {
      console.log(`This ${machineNoun()} is linked to workspace ${existing.workspace_id} now — approving a new code replaces that link.`);
    }
    const label = flag("label", null);
    const r = await connectWithDeviceCode({
      apiBase: api,
      ...(label !== null ? { machineLabel: explicitMachineLabel(label) } : {}),
      openBrowser: argv.includes("--no-browser") ? () => false : openInBrowser,
      redirectedOutput: !process.stdout.isTTY,
    });
    if (!r.ok) {
      if (r.reason === "network") {
        /* OFFLINE IS NOT A BARE "fetch failed". Name the address this Mac
         * tried and the step that can change the answer. `morning doctor` is
         * named only where it probes this same address: it probes with the
         * stored link's credential and base, and on a Mac with no link it
         * prints "not probed — this machine is not linked". Nothing was stored
         * by a connect that never reached the plane, so a link the user already has
         * is the one the user still has. */
        const linkedBase = String(existing?.api_base || existing?.api || "").replace(/\/$/, "");
        const linked = Boolean(existing?.token && existing?.workspace_id);
        const doctorProbesThis = linked && linkedBase === api;
        const noun = machineNoun();
        die(`\n✗ ${linked ? "No new link" : "Not linked"} — ${r.error}`
          + `\n  → check this ${noun}'s network, VPN or proxy, then run \`morning connect\` again`
          + (doctorProbesThis
            ? `\n  → \`morning doctor\` probes ${r.host} with this ${noun}'s link and says whether it can reach it`
            : "")
          + (linked
            ? `\n  this ${noun}'s link to workspace ${existing.workspace_id} is unchanged`
            : ""));
      }
      die(`\n✗ Not linked — ${r.error}`
        + (r.reason === "expired" ? "\n  → run morning connect again for a new code" : ""));
    }
    console.log("");
    console.log(`✓ Linked to workspace ${r.workspace_id} (credential ${r.token_prefix})`);
    console.log(`  credential store · ${credentialStoreLine()}`);
    console.log("  check the link   · morning doctor");
    console.log("  start work       · morning watch   (or: morning watch install)");
    try {
      const planRes = await refreshCloudPlan();
      if (!planRes.ok) console.error(`☁ plan refresh failed: ${planRes.error || planRes.status || "unknown"} (link kept)`);
    } catch (e) {
      console.error(`☁ plan refresh failed: ${e.message || e} (link kept)`);
    }
    process.exit(0);
  }

  if (cmd === "link") {
    /* UNDO A LOCAL REVOCATION. Two credential-shaped refusals move the token to
     * a quarantine slot (lib/cloud.js revokeLocalCredential); a false 401 used
     * to leave nothing but a full re-connect. This puts the kept token back
     * through the one function that may — restoreQuarantinedCredential, which
     * refuses and changes nothing when there is no slot, or when cloud.json
     * names an account that is not one. It never prints the token: the slot
     * and the workspace are names, the token is a secret. */
    if (argv.includes("--restore-quarantined")) {
      if (argv.includes("--token") || argv.includes("--workspace")) {
        die("--restore-quarantined puts back the token this machine already had; it takes no --token or --workspace");
      }
      const before = cloudMetaState();
      const slot = before.meta?.revoked_token_account ?? null;
      const r = restoreQuarantinedCredential(process.env);
      if (!r.ok) {
        die(`✗ Nothing restored — ${r.error}`
          + (before.meta?.quarantine_failed
            ? "\n  the refused token could not be kept when it was revoked (quarantine_failed), so there is nothing to put back"
            : "")
          // A machine that is not revoked needs no way back; one that is gets the re-link.
          + (before.meta?.revoked_at
            ? "\n  → morning connect  (approve the code it prints; or: morning link --token stwin_… --workspace <id>)"
            : ""));
      }
      // Linked again is a measurement, not an assumption: the restored token
      // keeps the expiry it had, which may already have passed.
      const now = linkStatus();
      console.log(now.ok
        ? "✓ Restored the quarantined credential — this machine is linked again"
        : "✗ Restored the quarantined token, but it is still not a usable credential");
      console.log(`  workspace ${r.workspace_id}`);
      console.log(`  restored from quarantine slot ${slot}`);
      console.log(`  credential store · ${credentialStoreLine()}`);
      if (!now.ok) {
        die(`  unusable (${now.reason}): ${now.error}\n  → morning connect`);
      }
      console.log("  this undid a LOCAL revocation only: if the cloud refuses this token twice more, it is revoked again");
      console.log("  check the link   · morning doctor");
      process.exit(0);
    }
    const token = flag("token");
    const workspace = flag("workspace");
    if (!token || !workspace) {
      const existing = loadCloudConfig();
      if (existing?.token && existing?.workspace_id) {
        console.log(`Already linked · workspace ${existing.workspace_id}`);
        console.log(`Token prefix  · ${String(existing.token).slice(0, 12)}…`);
        console.log(`API           · ${planeBaseFor(existing) || "none recorded or configured"}`);
        console.log(`\nRe-link: morning link --token stwin_… --workspace <id>`);
        console.log(`Create a token: ${settingsPlace(existing)} → CLI`);
        process.exit(0);
      }
      die(`usage: morning link --token stwin_… --workspace <id>\n  No token? morning connect links this ${machineNoun()} with a code you approve instead.`);
    }
    if (!String(token).startsWith("stwin_")) die("token must start with stwin_");
    // Where the link would be written is checked first: a refused MORNING_HOME
    // is the more basic problem, and it throws (named) here, before anything else.
    morningHome();
    /* WHERE THE LINK POINTS: --api, else the configured plane. There is no
     * default (2026-10-24): with neither, nothing is written and the fix is named. */
    const requestedApi = flag("api", "");
    const api = requestedApi ? normalizeApiBase(requestedApi) : configuredApiBase();
    if (requestedApi && !api) die(`--api ${requestedApi} is not a plane address (https, or http on this machine)`);
    if (!api) die(`✗ Not linked — ${planeProblem(process.env, undefined, "morning link")}`);
    // The office their configuration names for this plane is recorded with the
    // link, so a watch launchd starts without their shell still knows it.
    const office_url = officeToRecord({ api, office: officeFor({ api_base: api })?.url, previous: cloudMetaState().meta });
    saveCloudConfig({ token, workspace_id: workspace, api_base: api, ...(office_url ? { office_url } : {}) });
    /* ASK THE PLANE BEFORE SAYING LINKED. This printed "✓ Linked … overnight
     * runs will appear on the dashboard" before any request, and a 401 only
     * added "(link kept)" on stderr with exit 0 — a mistyped token was told it
     * was linked. "✓ Linked" is now printed only on an accepted answer. The
     * store line is read before the refresh, so it names where saveCloudConfig
     * put the token. */
    const storeLine = credentialStoreLine();
    let planRes;
    try {
      planRes = await refreshCloudPlan();
    } catch (e) {
      // fetch throws on a refused connection / DNS failure; a timeout comes back as a result.
      const cause = e?.cause?.code || e?.cause?.message;
      planRes = { ok: false, reason: "transport", error: `${e?.message || e}${cause ? ` (${cause})` : ""}` };
    }
    if (planRes.ok) {
      console.log("✓ Linked to SessionTwin Mission Control");
      console.log(`  workspace ${workspace}`);
      console.log(`  credential store · ${storeLine}`);
      console.log(`  local token TTL  · ${tokenTtlLine()}`);
      console.log(`  overnight runs will appear on the dashboard`);
      // Same list `cloudProActive()` checks — a plan word that lifts the
      // run cap must never be labelled "Free" here just because this line
      // was still comparing against the single string "pro".
      const label = planHasUnlimitedRuns(planRes.plan) ? "Pro" : "Free";
      console.log(`  plan ${label}`);
      process.exit(0);
    }
    const why = planRes.error || (planRes.status ? `HTTP ${planRes.status}` : "no reason given");
    // The worker's own reading of "this is about the credential" — one function, so
    // `link` and the poll loop never disagree (rate limits and the plane's failed
    // token lookup are carved out there, not here).
    const refused = planRes.reason === "auth_unconfirmed" || planRes.reason === "revoked_token"
      || classifyCloudRefusal(planRes.status, planRes.error).credentialShaped;
    if (refused) {
      /* NOT LINKED, AND NOTHING DESTROYED. The plane refused this token, so the
       * machine must not stay linked to it (`morning link` would say "Already
       * linked" and the worker would poll with it). revokeLocalCredential, not
       * clearCloudConfig: clearing removes every cli.token.* — a quarantine slot
       * from an earlier false 401 included — while revoke moves only THIS token
       * to its own slot and marks cloud.json revoked, so `isLinked` is false and
       * `--restore-quarantined` can undo it if the plane was wrong. A second
       * refusal (revoked_token) was already revoked inside cloudPost. */
      if (planRes.reason !== "revoked_token") revokeLocalCredential(`link refused: ${why}`);
      const after = cloudMetaState().meta || {};
      console.error(`✗ the plane refused this token: ${why}`);
      console.error(`  workspace ${workspace} · ${api}`);
      console.error(after.revoked_token_account
        ? `  not linked — the refused token is set aside in quarantine slot ${after.revoked_token_account}, not used as this Mac's credential`
        : "  not linked — the refused token is not this Mac's credential");
      console.error("  → check the token and the workspace id, then: morning link --token stwin_… --workspace <id>");
      console.error("    or link with a code instead: morning connect");
      if (after.revoked_token_account) {
        console.error("    if the plane was wrong about this token: morning link --restore-quarantined");
      }
      process.exit(1);
    }
    // Not a word about the credential: the link is kept, and it is not called linked.
    const transport = planRes.reason === "transport" || planRes.reason === "timeout";
    console.log(transport
      ? "saved, not yet confirmed (plane unreachable)"
      : `saved, not yet confirmed (the plane answered ${planRes.status ? `${planRes.status}: ` : ""}${planRes.error || planRes.reason || "no reason given"})`);
    console.log(`  workspace ${workspace}`);
    console.log(`  credential store · ${storeLine}`);
    console.log(`  local token TTL  · ${tokenTtlLine()}`);
    if (transport) console.log(`  no answer from ${api}: ${why}`);
    console.log("  overnight runs reach the dashboard only once the plane accepts this token — check: morning doctor");
    process.exit(0);
  }

  if (cmd === "unlink") {
    const cleared = clearCloudConfig();
    if (!cleared.ok) {
      console.error("✗ Some cloud credentials could not be removed from this machine:");
      for (const what of cleared.failed) console.error(`  ${what}`);
      process.exit(1);
    }
    console.log("✓ Cloud credentials cleared from this machine");
    process.exit(0);
  }

  if (cmd === "companion") {
    const repo = repoFlag();
    const port = Number(flag("port", "19234")) || 19234;
    if (!pinnedApiBase()) die(`✗ ${companionPlaneProblem()}`);
    /* SEC-05: posture is decided here, by whoever started this process on
     * this Mac — never by a request. Flags only: an exported variable in a
     * shell is not a decision. */
    const grant = {
      runAsMyUser: argv.includes("--run-as-my-user"),
      keepOnline: argv.includes("--keep-online"),
    };
    const idleRaw = flag("idle-minutes", "30");
    const idleMinutes = Number(idleRaw);
    if (!Number.isFinite(idleMinutes) || idleMinutes < 0) die(`✗ --idle-minutes ${JSON.stringify(idleRaw)} is not a number of minutes (0 = never close)`);
    await startCompanionServer({
      repo,
      port,
      grant,
      idleMs: idleMinutes * 60_000,
      onIdle: () => process.exit(0),
    });
    await new Promise(() => {});
  }

  if (cmd === "fleet") {
    /* THE TERMINAL FLEET PATH GETS THE SAME ENV THE CLAIMED ONE ALREADY HAD.
     *
     * `watchLoop` (lib/watch.js) calls this before it runs a claimed fleet, so
     * a claimed run sees the operator's `~/.morning/sessiontwin-service.env`.
     * `morning fleet --streams-file` never did: `runFleet` →
     * `participantCanReadRepo` read a bare `process.env`, auto-detected the
     * provisioned isolated user, and refused a run the same machine performs
     * happily under `morning watch`. Same machine, same repo, two answers.
     *
     * This does not widen anything: `applyMorningServiceEnv` fills only keys
     * that are unset or empty and never overwrites, so an operator's explicit
     * environment still wins over their file. */
    applyMorningServiceEnv();
    const sub = argv[0];
    const repo = repoFlag();
    if (sub === "report") {
      const r = await morningFleetReport(repo);
      process.exit(r.exit ?? (r.ok ? 0 : 1));
    }
    if (sub === "status") {
      const r = stwin(["fleet", "status"], { repo, inherit: true });
      process.exit(r.status ?? (r.ok ? 0 : 1));
    }
    const streamsFile = flag("streams-file") || flag("streams");
    if (!streamsFile) {
      die('usage: morning fleet --streams-file <path> [--goal "…"] [--done-when "…"] [--failover claude-code] [--concurrency 2]');
    }
    const goal = flag("goal") || positionalGoal();
    const doneWhen = flag("done-when");
    const noCloud = argv.includes("--no-cloud");
    const demo = argv.includes("--demo");
    /* Script unless live workers are asked for by name — the same default as
     * `runFleet` and stwin's `fleet run`, and what the README promises the
     * no-credits path is. This used to default to `claude-code`, so leaving
     * the flag out started a billed two-stream fleet. `--demo` wins over an
     * explicit `--failover` here because `runFleet` forces script under it;
     * the header below must name the worker that actually runs. */
    const failover = demo ? "script" : flag("failover", "script");
    const concurrency = Number(flag("concurrency", "2")) || 2;
    console.log(`\n◆ Morning fleet — ${streamsFile}`);
    console.log(`  failover ${failover} · concurrency ${Math.min(concurrency, 2)}\n`);
    const out = await runFleet({
      repo,
      streamsFile,
      goal,
      doneWhen,
      cloud: !noCloud,
      failover,
      concurrency,
      demo,
    });
    console.log("\n── fleet report ──\n");
    if (out.report) console.log(out.report);
    if (!out.ok) {
      console.error(`\n✗ stopped at ${out.phase}`);
      if (out.error) console.error(out.error);
      process.exit(out.exit || 1);
    }
    if (out.mission_id) {
      console.log(`\n${missionLink(out.mission_id)}\n`);
    }
    process.exit(0);
  }

  if (cmd === "receipt") {
    // The first word that is neither a flag nor `--repo`'s value.
    const which = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--repo") || null;
    if (!which) die("usage: morning receipt <mission> [--check] [--json] [--repo <path>]");
    const repo = repoFlag();
    const root = ledgerArchiveRoot(repo);
    const { matches: written, known } = findReceipts(repo, which, root);
    // No receipt file, but a graded ledger for this local id: recomputed now.
    const fromLedger = written.length ? [] : receiptsFromLedgers(repo, which, root).matches;
    const matches = written.length ? written : fromLedger;
    if (!matches.length) {
      die(`no receipt for ${which} in ${repo}`
        + (known.length ? `\n  receipts here: ${[...new Set(known)].join(", ")}` : "\n  no mission in this repository has a receipt yet — one is written when a mission is graded")
        + "\n  a mission with no receipt file is found by its local mi_… id when its graded ledger is still here");
    }
    const missions = new Set(matches.map((m) => m.receipt.mission?.local_id));
    if (missions.size > 1) die(`${which} matches more than one mission (${[...missions].join(", ")}) — give more of the id`);
    const { dir, receipt } = matches[0];
    const id = receipt.mission?.local_id ?? which;
    /* A receipt file is printed only after it recomputes from its ledger —
     * with or without --check. receipt.json is a file anyone on this machine
     * can write, and printing it unchecked printed a forged PASS as a PASS. */
    const ledger = readLedger(dir);
    const c = ledger ? checkReceipt(receipt, ledger) : { ok: false, differences: ["(no ledger beside this receipt)"] };
    /* The four observed fields recompute by construction — checkReceipt
     * rebuilds WITH them — so a forged head commit agreed with the ledger.
     * The two this machine can witness are held to git and to the verdict. */
    const o = checkObserved(receipt, repo);
    if (o.differences.length) {
      c.ok = false;
      c.differences = [...c.differences, ...o.differences];
    }
    if (!c.ok) {
      die(`✗ UNVERIFIED: the receipt for ${id} does NOT recompute from its ledger (${dir}), so it is not printed — `
        + "its verdict would be the file's word, not the ledger's"
        + (c.chain_recomputes === false ? "\n  the ledger's hash chain does not recompute" : "")
        + (c.differences.length ? `\n  differs at: ${c.differences.join(", ")}` : ""));
    }
    if (fromLedger.length) {
      console.error(`  no receipt file was written for ${id}; this one is recomputed now from its ledger (${dir}). `
        + "Mission Control id, head commit and stwin version are absent: the ledger does not record them.");
    }
    const localId = receipt.mission?.local_id || "";
    if (written.length && localId !== which && !localId.startsWith(which)) {
      console.error(`  found by its Mission Control id ${which}, which this receipt file states and the ledger does not record — nothing on this machine confirms it`);
    }
    if (o.unchecked.length) {
      console.error(`  not checked, the receipt file's own statement: ${o.unchecked.join("; ")}`);
    }
    if (argv.includes("--check")) {
      console.log(`✓ the receipt for ${id} recomputes from its ledger (${dir}), and the hash chain recomputes`
        + (o.checked.length ? `\n✓ ${o.checked.join("; ")}` : ""));
      process.exit(0);
    }
    console.log(argv.includes("--json") ? JSON.stringify(receipt, null, 2) : receiptMarkdown(receipt));
    process.exit(0);
  }

  if (cmd === "report") {
    const repo = repoFlag();
    const r = await morningReport(repo);
    /* The sample nobody had. "Median review time" is a checklist line that was
     * ABSENT — not uncomputed, but with no sample of any kind to compute from.
     * This is the START of one: local, 0600, never in a cloud payload, and
     * best-effort so a logging failure can never take down the report it logs.
     * It does NOT produce a duration; see `lib/review-log.js`. */
    recordReportShown(repo);
    if (r.cloud && !r.cloud.skipped) {
      if (r.cloud.ok) {
        console.log(`☁ Mission Control ← ${r.cloud.status}${r.cloud.already_closed ? " (already closed)" : ""}`);
      } else {
        console.error(`☁ pending sync failed (${r.cloud.phase}): ${r.cloud.error}`);
      }
    }
    process.exit(r.exit ?? (r.ok ? 0 : 1));
  }

  /**
   * One workspace advance, attempted from this machine, reported as what it was.
   *
   * Same POST as sessiontwin/scripts/machine-heartbeat.mjs: workspace
   * action=advance, no mission_id. The company's last_tick_at is the only
   * witness that a tick happened. Unlinked / no token is BLOCKED-ON-OPS —
   * never "the company is ticking".
   */
  if (cmd === "tick") {
    const r = await driveManagementTick({ force: true });
    if (argv.includes("--json")) {
      console.log(JSON.stringify(r, null, 2));
      process.exit(r.state === "driven" ? 0 : 1);
    }
    console.log(managementTickLine(r) || `  ⟳ management tick: ${r.state}${r.error ? ` — ${r.error}` : ""}`);
    if (r.state === "not_linked") {
      console.log("  → F0: morning connect (approve the code as the owner; classic plane: morning link --token stwin_… --workspace <id>)");
      console.log("  → F0: operator-only: mint stsa_… with sessiontwin/supabase/scripts/cutover-morning.mjs (scopes workspace:read + mission:enqueue) and set SESSIONTWIN_SERVICE_TOKEN");
    } else if (r.state === "refused" || r.state === "skipped_refusal_confirmed") {
      console.log("  → the server refused this principal; that is not a tick. Do not run npm run tick as a substitute without recording BLOCKED-ON-OPS.");
    }
    process.exit(r.state === "driven" ? 0 : 1);
  }

  /* ONE DRAFTING TICK FOR THE SALES EMPLOYEE (lib/sales-draft-tick.js).
   * The plane names the leads, their Claude (or, under --demo, the scripted
   * drafter) writes the drafts, the plane raises one card in Needs You. Nothing
   * here sends an email. Exit 0: submitted, or nothing to draft. Exit 1: the
   * plane refused (its own sentence is printed), or nothing could be drafted. */
  if (cmd === "sales-draft") {
    if (!argv.includes("--once")) die("usage: morning sales-draft --once [--demo] [--hosted]");
    const demo = argv.includes("--demo");
    if (hostedMode()) {
      const refusal = hostedRefusal();
      if (refusal) die(`✗ ${refusal.error}`, refusal.exit);
      const boot = await hostedBootstrap();
      if (!boot.ok) die(`✗ ${boot.error}`, boot.exit || 1);
      if (!demo && !executorCredentialName()) {
        die("✗ a hosted worker drafts with its own Claude, and neither ANTHROPIC_API_KEY nor CLAUDE_CODE_OAUTH_TOKEN "
          + "is set — nothing was drafted.\n  → set one, or run with --demo for the scripted drafter");
      }
    } else if (!isLinked()) {
      await refuseUnlinked(null);
    }
    const r = await salesDraftTick({ idle: true, demo, ignoreCooldown: true });
    const line = salesDraftTickLine(r);
    if (r.submitted) {
      console.log(line.trim());
      for (const d of r.submitted.dropped) console.log(`  left out: lead ${d.lead_id} — ${d.reason}`);
      for (const d of r.submitted.plane_refused) console.log(`  refused by the plane's check: lead ${d.lead_id} — ${d.reason}`);
      process.exit(0);
    }
    if (r.refused) die(`✗ the plane refused ${r.refused.action} (HTTP ${r.refused.status}): ${r.refused.reason}`);
    if (r.error) die(`✗ ${r.error}`);
    if (r.declined) die(`✗ ${line.trim()}`);
    if (!r.ran) die(`✗ sales drafting did not run: ${r.why}`);
    /* The plane's own sentence (e.g. "The founder has not written their offer
     * yet."), with its reason code — never a sentence this worker made up. */
    console.log(`✉ nothing drafted: ${r.why}${r.reason ? ` [${r.reason}]` : ""}`);
    console.log("  nothing was submitted and nothing was sent");
    process.exit(0);
  }

  if (cmd === "watch") {
    const repo = repoFlag();

    /* THE WORKER THAT OUTLIVES THE TERMINAL.
     *
     * `morning watch` with no subcommand is unchanged — it runs in the
     * foreground until Ctrl+C, which is what the proof harness and every
     * existing test drive. `install` is what makes the same loop survive a
     * closed lid, and `status` is the only honest answer to "is it running?" —
     * it asks launchd for a pid and the kernel whether that pid exists. */
    const sub = argv[0] && !argv[0].startsWith("--") ? argv[0] : null;
    // F264: an unknown word is refused, never read as "start the foreground
    // worker here" — `watch uninstal` put a worker ON shift in cwd.
    if (sub && sub !== "install" && sub !== "uninstall" && sub !== "status") {
      die(`unknown watch subcommand "${sub}" — morning watch [install|uninstall|status] [--repo <path>]`);
    }
    if (sub === "install" && hostedMode()) {
      die("✗ morning watch install --hosted is refused: a hosted worker is supervised by its host "
        + "(a container restart policy, a process manager), not by launchd or systemd. Nothing was installed.\n"
        + "  → run `morning watch --hosted --repo <path>` under the host's own supervisor.", HOSTED_EXIT_REFUSED);
    }
    if (sub === "install" || sub === "uninstall" || sub === "status") {
      const systemd = argv.includes("--systemd");
      if (systemd) {
        // Refused BEFORE anything else is asked — linkage, target, a write.
        const refusal = systemdPlatformRefusal(process.platform);
        if (refusal) die(`morning watch ${sub} --systemd: ${refusal}`);
      } else if (process.platform !== "darwin") {
        die(`morning watch ${sub} needs macOS launchd — this machine is ${process.platform}.\n`
          + (process.platform === "linux"
            ? `  → on Linux with systemd: morning watch ${sub} --systemd\n`
            : "")
          + "  → or keep `morning watch` running under your own supervisor (systemd, tmux, a container)");
      }

      /* The posture the installing operator actually uses, carried into the
       * supervised worker — launchd or systemd alike (see the long note at the
       * launchd install below for why each key is here and why each is
       * forwarded ONLY when the installing shell has it). */
      const installEnv = {
        ...(process.env.MORNING_CREDENTIAL_STORE
          ? { MORNING_CREDENTIAL_STORE: process.env.MORNING_CREDENTIAL_STORE }
          : {}),
        ...(process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT
          ? { STWIN_ALLOW_SAME_UID_PARTICIPANT: process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT }
          : {}),
        ...(process.env.STWIN_PARTICIPANT_SAME_UID
          ? { STWIN_PARTICIPANT_SAME_UID: process.env.STWIN_PARTICIPANT_SAME_UID }
          : {}),
        /* MORNING_HOME too, resolved by the one resolver (lib/paths.js), so a
         * relative or in-repo value is refused here and never written into a
         * plist the worker would refuse at boot. Without it, an install run
         * under MORNING_HOME checks the link THERE and then puts on shift a
         * worker that reads $HOME/.morning — a different link, or none. */
        ...(process.env.MORNING_HOME ? { MORNING_HOME: morningHome() } : {}),
      };

      if (systemd) {
        if (sub === "status") {
          const s = systemdUnitStatus({ repo });
          const linger = systemdLinger();
          console.log(`\n◆ Morning worker (systemd) — ${repo}\n`);
          console.log(`  unit       ${s.unit}`);
          console.log(`  installed  ${s.installed ? `yes · ${s.unit_path}` : "no"}`);
          console.log(`  enabled    ${s.enabled ? "yes" : "no"} · ${s.evidence}`);
          console.log(`  running    ${s.running ? `YES · pid ${s.pid} (verified alive)` : "NO — nobody is on shift"}`);
          console.log(`  linger     ${linger === true ? "yes — survives logout and starts at boot" : linger === false ? "NO — this worker stops when you log out and does not start at boot (sudo loginctl enable-linger $USER)" : "UNKNOWN — loginctl did not answer"}`);
          console.log(`  log        ${s.log}${s.log_exists ? "" : " (not written yet)"}`);
          console.log(`  last cycle ${s.last_cycle_at || "never"}${s.last_cycle_phase ? ` · ${s.last_cycle_phase}` : ""}`);
          console.log(`  last claim ${s.last_claim_at ? `${s.last_claim_mission} at ${s.last_claim_at}${s.claim_open ? " · STILL HELD" : ""}` : "never"}\n`);
          process.exit(s.running ? 0 : 1);
        }
        if (sub === "install") {
          /* installEnv carries MORNING_HOME (when set, and only then) into the
           * unit — it is on the reviewed SYSTEMD_FORWARDABLE_ENV list, so the
           * worker put on shift reads the same link this shell just checked. */
          if (!isLinked()) await refuseUnlinked(repo, { install: true, systemd: true });
          const intervalSec = Number(flag("interval", "15"));
          const namedRepo = argv.includes("--repo");
          const t = assessWatchTarget(repo);
          console.log(`\n◆ Putting a worker on shift (systemd user unit)\n`);
          console.log(`  repo       ${t.repo}${namedRepo ? "" : "   ← from the current directory (you did not pass --repo)"}`);
          console.log(`  announces  repo "${t.identity}" to Mission Control · ${t.identity_source}`);
          for (const f of t.findings) {
            console.log(`\n  ${f.state === "fail" ? "✗" : "⚠"} ${f.detail}`);
            if (f.fix) console.log(`     → ${f.fix}`);
          }
          const r = installSystemdWatchUnit({
            repo,
            target: t,
            enforceTarget: true,
            namedRepo,
            force: argv.includes("--force"),
            intervalSec: Number.isFinite(intervalSec) && intervalSec > 0 ? Math.round(intervalSec) : 15,
            env: installEnv,
          });
          if (r.action === "refused" && r.fenced) die(fenceRefusalText(r.error));
          if (r.action === "refused") {
            die(`\n✗ ${r.error}\n  Nothing was installed.\n`
              + `  → name the repository: morning watch install --systemd --repo <path>   (or --force once you have read the findings)\n`);
          }
          if (!r.ok) die(`\n✗ ${r.error || "install failed"}\n`);
          console.log(`\n${r.changed ? "✓" : "·"} worker ${r.action} — ${r.detail}`);
          console.log(`  unit ${r.unit_path}`);
          console.log(`  log  ${r.log}`);
          if (r.linger === false) {
            console.log(`\n  ⚠ lingering is OFF for this user — the worker stops when you log out and does not start at boot.`);
            console.log(`    → sudo loginctl enable-linger $USER   (morning never runs this for you)`);
          } else if (r.linger === null) {
            console.log(`\n  ⚠ whether this worker survives logout is UNKNOWN — loginctl did not answer`);
          }
          console.log(`\n  is it running?  morning watch status --systemd`);
          console.log(`  what is it doing?  tail -f ${r.log}\n`);
          process.exit(0);
        }
        const r = await uninstallSystemdWatchUnit({ repo });
        if (!r.ok) die(`\n✗ ${r.error || "uninstall failed"}${r.still_running ? ` — pid ${r.still_running} is still running` : ""}\n`);
        console.log(`\n${r.changed ? "✓" : "·"} worker ${r.action} — ${r.detail}`);
        if (r.released?.released) {
          console.log(`  ☁ released held mission ${r.released.mission_id} back to the queue`);
        } else if (r.released && !r.released.released) {
          console.error(`  ☁ could not release held mission ${r.released.mission_id}: ${r.released.error || "unknown"}`);
        }
        console.log(`  log kept: ${r.log}\n`);
        process.exit(0);
      }

      if (sub === "status") {
        const s = watchAgentStatus({ repo });
        const t = assessWatchTarget(repo);
        console.log(`\n◆ Morning worker — ${repo}\n`);
        console.log(`  agent      ${s.label}`);
        console.log(`  installed  ${s.installed ? `yes · ${s.plist}` : "no"}`);
        console.log(`  loaded     ${s.loaded ? "yes" : "no"} · ${s.evidence}`);
        console.log(`  running    ${s.running ? `YES · pid ${s.pid} (verified alive)` : "NO — nobody is on shift"}`);
        console.log(`  announces  repo "${t.identity}" to Mission Control · ${t.identity_source}`);
        console.log(`  log        ${s.log}${s.log_exists ? ` · ${humanBytes(s.log_bytes)} (${humanBytes(s.log_total_bytes)} with rotations)` : " (not written yet)"}`);
        console.log(`  last cycle ${s.last_cycle_at || "never"}${s.last_cycle_phase ? ` · ${s.last_cycle_phase}` : ""}`);
        if (s.slept_ms) console.log(`  suspended  ${Math.round(s.slept_ms / 60_000)}m across the last sleep/wake`);
        console.log(`  last claim ${s.last_claim_at ? `${s.last_claim_mission} at ${s.last_claim_at}${s.claim_open ? " · STILL HELD" : ""}` : "never"}`);

        /* WHERE IS MY WORKER POINTED. On 2026-08-11 the answer to that took
         * PlistBuddy: `status` answered only for the repo you were standing in,
         * and the worker that existed was pointed somewhere else entirely. Every
         * worker on this machine now answers here, with the `--repo` read out of
         * the plist launchd is actually running. */
        const all = listWatchAgents({ probe: true, probeGit: true });
        console.log(`\n  workers installed on this machine — ${all.length}\n`);
        if (!all.length) console.log(`    (none)`);
        for (const a of all) {
          const mine = a.label === s.label ? "▸" : " ";
          console.log(`  ${mine} ${a.label.replace(`${WATCH_AGENT_PREFIX}.`, "")}`);
          console.log(`      repo      ${a.repo || "UNKNOWN — no --repo in the plist"}`
            + (a.repo && !a.repo_exists ? "   ← THAT DIRECTORY NO LONGER EXISTS" : ""));
          if (a.target) {
            console.log(`      announces "${a.target.identity}" · ${a.target.identity_source}`);
            for (const f of a.target.findings) {
              console.log(`      ${f.state === "fail" ? "✗" : "⚠"} ${f.detail}`);
            }
          }
          console.log(`      running   ${a.running ? `YES · pid ${a.pid}` : "NO"} · ${a.evidence}`);
          console.log(`      log       ${a.log} · ${humanBytes(a.log_total_bytes)}`);
          console.log(`      plist     ${a.plist}`);
        }
        /* WRONG WORKER honesty: a live agent pointed at stwin (or anywhere else)
         * is not "this repo on shift". Status used to list the other workers and
         * still exit 1, without naming the mismatch. */
        const runningElsewhere = all.filter((a) => a.label !== s.label && a.running);
        if (!s.running && runningElsewhere.length) {
          console.log(`  ⚠ WRONG WORKER — nobody is on shift for THIS repo, but ${runningElsewhere.length} other worker(s) ARE running:`);
          for (const a of runningElsewhere) {
            console.log(`      → ${a.repo || a.label} (pid ${a.pid})`);
          }
          console.log(`  A running worker elsewhere (e.g. stwin) is not a company watch for this repo.`);
          console.log(`  → morning watch install --repo ${JSON.stringify(repo)}`);
          console.log(`  (other workers stay installed unless you uninstall them deliberately)\n`);
        } else {
          console.log("");
        }
        process.exit(s.running ? 0 : 1);
      }

      if (sub === "install") {
        if (!isLinked()) await refuseUnlinked(repo, { install: true });
        const intervalSec = Number(flag("interval", "15"));
        const namedRepo = argv.includes("--repo");
        const force = argv.includes("--force");

        /* THE TARGET, PRINTED BEFORE ANYTHING IS WRITTEN.
         *
         * 2026-08-11: `morning watch install` took the current working directory
         * as its default, the founder happened to be standing in a throwaway
         * Claude Code worktree, and the install printed that path and asked
         * nothing. A worker went on shift against a scratch tree and looked
         * perfectly successful doing it. What follows is the block that makes
         * that impossible to read as success. */
        const t = assessWatchTarget(repo);
        console.log(`\n◆ Putting a worker on shift\n`);
        console.log(`  repo       ${t.repo}${namedRepo ? "" : "   ← from the current directory (you did not pass --repo)"}`);
        if (t.real_path !== t.repo) console.log(`  really     ${t.real_path}`);
        if (t.toplevel) console.log(`  git root   ${t.toplevel}`);
        console.log(`  announces  repo "${t.identity}" to Mission Control · ${t.identity_source}`);
        for (const f of t.findings) {
          console.log(`\n  ${f.state === "fail" ? "✗" : "⚠"} ${f.detail}`);
          if (f.fix) console.log(`     → ${f.fix}`);
        }

        const r = installWatchAgent({
          repo,
          target: t,
          enforceTarget: true,
          namedRepo,
          force,
          intervalSec: Number.isFinite(intervalSec) && intervalSec > 0 ? Math.round(intervalSec) : 15,
          // The store this operator is actually using, carried into the agent —
          // a worker that starts before login cannot open a locked Keychain.
          //
          // 2026-08-21 · the isolation posture is carried too, for the same
          // reason as the credential store: the agent must run in the
          // configuration the operator actually uses, not a stricter one that
          // does not work. Same-uid is today the ONLY configuration in which a
          // participant can do governed work (an isolated `stwin-agent` launch
          // cannot append to the ledger — its HMAC key sits in the operator's
          // 0700 home; BACKLOG.md § needs-operator carries the full measure).
          // Installing WITHOUT these while the operator's shell has them meant
          // the launchd worker claimed real missions and ABANDONED every one:
          // isolation auto-detect found `stwin-agent`, the participant launched,
          // hit EACCES on the key, and two futile launches later the mission was
          // dead — at 3am, with nobody watching. The install must not silently
          // change the posture that the operator has already accepted.
          // Forwarded ONLY when set in the installing shell — a machine that
          // never opted into same-uid does not have it minted here.
          // The same keys as the systemd install above (installEnv) — and
          // MORNING_HOME with them, or the agent reads a different link.
          env: installEnv,
        });
        if (r.action === "refused" && r.fenced) die(fenceRefusalText(r.error));
        if (r.action === "refused") {
          die(`\n✗ ${r.error}\n`
            + `  Nothing was installed. A worker here would claim real company missions and execute them\n`
            + `  in this directory.\n\n`
            + (t.verdict === "refuse"
              ? `  → name a repository the worker can actually work in:\n`
                + `      morning watch install --repo <path>\n`
              : `  → say it deliberately and it will be accepted as typed:\n`
                + `      morning watch install --repo ${JSON.stringify(t.repo)}\n`)
            + `  → override every finding above (you have read them): morning watch install --force\n`);
        }
        if (!r.ok) die(`\n✗ ${r.error || "install failed"}\n`);
        console.log(`\n${r.changed ? "✓" : "·"} worker ${r.action} — ${r.detail}`);
        console.log(`  agent ${r.label}`);
        console.log(`  plist ${r.plist}`);
        console.log(`  log   ${r.log}`);
        if (t.findings.length) {
          console.log(`\n  ⚠ installed with ${t.findings.length} finding(s) above — this worker is pointed at ${t.repo}`);
        }
        console.log(`\n  is it running?  morning watch status`);
        console.log(`  what is it doing?  tail -f ${r.log}\n`);
        process.exit(0);
      }

      const r = await uninstallWatchAgent({ repo });
      if (!r.ok) die(`\n✗ ${r.error || "uninstall failed"}${r.still_running ? ` — pid ${r.still_running} is still running` : ""}\n`);
      console.log(`\n${r.changed ? "✓" : "·"} worker ${r.action} — ${r.detail}`);
      if (r.released?.released) {
        console.log(`  ☁ released held mission ${r.released.mission_id} back to the queue`);
      } else if (r.released && !r.released.released) {
        console.error(`  ☁ could not release held mission ${r.released.mission_id}: ${r.released.error || "unknown"}`);
        console.error(`     it will be released by the lease TTL, or by the next worker that starts here`);
      }
      console.log(`  agent ${r.label}`);
      console.log(`  log kept: ${r.log}\n`);
      process.exit(0);
    }

    const once = argv.includes("--once");
    const demo = argv.includes("--demo");
    const noCloud = argv.includes("--no-cloud");
    const intervalSec = Number(flag("interval", "15"));
    const intervalMs = Number.isFinite(intervalSec) && intervalSec > 0
      ? Math.round(intervalSec * 1000)
      : 15_000;

    /* HOSTED: refuse what this host cannot be (exit 2), then ask the plane
     * which workspace the env token belongs to. The plan refresh is that same
     * status call, so it is not made twice. */
    let hostedBoot = null;
    if (hostedMode()) {
      const refusal = hostedRefusal();
      if (refusal) die(`✗ ${refusal.error}`, refusal.exit);
      hostedBoot = await hostedBootstrap();
      if (!hostedBoot.ok) die(`✗ ${hostedBoot.error}`, hostedBoot.exit || 1);
    } else {
      await maybeRefreshCloudPlan();
    }
    if (!isLinked()) await refuseUnlinked(repo);

    console.log(`\n◆ Morning watch — claiming Company OS Start missions`);
    if (hostedBoot) {
      console.log(`  hosted worker — no companion, no launchd · "${hostedMachineLabel()}" · workspace ${hostedBoot.workspace_id}`);
      if (hostedBoot.from_record) console.log(`  ⚠ ${hostedBoot.warning} — using the workspace recorded in hosted.json`);
    }
    console.log(`  repo ${repo}`);
    console.log(`  poll every ${Math.round(intervalMs / 1000)}s${once ? " · once" : " · Ctrl+C to stop"}`);
    if (demo) console.log(`  demo participant (no Claude key)\n`);
    else console.log(`  ${watchToolsLine()}\n`);

    if (once) {
      const r = await watchLoop({
        repo,
        demo,
        cloud: !noCloud,
        intervalMs,
        once: true,
      });
      if (r.empty) {
        console.log("  (no queued missions)");
        process.exit(0);
      }
      if (!r.ok) {
        console.error(`\n✗ stopped at ${r.phase}`);
        if (r.error) console.error(r.error);
        if (r.blocked) {
          console.error(`  missing: ${r.blocked.missing}`);
          console.error(`  why: ${r.blocked.why}`);
          console.error(`  do: ${r.blocked.do}`);
        }
        process.exit(r.exit || 1);
      }
      console.log("\n── morning report ──\n");
      if (r.report) console.log(r.report);
      if (r.mission_id) {
        console.log(`\n${missionLink(r.mission_id)}\n`);
      }
      process.exit(0);
    }

    const ac = new AbortController();
    const onStop = (sig) => {
      console.error(`\n☁ watch stopping (${sig})…`);
      ac.abort();
    };
    process.once("SIGINT", () => onStop("SIGINT"));
    process.once("SIGTERM", () => onStop("SIGTERM"));

    /* THE RESULT IS THE REPORT. IT WAS THROWN AWAY.
     *
     * This called `watchLoop` and then `process.exit(0)` unconditionally.
     * `watchLoop` returns `{ok:false, phase:"lock", error:"another morning
     * watch holds the lock (pid N)"}` in two places — the acquire at the top,
     * and the mid-loop `refreshWatchLock` pulse — and neither string ever
     * reached a stream. `onResult` cannot cover it: that callback only runs
     * inside the cycle loop, which a lock refusal never enters.
     *
     * So the terminal printed the whole start banner ending in "poll every 15s
     * · Ctrl+C to stop" and returned to the prompt: a worker that announced it
     * was on shift and is not running. Under launchd it is worse — the
     * generated plist is KeepAlive with ThrottleInterval 30, so a lock-blocked
     * worker relaunches every thirty seconds for ever while every relaunch
     * exits 0 and says nothing.
     *
     * The honest report already existed twenty lines up, in the `--once`
     * branch. A clean stop is unambiguous and still exits 0: `stopHolding`
     * returns `{ok:true, stopped:true}`. */
    const watched = await watchLoop({
      repo,
      demo,
      cloud: !noCloud,
      intervalMs,
      signal: ac.signal,
      onEmpty: () => {
        /* quiet idle */
      },
      onResult: (r) => {
        if (r.empty) return;
        if (!r.ok) {
          console.error(`✗ ${r.phase}: ${r.error || "failed"}`);
          return;
        }
        console.log(`✓ mission ${r.mission_id} → ${r.phase}`);
        if (r.report) console.log(r.report);
      },
    });
    if (watched && !watched.ok) {
      console.error(`\n✗ stopped at ${watched.phase}`);
      if (watched.error) console.error(watched.error);
      process.exit(watched.exit || 1);
    }
    process.exit(0);
  }

  // G-4. A `done_when` that arrives over the network is resolved against this
  // machine's own verifier vocabulary; nothing free-form off the wire is ever
  // executed. This is the operator's out-of-band way to say "that exact command
  // is fine here" — typed by a human, on this machine, into a 0600 file no
  // network response can reach.
  if (cmd === "allow") {
    if (argv.includes("--list") || argv.length === 0) {
      const read = readAllowedCommands();
      console.log(`\n  verifier vocabulary (a queued mission may name any of these):\n`);
      for (const [id, command] of Object.entries(VERIFIERS)) {
        console.log(`    ${id.padEnd(14)} ${command}`);
      }
      console.log(`\n  operator allowlist — ${allowedCommandsPath()}:\n`);
      if (!read.ok) die(`\n  ✗ ${read.insecure}\n`);
      if (!read.commands.size) console.log("    (empty)");
      else for (const c of read.commands) console.log(`    ${c}`);
      console.log(`\n  add one:  morning allow "<the exact command>"\n`);
      process.exit(0);
    }
    const r = allowCommand(argv.join(" "));
    if (!r.ok) die(`\n  ✗ ${r.error}\n`);
    console.log(r.added
      ? `\n  ✓ allowed on this machine — written to ${r.path}\n`
      : `\n  · already allowed — ${r.path}\n`);
    process.exit(0);
  }

  if (cmd === "demo") {
    console.log("\n◆ Morning demo — broken test → verified fix (~30s, no API key)\n");
    /* WHAT THIS IS NOT, said before it runs rather than discovered after.
     *
     * The demo runs a scripted participant that ships in this package, and it
     * runs it as you — no OS isolation, because there is no agent here to
     * isolate. A real mission runs a real model with real tools, under
     * whatever isolation this machine can actually give it. Saying so is the
     * difference between a demo and a demo that overstates what it proved (§38).
     *
     * This line used to be a literal, and on a provisioned machine it was
     * false: the participant was launched as `stwin-agent` while the banner
     * said "runs as you". It is now READ OUT of the launch — same env, same
     * resolver — so the only way for it to claim same-uid is for the launch to
     * be same-uid. See `demoLaunchDisclosure` in lib/run.js. */
    const disclosure = demoLaunchDisclosure({ demo: true, script: participantScript() });
    console.log(`  ${disclosure.line}`);
    /* WHAT A REAL AGENT MEETS ON THIS MAC — read out of the check that decides
     * it, never a literal. This used to say "a real agent still requires the
     * isolated user", which sent them to provision `stwin-agent`: a user that
     * cannot read the ledger key in their home, so every governed mission it ran
     * ended ABANDONED (stwin participant-isolate.js, measured 2026-08-21). The
     * sentence is now doctor's `isolationCheck` over the runtime's own assert,
     * asked exactly as `morning run` asks it — same detail, same fix — and
     * asked over THIS process's env, not the demo's one-child exemption. */
    const realIsoAssert = assertParticipantIsolation(process.env, { preflightSudo: true });
    const realIso = isolationCheck(realIsoAssert.status, realIsoAssert);
    if (realIso.ok) {
      console.log(`  · a real agent (morning run / morning watch) on this Mac: ${realIso.detail}\n`);
    } else {
      const realFix = realIso.fix
        ? realIso.fix.replace("for `morning watch`", "for `morning run` and `morning watch`")
        : null;
      console.log(`  · a real agent (morning run / morning watch) is refused on this Mac — ${realIso.detail}`
        + (realFix ? `\n    → ${realFix}` : "")
        + "\n");
    }
    // Demo is the proof path — it must not burn the free-tier quota.
    const repo = demoRepo();
    const out = await runMission({
      repo,
      goal: "fix divide() so zero division raises ValueError",
      demo: true,
    });
    console.log("\n── morning report ──\n");
    if (out.report) console.log(out.report);
    if (out.ok) {
      console.log("✓ Demo complete — this is what a paying customer gets every night.\n");
      process.exit(0);
    }
    die(`Demo failed at ${out.phase}\n${out.error || ""}`, out.exit || 1);
  }

  if (cmd === "run") {
    const goal = positionalGoal();
    if (!goal) {
      die('usage: morning run "fix the failing test" '
        + '[--executor cli://claude-code] [--done-when "…"] [--force]');
    }
    const repo = repoFlag();
    const doneWhen = flag("done-when");
    // The Mission Control employee to bind this run to. Absent (undefined →
    // runMission's own `agentId = null` default) is an unbound run, exactly
    // as before this flag existed — see `--employee` in `help()` above and
    // `lib/run.js`'s `agentId` doc for what a refused id does.
    const employee = flag("employee");
    // Read next to `doneWhen` on purpose — they are one decision on the CLI
    // (`--done-when` names what to run, `--force` says overwrite a contract
    // that disagrees) and were two separate defects when this was written:
    // `run` took `--force` on argv and did nothing with it — `ensureInit`
    // (lib/run.js) had a `force` parameter for exactly this since before this
    // CLI existed, and `runMission` had no way to reach it. A refusal that
    // names `--force` as the remedy and then ignores it is worse than one that
    // never mentions it (rule 7) — measured live, on this exact incident.
    const force = argv.includes("--force");

    /**
     * WHICH TOOL RUNS THIS, decided here — before anything is charged or written.
     *
     * `morning run` passed no `executorUri` to `runMission`, which requires one
     * (`run.js`, "refuse silent Claude fallback"). So the product's headline
     * command could not execute a mission at all: measured 2026-08-10, every
     * invocation exited 1 at `doctor` — but only AFTER `recordRun()` had spent a
     * free run and `runMission` had written `contract.json`, `stwin.policy.json`,
     * `.claude/settings.json`, `.stwin/` and started a local mission. Three
     * attempts at the documented command exhaust a founder's month.
     *
     * Two things had to change, not one. The missing argument is the smaller
     * half; the ordering is the half that cost the quota. Everything below the
     * gate is now unreachable until the executor is known and ready.
     *
     * WHAT IT DOES WHEN NOBODY NAMES A TOOL — and why. `--executor` wins. With no
     * flag, the tools actually present on this machine decide:
     *
     *   exactly one → use it, and SAY SO. Resolving is not the same as guessing;
     *                 a machine with one agent CLI has no ambiguity to resolve,
     *                 and printing the choice keeps it non-silent.
     *   none        → refuse, naming what to install.
     *   several     → refuse, naming the choice and the flag that makes it.
     *
     * The rejected alternative was defaulting to Claude. `watch.js` already
     * refuses a queued mission with no executor rather than assume one, `doctor`
     * is deliberately "not Claude-specific" (executor-ready.js:2), and §25 is
     * vendor neutrality — a default that quietly prefers one vendor on a machine
     * that has two is exactly the silent fallback all three forbid. The old
     * hardcoded "Claude Code not ready" gate went with it: a Codex-only machine
     * was being told to install Claude.
     */
    const requested = flag("executor");
    const ready = detectWorkerTools();
    let executorUri = null;
    if (requested) {
      executorUri = requested.includes("://") ? requested : `cli://${failoverSlug(requested)}`;
    } else if (ready.length === 1) {
      [executorUri] = ready;
    } else if (ready.length === 0) {
      die(
        "no agent CLI on this machine — morning has nothing to run the mission with\n"
        + "  → install one (Claude Code, Codex, Cursor, Gemini), then: morning doctor",
      );
    } else {
      die(
        `several agent CLIs are ready (${ready.join(", ")}) — name the one to use\n`
        + `  → morning run ${JSON.stringify(goal)} --executor ${ready[0]}`,
      );
    }

    const toolReady = checkExecutorReady(executorUri);
    if (!toolReady.ok) {
      die(
        `${toolReady.label} not ready for ${executorUri} — ${toolReady.detail}\n`
        + `  → install/login ${failoverSlug(executorUri)} (customer BYOK), then: morning doctor`,
      );
    }

    /**
     * CAN A PARTICIPANT START HERE AT ALL — asked before the meter, like the
     * executor gate above.
     *
     * Measured on main 2026-10-08: with isolation required and no isolated
     * user (auto-detect suppressed by STWIN_PARTICIPANT_SAME_UID, and
     * STWIN_ALLOW_SAME_UID_PARTICIPANT unset),
     * `morning run` charged a free run, wrote contract.json, the policy, the
     * hooks and a local mission, and stwin then skipped every participant and
     * ended ABANDONED. state.json read 1 run; nothing had run. `morning watch`
     * refuses such a machine before claiming anything (doctor's isolation row);
     * `run` never asked. Same check, same words, same remedy: doctor's own
     * `isolationCheck` over the runtime's own assert — not a second copy.
     *
     * The assert is asked once and its own `status` is the status: calling
     * participantIsolationStatus() beside it resolved the participant user a
     * second time, and on a machine with an isolated user provisioned each
     * resolution is a `sudo -n -u` spawn — on every `morning run`.
     */
    const isoAssert = assertParticipantIsolation(process.env, { preflightSudo: true });
    const iso = isolationCheck(isoAssert.status, isoAssert);
    if (!iso.ok) {
      // doctor's remedy names `morning watch`, the command doctor gates. The
      // command the user just ran is `morning run`, and the same two variables are
      // the remedy for it — so the remedy names the command the user ran.
      const fix = iso.fix ? iso.fix.replace("for `morning watch`", "for `morning run`") : null;
      die(
        `${iso.name}: ${iso.detail}\n`
        + (fix ? `  → ${fix}\n` : "")
        + "  (not charged — nothing ran)",
      );
    }

    await maybeRefreshCloudPlan();
    // Only now — a refusal above costs the operator nothing.
    let gate = recordRun();
    // The free cap on a linked machine: the cached plan may predate them
    // payment by less than the 24h refresh window. Ask once, then decide.
    // recordRun() asks isPaid() first and writes nothing when it refuses, so
    // calling it again is the re-check and costs nothing.
    if (!gate.ok && isLinked()) {
      await maybeRefreshCloudPlan({ force: true });
      gate = recordRun();
    }
    if (!gate.ok) die(gate.error + `\n  → morning upgrade`);

    console.log(`\n◆ Morning run — ${goal}\n`);
    console.log(`  tool ${executorUri}${requested ? "" : " (the only agent CLI on this machine)"}\n`);
    if (!isPaid()) console.log(`  (${gate.remaining} free run(s) left this month)\n`);
    if (isLinked()) console.log(`  Mission Control: linked\n`);
    else console.log(`  Mission Control: not linked (morning link — optional)\n`);

    const noCloud = argv.includes("--no-cloud");
    // Opt-in, and only by name: see lib/draft-pr.js.
    const draftPr = argv.includes("--draft-pr");
    // The mission the ledger ended on BEFORE this run, so the refund below
    // can only ever be for a mission this invocation created.
    const priorMissionId = lastLedgerMission(repo)?.id ?? null;
    const out = await runMission({ repo, goal, doneWhen, force, demo: false, cloud: !noCloud, executorUri, agentId: employee, draftPr });
    // runMission's own refusals before the participant launches are refusals
    // too: the meter is charged for a run, not for an attempt (audit F257).
    // So is a mission stwin created and then ABANDONED without launching
    // anyone — every participant skipped ("no participant could be handed the
    // mission"). runMission reports that as phase FAILED, after the fact, so it
    // is read off the ledger: this run's own mission, terminal ABANDONED, and
    // not one launch, effect or death recorded under it.
    //
    // Since stwin 83046da (D11) the same skip-everyone refusal no longer
    // abandons: the mission stays EXECUTING, the ledger's last decision is
    // `refuse-precondition`, stwin exits 12. Nothing ran either way, so either
    // shape is refunded — and only for this run's own mission, as before. The
    // ABANDONED shape is kept: stwin still abandons with zero launches when a
    // participant fails the comprehension gate or no skip names a reason.
    const last = !out.ok && !PRE_LAUNCH_PHASES.has(out.phase) ? lastLedgerMission(repo) : null;
    const abandonedBeforeAnyAgent = Boolean(
      last && last.id && last.id !== priorMissionId && last.ran === 0
        && (last.phase === "ABANDONED" || last.refused),
    );
    if (!out.ok && (PRE_LAUNCH_PHASES.has(out.phase) || abandonedBeforeAnyAgent) && refundRun(gate)) {
      console.error(`  (not charged — nothing ran; ${gate.remaining + 1} free run(s) left this month)`);
    }
    if (!out.ok) {
      console.error(`\n✗ stopped at ${out.phase}`);
      if (out.error) console.error(out.error);
      // Same rendering `watch --once` already gives a `blocked` refusal — a
      // remedy computed and then never printed is the same silence this
      // command exists to close (see `ensureInit` in lib/run.js).
      if (out.blocked) {
        console.error(`  missing: ${out.blocked.missing}`);
        console.error(`  why: ${out.blocked.why}`);
        console.error(`  do: ${out.blocked.do}`);
      }
      process.exit(out.exit || 1);
    }
    console.log("\n── morning report ──\n");
    if (out.report) console.log(out.report);
    const flush = await flushPendingCloud(repo);
    if (flush.ok && !flush.skipped) {
      console.log(`☁ Mission Control ← ${flush.status}${flush.already_closed ? " (already closed)" : ""}`);
    } else if (!flush.ok) {
      console.error(`☁ pending sync failed: ${flush.error}`);
    }
    if (out.mission_id) {
      console.log(`\n${missionLink(out.mission_id)}\n`);
    }
    process.exit(0);
  }

  die(`unknown command: ${cmd}\n  → morning help`);
}

main().catch((e) => die(e.stack || String(e)));
