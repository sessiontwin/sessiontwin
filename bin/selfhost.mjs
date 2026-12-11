#!/usr/bin/env node
/**
 * ONE COMMAND: THE WHOLE COMPANY OS ON THIS MACHINE.
 *
 *   npm run selfhost                 # = node bin/selfhost.mjs up
 *   npm run selfhost -- --founder-email you@example.com
 *   npm run selfhost -- --preflight-only    # check this machine, start nothing
 *   npm run selfhost:status
 *   npm run selfhost:down            # stop everything; the company's data is kept
 *   npm run selfhost:reset           # stop everything and delete the local database
 *
 * `up` stands up, in order, and checks each before the next:
 *   1. preflight — Node 22+, npm, git, Docker with a running daemon, Claude Code
 *      (signed in, per `claude auth status`; unreadable is said, not passed),
 *      and the worker (`morning --help` exits 0, on PATH or from the checkout
 *      beside this one).
 *      Anything missing is a refusal that names it and the fix, exit 3, and
 *      nothing is started.
 *   2. a generated Supabase project in .selfhost/project (config.toml written
 *      from the repository's supabase/ tree, the migrations linked, the edge
 *      functions copied), so the repository's own files are never edited;
 *   3. `supabase start` (the CLI via npx, pinned) — Postgres, Auth, PostgREST,
 *      Storage, the API gateway and the edge runtime, in Docker;
 *   4. every migration applied, proved by comparing the database's own
 *      migration table with the files — the sets, not a count;
 *   5. the edge functions served, proved by /functions/v1/health answering
 *      with a reachable database;
 *   6. the founder account (sign-up stays closed — proved by trying it), them
 *      first sign-in, and the company it opens;
 *   7. the office (vite) pointed at the local stack, proved by /login answering;
 *   8. the next steps: connect the worker (`morning connect --api <local>`).
 *
 * Everything this creates is under .selfhost/ and in Docker containers and
 * volumes named `*_sessiontwin-selfhost`. `down` stops the containers and the
 * office it started (by the pid it recorded — never by name); `reset` also
 * deletes the database volume and .selfhost/.
 *
 * WHAT THIS IS NOT: a sandbox. The worker it tells you to connect runs Claude
 * Code as YOU, on YOUR files. SELF-HOST.md says plainly what is isolated and
 * what is not.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync,
  statSync, symlinkSync, writeFileSync, lstatSync, closeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageDir } from "./packages.mjs";
import {
  API_PORT, CLAUDE_SIGNIN_UNCHECKED, DB_PORT, EXCLUDED_CONTAINERS, EXIT, MIN_NODE_MAJOR, PROJECT_ID, SUPABASE_CLI_VERSION,
  assertLoopback, bootFailureCause, claudeSignedIn, dbMajorFromConfig, exposedPorts, exposureWarning, functionNames, lanDecision, functionsEnvText, imagePullAdvice, migrationsAgree,
  nextSteps, officeEnv, parseEnvLines, parsePort, planeUrls, preflightRefusals, remoteSpecifiers, selfhostConfigToml, vendorPlan,
} from "../scripts/selfhost/lib.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const STATE = join(ROOT, ".selfhost");
const PROJECT = join(STATE, "project");
const LOGS = join(STATE, "logs");
const PIDS = join(STATE, "pids.json");
const PLANE = join(STATE, "plane.json");
const SECRETS = join(STATE, "secrets.json");
const PASSWORD_FILE = join(STATE, "founder-password");
const DB_CONTAINER = `supabase_db_${PROJECT_ID}`;
const EDGE_CONTAINER = `supabase_edge_runtime_${PROJECT_ID}`;

const say = (s = "") => process.stdout.write(`${s}\n`);
const rel = (p) => relative(process.cwd(), p) || ".";

class Refusal extends Error {
  constructor(message, code = EXIT.FAILED) {
    super(message);
    this.code = code;
  }
}

/* ── small process helpers ────────────────────────────────────────────── */

function which(cmd, env = process.env) {
  for (const dir of String(env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, cmd);
    try {
      const st = statSync(p);
      if (st.isFile() && (st.mode & 0o111)) return p;
    } catch { /* not here */ }
  }
  return null;
}

/** Run to completion. Output is captured (and logged to `log` when given). */
function run(cmd, args, { cwd = ROOT, env = process.env, timeoutMs = 120_000, log = null, input } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, timeout: timeoutMs, encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  if (log) writeFileSync(log, `$ ${cmd} ${args.join(" ")}\n${out}\n[exit ${r.status ?? r.signal ?? r.error?.code}]\n`, { flag: "a" });
  return { code: r.status, signal: r.signal, error: r.error, stdout: r.stdout || "", stderr: r.stderr || "", out };
}

function tail(text, n = 25) {
  return String(text || "").trim().split("\n").slice(-n).map((l) => `     │ ${l}`).join("\n");
}

function supabaseCmd() {
  // An operator may point at an installed CLI (offline machines); the default
  // is the pinned CLI through npx, which needs nothing installed.
  const bin = String(process.env.SELFHOST_SUPABASE_BIN || "").trim();
  return bin ? { cmd: bin, pre: [] } : { cmd: "npx", pre: ["--yes", `supabase@${SUPABASE_CLI_VERSION}`] };
}

function supabase(args, opts = {}) {
  const { cmd, pre } = supabaseCmd();
  return run(cmd, [...pre, ...args], { timeoutMs: 1_800_000, ...opts });
}

async function fetchJson(url, init = {}, timeoutMs = 30_000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text };
  } catch (e) {
    return { status: 0, json: null, text: String(e?.cause?.code || e?.name || e) };
  } finally {
    clearTimeout(t);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJson(p, fallback = null) {
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fallback; }
}

function writePrivate(p, text) {
  writeFileSync(p, text, { mode: 0o600 });
  chmodSync(p, 0o600);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** The command line of a pid, to be sure a recorded pid is still OUR process. */
function pidCommand(pid) {
  const r = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

/* ── arguments ─────────────────────────────────────────────────────────── */

function parseArgs(argv) {
  const opts = { cmd: "up", founderEmail: "founder@example.com", vendorDeps: false, preflightOnly: false, apiPort: API_PORT, dbPort: DB_PORT, allowLan: false };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith("-")) opts.cmd = rest.shift();
  while (rest.length) {
    const a = rest.shift();
    if (a === "--founder-email") opts.founderEmail = String(rest.shift() || "");
    else if (a.startsWith("--founder-email=")) opts.founderEmail = a.slice("--founder-email=".length);
    else if (a === "--vendor-deps") opts.vendorDeps = true;
    else if (a === "--api-port" || a === "--db-port") {
      try {
        opts[a === "--api-port" ? "apiPort" : "dbPort"] = parsePort(rest.shift(), a);
      } catch (e) {
        throw new Refusal(e.message, EXIT.USAGE);
      }
    }
    else if (a === "--preflight-only") opts.preflightOnly = true;
    else if (a === "--allow-lan") opts.allowLan = true;
    else if (a === "-h" || a === "--help") opts.cmd = "help";
    else throw new Refusal(`unknown argument ${JSON.stringify(a)} — see \`node bin/selfhost.mjs --help\``, EXIT.USAGE);
  }
  if (new Set([opts.apiPort, opts.dbPort, opts.dbPort - 2]).size !== 3) {
    throw new Refusal(`--api-port ${opts.apiPort} and --db-port ${opts.dbPort} collide (the database also uses --db-port minus 2 as its shadow port)`, EXIT.USAGE);
  }
  if (!["up", "down", "reset", "status", "help"].includes(opts.cmd)) {
    throw new Refusal(`unknown command ${JSON.stringify(opts.cmd)} — up, down, reset or status`, EXIT.USAGE);
  }
  return opts;
}

/* ── 1. preflight ──────────────────────────────────────────────────────── */

function probeMachine() {
  const probe = {
    nodeVersion: process.version,
    npm: { found: Boolean(which("npm")) },
    git: { found: Boolean(which("git")) },
    docker: { found: Boolean(which("docker")), daemon: false, detail: "" },
    claude: { found: false, detail: "", signedIn: null },
    morning: { found: false, detail: "" },
  };
  if (probe.docker.found) {
    const r = run("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 20_000 });
    probe.docker.daemon = r.code === 0 && r.stdout.trim() !== "";
    probe.docker.detail = probe.docker.daemon
      ? `server ${r.stdout.trim()}`
      : r.error?.code === "ETIMEDOUT" ? "did not answer within 20s" : `exited ${r.code ?? r.signal}`;
  }
  const claude = which("claude");
  if (claude) {
    const r = run(claude, ["--version"], { timeoutMs: 30_000 });
    probe.claude.found = r.code === 0;
    probe.claude.detail = r.code === 0 ? r.stdout.trim().split("\n")[0] : `\`claude --version\` exited ${r.code ?? r.signal}`;
    // Sign-in: local state only, no model run. Exit code is not trusted; the JSON is.
    if (probe.claude.found) probe.claude.signedIn = claudeSignedIn(run(claude, ["auth", "status", "--json"], { timeoutMs: 30_000 }).stdout);
  }
  // The worker: `morning --help` on PATH, else the checkout beside this one
  // run by path (nextSteps prints that path). Present only if --help exits 0.
  const onPath = which("morning");
  const byPath = morningBin();
  if (onPath) {
    const r = run(onPath, ["--help"], { timeoutMs: 30_000 });
    probe.morning.found = r.code === 0;
    probe.morning.detail = r.code === 0 ? "morning on PATH" : `\`morning --help\` exited ${r.code ?? r.signal}`;
  }
  if (!probe.morning.found && byPath) {
    const r = run(process.execPath, [byPath, "--help"], { timeoutMs: 30_000 });
    probe.morning.found = r.code === 0;
    probe.morning.detail = r.code === 0 ? `morning at ${byPath}` : `${probe.morning.detail ? `${probe.morning.detail}; ` : ""}\`node ${byPath} --help\` exited ${r.code ?? r.signal}`;
  }
  if (!onPath && !byPath) probe.morning.detail = `no \`morning\` on PATH and no ${morningDir()}/bin/morning.js`;
  return probe;
}

function preflight() {
  say("selfhost: preflight — checking this machine before anything is started");
  const probe = probeMachine();
  const refusals = preflightRefusals(probe);
  if (refusals.length) {
    for (const r of refusals) say(`  ✗ ${r.what} — ${r.why}\n    → ${r.fix}`);
    throw new Refusal(`NOT STARTED — ${refusals.length} thing(s) this machine is missing (above). Nothing was created.`, EXIT.MISSING);
  }
  say(`  ✓ node ${process.version} (needs ${MIN_NODE_MAJOR}+) · docker ${probe.docker.detail} · claude ${probe.claude.detail}${probe.claude.signedIn ? " (signed in)" : ""} · ${probe.morning.detail}`);
  if (probe.claude.signedIn !== true) say(CLAUDE_SIGNIN_UNCHECKED);
  return probe;
}

/* ── 2. the generated project ──────────────────────────────────────────── */

function walkFiles(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function emptyDir(dir) {
  // Children only: the edge runtime bind-mounts this directory, and a
  // directory removed and recreated under a live mount is a different inode.
  mkdirSync(dir, { recursive: true });
  for (const e of readdirSync(dir)) rmSync(join(dir, e), { recursive: true, force: true });
}

function secrets() {
  const have = readJson(SECRETS, null);
  if (have?.encryption_secret && have?.social_secret) return have;
  const fresh = {
    encryption_secret: randomBytes(32).toString("base64url"),
    social_secret: randomBytes(32).toString("base64url"),
  };
  writePrivate(SECRETS, `${JSON.stringify(fresh, null, 2)}\n`);
  return fresh;
}

function prepareProject({ founderEmail, vendorDeps, urls, apiPort, dbPort }) {
  say("selfhost: generating the local Supabase project in .selfhost/project");
  mkdirSync(STATE, { recursive: true, mode: 0o700 });
  chmodSync(STATE, 0o700);
  mkdirSync(LOGS, { recursive: true });
  const sb = join(PROJECT, "supabase");
  mkdirSync(sb, { recursive: true });

  const repoConfig = readFileSync(join(ROOT, "supabase", "config.toml"), "utf8");
  const dbMajor = dbMajorFromConfig(repoConfig);

  // Migrations: a link, so the stack applies exactly the repository's files.
  const mig = join(sb, "migrations");
  try { lstatSync(mig); rmSync(mig, { recursive: true, force: true }); } catch { /* absent */ }
  symlinkSync(join(ROOT, "supabase", "migrations"), mig, "dir");

  // Functions: a copy, refreshed on every run (vendoring writes beside them).
  const fnDir = join(sb, "functions");
  emptyDir(fnDir);
  cpSync(join(ROOT, "supabase", "functions"), fnDir, { recursive: true });
  const names = functionNames(readdirSync(fnDir, { withFileTypes: true }).map((e) => ({
    name: e.name, isDirectory: e.isDirectory(), hasIndex: existsSync(join(fnDir, e.name, "index.ts")),
  })));

  writeFileSync(join(sb, "config.toml"), selfhostConfigToml({
    dbMajor, functions: names, officeUrl: urls.officeUrl, apiPort, dbPort, shadowPort: dbPort - 2,
  }));
  const s = secrets();
  writePrivate(join(fnDir, ".env"), functionsEnvText({
    officeUrl: urls.officeUrl, founderEmail, encryptionSecret: s.encryption_secret, socialSecret: s.social_secret,
  }));
  say(`  ✓ ${names.length} edge functions (${names.join(", ")}) · Postgres ${dbMajor} · migrations from supabase/migrations`);

  if (vendorDeps) vendor(fnDir);
  return { names };
}

/**
 * --vendor-deps: serve the functions without downloading code at boot.
 *
 * The functions import supabase-js from esm.sh, exactly as they are deployed.
 * A machine whose Docker containers cannot reach esm.sh (a corporate proxy, an
 * offline laptop) boots none of them. This installs the SAME pinned version
 * from npm on the host, bundles it with the repository's own bundler
 * (rolldown, which vite ships), and maps the esm.sh specifier to that file in
 * a deno.json beside the copied functions. The repository's tree is untouched.
 * The bundle is not byte-identical to what esm.sh serves; SELF-HOST.md says so.
 */
function vendor(fnDir) {
  say("selfhost: --vendor-deps — bundling the functions' remote import locally");
  const sources = walkFiles(fnDir).filter((p) => p.endsWith(".ts")).map((p) => readFileSync(p, "utf8"));
  const plan = vendorPlan(remoteSpecifiers(sources));
  if (!plan.ok) throw new Refusal(`--vendor-deps: ${plan.error}`);
  const rolldownEntry = join(ROOT, "node_modules", "rolldown", "dist", "index.mjs");
  if (!existsSync(rolldownEntry)) throw new Refusal("--vendor-deps needs rolldown (installed with vite by `npm ci`), and node_modules/rolldown is missing");
  const vdir = join(STATE, "vendor");
  mkdirSync(vdir, { recursive: true });
  writeFileSync(join(vdir, "package.json"), '{ "private": true, "type": "module" }\n');
  const inst = run("npm", ["install", "--no-audit", "--no-fund", "--no-save", "--prefix", vdir, `@supabase/supabase-js@${plan.version}`],
    { timeoutMs: 600_000, log: join(LOGS, "vendor.log") });
  if (inst.code !== 0) throw new Refusal(`--vendor-deps: npm could not install @supabase/supabase-js@${plan.version}\n${tail(inst.out)}`);
  const got = readJson(join(vdir, "node_modules", "@supabase", "supabase-js", "package.json"), {})?.version;
  if (got !== plan.version) throw new Refusal(`--vendor-deps: installed supabase-js ${got}, not the pinned ${plan.version}`);
  writeFileSync(join(vdir, "entry.mjs"), 'export * from "@supabase/supabase-js";\n');
  const out = join(fnDir, "_vendor", "supabase-js.mjs");
  mkdirSync(dirname(out), { recursive: true });
  const script = `const { rolldown } = await import(${JSON.stringify(pathToFileURL(rolldownEntry).href)});
const b = await rolldown({ input: ${JSON.stringify(join(vdir, "entry.mjs"))}, platform: "browser", logLevel: "silent" });
await b.write({ file: ${JSON.stringify(out)}, format: "esm", codeSplitting: false });`;
  const b = run(process.execPath, ["--input-type=module", "-e", script], { cwd: vdir, timeoutMs: 300_000, log: join(LOGS, "vendor.log") });
  if (b.code !== 0 || !existsSync(out)) throw new Refusal(`--vendor-deps: bundling supabase-js failed\n${tail(b.out)}`);
  writeFileSync(join(fnDir, "deno.json"), `${JSON.stringify({ imports: { [plan.specifier]: "./_vendor/supabase-js.mjs" } }, null, 2)}\n`);
  say(`  ✓ ${plan.specifier} → .selfhost/project/supabase/functions/_vendor/supabase-js.mjs (npm ${plan.version}, ${Math.round(statSync(out).size / 1024)} KB)`);
}

/* ── 3–5. the stack ────────────────────────────────────────────────────── */

function startStack({ apiPort, dbPort, allowLan }) {
  const log = join(LOGS, "supabase-start.log");
  writeFileSync(log, "");
  // Idempotent: a stack left running by an earlier `up` is stopped first (its
  // data volume is kept), so this run's config and function env are the ones served.
  supabase(["stop", "--project-id", PROJECT_ID], { log, timeoutMs: 300_000 });
  say(`selfhost: starting the local Supabase stack (first run pulls Docker images — several minutes; log: ${rel(log)})`);
  const r = supabase(["start", "--workdir", PROJECT, "-x", EXCLUDED_CONTAINERS.join(",")], { log });
  if (r.code !== 0) {
    const pull = /429 Too Many Requests|Forbidden|failed to pull|ImagePrepullError/.test(r.out);
    const busy = /failed to bind host port [^\s]*:(\d+)\/tcp: address already in use/.exec(r.out);
    if (busy) {
      const which = Number(busy[1]) === apiPort ? "--api-port" : "--db-port";
      throw new Refusal(`\`supabase start\` could not use port ${busy[1]}: something else on this machine already holds it.\n`
        + `  → run again with a free port: npm run selfhost -- ${which} <port>   (api ${apiPort}, db ${dbPort} — the db also uses ${dbPort - 2})`);
    }
    throw new Refusal(`\`supabase start\` failed (exit ${r.code ?? r.signal}):\n${tail(r.out)}`
      + (pull ? imagePullAdvice(process.env.SUPABASE_INTERNAL_IMAGE_REGISTRY) : ""));
  }
  say("  ✓ stack started");
  return reportExposure(allowLan);
}

/**
 * Say, every time, which ports this stack published beyond this machine's
 * loopback — and, without --allow-lan, stop the stack and refuse if any were
 * (lanDecision). The stack WAS up for the seconds between `supabase start`
 * and this check: the CLI cannot be told to bind 127.0.0.1, so a refusal
 * before the start would rest on a guess about Docker's config.
 */
function reportExposure(allowLan) {
  const ps = run("docker", ["ps", "--filter", `name=_${PROJECT_ID}`, "--format", "{{.Names}}\t{{.Ports}}"], { timeoutMs: 30_000 });
  const exposed = exposedPorts(ps.stdout);
  const verdict = lanDecision({ psOk: ps.code === 0, exposed, allowLan });
  for (const line of verdict.lines) say(line);
  if (!verdict.ok) {
    const stop = supabase(["stop", "--project-id", PROJECT_ID], { log: join(LOGS, "supabase-start.log"), timeoutMs: 300_000 });
    if (stop.code !== 0) throw new Refusal(`${verdict.refusal}\n  ✗ BUT \`supabase stop\` failed (exit ${stop.code ?? stop.signal}) — the stack may still be running; run \`npm run selfhost:down\`.`);
    throw new Refusal(verdict.refusal, EXIT.MISSING);
  }
  return ps.code === 0 ? exposed : null;
}

function applyMigrations() {
  const log = join(LOGS, "migrations.log");
  writeFileSync(log, "");
  // A reused volume (an earlier `up`) has the migrations it had then; apply the rest.
  const up = supabase(["migration", "up", "--local", "--workdir", PROJECT], { log, timeoutMs: 600_000 });
  if (up.code !== 0) throw new Refusal(`\`supabase migration up --local\` failed:\n${tail(up.out)}`);
  const files = readdirSync(join(ROOT, "supabase", "migrations")).filter((f) => f.endsWith(".sql"));
  const q = run("docker", ["exec", DB_CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-tAc",
    "select version from supabase_migrations.schema_migrations order by version"], { log });
  if (q.code !== 0) throw new Refusal(`could not read the database's migration table:\n${tail(q.out)}`);
  const verdict = migrationsAgree(files, q.stdout.split("\n"));
  if (!verdict.ok) {
    throw new Refusal(`the database does not hold exactly the repository's migrations (files ${verdict.want}, applied ${verdict.have}; `
      + `missing ${verdict.missing.slice(0, 5).join(", ") || "none"}; extra ${verdict.extra.slice(0, 5).join(", ") || "none"})`);
  }
  say(`  ✓ migrations: all ${verdict.want} files applied — the database's migration table lists exactly those versions`);
}

function stackKeys() {
  const r = supabase(["status", "--workdir", PROJECT, "-o", "env"], { timeoutMs: 120_000 });
  const env = parseEnvLines(r.stdout);
  if (r.code !== 0 || !env.API_URL || !env.ANON_KEY || !env.SERVICE_ROLE_KEY) {
    throw new Refusal(`\`supabase status\` did not report the stack's URL and keys (exit ${r.code}):\n${tail(r.stderr)}`);
  }
  assertLoopback({ API_URL: env.API_URL });
  return env;
}

async function waitForFunctions(urls) {
  say("selfhost: waiting for the edge functions to answer /functions/v1/health");
  const deadline = Date.now() + 180_000;
  let last = null;
  while (Date.now() < deadline) {
    last = await fetchJson(`${urls.functionsUrl}/health`, {}, 60_000);
    if (last.status === 200 && last.json?.ok === true && last.json?.db?.ok === true) {
      say(`  ✓ health: ok, database reachable from the functions (${last.json.db.ms} ms)`);
      return;
    }
    if (/BOOT_ERROR/.test(last.text)) break;
    await sleep(2000);
  }
  const logs = run("docker", ["logs", "--tail", "200", EDGE_CONTAINER], { timeoutMs: 30_000 });
  const cause = bootFailureCause(last?.text, logs.out);
  if (cause?.kind === "import") {
    throw new Refusal(`the edge functions could not boot: the runtime could not download ${cause.url}.\n`
      + "  Docker containers on this machine cannot reach that host (a proxy or firewall). Run again with\n"
      + "    npm run selfhost -- --vendor-deps\n"
      + "  which installs the same pinned package from npm on this machine and serves it locally.");
  }
  throw new Refusal(`/functions/v1/health never answered ok within 180s (last: ${last?.status} ${String(last?.text).slice(0, 200)})\n${tail(logs.out, 15)}`);
}

/* ── 6. founder, sign-up door, company ─────────────────────────────────── */

async function founderAndCompany(keys, urls, founderEmail) {
  say("selfhost: the founder account and their company");
  const email = founderEmail.trim().toLowerCase();
  const admin = { apikey: keys.SERVICE_ROLE_KEY, authorization: `Bearer ${keys.SERVICE_ROLE_KEY}`, "content-type": "application/json" };
  let password = existsSync(PASSWORD_FILE) ? readFileSync(PASSWORD_FILE, "utf8").trim() : "";
  if (!password) {
    password = randomBytes(18).toString("base64url");
    writePrivate(PASSWORD_FILE, `${password}\n`);
  }
  const created = await fetchJson(`${keys.API_URL}/auth/v1/admin/users`, {
    method: "POST", headers: admin, body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (created.status === 200) {
    say(`  ✓ founder account created: ${email}`);
  } else if (created.status === 422 && /email_exists|already/.test(created.text)) {
    // The user exists from an earlier `up`. Make the password file true again.
    const list = await fetchJson(`${keys.API_URL}/auth/v1/admin/users?page=1&per_page=1000`, { headers: admin });
    const user = (list.json?.users || []).find((u) => String(u.email).toLowerCase() === email);
    if (!user) throw new Refusal(`the founder ${email} exists but could not be read back (${list.status})`);
    const put = await fetchJson(`${keys.API_URL}/auth/v1/admin/users/${user.id}`, {
      method: "PUT", headers: admin, body: JSON.stringify({ password }),
    });
    if (put.status !== 200) throw new Refusal(`could not set the founder's password (${put.status} ${put.text.slice(0, 200)})`);
    say(`  ✓ founder account already existed: ${email} (its password set to the one in the password file)`);
  } else {
    throw new Refusal(`could not create the founder account (${created.status} ${created.text.slice(0, 300)})`);
  }

  // THE DOOR IS SHUT, AND THAT IS MEASURED, NOT ASSUMED. Email+password sign-in
  // is on so the user can log in; public sign-up must still be off. If GoTrue lets
  // a stranger make an account, this plane is not the one SELF-HOST.md describes.
  const probeEmail = `signup-probe-${randomBytes(4).toString("hex")}@example.com`;
  const signup = await fetchJson(`${keys.API_URL}/auth/v1/signup`, {
    method: "POST", headers: { apikey: keys.ANON_KEY, "content-type": "application/json" },
    body: JSON.stringify({ email: probeEmail, password: randomBytes(18).toString("base64url") }),
  });
  if (signup.status === 200) {
    throw new Refusal(`public sign-up is OPEN on the local plane (a probe account ${probeEmail} was created) — refusing to continue`);
  }
  say(`  ✓ public sign-up is closed (GoTrue refused a probe sign-up: ${signup.status} ${signup.json?.error_code || signup.json?.msg || ""})`.trimEnd());

  const tok = await fetchJson(`${keys.API_URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: keys.ANON_KEY, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const access = tok.json?.access_token;
  if (tok.status !== 200 || !access) throw new Refusal(`the founder could not sign in (${tok.status} ${tok.text.slice(0, 200)})`);
  const list = await fetchJson(`${urls.functionsUrl}/workspace`, {
    method: "POST",
    headers: { authorization: `Bearer ${access}`, apikey: keys.ANON_KEY, "content-type": "application/json" },
    body: JSON.stringify({ action: "list" }),
  }, 60_000);
  const ws = list.json?.workspaces?.[0];
  if (list.status !== 200 || !ws?.id) throw new Refusal(`them first sign-in did not open a company (${list.status} ${list.text.slice(0, 300)})`);
  say(`  ✓ their sign-in reaches their company: ${ws.name || "(unnamed)"} · ${ws.id} · plan ${ws.plan}`);
  return { email, workspace: ws };
}

/* ── 7. the office ─────────────────────────────────────────────────────── */

async function startOffice(keys, urls) {
  stopOffice({ quiet: true });
  if (!existsSync(join(ROOT, "node_modules", "vite"))) {
    say("selfhost: installing the office's dependencies (npm ci)");
    const r = run("npm", ["ci", "--no-audit", "--no-fund"], { timeoutMs: 900_000, log: join(LOGS, "npm-ci.log") });
    if (r.code !== 0) throw new Refusal(`npm ci failed:\n${tail(r.out)}`);
  }
  const env = { ...process.env, ...officeEnv({ apiUrl: urls.apiUrl, functionsUrl: urls.functionsUrl, anonKey: keys.ANON_KEY }) };
  const log = join(LOGS, "office.log");
  const fd = openSync(log, "w");
  const child = spawn(process.execPath, [join(ROOT, "node_modules", "vite", "bin", "vite.js"), "--port", String(new URL(urls.officeUrl).port), "--strictPort"], {
    cwd: ROOT, env, detached: true, stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  child.unref();
  writeFileSync(PIDS, `${JSON.stringify({ office: child.pid }, null, 2)}\n`);
  say(`selfhost: starting the office (vite, pid ${child.pid}; log: ${rel(log)})`);
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (!pidAlive(child.pid)) throw new Refusal(`the office exited during start:\n${tail(readFileSync(log, "utf8"))}`);
    const r = await fetchJson(`${urls.officeUrl}/login`, {}, 10_000);
    if (r.status === 200 && /<div id="root"|<script/.test(r.text)) {
      say(`  ✓ office answering at ${urls.officeUrl}/login`);
      return child.pid;
    }
    await sleep(1000);
  }
  throw new Refusal(`the office did not answer ${urls.officeUrl}/login within 90s:\n${tail(readFileSync(log, "utf8"))}`);
}

function stopOffice({ quiet = false } = {}) {
  const pids = readJson(PIDS, {});
  const pid = Number(pids?.office);
  if (!pidAlive(pid)) return false;
  // Only the process THIS command started: a reused pid that is not our vite is left alone.
  if (!/vite/.test(pidCommand(pid))) {
    if (!quiet) say(`  · pid ${pid} is no longer the office this command started — left alone`);
    return false;
  }
  try { process.kill(-pid, "SIGTERM"); } catch { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
  if (!quiet) say(`  ✓ office stopped (pid ${pid})`);
  return true;
}

/** The morning checkout used by path: SESSIONTWIN_MORNING_DIR, else packages/morning in this repository. */
function morningDir() {
  return process.env.SESSIONTWIN_MORNING_DIR ? resolve(process.env.SESSIONTWIN_MORNING_DIR) : packageDir("morning", ROOT);
}

function morningBin() {
  const p = join(morningDir(), "bin", "morning.js");
  return existsSync(p) ? p : null;
}

/* ── commands ──────────────────────────────────────────────────────────── */

async function up(opts) {
  preflight();
  if (opts.preflightOnly) {
    say("preflight: ok — nothing was started (--preflight-only)");
    return EXIT.OK;
  }
  const urls = planeUrls({ apiPort: opts.apiPort });
  prepareProject({ founderEmail: opts.founderEmail, vendorDeps: opts.vendorDeps, urls, apiPort: opts.apiPort, dbPort: opts.dbPort });
  const exposed = startStack(opts);
  applyMigrations();
  const keys = stackKeys();
  await waitForFunctions(urls);
  const founder = await founderAndCompany(keys, urls, opts.founderEmail);
  const officePid = await startOffice(keys, urls);
  writeFileSync(PLANE, `${JSON.stringify({
    started_at: new Date().toISOString(),
    api_url: urls.apiUrl,
    functions_url: urls.functionsUrl,
    office_url: urls.officeUrl,
    anon_key: keys.ANON_KEY,
    founder_email: founder.email,
    workspace_id: founder.workspace.id,
    office_pid: officePid,
    supabase_cli: SUPABASE_CLI_VERSION,
    vendored_deps: opts.vendorDeps,
    ports_on_all_interfaces: exposed ? exposed.map((e) => e.hostPort) : null,
    project_id: PROJECT_ID,
  }, null, 2)}\n`);
  for (const line of nextSteps({
    officeUrl: urls.officeUrl, functionsUrl: urls.functionsUrl, founderEmail: founder.email,
    passwordFile: rel(PASSWORD_FILE), morningBin: morningBin(),
  })) say(line);
  return EXIT.OK;
}

function down({ reset = false } = {}) {
  say(`selfhost: ${reset ? "reset" : "down"}`);
  stopOffice();
  if (which("docker")) {
    const args = ["stop", "--project-id", PROJECT_ID, ...(reset ? ["--no-backup"] : [])];
    const r = supabase(args, { timeoutMs: 300_000 });
    if (r.code !== 0) throw new Refusal(`\`supabase ${args.join(" ")}\` failed:\n${tail(r.out)}`);
    say(reset ? "  ✓ stack stopped and its database volume deleted" : "  ✓ stack stopped (the database volume is kept — `npm run selfhost` brings it back)");
  } else {
    say("  · docker is not on PATH — no stack to stop");
  }
  if (reset) {
    rmSync(STATE, { recursive: true, force: true });
    say("  ✓ .selfhost/ removed (founder password, secrets, logs, generated project)");
  }
  return EXIT.OK;
}

async function status() {
  const plane = readJson(PLANE, null);
  if (!plane) {
    say("selfhost: not started here (no .selfhost/plane.json) — run `npm run selfhost`");
    return EXIT.FAILED;
  }
  const containers = which("docker")
    ? run("docker", ["ps", "--filter", `name=_${PROJECT_ID}`, "--format", "{{.Names}}\t{{.Status}}"]).stdout.trim()
    : "";
  const health = await fetchJson(`${plane.functions_url}/health`, {}, 10_000);
  const office = await fetchJson(`${plane.office_url}/login`, {}, 10_000);
  say(`selfhost: started ${plane.started_at}`);
  say(`  containers  ${containers ? `\n${containers.split("\n").map((l) => `    ${l}`).join("\n")}` : "none running"}`);
  say(`  functions   ${plane.functions_url} → health ${health.status === 200 && health.json?.ok ? "ok" : `NOT ok (${health.status})`}`);
  say(`  office      ${plane.office_url} → ${office.status === 200 ? "answering" : `NOT answering (${office.status})`}`);
  say(`  founder     ${plane.founder_email} · company ${plane.workspace_id}`);
  const ok = health.status === 200 && health.json?.ok === true && office.status === 200;
  return ok ? EXIT.OK : EXIT.FAILED;
}

const HELP = `npm run selfhost [-- options]      the whole Company OS on this machine
  up (default)   preflight, local Supabase stack, migrations, functions, founder, office
    --founder-email <addr>   the founder account to create (default founder@example.com)
    --vendor-deps            serve the functions without downloading code at boot (see SELF-HOST.md)
    --api-port <n>           the local API's port (default ${API_PORT}); the worker connects to it
    --db-port <n>            the local database's port (default ${DB_PORT}; n-2 is used too)
    --preflight-only         check this machine and start nothing
    --allow-lan              go on even if Docker publishes the API and database beyond this machine
                             (without it, \`up\` stops the stack and refuses when it finds them on 0.0.0.0)
  status         what is running
  down           stop the office and the stack; keep the data
  reset          stop everything and delete the local database and .selfhost/`;

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
    if (opts.cmd === "help") { say(HELP); return EXIT.OK; }
    if (opts.cmd === "up") return await up(opts);
    if (opts.cmd === "down") return down();
    if (opts.cmd === "reset") return down({ reset: true });
    if (opts.cmd === "status") return await status();
  } catch (e) {
    const code = e instanceof Refusal ? e.code : EXIT.FAILED;
    process.stderr.write(`\n✗ selfhost: ${e?.message || e}\n`);
    if (opts?.cmd === "up" && code === EXIT.FAILED) {
      process.stderr.write("  Whatever did start is still running; `npm run selfhost:down` stops it.\n");
    }
    return code;
  }
  return EXIT.FAILED;
}

process.exitCode = await main();
