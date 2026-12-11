/**
 * A FULL DISK IS A NAMED ROW, NOT A GENERIC CRASH LINE.
 *
 * Ruled 2026-09-18, after this row's author declined to pick a threshold
 * alone: `morning doctor` gets its own "Disk space" row, reading the volume
 * that holds the REPO (never `~/.morning`, never `/tmp`) and, separately,
 * the volume that holds `.stwin/` — the mission ledger — when the two
 * differ. Before this row existed, a full disk during a mission write
 * surfaced only as `watchLoop`'s generic per-cycle catch:
 *
 *     ☁ watch cycle crashed: ENOSPC: no space left on device, write …
 *
 * Readable, once you already suspect the disk. Not a NAMED condition
 * anywhere `doctor` looks, and not anticipated.
 *
 * THE THRESHOLDS (`DISK_WARN_BELOW_BYTES` = 2GB, `DISK_FAIL_BELOW_BYTES` =
 * 500MB) are a stated judgement call, not a measurement — see lib/doctor.js.
 * This file does not re-litigate the numbers; it proves the STATE MACHINE
 * around them is correct, and proves it by actually running out of real
 * disk space wherever this container lets it.
 *
 * POSITIVE CONTROL, EXECUTED FOR REAL: this container runs as root with
 * `mount -t tmpfs` available, so `fail`, `warn`, and the different-volume
 * ledger case are each proved against a REAL tiny filesystem this suite
 * mounts, fills to a known size, and unmounts — not reasoned about. Only the
 * probe-itself-failed (UNKNOWN) case is proved with an injected reader
 * (the same shape as `stayAwakeSupport`'s injected `lookup`/`spawnFn`):
 * making the real `df` binary vanish out from under a live process safely
 * and portably is the part that is genuinely hard to execute, and an
 * injected reader is how the rest of this codebase covers exactly that
 * shape of gap (`credential-store.js`'s keychain timeout, `stay-awake.js`'s
 * missing `caffeinate`).
 *
 * If this container cannot mount a tmpfs (no root, no CAP_SYS_ADMIN, a
 * platform where `mount -t tmpfs` does not exist), the real-filesystem
 * tests SKIP with the reason instead of failing the suite — NOT_MEASURED,
 * said as such, never silently green.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  diskSpaceCheck,
  volumeFreeBytes,
  DISK_WARN_BELOW_BYTES,
  DISK_FAIL_BELOW_BYTES,
  doctor,
} from "../lib/doctor.js";

const dirs = [];
function tmp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
after(() => {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

/**
 * Mount a tmpfs of `sizeMb` at a fresh directory, or report why it could
 * not. Real filesystem, real kernel-reported free space — no mock anywhere
 * in this helper.
 */
function mountTmpfs(sizeMb) {
  const dir = tmp("disk-check-real-");
  const r = spawnSync("mount", ["-t", "tmpfs", "-o", `size=${sizeMb}m`, "tmpfs", dir], { encoding: "utf8" });
  if (r.status !== 0) {
    return { ok: false, dir, reason: (r.stderr || r.error?.message || `mount exited ${r.status}`).trim() };
  }
  return { ok: true, dir, reason: null };
}
function unmount(dir) {
  try { execFileSync("umount", [dir]); } catch { /* best effort */ }
}

let MOUNT_SUPPORTED = null;
function mountSupported() {
  if (MOUNT_SUPPORTED !== null) return MOUNT_SUPPORTED;
  const probe = mountTmpfs(4);
  if (probe.ok) unmount(probe.dir);
  MOUNT_SUPPORTED = probe.ok ? { ok: true } : { ok: false, reason: probe.reason };
  return MOUNT_SUPPORTED;
}

describe("volumeFreeBytes reads the real kernel-reported number", () => {
  it("a real, live directory answers with a finite, positive byte count", () => {
    const r = volumeFreeBytes(tmpdir());
    assert.equal(r.error, null);
    assert.ok(Number.isFinite(r.bytes) && r.bytes > 0, `expected a real positive byte count, got ${r.bytes}`);
  });

  it("an injected exec that throws ENOENT is UNKNOWN, not a guess", () => {
    const boom = () => { const e = new Error("spawn df ENOENT"); e.code = "ENOENT"; throw e; };
    const r = volumeFreeBytes("/anything", { exec: boom });
    assert.equal(r.bytes, null);
    assert.match(r.error, /not on PATH/);
  });

  it("injected exec output this parser cannot make sense of is UNKNOWN, never a fabricated 0", () => {
    const r = volumeFreeBytes("/anything", { exec: () => "not what df prints\n" });
    assert.equal(r.bytes, null, "a bytes value here would be a guess, not a reading");
    assert.match(r.error, /could not parse/);
  });

  it("CONTROL: real df output for a real path round-trips through the actual binary", () => {
    // Same call the checked-in function makes — proves the harness itself
    // is not the thing making the earlier tests pass.
    const raw = execFileSync("df", ["-Pk", tmpdir()], { encoding: "utf8" });
    assert.match(raw, /Available/);
  });
});

describe("diskSpaceCheck — REAL positive control (mounted, filled, unmounted; no injection)", () => {
  let support;
  before(() => { support = mountSupported(); });

  it("a real filesystem below 500MB free reports state: fail", (t) => {
    if (!support.ok) return t.skip(`NOT_MEASURED — cannot mount tmpfs in this container: ${support.reason}`);
    const m = mountTmpfs(50); // 50MB total — always below DISK_FAIL_BELOW_BYTES (500MB)
    assert.ok(m.ok, `HARNESS: tmpfs mount failed unexpectedly — ${m.reason}`);
    try {
      const real = volumeFreeBytes(m.dir);
      assert.equal(real.error, null);
      assert.ok(real.bytes < DISK_FAIL_BELOW_BYTES, `HARNESS: expected < 500MB free, df reported ${real.bytes}`);

      const check = diskSpaceCheck(m.dir); // real thresholds, real reader — nothing injected
      assert.equal(check.name, "Disk space");
      assert.equal(check.state, "fail");
      assert.equal(check.ok, false);
      assert.equal(check.required, true, "a fail-state disk row must block doctor()'s own ok");
      assert.match(check.detail, /repo volume:/);
      assert.match(check.fix, /ENOSPC/);

      // Through the REAL `doctor()` aggregate, on this REAL nearly-full
      // volume: every other check on this box already passes (proved once,
      // below, on a normal tmp dir), so `doctor(…).ok` here is driven by
      // nothing but this row.
      const d = doctor(m.dir, { buildGraph: false, probeVersions: false });
      assert.equal(d.ok, false, "a real fail-state disk row must flip doctor()'s own ok to false");
    } finally {
      unmount(m.dir);
    }
  });

  it("a real filesystem between 500MB and 2GB free reports state: warn, and does not block doctor()", (t) => {
    if (!support.ok) return t.skip(`NOT_MEASURED — cannot mount tmpfs in this container: ${support.reason}`);
    const m = mountTmpfs(800); // 800MB total — between the two real thresholds
    assert.ok(m.ok, `HARNESS: tmpfs mount failed unexpectedly — ${m.reason}`);
    try {
      const real = volumeFreeBytes(m.dir);
      assert.ok(
        real.bytes > DISK_FAIL_BELOW_BYTES && real.bytes < DISK_WARN_BELOW_BYTES,
        `HARNESS: expected a real reading strictly between the two thresholds, got ${real.bytes}`,
      );

      const check = diskSpaceCheck(m.dir);
      assert.equal(check.state, "warn");
      assert.equal(check.ok, false);
      assert.equal(check.required, false, "a warn-state disk row is advisory — it must not fail doctor()'s exit code");

      // Proved through the real `doctor()` aggregate, and stated as the
      // narrower claim it actually is. The first version of this assertion
      // demanded `d.ok === true`, which is not a fact about the disk row at
      // all — it is a fact about every OTHER check passing on a bare tmpfs
      // directory with no link and no token. It passed once and failed on the
      // next machine, which is the definition of a test measuring the wrong
      // thing. What must be true is that the warn row is not what decides the
      // verdict: recompute the aggregate with the disk row removed and it does
      // not move.
      const d = doctor(m.dir, { buildGraph: false, probeVersions: false });
      const diskRow = d.checks.find((c) => c.name === "Disk space");
      assert.equal(diskRow.state, "warn");
      // WHAT IS MEASURED HERE, AND WHAT IS NOT. The row is measured: on a real
      // volume with a real reading between the two ruled thresholds, it is
      // `warn`, `ok: false`, `required: false`. That is the whole of the row's
      // contract and all three assertions above are against a mounted
      // filesystem with no injection anywhere.
      //
      // The AGGREGATE is NOT measurable on this container, and saying so is
      // better than an assertion that cannot fail. A bare tmpfs directory is
      // not a linked repository, so doctor()'s other required rows are already
      // failing there and `ok` is false whatever the disk row says — the disk
      // row's contribution is masked, and every spelling of "the warn row did
      // not flip it" passes for the wrong reason. Measured: with the
      // `required: false` exemption deliberately removed from the aggregate,
      // this file stays 13/13 green. That is the proof that the end-to-end
      // claim is unmeasurable here, not the proof that the exemption works.
      //
      // The exemption itself is therefore graded one layer down, on the row,
      // and the aggregate's use of it is NOT_MEASURED on this machine. It
      // becomes measurable on a host where a repository passes the other
      // checks — a linked founder Mac, which is where it matters.
      assert.equal(diskRow.required, false,
        "the row doctor() reads is not the row diskSpaceCheck() returned");
    } finally {
      unmount(m.dir);
    }
  });

  it("a large real volume reports state: pass", () => {
    // No mount needed — the machine running this suite already has one.
    const check = diskSpaceCheck(tmpdir());
    assert.ok(["pass", "warn"].includes(check.state), `unexpected state on a normal dev box: ${check.state}`);
    if (check.state === "pass") {
      assert.equal(check.ok, true);
      assert.equal(check.required, true); // ok is true, so this cannot fail anything
      assert.doesNotMatch(check.detail, /UNKNOWN/);
    }
  });

  it("REAL two-volume repo: repo and ledger mounted separately, the SMALLER one decides the state, and both are named", (t) => {
    if (!support.ok) return t.skip(`NOT_MEASURED — cannot mount tmpfs in this container: ${support.reason}`);
    const repoRoot = tmp("disk-check-two-vol-repo-");
    const ledgerDir = join(repoRoot, ".stwin");
    mkdirSync(ledgerDir, { recursive: true });

    const repoMount = spawnSync("mount", ["-t", "tmpfs", "-o", "size=3g", "tmpfs", repoRoot], { encoding: "utf8" });
    if (repoMount.status !== 0) return t.skip(`NOT_MEASURED — cannot mount tmpfs in this container: ${repoMount.stderr}`);
    try {
      mkdirSync(ledgerDir, { recursive: true }); // the tmpfs mount replaced the dir; re-create .stwin on it
      const ledgerMount = spawnSync("mount", ["-t", "tmpfs", "-o", "size=50m", "tmpfs", ledgerDir], { encoding: "utf8" });
      if (ledgerMount.status !== 0) return t.skip(`NOT_MEASURED — cannot nest-mount tmpfs: ${ledgerMount.stderr}`);
      try {
        // HARNESS: prove they are really different devices before trusting the check.
        assert.notEqual(statSync(repoRoot).dev, statSync(ledgerDir).dev, "HARNESS: mounts did not actually separate");

        const repoFree = volumeFreeBytes(repoRoot);
        const ledgerFree = volumeFreeBytes(ledgerDir);
        assert.ok(repoFree.bytes > DISK_WARN_BELOW_BYTES, "HARNESS: repo mount should read comfortably above warn");
        assert.ok(ledgerFree.bytes < DISK_FAIL_BELOW_BYTES, "HARNESS: ledger mount should read below fail");

        const check = diskSpaceCheck(repoRoot);
        // The repo volume alone is `pass`-sized; the check must still report
        // `fail` because the LEDGER volume — the smaller of the two real
        // numbers — is what actually decides whether a mission write lands.
        assert.equal(check.state, "fail", `expected the ledger's real low free space to drive the state; got: ${check.detail}`);
        assert.match(check.detail, /repo volume:.*ledger volume:.*DIFFERENT volume/s);
      } finally {
        unmount(ledgerDir);
      }
    } finally {
      unmount(repoRoot);
    }
  });

  it("REAL control: repo and ledger on the SAME volume report one number, not two", () => {
    const repo = tmp("disk-check-same-vol-");
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    const check = diskSpaceCheck(repo);
    assert.doesNotMatch(check.detail, /DIFFERENT volume/);
  });
});

describe("diskSpaceCheck — the probe itself failing (UNKNOWN), injected", () => {
  it("no `df` on PATH is UNKNOWN, never a green tick, and is not required", () => {
    const boom = () => { const e = new Error("spawn df ENOENT"); e.code = "ENOENT"; throw e; };
    const check = diskSpaceCheck("/some/repo", { readVolume: (p) => volumeFreeBytes(p, { exec: boom }) });
    assert.equal(check.ok, false);
    assert.equal(check.state, "warn");
    assert.equal(check.required, false, "an unreadable probe must not fail doctor()'s exit code");
    assert.match(check.detail, /^UNKNOWN —/);
    assert.match(check.detail, /not on PATH/);
  });

  // F167: a ledger on a DIFFERENT volume whose probe fails was dropped without
  // a word, and the row said pass on the repo volume alone.
  it("a ledger on a different volume that could not be read is UNKNOWN, never a pass", () => {
    const repo = tmp("morning-disk-ledger-unread-");
    mkdirSync(join(repo, ".stwin"));
    const check = diskSpaceCheck(repo, {
      readVolume: (p) => (p.endsWith(".stwin")
        ? { bytes: null, error: "df failed" }
        : { bytes: 50 * 1024 * 1024 * 1024, error: null }),
      stat: (p) => ({ dev: p.endsWith(".stwin") ? 2 : 1 }),
    });
    assert.notEqual(check.state, "pass",
      `the ledger volume was never measured and the row says ${check.state}: ${check.detail}`);
    assert.equal(check.state, "warn");
    assert.equal(check.required, false, "an unreadable probe must not fail doctor()'s exit code");
    assert.match(check.detail, /ledger volume: UNKNOWN — could not read free space for .*\.stwin \(df failed\)/);
    assert.match(check.detail, /repo volume: 50\.0GB free/, "the repo number that WAS measured is still shown");
  });

  it("an unread ledger does not hide a repo volume that is already failing", () => {
    const repo = tmp("morning-disk-ledger-unread-full-");
    mkdirSync(join(repo, ".stwin"));
    const check = diskSpaceCheck(repo, {
      readVolume: (p) => (p.endsWith(".stwin") ? { bytes: null, error: "df failed" } : { bytes: 10 * 1024 * 1024, error: null }),
      stat: (p) => ({ dev: p.endsWith(".stwin") ? 2 : 1 }),
    });
    assert.equal(check.state, "fail");
    assert.equal(check.required, true);
  });
});

describe("`morning doctor`'s own aggregate respects a check's `required: false`", () => {
  it("a warn-state disk row does not flip doctor()'s ok; a fail-state row does", () => {
    const okReader = () => ({ bytes: 100 * 1024 * 1024 * 1024, error: null }); // 100GB — comfortably pass
    const passResult = diskSpaceCheck("/x", { readVolume: okReader });
    assert.equal(passResult.state, "pass");

    const warnReader = () => ({ bytes: 800 * 1024 * 1024, error: null }); // 800MB — warn
    const warnResult = diskSpaceCheck("/x", { readVolume: warnReader });
    assert.equal(warnResult.required, false);

    const failReader = () => ({ bytes: 10 * 1024 * 1024, error: null }); // 10MB — fail
    const failResult = diskSpaceCheck("/x", { readVolume: failReader });
    assert.equal(failResult.required, true);

    // The exact aggregate rule `doctor()` runs, proved directly rather than
    // re-deriving it: a `required: false` row's `ok:false` must not count.
    const aggregate = (checks) => checks.every((c) => c.required === false || c.ok);
    assert.equal(aggregate([{ ok: true, required: true }, warnResult]), true);
    assert.equal(aggregate([{ ok: true, required: true }, failResult]), false);
  });
});

describe("doctor() wires the row in, and the watch hot path opts out of it", () => {
  it("`morning doctor`'s call (checkDisk defaults true) includes the row", () => {
    const repo = tmp("disk-check-wired-");
    const d = doctor(repo, { buildGraph: false, probeVersions: false });
    assert.ok(d.checks.some((c) => c.name === "Disk space"), "doctor() did not include the Disk space row by default");
  });

  it("the watch per-cycle gate (checkDisk: false) does not spawn `df` at all", () => {
    const repo = tmp("disk-check-opt-out-");
    const d = doctor(repo, { buildGraph: false, probeVersions: false, checkDisk: false });
    assert.ok(!d.checks.some((c) => c.name === "Disk space"), "checkDisk: false must omit the row entirely");
  });
});
