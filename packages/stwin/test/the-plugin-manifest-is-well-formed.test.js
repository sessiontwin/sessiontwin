/**
 * THE PLUGIN MANIFEST IS WELL-FORMED — STRUCTURE ONLY.
 *
 * The repository is its own Claude Code marketplace
 * (`.claude-plugin/marketplace.json`), and the plugin it lists lives in its own
 * root, `plugin/`: `plugin/.claude-plugin/plugin.json`, the hook map at
 * `plugin/.claude-plugin/hooks.json`, and `plugin/skills/stwin/SKILL.md`.
 * Nothing here is published. This file checks the shape a loader depends on,
 * and only that:
 *
 *   - the hook map carries the top-level `"hooks"` wrapper. Without it the
 *     loader reads the event names as unknown top-level keys and registers
 *     nothing, so the plugin installs cleanly and governs no tool call at all;
 *   - no plugin or marketplace name starts with `claude-`, `anthropic-` or
 *     `cc-plugin-`, the prefixes reserved for the vendor's own listings;
 *   - every manifest path starts with `./` and resolves inside its root (the
 *     marketplace's `source` inside the repository, the plugin's own paths
 *     inside the plugin root), because an installed plugin is a cache copy of
 *     its root and a path out of it points at nothing on the user's machine;
 *   - the hook map file is a file;
 *   - the plugin root carries no `bin/`. Claude Code puts a plugin's `bin/` on
 *     the governed agent's PATH, and the repository's bin/stwin.js holds the
 *     human's control commands (decide, preauth, verify). The plan forbids a
 *     plugin bin/ until W2.12 decides how to keep those out of reach;
 *   - the plugin root carries no `CLAUDE.md`, which Claude Code does not load
 *     from a plugin root and which `claude plugin validate --strict` refuses;
 *   - every hook command names its script through `${CLAUDE_PLUGIN_ROOT}`, the
 *     path stays inside the plugin root, and the script exists there or in the
 *     repository's `hooks/`, which is what the release copy step fills
 *     `plugin/hooks/` from. The path is normalised (posix, with the root
 *     substituted) before any prefix test, so `hooks/../bin/stwin.js` is read
 *     as `bin/stwin.js` and refused, not admitted as a `hooks/` script;
 *   - the plugin, marketplace and skill text say what the plugin does (a done
 *     gate on Stop) and what it does not (govern individual tool calls), and
 *     name the verifier limit; the skill's first paragraph names it too;
 *   - the hook map registers the done gate (SessionStart, Stop, SubagentStop,
 *     one script inside the plugin root) and NO tool-call hook. Until
 *     2026-11-06 this test pinned the plugin's hook map to what
 *     `stwin hooks install` registers, so the two wirings of the governance
 *     hooks could not drift apart; those scripts were never in the plugin, so
 *     every install ran missing scripts. Decision 11 made the plugin the done
 *     gate instead. The claim that replaces it: the plugin registers none of
 *     the governance events at all, so there is nothing to drift and nothing
 *     to propose twice, and `stwin hooks install` stays the only way to govern
 *     tool calls;
 *   - the MCP server config names its script through `${CLAUDE_PLUGIN_ROOT}`,
 *     inside the plugin root.
 *
 * WHAT THIS DOES NOT PROVE. That the gate works once installed: that is
 * test/the-plugin-done-gate-refuses-done-until-the-committed-bar-passes.test.js
 * (the hook driven as Claude Code drives it) and
 * test/the-plugin-mcp-server-speaks-mcp-and-runs-the-gates-own-check.test.js.
 * That Claude Code loads this plugin and honours its block is NOT_MEASURED
 * here: it needs a real Claude Code session.
 *
 * Each rule is also run against a planted defect in a temp copy, so a checker
 * that stopped checking would fail here rather than pass.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync, realpathSync, mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync } from "node:fs";
import { join, dirname, resolve, relative, isAbsolute, sep, posix } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { claudeSettings } from "../src/hooks.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RESERVED_PREFIXES = ["claude-", "anthropic-", "cc-plugin-"];
// plugin.json fields whose string values are paths into the plugin root.
const PATH_FIELDS = ["commands", "agents", "skills", "hooks", "mcpServers", "outputStyles", "lspServers"];
const SCRIPT_REF = /\$\{CLAUDE_PLUGIN_ROOT\}\/[^"'\s]+/g;
// Stands in for ${CLAUDE_PLUGIN_ROOT} while a hook path is normalised.
const PLUGIN_ROOT_STANDIN = "/__claude_plugin_root__";
// Plugin-root directories the release copy step fills from the same path in the
// repository, so a hook script there may be absent from the committed plugin.
const COPIED_FROM_REPO = ["hooks/"];

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

/**
 * The path a `${CLAUDE_PLUGIN_ROOT}/...` reference names, relative to the plugin
 * root, after normalisation; null when it leaves the root. Every prefix test on
 * a hook path runs on this result and never on the spelling, so
 * `${CLAUDE_PLUGIN_ROOT}/hooks/../bin/stwin.js` is `bin/stwin.js`, not a path
 * under `hooks/`.
 */
function hookScriptPath(ref) {
  const full = posix.normalize(ref.replace("${CLAUDE_PLUGIN_ROOT}", PLUGIN_ROOT_STANDIN));
  if (!full.startsWith(PLUGIN_ROOT_STANDIN + "/")) return null;
  const rel = full.slice(PLUGIN_ROOT_STANDIN.length + 1);
  return rel && rel !== "." && !rel.startsWith("../") ? rel : null;
}

/** `rel` stays inside `root` by its spelling alone. */
function lexicallyInside(root, rel) {
  const r = relative(resolve(root), resolve(root, rel));
  return r === "" || (!r.startsWith(".." + sep) && r !== ".." && !isAbsolute(r));
}

/** Inside `root`, symlinks followed. A path that does not exist is not inside. */
function insideRoot(root, rel) {
  if (!lexicallyInside(root, rel)) return false;
  const target = resolve(root, rel);
  if (!existsSync(target)) return false;
  const r = relative(realpathSync(root), realpathSync(target));
  return r === "" || (!r.startsWith(".." + sep) && r !== ".." && !isAbsolute(r));
}

function checkPath(problems, where, root, value) {
  if (typeof value !== "string") { problems.push(`${where}: not a string path`); return false; }
  if (!value.startsWith("./")) { problems.push(`${where}: "${value}" does not start with ./`); return false; }
  if (!insideRoot(root, value)) { problems.push(`${where}: "${value}" does not resolve inside its root`); return false; }
  return true;
}

function checkName(problems, where, name) {
  if (typeof name !== "string" || !name) { problems.push(`${where}: missing name`); return; }
  const bad = RESERVED_PREFIXES.find((p) => name.toLowerCase().startsWith(p));
  if (bad) problems.push(`${where}: "${name}" starts with the reserved prefix ${bad}`);
}

/** Every structural problem in the plugin rooted at `root`; `repo` is the copy step's source. */
function pluginProblems(root, repo) {
  const problems = [];
  if (existsSync(join(root, "bin"))) problems.push("plugin root: carries bin/, which Claude Code puts on the governed agent's PATH");
  if (existsSync(join(root, "CLAUDE.md"))) problems.push("plugin root: carries CLAUDE.md, which is not loaded from a plugin root");
  const pluginPath = join(root, ".claude-plugin", "plugin.json");
  if (!existsSync(pluginPath)) return [...problems, ".claude-plugin/plugin.json: missing"];
  let plugin;
  try { plugin = readJson(pluginPath); } catch (e) { return [...problems, `plugin.json: not JSON (${e.message})`]; }

  checkName(problems, "plugin.json name", plugin.name);
  for (const field of PATH_FIELDS) {
    const v = plugin[field];
    if (v === undefined) continue;
    if (field !== "hooks" && v && typeof v === "object" && !Array.isArray(v)) continue; // inline config
    for (const [i, p] of (Array.isArray(v) ? v : [v]).entries()) {
      checkPath(problems, `plugin.json ${field}${Array.isArray(v) ? `[${i}]` : ""}`, root, p);
    }
  }

  // The hook map.
  if (typeof plugin.hooks !== "string") {
    problems.push("plugin.json hooks: no hook map file declared");
    return problems;
  }
  const mapPath = resolve(root, plugin.hooks);
  if (!insideRoot(root, plugin.hooks)) return problems; // reported by checkPath above
  if (!statSync(mapPath).isFile()) {
    problems.push(`plugin.json hooks: "${plugin.hooks}" is not a file`);
    return problems;
  }
  let map;
  try { map = readJson(mapPath); } catch (e) { problems.push(`hook map: not JSON (${e.message})`); return problems; }
  const events = map?.hooks;
  if (!events || typeof events !== "object" || Array.isArray(events)) {
    problems.push(`hook map: no top-level "hooks" wrapper (top-level keys: ${Object.keys(map || {}).join(", ") || "none"})`);
    return problems;
  }
  if (!Object.keys(events).length) problems.push("hook map: registers no event");
  for (const [event, groups] of Object.entries(events)) {
    if (!Array.isArray(groups) || !groups.length) { problems.push(`hook map ${event}: not a non-empty array`); continue; }
    for (const [g, group] of groups.entries()) {
      const hooks = group?.hooks;
      if (!Array.isArray(hooks) || !hooks.length) { problems.push(`hook map ${event}[${g}]: no hooks array`); continue; }
      for (const [h, hook] of hooks.entries()) {
        const where = `hook map ${event}[${g}].hooks[${h}]`;
        if (hook?.type !== "command" || typeof hook.command !== "string") { problems.push(`${where}: not a command hook`); continue; }
        const refs = [...hook.command.matchAll(SCRIPT_REF)].map((m) => m[0]);
        if (!refs.length) problems.push(`${where}: does not name its script through \${CLAUDE_PLUGIN_ROOT}`);
        for (const ref of refs) {
          const rel = hookScriptPath(ref);
          const supplied = rel !== null && (insideRoot(root, rel)
            || (lexicallyInside(root, rel) && COPIED_FROM_REPO.some((d) => rel.startsWith(d)) && insideRoot(repo, rel)));
          if (!supplied) problems.push(`${where}: ${ref} does not resolve inside the plugin root`
            + (rel !== null && rel !== ref.slice("${CLAUDE_PLUGIN_ROOT}/".length) ? ` (normalised: ${rel})` : ""));
        }
      }
    }
  }
  return problems;
}

/** Every structural problem in the marketplace at `repo` and each plugin it lists. */
function marketplaceProblems(repo) {
  const problems = [];
  const marketPath = join(repo, ".claude-plugin", "marketplace.json");
  if (!existsSync(marketPath)) return [".claude-plugin/marketplace.json: missing"];
  let market;
  try { market = readJson(marketPath); } catch (e) { return [`marketplace.json: not JSON (${e.message})`]; }
  checkName(problems, "marketplace.json name", market.name);
  if (market.metadata?.pluginRoot !== undefined) {
    checkPath(problems, "marketplace.json metadata.pluginRoot", repo, market.metadata.pluginRoot);
  }
  const entries = Array.isArray(market.plugins) ? market.plugins : [];
  if (!entries.length) problems.push("marketplace.json: lists no plugins");
  for (const [i, e] of entries.entries()) {
    const where = `marketplace.json plugins[${i}]`;
    checkName(problems, `${where} name`, e?.name);
    if (typeof e?.source !== "string") { problems.push(`${where} source: not a relative path in this repository`); continue; }
    if (!checkPath(problems, `${where} source`, repo, e.source)) continue;
    const root = resolve(repo, e.source);
    const own = pluginProblems(root, repo);
    problems.push(...own.map((p) => `${where} (${e.source}) ${p}`));
    const pj = join(root, ".claude-plugin", "plugin.json");
    if (!own.length && readJson(pj).name !== e.name) problems.push(`${where}: lists "${e.name}" but ${e.source} is "${readJson(pj).name}"`);
  }
  return problems;
}

const PLUGIN = join(ROOT, "plugin");

/** The skeleton's own files, copied into a temp repository a test can damage. */
function scratchRepo() {
  const dir = mkdtempSync(join(tmpdir(), "stwin-plugin-"));
  cpSync(join(ROOT, ".claude-plugin"), join(dir, ".claude-plugin"), { recursive: true });
  cpSync(PLUGIN, join(dir, "plugin"), { recursive: true });
  mkdirSync(join(dir, "hooks"));
  for (const f of ["pre-tool.mjs", "post-tool.mjs"]) writeFileSync(join(dir, "hooks", f), "// stand-in\n");
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "stwin.js"), "// stand-in\n");
  writeFileSync(join(dir, "CLAUDE.md"), "stand-in\n");
  return dir;
}

function damaged(file, edit) {
  const dir = scratchRepo();
  try {
    if (typeof edit === "function") {
      const p = join(dir, file);
      writeFileSync(p, JSON.stringify(edit(readJson(p)), null, 2));
    } else {
      edit.plant(dir);
    }
    return marketplaceProblems(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const MARKET = ".claude-plugin/marketplace.json";
const PJSON = "plugin/.claude-plugin/plugin.json";
const HMAP = "plugin/.claude-plugin/hooks.json";

describe("the plugin skeleton in this repository", () => {
  it("has no structural problem", () => {
    assert.deepEqual(marketplaceProblems(ROOT), []);
  });

  it("the plugin root is not the repository root, and carries no bin/ and no CLAUDE.md", () => {
    // by the manifest's own name (sessiontwin-verify since 2026-11-30), as the
    // tests below look it up, not by a name written here
    const { name } = readJson(join(ROOT, PJSON));
    const entry = readJson(join(ROOT, MARKET)).plugins.find((e) => e.name === name);
    assert.ok(entry, `${MARKET} lists no plugin named "${name}", the name in ${PJSON}`);
    const root = resolve(ROOT, entry.source);
    assert.notEqual(realpathSync(root), realpathSync(ROOT));
    assert.equal(existsSync(join(root, "bin")), false, `${entry.source} carries bin/`);
    assert.equal(existsSync(join(root, "CLAUDE.md")), false, `${entry.source} carries CLAUDE.md`);
  });

  it("registers the done gate, and no tool-call governance hook", () => {
    const plugin = readJson(join(ROOT, PJSON));
    const map = readJson(resolve(PLUGIN, plugin.hooks)).hooks;
    assert.deepEqual(Object.keys(map).sort(), ["SessionStart", "Stop", "SubagentStop"]);
    const governance = Object.keys(claudeSettings(ROOT).hooks);
    assert.ok(governance.length > 0, "harness: stwin hooks install registers no event, so the comparison proves nothing");
    for (const event of governance) assert.equal(map[event], undefined, `the plugin registers ${event}, which \`stwin hooks install\` owns`);
    for (const [event, groups] of Object.entries(map)) {
      for (const g of groups) for (const h of g.hooks) {
        assert.equal(h.command, '"node" "${CLAUDE_PLUGIN_ROOT}/hooks/gate-hook.mjs"', event);
        assert.ok(Number.isInteger(h.timeout) && h.timeout > 0, `${event}: no timeout`);
      }
    }
    assert.ok(statSync(join(PLUGIN, "hooks", "gate-hook.mjs")).isFile(), "the gate script is not in the plugin root");
    assert.ok(map.Stop[0].hooks[0].timeout >= 600, "the Stop hook's timeout is shorter than a real suite");
  });

  it("declares its MCP server through ${CLAUDE_PLUGIN_ROOT}, inside the plugin root", () => {
    const plugin = readJson(join(ROOT, PJSON));
    assert.equal(plugin.mcpServers, "./.mcp.json");
    const servers = readJson(resolve(PLUGIN, plugin.mcpServers)).mcpServers;
    assert.deepEqual(Object.keys(servers), ["stwin"]);
    assert.equal(servers.stwin.command, "node");
    const refs = servers.stwin.args.join(" ").match(SCRIPT_REF) || [];
    assert.equal(refs.length, 1, servers.stwin.args.join(" "));
    const rel = hookScriptPath(refs[0]);
    assert.equal(rel, "mcp/server.mjs");
    assert.ok(insideRoot(PLUGIN, rel), `${rel} is not inside the plugin root`);
  });

  it("names the skill after its directory and describes it", () => {
    const text = readFileSync(join(PLUGIN, "skills", "stwin", "SKILL.md"), "utf8");
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(front, "SKILL.md has no frontmatter");
    assert.match(front[1], /^name: stwin$/m);
    assert.match(front[1], /^description: \S.{40,}$/m);
  });

  it("says what it does and what it does not, and names the verifier limit", () => {
    const plugin = readJson(join(ROOT, PJSON));
    const market = readJson(join(ROOT, MARKET));
    const entry = market.plugins.find((e) => e.name === plugin.name);
    const root = readJson(join(ROOT, "..", "..", ".claude-plugin", "marketplace.json")).plugins.find((e) => e.name === plugin.name);
    for (const [where, text] of [["plugin.json", plugin.description], ["marketplace.json entry", entry.description],
      ["marketplace.json metadata", market.metadata?.description], ["root marketplace.json entry", root.description]]) {
      const flat = String(text).replace(/\s+/g, " ");
      assert.match(flat, /\bStop\b/, `${where} does not say it is a Stop hook`);
      assert.match(flat, /\.stwin\/done-when/, `${where} does not name where the bar is committed`);
      assert.match(flat, /does not govern individual tool calls/, `${where} does not say what it does not do`);
      assert.match(flat, /KNOWN-LIMITS/, `${where} does not point at the verifier's known limits`);
      assert.doesNotMatch(flat, /^Governs\b/, `${where} description claims to govern`);
      assert.doesNotMatch(flat, /governs nothing/, `${where} still says it governs nothing, which is no longer true`);
    }
    const skill = readFileSync(join(PLUGIN, "skills", "stwin", "SKILL.md"), "utf8");
    const firstParagraph = skill.split(/\n---\n/)[1].replace(/^\s*#[^\n]*\n+/, "").split(/\n\s*\n/)[0];
    assert.match(firstParagraph, /--done-when/, "SKILL.md first paragraph does not name the done-when");
    assert.match(firstParagraph, /docs\/FINDING-2026-08-25-verifier-executes-participant-code\.md/,
      "SKILL.md first paragraph does not cite the verifier finding");
    assert.ok(existsSync(join(ROOT, "docs", "FINDING-2026-08-25-verifier-executes-participant-code.md")));
    assert.match(/^description: (.*)$/m.exec(skill)[1], /does not govern individual tool calls/);
  });

  it("carries one version in plugin.json, marketplace.json and package.json", () => {
    const pkg = readJson(join(ROOT, "package.json")).version;
    const plugin = readJson(join(ROOT, PJSON));
    const entry = readJson(join(ROOT, MARKET)).plugins.find((e) => e.name === plugin.name);
    assert.equal(plugin.version, pkg);
    assert.equal(entry.version, pkg);
  });
});

describe("each rule fails on its planted defect", () => {
  it("the scratch copy itself is clean, so every failure below is the planted one", () => {
    const dir = scratchRepo();
    try { assert.deepEqual(marketplaceProblems(dir), []); } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("a hook map without the top-level hooks wrapper", () => {
    const p = damaged(HMAP, (m) => m.hooks);
    assert.equal(p.length, 1, p.join("\n"));
    assert.match(p[0], /no top-level "hooks" wrapper/);
  });

  it("a hook map path that is a directory, not a file", () => {
    const p = damaged(PJSON, (j) => ({ ...j, hooks: "./skills" }));
    assert.equal(p.length, 1, p.join("\n"));
    assert.match(p[0], /plugin\.json hooks: "\.\/skills" is not a file/);
  });

  it("a reserved name prefix on the plugin, the marketplace, or a listed plugin", () => {
    for (const prefix of RESERVED_PREFIXES) {
      assert.match(damaged(PJSON, (j) => ({ ...j, name: `${prefix}stwin` })).join("\n"), /plugin\.json name: .*reserved prefix/);
      assert.match(damaged(MARKET, (j) => ({ ...j, name: `${prefix}stwin` })).join("\n"), /marketplace\.json name: .*reserved prefix/);
    }
    const p = damaged(MARKET, (j) => ({ ...j, plugins: [...j.plugins, { name: "Claude-extra", source: "./plugin" }] }));
    assert.match(p.join("\n"), /plugins\[1\] name: "Claude-extra" starts with the reserved prefix claude-/);
  });

  it("a manifest path without ./", () => {
    const p = damaged(PJSON, (j) => ({ ...j, skills: "skills/" }));
    assert.deepEqual(p, ['marketplace.json plugins[0] (./plugin) plugin.json skills: "skills/" does not start with ./']);
    assert.match(damaged(MARKET, (j) => ({ ...j, plugins: j.plugins.map((e) => ({ ...e, source: "plugin" })) })).join("\n"),
      /source: "plugin" does not start with \.\//);
  });

  it("a manifest path that leaves its root", () => {
    assert.match(damaged(PJSON, (j) => ({ ...j, skills: "./../" })).join("\n"), /skills: "\.\/\.\.\/" does not resolve inside/);
    assert.match(damaged(PJSON, (j) => ({ ...j, hooks: "./../.claude-plugin/marketplace.json" })).join("\n"), /hooks: .* does not resolve inside/);
    assert.match(damaged(MARKET, (j) => ({ ...j, plugins: j.plugins.map((e) => ({ ...e, source: "./.." })) })).join("\n"),
      /source: "\.\/\.\." does not resolve inside/);
  });

  it("a bin/ in the plugin root", () => {
    const p = damaged(PJSON, { plant: (dir) => mkdirSync(join(dir, "plugin", "bin")) });
    assert.equal(p.length, 1, p.join("\n"));
    assert.match(p[0], /plugin root: carries bin\//);
  });

  it("a CLAUDE.md in the plugin root", () => {
    const p = damaged(PJSON, { plant: (dir) => writeFileSync(join(dir, "plugin", "CLAUDE.md"), "x\n") });
    assert.equal(p.length, 1, p.join("\n"));
    assert.match(p[0], /plugin root: carries CLAUDE\.md/);
  });

  it("the repository root used as the plugin root, which brings its bin/ and CLAUDE.md along", () => {
    const p = damaged(MARKET, {
      plant: (dir) => {
        cpSync(join(dir, "plugin", ".claude-plugin"), join(dir, ".claude-plugin"), { recursive: true });
        cpSync(join(dir, "plugin", "skills"), join(dir, "skills"), { recursive: true });
        const m = readJson(join(dir, MARKET));
        writeFileSync(join(dir, MARKET), JSON.stringify({ ...m, plugins: m.plugins.map((e) => ({ ...e, source: "./" })) }));
      },
    }).join("\n");
    assert.match(p, /plugin root: carries bin\//);
    assert.match(p, /plugin root: carries CLAUDE\.md/);
  });

  it("a hook command that leaves the plugin root, names a missing script, or does not use ${CLAUDE_PLUGIN_ROOT}", () => {
    const set = (cmd) => (m) => ({ hooks: { ...m.hooks, Stop: [{ ...m.hooks.Stop[0], hooks: [{ ...m.hooks.Stop[0].hooks[0], command: cmd }] }] } });
    assert.match(damaged(HMAP, set('"node" "${CLAUDE_PLUGIN_ROOT}/../hooks/pre-tool.mjs"')).join("\n"), /does not resolve inside/);
    assert.match(damaged(HMAP, set('"node" "$CLAUDE_PROJECT_DIR/.stwin/hooks/pre-tool.mjs"')).join("\n"), /does not name its script/);
    assert.match(damaged(HMAP, set('"node" "${CLAUDE_PLUGIN_ROOT}/hooks/missing.mjs"')).join("\n"), /does not resolve inside/);
    // Only hooks/ is filled by the copy step; another repository path does not count.
    assert.match(damaged(HMAP, set('"node" "${CLAUDE_PLUGIN_ROOT}/bin/stwin.js"')).join("\n"), /bin\/stwin\.js does not resolve inside/);
  });

  it("a hook path that spells hooks/ but normalises out of it", () => {
    // The scratch repository has bin/stwin.js, so a prefix test on the spelling
    // would accept this as a hooks/ script the copy step supplies.
    const set = (cmd) => (m) => ({ hooks: { ...m.hooks, Stop: [{ ...m.hooks.Stop[0], hooks: [{ ...m.hooks.Stop[0].hooks[0], command: cmd }] }] } });
    const p = damaged(HMAP, set('"node" "${CLAUDE_PLUGIN_ROOT}/hooks/../bin/stwin.js"'));
    assert.equal(p.length, 1, p.join("\n"));
    assert.match(p[0], /hooks\/\.\.\/bin\/stwin\.js does not resolve inside the plugin root \(normalised: bin\/stwin\.js\)/);
    for (const cmd of [
      '"node" "${CLAUDE_PLUGIN_ROOT}/hooks/../../hooks/pre-tool.mjs"',
      '"node" "${CLAUDE_PLUGIN_ROOT}/hooks/./../../bin/stwin.js"',
      '"node" "${CLAUDE_PLUGIN_ROOT}//hooks/../.."',
    ]) {
      assert.match(damaged(HMAP, set(cmd)).join("\n"), /does not resolve inside the plugin root/, cmd);
    }
    // Normalisation does not turn a clean path into a problem.
    assert.deepEqual(damaged(HMAP, set('"node" "${CLAUDE_PLUGIN_ROOT}/hooks/./gate-hook.mjs"')), []);
  });
});

// ---------------------------------------------------------------------------
// EVERY ENGINE'S MANIFEST AGREES. One plugin root carries a manifest per
// engine: .claude-plugin (Claude Code), .codex-plugin (Codex CLI), a root
// plugin.json (GitHub Copilot CLI) and engines/gemini (Gemini CLI, moved to the
// public tree's root by tools/release/gemini-extension-root.mjs). They must
// name the same plugin at the same version, every hook must run the one gate
// script with that engine's --engine (none for Claude), only the gate's events
// may be hooked, and every file a manifest names must exist.

const ENGINE_MANIFESTS = [
  { engine: "claude", manifest: ".claude-plugin/plugin.json", hooksKey: "hooks", flag: null, events: ["SessionStart", "Stop", "SubagentStop"] },
  { engine: "codex", manifest: ".codex-plugin/plugin.json", hooksKey: "hooks", flag: "codex", events: ["SessionStart", "Stop", "SubagentStop"] },
  { engine: "copilot", manifest: "plugin.json", hooksKey: "hooks", flag: "copilot", events: ["SessionStart", "Stop", "SubagentStop"] },
  { engine: "gemini", manifest: "engines/gemini/gemini-extension.json", hooks: "engines/gemini/hooks.json", flag: "gemini", events: ["SessionStart", "AfterAgent"] },
  { engine: "cursor", manifest: ".cursor-plugin/plugin.json", hooksKey: "hooks", flag: "cursor", events: ["sessionStart", "stop"] },
];

function hookCommandsOf(doc) {
  const out = [];
  for (const [event, groups] of Object.entries(doc.hooks || {})) {
    for (const g of groups) {
      if (Array.isArray(g.hooks)) for (const h of g.hooks) out.push({ event, cmd: h.command });
      else out.push({ event, cmd: g.bash ?? g.command });
    }
  }
  return out;
}

function engineProblems(pluginRoot) {
  const problems = [];
  const claude = readJson(join(pluginRoot, ".claude-plugin", "plugin.json"));
  for (const e of ENGINE_MANIFESTS) {
    const where = `${e.engine} (${e.manifest})`;
    const file = join(pluginRoot, e.manifest);
    if (!existsSync(file)) { problems.push(`${where}: missing`); continue; }
    const m = readJson(file);
    if (m.name !== claude.name) problems.push(`${where}: name ${m.name} is not ${claude.name}`);
    if (m.version !== claude.version) problems.push(`${where}: version ${m.version} is not ${claude.version}`);
    for (const k of ["skills", "mcpServers", "hooks"]) {
      if (typeof m[k] === "string" && !existsSync(join(pluginRoot, m[k]))) problems.push(`${where}: ${k} ${m[k]} does not exist`);
    }
    const hooksFile = e.hooks ? join(pluginRoot, e.hooks) : join(pluginRoot, m[e.hooksKey] || "");
    if (!existsSync(hooksFile) || !statSync(hooksFile).isFile()) { problems.push(`${where}: no hooks file`); continue; }
    const cmds = hookCommandsOf(readJson(hooksFile));
    const events = [...new Set(cmds.map((c) => c.event))].sort();
    if (JSON.stringify(events) !== JSON.stringify([...e.events].sort())) problems.push(`${where}: hooks ${events.join(",")}, expected ${e.events.join(",")}`);
    for (const { event, cmd } of cmds) {
      if (!/gate-hook\.mjs"/.test(cmd || "")) problems.push(`${where}: ${event} does not run gate-hook.mjs`);
      const flag = (cmd || "").match(/--engine ([a-z]+)/)?.[1] ?? null;
      if (flag !== e.flag) problems.push(`${where}: ${event} runs --engine ${flag}, expected ${e.flag}`);
    }
  }
  return problems;
}

describe("every engine's manifest agrees", () => {
  const PLUGIN_ROOT = join(ROOT, "plugin");
  it("every engine's manifest agrees, in this repository", () => {
    assert.deepEqual(engineProblems(PLUGIN_ROOT), []);
  });

  const planted = (edit) => {
    const copy = mkdtempSync(join(tmpdir(), "stwin-engines-"));
    try {
      cpSync(PLUGIN_ROOT, copy, { recursive: true });
      edit(copy);
      return engineProblems(copy);
    } finally { rmSync(copy, { recursive: true, force: true }); }
  };
  const editJson = (copy, rel, fn) => { const p = join(copy, rel); const d = readJson(p); fn(d); writeFileSync(p, JSON.stringify(d)); };

  it("a version that drifted", () => {
    const p = planted((c) => editJson(c, ".codex-plugin/plugin.json", (d) => { d.version = "9.9.9"; }));
    assert.ok(p.some((x) => /codex .*version 9\.9\.9/.test(x)), p.join("\n"));
  });
  it("a hook that lost its --engine", () => {
    const p = planted((c) => editJson(c, "engines/gemini/hooks.json", (d) => { d.hooks.AfterAgent[0].hooks[0].command = d.hooks.AfterAgent[0].hooks[0].command.replace(" --engine gemini", ""); }));
    assert.ok(p.some((x) => /gemini .*AfterAgent runs --engine null, expected gemini/.test(x)), p.join("\n"));
  });
  it("a Claude hook that gained an --engine", () => {
    const p = planted((c) => editJson(c, ".claude-plugin/hooks.json", (d) => { d.hooks.Stop[0].hooks[0].command += " --engine codex"; }));
    assert.ok(p.some((x) => /claude .*Stop runs --engine codex, expected null/.test(x)), p.join("\n"));
  });
  it("a tool-call hook added to an engine", () => {
    const p = planted((c) => editJson(c, "engines/copilot/hooks.json", (d) => { d.hooks.PreToolUse = d.hooks.Stop; }));
    assert.ok(p.some((x) => /copilot .*hooks .*PreToolUse/.test(x)), p.join("\n"));
  });
  it("a manifest path that names nothing", () => {
    const p = planted((c) => editJson(c, "plugin.json", (d) => { d.mcpServers = "./engines/copilot/gone.json"; }));
    assert.ok(p.some((x) => /copilot .*mcpServers .*does not exist/.test(x)), p.join("\n"));
  });
  it("a missing engine manifest", () => {
    const p = planted((c) => rmSync(join(c, ".codex-plugin", "plugin.json")));
    assert.ok(p.some((x) => /codex .*missing/.test(x)), p.join("\n"));
  });
});
