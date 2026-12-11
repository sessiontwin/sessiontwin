/**
 * ONE HIRE QUEUES ITS FIRST WORK ONCE.
 *
 * `hire_agent` enqueues the first work itself when a goal is present and the
 * Mac is online, and answers `first_work: { mission_id }`. The SPA only knew
 * the Base44 plane's `machine_queued` signal, which the Supabase handler never
 * sends — so on every /os or /formation hire with the Mac online it fell into
 * its own fork and called `start_machine_mission` again, with no dedupe key:
 * two running missions for one employee, two runs reserved (2 of the free
 * plan's 3). Measured 2026-09-29 through the real handler.
 *
 * Now the SPA's decision (`resolveHireFirstWork`, src/lib/brain-judgment.js)
 * reads the server's `first_work`, and the start it sends when it does enqueue
 * carries the hire's own dedupe key (`hire:<agent id>:first`, the key
 * `hire_agent` writes), so a start that races the server lands on the same row.
 *
 * The sequence is EXECUTED through the real handler with the SPA's real
 * decision code (test/harness/supabase-plane/hire-first-work-probe.mjs). The
 * last block checks the two JSX call sites hand the answer to that code —
 * the only part a Node test cannot execute.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const PROBE = join(REPO, "test", "harness", "supabase-plane", "hire-first-work-probe.mjs");

let spa;
let probe = null;
let denoAvailable = true;
before(async () => {
  spa = await import(pathToFileURL(join(REPO, "src/lib/brain-judgment.js")).href);
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"],
    });
    probe = JSON.parse(out.trim().split("\n").pop());
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
    else throw err; // a throw inside the probe is a HARNESS defect, not a measurement
  }
});

const ONLINE = { workspace: { cli_linked: true, worker_online: true } };

describe("resolveHireFirstWork reads what the server already did", () => {
  it("a first_work the server queued is not queued again", () => {
    const out = spa.resolveHireFirstWork({
      executorUri: "cli://claude-code",
      connectionHealth: ONLINE,
      serverFirstWork: { mission_id: "m-1", goal: "Own Engineering mission" },
    });
    assert.equal(out.action, "queued");
    assert.equal(out.reason, "server_queued");
  });

  it("no first_work from the server leaves the old fork exactly as it was", () => {
    for (const serverFirstWork of [undefined, null, {}, { mission_id: "" }]) {
      assert.deepEqual(
        spa.resolveHireFirstWork({ executorUri: "cli://claude-code", connectionHealth: ONLINE, serverFirstWork }),
        { action: "enqueue", reason: "worker_online" },
      );
    }
  });

  it("the start the SPA sends carries the hire's own dedupe key", () => {
    const args = spa.hireFirstWorkStart({
      agentId: "a-1", goal: "Own Engineering mission", repo: "", executorUri: "cli://claude-code",
    });
    assert.deepEqual(args, {
      agent_id: "a-1", goal: "Own Engineering mission", repo: null,
      executor: "cli://claude-code", dedupe_key: "hire:a-1:first",
    });
    assert.equal(spa.hireFirstWorkStart({ agentId: "a-2", goal: "g", executorUri: "cloud://x" }).executor, undefined);
  });
});

describe("through the real hire_agent and start_machine_mission", () => {
  it("the /os Hire panel with the Mac online: one mission, one run", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.spa_sequence;
    assert.equal(r.hire_status, 200);
    assert.equal(r.server_first_work, true, "hire_agent itself queued the first work");
    assert.equal(r.after_hire.missions_for_agent, 1);
    assert.equal(r.second_status, null, "the SPA called start_machine_mission after the server had queued");
    assert.equal(r.missions_for_agent, 1, "one hire made more than one mission");
    assert.equal(r.runs_used, 1, "one hire reserved more than one run");
  });

  it("/formation activate with the Mac online: one mission, one run", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.formation;
    assert.equal(r.server_first_work, true);
    assert.equal(r.second_status, null);
    assert.equal(r.missions_for_agent, 1);
    assert.equal(r.runs_used, 1);
  });

  it("a start that reaches the plane anyway lands on the hire's mission and hands its run back", (t) => {
    if (!denoAvailable) return t.skip("NOT_MEASURED — deno is not installed");
    const r = probe.backstop;
    assert.equal(r.server_first_work, true);
    assert.equal(r.start_status, 200);
    assert.equal(r.start_idempotent, true, "the SPA's start did not use the key hire_agent wrote");
    assert.equal(r.same_mission, true);
    assert.equal(r.missions_for_agent, 1);
    assert.equal(r.runs_used, 1);
  });
});

describe("the two SPA call sites hand the server's answer to that decision", () => {
  const block = (file, from, to) => {
    const src = blankComments(readFileSync(join(REPO, file), "utf8"));
    const at = src.indexOf(from);
    assert.ok(at >= 0, `${from} not found in ${file}`);
    const end = src.indexOf(to, at + from.length);
    return src.slice(at, end > at ? end : undefined);
  };

  it("OS.runtime.jsx handleHire", () => {
    const b = block("src/pages/OS.runtime.jsx", "const handleHire = useCallback", "useCallback(");
    assert.match(b, /serverFirstWork:\s*res\.first_work/);
    assert.match(b, /startMachineMission\(client, workspaceId, hireFirstWorkStart\(/);
  });

  it("Formation.jsx runActivate", () => {
    const b = block("src/pages/Formation.jsx", "async function runActivate", "async function submitDirection");
    assert.match(b, /serverFirstWork:\s*res\?\.first_work/);
    assert.match(b, /startMachineMission\(client, workspaceId, hireFirstWorkStart\(/);
  });
});
