/**
 * Local BYOK tools (Claude Code, Cursor, Codex, Gemini).
 *
 * These are not cloud OAuth connectors — SessionTwin never stores Anthropic/Cursor
 * credentials. "Connected" means an online Execution Worker advertised the tool URI
 * after install + vendor login + `morning watch` — and the tool is founder-available.
 *
 * Codex and Gemini stay in this list so the founder can see they exist, but they
 * are UNGOVERNED: no hook path, so PATH advertisement is not a company worker
 * (R5 / THE-COMPANY.md vendor neutrality ≠ advertised-as-available).
 *
 * Cursor has a hook path in stwin, but D2.6 / lane C2 keep it product-Blocked until
 * founder LIVE-PROVEN. A stwin observation artefact alone must not flip Hire to
 * available / Connected / the Runs-on-Cursor slogan.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 1; `environmentPresence`
 * closed in step 2). `environmentPresence` now comes from the sibling
 * first-class copy `./execution-environment.js`, so this module carries no
 * base44 dependency at all. The `base44/shared/machine-tools.js` copy still
 * exists and is still the one every current *component* importer
 * (MachineToolConnectors.jsx, ConnectWorkspacePreview.jsx, and
 * test/machine-tools.test.js) reads — this file is not yet referenced by
 * them. `src/lib/companion-discovery.js` was repointed to this copy in
 * cutover step 2. Keep the two in sync until every remaining importer is
 * repointed here and the base44 copy can be removed.
 */

/**
 * A LIST, OR AN EMPTY ONE — never a crash on the shape.
 *
 * `(x || [])` is false only for a FALSY x. A 200 that answers `{}` where an
 * array was promised is truthy, so `.filter` / `.find` / `.some` threw a
 * TypeError and took the caller down with it. Measured across six readers in
 * this library on 2026-09-18; three of them were reached through one malformed
 * field, because `hiredEmployees`, `staffing` and `caseAssignee` share it.
 *
 * Degrading to "not staffed" is the honest answer to a malformed answer. A
 * thrown TypeError is not — it is the same failure the display layer exists to
 * turn into a sentence, arriving somewhere nothing can turn it into one.
 */
function asList(value) {
  return Array.isArray(value) ? value : [];
}


import { environmentPresence } from "./execution-environment.js";

/**
 * Flip only after founder D2.6 evidence (Cursor LIVE-PROVEN). Not when
 * `stwin/observed/cursor.json` merely holds — isolation and LIVE status stay open.
 * Do not invent a half-claim "available" by reading PATH or observation alone.
 */
export const CURSOR_LIVE_PROVEN = false;

/** @typedef {{
 *   id: string,
 *   uri: string,
 *   label: string,
 *   binary: string,
 *   login_cmd: string,
 *   doctor_cmd: string,
 *   install_url: string,
 *   blurb: string,
 * }} MachineToolDef */

/** @type {MachineToolDef[]} */
export const MACHINE_TOOLS = Object.freeze([
  Object.freeze({
    id: "claude-code",
    uri: "cli://claude-code",
    label: "Claude Code",
    binary: "claude",
    login_cmd: "claude login",
    doctor_cmd: "morning doctor",
    install_url: "https://docs.anthropic.com/en/docs/claude-code",
    blurb: "Default engineering tool. Runs on your machine (BYOK / Claude subscription).",
  }),
  Object.freeze({
    id: "cursor",
    uri: "cli://cursor",
    label: "Cursor",
    binary: "cursor-agent",
    login_cmd: "cursor-agent status",
    doctor_cmd: "morning doctor",
    install_url: "https://cursor.com/docs/cli",
    unproven: true,
    founder_available: false,
    blurb: "Needs cursor-agent, not only the IDE. BLOCKED in product until Cursor is LIVE-PROVEN — worker PATH and stwin observation alone are not founder-available.",
  }),
  Object.freeze({
    id: "codex",
    uri: "cli://codex",
    label: "Codex",
    binary: "codex",
    login_cmd: "codex login",
    doctor_cmd: "morning doctor",
    install_url: "https://github.com/openai/codex",
    ungoverned: true,
    founder_available: false,
    blurb: "UNGOVERNED: no hook path. Not founder-available until governed — a binary on PATH is not a company worker.",
  }),
  Object.freeze({
    id: "gemini",
    uri: "cli://gemini",
    label: "Gemini",
    binary: "gemini",
    login_cmd: "gemini",
    doctor_cmd: "morning doctor",
    install_url: "https://github.com/google-gemini/gemini-cli",
    ungoverned: true,
    founder_available: false,
    blurb: "UNGOVERNED: no hook path. Not founder-available until governed — a binary on PATH is not a company worker.",
  }),
]);

/** Ids that must never read as Connected / hireable / "Runs on". */
export const UNGOVERNED_MACHINE_TOOL_IDS = Object.freeze(["codex", "gemini"]);

/** Hire / enqueue must never pick these — same set Edge `hire_agent` 400s. */
export const BLOCKED_LIVE_EXECUTORS = Object.freeze([
  "cli://cursor",
  "cli://codex",
  "cli://gemini",
]);

/**
 * Executor a Connect / Start flow may send. Cursor PATH-connected is still
 * Blocked until LIVE-PROVEN. Codex/Gemini stay ungoverned.
 */
export function preferFounderExecutor(health) {
  const uris = [];
  for (const t of health?.machine_tools || []) {
    if (!t?.connected) continue;
    const uri = String(t.uri || (t.id ? `cli://${t.id}` : "")).trim();
    if (uri) uris.push(uri);
  }
  for (const raw of health?.workspace?.worker_tools || []) {
    const uri = String(raw || "").trim();
    if (uri.startsWith("cli://")) uris.push(uri);
  }
  uris.push("cli://claude-code");
  for (const uri of uris) {
    if (BLOCKED_LIVE_EXECUTORS.includes(uri)) continue;
    return uri;
  }
  return "cli://claude-code";
}

export function machineToolId(tool) {
  if (tool && typeof tool === "object") return String(tool.id || "").trim().toLowerCase();
  const raw = String(tool || "").trim().toLowerCase();
  return raw.startsWith("cli://") ? raw.slice("cli://".length) : raw;
}

export function machineToolIsUngoverned(tool) {
  if (tool && typeof tool === "object") {
    if (tool.ungoverned === true) return true;
    return UNGOVERNED_MACHINE_TOOL_IDS.includes(machineToolId(tool));
  }
  return UNGOVERNED_MACHINE_TOOL_IDS.includes(machineToolId(tool));
}

/**
 * Cursor stays unproven in product until CURSOR_LIVE_PROVEN. Distinct from
 * ungoverned: hooks exist in stwin; Hire/Connections still say Blocked.
 */
export function machineToolIsUnproven(tool) {
  if (tool && typeof tool === "object" && tool.unproven === true && !CURSOR_LIVE_PROVEN) {
    return true;
  }
  const id = machineToolId(tool);
  return id === "cursor" && !CURSOR_LIVE_PROVEN;
}

/** Founder-available = governed AND (for Cursor) LIVE-PROVEN. */
export function machineToolFounderAvailable(tool) {
  return !machineToolIsUngoverned(tool) && !machineToolIsUnproven(tool);
}

export function machineToolByUri(uri) {
  const needle = String(uri || "").trim().toLowerCase();
  return MACHINE_TOOLS.find((t) => t.uri === needle) || null;
}

export function machineToolConnection(uri, machineTools) {
  const def = machineToolByUri(uri);
  if (!def) return { known: false, connected: false, tool: null };
  if (!Array.isArray(machineTools)) {
    return {
      known: true,
      connected: false,
      tool: def,
      measured: false,
      ungoverned: machineToolIsUngoverned(def),
      unproven: machineToolIsUnproven(def),
    };
  }
  const row = machineTools.find((t) => String(t?.uri || "").toLowerCase() === def.uri);
  const advertised = Boolean(row?.connected || row?.online);
  // PATH advertisement is not Connected for ungoverned or unproven (Cursor) tools.
  const connected = advertised && machineToolFounderAvailable(def);
  return {
    known: true,
    connected,
    tool: def,
    measured: true,
    ungoverned: machineToolIsUngoverned(def),
    unproven: machineToolIsUnproven(def),
  };
}

/**
 * The re-link command, spelled where the Connect helper installs it.
 *
 * helpers/macos/connect.sh installs the worker with
 * `npm install --prefix ~/.sessiontwin/worker` and puts nothing on PATH, so a
 * bare `morning connect` is exit 127 on a stranger's Mac; npm links the bin
 * into `<prefix>/node_modules/.bin/`. A literal here, not an import: this body
 * is pinned byte-for-byte against its `base44/shared/` twin, where
 * `src/lib/team-and-workers.js` does not exist. Its equality with
 * MAC_RELINK_COMMAND_INSTALLED there is held by
 * test/a-connect-fallback-names-a-command-that-exists.test.js.
 */
const RELINK_COMMAND_AS_INSTALLED = "~/.sessiontwin/worker/node_modules/.bin/morning connect";

/**
 * Steps the founder follows after clicking Connect with <tool>.
 * Honest — no cloud OAuth; detect via morning watch heartbeat.
 *
 * The link step is the pairing door — Connect this Mac, or the re-link command,
 * and a code the user approves as the owner. It used to say "Settings → Environments
 * → Create token, then run the morning link command": that button is not
 * rendered on the Supabase plane (`canMintCliToken("supabase") === false`), and
 * `morning link` needs the token the user cannot get there.
 */
export function machineToolConnectSteps(tool, {
  cli_linked = false,
  worker_online = false,
} = {}) {
  const t = typeof tool === "string" ? machineToolByUri(tool) || MACHINE_TOOLS.find((x) => x.id === tool) : tool;
  if (!t) return [];

  if (machineToolIsUngoverned(t)) {
    return [{
      id: "ungoverned",
      title: `${t.label} is ungoverned`,
      detail: "No hook path exists, so nothing it does enters EffectProposed. Not founder-available until governed — do not hire onto it, and do not read PATH presence as Connected.",
      cmd: null,
    }];
  }

  if (machineToolIsUnproven(t)) {
    return [{
      id: "unproven",
      title: `${t.label} is Blocked until LIVE-PROVEN`,
      detail: "stwin can probe Cursor (docs/CURSOR-LIVE-CHECKLIST.md). Product Hire stays Blocked until the founder flips Cursor LIVE-PROVEN — observation or PATH alone is not available.",
      cmd: "cd stwin && node scripts/probe-cursor-live.mjs",
    }];
  }

  const steps = [];
  if (!cli_linked) {
    steps.push({
      id: "link_machine",
      title: "Link this company to your machine",
      detail: "Settings → Connections → Connect this machine, then approve the code it shows as the company's owner."
        + " Or, where the macOS Connect helper has installed the worker, run this in a terminal and approve the code it prints.",
      cmd: RELINK_COMMAND_AS_INSTALLED,
    });
  }
  steps.push({
    id: "install",
    title: `Install ${t.label}`,
    detail: `Put \`${t.binary}\` on PATH.`,
    cmd: null,
    href: t.install_url,
  });
  steps.push({
    id: "login",
    title: `Sign in to ${t.label} on this machine`,
    detail: "SessionTwin does not store your vendor login — billing stays with you (BYOK).",
    cmd: t.login_cmd,
  });
  if (!worker_online) {
    steps.push({
      id: "watch",
      title: "Keep the worker on shift",
      detail: "So the company can see which tools your machine can run.",
      cmd: "morning watch",
    });
  } else {
    steps.push({
      id: "refresh",
      title: "Confirm with doctor, then refresh",
      detail: "Watch heartbeats advertise ready tools. Restart watch if you just installed.",
      cmd: t.doctor_cmd,
    });
  }
  return steps;
}

/**
 * @param {object[]} environments raw or public Environment rows
 * @param {number} [nowMs]
 * @returns {Array<MachineToolDef & {
 *   connected: boolean,
 *   online: boolean,
 *   environment_id: string|null,
 *   environment_label: string|null,
 * }>}
 */
export function resolveMachineToolStatus(environments = [], nowMs = Date.now()) {
  const online = [];
  for (const env of environments || []) {
    const presence = environmentPresence(env, nowMs);
    if (presence.status !== "online") continue;
    const tools = new Set(
      (Array.isArray(env.tools) ? env.tools : []).map((u) => String(u).trim().toLowerCase()),
    );
    online.push({ env, tools });
  }

  return MACHINE_TOOLS.map((t) => {
    const ungoverned = machineToolIsUngoverned(t);
    const unproven = machineToolIsUnproven(t);
    const available = machineToolFounderAvailable(t);
    const hit = available ? online.find((row) => row.tools.has(t.uri)) : null;
    return {
      ...t,
      ungoverned,
      unproven,
      founder_available: available,
      connected: Boolean(hit),
      online: Boolean(hit),
      environment_id: hit?.env?.id || null,
      environment_label: hit?.env?.label || null,
    };
  });
}

/** Workspace flags for checklist / health. */
export function machineToolFlags(statuses) {
  const flags = {};
  for (const s of statuses || []) {
    const connected = Boolean(s.connected) && machineToolFounderAvailable(s);
    flags[`${s.id.replace(/-/g, "_")}_connected`] = connected;
  }
  flags.any_machine_tool_connected = asList(statuses).some(
    (s) => Boolean(s.connected) && machineToolFounderAvailable(s),
  );
  return flags;
}
