#!/usr/bin/env node
/**
 * Deploy SessionTwin MCP to Fly.io (mcp.sessiontwin.ai).
 *
 * Prerequisites:
 *   fly auth login
 *   fly apps create sessiontwin-mcp  (once)
 *   fly certs add mcp.sessiontwin.ai (once, then point DNS CNAME to sessiontwin-mcp.fly.dev)
 *
 *   fly secrets set OAUTH_JWT_SECRET="$(openssl rand -base64 32)"
 *   fly secrets set MCP_PUBLIC_URL="https://mcp.sessiontwin.ai"
 *   fly secrets set MCP_SUPABASE_ANON_KEY="<the project's anon key>"
 *   fly secrets set MCP_SUPABASE_PROVIDER="<a provider enabled in the Supabase dashboard>"
 *   fly secrets set STWIN_SUPABASE_REF="<the Supabase project ref>"
 *
 * One machine (--ha=false), always on (mcp/fly.toml min_machines_running = 1):
 * the OAuth store is in one process's memory, so a second machine would not
 * share its clients and an idle stop of the only one logs everyone out. Never
 * create the app with flyctl's launch command (it deploys with spare machines)
 * or scale its machine count above 1; mcp/bin/ready.mjs refuses both.
 *
 * Usage:
 *   npm run deploy:mcp
 */
import { execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MCP = join(dirname(fileURLToPath(import.meta.url)), "..", "mcp");

console.log("\ndeploy:mcp  → Fly.io sessiontwin-mcp\n");

try {
  execSync("fly version", { stdio: "pipe" });
} catch {
  console.error("  ✗ fly CLI not installed — https://fly.io/docs/hands-on/install-flyctl/");
  process.exit(1);
}

execSync("npm test", { cwd: MCP, stdio: "inherit" });
execSync("node bin/ready.mjs", { cwd: MCP, stdio: "inherit" });
execSync("fly deploy --remote-only --ha=false", { cwd: MCP, stdio: "inherit" });

console.log("\n  ✓ deployed — verify:");
console.log("    curl -s https://mcp.sessiontwin.ai/health | jq\n");
