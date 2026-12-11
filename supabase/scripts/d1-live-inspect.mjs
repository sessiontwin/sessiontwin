#!/usr/bin/env node
/** Inspect live D1 plane. Prints ids and statuses only — never tokens. */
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

const seed = JSON.parse(
  readFileSync(join(homedir(), ".morning/sessiontwin-supabase-seed.json"), "utf8"),
);
const fromEnv = String(process.env.SUPABASE_URL || "");
const fromSeed = String(seed.supabase_url || seed.api_base || "")
  .replace(/\/functions\/v1\/?$/, "");
const BASE = (fromEnv.startsWith("https://") ? fromEnv : fromSeed).replace(/\/$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!BASE.startsWith("https://") || !KEY) {
  console.error(JSON.stringify({
    ok: false,
    error: "missing supabase env",
    base_https: BASE.startsWith("https://"),
    has_key: Boolean(KEY),
  }));
  process.exit(1);
}

const WS = "2a6733eb-89b5-4bea-86ac-850010c24f2b";
const LOOP1_OBJ = "c4a60dac-1e2a-4974-a4f0-226c3434b104";
const LOOP1_MISSION = "b12d29be-1fd5-444a-a6c5-dd81c2552dc0";

async function rest(path, { method = "GET", body, qs } = {}) {
  const q = qs
    ? "?" + Object.entries(qs).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")
    : "";
  const href = `${BASE}/rest/v1/${path}${q}`;
  const res = await fetch(href, {
    method,
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data };
}

const OPEN = "in.(open,planning,executing,blocked)";
const [objectives, loop1, missions, verdicts, agents] = await Promise.all([
  rest("objectives", {
    qs: {
      select: "id,status,statement,target,created_at,updated_at",
      workspace_id: `eq.${WS}`,
      status: OPEN,
      order: "created_at.asc",
      limit: "50",
    },
  }),
  rest("objectives", {
    qs: {
      select: "id,status,statement,target,created_at,updated_at",
      id: `eq.${LOOP1_OBJ}`,
    },
  }),
  rest("missions", {
    qs: {
      select: "id,status,kind,objective_id,goal,created_at",
      workspace_id: `eq.${WS}`,
      objective_id: `eq.${LOOP1_OBJ}`,
      order: "created_at.asc",
    },
  }),
  rest("verdicts", {
    qs: {
      select: "id,mission_id,passed,unbound,created_at",
      workspace_id: `eq.${WS}`,
      order: "created_at.desc",
      limit: "8",
    },
  }),
  rest("agents", {
    qs: {
      select: "id,display_name,executor_uri,environment_id,status",
      workspace_id: `eq.${WS}`,
      limit: "20",
    },
  }),
]);

const open = Array.isArray(objectives.data) ? objectives.data : [];
console.log(JSON.stringify({
  ok: objectives.ok && loop1.ok,
  open_objective_count: open.length,
  open_objectives: open.map((o) => ({
    id: o.id,
    status: o.status,
    statement: String(o.statement || "").slice(0, 120),
    created_at: o.created_at,
  })),
  loop1_objective: Array.isArray(loop1.data) ? loop1.data[0] : loop1.data,
  loop1_missions: missions.data,
  loop1_mission_expected: LOOP1_MISSION,
  recent_verdicts: verdicts.data,
  agents: Array.isArray(agents.data)
    ? agents.data.map((a) => ({
      id: a.id,
      display_name: a.display_name,
      executor_uri: a.executor_uri,
      has_environment: Boolean(a.environment_id),
      status: a.status,
    }))
    : agents.data,
}, null, 2));
