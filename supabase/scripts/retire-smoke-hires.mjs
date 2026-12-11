#!/usr/bin/env node
/**
 * Retire the "Smoke Hire" employees earlier live-smoke runs left in a workspace.
 *
 *   node supabase/scripts/retire-smoke-hires.mjs --workspace <uuid>            # DRY RUN
 *   node supabase/scripts/retire-smoke-hires.mjs --workspace <uuid> --apply \
 *        --token-file <path to the workspace owner's access token>
 *
 * WHY: on 2026-10-12 the founder's company held 50 active employees and 44 were
 * live-smoke hires (docs/loop/TRUTH-CHECK-2026-10-12.md, row 1). live-smoke no
 * longer hires there; this removes what it already left.
 *
 * DRY RUN IS THE DEFAULT. Without `--apply` it prints the count and the ids and
 * writes nothing: the only request it makes is one read of the agents table.
 *
 * WHAT IT SELECTS: `selectSmokeAgents` in ./smoke-fixtures.mjs: display_name
 * EXACTLY "Smoke Hire", still on the team, uuid id. "Smokey Test",
 * "Smoke Hire 2" and "smoke hire" are not selected.
 *
 * HOW IT RETIRES (--apply only): through the plane's own `retire_agent` action
 * on the `workspace` function, one id at a time. That is the path the founder's
 * own Retire click takes: a status flip the row survives (restore_agent brings
 * it back) plus the seat reconcile. Never a delete, never a raw table write.
 * After the retires it reads the workspace again and reports how many smoke
 * hires are still on the team.
 *
 * WHO RETIRES: `retire_agent` is owner-only, and since 2026-09-17 a workspace
 * CLI token (`stwin_…`) is refused `owner_only` for it. So --apply needs the
 * owner's own access token, from --token-file, or from the seed's token_file
 * (~/.morning/sessiontwin-supabase-seed.json) when --token-file is not given.
 * A `stwin_` token is refused here, before any request, rather than producing
 * one red line per employee.
 *
 * Reads use the service-role REST endpoint (SUPABASE_URL +
 * SUPABASE_SERVICE_ROLE_KEY, from the shell or ~/.morning/sessiontwin-supabase.env).
 *
 * Tests: supabase/test/smoke-hires-are-retired-by-a-dry-run-first-script.test.mjs
 * drives `runRetireSmokeHires` against an in-memory plane.
 */
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isUuid, retireHiredAgent, selectSmokeAgents, SMOKE_HIRE_NAME } from "./smoke-fixtures.mjs";

/** `apply` is true ONLY for an exact `--apply`. */
export function parseRetireHiresArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  let workspaceId = null;
  let tokenFile = null;
  let apply = false;
  const unknown = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--apply") apply = true;
    else if (a === "--workspace") { workspaceId = args[i + 1] ?? null; i += 1; }
    else if (typeof a === "string" && a.startsWith("--workspace=")) workspaceId = a.slice("--workspace=".length);
    else if (a === "--token-file") { tokenFile = args[i + 1] ?? null; i += 1; }
    else if (typeof a === "string" && a.startsWith("--token-file=")) tokenFile = a.slice("--token-file=".length);
    else unknown.push(a);
  }
  if (!isUuid(workspaceId)) {
    return { ok: false, error: "--workspace <uuid> is required (the workspace whose smoke hires to list)" };
  }
  if (unknown.length) return { ok: false, error: `unknown argument(s): ${unknown.join(" ")}` };
  if (tokenFile !== null && !String(tokenFile).trim()) return { ok: false, error: "--token-file needs a path" };
  return { ok: true, workspaceId, apply, tokenFile };
}

/** A CLI token cannot retire (owner_only since 2026-09-17). */
export function ownerTokenRefusal(token) {
  const t = String(token ?? "").trim();
  if (!t) return "no owner access token: pass --token-file <path>";
  if (t.startsWith("stwin_")) {
    return "this is a workspace CLI token (stwin_…); retire_agent refuses it owner_only. Pass --token-file with the owner's own access token";
  }
  return null;
}

/**
 * The whole run against an injected plane:
 *   plane.listAgents(workspaceId) → agent rows (id, display_name, status, created_at)
 *   plane.call(fn, body)          → { status, data }; used ONLY when apply
 *
 * → { exitCode, report }
 */
export async function runRetireSmokeHires({ workspaceId, apply, plane }) {
  const before = await plane.listAgents(workspaceId);
  const hires = selectSmokeAgents(before);
  const report = {
    workspace_id: workspaceId,
    mode: apply ? "apply" : "dry-run",
    smoke_name: SMOKE_HIRE_NAME,
    count: hires.length,
    ids: hires.map((a) => String(a.id)),
    retired: [],
  };
  if (!apply) {
    report.writes = 0;
    report.note = "dry run: nothing was written. --apply retires each id through retire_agent (reversible with restore_agent).";
    return { exitCode: 0, report };
  }
  for (const id of report.ids) {
    report.retired.push(await retireHiredAgent({
      call: (fn, body) => plane.call(fn, body),
      workspaceId,
      agentId: id,
      name: "retire_smoke_hire",
    }));
  }
  /* Prove it, from a fresh read: not "every call said ok". */
  let remaining = null;
  try {
    remaining = selectSmokeAgents(await plane.listAgents(workspaceId)).map((a) => String(a.id));
  } catch (e) {
    report.remaining_error = String(e?.message || e);
  }
  report.remaining = remaining;
  report.remaining_count = remaining === null ? "UNVERIFIED" : remaining.length;
  const failed = report.retired.filter((r) => !r.ok);
  return { exitCode: failed.length === 0 && Array.isArray(remaining) && remaining.length === 0 ? 0 : 1, report };
}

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

async function main() {
  const args = parseRetireHiresArgs(process.argv.slice(2));
  if (!args.ok) {
    console.error(JSON.stringify({ ok: false, error: args.error, usage: "--workspace <uuid> [--apply --token-file <path>]" }));
    return 2;
  }

  loadEnvFile(join(homedir(), ".morning/sessiontwin-supabase.env"));
  const URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const ANON = process.env.SUPABASE_ANON_KEY || "";
  if (!URL || !KEY) {
    console.error(JSON.stringify({ ok: false, error: "need SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY" }));
    return 1;
  }

  let call = async () => {
    throw new Error("a dry run makes no write request");
  };
  if (args.apply) {
    let tokenPath = args.tokenFile;
    if (!tokenPath) {
      try {
        tokenPath = JSON.parse(readFileSync(join(homedir(), ".morning/sessiontwin-supabase-seed.json"), "utf8")).token_file;
      } catch {
        tokenPath = null;
      }
    }
    let token = "";
    try {
      token = tokenPath ? readFileSync(tokenPath, "utf8").trim() : "";
    } catch {
      token = "";
    }
    const refusal = ownerTokenRefusal(token);
    if (refusal) {
      console.error(JSON.stringify({ ok: false, error: refusal, written: 0 }));
      return 1;
    }
    call = async (fn, body) => {
      const res = await fetch(`${URL}/functions/v1/${fn}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, apikey: ANON, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
  }

  const plane = {
    async listAgents(workspaceId) {
      const res = await fetch(
        `${URL}/rest/v1/agents?workspace_id=eq.${workspaceId}&select=id,display_name,status,hire_phase,created_at`,
        { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data)) {
        throw new Error(`agents could not be read (HTTP ${res.status}); nothing was listed or changed`);
      }
      return data;
    },
    call: (fn, body) => call(fn, body),
  };

  try {
    const { exitCode, report } = await runRetireSmokeHires({ workspaceId: args.workspaceId, apply: args.apply, plane });
    console.log(JSON.stringify({ ok: exitCode === 0, ...report }, null, 2));
    return exitCode;
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: String(e?.message || e) }));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main());
}
