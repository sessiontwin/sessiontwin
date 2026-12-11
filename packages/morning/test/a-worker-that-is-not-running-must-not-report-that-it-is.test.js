/**
 * The persistent worker — install, uninstall, and the truth about both.
 *
 * Measured against production 2026-08-11: five execution environments offline,
 * an objective in `executing` with nobody on it. `morning watch` was the worker
 * and it only ran while a terminal window was open.
 *
 * The trap this suite exists to spring is NOT "does the plist get written".
 * It is the failure that turns a visible gap into an invisible one: a worker
 * that reports itself healthy while doing nothing. So every assertion about
 * "running" here is made against a pid the kernel agrees exists, and the
 * headline test is the one where launchd still knows the label and the process
 * is GONE.
 *
 * launchd itself is faked — a real `bootstrap` in a test suite would put a
 * second worker on the founder's machine, which is the exact thing the design
 * forbids. The fake answers in launchctl's own output shapes; the pids it
 * reports are real ones (this process, and a pid that cannot exist), so
 * `pidAlive` is never faked.
 *
 * A faked launchd is a Mac by construction, so every `workerChecks` call that
 * hands it the fake also says `platform: "darwin"` — the derivation under test
 * is launchd's-pid-vs-kernel, and it must be provable on any host that runs
 * this suite. Until 2026-09-17 this file was the only one that left `platform`
 * to default, and on the first Linux run four of its tests hit the Linux
 * branch of `workerChecks` instead — which at the time did not emit "Worker
 * heartbeat" at all (`Cannot read properties of undefined (reading 'ok')`).
 * The branch a machine without launchd actually takes has its own suite below.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

/** A pid that cannot be alive — the same sentinel watch-claim.test.js uses. */
const DEAD_PID = 2147483646;

/**
 * launchctl, faked at its interface: verbs in, launchctl's own stdout out.
 * `loaded` is the system's registry of labels — the thing that makes a second
 * `bootstrap` of one label impossible.
 */
function fakeLaunchctl({ pid = process.pid } = {}) {
  const loaded = new Map();
  const calls = [];
  const fn = (args) => {
    calls.push(args.join(" "));
    const [verb, arg1, arg2] = args;
    if (verb === "print") {
      const label = String(arg1).split("/").pop();
      const e = loaded.get(label);
      if (!e) {
        return { ok: false, status: 113, stdout: "", stderr: "Could not find service\n" };
      }
      return {
        ok: true,
        status: 0,
        stdout: `\tstate = running\n\tpid = ${e.pid}\n\tlabel = ${label}\n`,
        stderr: "",
      };
    }
    if (verb === "list") {
      const e = loaded.get(String(arg1));
      if (!e) return { ok: false, status: 113, stdout: "", stderr: "Could not find service\n" };
      return { ok: true, status: 0, stdout: `{\n\t"PID" = ${e.pid};\n\t"Label" = "${arg1}";\n};\n`, stderr: "" };
    }
    if (verb === "bootstrap") {
      const label = basename(String(arg2)).replace(/\.plist$/, "");
      if (loaded.has(label)) {
        // launchd's own refusal — one label, one service.
        return { ok: false, status: 17, stdout: "", stderr: "Bootstrap failed: 17: File exists\n" };
      }
      loaded.set(label, { pid, plist: arg2 });
      return { ok: true, status: 0, stdout: "", stderr: "" };
    }
    if (verb === "bootout") {
      const label = String(arg1).split("/").pop();
      if (!loaded.delete(label)) {
        return { ok: false, status: 113, stdout: "", stderr: "Could not find service\n" };
      }
      return { ok: true, status: 0, stdout: "", stderr: "" };
    }
    if (verb === "load" || verb === "unload") return { ok: true, status: 0, stdout: "", stderr: "" };
    return { ok: false, status: 1, stdout: "", stderr: `unknown verb ${verb}\n` };
  };
  fn.loaded = loaded;
  fn.calls = calls;
  return fn;
}

describe("a worker that is not running must not report that it is", () => {
  let repo;
  let home;
  let prevHome;

  before(() => {
    home = mkdtempSync(join(tmpdir(), "morning-shift-home-"));
    repo = mkdtempSync(join(tmpdir(), "morning-shift-repo-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    prevHome = process.env.HOME;
    process.env.HOME = home;
  });

  after(() => {
    process.env.HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  /* ───────────────────────── install / uninstall ───────────────────────── */

  it("CONTROL a fresh install puts a worker on shift and says what it did", async () => {
    const { installWatchAgent, uninstallWatchAgent } = await import(`../lib/watch.js?t=shift-1`);
    const lc = fakeLaunchctl();

    const r = installWatchAgent({ repo, launchctl: lc });
    try {
      assert.equal(r.ok, true, r.error);
      assert.equal(r.action, "installed");
      assert.equal(r.changed, true);
      assert.equal(r.running, true, "a fresh install must end with a live process");
      assert.equal(existsSync(r.plist), true, "the plist is really on disk");
      assert.equal(lc.loaded.size, 1, "exactly one service");

      // The plist must actually run THIS repo's watch loop, not something else.
      const plist = readFileSync(r.plist, "utf8");
      assert.match(plist, /<string>watch<\/string>/);
      assert.match(plist, new RegExp(`<string>${repo}</string>`));
      assert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
      assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
      // The founder must be able to find the log without being told twice.
      assert.match(plist, /<key>StandardOutPath<\/key>/);
      assert.ok(r.log.includes("Library/Logs/morning"), `log path is findable: ${r.log}`);
      // A worker that starts before login meets a LOCKED Keychain, so the
      // credential store has to be carried in rather than re-guessed at boot.
      const withEnv = installWatchAgent({
        repo, launchctl: lc, env: { MORNING_CREDENTIAL_STORE: "file" },
      });
      assert.match(readFileSync(withEnv.plist, "utf8"), /<key>MORNING_CREDENTIAL_STORE<\/key>\s*<string>file<\/string>/);
    } finally {
      await uninstallWatchAgent({ repo, launchctl: lc });
    }
  });

  it("a second install is a no-op — one label, one worker, and it says so", async () => {
    const { installWatchAgent, uninstallWatchAgent } = await import(`../lib/watch.js?t=shift-2`);
    const lc = fakeLaunchctl();

    const first = installWatchAgent({ repo, launchctl: lc });
    try {
      assert.equal(first.action, "installed");
      assert.equal(first.changed, true);

      const second = installWatchAgent({ repo, launchctl: lc });
      assert.equal(second.ok, true);
      assert.equal(second.action, "unchanged", "a second identical install must not re-do anything");
      assert.equal(second.changed, false, "it must SAY it changed nothing");
      assert.equal(second.label, first.label, "same repo, same label");

      // THE OBSERVABLE: still exactly one service, and nothing was torn down and
      // rebuilt behind the founder's back.
      assert.equal(lc.loaded.size, 1, "a second install must never create a second worker");
      assert.equal(
        lc.calls.filter((c) => c.startsWith("bootstrap")).length, 1,
        "the second install must not bootstrap again",
      );
      assert.equal(
        lc.calls.filter((c) => c.startsWith("bootout")).length, 0,
        "the second install must not stop the running worker",
      );
    } finally {
      await uninstallWatchAgent({ repo, launchctl: lc });
    }
  });

  it("CONTROL an install whose config really changed is reported as changed", async () => {
    // Rule 4: if "unchanged" cannot go red, it is pinning a constant.
    const { installWatchAgent, uninstallWatchAgent } = await import(`../lib/watch.js?t=shift-3`);
    const lc = fakeLaunchctl();

    const first = installWatchAgent({ repo, launchctl: lc, intervalSec: 15 });
    try {
      assert.equal(first.action, "installed");
      const changed = installWatchAgent({ repo, launchctl: lc, intervalSec: 300 });
      assert.equal(changed.changed, true, "a different poll interval is a real change");
      assert.equal(changed.action, "updated");
      assert.match(readFileSync(changed.plist, "utf8"), /<string>300<\/string>/);
      assert.equal(lc.loaded.size, 1, "an update still leaves exactly one worker");
    } finally {
      await uninstallWatchAgent({ repo, launchctl: lc });
    }
  });

  it("uninstall is clean, and uninstalling nothing is not an error", async () => {
    const { installWatchAgent, uninstallWatchAgent, watchAgentStatus } =
      await import(`../lib/watch.js?t=shift-4`);
    const lc = fakeLaunchctl();

    const installed = installWatchAgent({ repo, launchctl: lc });
    assert.equal(installed.ok, true);

    const gone = await uninstallWatchAgent({ repo, launchctl: lc });
    assert.equal(gone.ok, true);
    assert.equal(gone.action, "removed");
    assert.equal(gone.changed, true);
    assert.equal(existsSync(installed.plist), false, "the plist must be gone from disk");
    assert.equal(lc.loaded.size, 0, "the service must be gone from launchd");

    const after = watchAgentStatus({ repo, launchctl: lc });
    assert.equal(after.installed, false);
    assert.equal(after.running, false);

    // Idempotent: a second uninstall reports "absent", not failure.
    const again = await uninstallWatchAgent({ repo, launchctl: lc });
    assert.equal(again.ok, true, "uninstalling nothing must not fail");
    assert.equal(again.action, "absent");
    assert.equal(again.changed, false);
  });

  /* ───────────────── the self-report vs. what is actually true ───────────────── */

  it("doctor says NOBODY IS ON SHIFT when the pid launchd reports is gone", async () => {
    const { installWatchAgent, uninstallWatchAgent, workerChecks, watchAgentStatus } =
      await import(`../lib/watch.js?t=shift-5`);

    // launchd still knows the label; the process it names died. This is the
    // configured-vs-derived split, and the whole point of the lane.
    const lc = fakeLaunchctl({ pid: DEAD_PID });
    const r = installWatchAgent({ repo, launchctl: lc });
    try {
      assert.equal(lc.loaded.size, 1, "launchd believes the service exists");

      const s = watchAgentStatus({ repo, launchctl: lc });
      assert.equal(s.installed, true, "the plist is on disk — the INTENTION is real");
      assert.equal(s.loaded, true, "launchd reports the label");
      assert.equal(s.pid, DEAD_PID, "launchd even names a pid");
      assert.equal(s.running, false, "…and the kernel says that pid does not exist");

      // A FRESH heartbeat from a process that has died must not read as
      // liveness — measured on a real machine while proving this lane.
      mkdirSync(join(home, ".morning", "watch"), { recursive: true });
      writeFileSync(watchHeartbeatPathSafe(home, repo), `${JSON.stringify({
        pid: DEAD_PID, at: new Date().toISOString(), repo, phase: "idle",
      })}\n`);
      const beat = workerChecks(repo, { launchctl: lc, platform: "darwin" }).find((c) => c.name === "Worker heartbeat");
      assert.equal(beat.ok, false, "a heartbeat one second old, from a dead process, is not liveness");
      assert.match(beat.detail, /no longer running/);
      rmSync(watchHeartbeatPathSafe(home, repo), { force: true });

      const shift = workerChecks(repo, { launchctl: lc, platform: "darwin" }).find((c) => c.name === "Worker on shift");
      assert.equal(shift.ok, false, "installed-but-dead must NEVER be a tick");
      assert.equal(shift.state, "warn");
      assert.match(shift.detail, /NO LIVE PROCESS/);
      assert.match(shift.detail, new RegExp(String(DEAD_PID)), "it names the pid that is gone");
      assert.ok(shift.fix.includes(r.log), "and points at the log that would say why");
    } finally {
      await uninstallWatchAgent({ repo, launchctl: lc });
    }
  });

  it("doctor admits there is no worker at all rather than staying quiet", async () => {
    const { workerChecks } = await import(`../lib/watch.js?t=shift-6`);
    const lc = fakeLaunchctl();

    const checks = workerChecks(repo, { launchctl: lc, platform: "darwin" });
    const shift = checks.find((c) => c.name === "Worker on shift");
    assert.equal(shift.ok, false);
    assert.equal(shift.state, "warn");
    // The register the brief asks for: name the real exposure, not a shrug.
    assert.match(shift.detail, /only runs while a terminal window is open/);
    assert.match(shift.fix, /morning watch install/);

    // §38: "never" is a finding, not an absence of one.
    const claim = checks.find((c) => c.name === "Worker last claim");
    assert.equal(claim.state, "warn");
    assert.match(claim.detail, /no mission has ever been claimed/i);
  });

  it("doctor greens only for a live process, and only with a real cycle behind it", async () => {
    const { installWatchAgent, uninstallWatchAgent, workerChecks, watchHeartbeatPath } =
      await import(`../lib/watch.js?t=shift-7`);
    const lc = fakeLaunchctl(); // reports THIS process — genuinely alive
    installWatchAgent({ repo, launchctl: lc });
    try {
      const before = workerChecks(repo, { launchctl: lc, platform: "darwin" });
      assert.equal(before.find((c) => c.name === "Worker on shift").ok, true);

      // A live process that has never completed a cycle is not healthy: up and
      // wedged is a different failure from down, and must not read as green.
      const beat = before.find((c) => c.name === "Worker heartbeat");
      assert.equal(beat.ok, false);
      assert.match(beat.detail, /never recorded a completed cycle/);

      // Now give it a real, recent cycle — `ok`/`consecutive_errors` included,
      // exactly as `watchLoop`'s own `writeHeartbeat` always writes them.
      mkdirSync(join(home, ".morning", "watch"), { recursive: true });
      writeFileSync(watchHeartbeatPath(repo), `${JSON.stringify({
        pid: process.pid, at: new Date().toISOString(), repo, phase: "idle", cycles: 4,
        ok: true, consecutive_errors: 0,
      })}\n`);
      const after = workerChecks(repo, { launchctl: lc, platform: "darwin" });
      assert.equal(after.find((c) => c.name === "Worker heartbeat").ok, true);
      assert.match(after.find((c) => c.name === "Worker heartbeat").detail, /phase idle/);
    } finally {
      await uninstallWatchAgent({ repo, launchctl: lc });
      rmSync(watchHeartbeatPathSafe(home, repo), { force: true });
    }
  });

  it("a stale heartbeat is a warning even while the process is alive", async () => {
    const { installWatchAgent, uninstallWatchAgent, workerChecks, watchHeartbeatPath } =
      await import(`../lib/watch.js?t=shift-8`);
    const lc = fakeLaunchctl();
    installWatchAgent({ repo, launchctl: lc });
    try {
      mkdirSync(join(home, ".morning", "watch"), { recursive: true });
      writeFileSync(watchHeartbeatPath(repo), `${JSON.stringify({
        pid: process.pid,
        at: new Date(Date.now() - 45 * 60_000).toISOString(),
        repo,
        phase: "idle",
        slept_ms: 40 * 60_000,
      })}\n`);
      const beat = workerChecks(repo, { launchctl: lc, platform: "darwin" }).find((c) => c.name === "Worker heartbeat");
      assert.equal(beat.ok, false, "45 minutes without a cycle is not healthy");
      assert.equal(beat.state, "warn");
      assert.match(beat.detail, /was suspended 40m \(sleep\/wake\)/, "and it says the machine slept");
    } finally {
      await uninstallWatchAgent({ repo, launchctl: lc });
      rmSync(watchHeartbeatPathSafe(home, repo), { force: true });
    }
  });
});

/* ──────────── a machine without launchd: every question is still asked ──────────── */

describe("on a machine without launchd, doctor still asks every question it asks a Mac", () => {
  let repo;
  let home;
  let prevHome;
  /** launchctl as a Linux box experiences it: the binary is not there. */
  const noLaunchctl = () => ({ ok: false, unavailable: true, status: 1, stdout: "", stderr: "" });
  const beatAt = (mod, extra) => {
    mkdirSync(join(home, ".morning", "watch"), { recursive: true });
    writeFileSync(mod.watchHeartbeatPath(repo), `${JSON.stringify({
      at: new Date().toISOString(), repo, phase: "idle", cycles: 4, ok: true, consecutive_errors: 0, ...extra,
    })}\n`);
  };
  const launchdWords = /Library\/Logs|morning watch install|launchctl/;

  before(() => {
    home = mkdtempSync(join(tmpdir(), "morning-nolaunchd-home-"));
    repo = mkdtempSync(join(tmpdir(), "morning-nolaunchd-repo-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    prevHome = process.env.HOME;
    process.env.HOME = home;
  });

  after(() => {
    process.env.HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  it("the set of checks is the same on linux as on darwin, and it is the whole set", async () => {
    const mod = await import(`../lib/watch.js?t=nolaunchd-1`);
    // One state, two platforms: a fresh, healthy heartbeat from THIS process,
    // which a fake launchd also reports as the worker's pid.
    beatAt(mod, { pid: process.pid });
    const lc = fakeLaunchctl();
    mod.installWatchAgent({ repo, launchctl: lc });
    try {
      const names = (platform, launchctl) =>
        mod.workerChecks(repo, { launchctl, platform, agents: [] }).map((c) => c.name);
      const mac = names("darwin", lc);
      const linux = names("linux", noLaunchctl);
      // Parity alone would pass if a check vanished from BOTH platforms, so the
      // Mac list is pinned too: rule 11, a check that ceases to exist.
      assert.deepEqual(mac, ["Worker on shift", "Worker heartbeat", "Worker log size", "Worker last claim", "Worker code age"]);
      assert.deepEqual(linux, mac, "a check that exists on one platform only has ceased to exist on the other");
    } finally {
      await mod.uninstallWatchAgent({ repo, launchctl: lc });
      rmSync(mod.watchHeartbeatPath(repo), { force: true });
    }
  });

  it("a live, unsupervised worker is named by its heartbeat pid — and is still a warning, never a tick", async () => {
    const mod = await import(`../lib/watch.js?t=nolaunchd-2`);
    beatAt(mod, { pid: process.pid });
    try {
      const checks = mod.workerChecks(repo, { launchctl: noLaunchctl, platform: "linux" });
      const shift = checks.find((c) => c.name === "Worker on shift");
      assert.equal(shift.ok, false, "unsupervised is the exposure; a live pid does not make it green");
      assert.equal(shift.state, "warn");
      assert.match(shift.detail, /macOS\/launchd only \(this machine is linux\)/);
      assert.match(shift.detail, new RegExp(`IS alive right now \\(pid ${process.pid}, from its heartbeat\\)`),
        "it names the pid AND where the pid came from — a heartbeat's word, not a supervisor's");
      // Liveness came from the kernel, so a fresh healthy beat from that pid is a real pass.
      const beat = checks.find((c) => c.name === "Worker heartbeat");
      assert.equal(beat.ok, true);
      assert.equal(beat.state, "pass");
      assert.match(beat.detail, /phase idle/);
      // And this process is a real pid, so code age is asked (verdict depends on
      // the working tree — only its existence is pinned here; the parity test
      // pins it against the Mac).
      assert.ok(checks.find((c) => c.name === "Worker code age"), "code age is asked whenever there is a live pid");
      for (const c of checks) {
        assert.doesNotMatch(String(c.fix || ""), launchdWords, `${c.name}: a remedy that does not exist on linux: ${c.fix}`);
      }
    } finally {
      rmSync(mod.watchHeartbeatPath(repo), { force: true });
    }
  });

  it("a heartbeat from a dead pid is when the worker stopped, not liveness — same as on a Mac", async () => {
    const mod = await import(`../lib/watch.js?t=nolaunchd-3`);
    beatAt(mod, { pid: DEAD_PID });
    try {
      const checks = mod.workerChecks(repo, { launchctl: noLaunchctl, platform: "linux" });
      const shift = checks.find((c) => c.name === "Worker on shift");
      assert.doesNotMatch(shift.detail, /IS alive/, "a pid the kernel does not know must not be reported alive");
      const beat = checks.find((c) => c.name === "Worker heartbeat");
      assert.equal(beat.ok, false, "a heartbeat one second old, from a dead process, is not liveness");
      assert.equal(beat.state, "warn");
      assert.match(beat.detail, /no longer running/);
      assert.doesNotMatch(beat.fix, launchdWords, `the remedy must exist on this platform: ${beat.fix}`);
      assert.match(beat.fix, /supervisor/);
      assert.equal(checks.find((c) => c.name === "Worker code age"), undefined, "no live pid, nothing to compare — on either platform");
    } finally {
      rmSync(mod.watchHeartbeatPath(repo), { force: true });
    }
  });

  it("with no heartbeat at all, heartbeat and log size exist as honest skips that name the platform", async () => {
    const mod = await import(`../lib/watch.js?t=nolaunchd-4`);
    const checks = mod.workerChecks(repo, { launchctl: noLaunchctl, platform: "linux" });
    const beat = checks.find((c) => c.name === "Worker heartbeat");
    assert.equal(beat.state, "skip");
    assert.equal(beat.ok, false, "a skipped check is never ok: true");
    assert.match(beat.detail, /no worker cycle has ever been recorded/);
    const log = checks.find((c) => c.name === "Worker log size");
    assert.equal(log.state, "skip");
    assert.match(log.detail, /no launchd log on linux/);
    assert.match(log.detail, /nothing here bounds that/, "§38: unbounded is said, not implied");
    const claim = checks.find((c) => c.name === "Worker last claim");
    assert.equal(claim.state, "warn");
    assert.match(claim.detail, /no mission has ever been claimed/i);
  });

  it("CONTROL the Mac remedies survived the refactor: a dead pid on darwin still points at the launchd log and `morning watch install`", async () => {
    // Rule 4: if the linux remedies had leaked into the darwin branch, nothing
    // above would notice — the darwin fix line is pinned here.
    const mod = await import(`../lib/watch.js?t=nolaunchd-5`);
    const lc = fakeLaunchctl({ pid: DEAD_PID });
    const r = mod.installWatchAgent({ repo, launchctl: lc });
    beatAt(mod, { pid: DEAD_PID });
    try {
      const beat = mod.workerChecks(repo, { launchctl: lc, platform: "darwin" }).find((c) => c.name === "Worker heartbeat");
      assert.match(beat.detail, /no longer running/);
      assert.ok(beat.fix.includes(r.log), `the darwin remedy names the launchd log: ${beat.fix}`);
      assert.match(beat.fix, /morning watch install/);
    } finally {
      await mod.uninstallWatchAgent({ repo, launchctl: lc });
      rmSync(mod.watchHeartbeatPath(repo), { force: true });
    }
  });
});

/** The heartbeat path, recomputed independently of the module under test (cleanup only). */
function watchHeartbeatPathSafe(home, repo) {
  let real = repo;
  try { real = realpathSync(repo); } catch { /* the literal path is fine here */ }
  const key = createHash("sha256").update(real).digest("hex").slice(0, 16);
  return join(home, ".morning", "watch", `${key}.heartbeat.json`);
}

/* ──────────── the lease a dead worker leaves behind (real cloud) ──────────── */

describe("a lease outlives its worker only until the next worker starts", () => {
  let repo;
  let home;
  let prevHome;
  let cloud;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-lease-home-"));
    repo = mkdtempSync(join(tmpdir(), "morning-lease-repo-"));
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    prevHome = process.env.HOME;
    process.env.HOME = home;
    cloud = await startFakeCloud();
    const { saveCloudConfig } = await import(`../lib/cloud.js?t=lease-cfg`);
    saveCloudConfig({ workspace_id: "ws-lease", api_base: cloud.apiBase, token: cloud.token });
  });

  after(async () => {
    await cloud.close();
    process.env.HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  /** Claim a mission for real, then backdate the local record by `ageMs`. */
  async function claimThenAge(missionId, ageMs) {
    const { cloudClaim } = await import(`../lib/cloud.js?t=lease-claim-${missionId}`);
    const { persistClaimLocally } = await import(`../lib/watch.js?t=lease-claim-${missionId}`);
    const { loadCloudState, saveCloudState } = await import(`../lib/run.js?t=lease-claim-${missionId}`);
    const claimed = await cloudClaim({ missionId, repo: "lease-repo", machineId: "mac:lease", tools: ["cli://script"] });
    assert.equal(claimed.ok, true, `claim must succeed: ${claimed.error}`);
    persistClaimLocally(repo, claimed, "held by a worker that died");
    const s = loadCloudState(repo);
    saveCloudState(repo, { ...s, claimed_at: new Date(Date.now() - ageMs).toISOString() });
    return claimed;
  }

  it("a crashed worker's stale claim is released back to the queue on the next start", async () => {
    cloud.addMission({ id: "m-crashed", goal: "held by a worker that died" });
    const claimed = await claimThenAge("m-crashed", 40 * 60_000); // slept well past the 15m TTL

    // Precondition: the cloud really believes this machine holds it.
    assert.equal(cloud.mission("m-crashed").lease_holder, claimed.claim_token);

    const { reconcileStaleClaim } = await import(`../lib/watch.js?t=lease-reconcile`);
    const { loadCloudState } = await import(`../lib/run.js?t=lease-reconcile`);
    const r = await reconcileStaleClaim(repo);

    assert.equal(r.released, true, `stale claim must be released: ${r.error || r.reason}`);
    assert.equal(r.mission_id, "m-crashed");
    assert.match(r.reason, /past the 15m lease TTL/);

    // THE OBSERVABLE, on the cloud's side: the lease is gone and the mission is
    // claimable again. Before this, it stayed Working with nobody on it.
    assert.equal(cloud.mission("m-crashed").lease_holder, null, "the cloud lease must be dropped");
    assert.equal(cloud.leaseActive("m-crashed"), false);
    assert.equal(
      cloud.log.filter((c) => c.action === "release" && c.mission_id === "m-crashed").length, 1,
      "released through cloudRelease — not a second release path",
    );

    // And locally the claim is not held any more, so we cannot double-resume it.
    const s = loadCloudState(repo);
    assert.equal(s.claimed, false);
    assert.equal(s.claim_token, undefined);
  });

  it("CONTROL a claim younger than the lease TTL is kept — resume re-confirms it", async () => {
    // Rule 4 again: if reconcile released everything it touched, it would be
    // throwing away live work every time launchd restarted the worker.
    cloud.addMission({ id: "m-fresh", goal: "still ours" });
    const claimed = await claimThenAge("m-fresh", 30_000);

    const { reconcileStaleClaim } = await import(`../lib/watch.js?t=lease-fresh`);
    const { loadCloudState } = await import(`../lib/run.js?t=lease-fresh`);
    const r = await reconcileStaleClaim(repo);

    assert.equal(r.released, false, "a live lease must not be thrown away");
    assert.match(r.reason, /younger than the lease TTL/);
    assert.equal(cloud.mission("m-fresh").lease_holder, claimed.claim_token, "the cloud still has us as holder");
    assert.equal(loadCloudState(repo).claimed, true);
    assert.equal(
      cloud.log.filter((c) => c.action === "release" && c.mission_id === "m-fresh").length, 0,
      "and nothing was released",
    );
  });

  it("a claim of unknown age is released — UNKNOWN is not 'probably still ours'", async () => {
    cloud.addMission({ id: "m-unknown", goal: "no claimed_at" });
    await claimThenAge("m-unknown", 0);
    const { loadCloudState, saveCloudState } = await import(`../lib/run.js?t=lease-unknown`);
    const s = loadCloudState(repo);
    saveCloudState(repo, { ...s, claimed_at: undefined });

    const { reconcileStaleClaim } = await import(`../lib/watch.js?t=lease-unknown-2`);
    const r = await reconcileStaleClaim(repo);
    assert.equal(r.released, true, "§38: we cannot prove we hold it, so we give it back");
    assert.match(r.reason, /unknown age/);
    assert.equal(cloud.mission("m-unknown").lease_holder, null);
  });

  it("uninstalling the worker releases the lease it was holding", async () => {
    cloud.addMission({ id: "m-uninstall", goal: "held when the worker was removed" });
    const claimed = await claimThenAge("m-uninstall", 60_000); // fresh — still ours
    assert.equal(cloud.mission("m-uninstall").lease_holder, claimed.claim_token);

    const { installWatchAgent, uninstallWatchAgent } = await import(`../lib/watch.js?t=lease-uninstall`);
    const lc = fakeLaunchctl();
    installWatchAgent({ repo, launchctl: lc });

    const r = await uninstallWatchAgent({ repo, launchctl: lc });
    assert.equal(r.ok, true);
    // After bootout there is no worker left to notice the claim, so the release
    // has to happen here or never.
    assert.equal(r.released?.released, true, `uninstall must release: ${r.released?.error}`);
    assert.equal(cloud.mission("m-uninstall").lease_holder, null, "the mission goes back to the queue");
  });

  it("a worker that lost its execution tools gives the lease back instead of holding it", async () => {
    // The gap this found: watchOnce's doctor gate returned ABOVE every path that
    // could hand a lease back, so a worker whose CLI disappeared polled forever
    // while its claimed mission stayed Working with nobody on it.
    cloud.addMission({ id: "m-toolless", goal: "claimed, then the tools vanished" });
    const claimed = await claimThenAge("m-toolless", 60_000);
    assert.equal(cloud.mission("m-toolless").lease_holder, claimed.claim_token);

    const { watchOnce } = await import(`../lib/watch.js?t=lease-toolless`);
    const prevPath = process.env.PATH;
    process.env.PATH = join(repo, "no-tools-here");
    let out;
    try {
      out = await watchOnce({ repo });
    } finally {
      process.env.PATH = prevPath;
    }

    assert.equal(out.ok, false);
    assert.equal(out.phase, "doctor", `expected the tools gate: ${out.error}`);
    assert.equal(out.released, true, "refusing the work is a decision to give it back");
    assert.equal(out.mission_id, "m-toolless");
    assert.equal(cloud.mission("m-toolless").lease_holder, null, "another machine can now claim it");
  });
});
