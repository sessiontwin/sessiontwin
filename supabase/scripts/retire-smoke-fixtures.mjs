#!/usr/bin/env node
/**
 * Retire the fixtures earlier live-smoke / harness runs left on a workspace.
 *
 *   node supabase/scripts/retire-smoke-fixtures.mjs --workspace <uuid>          # DRY RUN
 *   node supabase/scripts/retire-smoke-fixtures.mjs --workspace <uuid> --apply  # retire + archive
 *
 * DRY RUN IS THE DEFAULT. Without `--apply` this lists and changes nothing —
 * no request other than the two reads below is made.
 *
 * What it selects (the rules live in ./smoke-fixtures.mjs and are unit-tested):
 *   · agents whose display_name is EXACTLY "Smoke Hire" and that are still on
 *     the team — retired with the plane's own `retire_agent` action (a
 *     reversible status flip, never a delete) under --apply;
 *   · environments whose label is exactly one of the known fixture labels and
 *     that are still listed — archived with the plane's own
 *     `archive_environment` action under --apply (sets `archived_at`; soft,
 *     reversible with `restore_environment`, never a delete). Needs migration
 *     20260928100000 on the plane: before it, the environments read below
 *     names a column that does not exist and the script stops, changing
 *     nothing.
 *
 * Reads use the service-role REST endpoint (SUPABASE_URL +
 * SUPABASE_SERVICE_ROLE_KEY, from the shell or ~/.morning/sessiontwin-supabase.env).
 * The retire and the archive go through the `workspace` function with the seed
 * token from ~/.morning/sessiontwin-supabase-seed.json — the same principal live-smoke
 * uses — so it meets the same owner gate a founder's click would. If that
 * token is not the owner's, every retire and archive comes back refused and is
 * reported so.
 */
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseCleanupArgs, runCleanup } from "./smoke-fixtures.mjs";

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const m = t.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] == null || process.env[m[1]] === "") process.env[m[1]] = v;
  }
}

const args = parseCleanupArgs(process.argv.slice(2));
if (!args.ok) {
  console.error(JSON.stringify({ ok: false, error: args.error, usage: "--workspace <uuid> [--apply]" }));
  process.exit(2);
}

loadEnvFile(join(homedir(), ".morning/sessiontwin-supabase.env"));
const URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL || !KEY) {
  console.error(JSON.stringify({ ok: false, error: "need SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY" }));
  process.exit(1);
}

async function restSelect(table, select) {
  const res = await fetch(
    `${URL}/rest/v1/${table}?workspace_id=eq.${args.workspaceId}&select=${select}`,
    { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } },
  );
  const data = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(data)) {
    throw new Error(`${table} could not be read (HTTP ${res.status}) — nothing was listed or changed`);
  }
  return data;
}

let call = null;
if (args.apply) {
  const meta = JSON.parse(readFileSync(join(homedir(), ".morning/sessiontwin-supabase-seed.json"), "utf8"));
  const token = readFileSync(meta.token_file, "utf8").trim();
  const base = meta.api_base.replace(/\/$/, "");
  const ANON = process.env.SUPABASE_ANON_KEY || "";
  call = async (fn, body) => {
    const res = await fetch(`${base}/${fn}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, apikey: ANON, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
}

try {
  const agents = await restSelect("agents", "id,display_name,status,hire_phase,created_at");
  const environments = await restSelect("environments", "id,label,last_seen_at,archived_at");
  const report = await runCleanup({ agents, environments, apply: args.apply, workspaceId: args.workspaceId, call });
  const failed = [...report.retired, ...report.archived].filter((r) => !r.ok);
  console.log(JSON.stringify({ ok: failed.length === 0, ...report }, null, 2));
  process.exit(failed.length === 0 ? 0 : 1);
} catch (e) {
  console.error(JSON.stringify({ ok: false, error: String(e?.message || e) }));
  process.exit(1);
}
