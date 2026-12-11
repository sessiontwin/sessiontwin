#!/usr/bin/env node
// stwin done gate — local stdio MCP server. Zero dependencies.
//
// Newline-delimited JSON-RPC 2.0 on stdin/stdout, as the MCP stdio transport
// specifies. Tools:
//
//   stwin_read_bar       the bar in force for the session, then a different
//                        bar at HEAD and any uncommitted edit (neither in force)
//   stwin_propose_bar    write a proposed bar to .stwin/done-when; NOT in force
//                        until the user commits it and starts a new session
//   stwin_check_now      run the gate's own check (lib/gate.mjs check()) now
//   stwin_list_receipts  the receipt ledger, with its chain status
//   stwin_read_receipt   one receipt in full
//
// The model decides whether to call an MCP tool; it does not decide whether
// the Stop hook runs. A PASS from stwin_check_now does not let Claude stop: the
// hook grades again, by itself.

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { repoOf, redactDeep, readBar, parseBar, check, appendReceipt, readReceipts, summarize, pluginVersion, latestValidSession, BAR_PATH, RECEIPTS_REL, VERIFIED_BY_MCP,
  linkProblem, unsafeToWrite, NOFOLLOW } from "../lib/gate.mjs";

export const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const DIR_ARG = { dir: { type: "string", description: "Project directory, inside the project Claude Code started this server in (its default)." } };

export const TOOLS = [
  { name: "stwin_read_bar", description: "Read the done-when bar the stwin Stop hook enforces. First the bar IN FORCE: the one in the commit the most recently started session in this project began at (.stwin/done-when, or the test command detected from committed config). Then a different bar committed at HEAD, which is not in force until the next session, and an uncommitted edit, which does not count.",
    inputSchema: { type: "object", properties: { ...DIR_ARG }, additionalProperties: false } },
  { name: "stwin_propose_bar", description: "Propose a done-when bar: writes one command line to .stwin/done-when in the working tree. It is NOT in force until the user commits it and starts a new session; the hook reads only the committed version.",
    inputSchema: { type: "object", properties: { command: { type: "string", description: "One shell-free command line, e.g. `npm test`." }, overwrite: { type: "boolean", description: "Replace an existing .stwin/done-when. Without it, an existing bar is never overwritten." }, ...DIR_ARG }, required: ["command"], additionalProperties: false } },
  { name: "stwin_check_now", description: "Run the stwin check now, through the same code the Stop hook uses: the committed bar, on a clean copy of the working tree, committed test files put back first. Grades against the base of the most recently started session in this project when its start record is valid, else against HEAD, and says which. Records a receipt. Does not let Claude stop: the Stop hook checks again by itself.",
    inputSchema: { type: "object", properties: { ...DIR_ARG }, additionalProperties: false } },
  { name: "stwin_list_receipts", description: "List the stwin receipts recorded in this project (.stwin/receipts/receipts.jsonl), newest last, and whether their hash chain is intact.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 200 }, ...DIR_ARG }, additionalProperties: false } },
  { name: "stwin_read_receipt", description: "Read one stwin receipt in full by its sequence number.",
    inputSchema: { type: "object", properties: { seq: { type: "integer", minimum: 1 }, ...DIR_ARG }, required: ["seq"], additionalProperties: false } },
];

const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], isError });

/**
 * { dir } or { refused }. `dir` is confined (L8-2): it must resolve, through
 * realpath, to the project this server was started in or a folder inside it,
 * so a model cannot point the gate at another repository and run its bar.
 */
function projectDir(args, env) {
  const home = path.resolve(env.CLAUDE_PROJECT_DIR || process.cwd());
  if (args?.dir === undefined || args.dir === null || args.dir === "") return { dir: home };
  let real, root;
  try { real = fs.realpathSync(path.resolve(home, String(args.dir))); }
  catch (e) { return { refused: `\`dir\` (${args.dir}) could not be resolved (${e && e.code || e})` }; }
  try { const r = repoOf(home); root = fs.realpathSync(r.top || home); }
  catch (e) { return { refused: `the project directory ${home} could not be resolved (${e && e.code || e})` }; }
  if (real !== root && !real.startsWith(root + path.sep)) return { refused: `\`dir\` (${args.dir}) resolves to ${real}, which is outside the project ${root}; this server only acts inside the project it was started in` };
  return { dir: real };
}

/** The working tree's done-when as text, never through a link; { text } or { problem }. */
function readWorkingBar(top) {
  const problem = linkProblem(path.join(top, ".stwin"), "dir", ".stwin") || linkProblem(path.join(top, BAR_PATH), "file", BAR_PATH);
  if (problem) return { problem };
  try {
    const fd = fs.openSync(path.join(top, BAR_PATH), fs.constants.O_RDONLY | NOFOLLOW);
    try { return { text: fs.readFileSync(fd, "utf8") }; } finally { fs.closeSync(fd); }
  } catch { return {}; }
}
// Where this server looked, so a wrong guess can be corrected with `dir`.
const looked = (dir) => ` (looked in ${dir}; pass \`dir\` with the project's path if that is not the project)`;

/** callTool, with its text redacted (W2-C-1): token shapes, $HOME, the temp dir, and the project's path made relative. */
export function callTool(name, args = {}, env = process.env) {
  const out = callToolRaw(name, args, env);
  const where = projectDir(args, env);
  const top = where.dir ? repoOf(where.dir).top : null;
  return redactDeep(out, [where.dir, top, env.CLAUDE_PROJECT_DIR].filter(Boolean));
}

function callToolRaw(name, args = {}, env = process.env) {
  const where = projectDir(args, env);
  if (where.refused) return text(`Refused: ${where.refused}. Nothing was read, written or run.`, true);
  const dir = where.dir;
  switch (name) {
    case "stwin_read_bar": {
      const repo = repoOf(dir);
      if (repo.why && !repo.head) return text(`No bar: ${repo.why}${looked(dir)}.`, true);
      // Lead with the bar IN FORCE: the one in the session's base. This server is
      // not told its session's id, so "the session" is the most recently started
      // one in this project with a valid start record — and it says so.
      const s = latestValidSession(env, repo.top);
      const bar = readBar(repo.top, repo.head);
      const working = readWorkingBar(repo.top);
      const wt = working.text === undefined ? null : parseBar(working.text);
      const lines = [];
      if (s) {
        const inForce = readBar(repo.top, s.base);
        lines.push(inForce.command
          ? `Bar in force for session ${s.session} (the most recently started session in this project): \`${inForce.command}\` (${inForce.source}, the commit that session started at).`
          : `No bar is in force for session ${s.session} (the most recently started session in this project): ${inForce.why}. Its stops check nothing until the user commits a bar and starts a new session.`);
        if (bar.command !== inForce.command) {
          lines.push(bar.command
            ? `HEAD (${repo.head.slice(0, 12)}) holds a different bar, \`${bar.command}\` (${bar.source}). It is NOT in force for that session; it applies from the next session the user starts.`
            : `HEAD (${repo.head.slice(0, 12)}) holds no bar (${bar.why}). That is NOT in force for that session either.`);
        }
      } else {
        lines.push(`No session's start is recorded for this project, so no bar is in force yet. ${bar.command ? `Committed bar: \`${bar.command}\` (${bar.source}); a session started now would enforce it.` : `No committed bar: ${bar.why}.`}`);
      }
      const shown = s ? readBar(repo.top, s.base).command : bar.command;
      if (wt && wt !== shown && wt !== bar.command) lines.push(`The working tree's ${BAR_PATH} says \`${wt}\`. That edit is NOT in force: only the committed version counts, from the next session after it is committed.`);
      if (working.problem) lines.push(`The working tree's ${working.problem}; it was not read.`);
      lines.push("The Stop hook reads the bar from the commit the session started at, not from HEAD later and never from the working tree.");
      return text(lines.join("\n"));
    }
    case "stwin_propose_bar": {
      const command = String(args.command ?? "").trim();
      if (!command || /[\r\n]/.test(command)) return text("Refused: the bar is one non-empty command line.", true);
      const repo = repoOf(dir);
      if (repo.why && !repo.top) return text(`Refused: ${repo.why}${looked(dir)}.`, true);
      const file = path.join(repo.top, BAR_PATH);
      const problem = linkProblem(path.join(repo.top, ".stwin"), "dir", ".stwin") || linkProblem(file, "file", BAR_PATH);
      if (problem) return text(`Refused: ${problem}, so nothing was written: this server never writes through a link, which could point outside the project.`, true);
      // L8-3: an existing bar is the user's; it is replaced only when asked, and the old one is said.
      const existing = readWorkingBar(repo.top);
      if (existing.text !== undefined && args.overwrite !== true) {
        return text(`Refused: ${BAR_PATH} already exists (its bar: \`${parseBar(existing.text) ?? "none"}\`), and it was not changed. Pass overwrite: true to replace it.`, true);
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | NOFOLLOW | (existing.text !== undefined ? fs.constants.O_TRUNC : fs.constants.O_EXCL);
      const fd = fs.openSync(file, flags, 0o644);
      try { fs.writeSync(fd, `# stwin done-when: the first command line below is the bar.\n# It counts only once committed, from the next session.\n${command}\n`); } finally { fs.closeSync(fd); }
      const replaced = existing.text !== undefined ? ` It replaced the bar \`${parseBar(existing.text) ?? "none"}\`.` : "";
      return text(`PROPOSED, NOT IN FORCE.${replaced} Wrote \`${command}\` to ${BAR_PATH} in the working tree. The committed bar is what counts: the user must review and commit it (git add ${BAR_PATH} && git commit -m "stwin: done-when"), and it applies from the next session they start. Committing it yourself does not change the bar of this session.`);
    }
    case "stwin_check_now": {
      // O3: the session's base when a valid start record exists, else HEAD — and say which.
      const repo = repoOf(dir);
      const unsafe = repo.top ? unsafeToWrite(repo.top) : null;
      if (unsafe) return text(`NOT CHECKED: ${unsafe}.`, true);
      const s = repo.head ? latestValidSession(env, repo.top) : null;
      const r = check(dir, s ? { base: s.base, startTree: s.startTree } : {});
      if (r.verdict === "NOT_CHECKED") return text(`NOT CHECKED: ${r.why}${looked(dir)}.`, true);
      const against = s
        ? `graded against the base of session ${s.session} (${s.base.slice(0, 12)}), recorded when that session started`
        : `graded against HEAD (${String(r.head).slice(0, 12)}): no valid session-start record was found for this project, so this is not the base the Stop hook uses`;
      if (r.verdict === "NO_CHANGE") return text(`NO CHANGE: nothing checked — ${r.why}; ${against}. Not verified.`);
      let receipt = null; let err = null;
      try {
        receipt = appendReceipt(r.top, { event: "mcp:stwin_check_now", scope: "mcp", session: s?.session ?? null, base: r.base, head: r.head, snapshot: r.snapshot, bar: r.bar,
          verdict: r.verdict, failing: r.failing, details: r.details, reason: r.reason, graded: r.graded || null, testsRestored: Boolean(r.restoredTests), blocks: 0, gaveUp: false,
          note: `requested through MCP; ${against}` }, { who: VERIFIED_BY_MCP });
      } catch (e) { err = e.code || e.message; }
      const body = receipt ? summarize(receipt) : `${r.verdict}: ${r.reason} (the receipt could not be written: ${err})`;
      return text(`${body}\n${against[0].toUpperCase()}${against.slice(1)}.\nThis does not let Claude stop: the Stop hook checks again by itself.`, r.verdict !== "PASS");
    }
    case "stwin_list_receipts": {
      const repo = repoOf(dir);
      if (!repo.top) return text(`No receipts: ${repo.why}${looked(dir)}.`, true);
      const { receipts, intact, brokenAt, why } = readReceipts(repo.top);
      const limit = Number.isInteger(args.limit) ? args.limit : 20;
      const head = (intact ? `Chain: intact (${receipts.length} receipt(s)) in ${RECEIPTS_REL}, local and unsigned: it proves nothing off this machine.` : `Chain: BROKEN at receipt ${brokenAt} — ${why}. Receipts from there on cannot be trusted.`)
        + " The chain shows a receipt changed or removed in the middle; it does not show a ledger cut short or deleted (the Stop hook reports a ledger shorter than at its session's start).";
      const rows = receipts.slice(-limit).map((r) => `#${r.seq} ${r.at} ${r.verdict}${r.gaveUp ? " (gave up — NOT done)" : ""} ${r.event} bar=\`${r.bar?.command ?? "none"}\`${r.failing?.length ? ` failing=${r.failing.slice(0, 3).join("; ")}` : ""}`);
      return text([head, ...rows].join("\n"), !intact);
    }
    case "stwin_read_receipt": {
      const repo = repoOf(dir);
      if (!repo.top) return text(`No receipts: ${repo.why}${looked(dir)}.`, true);
      const { receipts, intact, why } = readReceipts(repo.top);
      const r = receipts.find((x) => x.seq === args.seq);
      if (!r) return text(`No receipt #${args.seq}; there are ${receipts.length}.`, true);
      return text(`${intact ? "Chain: intact." : `Chain: BROKEN — ${why}.`}\n${JSON.stringify(r, null, 2)}`, !intact);
    }
    default:
      return null;
  }
}

export function handle(msg, env = process.env) {
  const { id, method, params } = msg || {};
  const isRequest = id !== undefined && id !== null;
  const reply = (result) => (isRequest ? { jsonrpc: "2.0", id, result } : null);
  const fail = (code, message) => (isRequest ? { jsonrpc: "2.0", id, error: { code, message } } : null);
  if (!msg || msg.jsonrpc !== "2.0" || typeof method !== "string") return fail(-32600, "Invalid Request");
  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      return reply({
        protocolVersion: SUPPORTED_PROTOCOLS.includes(asked) ? asked : SUPPORTED_PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "stwin", version: pluginVersion() || "0.0.0" },
        instructions: "stwin done gate: the Stop hook refuses 'done' until the committed bar passes on a clean copy of the work. These tools read and propose the bar, run the check now, and read receipts. The committed bar is what counts.",
      });
    }
    case "ping": return reply({});
    case "tools/list": return reply({ tools: TOOLS });
    case "tools/call": {
      const name = params?.name;
      if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
      try { return reply(callTool(name, params?.arguments || {}, env)); }
      catch (e) { return reply(text(`stwin: ${name} failed (${e && e.message}). Nothing was verified.`, true)); }
    }
    default:
      if (method.startsWith("notifications/")) return null;
      return fail(-32601, `Method not found: ${method}`);
  }
}

function main() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n"); return; }
    const out = handle(msg);
    if (out) process.stdout.write(JSON.stringify(out) + "\n");
  });
  rl.on("close", () => process.exit(0));
}

// Node realpaths the entry module's URL but not argv[1], so both sides are
// realpathed: started through a symlinked path the check otherwise fails and
// the process exits 0 having done nothing (W2-J-1).
function isMain() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
}

if (isMain()) main();
