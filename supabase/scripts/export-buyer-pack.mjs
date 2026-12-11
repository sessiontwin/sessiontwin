/**
 * Buyer-checkable control-plane pack for the Supabase tip (sessiontwin.evidence.supabase.v1).
 *
 * Redacts secrets (tokens, lease holders, service keys). Does NOT claim isolation LIVE,
 * tamper-proof storage, or enterprise security.
 *
 *   node supabase/scripts/export-buyer-pack.mjs --mission <uuid>
 *   node supabase/scripts/export-buyer-pack.mjs --workspace <uuid> --limit 20
 *   node supabase/scripts/export-buyer-pack.mjs --fixture path.json
 *
 * Env: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (or ~/.morning/sessiontwin-supabase.env).
 */
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const BUYER_PACK_FORMAT = "sessiontwin.evidence.supabase.v1";

export const BUYER_PACK_CLAIMS = Object.freeze({
  format: BUYER_PACK_FORMAT,
  proves: Object.freeze([
    "mission rows as returned by the control plane at export time (redacted)",
    "optional approval / objective linkage when present",
    "bundle sha256 of the redacted payload for third-party re-hash",
  ]),
  does_not_prove: Object.freeze([
    "tamper-proof storage",
    "cross-UID participant isolation LIVE",
    "enterprise security / SOC2",
    "that the worker machine was honest",
    "instant membership revoke",
  ]),
  isolation_live: false,
  tamper_proof: false,
  enterprise_security: false,
  control_plane: "supabase",
});

const SECRET_KEYS = new Set([
  "lease_holder",
  "cli_token_hash",
  "token_hash",
  "claim_token",
  "service_token",
  "access_token",
  "refresh_token",
  "password",
  "authorization",
]);

export function redactRow(row) {
  if (!row || typeof row !== "object") return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (SECRET_KEYS.has(k)) {
      out[k] = "[redacted]";
      continue;
    }
    if (typeof v === "string" && /^(stwin_|stsa_|eyJ)/.test(v)) {
      out[k] = "[redacted]";
      continue;
    }
    out[k] = v;
  }
  return out;
}

function payloadForHash({ workspaceId, tipSha, missions, approvals, objectives }) {
  return {
    workspace_id: workspaceId || null,
    tip_sha: tipSha || null,
    missions: missions || [],
    approvals: approvals || [],
    objectives: objectives || [],
  };
}

export function buildBuyerPack({
  workspaceId,
  missions = [],
  approvals = [],
  objectives = [],
  exportedAt = new Date().toISOString(),
  tipSha = null,
} = {}) {
  const redacted = {
    workspaceId,
    tipSha,
    missions: missions.map(redactRow),
    approvals: approvals.map(redactRow),
    objectives: objectives.map(redactRow),
  };
  const core = payloadForHash(redacted);
  const sha256 = createHash("sha256").update(JSON.stringify(core)).digest("hex");
  return {
    format: BUYER_PACK_FORMAT,
    exported_at: exportedAt,
    claims: { ...BUYER_PACK_CLAIMS },
    sha256,
    ...core,
  };
}

export function verifyBuyerPackShape(pack) {
  const reasons = [];
  if (!pack || pack.format !== BUYER_PACK_FORMAT) {
    return { ok: false, reasons: ["unknown or missing format"] };
  }
  const c = pack.claims || {};
  if (c.isolation_live === true) reasons.push("claims isolation LIVE — refused");
  if (c.tamper_proof === true) reasons.push("claims tamper_proof — refused");
  if (c.enterprise_security === true) reasons.push("claims enterprise_security — refused");
  if (!Array.isArray(pack.missions)) reasons.push("missions must be an array");
  for (const m of pack.missions || []) {
    if (m && typeof m === "object") {
      for (const k of SECRET_KEYS) {
        if (m[k] != null && m[k] !== "[redacted]" && String(m[k]).length > 0) {
          reasons.push(`mission leaks ${k}`);
        }
      }
    }
  }
  const recomputed = createHash("sha256")
    .update(JSON.stringify(payloadForHash({
      workspaceId: pack.workspace_id,
      tipSha: pack.tip_sha,
      missions: pack.missions || [],
      approvals: pack.approvals || [],
      objectives: pack.objectives || [],
    })))
    .digest("hex");
  if (pack.sha256 && pack.sha256 !== recomputed) reasons.push("sha256 mismatch");
  return { ok: reasons.length === 0, reasons, recomputed };
}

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

function flag(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  return process.argv[i + 1] ?? null;
}

async function fetchRows(url, key, table, query) {
  const res = await fetch(`${url}/rest/v1/${table}?${query}`, {
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
    },
  });
  const data = await res.json().catch(() => []);
  if (!res.ok) throw new Error(`${table}: ${res.status} ${JSON.stringify(data)}`);
  return Array.isArray(data) ? data : [];
}

function tipShaFromGit() {
  try {
    return execSync("git rev-parse --short HEAD", {
      cwd: join(dirname(fileURLToPath(import.meta.url)), "../.."),
      encoding: "utf8",
    }).trim();
  } catch {
    return null;
  }
}

async function main() {
  const fixture = flag("fixture");
  if (fixture) {
    const pack = JSON.parse(readFileSync(fixture, "utf8"));
    const v = verifyBuyerPackShape(pack);
    console.log(JSON.stringify({ verify: v }, null, 2));
    process.exit(v.ok ? 0 : 1);
  }

  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.error(`usage:
  node supabase/scripts/export-buyer-pack.mjs --mission <uuid>
  node supabase/scripts/export-buyer-pack.mjs --workspace <uuid> [--limit 20]
  node supabase/scripts/export-buyer-pack.mjs --fixture pack.json`);
    process.exit(2);
  }

  const env = {
    ...loadEnvFile(join(homedir(), ".morning/sessiontwin-supabase.env")),
    ...process.env,
  };
  const URL = String(env.SUPABASE_URL || "").replace(/\/$/, "");
  const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!URL || !KEY) {
    console.error(JSON.stringify({ ok: false, error: "need SUPABASE_URL + SERVICE_ROLE_KEY" }));
    process.exit(1);
  }

  const missionId = flag("mission");
  const workspaceId = flag("workspace");
  const limit = Math.min(50, Math.max(1, Number(flag("limit") || 20)));

  let missions = [];
  let ws = workspaceId;
  if (missionId) {
    missions = await fetchRows(URL, KEY, "missions", `id=eq.${missionId}&select=*`);
    if (!missions.length) {
      console.error(JSON.stringify({ ok: false, error: "mission not found" }));
      process.exit(1);
    }
    ws = String(missions[0].workspace_id);
  } else if (workspaceId) {
    missions = await fetchRows(
      URL,
      KEY,
      "missions",
      `workspace_id=eq.${workspaceId}&select=*&order=created_at.desc&limit=${limit}`,
    );
  } else {
    console.error("pass --mission <uuid> or --workspace <uuid> (or --fixture)");
    process.exit(2);
  }

  const objectiveIds = [...new Set(missions.map((m) => m.objective_id).filter(Boolean))];
  const missionIds = missions.map((m) => m.id);
  let approvals = [];
  let objectives = [];
  if (ws) {
    try {
      approvals = await fetchRows(
        URL,
        KEY,
        "approvals",
        `workspace_id=eq.${ws}&select=*&order=created_at.desc&limit=50`,
      );
      if (missionIds.length) {
        approvals = approvals.filter((a) => !a.mission_id || missionIds.includes(a.mission_id));
      }
    } catch {
      approvals = [];
    }
    if (objectiveIds.length) {
      try {
        objectives = await fetchRows(
          URL,
          KEY,
          "objectives",
          `id=in.(${objectiveIds.join(",")})&select=*`,
        );
      } catch {
        objectives = [];
      }
    }
  }

  const pack = buildBuyerPack({
    workspaceId: ws,
    missions,
    approvals,
    objectives,
    tipSha: process.env.SESSIONTWIN_TIP_SHA || tipShaFromGit(),
  });
  const shape = verifyBuyerPackShape(pack);
  if (!shape.ok) {
    console.error(JSON.stringify({ ok: false, verify: shape }));
    process.exit(1);
  }
  console.log(JSON.stringify(pack, null, 2));
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error(JSON.stringify({ ok: false, error: String(e?.message || e) }));
    process.exit(1);
  });
}
