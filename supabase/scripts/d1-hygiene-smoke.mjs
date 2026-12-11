#!/usr/bin/env node
/** Cancel leftover LIVE-smoke objectives so D1 retry is not buried. Never prints secrets. */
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
const seed = JSON.parse(readFileSync(join(homedir(), ".morning/sessiontwin-supabase-seed.json"), "utf8"));
const fromEnv = String(process.env.SUPABASE_URL || "");
const fromSeed = String(seed.api_base || "").replace(/\/functions\/v1\/?$/, "");
const BASE = (fromEnv.startsWith("https://") ? fromEnv : fromSeed).replace(/\/$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const WS = "2a6733eb-89b5-4bea-86ac-850010c24f2b";
const KEEP = "c4a60dac-1e2a-4974-a4f0-226c3434b104";
const REASON = "leftover LIVE smoke — not a D1 walk-away loop";

async function rest(path, { method = "GET", body, qs } = {}) {
  const q = qs
    ? "?" + Object.entries(qs).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")
    : "";
  const res = await fetch(`${BASE}/rest/v1/${path}${q}`, {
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

const open = await rest("objectives", {
  qs: {
    select: "id,status,statement",
    workspace_id: `eq.${WS}`,
    status: "in.(open,planning,executing,blocked)",
    order: "created_at.asc",
    limit: "50",
  },
});
if (!open.ok || !Array.isArray(open.data)) {
  console.log(JSON.stringify({ ok: false, error: "list failed", status: open.status }));
  process.exit(1);
}

const smoke = open.data.filter((o) => {
  if (o.id === KEEP) return false;
  const s = String(o.statement || "");
  return /LIVE smoke/i.test(s) || /Ship People Chat on Supabase/i.test(s);
});

const results = [];
for (const o of smoke) {
  const missions = await rest("missions", {
    qs: {
      select: "id,status,kind",
      workspace_id: `eq.${WS}`,
      objective_id: `eq.${o.id}`,
      status: "in.(running,verifying,queued,claimed)",
    },
  });
  const running = Array.isArray(missions.data) ? missions.data : [];
  for (const m of running) {
    const u = await rest("missions", {
      method: "PATCH",
      qs: { id: `eq.${m.id}`, workspace_id: `eq.${WS}` },
      body: { status: "failed" },
    });
    results.push({ kind: "mission", id: m.id, from: m.status, ok: u.ok, status: u.status });
  }
  const u = await rest("objectives", {
    method: "PATCH",
    qs: { id: `eq.${o.id}`, workspace_id: `eq.${WS}` },
    body: { status: "cancelled" },
  });
  results.push({
    kind: "objective",
    id: o.id,
    statement: String(o.statement).slice(0, 80),
    ok: u.ok,
    status: u.status,
    reason: REASON,
  });
}

console.log(JSON.stringify({ ok: true, cancelled: smoke.length, keep: KEEP, results }, null, 2));
