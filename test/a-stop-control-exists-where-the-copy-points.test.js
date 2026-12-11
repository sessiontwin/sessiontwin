/**
 * A STOP CONTROL EXISTS WHERE THE COPY POINTS.
 *
 * `cancel_objective`'s answer has told the founder, since the Objectives
 * surface shipped, that missions already delegated "keep running under the
 * Runtime — stop those from Mission Control". Measured on HEAD 4835e35
 * (2026-09-17): Mission Control had no stop control of any kind, and the
 * plane served no `cancel_mission` — the sentence pointed at a door that was
 * not there. This file holds the UI half of the fix (the plane half is
 * `supabase/test/a-founder-can-stop-a-mission-without-a-service-role-write
 * .test.mjs`) to three things:
 *
 *   · the client sends `cancel_mission` with the mission id, by that name,
 *     and never a reason the user did not type;
 *   · the control is REACHABLE — the shell wires a handler into
 *     MissionDetailView, and the view renders it only for a mission the
 *     plane will accept a stop for (running / verifying), guarded by a
 *     confirmation that says what the plane does NOT do;
 *   · the toast is the plane's own `note`, not a reworded promise.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { cancelMission } from "../src/lib/os-api.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const MISSION_DETAIL_VIEW = join(SRC, "components/os/views/MissionDetailView.jsx");
const SHELL = join(SRC, "pages/OS.runtime.jsx");
const read = (p) => readFileSync(p, "utf8");

/** A client that records what the founder's action actually sent. */
function recordingClient(reply = { ok: true }) {
  const calls = [];
  return {
    calls,
    client: {
      functions: {
        invoke: async (name, data) => {
          calls.push({ name, data });
          return { data: reply };
        },
      },
    },
  };
}

describe("the client sends the action the plane serves", () => {
  it("cancelMission reaches workspace/cancel_mission with the mission id", async () => {
    const { client, calls } = recordingClient();
    await cancelMission(client, "ws-1", "m-9");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, "workspace");
    assert.equal(calls[0].data.action, "cancel_mission");
    assert.equal(calls[0].data.workspace_id, "ws-1");
    assert.equal(calls[0].data.mission_id, "m-9");
    assert.ok(!("reason" in calls[0].data), "a reason the user did not type must not be sent as an empty string");
  });

  it("a typed reason travels", async () => {
    const { client, calls } = recordingClient();
    await cancelMission(client, "ws-1", "m-9", "  wrong repo ");
    assert.equal(calls[0].data.reason, "wrong repo");
  });
});

describe("the control is reachable and honest", () => {
  const view = read(MISSION_DETAIL_VIEW);
  const shell = read(SHELL);

  it("MissionDetailView renders Stop only for a mission the plane will accept a stop for", () => {
    assert.match(view, /onCancel,\s*\n\s*cancelling,/, "the view must take the handler and its busy flag");
    assert.match(view, /const stoppable = \["running", "verifying"\]\.includes\(String\(status \|\| ""\)\)/);
    assert.match(view, /\{stoppable && onCancel && \(/);
    assert.match(view, /Stop this mission/);
    assert.match(view, /onClick=\{\(\) => \{ if \(confirmStop\(\)\) onCancel\(missionId\); \}\}/);
  });

  it("the confirmation says what the plane does not do — no session killed, no verdict, and the word it writes", () => {
    const confirm = view.slice(view.indexOf("const confirmStop"), view.indexOf("const confirmStop") + 1200);
    assert.match(confirm, /window\.confirm\(/);
    assert.match(confirm, /NOT stopped from here/);
    assert.match(confirm, /No verdict is written/);
    assert.match(confirm, /status word for it is \\"failed\\"/, "the user is told the plane's status word before the user presses");
    // "releases its machine lease" in founder words: this Mac lets go of it.
    assert.match(confirm, /This machine lets go of it/);
    assert.doesNotMatch(confirm, /machine lease/, "the engineering word is back in the confirmation");
  });

  it("the shell wires cancelMission into MissionDetailView and shows the plane's own note", () => {
    assert.match(shell, /import \{[\s\S]*?cancelMission,[\s\S]*?\} from "\.\.\/lib\/os-api\.js"/);
    assert.match(shell, /const handleCancelMission = useCallback\(async \(missionId\) => \{/);
    assert.match(shell, /await cancelMission\(client, workspaceId, missionId\)/);
    assert.match(shell, /setToast\(res\?\.note \|\|/, "the toast is the plane's sentence, not a reworded promise");
    const detail = shell.slice(shell.indexOf("<MissionDetailView"), shell.indexOf("<MissionDetailView") + 700);
    assert.match(detail, /onCancel=\{handleCancelMission\}/);
    assert.match(detail, /cancelling=\{missionStopBusy\}/);
  });

  it("the toast fallback promises nothing the plane did not say", () => {
    const at = shell.indexOf("await cancelMission(client, workspaceId, missionId)");
    const window = shell.slice(at, at + 400);
    assert.doesNotMatch(window, /killed|terminated the session|stopped the session/i);
  });
});
