// A customer who just paid is not held at the free cap.
//
// A linked machine learns its plan from the plane (`report` action `status`)
// and caches it in cloud.json with `plan_checked_at`. bin/morning.js refreshes
// that cache only when it is older than 24h. So a founder who used their three
// free runs, paid for Pro, and ran `morning run` within the day was refused
// with "free tier: 3 verified runs per month — upgrade at morning upgrade",
// and `morning usage` told them "0 left" — on a plane that already said pro.
//
// Fixture: linked, cloud.json cached as `free` one hour ago, 3 runs this
// month. The fake plane on a 127.0.0.1 ephemeral port (never 19234) answers
// status with {plan:'pro'}. The run must pass the meter gate; `usage` must say
// Pro. The control: a plane that still says free still refuses, and the
// refusal writes nothing.
//
// The run stops at init on purpose (a contract.json that does not run the
// --done-when, exactly as a-run-refused-before-launch-is-not-charged does), so
// nothing launches: this file is about the meter gate, not the mission.
//
// HOME and MORNING_HOME are temp dirs, the credential store is a file, the env
// is built from nothing (PROMPT.md §3). STWIN_ALLOW_SAME_UID_PARTICIPANT +
// STWIN_PARTICIPANT_SAME_UID pass the isolation gate `run` asks before the
// meter without stwin's `sudo -n` auto-detect. The fake `claude` is first on
// PATH, so the real one beside nvm's node (dirname(process.execPath), which
// morning appends to its search) is never the one found — and nothing here
// gets past init, so nothing would launch it anyway.
//
// `node` is process.execPath itself, never a hard link to it: linking and
// unlinking the shared binary changes its ctime, and macOS re-validates its
// signature on the next exec of every node on the machine (measured
// 2026-10-09, an-abandoned-run-before-any-agent-is-not-charged.test.js).

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import {
  mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "..", "bin", "morning.js");
const CLOUD = pathToFileURL(join(HERE, "..", "lib", "cloud.js")).href;
const TOKEN = "stwin_" + "b".repeat(40);
const HOUR = 60 * 60 * 1000;

const NODE = process.execPath;
let w;

before(() => {
  w = mkdtempSync(join(tmpdir(), "morning-just-paid-"));
});

after(() => rmSync(w, { recursive: true, force: true }));

/** A fake plane answering `report` / status with `plan`; it records what it was asked. */
async function plane(plan) {
  const asked = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let parsed = {};
      try { parsed = JSON.parse(body || "{}"); } catch { /* recorded as {} */ }
      asked.push({ url: req.url, action: parsed.action ?? null });
      res.setHeader("Content-Type", "application/json");
      if (req.method === "POST" && req.url === "/report" && parsed.action === "status") {
        res.end(JSON.stringify({ plan }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not served by this fake plane" }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  assert.notEqual(port, 19234, "never the founder's companion port");
  return { base: `http://127.0.0.1:${port}`, asked, close: () => new Promise((r) => server.close(r)) };
}

function envFor(m) {
  return {
    HOME: join(m, "home"),
    MORNING_HOME: join(m, "morning-home"),
    MORNING_CREDENTIAL_STORE: "file",
    PATH: `${join(m, "bin")}:/usr/bin:/bin`,
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    STWIN_PARTICIPANT_SAME_UID: "1",
  };
}

/** Async on purpose: the fake plane lives in this process and must answer while morning waits. */
function morning(m, args) {
  return new Promise((resolve) => {
    const child = spawn(NODE, [BIN, ...args], { env: envFor(m) });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr });
    });
  });
}

function monthKey() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Linked, cached free an hour ago — inside the 24h window — with the free cap used up. */
function machine(name, base) {
  const m = join(w, name);
  for (const d of ["home", "morning-home", "bin", "repo"]) mkdirSync(join(m, d), { recursive: true });
  writeFileSync(join(m, "bin", "claude"), "#!/bin/sh\necho 'claude-fake 1.0'\nexit 0\n");
  chmodSync(join(m, "bin", "claude"), 0o755);
  execFileSync("git", ["init", "-q", join(m, "repo")]);
  // A contract that does not run the --done-when below: ensureInit refuses it.
  writeFileSync(join(m, "repo", "contract.json"), '{"version":1,"outcomes":[]}\n');
  const cachedAt = new Date(Date.now() - HOUR).toISOString();
  execFileSync(NODE, ["--input-type=module", "-e", `
    const { saveCloudConfig, isLinked, cachedCloudPlan } = await import(${JSON.stringify(CLOUD)});
    saveCloudConfig({ token: ${JSON.stringify(TOKEN)}, workspace_id: "ws1", api_base: ${JSON.stringify(base)},
      plan: "free", plan_checked_at: ${JSON.stringify(cachedAt)} });
    if (!isLinked()) throw new Error("fixture: not linked");
    if (cachedCloudPlan().plan !== "free") throw new Error("fixture: plan not cached as free");
  `], { env: envFor(m) });
  writeFileSync(join(m, "morning-home", "state.json"), JSON.stringify({ license: null, runs: { [monthKey()]: 3 } }) + "\n");
  return m;
}

function runsThisMonth(m) {
  return JSON.parse(readFileSync(join(m, "morning-home", "state.json"), "utf8")).runs?.[monthKey()] ?? 0;
}

const RUN = (m) => ["run", "fix it", "--repo", join(m, "repo"), "--executor", "cli://claude-code",
  "--done-when", "npm run lint", "--no-cloud"];

test("`morning run` on a machine whose plane now says pro passes the meter gate", async () => {
  const p = await plane("pro");
  try {
    const m = machine("paid-run", p.base);
    const r = await morning(m, RUN(m));
    assert.notEqual(r.status, null, `killed (signal ${r.signal})`);
    assert.doesNotMatch(r.stderr, /free tier/, `a paying customer was held at the free cap:\n${r.stderr}`);
    assert.match(r.stdout, /◆ Morning run/, `the run never passed the meter gate:\n${r.stderr}`);
    assert.ok(p.asked.some((a) => a.url === "/report" && a.action === "status"), `the plane was never asked: ${JSON.stringify(p.asked)}`);
    // Guards the guard: it stopped where this fixture stops it, after the gate.
    assert.match(r.stderr, /stopped at init/, r.stderr);
    assert.equal(runsThisMonth(m), 3, "a paid run touched the free counter");
  } finally {
    await p.close();
  }
});

test("`morning usage` on that machine says Pro, not 0 left", async () => {
  const p = await plane("pro");
  try {
    const m = machine("paid-usage", p.base);
    const r = await morning(m, ["usage"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Pro — unlimited verified runs/, r.stdout);
    assert.doesNotMatch(r.stdout, /0 left/, r.stdout);
  } finally {
    await p.close();
  }
});

test("control: a plane that still says free still refuses, and the refusal writes nothing", async () => {
  const p = await plane("free");
  try {
    const m = machine("still-free", p.base);
    const r = await morning(m, RUN(m));
    assert.notEqual(r.status, 0, `a free machine at its cap was let through:\n${r.stdout}`);
    assert.match(r.stderr, /free tier: 3 verified runs per month/, r.stderr);
    assert.doesNotMatch(r.stdout, /◆ Morning run/, r.stdout);
    assert.equal(runsThisMonth(m), 3, "a refusal changed the counter");
    const u = await morning(m, ["usage"]);
    assert.match(u.stdout, /Free — 3\/3 runs this month \(0 left\)/, u.stdout);
  } finally {
    await p.close();
  }
});
