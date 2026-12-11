#!/usr/bin/env node
/**
 * Pre-publish check for mcp/server.json (official MCP Registry metadata).
 * Exit 1 while anything below is wrong — in particular while `name` still
 * carries TODO_FOUNDER: the namespace (ai.sessiontwin/* via DNS or HTTP proof,
 * or io.github.<owner>/* via GitHub) is the founder's choice, not this file's.
 * It does NOT validate against the registry's JSON schema (not fetched here).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MCP = join(dirname(fileURLToPath(import.meta.url)), "..");
export const REMOTE_URL = "https://mcp.sessiontwin.ai/mcp";

export function serverJsonProblems(server, pkg) {
  const problems = [];
  const name = String(server?.name || "");
  if (!name || name.includes("TODO_FOUNDER")) problems.push("name: namespace not chosen (TODO_FOUNDER)");
  else if (!/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(name)) problems.push(`name: "${name}" is not <namespace>/<name>`);
  const description = String(server?.description || "");
  if (!description || description.length > 100) problems.push(`description: ${description.length} chars (1-100)`);
  if (server?.version !== pkg?.version) problems.push(`version: ${server?.version} != package.json ${pkg?.version}`);
  if (server?.packages !== undefined) problems.push("packages: remote-only server lists no packages");
  const remotes = Array.isArray(server?.remotes) ? server.remotes : [];
  if (!remotes.some((r) => r?.type === "streamable-http" && r?.url === REMOTE_URL)) {
    problems.push(`remotes: no streamable-http ${REMOTE_URL}`);
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const server = JSON.parse(readFileSync(process.argv[2] || join(MCP, "server.json"), "utf8"));
  const pkg = JSON.parse(readFileSync(join(MCP, "package.json"), "utf8"));
  const problems = serverJsonProblems(server, pkg);
  for (const p of problems) console.error(`server.json: ${p}`);
  if (problems.length) process.exit(1);
  console.log("server.json: ready to publish");
}
