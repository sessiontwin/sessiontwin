import { test } from "node:test";
import assert from "node:assert/strict";
import { formatConnectionLabel, connectionLabelIncomplete } from "../src/lib/connection-label.js";

test("formatConnectionLabel for incomplete setup", () => {
  assert.equal(formatConnectionLabel({ workspace: { cli_linked: false } }), "Setup incomplete");
  assert.equal(connectionLabelIncomplete({ workspace: { cli_linked: false } }), true);
});

test("formatConnectionLabel uses Operational / Paused — not CLI checkmarks", () => {
  const operational = formatConnectionLabel({
    workspace: {
      cli_linked: true,
      worker_online: true,
      claude_code_connected: true,
      github_connected: true,
      github_login: "acme",
      repos_registered: 2,
      watched_repos: ["acme/app", "acme/other"],
      work_claimable: true,
    },
  });
  assert.match(operational, /Operational/);
  assert.match(operational, /@acme/);
  assert.match(operational, /2 repos/);
  assert.doesNotMatch(operational, /CLI ✓/);
  assert.doesNotMatch(operational, /Linked/);
});

test("formatConnectionLabel paused when token exists but Mac is offline", () => {
  const label = formatConnectionLabel({
    workspace: { cli_linked: true, worker_online: false, repos_registered: 0 },
  });
  assert.equal(label, "Paused");
});
