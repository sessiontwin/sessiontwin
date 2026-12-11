import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/*
 * /onboarding/setup renders ConnectWorkspacePreview by default, and every row
 * of that door — the probe, the pairing button, "This Mac is not ready yet" —
 * hangs on a fetch to the companion at http://127.0.0.1:<COMPANION_PORT>.
 * From 2026-09-17 (26d9f67) the shipped CSP allowed connect-src only to 'self',
 * *.supabase.co and mcp.sessiontwin.ai, so the browser refused that fetch and
 * the default door could never succeed on the production site while every
 * suite stayed green. The origin is derived from the component, not typed
 * here, so moving the port without moving the CSP turns this red.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const component = readFileSync(join(ROOT, "src/components/ConnectWorkspacePreview.jsx"), "utf8");
const headers = readFileSync(join(ROOT, "public/_headers"), "utf8");

function connectSrc() {
  const line = headers.split("\n").find((l) => /^\s*Content-Security-Policy:/.test(l));
  assert.ok(line, "public/_headers carries no Content-Security-Policy line");
  const directive = line.split(";").map((s) => s.trim()).find((s) => s.startsWith("connect-src ") || s.includes(" connect-src "));
  assert.ok(directive, "the CSP has no connect-src directive");
  return directive.replace(/^.*connect-src\s+/, "").split(/\s+/).filter(Boolean);
}

function companionOrigin() {
  const port = component.match(/const COMPANION_PORT\s*=\s*(\d+)/);
  assert.ok(port, "ConnectWorkspacePreview.jsx no longer declares COMPANION_PORT as a number — re-derive this test");
  const base = component.match(/return `(http:\/\/127\.0\.0\.1):\$\{COMPANION_PORT\}`/);
  assert.ok(base, "companionBase() no longer builds http://127.0.0.1:${COMPANION_PORT} — re-derive this test");
  return `${base[1]}:${port[1]}`;
}

test("the CSP lets the onboarding door reach the companion it probes", () => {
  const origin = companionOrigin();
  assert.ok(connectSrc().includes(origin), `connect-src does not allow ${origin}, so the browser refuses the door's probe`);
});

test("the companion is the only plain-http origin, with its exact port", () => {
  const origin = companionOrigin();
  const http = connectSrc().filter((v) => v.startsWith("http:"));
  assert.deepEqual(http, [origin], `connect-src carries plain-http sources ${JSON.stringify(http)}`);
  for (const v of connectSrc()) assert.ok(!/:\*$/.test(v), `connect-src carries a wildcard port: ${v}`);
});
