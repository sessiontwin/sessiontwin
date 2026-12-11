#!/usr/bin/env node
// A participant that applies a patch as a governed effect.
//
// Not a test file — `test/*.test.js` does not match it.
//
// ─── read this before you believe a P3 pass ─────────────────────────────────
//
// This file PREFERS A LIVE MODEL and falls back to a stand-in. It probes with
// `claude -p`, and on an answer it installs the hooks and hands the brief to
// the real thing; only when the probe fails does it apply the supplied patch
// itself. product-check runs its own probe and prints which branch was taken,
// with the reason, on every run.
//
// The header used to say the opposite — that no live model was available here,
// quoting a 401 from the day it was written — and described the fallback branch
// as if it were the whole file. It also cited a README sentence that no longer
// exists. A comment that outlives the code beneath it is the failure this
// repository keeps finding in other people's work.
//
// What P3 therefore proves: the RUNTIME path — init, start, supervise, the
// effect choke point, verification on a clean worktree by a process that did
// not write the code, and the completion verdict — end to end, on a repository
// built at check time, against a contract that was false before and true after.
//
// What P3 does NOT prove, WHEN THE STAND-IN BRANCH RUNS: that a model can do
// the work unsupervised. A scripted participant is written by the same author
// as the runtime, so fixture and code agree by construction — which is exactly
// why `test/live.sh` exists, and why fifteen minutes against a live model on
// 2026-08-05 found four defects that 937 green tests could not see. Read a
// green P3 as the runtime path holding, and read the participant line
// product-check prints to know which branch produced it.
//
// ─── why the patch is injected rather than hardcoded ────────────────────────
//
// If this file knew what the P3 repository looks like, P3 would be a fixture
// checking itself. It does not. It knows only how to turn a patch into a
// governed effect: propose, apply, commit, resolve. The caller supplies the
// patch in STWIN_WORKER_EDIT. That keeps the task out of the participant and
// leaves the repository and the contract — the two things that must not be
// rigged — generated fresh and inferred by `stwin init` respectively.
//
// If `claude` is on PATH and actually answers, this delegates to it instead and
// the run becomes a genuine live-model run with no change to product-check.
// The gate gets stronger by itself the day the credential works.

import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = process.env.STWIN_REPO || process.cwd();
const STWIN = process.env.STWIN_CLI || join(HERE, "..", "..", "bin", "stwin.js");
const ME = process.env.STWIN_AS || "script";
const say = (s) => console.log(`\x1b[2m${ME}:\x1b[0m ${s}`);

function stwin(args, { allowFail = false } = {}) {
  const r = spawnSync("node", [STWIN, ...args], {
    cwd: REPO, encoding: "utf8", env: { ...process.env, STWIN_REPO: REPO },
  });
  if (r.status !== 0 && !allowFail) {
    process.stdout.write(r.stdout || ""); process.stderr.write(r.stderr || "");
    process.exit(r.status ?? 1);
  }
  return { code: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

// The brief is the only thing a participant is given. Reading it is not
// decoration: if the supervisor ever stops producing one, this should notice.
const briefPath = process.env.STWIN_BRIEF;
if (!briefPath || !existsSync(briefPath)) {
  console.error(`no brief at STWIN_BRIEF=${briefPath || "(unset)"} — a participant is not given a transcript, it is given a brief`);
  process.exit(2);
}
const brief = readFileSync(briefPath, "utf8");
say(`read the brief — ${brief.split("\n").length} lines, ${brief.length} bytes`);

// ── the live-model path, taken whenever it actually works ──────────────────
/**
 * Whether a live model answered, AND what happened when it did not.
 *
 * This used to return a bare boolean, and the fallback line below then stated a
 * cause it had not measured: "claude -p does not authenticate here". Under
 * `STWIN_FORCE_SCRIPT=1` that sentence is simply false — no probe runs at all,
 * the caller asked for the stand-in — and every rehearsal driven that way
 * printed a confident diagnosis of an environment nobody had looked at.
 *
 * Four distinct outcomes were collapsing into one word: forced off, binary
 * missing, probe refused, probe answered but not with PONG. They call for
 * different responses from whoever reads the log, so they are kept apart.
 */
function liveModelStatus() {
  if (process.env.STWIN_FORCE_SCRIPT === "1") {
    return { live: false, why: "STWIN_FORCE_SCRIPT=1 — the caller asked for the stand-in; the model was not probed" };
  }
  const probe = spawnSync("claude", ["-p", "reply with exactly: PONG", "--max-turns", "1"],
                          { encoding: "utf8", timeout: 30_000 });
  const firstLine = (t) => String(t || "").trim().split("\n")[0].slice(0, 120);
  if (probe.error) {
    return { live: false, why: `claude could not be spawned: ${probe.error.code || probe.error.message}` };
  }
  if (probe.status !== 0) {
    return { live: false, why: firstLine(probe.stderr) || firstLine(probe.stdout) || `claude -p exited ${probe.status}` };
  }
  if (!/PONG/.test(probe.stdout || "")) {
    return { live: false, why: "claude -p exited 0 but did not answer PONG" };
  }
  return { live: true, why: null };
}

const model = liveModelStatus();
if (model.live) {
  // Install the hooks BEFORE delegating, or this helper hands the mission to an
  // ungoverned agent.
  //
  // Reproduced by `npm run product-check` on 2026-08-02: P3 delegated to the
  // live model in a repo with no hooks, so the agent could edit files
  // (`--permission-mode acceptEdits`) but every Bash call hit Claude Code's own
  // permission gate. It could not run the tests and could not commit, so it
  // asked for approval instead — "Please approve the commit … once calc.py is
  // committed, verification will re-run" — declared no effect, moved no HEAD,
  // and the supervisor abandoned it. That is the 2026-08-01 ungoverned night,
  // reproduced inside the product's own gate.
  //
  // This helper is a WRAPPER: it is launched as `--failover script` and spawns
  // `claude` itself, so `governed()` never sees the binary and cannot refuse the
  // launch (the open file-wrapper item). Until indirection is detectable, the
  // wrapper has to govern what it delegates to.
  // `stwin()` returns {code, out, err} — NOT the spawn result. Reading
  // `h.status` gave `undefined`, `undefined !== 0` is true, and this refused
  // every time while reporting "exit undefined": a check that ceased to be a
  // check and became an unconditional failure. Caught by running it.
  const h = stwin(["hooks", "install", "--claude"], { allowFail: true });
  if (h.code !== 0) {
    say(`could not install hooks (exit ${h.code}) — refusing to hand the mission to an ungoverned agent\n${h.err}`);
    process.exit(1);
  }
  say("a live model answered — hooks installed, handing the brief to `claude -p`");
  const r = spawnSync("claude", ["-p", brief, "--permission-mode", "acceptEdits"],
                      { cwd: REPO, stdio: "inherit" });
  process.exit(r.status ?? 1);
}
say(`no live model (${model.why}) — applying the supplied patch as a governed effect`);

const delayMs = Number(process.env.STWIN_WORKER_DELAY_MS || 0);
if (delayMs > 0) {
  spawnSync("sleep", [String(Math.ceil(delayMs / 1000))], { stdio: "ignore" });
}

// ── the patch-as-effect path ───────────────────────────────────────────────
const spec = process.env.STWIN_WORKER_EDIT;
if (!spec) {
  console.error(`STWIN_WORKER_EDIT is unset and no live model is available (${model.why}) — this participant has nothing to do`);
  process.exit(2);
}
const edit = JSON.parse(spec);           // {file, find, replace} | {file, content}
const abs = resolve(REPO, edit.file);

const before = existsSync(abs) ? readFileSync(abs, "utf8") : "";
const after = "content" in edit ? edit.content : before.replace(edit.find, edit.replace);

if (after === before) {
  // Already done — a repair attempt that repeats the last one is refused by the
  // runtime, and silently rewriting the same bytes is how a participant fakes
  // progress. Say so and exit cleanly rather than proposing a no-op effect.
  say(`${edit.file} already satisfies the patch — nothing to do`);
  process.exit(0);
}

const propose = stwin(["effect", "propose", JSON.stringify({
  kind: "file.write",
  target: { path: edit.file },
  idempotencyKey: `worker:${edit.file}:${Buffer.from(String(after.length)).toString("hex")}`,
  reversibility: "REVERSIBLE",
  probe: { type: "file_exists", path: edit.file },
})], { allowFail: true });

if (propose.code === 3) { say(`policy blocked the write to ${edit.file}`); process.exit(1); }
if (propose.code !== 0) { console.error(propose.err || propose.out); process.exit(propose.code ?? 1); }

const { id, capability } = JSON.parse(propose.out);
say(`effect ${id} authorised — writing ${edit.file}`);

writeFileSync(abs, after);

// Verification runs on a clean worktree at HEAD, so uncommitted work is
// invisible to it — committing is part of doing the work, not bookkeeping.
execFileSync("git", ["add", "-A"], { cwd: REPO });
execFileSync("git", ["-c", "user.email=worker@stwin", "-c", "user.name=stwin-worker",
                     "commit", "-q", "-m", `${edit.message || "apply the requested change"}\n\nStwin-Effect-Id: ${id}`],
             { cwd: REPO });

stwin(["effect", "resolve", id, "--capability", capability]);
say(`effect ${id} resolved — the change is committed at HEAD`);
process.exit(0);
