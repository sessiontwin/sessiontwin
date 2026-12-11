// Hook installer — wires Claude Code and Cursor agent tools to `stwin effect propose`.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, chmodSync, existsSync, renameSync, rmSync, lstatSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";
// One durable whole-file write for the entire runtime — see src/atomic.js
// for what a bare temp-then-rename does not survive.
import { writeFileAtomicSync } from "./atomic.js";



export { effectSpecForTool, hookKey, relPath, isExploratoryTool, graphExploreNudge, graphPresent } from "../hooks/lib.mjs";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS = join(PKG, "hooks");
const HOOK_FILES = ["lib.mjs", "pre-tool.mjs", "post-tool.mjs"];

/**
 * Binary path written into `.stwin/hooks/config.json`.
 *
 * Prefer PATH `stwin` over `PKG/bin/stwin.js`: the package path often lives under
 * iCloud (`…/Mobile Documents/…`) and reverse-sudoers for foreign-UID hooks match
 * `stwin` / `node …/stwin.js` without spaces. A spaced `.js` path made
 * `sudo -n -H -u <runtime> -- node <path>` miss the NOPASSWD rule → hooks saw
 * `stwin status` fail → refuse every tool.
 */
export function resolveHooksStwinBin(explicit) {
  if (explicit) return explicit;
  const which = spawnSync("sh", ["-c", "command -v stwin"], { encoding: "utf8" });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim();
  return join(PKG, "bin", "stwin.js");
}

/**
 * A `stwin` THE PARTICIPANT CAN ACTUALLY RUN.
 *
 * Measured 2026-09-18 on a live mission, and it is the whole of the incident:
 * a real `claude-code` participant, launched into REPAIRING exactly as the
 * design intends, ran
 *
 *     stwin repair --strategy "<how this attempt differs>"
 *
 * — the one command `isRepairDeclaration` admits and the brief and the hook's
 * own refusal both name — TWENTY-FOUR times, and every one came back:
 *
 *     Exit code 127 /bin/bash: line 1: stwin: command not found
 *
 * Twelve launches, 26 minutes, nothing changed, ABANDONED at the launch cap.
 * `stwin status` (B1c, the read that lets a refused participant investigate)
 * failed the same way. So did every other control-plane affordance this
 * runtime offers a participant. The participant also tried
 * `node <checkout>/bin/stwin.js status` — which would have worked — and
 * the hook refused it, correctly: `isRepairDeclaration` and
 * `isControlPlaneRead` admit the BARE name only, because `./stwin` is a file
 * the participant can write and admitting a path would hand a repo-local
 * executable a pass-through past the phase gate.
 *
 * Both halves were right on their own. Together they are a deadlock: the hook
 * demands a bare `stwin`, and nothing in this runtime ever put one where the
 * participant's shell would find it. `stwin` is on PATH only if a human ran
 * `npm link` or `npm i -g`, and nothing says they must.
 *
 * So the runtime supplies it. A one-line `sh` shim, rewritten at every launch,
 * exec-ing THIS runtime's own `bin/stwin.js` under the node that is running —
 * not whatever `stwin` a machine may happen to have, which would be a
 * participant talking to a different version of the thing governing it.
 *
 * WHERE, and why it is the answer rather than a temp directory: beside the
 * hooks, under `.stwin/`, and added to the hook's own PROTECTED list in the
 * same change — so the file that makes the bare name resolve is exactly as
 * unwritable to the participant as the hook scripts it stands beside. A shim
 * under `/tmp` would be governed by nothing but `file.write`, which the
 * shipped policy ALLOWs. The participant in the incident guessed
 * `ls .stwin/bin` twice, unprompted; this is where it looked.
 *
 * WHAT IT DOES NOT FIX, stated rather than discovered: OS-user isolation
 * spawns through `sudo -n -u`, and sudo replaces PATH with `secure_path`. A
 * foreign-UID participant therefore still needs `stwin` installed on that
 * path. The default, and every launch measured here, is the direct spawn.
 */
export const PARTICIPANT_BIN_DIRNAME = "bin";

/** POSIX single-quoting, so a path with a space or a quote stays one word. */
function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/**
 * Write `.stwin/bin/stwin` and return the directory to put on the child's PATH.
 *
 * Rewritten every call rather than skipped when present: the shim names an
 * absolute node and an absolute `stwin.js`, and a stale one from a moved
 * checkout is a `command not found` wearing a different number.
 *
 * 0755 on the file, and it buys less than it looks like it does: the enclosing
 * `.stwin/` is 0700, so a participant at a different UID cannot traverse into
 * this directory whatever the mode here says. That is the SAME reason the
 * foreign-UID case is not fixed by this function — measured, 0700 `.stwin`,
 * 0755 `.stwin/bin` — and it is stated twice on purpose, because a mode that
 * looks permissive is how a reader concludes the isolated path is covered.
 */
export function installParticipantBin(repo, { node = process.execPath, bin = join(PKG, "bin", "stwin.js") } = {}) {
  const dir = join(repo, ".stwin", PARTICIPANT_BIN_DIRNAME);

  // WHAT IS AT THAT PATH IS PART OF THE ANSWER, NOT A DETAIL OF WRITING TO IT.
  //
  // MEASURED 2026-09-18, adversarially, against this function:
  //
  //   a REGULAR FILE at `.stwin/bin`   mkdirSync threw EEXIST. `launch()`
  //       catches, warns, and spawns the participant ANYWAY with no PATH
  //       prepend — so the bare `stwin` is exit 127 again and the mission is
  //       the incident this file was written to end, on every launch, forever.
  //   a SYMLINK at `.stwin/bin`        mkdirSync({recursive:true}) SUCCEEDED,
  //       the shim was written THROUGH the link, and the path handed back to
  //       `launch()` — which puts it first on the participant's PATH —
  //       realpath'd outside `.stwin/` entirely. Every sentence written about
  //       this directory (0700 parent, on the PROTECTED list, beside the hooks)
  //       would then be about a directory that is not the one on PATH.
  //
  // So the runtime restores its own directory rather than working around what
  // it finds. This path belongs to the runtime — it is written here on every
  // launch and named in `RUNTIME_PROTECTED_PATHS` — so a non-directory at it is
  // either corruption or an attempt, and neither is operator data to preserve.
  // It is removed and said out loud, because a silent repair of a hostile input
  // is how the next reader concludes it never happens.
  try {
    const found = lstatSync(dir);
    if (!found.isDirectory() || found.isSymbolicLink()) {
      rmSync(dir, { recursive: true, force: true });
      process.stderr.write(
        `  ⚠ ${dir} was a ${found.isSymbolicLink() ? "symlink" : "file"}, not the runtime's own directory. `
        + "It has been replaced. The bare `stwin` the hook admits must resolve inside this repository, "
        + "and a link resolves somewhere this runtime has said nothing about.\n",
      );
    }
  } catch { /* absent is the ordinary case, and mkdirSync is next */ }

  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const shim = join(dir, "stwin");
  writeFileAtomicSync(shim,
    "#!/bin/sh\n"
    + "# Written by the stwin runtime at every launch. The hook admits the BARE\n"
    + "# name `stwin` and no path, so the name has to resolve to this runtime.\n"
    + `exec ${shQuote(node)} ${shQuote(bin)} "$@"\n`);
  chmodSync(shim, 0o755);
  return dir;
}

/**
 * Absent means "use the default". UNPARSEABLE MEANS STOP.
 *
 * This was `catch { return fallback }`, and every caller below is a merge whose
 * result is written straight back over the same file. So an unparseable
 * `.claude/settings.json` merged into `{}` and was replaced by stwin's two hook
 * entries ALONE — `permissions.allow`, `permissions.deny`, `env`, `model` and
 * `statusLine` all gone, no backup kept, `claude ✓ .claude/settings.json`
 * printed, exit 0. Reproduced three ways: a file truncated mid-save, a
 * zero-byte file, and a file carrying trailing garbage.
 *
 * Losing the deny-list is the half that is worse than losing settings: it
 * leaves the agent MORE permissive than the operator configured — `Bash(rm:*)`
 * and `WebFetch` silently allowed again — and it is the tool whose entire job
 * is to govern that agent which did it.
 *
 * `unreadableConfig` refuses before a byte is written, so reaching this throw
 * means the file was torn between that check and this read. That is still not
 * a fallback.
 */
function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  // No catch, deliberately. `unreadableConfig` refuses an unparseable file before
  // a byte is written, so this throws only if one is torn between that check and
  // this read — and throwing is the safe direction for a value that is about to
  // be written back over the file it came from. A custom message here was tried
  // and removed: mutating it back to `catch { return fallback }` left all 18
  // tests green, so it was an untested line pretending to be a guard.
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, body) {
  writeFileAtomicSync(path, JSON.stringify(body, null, 2) + "\n");
}

function mergeUnique(arr, entry, keyFn) {
  const keys = new Set(arr.map(keyFn));
  if (keys.has(keyFn(entry))) return arr;
  return [...arr, entry];
}

/**
 * Claude Code's half, and why the matcher no longer names tools either.
 *
 * It shipped a list of eleven names. A matcher is a regex over the tool name,
 * so a tool the list does not cover never reaches the hook AT ALL — ungoverned
 * by construction, whatever `effectSpecForTool` would have said about it. That
 * was survivable while the tool surface was fixed and known. It is not
 * survivable with MCP: `mcp__<server>__<operation>` names come from servers
 * installed after this build shipped, none of them match any of the eleven, and
 * an MCP server with filesystem or shell capability was therefore a complete
 * bypass of the runtime.
 *
 * The trade-off this reverses is written up in
 * `test/attack/the-matcher-and-the-classifier-cover-the-same-tools.test.js`,
 * which chose the narrow matcher for latency and declared the unknown-tool gap
 * as a documented limit. The gap stopped being a tail case.
 *
 * The latency it was protecting is paid where it belongs: `hooks/lib.mjs` keeps
 * an explicit allowlist of read-only tools and returns from `effectSpecForTool`
 * before spawning anything, so an ignored tool costs one short-lived node
 * process — which Read, Grep and Glob already cost, since they were routed for
 * the graph nudge.
 */
/**
 * The command line that runs one hook script — the PLAIN form, which the
 * PostToolUse entry still uses and which earlier installs wrote for both.
 */
export const legacyHookCommand = (name) => `"node" "$CLAUDE_PROJECT_DIR/.stwin/hooks/${name}"`;

/**
 * The PreToolUse command line, fail-closed.
 *
 * SEC-19, 2026-11-13. Claude Code treats a hook exit of 2 as "block" and ANY
 * other non-zero exit as a non-blocking error — the tool call proceeds. So the
 * plain `"node" ".../pre-tool.mjs"` failed OPEN whenever node could not run the
 * hook at all: the entry script deleted or renamed mid-mission, `lib.mjs`
 * missing so the import throws, node absent from PATH (127). `governed()`
 * checks the files exist at LAUNCH; nothing checked them on the 400th call.
 *
 * The wrapper keeps the hook's own answer whenever the hook produced one (0
 * or 2), and maps every other exit to 2 when `.stwin/events.jsonl` is
 * non-empty — the same "this repository is under a mission" evidence
 * `pre-tool.mjs` uses for a `stwin status` that could not be asked. With no
 * mission it passes the code through unchanged, so a repository that merely
 * has hooks installed is not locked out (the 2026-08-03 lesson).
 *
 * POSIX `sh` only (`[ -s ]`, `$?`), because that is what Claude Code hands a
 * hook command to on macOS and Linux. Not measured on Windows.
 */
export const failClosedHookCommand = (name) =>
  `${legacyHookCommand(name)}; rc=$?; ` +
  `[ "$rc" -eq 0 ] || [ "$rc" -eq 2 ] || [ ! -s "$CLAUDE_PROJECT_DIR/.stwin/events.jsonl" ] || ` +
  `{ echo "stwin: refusing — the governance hook ${name} did not give a verdict (exit $rc) and this repository is under a mission" >&2; rc=2; }; ` +
  `exit "$rc"`;

export function claudeSettings(repo) {
  const cmd = (name) => name === "pre-tool.mjs" ? failClosedHookCommand(name) : legacyHookCommand(name);
  // Every tool. `.*` rather than an omitted matcher: both mean the same thing
  // to Claude Code and to `governed()`, and the explicit form says so in the
  // file a human reads when they ask what is being governed here.
  const EVERY_TOOL = ".*";
  return {
    hooks: {
      PreToolUse: [{
        matcher: EVERY_TOOL,
        hooks: [{ type: "command", command: cmd("pre-tool.mjs"), timeout: 30 }],
      }],
      PostToolUse: [{
        matcher: EVERY_TOOL,
        hooks: [{ type: "command", command: cmd("post-tool.mjs"), timeout: 30 }],
      }],
    },
  };
}

/**
 * Cursor's half, and why it no longer names tools.
 *
 * It shipped `matcher: "Write|Shell|Read|Grep|Glob"` on preToolUse and
 * `"Write|Shell"` on postToolUse, beside a Claude matcher naming eleven tools.
 * The gap was not a style difference — it was four of the five ways an agent
 * changes the world: **Bash, Edit, MultiEdit and WebFetch appeared in Claude's
 * matcher and in neither of Cursor's.** If Cursor spells any of them the way
 * Claude does, every such call was installed-but-ungoverned: the hook present,
 * the settings green, `stwin hooks install` reporting `✓ .cursor/hooks.json`,
 * and nothing evaluating a single one of them. That is `governed()`'s own
 * `"NoSuchToolEver"` finding, shipped by the installer instead of smuggled in by
 * a reviewer.
 *
 * The obvious repair — copy Claude's eleven names across — is refused here. The
 * machine this was written on has no `cursor-agent` to ask, so any tool
 * vocabulary written here would be a guess, and a guessed matcher is exactly the
 * failure being fixed: it fires for nothing while every other check passes.
 *
 * An ABSENT matcher means "every tool" — the same convention `governed()`
 * already documents and enforces for Claude, and the one direction that cannot
 * be silently wrong. The cost of over-matching is a hook invocation on a tool
 * that turns out to be read-only, which `hooks/lib.mjs` already handles: it
 * classifies exploratory tools and returns without proposing an effect. The cost
 * of under-matching is the governance.
 *
 * ── OBSERVED 2026-08-11, and the caution above was well spent. ──────────────
 *
 * This paragraph used to end "nobody here has watched Cursor read this file".
 * Somebody has now. Against cursor-agent 2026.08.04-aaa8809, the exact JSON this
 * function returns was read and honoured:
 *
 *   · `preToolUse` and `postToolUse` are Cursor's real hook step names, and it
 *     resolves `.cursor/hooks.json` at the project root exactly as written.
 *   · An entry of `{command, timeout}` is accepted — no `type` field required.
 *   · The payload carries `hook_event_name`, `tool_name`, `tool_input`,
 *     `tool_use_id`, `workspace_roots` and `cursor_version`.
 *   · Answering `{"permission":"deny","user_message":…}` on `preToolUse`
 *     genuinely blocks the call — the write never happened.
 *
 * And the refusal to guess a matcher was vindicated for a reason nobody
 * predicted: Cursor's tool names turned out to be `Read` and `Write` — Claude's
 * vocabulary. Copying Claude's eleven names would have *worked by luck*. The
 * absent matcher was right for the better reason, and stays.
 *
 * Evidence: `observed/cursor.json` and the ledger beside it — whose hash chain
 * `provenBy()` verifies from genesis, so the six effects above are read out of a
 * chain rather than out of a file somebody could have typed. The ceiling on
 * that (unkeyed chain, minting code in this repo, no external anchor) is stated
 * on `observationPath` in src/participant.js and is not restated here.
 *
 * What the evidence does NOT cover: Cursor's full tool vocabulary. Two names
 * were observed out of however many exist, so `hooks/lib.mjs` may still meet a
 * Cursor tool it cannot classify — which it handles by escalating, not by
 * shrugging. Nor isolation: that run was same-uid, and the measured status of
 * isolated Cursor is on the `cursor` adapter in src/participant.js.
 */
export function cursorSettings(repo) {
  return {
    version: 1,
    hooks: {
      preToolUse: [{ command: ".stwin/hooks/pre-tool.mjs", timeout: 30 }],
      postToolUse: [{ command: ".stwin/hooks/post-tool.mjs", timeout: 30 }],
    },
  };
}

function mergeClaude(existing, patch) {
  const out = { ...existing, hooks: { ...(existing.hooks || {}) } };
  for (const [event, groups] of Object.entries(patch.hooks)) {
    let cur = out.hooks[event] || [];
    // An earlier install wrote the plain, fail-OPEN PreToolUse line. Replace it
    // rather than add beside it: two registrations of one hook is a second,
    // separately-coordinated governor, not an upgrade.
    if (event === "PreToolUse") {
      const legacy = legacyHookCommand("pre-tool.mjs");
      cur = cur.filter((g) => !(Array.isArray(g?.hooks) && g.hooks.length === 1 && g.hooks[0]?.command === legacy));
    }
    for (const group of groups) {
      cur = mergeUnique(cur, group, (g) => `${g.matcher}:${g.hooks?.[0]?.command}`);
    }
    out.hooks[event] = cur;
  }
  return out;
}

function mergeCursor(existing, patch) {
  const out = { version: patch.version, hooks: { ...(existing.hooks || {}) } };
  for (const [event, entries] of Object.entries(patch.hooks)) {
    let cur = out.hooks[event] || [];
    for (const entry of entries) {
      cur = mergeUnique(cur, entry, (e) => `${e.matcher}:${e.command}`);
    }
    out.hooks[event] = cur;
  }
  return out;
}

/**
 * Tokens a governed Cursor CLI needs on its allowlist so an authorised
 * `git` can actually run.
 *
 * Measured 2026-08-14 on mission mi_MSTAUAGU (local `.git`,
 * `--sandbox disabled`): `git add` was `vcs.commit` / ALLOW and 600ms
 * later the probe said nothing was staged. The operator CLI config is
 * `approvalMode: allowlist` with `permissions.allow: ["Shell(ls)"]`
 * only. Cursor's own docs: a hook `allow` does not override that
 * allowlist; only `deny` is authoritative. Headless `-p` cannot prompt,
 * so `git` is skipped and post-tool still resolves.
 *
 * `Shell(git)` is not `--force` / `--yolo`. The hook still evaluates
 * every call and can still deny. This only lets an already-authorised
 * commit touch the real repo under allowlist mode.
 */
export const CURSOR_CLI_GIT_ALLOW = "Shell(git)";

export function mergeCursorCliConfig(existing = {}) {
  const allow = Array.isArray(existing?.permissions?.allow)
    ? [...existing.permissions.allow]
    : [];
  if (!allow.includes(CURSOR_CLI_GIT_ALLOW)) allow.push(CURSOR_CLI_GIT_ALLOW);
  return {
    ...existing,
    permissions: {
      ...(existing.permissions || {}),
      allow,
      deny: Array.isArray(existing?.permissions?.deny) ? existing.permissions.deny : [],
    },
  };
}

/** A target this runtime cannot govern, or `null` when it can. */
export function unGovernable(root) {
  const r = spawnSync("git", ["rev-parse", "--is-inside-work-tree"],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (r.status !== 0 || String(r.stdout).trim() !== "true") {
    // Every refusal names the way out (B1b). This one has two, because the
    // mistake has two shapes: the wrong directory, or a tree nobody has
    // initialised yet.
    return `${root} is not a git repository — stwin governs work that git can verify\n` +
           `  install into the repository itself, or run: git init   (in ${root})`;
  }
  return null;
}

/**
 * The config files this install will MERGE INTO AND OVERWRITE, checked before
 * one of them is written.
 *
 * Same position and the same reason as `unGovernable`: install time is the only
 * moment a human is watching, and this is the last moment the operator's own
 * settings still exist. A refusal after the write would name a file that is
 * already gone.
 *
 * Deliberately NOT a backup-then-overwrite. `fleet/coordinator.js:150-158` keeps
 * a `.before-fleet-<id>` copy and that is right for a file the fleet must own to
 * run at all — but here overwriting still hands the agent a weaker deny-list
 * than the operator wrote, and it does it silently. The honest answer is to stop
 * and say so while the user can still act on it.
 */
export function unreadableConfig(root, target = "both") {
  const paths = [];
  if (target === "both" || target === "claude") paths.push(join(root, ".claude", "settings.json"));
  if (target === "both" || target === "cursor") {
    paths.push(join(root, ".cursor", "hooks.json"));
    paths.push(join(root, ".cursor", "cli.json"));
  }
  for (const path of paths) {
    if (!existsSync(path)) continue;

    // Two different causes, and saying the wrong one sends them to the wrong fix.
    // `readJson` had BOTH inside one `try`, which is how a mode-000 file — valid
    // JSON, simply not readable by this user — became an empty merge base. That
    // one is worse than a torn file: nothing was damaged before stwin ran.
    let raw;
    try { raw = readFileSync(path, "utf8"); }
    catch (err) {
      return `${path} exists but cannot be read — ${err.message}\n` +
             `  installing would merge stwin's hooks into an empty object and write that\n` +
             `  over this file, replacing settings this user cannot even see.\n` +
             `  fix the permissions (or run as the owner), then re-run: stwin hooks install`;
    }
    try { JSON.parse(raw); }
    catch (err) {
      // Every refusal names the way out (B1b).
      return `${path} exists but is not valid JSON — ${err.message}\n` +
             `  installing would merge stwin's hooks into an empty object and write that\n` +
             `  over this file, so everything it sets — permissions.deny above all — would\n` +
             `  be gone, with no copy kept.\n` +
             `  repair the file, or move it aside, then re-run: stwin hooks install`;
    }
  }
  return null;
}

export function installHooks(repo, { force = false, target = "both", stwinBin } = {}) {
  const root = resolve(repo);

  // Refuse a target that cannot be governed, BEFORE writing anything.
  //
  // `stwin hooks install` used to accept any directory: exit 0, scripts written,
  // `✓ .claude/settings.json`, every tool call from then on routed through a
  // runtime whose every operation — `baseRev`, `verify` on a clean checkout,
  // every effect probe — is a git command. One such install, left in a folder
  // that was not a repository, refused every Bash, Write and Edit call of an
  // agent session for a whole run.
  //
  // The check is at install time because that is the only moment a human is
  // watching. At run time the same mistake is a locked-out session.
  const why = unGovernable(root);
  if (why) throw new Error(why);

  // A config that exists but cannot be parsed is a refusal, not a fallback —
  // and it belongs here, beside `unGovernable`, because both mean "before
  // anything is written". The hook scripts land a few lines below this.
  const unreadable = unreadableConfig(root, target);
  if (unreadable) throw new Error(unreadable);

  const dest = join(root, ".stwin", "hooks");
  mkdirSync(dest, { recursive: true, mode: 0o700 });

  for (const name of HOOK_FILES) {
    const src = join(HOOKS, name);
    const dst = join(dest, name);
    if (existsSync(dst) && !force) continue;
    copyFileSync(src, dst);
    chmodSync(dst, 0o755);
  }

  // `repo` is what lets the hook know, later, whether it is governing the tree
  // it was installed into. Without it a `.stwin/hooks` copied or inherited from
  // another level governs whatever it is pointed at and cannot tell.
  writeJson(join(dest, "config.json"), {
    stwin: resolveHooksStwinBin(stwinBin),
    repo: root,
    installedAt: new Date().toISOString(),
    // Claude Code hook subprocesses omit STWIN_RUNTIME_USER. Foreign-UID
    // `runStwin` reads this so it can sudo -H back to the key owner.
    runtime_user: userInfo().username,
  });

  // Written here too, not only at launch. A hooked repo is one a human may run
  // `claude` in directly, and the refusal that greets them names `stwin`.
  // This runtime's own bin, deliberately, and not `resolveHooksStwinBin`'s
  // answer: that one prefers whatever `stwin` PATH already has, which is the
  // right choice for the sudo-escalation path it was written for and the wrong
  // one here. What the participant types must reach the runtime governing it.
  installParticipantBin(root);

  const wrote = { claude: false, cursor: false, cursorCli: false };

  if (target === "both" || target === "claude") {
    const path = join(root, ".claude", "settings.json");
    mkdirSync(dirname(path), { recursive: true });
    const merged = mergeClaude(readJson(path, {}), claudeSettings(root));
    if (!existsSync(path) || force || JSON.stringify(readJson(path, {})) !== JSON.stringify(merged)) {
      writeJson(path, merged);
      wrote.claude = true;
    }
  }

  if (target === "both" || target === "cursor") {
    const path = join(root, ".cursor", "hooks.json");
    mkdirSync(dirname(path), { recursive: true });
    const merged = mergeCursor(readJson(path, { version: 1, hooks: {} }), cursorSettings(root));
    if (!existsSync(path) || force || JSON.stringify(readJson(path, {})) !== JSON.stringify(merged)) {
      writeJson(path, merged);
      wrote.cursor = true;
    }
    // Project allowlist. Cursor reads `.cursor/cli.json` for this tree.
    // Without `Shell(git)` a headless allowlist skips every authorised commit.
    const cliPath = join(root, ".cursor", "cli.json");
    const cliMerged = mergeCursorCliConfig(readJson(cliPath, {}));
    if (!existsSync(cliPath) || force || JSON.stringify(readJson(cliPath, {})) !== JSON.stringify(cliMerged)) {
      writeJson(cliPath, cliMerged);
      wrote.cursorCli = true;
    }
  }

  return { dest, wrote };
}
