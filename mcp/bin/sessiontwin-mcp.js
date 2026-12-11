#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createSessionTwinMcpServer } from "../src/server.js";
import { startHttpServer } from "../src/app.js";
import { publicUrl, assertServableInProduction } from "../src/config.js";

function parseArgs(argv) {
  const http = argv.includes("--http");
  const noOAuth = argv.includes("--no-oauth");
  const portIdx = argv.indexOf("--port");
  const port = portIdx >= 0 ? Number(argv[portIdx + 1]) : Number(process.env.MCP_PORT || 8787);
  return {
    http,
    oauth: http && !noOAuth,
    port: Number.isFinite(port) ? port : 8787,
  };
}

async function main() {
  const { http, oauth, port } = parseArgs(process.argv.slice(2));

  if (http) {
    // Before the listener, not after: a process that cannot serve must not
    // reach the point where a health check can call it healthy.
    assertServableInProduction();
    const listener = await startHttpServer(port, { oauth, requireMcpAuth: oauth });
    // Without OAuth, the address actually bound (loopback), not the public URL.
    const where = oauth ? publicUrl() : `http://127.0.0.1:${listener.address().port}`;
    console.error(`sessiontwin-mcp ${where}/mcp (oauth=${oauth})`);
    return;
  }

  const server = createSessionTwinMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("sessiontwin-mcp stdio ready");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
