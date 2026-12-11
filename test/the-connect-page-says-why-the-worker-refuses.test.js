/**
 * THE CONNECT PAGE SAYS WHY THE WORKER REFUSES.
 *
 * The defect, read off main 5baf56e: `companionDiscovery`
 * (src/lib/companion-discovery.js) set `claudeReady` from PATH presence alone
 * (`tools.includes("cli://claude-code")`), so a Mac whose Claude Code is on
 * PATH but signed out showed "Claude Code — Ready on this Mac". Meanwhile the
 * worker refused every mission before claiming it, and wrote why where the
 * companion serves it: `GET /health` → `watch.last_failure`
 * (morning/lib/companion.js — `watchReport` returns
 * `{ log, log_present, status_file, last_failure, note_file, last_note }`,
 * and `readWatchFailure` returns the status record only when `ok === false`).
 * The executor gate writes that record with `phase: "executor"` and
 * `blocked: { missing, why, do }` (morning/lib/watch.js
 * `executorStartRefusal`). The page fetched /health every 4 s and never read
 * the field.
 *
 * Second, the companion lane adds `connect.launchd = { ok, detail }` to
 * /health. When the user ticked "Keep the company online" and the launchd install
 * failed, the page must say so; when the field is absent it says nothing.
 *
 * Which executor a refusal names is read off what the record KEEPS. The gate
 * builds `executor_probe: { executor, … }`, but `recordWatchFailure`
 * (morning/lib/companion.js) persists only `at, ok, phase, error, blocked,
 * repo_mismatch`, so /health never serves `executor_probe`. An earlier cut of
 * this page read `executor_probe.executor`, found nothing, and charged every
 * executor refusal — Gemini's, Codex's — to Claude Code; its test passed only
 * because its fake body carried the field the producer drops. So every
 * `last_failure` below goes through `persisted()`, which keeps exactly the
 * keys `recordWatchFailure` keeps, and one test runs morning's REAL
 * `recordWatchFailure` → `readWatchFailure` (temp HOME and MORNING_HOME,
 * MORNING_CREDENTIAL_STORE=file) and checks the mirror against it. The rest
 * of each /health body follows the handler in morning/lib/companion.js. The
 * render is the real computer-step JSX cut from
 * src/components/ConnectWorkspacePreview.jsx.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageDir } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const DOOR = readFileSync(join(ROOT, "src/components/ConnectWorkspacePreview.jsx"), "utf8");

/* Imported inside each test: a missing export fails that test, not the file. */
const discover = async (body) => (await import("../src/lib/companion-discovery.js")).companionDiscovery(body);


function health({ lastFailure = null, connect = null } = {}) {
  return {
    ok: true,
    service: "morning-companion",
    companion_nonce: "nonce-1",
    repo: "~/code/app",
    repo_identity: "acme/app",
    tools: ["cli://claude-code"],
    watch: {
      log: "~/.morning/watch/watch-abc.log",
      log_present: true,
      status_file: "~/.morning/watch/abc.status.json",
      last_failure: lastFailure,
      note_file: "~/.morning/watch/abc.note.json",
      last_note: null,
    },
    last_pair: null,
    connect,
  };
}

/** What morning/lib/watch.js `executorStartRefusal` RETURNS — before it is
 * recorded. `executor_probe` is in here, as the gate builds it. */
function gateRefusal({ uri, label, stage, detail, fix }) {
  return {
    ok: false,
    phase: "executor",
    error: `${label} cannot start for ${uri} (${stage}): ${detail} — nothing was claimed`,
    executor_probe: { executor: uri, stage, credential: stage === "credential" ? "missing" : null, detail },
    blocked: {
      missing: stage === "credential" ? `${label} credential` : label,
      why: `Mission requires ${uri}; ${detail}`,
      do: `${fix} — the worker re-checks on its next cycle; no claim was spent.`,
    },
  };
}

/** What /health serves for it: the keys morning/lib/companion.js
 * `recordWatchFailure` keeps, and nothing else. Checked against the real
 * producer in "the mirror is the producer" below. */
function persisted(failure, at = "2026-10-08T09:00:00.000Z") {
  return {
    at,
    ok: false,
    phase: String(failure.phase || "watch"),
    error: String(failure.error || "watch cycle failed"),
    ...(failure.blocked ? { blocked: failure.blocked } : {}),
    ...(failure.repo_mismatch ? { repo_mismatch: failure.repo_mismatch } : {}),
  };
}

const CLAUDE_GATE = gateRefusal({
  uri: "cli://claude-code",
  label: "Claude Code CLI",
  stage: "credential",
  detail: "`claude auth status` exited 1 — not signed in",
  fix: "sign in to Claude Code on this machine: `claude auth login` (as the user the worker runs as)",
});
const EXECUTOR_REFUSAL = persisted(CLAUDE_GATE);
const OTHER_GATES = [
  { uri: "cli://gemini", label: "Gemini", stage: "path", detail: "gemini not on PATH", fix: "install gemini" },
  { uri: "cli://codex", label: "Codex", stage: "start", detail: "`codex --version` exited 127", fix: "repair codex" },
  { uri: "cli://cursor", label: "Cursor", stage: "path", detail: "cursor-agent not on PATH", fix: "install cursor-agent" },
].map((g) => ({ ...g, gate: gateRefusal(g) }));

/** morning's real recordWatchFailure → readWatchFailure, in a child process
 * whose HOME and MORNING_HOME are scratch directories. null when the sibling
 * morning checkout is not on disk (a clean clone of sessiontwin alone). */
function roundTripThroughMorning(failure) {
  const companionJs = join(packageDir("morning", ROOT), "lib", "companion.js");
  if (!existsSync(companionJs)) return null;
  const scratch = mkdtempSync(join(tmpdir(), "cwp-refusal-"));
  try {
    const home = join(scratch, "home");
    const repo = join(scratch, "repo");
    mkdirSync(home);
    mkdirSync(repo);
    const script = [
      `const m = await import(${JSON.stringify(pathToFileURL(companionJs).href)});`,
      "const [repo, failure] = [process.argv[1], JSON.parse(process.argv[2])];",
      "m.recordWatchFailure(repo, failure);",
      "process.stdout.write(JSON.stringify(m.readWatchFailure(repo)));",
    ].join("\n");
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script, repo, JSON.stringify(failure)], {
      cwd: scratch,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        MORNING_HOME: join(scratch, "morning-home"),
        MORNING_CREDENTIAL_STORE: "file",
      },
    });
    assert.equal(run.status, 0, `HARNESS: morning's recordWatchFailure did not run: ${run.stderr}`);
    return JSON.parse(run.stdout);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The computer step of the default door, rendered with the named locals bound. */
async function renderComputerStep(companion, discovery) {
  const start = DOOR.indexOf('{step === "computer" && (');
  const end = DOOR.indexOf('{step === "repo" && (');
  assert.ok(start > 0 && end > start, "HARNESS: the computer step is gone");
  const { transformWithOxc } = await import("vite");
  const { renderToStaticMarkup } = require("react-dom/server");
  const React = require("react");
  const Pill = ({ ok, wait, children }) => React.createElement(
    "span", { className: ok ? "pill ok" : wait ? "pill wait" : "pill" }, children,
  );
  const noop = () => {};
  const locals = {
    step: "computer",
    brand: "Your company",
    doorRows: {
      helper: { title: "Helper app", detail: "Running on this Mac", label: "Running", ok: true },
      worker: { title: "Worker on this Mac", detail: "Online", label: "Online", ok: true },
    },
    discovery,
    companion,
    computerOk: true,
    claudeFound: Boolean(discovery.claudeReady),
    pairHint: "",
    pairing: false,
    isOwner: true,
    runAsMe: false,
    setRunAsMe: noop,
    keepOnline: true,
    setKeepOnline: noop,
    openHint: "",
    setOpenHint: noop,
    helperDownloadHref: () => "#",
    helperOpenHref: () => "#",
    platformNotice: null,
    connectMac: noop,
    onOpenClassic: noop,
    setStep: noop,
    Pill,
  };
  const names = Object.keys(locals);
  const jsx = `export default function F({ ${names.join(", ")} }) { return (<>${DOOR.slice(start, end)}</>); }`;
  const out = await transformWithOxc(jsx, "fragment.jsx", { jsx: { runtime: "automatic" } });
  const code = out.code.replace(
    /from "react\/jsx-runtime"/g,
    `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
  );
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
  return renderToStaticMarkup(mod.default(locals));
}

describe("companionDiscovery reads the worker's own refusal off /health", () => {
  it("Claude Code on PATH but refused at the executor gate is not Ready, and the refusal travels with why and do", async () => {
    const d = await discover(health({ lastFailure: EXECUTOR_REFUSAL }));
    assert.equal(d.claudeReady, false,
      "Claude Code was called ready on PATH presence while the worker refuses every mission it would run");
    assert.ok(d.watchRefusal, "the watch refusal on /health was not exposed");
    assert.equal(d.watchRefusal.phase, "executor");
    assert.equal(d.watchRefusal.why, CLAUDE_GATE.blocked.why);
    assert.equal(d.watchRefusal.do, CLAUDE_GATE.blocked.do);
    assert.equal(d.watchRefusal.executor, "cli://claude-code");
    const claude = d.proposals.find((p) => p.id === "claude-code");
    assert.ok(claude, "HARNESS: the claude-code proposal is gone");
    assert.notEqual(claude.pill, "Ready", "the Claude Code proposal still says Ready under an executor refusal");
  });

  it("control: no recorded failure keeps PATH-present Claude Code ready, and exposes no refusal", async () => {
    const d = await discover(health());
    assert.equal(d.claudeReady, true);
    assert.ok(!d.watchRefusal, `a refusal was invented from last_failure: null: ${JSON.stringify(d.watchRefusal)}`);
  });

  it("the mirror is the producer: morning's real record, fed through, names the executor it refused", async (t) => {
    const all = [{ uri: "cli://claude-code", gate: CLAUDE_GATE }, ...OTHER_GATES];
    const first = roundTripThroughMorning(all[0].gate);
    if (first === null) {
      t.skip("packages/morning/lib/companion.js absent — the persisted() mirror is checked against it"
        + " only when the morning package is in this checkout");
      return;
    }
    for (const { uri, gate } of all) {
      const real = uri === all[0].uri ? first : roundTripThroughMorning(gate);
      assert.ok(real && typeof real.at === "string", `HARNESS: no record read back for ${uri}`);
      assert.deepEqual(real, persisted(gate, real.at),
        `persisted() no longer mirrors what morning's recordWatchFailure keeps for ${uri} — re-read morning/lib/companion.js`);
      const d = await discover(health({ lastFailure: real }));
      assert.equal(d.watchRefusal?.executor, uri, `the refusal for ${uri} was attributed to ${JSON.stringify(d.watchRefusal?.executor)}`);
      assert.equal(d.claudeReady, uri === "cli://claude-code" ? false : true,
        `${uri}: claudeReady ${d.claudeReady} off the record morning really writes`);
    }
  });

  for (const { uri, label, gate } of OTHER_GATES) {
    it(`a refusal naming ${uri} does not mark Claude Code down, and is headed ${label}`, async () => {
      const lastFailure = persisted(gate);
      assert.ok(!("executor_probe" in lastFailure), "HARNESS: the fake carries a field the producer drops");
      const companion = health({ lastFailure });
      const d = await discover(companion);
      assert.equal(d.claudeReady, true, `a ${label} refusal was charged to Claude Code`);
      assert.equal(d.blocked, null, `a ${label} refusal set the Claude Code block`);
      const claude = d.proposals.find((p) => p.id === "claude-code");
      assert.equal(claude.pill, "Ready", `a ${label} refusal moved the Claude Code pill to ${claude.pill}`);
      assert.ok(d.watchRefusal, "a recorded refusal was dropped");
      assert.equal(d.watchRefusal.executor, uri);
      const html = await renderComputerStep(companion, d);
      assert.ok(html.includes("Degraded"), `the ${label} refusal is not on the page: ${html}`);
      assert.ok(html.includes(`<h3>${label}</h3>`), `the refusal row is not headed ${label}: ${html}`);
      assert.ok(html.includes("Ready on this machine"), `Claude Code lost its Ready row to a ${label} refusal: ${html}`);
      assert.ok(!html.includes("cannot start it, so it claims no mission"),
        `the page says Claude Code cannot start because ${label} could not: ${html}`);
    });
  }

  it("an executor refusal that names no executor is not called Claude Code's, and not called Ready", async () => {
    const companion = health({
      lastFailure: persisted({ phase: "executor", error: "the executor could not start", blocked: { why: "probe failed", do: "check the worker" } }),
    });
    const d = await discover(companion);
    assert.equal(d.watchRefusal.executor, "");
    assert.equal(d.blocked, null, "an unnamed refusal was charged to Claude Code");
    assert.equal(d.claudeReady, false, "Ready was claimed while the worker refuses an executor it did not name");
    const claude = d.proposals.find((p) => p.id === "claude-code");
    assert.equal(claude.pill, "Unverified");
    const html = await renderComputerStep(companion, d);
    assert.ok(html.includes("<h3>Worker on this Mac</h3>"), html);
    assert.ok(!html.includes("cannot start it, so it claims no mission"), html);
  });

  it("a status record that is not a failure (ok !== false) is not read as one", async () => {
    const d = await discover(health({ lastFailure: { ...EXECUTOR_REFUSAL, ok: true } }));
    assert.equal(d.claudeReady, true);
    assert.ok(!d.watchRefusal);
  });
});

describe("the connect step renders the refusal and its remedy", () => {
  it("an executor refusal is a Degraded line carrying the worker's do text, and no Ready", async () => {
    const companion = health({ lastFailure: EXECUTOR_REFUSAL });
    const html = await renderComputerStep(companion, await discover(companion));
    assert.ok(html.includes("Degraded"), `no Degraded line for a worker that refuses every mission: ${html}`);
    assert.ok(html.includes("claude auth login"), `the remedy (blocked.do) is not on the page: ${html}`);
    assert.ok(html.includes("not signed in"), `the reason (blocked.why) is not on the page: ${html}`);
    assert.ok(!html.includes("Ready on this machine"), `the page still says Claude Code is ready: ${html}`);    assert.ok(html.includes("<h3>Claude Code</h3>"), `the Claude Code refusal is not headed Claude Code: ${html}`);
  });

  it("control: with no recorded failure the step says nothing about a refusal", async () => {
    const companion = health();
    const html = await renderComputerStep(companion, await discover(companion));
    assert.ok(html.includes("Ready on this machine"), `HARNESS: the ready row did not render: ${html}`);
    assert.ok(!html.includes("Degraded"), html);
  });
});

describe("Keep online that failed is said, and an absent field says nothing", () => {
  it("connect.launchd.ok === false renders 'Keep online was not set up: <detail>'", async () => {
    const companion = health({
      connect: { state: "linked", reason: null, at: "2026-10-08T09:00:00.000Z",
        launchd: { ok: false, detail: "launchctl bootstrap exited 5" } },
    });
    const html = await renderComputerStep(companion, await discover(companion));
    assert.ok(html.includes("Keep online was not set up: launchctl bootstrap exited 5"),
      `a failed launchd install was silent on the page: ${html}`);
  });

  it("no launchd field, or launchd ok, renders nothing about it", async () => {
    for (const connect of [
      null,
      { state: "linked", reason: null, at: "2026-10-08T09:00:00.000Z" },
      { state: "linked", reason: null, at: "2026-10-08T09:00:00.000Z", launchd: null },
      { state: "linked", reason: null, at: "2026-10-08T09:00:00.000Z", launchd: { ok: true, detail: null } },
    ]) {
      const companion = health({ connect });
      const html = await renderComputerStep(companion, await discover(companion));
      assert.ok(!html.includes("Keep online was not set up"), `${JSON.stringify(connect)} → ${html}`);
    }
  });
});
