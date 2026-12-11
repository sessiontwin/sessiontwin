/**
 * 2026-09-28 · Setup listed every environment that ever reported — about 25
 * rows, fixtures "nulldiag", "diag", "harness-probe", "seed" among them — each
 * with "Reconnect". Machines seen in the last 14 days stay in view; older ones
 * fold under "N older machines (not seen for 14+ days)", which still lists
 * them. The current Mac is never folded.
 *
 * `workerRowsFor` is loaded the way the sibling setup-rows suite loads it (the
 * JSX file cannot be imported under node --test), and in before(), so a
 * missing function is red rather than a silent "# fail 0".
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { executionWorkerStatus } from "../src/lib/company-mac-state.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(ROOT, "src/components/os/views/ConnectionsView.jsx");

function load() {
  const src = readFileSync(VIEW, "utf8");
  const start = src.indexOf("export function workerRowsFor");
  const end = src.indexOf("function statusPill");
  assert.ok(start >= 0 && end > start, "workerRowsFor missing from ConnectionsView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  return {
    src,
    ...new Function(`${slice}
return {
  workerRowsFor,
  olderMachinesSummary: typeof olderMachinesSummary === "function" ? olderMachinesSummary : null,
};`)(),
  };
}

const NOW = Date.parse("2026-09-28T12:00:00Z");
const daysAgo = (d) => new Date(NOW - d * 24 * 60 * 60 * 1000).toISOString();
const w = { cli_linked: true, worker_online: false };

describe("Setup folds machines not seen for 14+ days, and never the current Mac", () => {
  let mod;
  before(() => { mod = load(); });

  it("fixtures from months ago are marked older; a Mac seen this week is not", () => {
    const envs = [
      { id: "mine", label: "MacBook-Air", last_seen_at: daysAgo(2) },
      { id: "nulldiag", label: "nulldiag", last_seen_at: daysAgo(40) },
      { id: "diag", label: "diag", last_seen_at: daysAgo(15) },
      { id: "probe", label: "harness-probe", last_seen_at: daysAgo(90) },
      { id: "seed", label: "seed" },
    ];
    const rows = mod.workerRowsFor(w, envs, () => {}, executionWorkerStatus, NOW);
    assert.equal(rows.length, 5, "no row is dropped — older ones are listed on demand");
    const older = rows.filter((r) => r.older).map((r) => r.name).sort();
    assert.deepEqual(older, ["diag", "harness-probe", "nulldiag", "seed"]);
    assert.deepEqual(rows.filter((r) => !r.older).map((r) => r.name), ["MacBook-Air"]);
  });

  it("a Mac reporting right now is never folded, whatever else is true", () => {
    const envs = [{ id: "live", label: "Live Mac", last_seen_at: new Date(NOW - 30 * 1000).toISOString() }];
    const rows = mod.workerRowsFor(w, envs, () => {}, () => ({ statusLabel: "Operational", connected: true }), NOW);
    assert.equal(rows[0].older, false);
  });

  it("when every machine is old, the most recently seen one stays in view", () => {
    const envs = [
      { id: "a", label: "old-a", last_seen_at: daysAgo(60) },
      { id: "b", label: "old-b", last_seen_at: daysAgo(20) },
      { id: "c", label: "never" },
    ];
    const rows = mod.workerRowsFor(w, envs, () => {}, executionWorkerStatus, NOW);
    assert.deepEqual(rows.filter((r) => !r.older).map((r) => r.name), ["old-b"]);
  });

  it("the single This Mac row is never folded", () => {
    const rows = mod.workerRowsFor(w, [], () => {}, executionWorkerStatus, NOW);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].older, false);
  });

  it("the view renders older rows behind a disclosure that names the count", () => {
    assert.ok(mod.olderMachinesSummary, "olderMachinesSummary must exist");
    assert.equal(mod.olderMachinesSummary(24), "24 older machines (not seen for 14+ days)");
    assert.equal(mod.olderMachinesSummary(1), "1 older machine (not seen for 14+ days)");
    assert.match(mod.src, /<details[^>]*data-older-machines/);
    assert.match(mod.src, /<ConnRows rows=\{recentWorkerRows\} \/>/);
    assert.match(mod.src, /<ConnRows rows=\{olderWorkerRows\} \/>/);
  });
});
