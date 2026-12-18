#!/usr/bin/env node
// install-links — the one-click install links for the SessionTwin MCP server.
//
//   node mcp/bin/install-links.mjs
//
// Prints a Cursor deeplink and a VS Code (GitHub Copilot) install link for
// `${MCP_PUBLIC_URL}/mcp`, or https://mcp.sessiontwin.ai/mcp when MCP_PUBLIC_URL
// is unset (MCP_PUBLIC_URL is the server's origin, as in src/config.js).
// Formats: Cursor reads base64 JSON from `config`; VS Code reads URI-encoded
// JSON after `vscode:mcp/install?`. Neither link is opened here, and a link
// works only while the server answers: production is paused (docs/SUBMISSION.md).

import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

const NAME = "sessiontwin";
const DEFAULT_ORIGIN = "https://mcp.sessiontwin.ai";

/** Both install links for an MCP endpoint URL. Refuses anything but https, or http on loopback. */
export function installLinks(url) {
  const u = new URL(url); // throws on "" and on anything that is not a URL
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) {
    throw new Error(`install links need an https URL (or http on loopback); got ${u.protocol}//${u.host}`);
  }
  const cursorConfig = Buffer.from(JSON.stringify({ url })).toString("base64");
  return {
    cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=${NAME}&config=${encodeURIComponent(cursorConfig)}`,
    vscode: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: NAME, type: "http", url }))}`,
  };
}

function isMain() {
  try { return realpathSync(resolve(process.argv[1] || "")) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (isMain()) {
  const origin = (process.env.MCP_PUBLIC_URL || DEFAULT_ORIGIN).replace(/\/$/, "");
  try {
    const links = installLinks(`${origin}/mcp`);
    process.stdout.write(`Cursor: ${links.cursor}\nVS Code: ${links.vscode}\n`);
  } catch (e) {
    process.stderr.write(`install-links: ${e.message}\n`);
    process.exit(2);
  }
}
