#!/usr/bin/env node
/**
 * THE SELF-HOSTED LOOP, WALKED ONCE, WITH A REAL CLAUDE.
 *
 *   node scripts/selfhost/prove-e2e.mjs --repo <checkout> --morning <path/to/morning/bin/morning.js> --out <dir>
 *
 * Run after `npm run selfhost` is up. Against THAT plane (read from
 * .selfhost/plane.json — loopback only, refused otherwise) it:
 *
 *   1. signs the founder in through the office's own /login form (Chromium);
 *   2. registers the checkout's repository with their company;
 *   3. runs `morning connect --api <local functions>` in the checkout and
 *      approves the code on the office's own approval page (Chromium);
 *   4. hires an employee from the roster (`roster_slug`);
 *   5. starts a machine mission on the checkout with the bar {"verifier":"repo-tests"};
 *   6. runs `morning watch --once` — a REAL `claude` (cli://claude-code), on
 *      this machine, with the operator's own Claude login;
 *   7. reads the verdict back three ways — the plane's mission_detail, the
 *      verdicts table (docker exec psql, not the handler), and the office's
 *      mission page in Chromium — and screenshots the office.
 *
 * EXIT 0 only if the verdict row says passed AND the office shows PASS. A run
 * that never reached the model, or a worker that never claimed, is 1 with the
 * step named. This spends real model usage on the operator's subscription.
 *
 * NOT A SANDBOX: the participant runs as this user (STWIN_PARTICIPANT_SAME_UID=1),
 * exactly as SELF-HOST.md describes. MORNING_HOME is a fresh directory under
 * --out, so the worker's link and claim files never touch ~/.morning.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, createWriteStream } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertLoopback, PROJECT_ID } from "./lib.mjs";
import { packageDir } from "../../bin/packages.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STATE = join(ROOT, ".selfhost");

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const REPO = resolve(arg("repo", ""));
const MORNING = resolve(arg("morning", join(packageDir("morning", ROOT), "bin", "morning.js")));
const OUT = resolve(arg("out", join(STATE, "proof")));
const ROSTER_SLUG = arg("roster-slug", "backend-engineer");
const GOAL = arg("goal", "Fix support ticket T-1042 (support/tickets/T-1042-late-fee-day-7.md): with the default "
  + "7-day grace period the late fee is being added on day 7; the help center promises day 8. Fix the billing "
  + "core in app/src so app/test/lateFeeGrace.test.js passes, without editing any test file, and keep every "
  + "other test passing.");

const log = (s) => process.stdout.write(`${s}\n`);
let failed = 0;
function check(label, ok, detail = "") {
  log(`  ${ok ? "✓" : "✗"} ${label}${!ok && detail ? `\n      ${String(detail).slice(0, 600)}` : ""}`);
  if (!ok) failed += 1;
  return ok;
}
function must(label, ok, detail = "") {
  if (!check(label, ok, detail)) {
    log(`\n✗ PROOF STOPPED at: ${label}`);
    process.exit(1);
  }
}

const plane = JSON.parse(readFileSync(join(STATE, "plane.json"), "utf8"));
assertLoopback({ api_url: plane.api_url, functions_url: plane.functions_url, office_url: plane.office_url });
const PASSWORD = readFileSync(join(STATE, "founder-password"), "utf8").trim();
mkdirSync(OUT, { recursive: true });
const MORNING_HOME = join(OUT, "morning-home");
mkdirSync(MORNING_HOME, { recursive: true, mode: 0o700 });

async function post(fn, body, token) {
  const res = await fetch(`${plane.functions_url}/${fn}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, apikey: plane.anon_key, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: json, text };
}

function psql(sql) {
  const r = spawnSync("docker", ["exec", `supabase_db_${PROJECT_ID}`, "psql", "-U", "postgres", "-d", "postgres", "-tAc", sql], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : `ERROR ${r.stderr}`;
}

/** The worker's environment: the operator's (their Claude login resolves from it), minus this session's ids. */
function workerEnv() {
  const env = { ...process.env };
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CLAUDE_CODE_REMOTE_SESSION_ID;
  return {
    ...env,
    MORNING_HOME,
    MORNING_CREDENTIAL_STORE: "file",
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    STWIN_PARTICIPANT_SAME_UID: "1",
  };
}

const { chromium } = await import("playwright");
const executablePath = process.env.SELFHOST_CHROMIUM || undefined;
const browser = await chromium.launch({ executablePath });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

try {
  log(`proof: plane ${plane.functions_url} · office ${plane.office_url} · repo ${REPO}`);
  must("the checkout is a git repository", existsSync(join(REPO, ".git")), REPO);
  must("the worker is on disk", existsSync(MORNING), MORNING);

  /* 1 */
  log("\n1. the founder signs in through the office's /login form");
  await page.goto(`${plane.office_url}/login`, { waitUntil: "networkidle" });
  await page.fill("#email", plane.founder_email);
  await page.click("text=Use password instead");
  await page.fill("#password", PASSWORD);
  await page.click("button:has-text('Sign in')");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
  const token = await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) {
      if (/^sb-.*-auth-token$/.test(k)) {
        try { return JSON.parse(localStorage.getItem(k)).access_token; } catch { /* next */ }
      }
    }
    return null;
  });
  must("the user is signed in and the office holds their session", Boolean(token), page.url());
  await page.screenshot({ path: join(OUT, "01-signed-in.png"), fullPage: true });
  const listed = await post("workspace", { action: "list" }, token);
  const ws = listed.body.workspaces?.[0];
  must("their company is the one `npm run selfhost` opened", ws?.id === plane.workspace_id, listed.text.slice(0, 300));

  /* 2 */
  log("\n2. their repository is registered");
  const origin = spawnSync("git", ["-C", REPO, "remote", "get-url", "origin"], { encoding: "utf8" }).stdout.trim();
  const fullName = origin.replace(/\.git$/, "").split("/").filter(Boolean).slice(-2).join("/").toLowerCase();
  const reg = await post("workspace", { action: "register_repo", full_name: fullName }, token);
  must(`register_repo ${fullName}`, reg.status === 200 && reg.body.ok === true, reg.text.slice(0, 300));

  /* 3 */
  log("\n3. the worker connects to the LOCAL plane, and the user approves it in the office");
  const connect = spawn(process.execPath, [MORNING, "connect", "--api", plane.functions_url, "--no-browser", "--no-tty", "--label", "selfhost-proof"], {
    cwd: REPO, env: workerEnv(), stdio: ["ignore", "pipe", "pipe"],
  });
  let cOut = "";
  connect.stdout.on("data", (d) => { cOut += d; });
  connect.stderr.on("data", (d) => { cOut += d; });
  const codeBy = Date.now() + 60_000;
  let userCode = "";
  while (!userCode && Date.now() < codeBy) {
    userCode = cOut.match(/the code shows\s+(\S+)/)?.[1] || "";
    await new Promise((r) => setTimeout(r, 250));
  }
  must("`morning connect` asked the local plane for a code", Boolean(userCode), cOut.slice(-600));
  const link = cOut.match(/https?:\/\/localhost:\d+\/\S+/)?.[0] || `${plane.office_url}/settings?code=${encodeURIComponent(userCode)}`;
  check("the approval link it printed is the LOCAL office", link.startsWith(plane.office_url), link);
  await page.goto(link, { waitUntil: "networkidle" });
  // The page asks them to check the code against the machine's screen first.
  const codeInput = page.locator("form input").first();
  if (await codeInput.count()) {
    if (!(await codeInput.inputValue())) await codeInput.fill(userCode);
    await page.click("button:has-text('Check code')");
  }
  await page.waitForSelector("text=Approve this machine", { timeout: 60_000 });
  check("the approval page shows the machine's label as it asked", (await page.locator("body").innerText()).includes("selfhost-proof"));
  await page.screenshot({ path: join(OUT, "02-approve-mac.png"), fullPage: true });
  await page.click("button:has-text('Approve this machine')");
  const connected = await new Promise((r) => {
    const t = setTimeout(() => r({ code: "timeout" }), 120_000);
    connect.on("exit", (code) => { clearTimeout(t); r({ code }); });
  });
  writeFileSync(join(OUT, "connect.log"), cOut);
  const linkedTo = cOut.match(/Linked to workspace (\S+)/)?.[1] || "";
  must("`morning connect` stored a machine credential for THEIR company", connected.code === 0 && linkedTo === plane.workspace_id,
    `exit ${connected.code}\n${cOut.slice(-600)}`);
  const cloud = JSON.parse(readFileSync(join(MORNING_HOME, "cloud.json"), "utf8"));
  check("the worker's link points at the local plane, not the hosted one",
    String(cloud.api_base || cloud.api || "") === plane.functions_url, JSON.stringify({ api_base: cloud.api_base, api: cloud.api }));

  /* 4 */
  log(`\n4. the user hires an employee from the roster (${ROSTER_SLUG})`);
  const hire = await post("workspace", {
    action: "hire_agent", display_name: "Noa", department_id: "engineering", role_title: "Backend Engineer",
    roster_slug: ROSTER_SLUG, executor_uri: "cli://claude-code", repo: fullName,
  }, token);
  const agentId = String(hire.body.agent?.id || "");
  must("hire_agent", hire.status === 200 && Boolean(agentId), hire.text.slice(0, 400));
  const agentRow = psql(`select roster_slug || '|' || roster_slug_source from public.agents where id = '${agentId}'`);
  check(`the employee row runs as ${ROSTER_SLUG}, named by the founder`, agentRow === `${ROSTER_SLUG}|founder`, agentRow);

  /* 5 */
  log("\n5. the user gives it a mission");
  const start = await post("workspace", {
    action: "start_machine_mission", goal: GOAL, repo: fullName, agent_id: agentId,
    executor: "cli://claude-code", done_when: { verifier: "repo-tests" },
  }, token);
  const missionId = String(start.body.mission_id || "");
  must("start_machine_mission", start.status === 200 && Boolean(missionId), start.text.slice(0, 400));
  writeFileSync(join(OUT, "mission-id.txt"), `${missionId}\n`);
  const baseSha = spawnSync("git", ["-C", REPO, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();

  /* 6 */
  log("\n6. morning claims it and runs it with the real claude CLI (this takes minutes)");
  const wlog = createWriteStream(join(OUT, "watch.log"));
  const t0 = Date.now();
  const watch = spawn(process.execPath, [MORNING, "watch", "--once", "--repo", REPO, "--interval", "2"], {
    cwd: REPO, env: workerEnv(), stdio: ["ignore", "pipe", "pipe"],
  });
  let wOut = "";
  watch.stdout.on("data", (d) => { wOut += d; wlog.write(d); });
  watch.stderr.on("data", (d) => { wOut += d; wlog.write(d); });
  const watched = await new Promise((r) => {
    const t = setTimeout(() => { try { watch.kill("SIGTERM"); } catch { /* gone */ } r({ code: "timeout" }); }, 45 * 60_000);
    watch.on("exit", (code, signal) => { clearTimeout(t); r({ code, signal }); });
  });
  wlog.end();
  log(`   morning watch --once exited ${watched.code} after ${Math.round((Date.now() - t0) / 1000)}s; last lines:`);
  log(wOut.trim().split("\n").slice(-30).map((l) => `     │ ${l}`).join("\n"));
  check("morning watch finished its one mission (exit 0)", watched.code === 0, `exit ${watched.code} ${watched.signal || ""}`);
  must(`the worker claimed mission ${missionId}`, wOut.includes(`Claimed ${missionId}`), wOut.slice(-800));
  check("…with the executor the mission names (cli://claude-code)", wOut.includes("tool cli://claude-code"), "");
  check("the worker links the finished mission to THIS office, not the hosted one",
    wOut.includes(`Office: ${plane.office_url}/os?view=mission&id=${missionId}`) && !wOut.includes("sessiontwin.ai/app?mission="),
    wOut.split("\n").filter((l) => /Office:|Dashboard:/.test(l)).join(" | "));

  /* 7 */
  log("\n7. the verdict, read three ways");
  const changed = spawnSync("git", ["-C", REPO, "diff", "--name-only", `${baseSha}..HEAD`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  check("the work is a commit that changed app/src and no test file",
    changed.some((f) => f.startsWith("app/src/")) && !changed.some((f) => f.startsWith("app/test/")), JSON.stringify(changed));
  const tests = spawnSync("npm", ["test", "--silent"], { cwd: REPO, encoding: "utf8" });
  check("the repository's own tests pass in the checkout now", tests.status === 0, (tests.stdout + tests.stderr).slice(-400));
  const row = psql(`select passed::text || '|' || unbound::text from public.verdicts where mission_id = '${missionId}' order by created_at desc limit 1`);
  check("the verdicts table (read with psql, not through a handler) holds passed=true, bound", row === "true|false", row);
  const detail = await post("workspace", { action: "mission_detail", mission_id: missionId }, token);
  writeFileSync(join(OUT, "mission-detail.json"), `${JSON.stringify(detail.body, null, 2)}\n`);
  check("mission_detail: verdict_state PASS, read from the verdict row",
    detail.body.verdict_state === "PASS" && detail.body.verdict_state_source === "verdict",
    JSON.stringify({ s: detail.body.verdict_state, src: detail.body.verdict_state_source, r: detail.body.verdict_state_reason }));
  await page.goto(`${plane.office_url}/os?view=mission&id=${encodeURIComponent(missionId)}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(3000);
  const shown = await page.locator("body").innerText();
  writeFileSync(join(OUT, "office-mission.txt"), shown);
  await page.screenshot({ path: join(OUT, "03-office-mission-verdict.png"), fullPage: true });
  check("the office's mission page shows PASS", /\bPASS\b/.test(shown), shown.slice(0, 400));
  await page.goto(`${plane.office_url}/os`, { waitUntil: "networkidle" });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: join(OUT, "04-office-overview.png"), fullPage: true });
} finally {
  await browser.close();
}

log(failed ? `\n✗ ${failed} check(s) failed — see above` : "\n✓ the self-hosted loop closed: founder → company → hire → mission → morning + claude → PASS in the office");
process.exit(failed ? 1 : 0);
