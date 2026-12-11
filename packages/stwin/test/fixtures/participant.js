#!/usr/bin/env node
// A parameterised participant, used to drive the supervisor through failure
// modes that are hard to provoke with a real model on demand: dying mid-effect,
// wedging, leaving an unprobeable effect in flight, refusing to make progress.
//
// It is a real participant — it talks to the runtime through the same CLI a
// model does, and the runtime cannot tell the difference. That is the point.

import { spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const REPO = process.env.STWIN_REPO;
const STWIN = process.env.STWIN_BIN;
const MODE = process.env.STWIN_FIXTURE_MODE || "good";
const brief = process.env.STWIN_BRIEF && existsSync(process.env.STWIN_BRIEF)
  ? readFileSync(process.env.STWIN_BRIEF, "utf8") : "";

function stwin(args) {
  const r = spawnSync("node", [STWIN, ...args], { cwd: REPO, encoding: "utf8", env: { ...process.env, STWIN_REPO: REPO } });
  return { code: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}
// A silent git failure means the commit never lands, the verifier sees no work,
// and the mission blames the participant for doing nothing. Say it was the
// harness, and stop, rather than producing a clean-looking turn that did nothing.
function git(...a) {
  const r = spawnSync("git", a, { cwd: REPO, encoding: "utf8" });
  if (r.error || r.status !== 0) {
    process.stderr.write(`HARNESS FAILURE — git ${a[0]} exited ${r.status}: ${(r.stderr || r.error?.message || "").trim()}\n`);
    process.exit(70);
  }
}

function write(name, body, effectId) {
  writeFileSync(join(REPO, name), body);
  git("add", "-A");
  git("commit", "-q", "-m", `write ${name}\n\nStwin-Effect-Id: ${effectId}`);
}

const propose = (extra = {}) => {
  const r = stwin(["effect", "propose", JSON.stringify({
    kind: "file.write", target: { path: "work.txt" }, idempotencyKey: `w:${MODE}:${process.pid}`,
    reversibility: "REVERSIBLE",
    probe: { type: "file_contains", path: "work.txt", needle: "done" },
    ...extra,
  })]);
  // Exit 4 is the runtime queueing the effect for a human — a real outcome this
  // fixture is meant to experience. Anything else non-zero is the harness
  // failing, and exiting 0 for it reported a participant turn that never
  // happened: the same "failure recorded as success" this product exists to stop.
  if (r.code === 4) { process.stderr.write(r.err + "\n"); process.exit(0); }
  if (r.code !== 0) {
    process.stderr.write(`HARNESS FAILURE — stwin effect propose exited ${r.code}: ${r.err}\n`);
    process.exit(70);
  }
  const { id, capability } = JSON.parse(r.out);
  CAPS.set(id, capability);
  return id;
};
const CAPS = new Map();
const resolveWith = (id) => stwin(["effect", "resolve", id, "--capability", CAPS.get(id) || ""]);

// Repairing missions must declare how this attempt differs before acting.
// Only the mode that is meant to recover does so; the others stay broken on
// purpose, so the repair cap and the launch cap are exercised for real.
if (/^PHASE: REPAIRING/m.test(brief) && MODE === "broken-then-fix") {
  stwin(["repair", "--strategy", `remove the marker (${process.pid})`]);
  const id = propose();
  write("work.txt", "done", id);
  resolveWith(id);
  process.exit(0);
}

switch (MODE) {
  case "good": {
    const id = propose();
    write("work.txt", "done", id);
    resolveWith(id);
    break;
  }

  case "broken-then-fix": {
    // Passes the runtime's checks but fails the contract — the exact shape of a
    // confident agent that is wrong.
    const id = propose();
    write("work.txt", "done BROKEN", id);
    resolveWith(id);
    break;
  }

  case "crash-in-flight": {
    propose();                       // proposed + STARTED, never resolved
    write("work.txt", "done", "none");
    process.exit(1);                 // die inside the ambiguity window
  }

  case "crash-unprobeable": {
    // An email send is the canonical unprobeable effect: no readback, no undo.
    // The adapter table says so, and the runtime believes it.
    stwin(["effect", "propose", JSON.stringify({
      kind: "email.send", target: { to: "ops@example.com" },
      idempotencyKey: `mail:${process.pid}`,
    })]);
    process.exit(1);
  }

  case "stall":
    // Never appends another event. The supervisor must notice and kill it.
    setTimeout(() => {}, 1 << 30);
    break;

  case "needs-approval": {
    // Ask for something the policy gates, then get on with the work regardless.
    // A participant must route around a queued question, not sit on it.
    const gated = stwin(["effect", "propose", JSON.stringify({
      kind: "deploy", target: { env: "staging" }, idempotencyKey: `deploy:${process.pid}`,
      reversibility: "REVERSIBLE",
      probe: { type: "file_contains", path: "work.txt", needle: "done" },
    })]);
    if (gated.code === 4) {
      process.stderr.write("gated — working around it\n");
    } else if (gated.code === 0) {
      // Authorised after all — by an envelope, a receipt, or the Twin. An
      // authorised effect must still be resolved, or it stays in flight and
      // blocks the mission from ever completing.
      const { id, capability } = JSON.parse(gated.out);
      writeFileSync(join(REPO, "work.txt"), "done");
      git("add", "-A");
      git("commit", "-q", "-m", `deploy\n\nStwin-Effect-Id: ${id}`);
      stwin(["effect", "resolve", id, "--capability", capability]);
    }

    const id = propose();
    write("work.txt", "done", id);
    resolveWith(id);
    break;
  }

  case "no-progress":
    // Exits cleanly having done nothing at all, forever.
    break;
}
