#!/usr/bin/env node
/**
 * Seed founder workspace via PostgREST (service role). No extra deps.
 */
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL || !KEY) {
  console.error(JSON.stringify({ ok: false, error: "need SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY" }));
  process.exit(1);
}

const headers = {
  apikey: KEY,
  Authorization: `Bearer ${KEY}`,
  "Content-Type": "application/json",
  Prefer: "return=representation",
};

async function insert(table, row) {
  const res = await fetch(`${URL}/rest/v1/${table}`, {
    method: "POST",
    headers,
    body: JSON.stringify(row),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(`${table}: ${res.status} ${JSON.stringify(data)}`);
  }
  return Array.isArray(data) ? data[0] : data;
}

const owner = process.env.FOUNDER_EMAIL;
if (!owner) {
  console.error("seed-founder: set FOUNDER_EMAIL to the address that owns the founder workspace");
  process.exit(2);
}
const repo = "sessiontwin/sessiontwin";
const token = "stwin_" + randomBytes(24).toString("hex");
const tokenHash = createHash("sha256").update(`sessiontwin-cli-v1:${token}`).digest("hex");

try {
  const ws = await insert("workspaces", {
    name: "SessionTwin",
    owner_email: owner,
    member_emails: [owner],
    plan: "founder",
    runs_used: 0,
    runs_limit: null,
    cli_token_hash: tokenHash,
  });
  const env = await insert("environments", {
    workspace_id: ws.id,
    machine_fingerprint: "seed:sessiontwin/sessiontwin",
    label: "seed",
    tools: ["cli://claude-code", "cli://cursor"],
    last_seen_at: new Date().toISOString(),
  });
  const agent = await insert("agents", {
    workspace_id: ws.id,
    display_name: "Proof Engineer",
    department_id: "engineering",
    repo,
    environment_id: env.id,
    executor_uri: "cli://claude-code",
    status: "active",
  });
  await insert("repositories", {
    workspace_id: ws.id,
    full_name: repo,
    default_branch: "main",
    status: "active",
  });

  const dir = join(homedir(), ".morning");
  mkdirSync(dir, { recursive: true });
  const tokenPath = join(dir, "sessiontwin-supabase-cli.token");
  writeFileSync(tokenPath, token + "\n", { mode: 0o600 });
  chmodSync(tokenPath, 0o600);
  const metaPath = join(dir, "sessiontwin-supabase-seed.json");
  const meta = {
    workspace_id: ws.id,
    agent_id: agent.id,
    environment_id: env.id,
    repo,
    owner_email: owner,
    api_base: `${URL}/functions/v1`,
    token_file: tokenPath,
    created_at: new Date().toISOString(),
  };
  writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", { mode: 0o600 });
  console.log(JSON.stringify({ ok: true, ...meta, note: "token in token_file only" }));
} catch (e) {
  console.error(JSON.stringify({ ok: false, error: String(e.message || e) }));
  process.exit(1);
}
