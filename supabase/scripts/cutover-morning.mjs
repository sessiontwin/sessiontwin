#!/usr/bin/env node
/**
 * Cut Morning + company watch over from Base44 → Supabase.
 * - mint stsa_ into service_tokens for founder workspace
 * - rewrite ~/.morning/sessiontwin-service.env
 * - saveCloudConfig (CLI token → keychain / secret store)
 * - inject LaunchAgent env + kickstart watch
 *
 * Isolation: writes STWIN_PARTICIPANT_USER=stwin-agent by default.
 * Does NOT write STWIN_ALLOW_SAME_UID_PARTICIPANT unless the founder opts in
 * via --allow-same-uid or that env var already set in the process.
 *
 * Never prints secrets. Requires ~/.morning/sessiontwin-supabase.env + seed meta.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, chmodSync, existsSync, copyFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { packagePath } from "../../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const MORNING = join(homedir(), ".morning");
const SEED = join(MORNING, "sessiontwin-supabase-seed.json");
const SUPA_ENV = join(MORNING, "sessiontwin-supabase.env");
const SERVICE_ENV = join(MORNING, "sessiontwin-service.env");
const REPO = "sessiontwin/sessiontwin";
const SESSIONTWIN = join(ROOT, "sessiontwin");

function loadEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split(/\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const m = t.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

function hashServiceToken(raw) {
  return createHash("sha256").update(`sessiontwin-service-account-v1:${raw}`).digest("hex");
}

async function rest(url, key, method, path, body) {
  const res = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(data)}`);
  return Array.isArray(data) ? data[0] : data;
}

async function main() {
  if (!existsSync(SEED) || !existsSync(SUPA_ENV)) {
    console.error(JSON.stringify({ ok: false, error: "missing supabase seed or env file" }));
    process.exit(1);
  }
  const meta = JSON.parse(readFileSync(SEED, "utf8"));
  const env = loadEnvFile(SUPA_ENV);
  const URL = (env.SUPABASE_URL || meta.api_base?.replace(/\/functions\/v1$/, "") || "").replace(/\/$/, "");
  const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!URL || !KEY) {
    console.error(JSON.stringify({ ok: false, error: "SUPABASE_URL / SERVICE_ROLE missing" }));
    process.exit(1);
  }

  const cliToken = readFileSync(meta.token_file, "utf8").trim();
  if (!cliToken.startsWith("stwin_")) {
    console.error(JSON.stringify({ ok: false, error: "cli token file invalid" }));
    process.exit(1);
  }

  // Backup Base44-era service env once
  if (existsSync(SERVICE_ENV) && !existsSync(`${SERVICE_ENV}.base44.bak`)) {
    copyFileSync(SERVICE_ENV, `${SERVICE_ENV}.base44.bak`);
    chmodSync(`${SERVICE_ENV}.base44.bak`, 0o600);
  }

  const stsa = `stsa_${randomBytes(32).toString("hex")}`;
  const stsaHash = hashServiceToken(stsa);
  const expires = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
  await rest(URL, KEY, "POST", "service_tokens", {
    workspace_id: meta.workspace_id,
    token_prefix: stsa.slice(0, 14) + "…",
    token_hash: stsaHash,
    scopes: ["workspace:read", "mission:read", "mission:enqueue"],
    expires_at: expires,
  });

  // Ensure watch fingerprint env exists and agent points at it
  // Must match morning/lib/watch.js machineIdFor (host truncated to 24).
  const host = (hostname() || "host").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 24);
  const fp = `${host}:${REPO}`.slice(0, 160);
  let envRow = null;
  {
    const res = await fetch(
      `${URL}/rest/v1/environments?workspace_id=eq.${meta.workspace_id}&machine_fingerprint=eq.${encodeURIComponent(fp)}&select=*`,
      { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } },
    );
    const rows = await res.json();
    envRow = Array.isArray(rows) && rows[0] ? rows[0] : null;
  }
  if (!envRow) {
    envRow = await rest(URL, KEY, "POST", "environments", {
      workspace_id: meta.workspace_id,
      machine_fingerprint: fp,
      label: hostname().slice(0, 80),
      tools: ["cli://claude-code", "cli://cursor"],
      last_seen_at: new Date().toISOString(),
    });
  }
  await rest(URL, KEY, "PATCH", `agents?id=eq.${meta.agent_id}`, {
    environment_id: envRow.id,
  });

  const apiBase = `${URL}/functions/v1`;
  // Isolation default: foreign participant user. Same-UID is opt-in only
  // (--allow-same-uid or STWIN_ALLOW_SAME_UID_PARTICIPANT=1 in the process env).
  const allowSameUid =
    process.env.STWIN_ALLOW_SAME_UID_PARTICIPANT === "1"
    || process.argv.includes("--allow-same-uid");
  const sameUidAsk =
    process.env.STWIN_PARTICIPANT_SAME_UID === "1"
    || process.argv.includes("--same-uid");
  const serviceLines = [
    `# SessionTwin company watch — Supabase cutover ${new Date().toISOString()}`,
    `SESSIONTWIN_API_BASE=${apiBase}`,
    `SESSIONTWIN_WORKSPACE_ID=${meta.workspace_id}`,
    `SESSIONTWIN_SERVICE_TOKEN=${stsa}`,
    `STWIN_PARTICIPANT_USER=stwin-agent`,
  ];
  if (allowSameUid) {
    serviceLines.push(`STWIN_ALLOW_SAME_UID_PARTICIPANT=1`);
    if (sameUidAsk) serviceLines.push(`STWIN_PARTICIPANT_SAME_UID=1`);
  }
  serviceLines.push("");
  writeFileSync(SERVICE_ENV, serviceLines.join("\n"), { mode: 0o600 });
  chmodSync(SERVICE_ENV, 0o600);

  // Link morning cloud.json + keychain
  const { saveCloudConfig } = await import(packagePath("morning", "lib", "cloud.js"));
  saveCloudConfig({
    workspace_id: meta.workspace_id,
    api_base: apiBase,
    token: cliToken,
    plan: "founder",
    plan_checked_at: new Date().toISOString(),
    platform: "supabase",
  });

  meta.environment_id = envRow.id;
  meta.machine_fingerprint = fp;
  meta.cutover_at = new Date().toISOString();
  meta.api_base = apiBase;
  writeFileSync(SEED, JSON.stringify(meta, null, 2) + "\n", { mode: 0o600 });

  // Inject LaunchAgent + reload
  const inject = spawnSync(
    process.execPath,
    [join(ROOT, "scripts/inject-sessiontwin-service-env.mjs"), "--repo", SESSIONTWIN],
    { encoding: "utf8" },
  );
  if (inject.status !== 0) {
    console.error(JSON.stringify({
      ok: false,
      phase: "inject",
      status: inject.status,
      stderr: (inject.stderr || "").slice(0, 400),
      stdout: (inject.stdout || "").slice(0, 400),
    }));
    process.exit(1);
  }

  const { watchAgentLabel } = await import(packagePath("morning", "lib", "watch.js"));
  const label = watchAgentLabel(SESSIONTWIN);
  const kick = spawnSync(
    "launchctl",
    ["kickstart", "-k", `gui/${process.getuid()}/${label}`],
    { encoding: "utf8" },
  );

  console.log(JSON.stringify({
    ok: true,
    workspace_id: meta.workspace_id,
    api_base: apiBase,
    environment_id: envRow.id,
    machine_fingerprint: fp,
    agent_id: meta.agent_id,
    inject: inject.stdout?.trim()?.slice(0, 300) || null,
    kickstart_status: kick.status,
    note: "Morning linked to Supabase; Base44 service.env backed up as .base44.bak",
  }));
}

main().catch((e) => {
  console.error(JSON.stringify({ ok: false, error: String(e.message || e) }));
  process.exit(1);
});
