/**
 * A FIRST RUN NAMES ITS NEXT STEP — and every step it names can be typed.
 *
 * Four first-run defects, each measured through the CLI before this test:
 *
 *   stwin demo | audit | mcp   `✗ unknown command` — the modules existed, the
 *                              dispatcher did not route them, and `src/audit.js`
 *                              already told people to type `stwin audit`
 *   stwin resume               offered `claude-opus-5`, `gpt-5-codex`,
 *                              `gemini-3-pro` — a literal list, not one of them a
 *                              registered adapter id
 *   stwin run (ABANDONED)      `✗ ABANDONED — terminal`, and nothing after it
 *   stwin init (no isolation)  a five-line red paragraph whose reason ended by
 *                              pointing at BACKLOG.md, a file this package does
 *                              not ship
 *
 * Every assertion here is about what a stranger SEES, so it runs the CLI as a
 * child in a scratch repository with its own HOME and key store; nothing here
 * reads or writes the operator's.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, readdirSync, statSync, cpSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

/** A committed scratch repository, its own HOME and key store, and a CLI bound to them. */
function repo(prefix, extraEnv = {}, { withSuite = false } = {}) {
  const dir = scratch(prefix);
  const home = scratch(prefix + "home-");
  const keys = scratch(prefix + "keys-");
  const bin = scratch(prefix + "bin-");
  // A stub `claude`, so `--failover claude-code` meets the real governance
  // refusal (it keys on the binary's name) and no real agent ever runs.
  writeFileSync(join(bin, "claude"),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "0.0.0 (stub)"; exit 0; fi\nexit 0\n`, { mode: 0o755 });
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
  };
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "f.txt"), "x\n");
  // A suite that passes, so init infers a predicate that is ✓ today and the
  // "after the last ✓" count has a ✓ to count from in every build.
  if (withSuite) writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fresh", scripts: { test: "node -e 0" } }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = scrubbedStwinEnv({
    HOME: home, STWIN_KEY_HOME: keys, STWIN_REPO: dir, NO_COLOR: "1",
    PATH: `${bin}:${process.env.PATH}`,
    ...extraEnv,
  });
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const cli = (args, opts = {}, cliPath = CLI) => spawnSync(process.execPath, [cliPath, ...args],
    { cwd: dir, encoding: "utf8", env, timeout: 180000, stdio: ["pipe", "pipe", "pipe"], ...opts });
  const must = (args) => {
    const r = cli(args);
    assert.equal(r.status, 0, `harness failure — stwin ${args.join(" ")} exited ${r.status}\n${plain(r.stdout)}\n${plain(r.stderr)}`);
    return r;
  };
  return { dir, home, g, cli, must };
}

/** A machine where a participant can be launched: the same-uid opt-in, both variables. */
const LAUNCHABLE = { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" };
/** A machine where isolation is required and no participant user resolves. */
const BLOCKED = {
  STWIN_ALLOW_SAME_UID_PARTICIPANT: undefined, STWIN_PARTICIPANT_SAME_UID: undefined,
  STWIN_REQUIRE_PARTICIPANT_ISOLATION: undefined, STWIN_PARTICIPANT_USER: undefined,
  STWIN_DEFAULT_PARTICIPANT_USER: "stwin-agent-that-does-not-exist",
};

/** The dispatcher's routed names, read the way test/attack/every-command-stwin-advertises-exists reads them. */
function routed() {
  const src = readFileSync(CLI, "utf8");
  const table = /const table = \{[^}]*?cmdInit[^}]*?\}/s.exec(src);
  assert.ok(table, "harness failure: dispatcher table not found");
  return new Set([...table[0].matchAll(/(\w+):\s*cmd\w+/g)].map((m) => m[1]));
}

/** sha256 of every file under a directory, so "writes nothing" is a measurement. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else out[p] = createHash("sha256").update(readFileSync(p)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

describe("the first-run commands are routed", () => {
  test("demo, audit and mcp are in the dispatcher and in --help", () => {
    const table = routed();
    for (const c of ["demo", "audit", "mcp"]) assert.ok(table.has(c), `stwin ${c} is not routed`);
    const help = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    assert.equal(help.status, 0);
    for (const c of ["demo", "audit", "mcp"]) {
      assert.match(help.stdout, new RegExp(`^ {4}${c}\\b`, "m"), `stwin --help does not list ${c}`);
    }
  });

  test("stwin audit reads a transcripts root, prints counts, and writes nothing", () => {
    const m = repo("stwin-firstrun-audit-");
    const transcripts = scratch("stwin-firstrun-transcripts-");
    // One tool call and one line that does not parse: the audit must count both.
    writeFileSync(join(transcripts, "s.jsonl"),
      JSON.stringify({ type: "assistant", message: { content: [
        { type: "tool_use", id: "t1", name: "Read", input: { file_path: join(m.dir, "f.txt") } },
      ] } }) + "\n{not json\n");
    const before = { repo: snapshot(m.dir), home: snapshot(m.home), t: snapshot(transcripts) };
    const r = m.cli(["audit", "--dir", transcripts]);
    assert.equal(r.status, 0, `stwin audit exited ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^transcript files 1$/m);
    assert.match(r.stdout, /^lines UNKNOWN \(did not parse\) 1$/m);
    assert.match(r.stdout, /^tool calls 1$/m);
    assert.deepEqual({ repo: snapshot(m.dir), home: snapshot(m.home), t: snapshot(transcripts) }, before,
      "stwin audit wrote something");
  });

  test("stwin mcp answers JSON-RPC on stdout and nothing else", () => {
    const m = repo("stwin-firstrun-mcp-");
    const input = [
      { jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ].map((x) => JSON.stringify(x)).join("\n") + "\n";
    const before = snapshot(m.dir);
    const r = m.cli(["mcp"], { input });
    assert.equal(r.status, 0, `stwin mcp exited ${r.status}\n${r.stderr}`);
    const lines = r.stdout.split("\n").filter(Boolean);
    assert.equal(lines.length, 2, `expected two JSON-RPC answers, got:\n${r.stdout}`);
    const answers = lines.map((l) => JSON.parse(l));   // throws on any non-JSON stdout line
    assert.equal(answers[0].id, 1);
    assert.ok(answers[0].result?.serverInfo, "initialize did not answer with serverInfo");
    assert.ok(Array.isArray(answers[1].result?.tools), "tools/list did not answer with tools");
    assert.deepEqual(snapshot(m.dir), before, "stwin mcp wrote into the repository");
  });

  /** A copy of this package — bin, src, hooks, package.json — so a test can put
   *  a driver in it, or take one out, without touching this checkout. */
  function packageCopy(prefix, demoSource) {
    const pkg = scratch(prefix);
    for (const d of ["bin", "src", "hooks"]) cpSync(join(ROOT, d), join(pkg, d), { recursive: true });
    cpSync(join(ROOT, "package.json"), join(pkg, "package.json"));
    rmSync(join(pkg, "src", "demo.js"), { force: true });
    if (demoSource !== null) writeFileSync(join(pkg, "src", "demo.js"), demoSource);
    return pkg;
  }

  test("stwin demo hands the driver its arguments and returns the driver's exit code", () => {
    const m = repo("stwin-firstrun-demo-");
    // A stand-in driver whose only behaviour is observable: it echoes its argv
    // and exits with a code no other path in bin/stwin.js uses.
    const pkg = packageCopy("stwin-firstrun-demo-pkg-",
      `process.stdout.write("DRIVER-ARGV " + JSON.stringify(process.argv.slice(2)) + "\\n"); process.exit(42);\n`);
    const r = m.cli(["demo", "--fast", "--repo", "x y"], {}, join(pkg, "bin", "stwin.js"));
    const out = plain(r.stdout) + plain(r.stderr);
    assert.match(out, /^DRIVER-ARGV \["--fast","--repo","x y"\]$/m, `the driver did not receive the argv unchanged:\n${out}`);
    assert.equal(r.status, 42, `stwin demo did not return the driver's exit code:\n${out}`);
  });

  test("and with no driver in the build, it says which file is missing instead of crashing", () => {
    const m = repo("stwin-firstrun-demo-missing-");
    const pkg = packageCopy("stwin-firstrun-demo-nopkg-", null);
    const r = m.cli(["demo"], {}, join(pkg, "bin", "stwin.js"));
    const out = plain(r.stdout) + plain(r.stderr);
    assert.equal(r.status, 1, `expected exit 1:\n${out}`);
    assert.match(out, /demo driver is not in this build/);
    assert.match(out, /src\/demo\.js/);
    assert.doesNotMatch(out, /ERR_MODULE_NOT_FOUND|at .*\(node:/, "stwin demo crashed instead of naming the file");
  });
});

describe("resume offers the registered participants", () => {
  test("the choices are the registry's ids, including one participants.json adds", () => {
    const m = repo("stwin-firstrun-resume-", LAUNCHABLE);
    m.must(["init", "--done-when", "test -f README.md"]);
    // A repo-local adapter. A literal list cannot know it exists; the registry does.
    writeFileSync(join(m.dir, "participants.json"),
      JSON.stringify({ participants: [{ id: "local-helper", command: "node", args: ["-e", "0"] }] }));
    m.g("add", "-A"); m.g("commit", "-q", "-m", "contract");
    m.must(["start", "write a readme"]);

    const r = m.cli(["resume"]);
    const out = plain(r.stdout);
    assert.equal(r.status, 0, `stwin resume exited ${r.status}\n${out}\n${plain(r.stderr)}`);
    assert.match(out, /who should finish this\?/);
    const offered = [...out.matchAll(/^\s+\[\d+\] (\S+)/gm)].map((x) => x[1]);
    for (const id of ["script", "claude-code", "codex", "gemini-cli", "cursor", "local-helper"]) {
      assert.ok(offered.includes(id), `resume did not offer ${id}; offered: ${offered.join(", ")}`);
    }
    for (const stale of ["claude-opus-5", "gemini-3-pro"]) {
      assert.ok(!offered.includes(stale), `resume still offers the hard-coded ${stale}`);
    }
    // No hooks are installed here, so the hook-governed adapter is one `--as`
    // would refuse — and the list says so instead of offering it as if it were not.
    assert.match(out, /\[\d+\] claude-code\s+\((?:was running; )?would be refused: /);
    assert.match(out, /stwin resume --as <participant>/);
  });
});

describe("an ABANDONED run names `stwin start`", () => {
  test("the run that abandons, and the run that meets the abandoned mission, both name it", () => {
    const m = repo("stwin-firstrun-abandon-", LAUNCHABLE);
    m.must(["init", "--done-when", "test -f README.md"]);
    m.g("add", "-A"); m.g("commit", "-q", "-m", "contract");
    m.must(["start", "write a readme"]);
    const run = () => m.cli(["run", "--failover", "claude-code", "--max-launches", "1"]);

    // CHANGED 2026-10-20 BY D11 (spec/decisions/B3.json): a run without hooks
    // no longer abandons — it refuses before any launch and leaves the mission
    // live (test/a-precondition-refusal-is-not-terminal.test.js). The abandon
    // this test is about is now reached by a pending cancel, which is the human
    // decision `* → ABANDONED` asks for. Every assertion below is unchanged.
    m.must(["cancel", "--reason", "stop"]);
    const first = run();
    const firstOut = plain(first.stdout) + plain(first.stderr);
    assert.match(firstOut, /✗ ABANDONED/, `harness failure — the first run was supposed to abandon (cancel pending):\n${firstOut}`);
    assert.match(firstOut, /next: .*`stwin start "<goal>"`/, `the abandoning run named no next step:\n${firstOut}`);

    const again = run();
    const againOut = plain(again.stdout) + plain(again.stderr);
    assert.equal(again.status, 7, `expected the settled-mission exit code:\n${againOut}`);
    assert.match(againOut, /✗ ABANDONED — terminal/, `harness failure — the second run did not meet the settled mission:\n${againOut}`);
    assert.match(againOut, /next: .*`stwin start "<goal>"`/, `\`✗ ABANDONED — terminal\` still names no next step:\n${againOut}`);
  });
});

describe("init ends at most two lines after its last ✓", () => {
  /** The non-blank lines init printed after its last ✓ — the plan's check, read literally. */
  const afterLastTick = (out) => {
    const lines = out.split("\n");
    let last = -1;
    lines.forEach((l, i) => { if (l.includes("✓")) last = i; });
    assert.notEqual(last, -1, `init printed no ✓ at all:\n${out}`);
    return lines.slice(last + 1).filter((l) => l.trim());
  };

  test("on a machine that cannot launch: the two lines are the ✗ and the opt-in, and no BACKLOG.md anywhere", () => {
    const m = repo("stwin-firstrun-init-", BLOCKED, { withSuite: true });
    const r = m.must(["init", "--done-when", "test -f README.md"]);
    const out = plain(r.stdout);
    assert.match(out, /✓ npm test/, `harness failure — the passing suite was not inferred as a predicate:\n${out}`);
    assert.doesNotMatch(out, /BACKLOG\.md/, "init points at a file this package does not ship");
    const tail = afterLastTick(out);
    assert.ok(tail.length <= 2,
      `init printed ${tail.length} lines after its last ✓, not at most 2:\n${tail.join("\n")}`);
    assert.match(tail[0] || "", /✗ .*cannot start a participant on this machine yet/,
      `harness failure — this machine did not produce the isolation warning:\n${out}`);
    assert.match(tail.join("\n"), /STWIN_ALLOW_SAME_UID_PARTICIPANT=1/, "the warning does not name the opt-in");
    // The next steps are still printed — above the verdict, not dropped to make the count.
    assert.match(out, /next: +stwin start/, `init dropped its next steps:\n${out}`);
    assert.match(out, /^ +stwin run --failover claude-code$/m, `init dropped the run line:\n${out}`);
    assert.doesNotMatch(out, /then walk away/, "init promised a walk-away on a machine that cannot launch");
  });

  // The two "no warning" assertions are a CONTROL: they pass before and after
  // this task, and are here so the test above cannot be satisfied by printing
  // the warning on every machine. The last assertion is not a control.
  test("on a machine that can launch, nothing follows the last ✓ and there is no warning", () => {
    const m = repo("stwin-firstrun-init-ok-", LAUNCHABLE, { withSuite: true });
    const out = plain(m.must(["init", "--done-when", "test -f README.md"]).stdout);
    assert.doesNotMatch(out, /cannot start a participant/);
    assert.match(out, /then walk away/);
    assert.deepEqual(afterLastTick(out), [], `init printed lines after its last ✓:\n${out}`);
  });
});
