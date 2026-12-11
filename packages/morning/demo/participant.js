#!/usr/bin/env node
/** Demo participant — fixes divide() so tests pass. No API key needed. */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { stwinBin } from "../lib/stwin.js";

const REPO = process.env.STWIN_REPO || process.cwd();
const STWIN = stwinBin();
const say = (s) => console.log(`\x1b[2mdemo-agent:\x1b[0m ${s}`);

function stwin(args, { allowFail = false } = {}) {
  const r = spawnSync(process.execPath, [STWIN, ...args], {
    cwd: REPO,
    encoding: "utf8",
    env: { ...process.env, STWIN_REPO: REPO },
  });
  if (r.status !== 0 && !allowFail) {
    process.stdout.write(r.stdout || "");
    process.stderr.write(r.stderr || "");
    process.exit(r.status ?? 1);
  }
  return { code: r.status, out: (r.stdout || "").trim() };
}

function commit(msg, effectId) {
  execFileSync("git", ["add", "-A"], { cwd: REPO });
  execFileSync("git", ["commit", "-q", "-m", `${msg}\n\nStwin-Effect-Id: ${effectId}`], { cwd: REPO });
}

const target = join(REPO, "src/math.py");
const rel = "src/math.py";

if (existsSync(target) && readFileSync(target, "utf8").includes("raise ValueError")) {
  say("already fixed — nothing to do");
  process.exit(0);
}
const fixed = `"""Basic math helpers."""

def divide(a, b):
    if b == 0:
        raise ValueError("division by zero")
    return a / b
`;

say("fixing divide() to raise on zero");
const propose = stwin(["effect", "propose", JSON.stringify({
  kind: "file.write",
  target: { path: rel },
  idempotencyKey: "fix:divide",
  reversibility: "REVERSIBLE",
})], { allowFail: true });

if (propose.code === 3) {
  say("blocked by policy");
  process.exit(3);
}

const { id, capability } = JSON.parse(propose.out);
writeFileSync(target, fixed);
commit("fix divide() zero division", id);
stwin(["effect", "resolve", id, "--capability", capability]);
say("done");
process.exit(0);
