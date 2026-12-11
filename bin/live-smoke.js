#!/usr/bin/env node
/**
 * One live round trip through the hosted backend: workspace → chat → advance.
 */
const goal = process.argv.slice(2).join(" ") || "Round [0.004, 0.004, 0.004] once at the total and return 0.01";

const started = Date.now();
console.log(`\nlive-smoke  goal: ${goal.slice(0, 80)}${goal.length > 80 ? "…" : ""}\n`);

let wsRes;
try {
  // Fresh workspace — prior smokes may have burned the free-tier quota on ensure().
  wsRes = await base44.functions.invoke("workspace", {
    action: "create",
    name: `live-smoke ${new Date().toISOString().slice(0, 16)}`,
    slug: `smoke-${Date.now().toString(36)}`,
  });
} catch (e) {
  console.error(`  ✗ workspace threw: ${e.message}`);
  process.exit(1);
}
const wsBody = wsRes?.data ?? wsRes;
let workspaceId = wsBody?.workspace?.id;
if (!workspaceId) {
  console.error(`  ✗ no workspace: ${JSON.stringify(wsBody).slice(0, 200)}`);
  process.exit(1);
}
console.log(`  ✓ workspace ${workspaceId}`);

let chat;
try {
  chat = await base44.functions.invoke("chat", { goal, workspace_id: workspaceId });
} catch (e) {
  console.error(`  ✗ chat threw: ${e.message}`);
  process.exit(1);
}

const chatBody = chat?.data ?? chat;
if (chat?.error || chatBody?.error || !chatBody?.mission_id) {
  console.error(`  ✗ chat failed: ${chat?.error ?? chatBody?.error ?? "no mission_id"}`);
  process.exit(1);
}

const id = chatBody.mission_id;
console.log(`  ✓ chat → mission ${id}`);

let adv;
try {
  adv = await base44.functions.invoke("advance", { mission_id: id });
} catch (e) {
  console.error(`  ✗ advance threw: ${e.message}`);
  process.exit(1);
}

if (adv?.error || (adv?.status && adv.status >= 400)) {
  console.error(`  ✗ advance HTTP ${adv?.status ?? "?"}: ${adv?.error ?? JSON.stringify(adv?.data ?? adv).slice(0, 400)}`);
  process.exit(1);
}

const body = adv?.data ?? adv;
const row = body?.advanced?.[0] ?? {};
const ok = row.completed || row.waiting || row.repairing || row.advanced
  || (row.error === undefined && row.skipped === undefined);

console.log(`  ${ok ? "✓" : "✗"} advance → ${JSON.stringify(row)}`);

const mission = await base44.entities.Mission.get(id);
const steps = await base44.entities.Step.filter({ mission_id: id }, "seq", 20);
console.log(`  mission status: ${mission.status} · steps: ${steps.length} · attempts: ${mission.attempts ?? 0}`);

console.log(`\nlive-smoke took ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
process.exit(ok ? 0 : 1);
