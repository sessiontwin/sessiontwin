/**
 * A MACHINE DOES NOT ADVERTISE A TOOL IT CANNOT RUN.
 *
 * Measured on the authoring machine, 2026-08-10, before the fix:
 *
 *     which cursor            /Users/…/.local/bin/cursor      the IDE launcher
 *     which cursor-agent      not found
 *     detectWorkerTools()     ["cli://claude-code","cli://cursor"]
 *     checkExecutorReady("cli://cursor")
 *                             {ok:true, detail:"3.15.6\n…arm64"}   ← the IDE's
 *
 * So this machine told Mission Control it could run Cursor, was allowed to claim
 * a Cursor-pinned mission, and stwin then refused at handover because
 * `src/participant.js` spawns `cursor-agent` — which is not installed. The
 * mission was claimed and could not run. stwin's own adapter note warns against
 * exactly this pointer: the IDE launcher "would spawn a GUI window and exit 0".
 *
 * Two more of the same shape, same audit:
 *
 *   · `run.js` sent `--failover gemini`; the registry id is `gemini-cli`, so
 *     `stwin run` died with `unknown participant gemini`.
 *   · `ensureHooks` installed `--claude` for every mission, and treated EITHER
 *     agent's settings file as proof, so a Cursor mission was refused as
 *     ungoverned even where `cursor-agent` was present and logged in.
 *
 * ── WHY THESE TESTS READ stwin RATHER THAN RESTATING IT ──────────────────────
 *
 * All three defects are one defect: a hand-copied list drifted from the registry
 * it was copied from. A test that pins a hand-written list here would guard the
 * copy, which is the thing that was wrong. So every expectation below is
 * computed from `stwin/participant`'s own `DEFAULT_ADAPTERS` /
 * `ParticipantRegistry` / `GOVERNANCE_FLAVOURS`, and the ONE hand-written thing
 * left in `morning` — `EXECUTOR_TABLE`, which maps an advertised `cli://` slug
 * to a participant id — is what they are pointed at.
 *
 * ── WHAT IS NOT PROVEN HERE (rule 10) ────────────────────────────────────────
 *
 * Nothing in this file shows Cursor RUNNING. The `cursor` rows below are proved
 * with a STUB binary of the right name: they show that the probe keys on the
 * name stwin spawns, never that the real product works. stwin's adapter carries
 * `unproven` for the same reason, and Cursor stays Blocked in SessionTwin
 * regardless of what any machine advertises.
 *
 * 2026-08-16: `cursor-agent` IS now installed on the authoring machine
 * (~/.local/bin). That did not make Cursor proven — it made C1-C3 red, because
 * they simulated "absent" by narrowing PATH while `lib/which.js` also searches
 * `$HOME/.local/bin` and `dirname(execPath)` by design. They now ask about an
 * explicitly isolated env/execPath instead, so they measure the code on any
 * machine rather than measuring the machine.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, chmodSync, existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DEFAULT_ADAPTERS,
  ParticipantRegistry,
  GOVERNANCE_FLAVOURS,
  governed,
} from "stwin/participant";
import {
  EXECUTOR_TABLE,
  PRODUCTION_TOOL_SLUGS,
  detectWorkerTools,
  checkExecutorReady,
  participantIdFor,
  requiredBinaries,
  governanceFlavourFor,
} from "../lib/executor-ready.js";
import { ensureHooks, runMission, failoverArgs } from "../lib/run.js";
import { which } from "../lib/which.js";

const dirs = [];
function tmp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
function cleanup() {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

/** A git repository, because `stwin hooks install` refuses anything else. */
function gitRepo(name) {
  const repo = tmp(`advertise-${name}-`);
  execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "t@test.invalid"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "T"], { cwd: repo, stdio: "ignore" });
  return repo;
}

/** An executable of `name` that answers `--version` and does nothing else. */
function stubBinary(dir, name) {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\necho "${name} 0.0.0-stub"\nexit 0\n`);
  chmodSync(p, 0o755);
  return p;
}

// ──────────────────────────────────────────────────────────── the drift guard ──

describe("the advertised slug, the probed binary and the --failover id agree with stwin", () => {
  const registry = new ParticipantRegistry();
  const ids = registry.ids();

  it("D0 HARNESS — stwin's registry is readable and non-empty", () => {
    // Rule 5. Every assertion below iterates a list read from stwin; an empty
    // registry would make all of them vacuously true, and "morning could not
    // reach the registry" would pass as "morning agrees with the registry".
    assert.ok(ids.length >= 4, `HARNESS FAILURE: stwin's registry reported ${ids.length} participants: ${ids.join(", ")}`);
    assert.ok(DEFAULT_ADAPTERS.length === ids.length, "HARNESS FAILURE: DEFAULT_ADAPTERS and ids() disagree");
    assert.ok(Object.keys(EXECUTOR_TABLE).length >= 4, "HARNESS FAILURE: morning's table is empty");
  });

  it("D1 every slug morning advertises names a participant stwin's registry really has", () => {
    // The distinguishing observable: the participant id string in
    // `EXECUTOR_TABLE`, compared against the ids stwin declares. A machine whose
    // table has drifted names an id the registry does not contain; a machine
    // whose table is honest names one it does.
    const claimed = Object.entries(EXECUTOR_TABLE).map(([slug, m]) => `${slug} → ${m.participant}`);
    const orphans = Object.entries(EXECUTOR_TABLE)
      .filter(([, m]) => !ids.includes(m.participant))
      .map(([slug, m]) => `${slug} → ${m.participant} (stwin knows: ${ids.join(", ")})`);
    assert.deepEqual(orphans, [], `morning advertises tools no participant runs:\n  ${orphans.join("\n  ")}\n(table: ${claimed.join(", ")})`);
  });

  it("D1b the table and the registry cover each other exactly — neither may grow alone", () => {
    // Drift has two directions and only one of them is the defect that shipped.
    // The other is a participant stwin gains that morning would silently never
    // advertise — a tool the customer has installed and can never be given work
    // on. Both are a mismatch between these two sets, so both are this
    // assertion. A new participant on either side turns this red and a human
    // decides what the slug is, which is the point (enumerate what may happen).
    const fromTable = [...new Set(Object.values(EXECUTOR_TABLE).map((m) => m.participant))].sort();
    assert.deepEqual(fromTable, [...ids].sort(),
      "morning's executor table and stwin's participant registry no longer describe the same set of tools");
  });

  it("D2 the binary probed is the binary stwin will spawn — for every row", () => {
    // Not a restatement: the expectation is read out of the adapter that
    // `launch()` uses. `requires` is what stwin's own `available()` shells out
    // for; an adapter that declares none is spawned on its `command`.
    for (const [slug, meta] of Object.entries(EXECUTOR_TABLE)) {
      const adapter = DEFAULT_ADAPTERS.find((a) => a.id === meta.participant);
      assert.ok(adapter, `no adapter for ${slug} → ${meta.participant}`);
      const expected = Array.isArray(adapter.requires) && adapter.requires.length
        ? adapter.requires
        : [adapter.command];
      assert.deepEqual(requiredBinaries(meta.participant), expected,
        `cli://${slug} would be probed with a different program from the one stwin spawns`);
    }
  });

  it("D2b the cursor row probes cursor-agent, and would go red if stwin ever repointed it at the IDE", () => {
    // The measured defect, named. This asserts against the REGISTRY, so it is
    // also the guard for the reverse mistake: if stwin's `cursor` adapter were
    // ever changed to spawn the IDE launcher, this is the test that says so.
    const adapter = DEFAULT_ADAPTERS.find((a) => a.id === EXECUTOR_TABLE.cursor.participant);
    assert.equal(adapter.command, "cursor-agent",
      "stwin's cursor participant no longer spawns cursor-agent — the IDE launcher exits 0 having done nothing");
    assert.deepEqual(requiredBinaries("cursor"), ["cursor-agent"]);
    assert.equal(requiredBinaries("cursor").includes("cursor"), false,
      "the readiness probe is back on the IDE launcher");
  });

  it("D3 --failover is given a name stwin's own resolveFailover accepts", () => {
    // `resolveFailover` (stwin/bin/stwin.js:1329,1342) computes
    // `known = registry.ids()` and dies for any name outside it. `ids` here is
    // that same list, from that same class — not a copy of it.
    for (const slug of PRODUCTION_TOOL_SLUGS) {
      const id = participantIdFor(`cli://${slug}`);
      assert.ok(id, `cli://${slug} resolves to no participant at all`);
      assert.ok(ids.includes(id),
        `--failover ${id} would die with "unknown participant ${id}" (known: ${ids.join(", ")})`);
    }
  });

  it("D3b the gemini defect, stated as the two facts that made it fatal", () => {
    assert.equal(participantIdFor("cli://gemini"), "gemini-cli");
    assert.equal(ids.includes("gemini"), false,
      "if `gemini` were a participant id this defect would never have existed — it is not, which is why `--failover gemini` died");
  });

  it("D3c the argv `runMission` actually builds carries that name, not the slug", () => {
    // Rule 6 — two layers, two guards. D3 proves the RESOLUTION agrees with the
    // registry; this proves the words that reach stwin's command line are the
    // resolved ones. The distinguishing observable is argv[1]: `gemini` on the
    // broken path, `gemini-cli` on the fixed one, and only the second is a name
    // `resolveFailover` accepts.
    for (const slug of PRODUCTION_TOOL_SLUGS) {
      const argv = failoverArgs({ demo: false, participantId: participantIdFor(`cli://${slug}`) });
      assert.equal(argv[0], "--failover");
      assert.ok(ids.includes(argv[1]),
        `morning would run: stwin run --failover ${argv[1]} — "unknown participant ${argv[1]}" (known: ${ids.join(", ")})`);
      assert.equal(argv[1], participantIdFor(`cli://${slug}`));
    }
    // The demo path is unchanged and still names the script participant.
    assert.deepEqual(failoverArgs({ demo: true, script: "/tmp/p.js" }),
      ["--failover", "script", "--script", "/tmp/p.js"]);
    assert.ok(ids.includes("script"));
  });

  it("D4 the demo-only slug is still excluded from what a worker advertises", () => {
    assert.equal(PRODUCTION_TOOL_SLUGS.includes("script"), false);
    assert.ok(Object.keys(EXECUTOR_TABLE).includes("script"), "script is still a known executor, just not a production one");
  });
});

// ─────────────────────────────────────────── the decisive observable: cursor ──

describe("the Cursor IDE is not the Cursor agent", () => {
  let bin;
  let realPath;
  /**
   * An isolated machine to ask about.
   *
   * `lib/which.js` searches beyond PATH ON PURPOSE — `dirname(execPath)` and
   * `$HOME/.local/bin` — so a launchd worker with a minimal PATH still finds
   * `claude`. Narrowing `process.env.PATH` therefore never simulated an absent
   * tool: on 2026-08-16 this file went red on the authoring machine, not
   * because the product regressed, but because `cursor-agent` had since been
   * installed to `~/.local/bin` and `which` kept finding it. The test was
   * measuring the machine, not the code.
   *
   * `detectWorkerTools` / `checkExecutorReady` now take the env and execPath to
   * ask about, so "this tool is absent" is expressible on any machine.
   */
  let where;

  before(() => {
    bin = tmp("advertise-path-");
    realPath = process.env.PATH;
    // HOME points at an empty dir (no .local/bin), and execPath at the stub dir
    // rather than the real node — nothing outside `bin` is discoverable.
    where = {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: tmp("advertise-home-") },
      execPath: join(bin, "node"),
    };
  });
  after(() => {
    process.env.PATH = realPath;
    cleanup();
  });

  it("C1 a machine with the Cursor IDE and no cursor-agent does NOT advertise cli://cursor", () => {
    stubBinary(bin, "cursor");

    // HARNESS — `where` means what this test assumes. Asked through the same
    // resolver the product uses, so the instrument cannot disagree with it.
    assert.ok(which("cursor", where.env, where.execPath),
      "HARNESS FAILURE: the Cursor IDE stub is not reachable — this is not the machine under test");
    assert.equal(which("cursor-agent", where.env, where.execPath), null,
      "HARNESS FAILURE: cursor-agent IS reachable — the defect cannot be observed here");

    // THE DISTINGUISHING OBSERVABLE: `cli://cursor` in the advertised list.
    // A machine that can run Cursor has it; this machine cannot, and must not.
    const tools = detectWorkerTools(where);
    assert.equal(tools.includes("cli://cursor"), false,
      `advertised a tool it cannot run: ${JSON.stringify(tools)}`);

    const ready = checkExecutorReady("cli://cursor", where);
    assert.equal(ready.ok, false, "the readiness probe greened the IDE launcher");
    // Rule 7 — the refusal names the binary stwin spawns. "cursor not found"
    // while `which cursor` succeeds sends the operator to the wrong fix.
    assert.match(ready.detail, /cursor-agent/, `the refusal must name cursor-agent, got: ${ready.detail}`);
  });

  it("C2 CONTROL — the same machine WITH cursor-agent does advertise it", () => {
    // Without this control, `detectWorkerTools()` returning `[]` for any reason
    // at all would satisfy C1. The only thing that changes between C1 and C2 is
    // the existence of one file named `cursor-agent`.
    assert.equal(detectWorkerTools(where).includes("cli://cursor"), false, "precondition: not advertised yet");

    const agent = stubBinary(bin, "cursor-agent");
    try {
      const tools = detectWorkerTools(where);
      assert.equal(tools.includes("cli://cursor"), true,
        `the probe is dead, not strict — with cursor-agent present it still advertised ${JSON.stringify(tools)}`);
      assert.equal(checkExecutorReady("cli://cursor", where).ok, true);
    } finally {
      unlinkSync(agent);
    }

    // …and removing it takes the advertisement away again.
    assert.equal(detectWorkerTools(where).includes("cli://cursor"), false);
  });

  it("C3 the same rule holds for every production tool — the stub name is the registry's", () => {
    // Generic, so a tool added later cannot arrive with a hand-picked binary.
    // For each slug: absent → not advertised; the registry's own binary present
    // → advertised. Nothing here names a program this file chose.
    for (const slug of PRODUCTION_TOOL_SLUGS) {
      const dir = tmp(`advertise-${slug}-`);
      // A fresh isolated machine per slug — empty HOME and an execPath inside
      // `dir`, so "empty" is empty even where the real node has `claude`
      // beside it (which is why a PATH-only version of this could not hold).
      const only = { env: { PATH: `${dir}:/usr/bin:/bin`, HOME: tmp(`advertise-home-${slug}-`) }, execPath: join(dir, "node") };
      assert.equal(detectWorkerTools(only).includes(`cli://${slug}`), false, `${slug} advertised on an empty PATH`);
      const bins = requiredBinaries(EXECUTOR_TABLE[slug].participant);
      assert.ok(bins?.length, `HARNESS FAILURE: no binaries derived for ${slug}`);
      for (const b of bins) stubBinary(dir, b);
      assert.equal(detectWorkerTools(only).includes(`cli://${slug}`), true,
        `${slug} not advertised with ${bins.join(", ")} present — the probe wants some other program`);
    }
  });
});

// ──────────────────────────────────────── the governance the participant needs ──

describe("a Cursor mission is installable — and Claude's hooks do not vouch for it", () => {
  after(() => cleanup());

  it("G1 ensureHooks installs the flavour stwin declares, proved by stwin's own governed()", () => {
    const repo = gitRepo("hooks");
    const cursorAdapter = DEFAULT_ADAPTERS.find((a) => a.id === "cursor");
    const claudeAdapter = DEFAULT_ADAPTERS.find((a) => a.id === "claude-code");

    // Claude first — the ordinary case, and the repo state that hid the defect.
    const c = ensureHooks(repo, "claude-code");
    assert.equal(c.ok, true, `claude hooks install failed: ${c.error}`);
    assert.equal(existsSync(join(repo, ".claude", "settings.json")), true);
    assert.deepEqual(governed(claudeAdapter, repo), { ok: true });

    // THE DISTINGUISHING OBSERVABLE, half one: with Claude's hooks installed and
    // Cursor's absent, stwin refuses the Cursor participant. The old ensureHooks
    // returned `{ok:true, skipped:true}` for this repo — its `||` treated
    // Claude's file as proof — so the mission reached handover and was refused.
    const before = governed(cursorAdapter, repo);
    assert.equal(before.ok, false, "a repo with only Claude's hooks must not be governed for Cursor");
    assert.match(before.reason, /\.cursor\/hooks\.json/);
    assert.equal(existsSync(join(repo, ".cursor", "hooks.json")), false);

    // Half two: asking for the Cursor participant installs Cursor's own file,
    // in the SAME repo, and stwin now accepts it.
    const k = ensureHooks(repo, "cursor");
    assert.equal(k.ok, true, `cursor hooks install failed: ${k.error}`);
    assert.equal(k.flavour, "cursor-hooks", "asked for the Cursor participant and got some other agent's governance");
    assert.equal(existsSync(join(repo, ".cursor", "hooks.json")), true,
      "no .cursor/hooks.json — a repo that already had Claude's hooks was treated as already governed for Cursor");
    assert.deepEqual(governed(cursorAdapter, repo), { ok: true },
      "stwin still refuses this repo for the Cursor participant, so the mission would be refused as ungoverned at handover");
  });

  it("G2 the flavour comes from stwin, not from a second copy of the answer", () => {
    for (const adapter of DEFAULT_ADAPTERS) {
      const f = governanceFlavourFor(adapter.id);
      if (adapter.governance === undefined || adapter.governance === null) {
        assert.equal(f, null, `${adapter.id} declares no governance but morning invented one`);
        continue;
      }
      assert.ok(f, `${adapter.id} declares governance "${adapter.governance}" and morning found none`);
      assert.equal(f.id, adapter.governance);
      assert.equal(f.installTarget, GOVERNANCE_FLAVOURS[adapter.governance].installTarget);
      assert.deepEqual(f.settings, GOVERNANCE_FLAVOURS[adapter.governance].settings);
    }
  });

  it("G3 an install is idempotent — an already-governed repo is left alone", () => {
    const repo = gitRepo("idem");
    assert.equal(ensureHooks(repo, "cursor").skipped, undefined);
    const again = ensureHooks(repo, "cursor");
    assert.equal(again.ok, true);
    assert.equal(again.skipped, true, "a second install must not rewrite a governed repo");
  });
});

// ───────────────────────────────────────────────── the refusal before the write ──

describe("an executor no participant runs is refused before anything is written", () => {
  after(() => cleanup());

  it("R1 runMission refuses at `doctor` and leaves the repo untouched", async () => {
    const repo = gitRepo("refuse");
    const out = await runMission({
      repo,
      goal: "fix divide()",
      demo: false,
      cloud: false,
      executorUri: "cli://not-a-participant",
    });

    assert.equal(out.ok, false);
    assert.equal(out.phase, "doctor", `refused at the wrong phase: ${JSON.stringify(out)}`);
    assert.match(out.error, /no stwin participant/i);

    // The observables that separate "refused before the first write" from
    // "refused after four of them". Every one of these existed on the old path
    // by the time `stwin run` died with `unknown participant`.
    assert.equal(existsSync(join(repo, "contract.json")), false, "a contract was written for a mission that cannot run");
    assert.equal(existsSync(join(repo, "stwin.policy.json")), false, "a policy was written");
    assert.equal(existsSync(join(repo, ".stwin")), false, "a local mission was started");
    assert.equal(existsSync(join(repo, ".claude")), false, "hooks were installed");
    assert.equal(existsSync(join(repo, ".cursor")), false, "hooks were installed");
  });
});
