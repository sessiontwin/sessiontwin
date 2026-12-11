#!/usr/bin/env node
// Short LIVE Cursor probe for the operator — AFTER Claude spine ×3.
//
// Default: preflight this checkout. Prints BLOCKED-ON-LIVE. Never writes
// LIVE-PROVEN. Never copies an observation into this package tree.
//
//   node scripts/probe-cursor-live.mjs
//   node scripts/probe-cursor-live.mjs --from-ledger <mission-repo>
//   node scripts/probe-cursor-live.mjs --run
//
// --run launches cursor-agent only when it is on PATH. Prefer the checklist
// over an agent running this itself.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ADAPTERS, observationPath, provenBy, unprovenReason, verifyObservedChain,
} from "../src/participant.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const STWIN = resolve(HERE, "..");
const CLI = join(STWIN, "bin", "stwin.js");
const cursor = () => DEFAULT_ADAPTERS.find((a) => a.id === "cursor");

// WHICH ADAPTER IS BEING OBSERVED.
//
// This probe was written for `cursor` because `cursor` was the adapter being
// argued about. The asymmetry that produced was found on 2026-08-22: the
// not-proven discipline policed `cursor` alone, so `claude-code` — the flagship
// path — could carry its central claim as prose in a markdown file with no
// artifact anywhere. The mechanism was never cursor-specific; only its caller
// was. `--adapter <id>` makes it general, so any adapter declaring `governance`
// can be held to the same evidence.
const adapterArgIdx = process.argv.indexOf("--adapter");
const ADAPTER_ID = adapterArgIdx >= 0 ? process.argv[adapterArgIdx + 1] : "cursor";
const target = () => {
  const found = DEFAULT_ADAPTERS.find((a) => a.id === ADAPTER_ID);
  if (!found) {
    process.stderr.write(`unknown adapter: ${ADAPTER_ID}\n`);
    process.exit(2);
  }
  return found;
};

const argv = process.argv.slice(2);
const wantRun = argv.includes("--run");
const fromIdx = argv.indexOf("--from-ledger");
const fromLedger = fromIdx >= 0 ? argv[fromIdx + 1] : null;
const writeObs = argv.includes("--write-observation");

function die(msg, code = 2) {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
}

function which(bin) {
  const r = spawnSync("sh", ["-c", 'command -v "$1"', "sh", bin], { encoding: "utf8" });
  return r.status === 0 ? String(r.stdout || "").trim() : "";
}

function scanLedger(raw, participant = "cursor") {
  const chain = verifyObservedChain(raw);
  if (!chain.ok) return { ok: false, reason: chain.reason, launch: null, effects: [] };
  let launch = null;
  const effects = [];
  for (const ev of chain.events) {
    const body = ev?.data ?? ev?.payload ?? ev ?? {};
    if (ev?.type === "ParticipantLaunchResult" && body.participant === participant) {
      launch = { event: ev, body };
    }
    if (ev?.type === "EffectProposed" && String(body.idempotencyKey || "").startsWith("hook:")) {
      const id = body.effectId ?? body.id ?? ev.effectId ?? ev.id;
      if (id) effects.push(String(id));
    }
  }
  return { ok: true, chain, launch, effects };
}

function artefactBody(adapter, scan, { isolated = false } = {}) {
  return {
    adapter: adapter.id,
    command: adapter.command,
    args: adapter.args,
    governance: adapter.governance,
    ledger: ".stwin/events.jsonl",
    effects: scan.effects,
    chainHead: scan.chain.head,
    observedAt: new Date().toISOString(),
    isolated: isolated === true,
    note: "Isolation is not covered unless isolated is true and the run was a different uid. Same-uid is not isolated Cursor.",
    launch: scan.launch ? {
      exitCode: scan.launch.body.exitCode,
      durationMs: scan.launch.body.durationMs,
      moved: scan.launch.body.moved,
      inert: scan.launch.body.inert,
    } : undefined,
  };
}

function printScan(label, scan) {
  console.log(`  ledger: ${label}`);
  if (!scan.ok) {
    console.log(`  chain: REFUSED — ${scan.reason}`);
    return;
  }
  console.log(`  chain: ok · ${scan.chain.events.length} events · head ${scan.chain.head.slice(0, 12)}…`);
  console.log(scan.launch
    ? `  ParticipantLaunchResult: yes · participant=${scan.launch.body.participant} · exit=${scan.launch.body.exitCode}`
    : "  ParticipantLaunchResult: missing for cursor");
  console.log(scan.effects.length
    ? `  hook-minted EffectProposed: ${scan.effects.join(", ")}`
    : "  hook-minted EffectProposed: missing");
}

function inspectRepo(repo) {
  const adapter = target();
  const ledger = join(repo, ".stwin", "events.jsonl");
  if (!existsSync(ledger)) {
    console.log("VERDICT: BLOCKED-ON-LIVE");
    console.log(`  no ledger at ${ledger}`);
    console.log("  Do not write LIVE-PROVEN.");
    return { ready: false };
  }
  const scan = scanLedger(readFileSync(ledger, "utf8"), adapter.id);
  printScan(ledger, scan);
  const ready = Boolean(scan.ok && scan.launch && scan.effects.length);
  if (!ready) {
    console.log("VERDICT: BLOCKED-ON-LIVE");
    console.log(`  Need ParticipantLaunchResult for ${adapter.id} AND a hook-minted EffectProposed.`);
    console.log("  Do not write LIVE-PROVEN.");
    return { ready: false, scan };
  }
  const draft = artefactBody(adapter, scan);
  const tmp = join(repo, "observed");
  mkdirSync(tmp, { recursive: true });
  const draftPath = join(tmp, `${adapter.id}.json`);
  writeFileSync(draftPath, JSON.stringify(draft, null, 2) + "\n");
  const p = provenBy(adapter, repo);
  console.log(p.proven
    ? `  provenBy: holds — ${p.why}`
    : `  provenBy: REFUSED — ${p.why}`);
  if (writeObs && p.proven) {
    console.log(`  wrote ${draftPath} (mission repo only — copy into stwin/observed/ yourself after audit)`);
  } else {
    console.log(`  draft artefact at ${draftPath}`);
    console.log(`  The operator copies it to observed/${adapter.id}.json only after reading the ledger.`);
  }
  console.log("VERDICT: OBSERVATION-READY");
  console.log("  Still not the status LIVE-PROVEN. Isolation is not covered. Copying it is the operator's job.");
  return { ready: p.proven, scan };
}

function preflight() {
  const adapter = cursor();
  const artefact = observationPath(STWIN, "cursor");
  const bin = which("cursor-agent");
  const reason = unprovenReason(adapter, STWIN);
  console.log("Cursor LIVE probe — preflight (this checkout)");
  console.log(`  adapter: ${adapter.id} · command: ${adapter.command}`);
  console.log(`  unproven: ${reason || "(cleared by a validating observation)"}`);
  console.log(`  artefact: ${existsSync(artefact) ? artefact : "absent"}`);
  console.log(`  cursor-agent: ${bin || "not on PATH"}`);
  console.log(`  description: ${adapter.description}`);
  if (reason) {
    console.log("VERDICT: BLOCKED-ON-LIVE");
    console.log("  Adapter stays unproven until a recorded run exists in this checkout.");
    console.log("  After Claude spine ×3, follow docs/CURSOR-LIVE-CHECKLIST.md");
    console.log("  Do not write LIVE-PROVEN, and do not advertise Cursor as a working participant.");
    return 0;
  }
  console.log("VERDICT: OBSERVATION HOLDS IN THIS CHECKOUT");
  console.log("  Isolation is still not covered. Do not write the status LIVE-PROVEN.");
  console.log("  A product that advertises Cursor still waits for an explicit LIVE-PROVEN decision — observation is not that flip.");
  return 0;
}

function runLive() {
  const bin = which("cursor-agent");
  if (!bin) {
    console.log("VERDICT: BLOCKED-ON-LIVE");
    console.log("  cursor-agent is not on PATH. Install the Cursor agent CLI, sign in, then re-run --run.");
    console.log("  Do not write LIVE-PROVEN.");
    return 2;
  }
  const work = mkdtempSync(join(tmpdir(), "stwin-cursor-probe-"));
  console.log(`  scratch: ${work}`);
  console.log(`  cursor-agent: ${bin}`);

  const git = (args) => spawnSync("git", args, { cwd: work, encoding: "utf8" });
  git(["init", "-q"]);
  git(["config", "user.email", "probe@stwin.local"]);
  git(["config", "user.name", "probe"]);
  git(["config", "commit.gpgsign", "false"]);
  writeFileSync(join(work, "README.md"), "cursor probe\n");
  git(["add", "-A"]);
  git(["commit", "-qm", "init"]);

  const env = {
    ...process.env,
    STWIN_REPO: work,
    STWIN_PARTICIPANT_SAME_UID: "1",
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    STWIN_DECISION_MS: process.env.STWIN_DECISION_MS || "8000",
    NO_COLOR: "1",
  };
  const stwin = (args, extra = {}) => spawnSync("node", [CLI, ...args], {
    cwd: work, encoding: "utf8", env, timeout: extra.timeout ?? 30_000,
  });

  let r = stwin(["init", "--done-when", "test -f PROBE.txt"]);
  if (r.status !== 0) die(`stwin init failed:\n${r.stderr || r.stdout}`);
  r = stwin(["hooks", "install"]);
  if (r.status !== 0) die(`stwin hooks install failed:\n${r.stderr || r.stdout}`);
  r = stwin(["start", "Create PROBE.txt containing the word observed and nothing else."]);
  if (r.status !== 0) die(`stwin start failed:\n${r.stderr || r.stdout}`);

  // THE CEILING IS NOT A VERDICT ON CURSOR, AND IT USED TO READ LIKE ONE.
  //
  // Measured 2026-08-20 on the operator's machine. At the previous default of
  // 45s, a completely healthy run was KILLED at 45.2s: exitCode null, mission
  // ABANDONED, `VERDICT: OBSERVATION-READY` — after it had already minted 12
  // hook effects. Re-run at 180s, the same goal finished in 57.7s with exit 0
  // and a committed PROBE.txt. Nothing about Cursor changed between them.
  //
  // 45s was never much of a margin: the 2026-08-17 observation took 32.3s, so
  // the default left 13 seconds of headroom on the one measurement anybody had.
  // A probe whose job is to decide whether a vendor is governed must not be the
  // thing that ends the run — a stopwatch firing early reads exactly like a
  // vendor that cannot be governed, and that is the one confusion this script
  // exists to prevent.
  //
  // The outer spawn timeout has to clear the inner ceiling or it just moves the
  // guillotine: at the old 90s it would have killed any launch the raised
  // ceiling allowed. It is derived from the ceiling now, never pinned again.
  const launchMs = Number(process.env.STWIN_CURSOR_LAUNCH_MS || 180_000);
  console.log(`  launching cursor (ceiling ${Math.round(launchMs / 1000)}s)…`);
  r = stwin([
    "run", "--failover", "cursor",
    "--max-launches", "1", "--inert-limit", "1", "--futile-limit", "1",
    "--launch-timeout-ms", String(launchMs),
  ], { timeout: launchMs + 60_000 });
  console.log((r.stdout || "").trim().split("\n").slice(-12).join("\n"));
  if (r.status !== 0) {
    console.log(`  stwin run exited ${r.status}`);
  }
  return inspectRepo(work).ready ? 0 : 2;
}

if (fromLedger) {
  const repo = resolve(fromLedger);
  if (!existsSync(repo)) die(`--from-ledger path does not exist: ${repo}`);
  process.exit(inspectRepo(repo).ready ? 0 : 2);
}
if (wantRun) process.exit(runLive());
process.exit(preflight());
