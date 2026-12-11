#!/usr/bin/env node
// `stwin audit` — the zero-setup first command.
//
// A read-only pass over the Claude Code transcripts already on this machine
// (`~/.claude/projects/**/*.jsonl`, or `$CLAUDE_CONFIG_DIR/projects`). For every
// tool call an agent made, it asks the SAME classifier the hooks use
// (`effectSpecForTool`, then `classify`) what effect that call would have been
// proposed as, and asks the default policy (`policyFor()`, the bundle
// `stwin init` writes when it has no contract to read) what it would have
// decided. Nothing is installed, initialised or written.
//
// WHAT IT PRINTS IS COUNTS ONLY, and that is a property of the code, not of a
// redaction pass. A transcript holds everything the agent saw: commands,
// file contents, tokens. Every printed line is a fixed label, optionally one
// word from a closed vocabulary (an effect kind from the adapter table, or a
// reversibility class), and an integer — plus one line naming the policy by
// package version and bundle digest, so the "would have been held" number is
// pinned to the policy that produced it. That number moves when the default
// policy does (founder decision D9); the digest is how a reader tells.
//
// A line that does not parse is printed as UNKNOWN and counted. It is never
// dropped, because a dropped line is a tool call that vanished from the count.
// A tool call the classifier throws on is counted as UNKNOWN too, not as inert.

import { readdirSync, readFileSync, statSync, realpathSync } from "node:fs";
import { join, isAbsolute, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { effectSpecForTool } from "./hooks.js";
import { classify, kinds, REVERSIBILITY } from "./adapters.js";
import { Policy } from "./policy.js";
import { policyFor } from "./init.js";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Where Claude Code keeps its transcripts, the way Claude Code resolves it. */
export function defaultTranscriptRoot(env = process.env) {
  if (env.CLAUDE_CONFIG_DIR) return join(env.CLAUDE_CONFIG_DIR, "projects");
  return join(env.HOME || homedir(), ".claude", "projects");
}

/** Every `*.jsonl` under `root`, depth-first, sorted. Symlinks are not followed. */
function transcriptFiles(root) {
  const out = [];
  const unreadableDirs = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      unreadableDirs.push(dir);
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(p);
    }
  };
  walk(root);
  return { files: out, unreadableDirs: unreadableDirs.length };
}

function emptyCounts() {
  return {
    files: 0,
    unreadable_files: 0,
    unreadable_dirs: 0,
    lines: 0,
    unparseable_lines: 0,
    tool_calls: 0,
    inert_tool_calls: 0,
    unknown_tool_calls: 0,
    effects: 0,
    by_kind: {},
    by_reversibility: Object.fromEntries(REVERSIBILITY.map((r) => [r, 0])),
    held: 0,
  };
}

/**
 * Count one transcript's text into `c`. Exported for tests that want to feed a
 * string; the CLI path reads files.
 */
export function auditText(text, c, { policy, fallbackRepo = process.cwd() } = {}) {
  const known = new Set(kinds());
  for (const raw of String(text).split("\n")) {
    // A blank line carries nothing to count; every other line is counted once.
    if (!raw.trim()) continue;
    c.lines++;
    let rec;
    try {
      rec = JSON.parse(raw);
    } catch {
      c.unparseable_lines++;
      continue;
    }
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
      c.unparseable_lines++;
      continue;
    }
    if (rec.type !== "assistant") continue;
    const content = rec.message && rec.message.content;
    if (!Array.isArray(content)) continue;
    // The hook runs with the session's working directory as the repository, so
    // the audit asks the classifier about the same directory. A transcript line
    // with no usable cwd falls back to the directory the audit was run from.
    const repo = typeof rec.cwd === "string" && isAbsolute(rec.cwd) ? rec.cwd : fallbackRepo;
    for (const block of content) {
      if (!block || typeof block !== "object" || block.type !== "tool_use") continue;
      c.tool_calls++;
      let spec;
      try {
        spec = effectSpecForTool(block.name, block.input, repo);
      } catch {
        c.unknown_tool_calls++;
        continue;
      }
      if (spec === null || spec === undefined) {
        c.inert_tool_calls++;
        continue;
      }
      let effect;
      try {
        effect = classify({ ...spec, id: String(block.id ?? "") }, { trusted: false, repo });
      } catch {
        c.unknown_tool_calls++;
        continue;
      }
      c.effects++;
      // Only words from a closed vocabulary are ever printed. A kind the adapter
      // table does not know is counted as UNKNOWN, never echoed.
      const kind = known.has(effect.kind) ? effect.kind : "UNKNOWN";
      c.by_kind[kind] = (c.by_kind[kind] || 0) + 1;
      const rev = REVERSIBILITY.includes(effect.reversibility) ? effect.reversibility : "UNKNOWN";
      c.by_reversibility[rev] = (c.by_reversibility[rev] || 0) + 1;
      if (policy) {
        // No ledger exists here, so `taint` is not derivable and is not
        // asserted either way; an absent field matches `eq` as plain false
        // (src/policy.js matchOne), the same as a clean mission.
        let decision;
        try {
          decision = policy.evaluate(effect).decision;
        } catch {
          decision = "REQUIRE_APPROVAL";
        }
        if (decision === "REQUIRE_APPROVAL" || decision === "DENY") c.held++;
      }
    }
  }
  return c;
}

/** The default policy and the version that names it. */
export function defaultPolicy() {
  const bundle = policyFor();
  const policy = new Policy(bundle);
  let version = "UNKNOWN";
  try {
    version = String(JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")).version || "UNKNOWN");
  } catch { /* stays UNKNOWN */ }
  if (!/^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$/.test(version)) version = "UNKNOWN";
  return { policy, version, digest: policy.digest };
}

/**
 * Read every transcript under `root` and return the counts. Reads only.
 * @returns {{measured: boolean, counts: object, policy: {version: string, digest: string}}}
 */
export function audit({ root = defaultTranscriptRoot(), fallbackRepo = process.cwd() } = {}) {
  const { policy, version, digest } = defaultPolicy();
  const counts = emptyCounts();
  let isDir = false;
  try { isDir = statSync(root).isDirectory(); } catch { isDir = false; }
  if (!isDir) return { measured: false, counts, policy: { version, digest } };
  const { files, unreadableDirs } = transcriptFiles(root);
  counts.unreadable_dirs = unreadableDirs;
  for (const f of files) {
    let text;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      counts.unreadable_files++;
      continue;
    }
    counts.files++;
    auditText(text, counts, { policy, fallbackRepo });
  }
  return { measured: true, counts, policy: { version, digest } };
}

/** The printed report: one fixed label and one integer per line. */
export function formatAudit({ measured, counts: c, policy }) {
  if (!measured) {
    return [
      "stwin audit: read-only pass over Claude Code transcripts",
      "NOT_MEASURED no transcript directory found",
    ];
  }
  const lines = [
    "stwin audit: read-only pass over Claude Code transcripts",
    `transcript files ${c.files}`,
  ];
  if (c.unreadable_files) lines.push(`transcript files UNKNOWN (unreadable) ${c.unreadable_files}`);
  if (c.unreadable_dirs) lines.push(`directories UNKNOWN (unreadable) ${c.unreadable_dirs}`);
  lines.push(
    `lines ${c.lines}`,
    `lines UNKNOWN (did not parse) ${c.unparseable_lines}`,
    `tool calls ${c.tool_calls}`,
    `tool calls inert ${c.inert_tool_calls}`,
  );
  if (c.unknown_tool_calls) lines.push(`tool calls UNKNOWN (could not classify) ${c.unknown_tool_calls}`);
  lines.push(`effects ${c.effects}`);
  const order = [...kinds(), "UNKNOWN"];
  for (const k of order) if (c.by_kind[k]) lines.push(`effects by kind ${k} ${c.by_kind[k]}`);
  for (const r of [...REVERSIBILITY, "UNKNOWN"]) {
    if (r === "UNKNOWN" && !c.by_reversibility[r]) continue;
    lines.push(`effects by reversibility ${r} ${c.by_reversibility[r] || 0}`);
  }
  lines.push(
    `default policy stwin ${policy.version} digest ${policy.digest}`,
    `under the default policy, effects that would have been held ${c.held}`,
  );
  return lines;
}

function usage() {
  return [
    "usage: stwin audit [--dir <transcripts-root>]",
    "  Reads ~/.claude/projects/**/*.jsonl (or $CLAUDE_CONFIG_DIR/projects) and prints",
    "  counts only: tool calls by effect kind and reversibility, and how many the",
    "  default policy would have held. Writes nothing.",
  ].join("\n");
}

/** CLI entry. Returns the exit code: 0 measured, 3 NOT_MEASURED, 2 usage. */
export function main(argv = process.argv.slice(2), { out = (s) => process.stdout.write(s + "\n"), err = (s) => process.stderr.write(s + "\n") } = {}) {
  let root = defaultTranscriptRoot();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { out(usage()); return 0; }
    if (a === "--dir" && argv[i + 1] !== undefined) { root = resolve(argv[++i]); continue; }
    if (a.startsWith("--dir=")) { root = resolve(a.slice("--dir=".length)); continue; }
    err(usage());
    return 2;
  }
  const result = audit({ root });
  for (const line of formatAudit(result)) out(line);
  return result.measured ? 0 : 3;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href;
  } catch {
    return false;
  }
}

if (invokedDirectly()) process.exitCode = main();
