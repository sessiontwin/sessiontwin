import { test } from "node:test";
import assert from "node:assert/strict";
import { createDevClient, DEV_WS_ID } from "../src/lib/dev-client.js";

const PAY_INSTRUCT = "Check insurance emails and activate travel coverage — max $200";

test("founder_instruct payment appears in next os judgment queue", async () => {
  const client = createDevClient();
  const instruct = await client.functions.invoke("workspace", {
    action: "founder_instruct",
    workspace_id: DEV_WS_ID,
    instruction: PAY_INSTRUCT,
  });
  assert.ok(instruct.payment_approval_id);

  const snap = await client.functions.invoke("workspace", {
    action: "os",
    workspace_id: DEV_WS_ID,
  });
  const item = snap.judgment.items.find(
    (i) => i.approval_id === instruct.payment_approval_id,
  );
  assert.ok(item, "payment approval should appear in judgment queue");
  assert.equal(item.kind, "approval");
});

test("Brightwell os snapshot includes pending payment approval in judgment", async () => {
  const client = createDevClient();
  const snap = await client.functions.invoke("workspace", {
    action: "os",
    workspace_id: "ws-brightwell",
  });
  const payment = snap.judgment.items.find((i) => i.approval_id === "a-p1");
  assert.ok(payment, "Brightwell seed approval should be in judgment queue");
  assert.equal(payment.kind, "approval");
});

test("SessionTwin seed a1 is honest payment approval on Deploy v2.4 (James)", async () => {
  const client = createDevClient();
  const snap = await client.functions.invoke("workspace", {
    action: "os",
    workspace_id: DEV_WS_ID,
  });
  const a1 = snap.judgment.items.find((i) => i.approval_id === "a1");
  assert.ok(a1);
  const q = a1.title.toLowerCase();
  assert.ok(/pay|payment|\$|waiver|deploy/.test(q), "a1 question should read as a founder money/deploy decision");
  const detail = await client.functions.invoke("workspace", {
    action: "mission_detail",
    workspace_id: DEV_WS_ID,
    mission_id: "m2",
  });
  const seedApproval = detail.approvals.find((a) => a.id === "a1");
  assert.equal(seedApproval?.kind, "payment");
  assert.equal(seedApproval?.mission_id, "m2");
});
