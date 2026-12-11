import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isConnectionSetupIncomplete,
  connectionProgress,
  isConnectionFullyComplete,
} from "../src/lib/connection-checklist-logic.js";

test("isConnectionSetupIncomplete until CLI linked AND worker online", () => {
  assert.equal(isConnectionSetupIncomplete({ workspace: { cli_linked: false } }), true);
  assert.equal(isConnectionSetupIncomplete({
    workspace: { cli_linked: true, worker_online: false },
  }), true);
  assert.equal(isConnectionSetupIncomplete({
    workspace: { cli_linked: true, worker_online: true },
  }), false);
  assert.equal(isConnectionSetupIncomplete(null), true);
});

test("connectionProgress counts watch step when CLI linked", () => {
  const linkedOffline = connectionProgress({
    workspace: {
      cli_linked: true,
      worker_online: false,
      github_connected: false,
      gmail_connected: false,
      repos_registered: 0,
    },
  });
  assert.equal(linkedOffline.done, 1); // cli only
  assert.equal(linkedOffline.total, 5); // cli + watch + github + gmail + machine_tools

  const onShift = connectionProgress({
    workspace: {
      cli_linked: true,
      worker_online: true,
      github_connected: false,
      gmail_connected: false,
      repos_registered: 0,
    },
  });
  assert.equal(onShift.done, 2);
  assert.equal(onShift.total, 5);
});

test("isConnectionFullyComplete requires worker online", () => {
  assert.equal(isConnectionFullyComplete({
    workspace: {
      cli_linked: true,
      worker_online: true,
      github_connected: true,
      gmail_connected: true,
      repos_registered: 1,
      any_machine_tool_connected: true,
    },
  }), true);
  assert.equal(isConnectionFullyComplete({
    workspace: {
      cli_linked: true,
      worker_online: false,
      github_connected: true,
      gmail_connected: true,
      repos_registered: 1,
      any_machine_tool_connected: true,
    },
  }), false);
});