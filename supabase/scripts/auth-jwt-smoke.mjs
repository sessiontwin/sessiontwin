#!/usr/bin/env node
/**
 * Live smoke: Supabase Auth JWT → workspace ensure → os → chat append.
 * Needs SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY
 * (shell or ~/.morning/sessiontwin-supabase.env).
 */
import { randomBytes } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const m = t.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (process.env[m[1]] == null || process.env[m[1]] === "") process.env[m[1]] = v;
  }
}
loadEnvFile(join(homedir(), ".morning/sessiontwin-supabase.env"));

const URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ANON = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || "";
const FN = `${URL}/functions/v1`;

if (!URL || !KEY || !ANON) {
  console.error(JSON.stringify({
    ok: false,
    error: "need SUPABASE_URL + SERVICE_ROLE + ANON (shell or ~/.morning/sessiontwin-supabase.env)",
  }));
  process.exit(1);
}

const email = `auth-smoke-${randomBytes(4).toString("hex")}@example.com`;
const password = `Sm0ke-${randomBytes(6).toString("hex")}!aA`;
const results = [];

async function adminCreate() {
  const res = await fetch(`${URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${KEY}`,
      apikey: KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function passwordGrant() {
  const res = await fetch(`${URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: {
      apikey: ANON,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function call(fn, body, token) {
  const res = await fetch(`${FN}/${fn}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: ANON,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const created = await adminCreate();
results.push({ name: "admin_create_user", ok: created.status === 200 || created.status === 201 });

const grant = await passwordGrant();
const token = grant.data?.access_token;
results.push({ name: "password_grant", ok: grant.status === 200 && Boolean(token) });

if (token) {
  const ensured = await call("workspace", { action: "ensure" }, token);
  const wsId = ensured.data?.workspace?.id;
  results.push({ name: "jwt_ensure_workspace", ok: ensured.status === 200 && Boolean(wsId) });

  const os = await call("workspace", { action: "os", workspace_id: wsId }, token);
  results.push({
    name: "jwt_os",
    ok: os.status === 200 && os.data.platform === "supabase",
  });

  // Hire then chat under JWT
  const hire = await call("workspace", {
    action: "hire_agent",
    workspace_id: wsId,
    display_name: "JWT Smoke",
    department_id: "engineering",
    executor_uri: "cli://claude-code",
  }, token);
  const agentId = hire.data?.agent?.id;
  results.push({ name: "jwt_hire", ok: hire.status === 200 && Boolean(agentId) });

  if (agentId) {
    const append = await call("workspace", {
      action: "employee_chat_append",
      workspace_id: wsId,
      agent_id: agentId,
      text: "hello from supabase auth jwt",
    }, token);
    results.push({
      name: "jwt_chat_append",
      ok: append.status === 200 && append.data.message?.role === "user",
    });
  }
}

// Cleanup user (best effort)
if (created.data?.id) {
  await fetch(`${URL}/auth/v1/admin/users/${created.data.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${KEY}`, apikey: KEY },
  }).catch(() => null);
}

const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({ ok: failed.length === 0, email, results, failed }, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
