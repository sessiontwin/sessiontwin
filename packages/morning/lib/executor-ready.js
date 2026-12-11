/**
 * Tool readiness on the Execution Worker — not Claude-specific.
 * SessionTwin declares the tool; the customer machine must have it on PATH.
 *
 * IMPORTANT: `cli://script` is demo/test only. Advertising it as a live worker
 * tool made doctor always green (Node is always present) while Claude/Codex
 * were missing — false confidence for Company OS.
 *
 * ── A MACHINE DOES NOT ADVERTISE A TOOL IT CANNOT RUN ────────────────────────
 *
 * This file used to hold its own table of binaries, and one row of it was a
 * different program from the one stwin spawns:
 *
 *     cursor: { bin: "cursor" }          ← the Cursor IDE launcher
 *     stwin  participant "cursor"        ← command "cursor-agent"
 *
 * Measured on the authoring machine 2026-08-10:
 *
 *     which cursor        /Users/…/.local/bin/cursor      present
 *     which cursor-agent  not found                       absent
 *
 * So `detectWorkerTools()` advertised `cli://cursor` to Mission Control, the
 * cloud handed this machine a Cursor-pinned mission, `run.js` mapped it to
 * `--failover cursor`, and stwin refused at handover for a binary that is not
 * installed. The mission was claimed and could not run — and the runtime's own
 * `src/participant.js` warns in prose against exactly this pointer, because the
 * IDE launcher "would spawn a GUI window and exit 0".
 *
 * The same defect in a second row: `run.js` sent `--failover gemini` while the
 * registry id is `gemini-cli`, so `stwin run` died with `unknown participant`.
 *
 * A hand-copied list drifts; that is how both of those exist. So this file no
 * longer states which binary belongs to which tool. It states ONE table — which
 * advertised `cli://` slug means which stwin PARTICIPANT ID — and asks the
 * registry itself for everything else: the binary to probe, the governance to
 * install, and the name to put after `--failover`.
 *
 * The registry is reachable: `morning`'s package.json declares
 * `"stwin": "file:../stwin"` and stwin's package.json exports `./participant`.
 * If that import ever fails, this module fails LOUDLY at load rather than
 * falling back to a guess — a probe that cannot read what stwin will spawn
 * cannot answer whether this machine can run it, and "I could not tell" must
 * never be spent as "it is ready".
 */
import { spawn, spawnSync } from "node:child_process";
import { DEFAULT_ADAPTERS, GOVERNANCE_FLAVOURS } from "stwin/participant";
import { which } from "./which.js";

/**
 * THE SINGLE NAMED TABLE. Advertised slug → stwin participant id.
 *
 * This is the only place in `morning` allowed to name a stwin participant, and
 * it is the only thing here that could drift from the registry — which is why
 * `test/a-machine-does-not-advertise-a-tool-it-cannot-run.test.js` compares
 * every value in it against `DEFAULT_ADAPTERS` at test time rather than
 * restating them.
 *
 * The slug and the id are NOT always the same string, and pretending otherwise
 * is the `gemini` defect: `cli://gemini` is the wire vocabulary Mission Control
 * and the CLI already use, `gemini-cli` is what stwin's registry calls it. Both
 * are true; the mapping between them has to exist somewhere, once.
 */
export const EXECUTOR_TABLE = Object.freeze({
  "claude-code": Object.freeze({ participant: "claude-code", label: "Claude Code CLI" }),
  codex: Object.freeze({ participant: "codex", label: "Codex CLI" }),
  cursor: Object.freeze({ participant: "cursor", label: "Cursor agent CLI" }),
  gemini: Object.freeze({ participant: "gemini-cli", label: "Gemini CLI" }),
  script: Object.freeze({ participant: "script", label: "Node (script executor — demo only)" }),
});

/** Production worker tools — never include cli://script. */
export const PRODUCTION_TOOL_SLUGS = Object.freeze([
  "claude-code",
  "codex",
  "cursor",
  "gemini",
]);

/**
 * The scan executor — Stage 3 (2026-08-29). Deliberately NOT a row in
 * EXECUTOR_TABLE: every row there is pinned against stwin's DEFAULT_ADAPTERS,
 * and a scan has no participant — no model, no brief, no supervision. It is
 * scan-claim.js running git + the graph builder locally. Smuggling it through
 * as `script` would hand it to a supervised participant and produce an
 * Inferred map where a Detected one was promised.
 */
export const SCAN_EXECUTOR_URI = "cli://scan";

/**
 * Honest readiness for the scan lane: git on PATH is the requirement; the
 * graphify CLI is an upgrade, never a gate (scan-map falls back to names-only
 * derivation and stwin/graph has a native builder).
 */
export function scanToolReady({ env, execPath } = {}) {
  const gitAt = which("git", env || process.env, execPath);
  if (!gitAt) {
    return { ok: false, slug: "scan", label: "Local repo scan", detail: "git not on PATH" };
  }
  const graphifyAt = which("graphify", env || process.env, execPath);
  return {
    ok: true,
    slug: "scan",
    label: "Local repo scan",
    detail: graphifyAt ? "git + graphify on PATH" : "git on PATH (graphify absent — native graph fallback)",
  };
}

/**
 * Spellings that resolve to a canonical advertised slug.
 *
 * Derived from the table rather than typed out, so a new row cannot arrive with
 * half its aliases. `claude` is the one entry that is neither a slug nor a
 * participant id — it is what an operator types, and it has always resolved to
 * `claude-code`.
 */
const SLUG_ALIASES = (() => {
  const m = new Map();
  for (const [slug, meta] of Object.entries(EXECUTOR_TABLE)) {
    for (const spelling of [slug, meta.participant]) {
      m.set(spelling, slug);
      m.set(spelling.replace(/-/g, ""), slug);
    }
  }
  m.set("claude", "claude-code");
  return m;
})();

/** @param {string} executorUri e.g. cli://claude-code */
export function failoverSlug(executorUri) {
  const raw = String(executorUri || "").trim();
  if (!raw) return "unknown";
  const slug = raw.includes("://") ? raw.split("://").pop() : raw;
  const id = String(slug || "").toLowerCase().replace(/[^a-z0-9-]/g, "");
  if (!id) return "unknown";
  return SLUG_ALIASES.get(id) || id;
}

/**
 * The stwin participant id `--failover` must be given for this executor, or
 * `null` when no row of the table claims it.
 *
 * `null` is a refusal, never a default. `run.js` used to pass the slug through
 * untranslated, which is how `--failover gemini` reached a registry that has no
 * such id and killed the run with a stack-adjacent `die()`.
 */
export function participantIdFor(executorUri) {
  const slug = failoverSlug(executorUri);
  return EXECUTOR_TABLE[slug]?.participant ?? null;
}

function adapterFor(participantId) {
  return DEFAULT_ADAPTERS.find((a) => a.id === participantId) || null;
}

/**
 * The binaries stwin will need on PATH before it can spawn this participant —
 * read from the registry, never restated here.
 *
 * `requires` is what `available()` in stwin actually shells out for, so it is
 * the authority. An adapter that declares none is probed on its `command`,
 * which is the program `launch()` spawns. Returns `null` for a participant the
 * registry does not have, so callers fail closed rather than probing nothing
 * and calling the empty result a pass (rule 11 — `[].every(…)` is `true`).
 */
export function requiredBinaries(participantId) {
  const a = adapterFor(participantId);
  if (!a) return null;
  const declared = Array.isArray(a.requires) && a.requires.length ? a.requires : [a.command];
  const bins = declared.map((b) => String(b || "").trim()).filter(Boolean);
  return bins.length ? bins : null;
}

/**
 * The governance flavour this participant's effects only reach the ledger
 * through, as stwin declares it — or `null` when it declares none.
 *
 * Returned as the flavour DESCRIPTOR (`{agent, settings, installTarget}`) so
 * `ensureHooks` installs and checks the right files without morning holding a
 * second copy of which file belongs to which agent.
 */
export function governanceFlavourFor(participantId) {
  const a = adapterFor(participantId);
  const required = a?.governance;
  if (required === undefined || required === null) return null;
  return GOVERNANCE_FLAVOURS[required] ? { id: required, ...GOVERNANCE_FLAVOURS[required] } : null;
}

/**
 * Is every binary this participant needs present right now?
 *
 * `env` / `execPath` are threaded through to `which` rather than left to its
 * `process.*` defaults. This is not only for tests: `which` searches beyond
 * `PATH` on purpose (`dirname(execPath)` and `$HOME/.local/bin`, so a launchd
 * worker with a minimal PATH still finds `claude`). With those defaults hidden
 * inside the call, "this tool is absent" was not expressible — narrowing PATH
 * did not narrow the search, so a machine with `~/.local/bin/cursor-agent`
 * advertised `cli://cursor` no matter what the caller set.
 */
function binariesPresent(participantId, { env, execPath } = {}) {
  const bins = requiredBinaries(participantId);
  if (!bins) return { ok: false, missing: null, bins: [] };
  const missing = bins.filter((b) => !which(b, env, execPath));
  return { ok: missing.length === 0, missing, bins };
}

/**
 * Tools this worker can advertise to SessionTwin for live claims.
 *
 * A tool is advertised only when the EXACT binary stwin will spawn is present.
 * Nothing here enumerates names that are wrong — there is no denylist — because
 * the only name it ever consults is the registry's own.
 *
 * @param {{ includeDemoScript?: boolean, env?: object, execPath?: string }} [opts]
 *   `includeDemoScript` is only for morning watch --demo. `env` / `execPath`
 *   default to this process's; pass them to ask the question about a machine
 *   other than this one (see `binariesPresent`).
 */
export function detectWorkerTools({ includeDemoScript = false, env, execPath } = {}) {
  const tools = [];
  const where = { env, execPath };
  for (const slug of PRODUCTION_TOOL_SLUGS) {
    const participant = EXECUTOR_TABLE[slug]?.participant;
    if (!participant) continue;
    if (binariesPresent(participant, where).ok) tools.push(`cli://${slug}`);
  }
  if (includeDemoScript && binariesPresent(EXECUTOR_TABLE.script.participant, where).ok) {
    tools.push("cli://script");
  }
  // Deliberately NOT here: cli://scan. This function answers "which AGENT
  // CLIs can this machine run" — `morning run` refuses on an empty answer,
  // and a machine with git but no agent must still hear "no agent CLI".
  // The scan lane is advertised by workerWireTools() below, which is what
  // the cloud senders use.
  return tools;
}

/**
 * The tools list the WIRE carries — agent CLIs plus the scan lane. The cloud's
 * executorClaimAllowed matches a scan mission's cli://scan against this, while
 * every local "is there an agent" question keeps using detectWorkerTools.
 */
export function workerWireTools(opts = {}) {
  const tools = detectWorkerTools(opts);
  if (scanToolReady(opts).ok) tools.push(SCAN_EXECUTOR_URI);
  return tools;
}

/**
 * The `morning watch` banner's tools line (F265): the wire list the claim loop
 * sends, never a hard-coded executor — a Codex-only Mac was told it ran
 * Claude Code.
 */
export function watchToolsLine(opts = {}) {
  const tools = workerWireTools(opts);
  return `tools ${tools.join(", ") || "none — this Mac will claim nothing"}`;
}

/**
 * PATH presence only — no `--version` spawn. Watch uses this before claim
 * because launchd can hang inside `claude --version` past spawnSync timeout.
 */
export function executorOnPath(executorUri) {
  const need = String(executorUri || "").trim();
  if (need === SCAN_EXECUTOR_URI) return scanToolReady();
  const slug = failoverSlug(need);
  const label = EXECUTOR_TABLE[slug]?.label || "Unknown executor";
  if (!need) {
    return { ok: false, slug, label, detail: "no executor URI" };
  }
  const tools = detectWorkerTools({ includeDemoScript: false });
  if (tools.includes(need)) {
    return { ok: true, slug, label, detail: "on PATH" };
  }
  return { ok: false, slug, label, detail: `${need} not on PATH` };
}

/**
 * @param {string} executorUri
 * @param {{ env?: object, execPath?: string }} [where] — default to this
 *   process's; pass them to ask about a machine other than this one.
 * @returns {{ ok: boolean, slug: string, label: string, detail: string }}
 */
export function checkExecutorReady(executorUri, { env, execPath } = {}) {
  // The scan lane answers for itself — an honest probe naming what it found,
  // never smuggled through the participant table (which would fail closed).
  if (String(executorUri || "").trim() === SCAN_EXECUTOR_URI) {
    return scanToolReady({ env, execPath });
  }
  const slug = failoverSlug(executorUri);
  const meta = EXECUTOR_TABLE[slug];
  if (!meta) {
    // Fail closed — never pretend an unknown executor is Claude.
    return {
      ok: false,
      slug: slug || "unknown",
      label: "Unknown executor",
      detail: `unsupported executor slug "${slug || ""}" — refuse (no silent Claude fallback)`,
    };
  }

  const bins = requiredBinaries(meta.participant);
  if (!bins) {
    // The registry does not know this participant, so nothing here knows what
    // would be spawned. Refuse rather than probe a name of our own choosing.
    return {
      ok: false,
      slug,
      label: meta.label,
      detail: `stwin's participant registry has no "${meta.participant}" — refuse (nothing here knows which binary would run)`,
    };
  }

  const missing = bins.filter((b) => !which(b, env, execPath));
  if (missing.length) {
    return {
      ok: false,
      slug,
      label: meta.label,
      // Names the binary stwin spawns, which is the whole point: an operator
      // told "cursor not found" while `which cursor` succeeds learns nothing.
      detail: `${missing.join(", ")} not found on PATH`,
    };
  }

  if (slug === "script") {
    // Demo/test only — never treat as production-ready by itself.
    return {
      ok: true,
      slug,
      label: meta.label,
      detail: "demo script executor (node) — not a production worker tool",
    };
  }

  const bin = which(bins[0], env, execPath);
  const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 5000 });
  const ok = r.status === 0;
  return {
    ok,
    slug,
    label: meta.label,
    detail: ok
      ? (r.stdout || r.stderr || `${bins[0]} ready`).trim().slice(0, 120)
      : `${bins[0]} on PATH but version check failed`,
  };
}

/* ── CAN THE EXECUTOR ACTUALLY START? ─────────────────────────────────────────
 *
 * REPORTED IN THE 2026-10-07 BUILD BRIEF (not re-measured here): the real-repo
 * worker completed 5 of 49 claims, mostly because `claude` could not start —
 * and those failures happened AFTER the claim, so each one spent one of the mission's
 * three lifetime claims (sessiontwin supabase `_shared/claim.ts`) on a machine
 * that could never have run it. The pre-claim gate was `executorOnPath`: PATH
 * presence and nothing else. A binary that is present and cannot run, and a
 * binary that runs with no credential, both passed it.
 *
 * `executorOnPath` stayed zero-spawn because launchd could hang inside
 * `claude --version` past `spawnSync`'s timeout. The reason is mechanical:
 * `spawnSync` kills the child it started and then waits for the pipes to
 * close, and a grandchild that inherited stdout keeps them open. The probe
 * below therefore never uses `spawnSync`. It spawns in its own process group,
 * and on the deadline it SIGKILLs the whole group and answers WITHOUT waiting
 * for the pipes — a timeout is an answer ("cannot start"), never a hang.
 *
 * What it asks, in order, and the first "no" is the answer:
 *   1. path        — the binary stwin will spawn resolves (the registry's own
 *                    name, exactly as `checkExecutorReady` reads it);
 *   2. version     — `<bin> --version` exits 0 within the bound;
 *   3. credential  — for Claude Code, `claude auth status` exits 0 within the
 *                    bound (it exits 1 with `"loggedIn": false` when no
 *                    credential is present — measured with an empty HOME).
 *
 * §38: for the other CLIs no credential command is wired here, and the probe
 * says `credential: "not_checked"` rather than claiming one is present. A
 * credential probe that times out or cannot be spawned is `unknown`, and
 * unknown is NOT ready — "I could not tell" is never spent as "it is ready".
 */

/** How long one probe command may take before it is killed and called a refusal. */
export const DEFAULT_EXECUTOR_PROBE_TIMEOUT_MS = 10_000;

export function executorProbeTimeoutMs(env = process.env) {
  const n = Number(env?.MORNING_EXECUTOR_PROBE_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_EXECUTOR_PROBE_TIMEOUT_MS;
}

/**
 * The credential question per advertised slug — only where the CLI itself has
 * a status command whose exit code answers it. Absent slug → `not_checked`.
 */
export const CREDENTIAL_PROBES = Object.freeze({
  "claude-code": Object.freeze({
    args: Object.freeze(["auth", "status"]),
    fix: "sign in to Claude Code on this machine: `claude auth login` (as the user the worker runs as)",
  }),
});

const OUTPUT_CAP = 4096;

function killGroup(child) {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/**
 * Run one short command with a hard deadline that cannot be outwaited.
 *
 * @returns {Promise<{status: number|null, signal: string|null, timedOut: boolean,
 *   error: string|null, stdout: string, stderr: string}>}
 */
export function runBounded(bin, args, { env = process.env, timeoutMs = DEFAULT_EXECUTOR_PROBE_TIMEOUT_MS, cwd } = {}) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let exited = null;
    let settled = false;
    let child = null;
    let timer = null;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      // Never keep the event loop alive for a grandchild's pipe.
      try { child?.stdout?.destroy(); } catch { /* ignore */ }
      try { child?.stderr?.destroy(); } catch { /* ignore */ }
      resolve({ stdout, stderr, ...r });
    };
    try {
      child = spawn(bin, args, {
        env,
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        // Its own process group, so the deadline can kill everything it started.
        detached: process.platform !== "win32",
      });
    } catch (err) {
      finish({ status: null, signal: null, timedOut: false, error: err?.code || err?.message || String(err) });
      return;
    }
    timer = setTimeout(() => {
      killGroup(child);
      if (exited) {
        // The program answered; only something it left behind held the pipes.
        finish({ status: exited.status, signal: exited.signal, timedOut: false, error: null });
      } else {
        finish({ status: null, signal: "SIGKILL", timedOut: true, error: null });
      }
    }, timeoutMs);
    child.stdout?.on("data", (d) => { if (stdout.length < OUTPUT_CAP) stdout += d; });
    child.stderr?.on("data", (d) => { if (stderr.length < OUTPUT_CAP) stderr += d; });
    child.on("error", (err) => {
      finish({ status: null, signal: null, timedOut: false, error: err?.code || err?.message || String(err) });
    });
    child.on("exit", (status, signal) => { exited = { status, signal }; });
    child.on("close", (status, signal) => {
      const s = exited || { status, signal };
      finish({ status: s.status, signal: s.signal, timedOut: false, error: null });
    });
  });
}

function firstLine(text) {
  return String(text || "").split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 160) || "";
}

function seconds(ms) {
  return ms >= 1000 ? `${Math.round(ms / 100) / 10}s` : `${ms}ms`;
}

/** `claude auth status` prints JSON by default; older builds print text. Read what is there. */
function authSummary(stdout) {
  try {
    const j = JSON.parse(String(stdout || "").trim());
    if (j && typeof j === "object") {
      return { loggedIn: typeof j.loggedIn === "boolean" ? j.loggedIn : null, method: j.authMethod ? String(j.authMethod) : null };
    }
  } catch {
    /* not JSON */
  }
  return { loggedIn: null, method: null };
}

/**
 * Can this machine START the executor a mission names — not merely find it?
 *
 * @param {string} executorUri
 * @param {{ env?: object, execPath?: string, timeoutMs?: number }} [opts]
 * @returns {Promise<{ ok: boolean, slug: string, label: string,
 *   stage: "path"|"version"|"credential"|"ready",
 *   credential: "present"|"absent"|"unknown"|"not_checked"|"not_required",
 *   detail: string, fix: string|null, version?: string }>}
 */
export async function probeExecutorStart(executorUri, { env = process.env, execPath, timeoutMs } = {}) {
  const need = String(executorUri || "").trim();
  if (need === SCAN_EXECUTOR_URI) {
    const r = scanToolReady({ env, execPath });
    return {
      ...r,
      stage: r.ok ? "ready" : "path",
      credential: "not_required",
      fix: r.ok ? null : "install git on this machine",
    };
  }
  const slug = failoverSlug(need);
  const meta = EXECUTOR_TABLE[slug];
  if (!meta) {
    return {
      ok: false,
      slug: slug || "unknown",
      label: "Unknown executor",
      stage: "path",
      credential: "unknown",
      detail: `unsupported executor "${need}" — refuse (no silent Claude fallback)`,
      fix: "re-enqueue the mission with a cli:// executor this machine runs",
    };
  }
  const bins = requiredBinaries(meta.participant);
  if (!bins) {
    return {
      ok: false,
      slug,
      label: meta.label,
      stage: "path",
      credential: "unknown",
      detail: `stwin's participant registry has no "${meta.participant}" — nothing here knows which binary would run`,
      fix: "upgrade morning/stwin on this machine",
    };
  }
  const missing = bins.filter((b) => !which(b, env, execPath));
  if (missing.length) {
    return {
      ok: false,
      slug,
      label: meta.label,
      stage: "path",
      credential: "unknown",
      detail: `${missing.join(", ")} not found on PATH`,
      fix: `install ${missing.join(", ")} where the worker can find it (its PATH, or ~/.local/bin)`,
    };
  }
  if (slug === "script") {
    return {
      ok: true,
      slug,
      label: meta.label,
      stage: "ready",
      credential: "not_required",
      detail: "demo script executor (node) — not a production worker tool",
      fix: null,
    };
  }

  const bound = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : executorProbeTimeoutMs(env);
  const bin = bins[0];
  const binPath = which(bin, env, execPath);
  const v = await runBounded(binPath, ["--version"], { env, timeoutMs: bound });
  if (v.timedOut || v.error || v.status !== 0) {
    const why = v.timedOut
      ? `\`${bin} --version\` did not answer within ${seconds(bound)} and was killed`
      : v.error
        ? `${binPath} could not be spawned (${v.error})`
        : `\`${bin} --version\` exited ${v.status ?? v.signal}`
          + `${firstLine(v.stderr || v.stdout) ? `: ${firstLine(v.stderr || v.stdout)}` : " with no output"}`;
    return {
      ok: false,
      slug,
      label: meta.label,
      stage: "version",
      credential: "unknown",
      detail: `${why} — ${binPath} is on PATH but cannot start`,
      fix: `repair or reinstall ${bin}: \`${bin} --version\` must exit 0 (run it as the user the worker runs as)`,
    };
  }
  const version = firstLine(v.stdout || v.stderr) || `${bin} answered --version`;

  const cred = CREDENTIAL_PROBES[slug];
  if (!cred) {
    return {
      ok: true,
      slug,
      label: meta.label,
      stage: "ready",
      credential: "not_checked",
      version,
      detail: `${version} · credential not checked (no status command is wired for ${meta.label})`,
      fix: null,
    };
  }
  const shown = `${bin} ${cred.args.join(" ")}`;
  const c = await runBounded(binPath, [...cred.args], { env, timeoutMs: bound });
  if (c.timedOut || c.error) {
    return {
      ok: false,
      slug,
      label: meta.label,
      stage: "credential",
      credential: "unknown",
      version,
      detail: c.timedOut
        ? `\`${shown}\` did not answer within ${seconds(bound)} and was killed — whether a credential is present is UNKNOWN, and unknown is not ready`
        : `\`${shown}\` could not be spawned (${c.error}) — whether a credential is present is UNKNOWN`,
      fix: cred.fix,
    };
  }
  const auth = authSummary(c.stdout);
  if (c.status === 0 && auth.loggedIn !== false) {
    return {
      ok: true,
      slug,
      label: meta.label,
      stage: "ready",
      credential: "present",
      version,
      detail: `${version} · \`${shown}\` exit 0${auth.method ? ` (${auth.method})` : ""}`,
      fix: null,
    };
  }
  return {
    ok: false,
    slug,
    label: meta.label,
    stage: "credential",
    credential: "absent",
    version,
    detail: `${version} · no credential: \`${shown}\` exited ${c.status ?? c.signal}`
      + `${auth.loggedIn === false ? " (loggedIn: false)" : ""}`,
    fix: cred.fix,
  };
}
