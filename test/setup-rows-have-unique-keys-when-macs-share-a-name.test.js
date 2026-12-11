/**
 * TWO MACS WITH ONE NAME MUST STILL BE TWO ROWS.
 *
 * `public.environments` is unique per `(workspace_id, machine_fingerprint)`
 * (supabase/migrations/20260812190000_control_plane.sql), not per `label`.
 * The label is the hostname, so several fingerprints on one physical Mac —
 * a re-install, a second worker user — share one label, e.g.
 * "Founders-MacBook-Air.local". The Setup screen keyed its rows `key={r.name}`
 * where `name = e.label || "This Mac"`, and the live browser logged
 * "Encountered two children with the same key" about thirty times: React may
 * drop or mis-assign such rows, so one Mac's Paused could render under
 * another's Operational.
 *
 * The fix gives every row a separate stable `key` (environment id, then
 * machine_fingerprint, then name) and leaves the visible `name` alone.
 *
 * Mutation: key the rows by name again (either in `workerRowsFor` or in
 * `ConnRows`) → this file goes red.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { executionWorkerStatus } from "../src/lib/company-mac-state.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(ROOT, "src/components/os/views/ConnectionsView.jsx");
const src = readFileSync(VIEW, "utf8");

function loadWorkerRowsFor() {
  const start = src.indexOf("export function workerRowsFor");
  const end = src.indexOf("function statusPill");
  assert.ok(start >= 0 && end > start, "workerRowsFor missing from ConnectionsView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  return new Function(`${slice}\nreturn workerRowsFor;`)();
}

const rowKey = (r) => (r.key !== undefined ? r.key : r.name);

const SAME_LABEL = "Founders-MacBook-Air.local";
const now = new Date().toISOString();

describe("Setup rows — one row per environment, even when labels collide", () => {
  /* Loaded in before(), never in the describe() body: on Node 22 a throw in a
   * describe body prints "not ok" yet counts "# fail 0" and exits 0, so a
   * renamed or missing workerRowsFor would turn this suite silent instead of
   * red. A throw in before() fails every test below and exits non-zero. */
  let workerRowsFor;
  before(() => { workerRowsFor = loadWorkerRowsFor(); });
  const w = { worker_online: false, cli_linked: true };

  it("two environments with the same label get two distinct keys", () => {
    const rows = workerRowsFor(w, [
      { id: "env-a", machine_fingerprint: "fp-a", label: SAME_LABEL, last_seen_at: now },
      { id: "env-b", machine_fingerprint: "fp-b", label: SAME_LABEL, last_seen_at: now },
    ], () => {}, executionWorkerStatus);
    assert.equal(rows.length, 2);
    const keys = rows.map(rowKey);
    assert.equal(new Set(keys).size, 2, `duplicate React keys: ${JSON.stringify(keys)}`);
  });

  it("the visible name is still the label — the key is a separate field", () => {
    const rows = workerRowsFor(w, [
      { id: "env-a", machine_fingerprint: "fp-a", label: SAME_LABEL },
      { id: "env-b", machine_fingerprint: "fp-b", label: SAME_LABEL },
    ], () => {}, executionWorkerStatus);
    assert.deepEqual(rows.map((r) => r.name), [SAME_LABEL, SAME_LABEL]);
  });

  it("falls back to machine_fingerprint when the id is absent", () => {
    const rows = workerRowsFor(w, [
      { machine_fingerprint: "fp-a", label: SAME_LABEL },
      { machine_fingerprint: "fp-b", label: SAME_LABEL },
    ], () => {}, executionWorkerStatus);
    const keys = rows.map(rowKey);
    assert.equal(new Set(keys).size, 2, `duplicate React keys: ${JSON.stringify(keys)}`);
  });

  it("unlabelled environments with neither id nor fingerprint are still distinct rows", () => {
    const rows = workerRowsFor(w, [{}, {}], () => {}, executionWorkerStatus);
    assert.deepEqual(rows.map((r) => r.name), ["This machine", "This machine"]);
    const keys = rows.map(rowKey);
    assert.equal(new Set(keys).size, 2, `duplicate React keys: ${JSON.stringify(keys)}`);
  });

  it("the key is stable across renders (same input, same keys)", () => {
    const envs = [
      { id: "env-a", machine_fingerprint: "fp-a", label: SAME_LABEL },
      { id: "env-b", machine_fingerprint: "fp-b", label: SAME_LABEL },
    ];
    const one = workerRowsFor(w, envs, () => {}, executionWorkerStatus).map(rowKey);
    const two = workerRowsFor(w, envs, () => {}, executionWorkerStatus).map(rowKey);
    assert.deepEqual(one, two);
  });

  it("ConnRows renders the row key, not the visible name", () => {
    const at = src.indexOf("function ConnRows");
    assert.ok(at >= 0, "ConnRows missing");
    const body = src.slice(at, src.indexOf("\n}", at));
    assert.doesNotMatch(body, /key=\{r\.name\}/, "ConnRows still keys rows by their visible name");
    assert.match(body, /key=\{r\.key/, "ConnRows must key rows by r.key");
  });
});
