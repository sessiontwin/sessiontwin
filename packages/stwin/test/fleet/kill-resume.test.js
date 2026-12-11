import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "fleet", "kill-resume-streams.json");
const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

function hardCleanup(repo, keys) {
  const wtRoot = join(repo, ".stwin", "fleet", "worktrees");
  if (existsSync(wtRoot)) {
    for (const name of readdirSync(wtRoot)) {
      spawnSync("git", ["worktree", "remove", "--force", join(wtRoot, name)], { cwd: repo, stdio: "ignore" });
    }
  }
  spawnSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
  rmSync(repo, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
}

function scaffoldRepo() {
  const repo = mkdtempSync(join(tmpdir(), "fleet-kill-"));
  const keys = mkdtempSync(join(tmpdir(), "fleet-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "fleet");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "fleet\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  return { repo, keys, cleanup: () => hardCleanup(repo, keys) };
}

function stwin(args, repo, keys) {
  return spawnSync("node", [CLI, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys, STWIN_FORCE_SCRIPT: "1" },
  });
}

function collectEffectIds(repo) {
  const ids = [];
  const scan = (eventsPath) => {
    if (!existsSync(eventsPath)) return;
    for (const line of readFileSync(eventsPath, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      if (e.type === "EffectProposed" && e.payload?.id) ids.push(e.payload.id);
    }
  };
  scan(join(repo, ".stwin", "events.jsonl"));
  const wtRoot = join(repo, ".stwin", "fleet", "worktrees");
  if (existsSync(wtRoot)) {
    for (const name of readdirSync(wtRoot)) {
      scan(join(wtRoot, name, ".stwin", "events.jsonl"));
    }
  }
  return ids;
}

function loadManifest(repo) {
  const p = join(repo, ".stwin", "fleet", "manifest.json");
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8"));
}

function waitForStream(repo, streamKey, { timeoutMs = 60000, pollMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      const manifest = loadManifest(repo);
      const status = manifest?.stream_results?.[streamKey]?.status;
      if (status === "completed") return resolve(manifest);
      if (Date.now() >= deadline) {
        return reject(new Error(`timeout waiting for ${streamKey} — last status ${status ?? "missing"}`));
      }
      setTimeout(tick, pollMs);
    };
    tick();
  });
}

describe("fleet kill-resume", () => {
  it("resumes after SIGKILL without duplicate effect ids", { timeout: 120000 }, async () => {
    const { repo, keys, cleanup } = scaffoldRepo();
    try {
      const init = stwin(["fleet", "init", "--streams-file", FIXTURE], repo, keys);
      assert.equal(init.status, 0, init.stderr + init.stdout);

      const env = { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys, STWIN_FORCE_SCRIPT: "1" };
      const child = spawn("node", [CLI, "fleet", "run"], { cwd: repo, env, stdio: "pipe" });

      await waitForStream(repo, "alpha");
      assert.notEqual(loadManifest(repo)?.stream_results?.beta?.status, "completed");

      child.kill("SIGKILL");
      await new Promise((r) => child.on("close", r));

      const resume = stwin(["fleet", "run"], repo, keys);
      assert.equal(resume.status, 0, resume.stderr + resume.stdout);
      assert.match(resume.stdout, /2\/2 streams verified/);
      assert.match(resume.stdout, /Parent contract: PASS/);

      const ids = collectEffectIds(repo);
      assert.equal(new Set(ids).size, ids.length, `duplicate effect ids: ${ids.join(", ")}`);
    } finally {
      cleanup();
    }
  });
});
