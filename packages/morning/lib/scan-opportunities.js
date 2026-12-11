/**
 * AUTOMATABLE WORK, OBSERVED — the opportunity half of a repo scan.
 *
 * Criterion 3 (docs/ACCEPTANCE-23.md): "opportunity rows each carry a runnable
 * command + observed output". Observing output means running a repository's
 * own build and test tooling on this machine, which is item P8
 * of the 2026-09-02 decision packet. The ruling taken on it (2026-10-03,
 * option b): the scan may run a repository's own tooling ONLY for a repository
 * the founder registered themselves in their workspace, ONLY here — the governed
 * worker on their machine — never in the cloud, never for a repository nobody
 * registered.
 *
 * HOW EACH HALF OF THAT RULE IS HELD.
 *
 *   registered themselves   A scan mission exists only for a repository row of
 *                        their workspace: `start_repo_scan` refuses any other
 *                        (`scan_repo_unregistered`), and that door and
 *                        `register_repo` are owner-only (`requireOwnerMutation`).
 *                        The plane checks it again where the rows land
 *                        (`scan_result` binds them to the registered row or
 *                        refuses). Here, a claim that names no owner/name runs
 *                        nothing at all (`claimNamesRegisteredRepo`).
 *   on their machine       This file is the only place a command runs. The plane
 *                        stores what came up; it executes nothing.
 *   governed             Each command runs through stwin's own `verify()` — a
 *                        clean checkout of HEAD, its install step, its egress
 *                        sandbox, its per-predicate time budget, its refusal of
 *                        local-build hazards — in a child process under the
 *                        same environment `stwin` gets (`stwinChildEnv`). That
 *                        is exactly how lib/repo-tests.js measures a mission's
 *                        baseline; nothing here runs `sh -c` itself.
 *
 * WHICH COMMANDS. Only ones the repository's own manifests name, read at the
 * commit being scanned (`git show HEAD:<manifest>`, never the working tree —
 * the verifier runs HEAD), and only for a fixed set of entry NAMES that check
 * work rather than ship it: test, build, lint, typecheck, check. A `deploy`,
 * `release` or `publish` script is never a candidate, whatever it says. The
 * command TEXT is this machine's (`commandFor`), built from the entry name —
 * never a string lifted out of the manifest — so a script body can choose
 * whether it is listed, never what the line says (the G-4 rule of
 * lib/done-when.js, kept).
 *
 * WHAT GOES UP. Per command: the manifest, the entry, the command, the commit,
 * the exit code, the wall time of the governed run, and a bounded tail of the
 * output — secrets masked (`redactSecrets`, the ledger's own shapes), local
 * paths replaced, at most OUTPUT_TAIL_LINES lines of at most MAX_OUTPUT_LINE
 * characters each. MAX_OUTPUT_LINE is the plane's `MAX_STRING_IN_AREA` — the
 * same bound past which a string is "long enough to be file contents" — so the
 * scan's privacy rule is reused, not re-invented, and the plane refuses a
 * longer one at the door. The manifest itself never goes up.
 *
 * A command that could not be run to an exit code (refused, timed out, killed,
 * never spawned) is NOT an opportunity row: "observed output" with no
 * observation would be the exact fiction §38 forbids. It is named in the scan's
 * note step instead, with the verifier's reason.
 */
import { spawn } from "node:child_process";
import { git } from "./git.js";
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { redactSecrets } from "./ledger.js";
import { stwinChildEnv } from "./stwin.js";

const THIS_FILE = fileURLToPath(import.meta.url);

/** The entry names that check work rather than ship it. Closed: a new one is a reviewed edit. */
export const CHECK_ENTRIES = Object.freeze(["test", "build", "lint", "typecheck", "check"]);

/** The manifests a candidate may come from, and nothing else. */
export const OPPORTUNITY_MANIFESTS = Object.freeze(["package.json", "Makefile", "pyproject.toml"]);

/** pyproject's one entry: a `[tool.pytest…]` table means the repo runs pytest. */
export const PYTEST_ENTRY = "tool.pytest";

/** At most this many commands per scan — a scan is a survey, not a CI run. */
export const MAX_OPPORTUNITIES = 8;
/** The tail's bounds. MAX_OUTPUT_LINE mirrors the plane's MAX_STRING_IN_AREA (_shared/repo-scan.ts). */
export const OUTPUT_TAIL_LINES = 8;
export const MAX_OUTPUT_LINE = 200;
/** Each command's budget inside the verifier (its own default is 10 minutes). */
export const COMMAND_BUDGET_MS = 240_000;
/** Room for the clean checkout and the install step on top of the command. */
const SETUP_BUDGET_MS = 300_000;

/** The closed key set of one opportunity row, as the plane checks it. */
export const OPPORTUNITY_KEYS = Object.freeze([
  "manifest", "entry", "command", "commit_sha", "exit_code", "duration_ms", "output_tail",
]);

/** `npm init`'s default `scripts.test` — it exits 1 by design and tests nothing. */
const NPM_PLACEHOLDER = /no test specified/i;

/**
 * The command this machine runs for a manifest entry, or null when the pair is
 * not one it runs. The ONLY place a command's text is made.
 */
export function commandFor(manifest, entry) {
  const e = String(entry ?? "");
  if (manifest === "package.json" && CHECK_ENTRIES.includes(e)) {
    return e === "test" ? "npm test" : `npm run ${e}`;
  }
  if (manifest === "Makefile" && CHECK_ENTRIES.includes(e)) return `make ${e}`;
  if (manifest === "pyproject.toml" && e === PYTEST_ENTRY) return "python3 -m pytest -q";
  return null;
}

/** `git show <rev>:<path>` — the blob at the scanned commit, or null when it is not there. */
function showAt(repo, rev, path) {
  try {
    return git(repo, ["show", `${rev}:${path}`], {
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/** Makefile targets declared on a rule line (`a b: deps`), never a variable (`a := b`). */
export function makefileTargets(text) {
  const out = new Set();
  for (const line of String(text || "").split("\n")) {
    if (/^[\t ]/.test(line) || line.startsWith("#")) continue;
    const m = /^([^:#=]+?)\s*:(?![:=])/.exec(line);
    if (!m) continue;
    for (const t of m[1].trim().split(/\s+/)) if (t) out.add(t);
  }
  return [...out];
}

/** Does a pyproject declare a pytest table? */
export function pyprojectRunsPytest(text) {
  return /^\s*\[tool\.pytest(\.ini_options)?\]\s*$/m.test(String(text || ""));
}

/**
 * The candidates the repository's own manifests name at `rev`.
 *
 * @param {string} repo
 * @param {{rev?: string, read?: (repo: string, rev: string, path: string) => string|null}} [opts]
 * @returns {Array<{manifest: string, entry: string, command: string}>}
 */
export function discoverManifestCommands(repo, { rev = "HEAD", read = showAt } = {}) {
  const out = [];
  const add = (manifest, entry) => {
    const command = commandFor(manifest, entry);
    if (command && !out.some((c) => c.command === command)) out.push({ manifest, entry, command });
  };

  const pkgText = read(repo, rev, "package.json");
  if (pkgText != null) {
    let pkg = null;
    try { pkg = JSON.parse(pkgText); } catch { pkg = null; }
    const scripts = pkg && typeof pkg.scripts === "object" && pkg.scripts ? pkg.scripts : {};
    for (const entry of CHECK_ENTRIES) {
      const body = scripts[entry];
      if (typeof body !== "string" || !body.trim()) continue;
      if (entry === "test" && NPM_PLACEHOLDER.test(body)) continue;
      add("package.json", entry);
    }
  }

  const makeText = read(repo, rev, "Makefile");
  if (makeText != null) {
    const targets = new Set(makefileTargets(makeText));
    for (const entry of CHECK_ENTRIES) if (targets.has(entry)) add("Makefile", entry);
  }

  const pyText = read(repo, rev, "pyproject.toml");
  if (pyText != null && pyprojectRunsPytest(pyText)) add("pyproject.toml", PYTEST_ENTRY);

  return out.slice(0, MAX_OPPORTUNITIES);
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function realOrSelf(p) {
  try { return realpathSync(p); } catch { return p; }
}

/**
 * A command's output, made fit to leave the machine: secrets masked, local
 * paths replaced, the last OUTPUT_TAIL_LINES non-empty lines, each at most
 * MAX_OUTPUT_LINE characters.
 *
 * @param {string} text
 * @param {{repo?: string}} [opts]
 * @returns {string[]}
 */
export function boundedTail(text, { repo = "" } = {}) {
  let s = redactSecrets(String(text ?? "")).replace(ANSI, "");
  const roots = [repo, repo && realOrSelf(repo), homedir(), realOrSelf(homedir())]
    .filter((p) => p && p.length > 1)
    .sort((a, b) => b.length - a.length);
  for (const r of roots) s = s.split(r).join(r === repo || r === realOrSelf(repo) ? "<repo>" : "~");
  // Temp checkouts (the verifier's clean tree) and any other temp path.
  for (const t of [realOrSelf(tmpdir()), tmpdir()].sort((a, b) => b.length - a.length)) {
    if (t && t.length > 1) s = s.split(t).join("<tmp>");
  }
  s = s.replace(/(?:\/private)?\/var\/folders\/[^\s"'`)]+/g, "<tmp>")
    .replace(/(?:\/private)?\/tmp\/[^\s"'`)]+/g, "<tmp>")
    .replace(/\/(?:Users|home)\/[^/\s"'`)]+/g, "~");
  const lines = s.split(/\r?\n/).map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim());
  return lines.slice(-OUTPUT_TAIL_LINES).map((l) => (l.length > MAX_OUTPUT_LINE ? `${l.slice(0, MAX_OUTPUT_LINE - 1)}…` : l));
}

/** The scanned commit, or null when the repository has none. */
export function headSha(repo) {
  try {
    const sha = git(repo, ["rev-parse", "--verify", "HEAD"], {
      encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** A claim may run commands only when it names the registered owner/name it was enqueued for. */
export function claimNamesRegisteredRepo(claimed) {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(claimed?.repo || ""));
}

/**
 * Run ONE candidate under the governed posture and observe it.
 *
 * Never throws. Resolves `{row}` when the command ran to an exit code, or
 * `{unobserved: {command, reason}}` when it did not.
 *
 * @param {string} repo
 * @param {{manifest: string, entry: string, command: string}} candidate
 * @param {{sha: string, budgetMs?: number, boundMs?: number, env?: Record<string,string>}} opts
 */
export function observeCommand(repo, candidate, { sha, budgetMs = COMMAND_BUDGET_MS, boundMs = budgetMs + SETUP_BUDGET_MS, env = {} } = {}) {
  const unobserved = (reason) => ({ unobserved: { command: candidate.command, reason: String(reason).slice(0, MAX_OUTPUT_LINE) } });
  if (commandFor(candidate.manifest, candidate.entry) !== candidate.command) {
    return Promise.resolve(unobserved("not a command this machine runs for that manifest entry"));
  }
  return new Promise((done) => {
    let child;
    const started = Date.now();
    try {
      child = spawn(process.execPath, [THIS_FILE, "--observe", resolve(repo), sha, candidate.command, String(budgetMs)], {
        cwd: repo,
        env: stwinChildEnv(repo, env),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      done(unobserved(`the governed run could not be started: ${err?.message || err}`));
      return;
    }
    let stdout = "";
    let settled = false;
    const finish = (v) => { if (!settled) { settled = true; clearTimeout(timer); done(v); } };
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      finish(unobserved(`the governed run did not finish within ${Math.round(boundMs / 1000)}s`));
    }, boundMs);
    timer.unref?.();
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", () => {});
    child.on("error", (err) => finish(unobserved(`the governed run could not be started: ${err?.message || err}`)));
    child.on("close", () => {
      const line = stdout.split("\n").reverse().find((l) => l.startsWith("##opportunity "));
      let parsed = null;
      try { parsed = line ? JSON.parse(line.slice("##opportunity ".length)) : null; } catch { parsed = null; }
      if (!parsed) { finish(unobserved("the governed run returned no observation")); return; }
      if (!Number.isInteger(parsed.exitCode)) {
        finish(unobserved(parsed.detail || parsed.note || "the command produced no exit code"));
        return;
      }
      finish({
        row: {
          manifest: candidate.manifest,
          entry: candidate.entry,
          command: candidate.command,
          commit_sha: sha,
          exit_code: parsed.exitCode,
          duration_ms: Math.max(0, Number.isInteger(parsed.durationMs) ? parsed.durationMs : Date.now() - started),
          output_tail: boundedTail(parsed.output || "", { repo }),
        },
      });
    });
  });
}

/**
 * Discover and observe every candidate, renewing the lease before each one.
 *
 * @param {string} repo
 * @param {{
 *   renew?: () => Promise<{lost?: boolean}|void>,
 *   discover?: typeof discoverManifestCommands,
 *   observe?: typeof observeCommand,
 *   sha?: string|null,
 * }} [opts]
 * @returns {Promise<{rows: object[], unobserved: Array<{command: string, reason: string}>, commit_sha: string|null, stopped?: string}>}
 */
export async function runOpportunities(repo, {
  renew = async () => {},
  discover = discoverManifestCommands,
  observe = observeCommand,
  sha = headSha(repo),
} = {}) {
  if (!sha) return { rows: [], unobserved: [], commit_sha: null, stopped: "the repository has no commit to run" };
  const candidates = discover(repo, { rev: sha });
  const rows = [];
  const unobserved = [];
  for (const c of candidates) {
    let renewed = null;
    try { renewed = await renew(); } catch { renewed = null; }
    if (renewed && renewed.lost) {
      return { rows, unobserved, commit_sha: sha, stopped: "the claim lease was lost — no further command was run" };
    }
    const out = await observe(repo, c, { sha });
    if (out?.row) rows.push(out.row);
    else if (out?.unobserved) unobserved.push(out.unobserved);
  }
  return { rows, unobserved, commit_sha: sha };
}

/* ─────────────────────── the child: one verify() call ─────────────────────── */

async function observeMain(repo, sha, command, budgetMs) {
  const emit = (obj) => process.stdout.write(`\n##opportunity ${JSON.stringify(obj)}\n`);
  const { verify } = await import("stwin/verify");
  const contract = {
    version: 1,
    constraints: [],
    invariants: [],
    outcomes: [{ id: "opportunity", run: command, timeout_ms: budgetMs }],
    independence: "required",
    maxRepairs: 0,
  };
  const started = Date.now();
  // `preflight: true` for the reason lib/repo-tests.js passes it: there is no
  // executor at a scan, and that is a fact about the moment.
  const v = verify(contract, repo, { verifier: "scan-opportunities", baseRev: sha, preflight: true });
  const durationMs = Date.now() - started;
  const result = (v.results || []).find((r) => r && r.id === "opportunity") || null;
  const ev = (v.evidence || []).find((e) => e && e.id === "opportunity") || null;
  emit({
    exitCode: ev && Number.isInteger(ev.exitCode) ? ev.exitCode : null,
    durationMs,
    output: result?.output || "",
    detail: result?.detail || null,
    note: v.note || null,
  });
}

function isMain() {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(THIS_FILE); }
  catch { return false; }
}

if (process.argv[2] === "--observe" && isMain()) {
  const [, , , repo, sha, command, budget] = process.argv;
  observeMain(repo, sha, command, Number(budget) || COMMAND_BUDGET_MS).then(
    () => process.exit(0),
    (err) => {
      process.stdout.write(`\n##opportunity ${JSON.stringify({ exitCode: null, note: `the verifier threw: ${String(err?.message || err).slice(0, 180)}` })}\n`);
      process.exit(0);
    },
  );
}
