import { test } from "node:test";
import assert from "node:assert/strict";
import { createDevStore } from "../src/lib/dev-state.js";

test("createDevStore create workspace and list", () => {
  const store = createDevStore({ storage: null });
  store.reset();
  const before = store.listWorkspaces().length;
  const ws = store.createWorkspace({ name: "Acme Corp", slug: "acme" });
  assert.ok(ws.id);
  assert.equal(ws.name, "Acme Corp");
  assert.equal(ws.owner_email, "dev@localhost");
  assert.equal(store.listWorkspaces().length, before + 1);
  assert.equal(store.getWorkspace(ws.id)?.name, "Acme Corp");
});

test("createDevStore CLI token updates connection health", () => {
  const store = createDevStore({ storage: null });
  store.reset();
  const ws = store.createWorkspace({ name: "Test Co" });
  let health = store.connectionHealth(ws.id);
  assert.equal(health.workspace.cli_linked, false);

  store.createCliToken(ws.id);
  health = store.connectionHealth(ws.id);
  assert.equal(health.workspace.cli_linked, true);
  assert.ok(health.workspace.cli_token_prefix);
});

test("createDevStore connect github and register repo", () => {
  const store = createDevStore({ storage: null });
  store.reset();
  const ws = store.createWorkspace({ name: "Git Co" });
  store.createCliToken(ws.id);
  store.connectGithub(ws.id, "ghp_testtoken");
  store.registerRepo(ws.id, "acme/app");

  const health = store.connectionHealth(ws.id);
  assert.equal(health.workspace.github_connected, true);
  assert.equal(health.workspace.repos_registered, 1);
  assert.equal(store.listRepos(ws.id).length, 1);
});

test("createDevStore handleAction create and connection_health", async () => {
  const store = createDevStore({ storage: null });
  store.reset();
  const created = await store.handleAction({ action: "create", name: "Via Action" });
  assert.ok(created.workspace.id);
  const health = await store.handleAction({
    action: "connection_health",
    workspace_id: created.workspace.id,
  });
  assert.equal(health.workspace.cli_linked, false);
});

test("createDevStore missions and billing stubs", async () => {
  const store = createDevStore({ storage: null });
  store.reset();
  const missions = await store.handleAction({ action: "missions", workspace_id: "ws-sessiontwin" });
  assert.ok(missions.missions.length > 0);
  const billing = store.billingStatus("ws-sessiontwin");
  assert.equal(billing.plan, "pro");
});

test("createDevStore connect gmail and list inbox", async () => {
  const store = createDevStore({ storage: null });
  store.reset();
  const ws = store.createWorkspace({ name: "Mail Co" });
  store.connectGmail(ws.id, "dev_gmail_refresh");
  const health = store.connectionHealth(ws.id);
  assert.equal(health.workspace.gmail_connected, true);
  assert.equal(health.workspace.gmail_address, "dev-inbox@localhost");
  const inbox = await store.listInbox(ws.id, { instruction: "Check insurance emails" });
  assert.ok(inbox.messages.length > 0);
  const viaAction = await store.handleAction({
    action: "list_inbox",
    workspace_id: ws.id,
    instruction: "invoice",
  });
  assert.ok(viaAction.messages.length > 0);
});
