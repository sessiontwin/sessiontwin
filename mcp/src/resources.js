import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonText, SessionTwinClient } from "./client.js";
import { loadConfig, officeOrigin } from "./config.js";

/** @param {import("@modelcontextprotocol/sdk/server/mcp.js").McpServer} server */
export function registerSessionTwinResources(server) {
  /* Per read, never at registration — the same reason as tools.js `withApi`:
   * a `morning link` made after startup must be what the next read sees, and
   * the auth-status resource must report the credentials a call would use now. */

  server.registerResource(
    "sessiontwin-auth-status",
    "sessiontwin://auth/status",
    {
      title: "Auth status",
      description: "Whether this server holds a SessionTwin CLI token and a session, and its default workspace id",
      mimeType: "application/json",
    },
    async () => {
      const cfg = loadConfig();
      return {
        contents: [
          {
            uri: "sessiontwin://auth/status",
            mimeType: "application/json",
            text: jsonText({
              cli: cfg.hasCli,
              session: cfg.hasSession,
              workspace_id: cfg.workspaceId,
              plane: cfg.plane,
            }),
          },
        ],
      };
    }
  );

  server.registerResource(
    "sessiontwin-mission",
    new ResourceTemplate("sessiontwin://mission/{mission_id}", { list: undefined }),
    {
      title: "Mission",
      description: "One mission's detail: steps, approvals, verdict and contract",
      mimeType: "application/json",
    },
    async (uri, { mission_id }) => {
      const api = new SessionTwinClient(loadConfig());
      const detail = await api.workspace("mission_detail", {
        mission_id,
        workspace_id: api.workspaceId(),
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: jsonText(detail),
          },
        ],
      };
    }
  );

  server.registerResource(
    "sessiontwin-brief",
    new ResourceTemplate("sessiontwin://workspace/{workspace_id}/brief", { list: undefined }),
    {
      title: "Workspace brief",
      description: "A workspace's Daily Brief",
      mimeType: "application/json",
    },
    async (uri, { workspace_id }) => {
      const api = new SessionTwinClient(loadConfig());
      const brief = await api.workspace("brief", { workspace_id });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: jsonText(brief),
          },
        ],
      };
    }
  );
}

/** @param {import("@modelcontextprotocol/sdk/server/mcp.js").McpServer} server */
/**
 * A page in the office, as a full link when STWIN_OFFICE_URL names the office
 * (`officeOrigin`), else by its path with the gap said out loud — never a
 * built-in address. Read per render, so a server's environment decides.
 */
function officePage(path) {
  const origin = officeOrigin();
  return origin
    ? `${origin}${path}`
    : `${path} in your office (this MCP server has no STWIN_OFFICE_URL, so it cannot give the full address)`;
}

export function registerSessionTwinPrompts(server) {
  /* WHAT THESE TWO PROMPTS OFFER IS WHAT THE SUPABASE PLANE SERVES. They
   * used to send Claude to `sessiontwin_audit_ledger` for proof and, on the
   * phone, to "wait for my approve/deny" — and on the Supabase plane the client
   * refuses both the audit (function_not_on_plane) and the answer
   * (cli_token_cannot_answer) before any request, whatever credential it holds.
   * The proof is the mission's own verdict, read with sessiontwin_get_mission;
   * the answer is theirs, given in the office. Links name a page, never a token
   * or an id. Pinned by test/a-prompt-names-no-tool-the-plane-refuses.test.js. */
  server.registerPrompt(
    "overnight_review",
    {
      title: "Overnight mission review",
      description: "Review active missions and pending approvals after an unattended run",
      argsSchema: {
        workspace_id: z.string().optional().describe("SessionTwin workspace id"),
      },
    },
    async ({ workspace_id }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Review my SessionTwin workspace ${workspace_id || "(default)"}:
1. Call sessiontwin_get_brief for the morning rollup
2. List missions still running or awaiting_approval
3. For any pending approval, summarize the question and recommend approve or deny with reasoning. You cannot answer an approval from here, so tell me to answer it myself under Needs You in the office: ${officePage("/os?view=needs-you")}
4. For a completed mission I ask about, call sessiontwin_get_mission and report its verdict (verdict_state and verdict_evidence) and the steps behind it. A mission with no verdict is not a pass, and say so if the verdicts could not be read`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "approve_from_phone",
    {
      title: "Check a mission from your phone",
      description: "Read one mission's steps and verdict, explain any open approval, and say where to answer it in the office",
      argsSchema: {
        mission_id: z.string().describe("Mission to inspect"),
      },
    },
    async ({ mission_id }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `I'm away from my laptop. Mission id: ${mission_id}.
1. Call sessiontwin_get_mission for this mission. Show its status, its last steps and any approval still open
2. If an approval is open, explain in one sentence what it asks and what could go wrong either way. You cannot answer it from here, so do not offer to. Tell me where to answer it myself, on my phone: Needs You at ${officePage("/os?view=needs-you")}, or the Daily Brief at ${officePage("/os?view=brief")}. The mission resumes on its next advance after I answer
3. If the mission has closed, report its verdict from the same sessiontwin_get_mission result (verdict_state and verdict_evidence) and summarize the steps that led to it. If there is no verdict, or the verdicts could not be read, say that plainly. It is not a pass`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "register_overnight_run",
    {
      title: "Register overnight CLI run",
      description: "Run one local mission with morning run, which registers itself with SessionTwin cloud and syncs its evidence, then read it back",
      argsSchema: {
        goal: z.string().describe("What the agent should accomplish"),
        repo: z.string().optional().describe("Optional owner/name"),
      },
    },
    async ({ goal, repo }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Run an overnight mission on my machine and read its evidence back from SessionTwin cloud:
Goal: ${goal}
Repo: ${repo || "local only"}
1. sessiontwin_link_status — confirm this machine's CLI token is linked (\`morning link\`)
2. Tell me to run this once, locally${repo ? ` in ${repo}` : ""}: morning run "${goal}"
   That one command registers the mission with SessionTwin cloud, syncs its steps as it runs and closes it with its verdict. It prints the mission id and where to open it in the office. Do not register this mission from here as well: every registration reserves a run, and the extra one would stay open.
3. When I give you the mission id: sessiontwin_get_mission — show the steps, any open approval and the verdict`,
          },
        },
      ],
    })
  );
}
