/**
 * A second Ctrl+C still stops the worker (F165).
 *
 * bin/morning.js stops `morning watch` with `process.once("SIGINT"|"SIGTERM")`:
 * the first Ctrl+C starts a graceful wind-down, and the handler removes itself
 * so a second Ctrl+C gets Node's default termination. lib/stay-awake.js attached
 * a PERSISTENT `proc.on(sig)` beside it. After the first Ctrl+C that listener
 * was the only one left, so every later Ctrl+C was swallowed and a slow
 * wind-down (a mission child stopping, a 30 s cloud call) could only be killed
 * from another terminal — the case the file's own comment calls "a worse bug
 * than the one this file fixes". Real child process, real signals; the
 * caffeinate spawn is faked so nothing holds this machine awake.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const lib = fileURLToPath(new URL("../lib/stay-awake.js", import.meta.url));

function worker(enabled) {
  return `
import { createStayAwake } from ${JSON.stringify(lib)};
// bin/morning.js exactly: a one-shot stop that starts a graceful wind-down
process.once("SIGINT", () => { console.log("stopping"); });
const awake = createStayAwake({
  enabled: ${enabled}, platform: "darwin", lookup: () => "/usr/bin/caffeinate",
  spawnFn: () => ({ pid: 4242, on() {}, kill() {} }), log: () => {},
});
awake.hold("morning watch is on shift");
console.log("ready");
setInterval(() => {}, 1000); // the wind-down that has not finished yet
`;
}

async function twoCtrlCs(enabled) {
  const p = spawn(process.execPath, ["--input-type=module", "-e", worker(enabled)], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  const exited = new Promise((r) => p.on("exit", (code, sig) => r({ code, sig })));
  await new Promise((r) => { const t = setInterval(() => { if (out.includes("ready")) { clearInterval(t); r(); } }, 20); });
  p.kill("SIGINT");
  await new Promise((r) => setTimeout(r, 300));
  const first = out.includes("stopping");
  p.kill("SIGINT");
  const res = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 2000))]);
  if (res === null) p.kill("SIGKILL");
  return { first, res };
}

test("the second Ctrl+C still terminates a watch that holds the Mac awake", { timeout: 20000 }, async () => {
  const { first, res } = await twoCtrlCs(true);
  assert.ok(first, "HARNESS: the first Ctrl+C must reach bin's handler");
  assert.notEqual(res, null, "a second Ctrl+C was swallowed: the worker is still running 2s later");
  assert.equal(res.sig, "SIGINT");
});

test("CONTROL: without stay-awake the second Ctrl+C terminates too", { timeout: 20000 }, async () => {
  const { first, res } = await twoCtrlCs(false);
  assert.ok(first);
  assert.notEqual(res, null);
});
