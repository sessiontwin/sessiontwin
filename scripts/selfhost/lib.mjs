/**
 * The pure half of `npm run selfhost` (bin/selfhost.mjs).
 *
 * Everything here is a decision with no side effect, so each one can be
 * watched refusing in a unit test (test/a-self-hosted-office-*.test.js). The
 * CLI does the I/O and asks these functions what to do with what it saw.
 *
 * THE ONE RULE ACROSS THIS FILE: a self-hosted plane is loopback or it is not
 * started. Every URL this file hands to the office, the edge functions or the
 * worker is checked by `assertLoopback`, because the repository's own defaults
 * (vite.config.js's dev proxy, morning's DEFAULT_API_BASE) point at the hosted
 * product, and a self-host that quietly talked to it would be the worst
 * possible failure of a command whose whole promise is "on your machine".
 */

/** The Supabase CLI this command was proven with, end to end (SELF-HOST.md). */
export const SUPABASE_CLI_VERSION = "2.122.0";

/** Node major the repository declares in package.json `engines`. */
export const MIN_NODE_MAJOR = 22;

/** Where the office (vite dev server) listens — vite.config.js `server.port`. */
export const OFFICE_PORT = 8787;

/** Local stack ports. Kept on the Supabase CLI defaults on purpose. */
export const API_PORT = 54321;
export const DB_PORT = 54322;
export const SHADOW_PORT = 54320;

/** The docker project id of the self-hosted stack; containers are supabase_<svc>_<this>. */
export const PROJECT_ID = "sessiontwin-selfhost";

/**
 * Containers the office does not use. `-x` keeps them from being started; the
 * matching `enabled = false` in the generated config keeps the CLI from even
 * pulling their images (measured 2026-10-24: `-x realtime` alone still pulled
 * realtime's 559 MB image before starting).
 */
export const EXCLUDED_CONTAINERS = [
  "studio", "realtime", "imgproxy", "mailpit", "postgres-meta", "vector", "logflare", "supavisor",
];

/** Exit codes. A refusal is never 0; a usage error is never read as a run. */
export const EXIT = Object.freeze({
  OK: 0,
  FAILED: 1, // a step ran and did not hold
  USAGE: 2,
  MISSING: 3, // the machine lacks something this needs; nothing was started
});

/** "v22.22.0" → 22; anything unparseable → NaN (and NaN must refuse, not pass). */
export function nodeMajor(version) {
  const m = /^v?(\d+)\./.exec(String(version ?? "").trim());
  return m ? Number(m[1]) : Number.NaN;
}

/**
 * What the machine is missing, as refusals a person can act on.
 *
 * `probe` is what the CLI observed:
 *   { nodeVersion, docker: {found, daemon, detail}, claude: {found, detail}, git: {found}, npm: {found},
 *     morning: {found, detail} }
 * `morning.found` is true only when `morning --help` exited 0 (on PATH, or
 * the checkout beside this repository run by path) — SELF-HOST.md's "What you
 * need" table names that check, and the test grades the table against this.
 * An unknown value is a refusal: `Number.isFinite` guards the Node check so a
 * NaN major cannot slip through `>=` (rule 11: `x >= NaN` is false, and
 * `!(x < MIN)` with NaN is true — the second form would PASS on garbage).
 */
export function preflightRefusals(probe) {
  const out = [];
  const major = nodeMajor(probe?.nodeVersion);
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    out.push({
      what: "node",
      why: `Node ${MIN_NODE_MAJOR} or newer is required; this is ${probe?.nodeVersion || "unknown"}.`,
      fix: `Install Node ${MIN_NODE_MAJOR}+ (https://nodejs.org) and run this again.`,
    });
  }
  if (!probe?.npm?.found) {
    out.push({ what: "npm", why: "npm is not on PATH.", fix: "Install Node with npm (it ships with Node)." });
  }
  if (!probe?.git?.found) {
    out.push({ what: "git", why: "git is not on PATH; the worker runs missions in git checkouts.", fix: "Install git." });
  }
  if (!probe?.docker?.found) {
    out.push({
      what: "docker",
      why: "Docker is not installed (no `docker` on PATH). The local plane is Supabase, which runs in Docker.",
      fix: "Install Docker Desktop (macOS/Windows) or Docker Engine (Linux), start it, and run this again.",
    });
  } else if (probe.docker.daemon !== true) {
    out.push({
      what: "docker",
      why: `Docker is installed but its daemon is not answering (\`docker info\` ${probe.docker.detail || "failed"}).`,
      fix: "Start Docker Desktop, or on Linux `sudo systemctl start docker` (or `sudo dockerd &`), then run this again.",
    });
  }
  if (!probe?.claude?.found) {
    out.push({
      what: "claude",
      why: "Claude Code is not on PATH (`claude`). Your employees run as Claude Code on this machine, with your subscription.",
      fix: "Install Claude Code (npm install -g @anthropic-ai/claude-code), sign in once with `claude`, and run this again.",
    });
  }
  if (probe?.claude?.found && probe.claude.signedIn === false) {
    out.push({
      what: "claude",
      why: "Claude Code is installed but not signed in (`claude auth status` says loggedIn: false). Your employees run as Claude Code on this machine, with your subscription.",
      fix: "Sign in once (`claude auth login`, or run `claude`), check with `claude auth status`, and run this again.",
    });
  }
  if (probe?.morning?.found !== true) {
    out.push({
      what: "morning",
      why: `the worker \`morning\` is not on PATH and the morning package of this repository (packages/morning) does not answer (${probe?.morning?.detail || "`morning --help` was not run"}). It runs the missions.`,
      fix: "Get the worker (SELF-HOST.md, \"Get the worker\"): install its dependencies only — `npm ci --prefix packages/morning` — and run this again; the preflight runs it from there as `node packages/morning/bin/morning.js` (SESSIONTWIN_MORNING_DIR names another place). No `npm link` needed: it fails with EACCES (exit 243) unless your user owns npm's global folder.",
    });
  }
  return out;
}

/**
 * Claude Code's sign-in, from the stdout of `claude auth status --json`: true,
 * false, or null when that output is not the JSON it prints (an older Claude
 * Code without the command, or anything else) — null is "not checked", never
 * "signed in". The command reads local state and runs no model.
 */
export function claudeSignedIn(stdout) {
  try {
    const v = JSON.parse(String(stdout ?? "").trim())?.loggedIn;
    return typeof v === "boolean" ? v : null;
  } catch {
    return null;
  }
}

/** The preflight line for a sign-in `claudeSignedIn` could not read. */
export const CLAUDE_SIGNIN_UNCHECKED = "  · claude sign-in: NOT checked (`claude auth status --json` gave no answer this command can read) — check it yourself: `claude auth status`";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** True only for http(s)://127.0.0.1|localhost|[::1] URLs. */
export function isLoopbackUrl(raw) {
  try {
    const u = new URL(String(raw));
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Throws, naming the value, unless every given URL is loopback. */
export function assertLoopback(named) {
  for (const [name, value] of Object.entries(named)) {
    if (!isLoopbackUrl(value)) {
      throw new Error(`refusing to start: ${name} is ${JSON.stringify(value)}, which is not this machine — a self-hosted plane is loopback only`);
    }
  }
  return true;
}

/**
 * The URLs of a self-hosted plane, derived from the ports and nothing else.
 * The office is reached as `localhost` because that is the origin GoTrue's
 * redirect allowlist and the plane's SITE_URL name; the API as 127.0.0.1
 * because that is what `supabase status` prints and what morning's loopback
 * check (lib/companion.js isAllowedRedeemBase) admits.
 */
export function planeUrls({ apiPort = API_PORT, officePort = OFFICE_PORT } = {}) {
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const urls = {
    apiUrl,
    functionsUrl: `${apiUrl}/functions/v1`,
    officeUrl: `http://localhost:${officePort}`,
  };
  assertLoopback(urls);
  return urls;
}

/** The office's build-time environment (read by src/lib/supabase-os-client.js). */
export function officeEnv({ apiUrl, functionsUrl, anonKey }) {
  assertLoopback({ VITE_SUPABASE_URL: apiUrl, VITE_SUPABASE_FUNCTIONS_URL: functionsUrl });
  if (!String(anonKey || "").trim()) throw new Error("refusing to start the office: the local stack reported no anon key");
  return {
    VITE_SUPABASE_URL: apiUrl,
    VITE_SUPABASE_ANON_KEY: String(anonKey).trim(),
    VITE_SUPABASE_FUNCTIONS_URL: functionsUrl,
    // vite.config.js proxies /functions/v1 for `npm run dev`; without this it
    // proxies to the hosted plane. The office uses the absolute URL above and
    // never reaches the proxy, but a relative call must not leave the machine.
    SESSIONTWIN_DEV_PLANE_URL: apiUrl,
    // E1 (2026-10-29): this office never hands the operator's service bearer
    // (~/.morning/sessiontwin-service.env) to a browser, and a signed-out /os
    // lands on /login — scripts/dev-plane.mjs (localLiveInject) refuses /__local_live for it
    // whatever the operator's shell exported.
    SESSIONTWIN_SELFHOST_OFFICE: "1",
  };
}

/**
 * The edge functions' environment (`supabase/functions/.env` in the generated
 * project). No production value appears here; SITE_URL is the local office,
 * which is where `morning connect`'s approval link points.
 */
export function functionsEnvText({ officeUrl, founderEmail, encryptionSecret, socialSecret }) {
  assertLoopback({ SITE_URL: officeUrl });
  const email = String(founderEmail || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error(`founder email ${JSON.stringify(founderEmail)} is not an email address`);
  for (const [k, v] of Object.entries({ encryptionSecret, socialSecret })) {
    if (String(v || "").length < 32) throw new Error(`${k} must be at least 32 characters`);
  }
  return [
    "# Generated by `npm run selfhost` — local plane only. Regenerated on every run.",
    `SITE_URL=${officeUrl}`,
    "INVITE_ONLY=1",
    `SIGNUP_ADMIN_EMAILS=${email}`,
    `ENCRYPTION_SECRET=${encryptionSecret}`,
    `SOCIAL_ACCOUNT_SECRET=${socialSecret}`,
    "",
  ].join("\n");
}

/** `major_version = 15` out of the repository's supabase/config.toml, or NaN. */
export function dbMajorFromConfig(toml) {
  const db = /\[db\]([\s\S]*?)(?:\n\[|$)/.exec(String(toml || ""));
  const m = db && /^\s*major_version\s*=\s*(\d+)\s*$/m.exec(db[1]);
  return m ? Number(m[1]) : Number.NaN;
}

/**
 * The generated supabase/config.toml for the self-hosted project.
 *
 * Differences from the repository's own config, each on purpose:
 *   · project_id — its own containers and volumes, so a developer's
 *     `supabase start` in the repository and this stack never share a database;
 *   · realtime / studio / inbucket off — not used by the office (see EXCLUDED_CONTAINERS);
 *   · email + password sign-in ON, public sign-up still OFF ([auth] enable_signup
 *     = false): the founder account is created by this command through the admin
 *     API, and nobody can create an account by calling GoTrue;
 *   · every function served with verify_jwt = false, exactly as
 *     `npm run deploy:supabase` deploys them (`--no-verify-jwt`) — each handler
 *     authenticates the caller itself (_shared/auth.ts).
 */
/**
 * A port named on the command line (`--api-port`, `--db-port`): an integer in
 * the unprivileged range, or a refusal. NaN, "", 0 and 80 are refusals, not
 * defaults — a port that silently fell back would start the stack somewhere
 * the operator did not ask for.
 */
export function parsePort(raw, name) {
  const s = String(raw ?? "").trim();
  const n = /^\d+$/.test(s) ? Number(s) : Number.NaN;
  if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new Error(`${name} must be a port number from 1024 to 65535, not ${JSON.stringify(raw)}`);
  return n;
}

export function selfhostConfigToml({ dbMajor, functions, officeUrl, apiPort = API_PORT, dbPort = DB_PORT, shadowPort = SHADOW_PORT }) {
  if (!Number.isInteger(dbMajor)) throw new Error("the repository's supabase/config.toml names no [db] major_version");
  const ports = [apiPort, dbPort, shadowPort];
  ports.forEach((p, i) => parsePort(p, ["api port", "db port", "shadow port"][i]));
  if (new Set(ports).size !== ports.length) throw new Error(`the api, db and shadow ports must differ (${ports.join(", ")})`);
  if (!Array.isArray(functions) || functions.length === 0) throw new Error("no edge functions found to serve");
  assertLoopback({ site_url: officeUrl });
  const lines = [
    "# Generated by `npm run selfhost` from the repository's supabase/ tree. Do not edit;",
    "# it is rewritten on every run. See SELF-HOST.md.",
    `project_id = "${PROJECT_ID}"`,
    "",
    "[api]",
    "enabled = true",
    `port = ${apiPort}`,
    'schemas = ["public", "graphql_public"]',
    'extra_search_path = ["public", "extensions"]',
    "max_rows = 1000",
    "",
    "[db]",
    `port = ${dbPort}`,
    `shadow_port = ${shadowPort}`,
    `major_version = ${dbMajor}`,
    "",
    "[db.pooler]",
    "enabled = false",
    "",
    "[db.seed]",
    "enabled = false",
    "",
    "[realtime]",
    "enabled = false",
    "",
    "[studio]",
    "enabled = false",
    "",
    "[inbucket]",
    "enabled = false",
    "",
    "[storage]",
    "enabled = true",
    "",
    "[auth]",
    "enabled = true",
    `site_url = "${officeUrl}"`,
    `additional_redirect_urls = ["${officeUrl}", "${officeUrl}/login"]`,
    "jwt_expiry = 3600",
    "enable_signup = false",
    "",
    "[auth.email]",
    "enable_signup = true",
    "enable_confirmations = false",
    "",
    "[edge_runtime]",
    "enabled = true",
    "",
    "[analytics]",
    "enabled = false",
    "",
  ];
  for (const fn of [...functions].sort()) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(fn)) throw new Error(`function name ${JSON.stringify(fn)} is not a function directory name`);
    lines.push(`[functions.${fn}]`, "verify_jwt = false", "");
  }
  return lines.join("\n");
}

/** Function directories: every child of supabase/functions that has index.ts and does not start with `_`. */
export function functionNames(entries) {
  return entries
    .filter((e) => e.isDirectory && !e.name.startsWith("_") && !e.name.startsWith(".") && e.hasIndex)
    .map((e) => e.name)
    .sort();
}

/** Remote import specifiers (https:/npm:/jsr:) found in the given sources, sorted and unique. */
export function remoteSpecifiers(sources) {
  const found = new Set();
  const re = /(?:from|import)\s*\(?\s*["']((?:https?:\/\/|npm:|jsr:)[^"']+)["']/g;
  for (const text of sources) {
    for (const m of String(text).matchAll(re)) found.add(m[1]);
  }
  return [...found].sort();
}

/**
 * `--vendor-deps` can stand in for exactly one shape of remote import: esm.sh's
 * supabase-js at a pinned version. Anything else is refused by name rather than
 * left for the edge runtime to fail on at the first request.
 */
export function vendorPlan(specifiers) {
  const supa = [];
  const other = [];
  for (const s of specifiers) {
    const m = /^https:\/\/esm\.sh\/@supabase\/supabase-js@(\d+\.\d+\.\d+)$/.exec(s);
    if (m) supa.push({ specifier: s, version: m[1] });
    else other.push(s);
  }
  if (other.length) return { ok: false, error: `--vendor-deps cannot vendor ${other.join(", ")}` };
  if (supa.length !== 1) return { ok: false, error: `expected exactly one pinned supabase-js import, found ${supa.length}` };
  return { ok: true, ...supa[0] };
}

/**
 * The edge runtime could not download a module (a firewall, a proxy, no
 * network inside Docker). Read from a health response body and the runtime's
 * log — the first is what a caller sees, the second names the URL.
 */
export function bootFailureCause(healthBody, logText) {
  const body = String(healthBody || "");
  const log = String(logText || "");
  if (!/BOOT_ERROR|worker boot error|InvalidWorkerCreation/.test(body + log)) return null;
  const imp = /Import '([^']+)' failed/.exec(log);
  if (imp) return { kind: "import", url: imp[1] };
  return { kind: "boot", url: null };
}

/**
 * The migrations the database says it applied, against the files on disk.
 * Equal sets or a refusal naming the difference — never a count alone, which a
 * missing file plus an extra row would satisfy.
 */
export function migrationsAgree(files, appliedVersions) {
  const want = new Set(files.map((f) => String(f).split("_")[0]).filter(Boolean));
  const have = new Set(appliedVersions.map((v) => String(v).trim()).filter(Boolean));
  const missing = [...want].filter((v) => !have.has(v)).sort();
  const extra = [...have].filter((v) => !want.has(v)).sort();
  return { ok: want.size > 0 && missing.length === 0 && extra.length === 0, want: want.size, have: have.size, missing, extra };
}

/** Parse `supabase status -o env` output into an object (KEY="value" lines). */
export function parseEnvLines(text) {
  const out = {};
  for (const line of String(text || "").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** The lines printed at the end of a successful `up`: what to do next, in order. */
export function nextSteps({ officeUrl, functionsUrl, founderEmail, passwordFile, morningBin }) {
  const morning = morningBin ? `node ${JSON.stringify(morningBin).slice(1, -1)}` : "morning";
  return [
    "",
    "Your Company OS is running on this machine.",
    "",
    `  1. Open the office     ${officeUrl}/login`,
    `     sign in as          ${founderEmail}`,
    `     password            in ${passwordFile} (readable only by you)`,
    "",
    "  2. Connect the worker — in a git checkout of the repository your employees will work on:",
    ...(morningBin ? [] : ["       (the worker: `npm ci --prefix packages/morning`, then run it as `node packages/morning/bin/morning.js` in place of `morning` — no `npm link` needed; SELF-HOST.md, \"Get the worker\")"]),
    `       ${morning} connect --api ${functionsUrl}`,
    "     it prints a code; approve it in the office (the link it prints opens the approval page).",
    "",
    "  3. Hire an employee and give it a mission in the office, then start the worker:",
    `       STWIN_ALLOW_SAME_UID_PARTICIPANT=1 STWIN_PARTICIPANT_SAME_UID=1 ${morning} watch`,
    "     it claims the mission, runs it with Claude Code on your subscription, and the",
    "     verdict and receipt appear in the office. Those two variables say, on purpose, that",
    "     Claude Code runs as YOUR user and can read your files — see SELF-HOST.md, Security.",
    "",
    "  Stop:   npm run selfhost:down    (keeps your company's data)",
    "  Reset:  npm run selfhost:reset   (deletes the local database and everything in .selfhost/)",
    "",
  ];
}

/** The registry the Supabase CLI pulls from when SUPABASE_INTERNAL_IMAGE_REGISTRY is unset. */
export const IMAGE_REGISTRY_DEFAULT = "public.ecr.aws";
const IMAGE_REGISTRY_FALLBACKS = ["docker.io", "mirror.gcr.io"];

/**
 * What `npm run selfhost` says after `supabase start` failed to pull an image.
 * `registry` is SUPABASE_INTERNAL_IMAGE_REGISTRY as the command saw it.
 *
 * It names the registry that was tried, and suggests only one that was NOT:
 * on the 2026-10-29 stranger walk Docker Hub answered 429 with
 * `SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io` already set, and the refusal
 * recommended docker.io again. The order is docker.io, then mirror.gcr.io
 * (Google's Docker Hub cache — the path that worked that day, which needs two
 * re-tags first; SELF-HOST.md "If something goes wrong" has them).
 */
export function imagePullAdvice(registry) {
  const set = String(registry ?? "").trim();
  const tried = set ? set.toLowerCase() : IMAGE_REGISTRY_DEFAULT;
  const lines = [set
    ? `\n  → Docker could not pull an image from ${set} (SUPABASE_INTERNAL_IMAGE_REGISTRY=${set} was set).`
    : `\n  → Docker could not pull an image from the default registry, ${IMAGE_REGISTRY_DEFAULT}.`];
  const next = IMAGE_REGISTRY_FALLBACKS.find((r) => r !== tried);
  lines.push(`\n    If it is blocked or rate-limited here, run again with another registry:`
    + `\n    SUPABASE_INTERNAL_IMAGE_REGISTRY=${next} npm run selfhost`);
  if (next === "mirror.gcr.io") {
    lines.push("\n    Through mirror.gcr.io, two images were pulled under their upstream names and re-tagged"
      + "\n    first (measured 2026-10-29); SELF-HOST.md, \"If something goes wrong\", has the lines.");
  }
  return lines.join("");
}

/** What `up` says when {@link exposedPorts} found any: the ports, the risk, and the fix. */
export function exposureWarning(exposed) {
  return [
    `  ⚠ Docker published ${exposed.map((e) => `${e.hostPort}`).join(", ")} on ALL network interfaces (${exposed[0].bind}), not only this machine:`,
    "    another machine on your network can reach the API and the database (whose password is `postgres`)",
    "    unless a firewall stops it. To keep them on this machine, add to Docker's daemon.json",
    "      \"default-network-opts\": {\"bridge\": {\"com.docker.network.bridge.host_binding_ipv4\": \"127.0.0.1\"}}",
    "    (Docker Desktop: Settings → Docker Engine), restart Docker, then `npm run selfhost:down` and run this again —",
    "    the stack's network takes the setting only when it is made anew. \"ip\": \"127.0.0.1\" alone is not enough:",
    "    it covers only Docker's default bridge, and the Supabase CLI makes a network of its own. See SELF-HOST.md.",
  ];
}

/**
 * Whether `up` may go on once the stack is up, from what `docker ps` showed.
 * The Supabase CLI has no bind-address setting and this repository does not
 * own the Docker daemon's, so a stack on 0.0.0.0 cannot be prevented from
 * here; it can only be refused. Without --allow-lan, ports on every interface
 * — or bindings that could not be read — stop `up`: the caller stops the
 * stack (data kept) and exits. `psOk` false is not loopback: unknown is refused.
 */
export function lanDecision({ psOk, exposed = [], allowLan = false }) {
  const retry = "      npm run selfhost -- --allow-lan   (to accept other machines on your network reaching them)";
  if (psOk !== true) {
    if (allowLan) return { ok: true, lines: ["  ⚠ could not read the containers' port bindings (`docker ps` failed) — whether the stack is reachable from other machines is UNKNOWN (--allow-lan: going on)"] };
    return {
      ok: false,
      lines: ["  ✗ could not read the containers' port bindings (`docker ps` failed) — whether the API and the database are reachable from other machines is UNKNOWN"],
      refusal: "NOT STARTED — the stack's ports could not be shown to be bound to this machine only, so the stack was stopped (its data is kept).\n"
        + "  → find why `docker ps` fails here and run `npm run selfhost` again, or, knowing the ports may be open to your network:\n" + retry,
    };
  }
  if (!exposed.length) return { ok: true, lines: ["  ✓ every published port is bound to this machine's loopback only"] };
  if (allowLan) return { ok: true, lines: [...exposureWarning(exposed), "    --allow-lan was given: going on with these ports open beyond this machine."] };
  return {
    ok: false,
    lines: exposureWarning(exposed),
    refusal: `NOT STARTED — Docker published ${exposed.map((e) => e.hostPort).join(", ")} on all network interfaces, so the stack was stopped (its data is kept).\n`
      + "  → make Docker bind them to 127.0.0.1 (the ⚠ above says how) and run `npm run selfhost` again, or:\n" + retry,
  };
}

/**
 * Ports Docker published on EVERY interface, out of `docker ps --format
 * '{{.Names}}\t{{.Ports}}'`. The Supabase CLI has no bind-address setting, so
 * a Docker daemon on its default config publishes the database (password
 * `postgres`) on 0.0.0.0 — reachable from the local network on a machine
 * without a firewall. Measured 2026-10-24: `0.0.0.0:54322->5432/tcp`. `up`
 * says so on every start rather than letting SELF-HOST.md's word stand in.
 */
export function exposedPorts(dockerPsText) {
  const out = [];
  for (const line of String(dockerPsText || "").split("\n")) {
    const [name, ports = ""] = line.split("\t");
    for (const m of ports.matchAll(/(0\.0\.0\.0|\[::\]|::):(\d+)->(\d+)\/(tcp|udp)/g)) {
      out.push({ container: name.trim(), bind: m[1], hostPort: Number(m[2]), containerPort: Number(m[3]) });
    }
  }
  return out;
}
