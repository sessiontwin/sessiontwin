import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerSessionTwinTools } from "./tools.js";
import { registerSessionTwinResources, registerSessionTwinPrompts } from "./resources.js";

export function createSessionTwinMcpServer() {
  const server = new McpServer(
    {
      name: "sessiontwin",
      version: "0.1.0",
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
      /* Short and neutral: what the server is and how its tools fit together.
       * Operator setup (credentials, planes, env vars) lives in README.md,
       * not in model-facing text. */
      instructions: `SessionTwin MCP — read the missions an unattended agent ran in a SessionTwin workspace: the Daily Brief, mission lists, each mission's steps and verdict, and the workspace's repos and connections — and register missions for a caller that reports its own steps. Work run locally with \`morning run\` registers its own mission; sessiontwin_get_mission reads it back and is the record of what a mission did and whether it passed; a mission with no verdict has not passed. A tool that cannot act for this credential returns isError with a machine-readable reason.`,
    }
  );

  registerSessionTwinTools(server);
  registerSessionTwinResources(server);
  registerSessionTwinPrompts(server);

  return server;
}
