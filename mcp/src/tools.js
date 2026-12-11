import { z } from "zod";
import { jsonText, SessionTwinClient } from "./client.js";
import { loadConfig } from "./config.js";

/* Every tool that changes state is destructiveHint:true — the connector
 * submission asks for readOnlyHint:true or destructiveHint:true as applicable,
 * and a state change the client is told is harmless skips its confirmation.
 * openWorldHint is true only where the tool's effect reaches outside the
 * SessionTwin plane (mail, payment gates, a Git host, a cloud worker).
 * Pinned by test/tools-list-only-what-this-plane-can-call.test.js. */
const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
const WRITE_OPEN_WORLD = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

/**
 * EVERY STRING AND RECORD A CALLER SENDS IS BOUNDED HERE, before any request.
 *
 * Unbounded, a tool forwarded whatever it was handed to the plane, which then
 * truncated it silently (step title 300, detail 20,000 bytes, payload 32,768
 * bytes, local_event 120, claim_token 120) or dropped it (steps past the 50th
 * of one call). A bound here refuses the call instead, with the field and the
 * limit in the error, so the caller learns what was not kept. Where the plane
 * keeps a known amount the bound is that amount; elsewhere it is generous for
 * the field and small next to a request body. Pinned by
 * test/every-tool-input-is-bounded.test.js.
 */
export const INPUT_LIMITS = Object.freeze({
  id: 128,
  claim_token: 120,
  query: 2000,
  text: 4000,
  title: 300,
  repo: 200,
  path: 1024,
  executor: 200,
  steps: 50,
  step_detail: 20_000,
  record_bytes: 32_768,
  local_event: 120,
});

function capped(max) {
  return z.string().max(max, { message: `at most ${max} characters` });
}

/** A required id: non-empty, bounded, described. */
function idParam(description) {
  return z.string().min(1, { message: "required" }).max(INPUT_LIMITS.id, { message: `at most ${INPUT_LIMITS.id} characters` }).describe(description);
}

const workspaceIdParam = () =>
  capped(INPUT_LIMITS.id).optional().describe("Workspace id (from sessiontwin_list_workspaces); defaults to the linked workspace");

/** A free-form object, bounded by the size of its JSON. */
function boundedRecord(description) {
  const max = INPUT_LIMITS.record_bytes;
  return z
    .record(z.unknown())
    .refine((v) => {
      try {
        return Buffer.byteLength(JSON.stringify(v), "utf8") <= max;
      } catch {
        return false;
      }
    }, { message: `at most ${max} bytes of JSON` })
    .describe(description);
}

/**
 * THE CONFIG IS READ PER CALL, NEVER AT REGISTRATION.
 *
 * This used to be `const cfg = loadConfig(); const api = new
 * SessionTwinClient(cfg)` once, here, for the life of the process — so a
 * `morning link` (or `morning unlink`) made after the server started was never
 * seen, and the operator's stdio server kept answering "CLI token required"
 * until it was restarted. Each handler now resolves its own client. On the
 * HTTP path the server is built per request inside the request's auth context,
 * and a handler runs inside that same context, so `loadConfig` sees the same
 * caller it saw before. Pinned by test/morning-link-reaches-the-mcp.test.js.
 */
const NAME_THE_TOOL = Symbol("name the tool");

function withApi(handler) {
  const named = (tool) => async (args, extra) => {
    try {
      return await handler(new SessionTwinClient(loadConfig()), args, extra);
    } catch (err) {
      return toolError(err, tool, extra);
    }
  };
  const callback = named(null);
  callback[NAME_THE_TOOL] = named;
  return callback;
}

/* `withApi` runs before the tool's name is known, so registration hands the
 * name back to it — the operator's log line names the tool that failed. The
 * call sites below keep the literal `server.registerTool(` shape, which two
 * drift tests read the source by. */
function namingTools(mcpServer) {
  return {
    registerTool(name, config, callback) {
      const named = callback?.[NAME_THE_TOOL];
      return mcpServer.registerTool(name, config, named ? named(name) : callback);
    },
  };
}

/**
 * A THROWN ERROR LOSES ITS REASON ON THE WIRE, so no handler throws past here.
 *
 * The MCP SDK answers a throw with `createToolError(error.message)` — text
 * only. Every refusal the client names (`cli_token_cannot_answer`,
 * `cli_token_not_owner`, `function_not_on_plane`, `plane_unreachable`, …) and
 * the plane's own `reason`/`upgrade` were dropped there, though the README,
 * the server instructions and four tool descriptions promise the agent a
 * reason. The error is returned instead, as JSON in the same shape
 * `refuseActionNotOnPlane` already uses. Pinned by
 * test/a-refusal-reaches-the-agent-with-its-reason.test.js.
 *
 * On the HTTP transport (the only one whose `extra` carries `requestInfo`) the
 * operator also gets one stderr line per tool error: tool, reason, status.
 * Never the message body's credentials — only those three fields are logged.
 */
/* A plane-supplied reason is one bounded token on one line: a newline in it
 * would forge a second log line. */
function logField(value) {
  if (value === undefined || value === null || value === "") return "none";
  return String(typeof value === "object" ? JSON.stringify(value) : value).replace(/\s+/g, "_").slice(0, 80);
}

function toolError(err, tool, extra) {
  const e = err && typeof err === "object" ? err : new Error(String(err));
  const reason = e.reason ?? e.data?.reason ?? null;
  const status = e.status ?? null;
  const body = {
    ok: false,
    reason,
    error: e.message || String(err),
    status,
    function: e.function ?? null,
    plane: e.plane ?? null,
  };
  if (e.data?.upgrade !== undefined) body.upgrade = e.data.upgrade;
  if (extra?.requestInfo) {
    console.error(`sessiontwin-mcp tool error: tool=${logField(tool)} reason=${logField(reason)} status=${logField(status)}`);
  }
  return { isError: true, content: [{ type: "text", text: jsonText(body) }] };
}

/** @param {import("@modelcontextprotocol/sdk/server/mcp.js").McpServer} server */
export function registerSessionTwinTools(mcpServer) {
  const listed = namingTools(mcpServer);
  const cfg = loadConfig();
  const base44Session = base44SessionServed(cfg);
  const signedIn = cfg.principal === "oauth";
  const server = {
    registerTool(name, config, callback) {
      if (signedIn && !signedInServed(cfg, name)) return undefined;
      if (BASE44_SESSION_ONLY_TOOLS.includes(name) && !base44Session) return undefined;
      return listed.registerTool(name, config, callback);
    },
  };

  server.registerTool(
    "sessiontwin_link_status",
    {
      title: "Link status",
      description:
        "Returns whether this server holds a working SessionTwin credential, with the workspace id, plan and usage. "
        + "Use it to confirm access before other calls, or when a call was refused for a missing credential.",
      annotations: READ,
      inputSchema: z.object({
        workspace_id: workspaceIdParam(),
      }),
    },
    withApi(async (api, { workspace_id }) => ({
      content: [{ type: "text", text: jsonText(await api.report("status", { workspace_id })) }],
    }))
  );

  server.registerTool(
    "sessiontwin_list_workspaces",
    {
      title: "List workspaces",
      description: "Returns the SessionTwin workspaces this credential can read, with their ids. Use it to find a workspace_id for the other tools.",
      annotations: READ,
      inputSchema: z.object({}),
    },
    withApi(async (api) => ({
      content: [{ type: "text", text: jsonText(await api.workspace("list")) }],
    }))
  );

  server.registerTool(
    "sessiontwin_list_missions",
    {
      title: "List missions",
      description:
        "Returns the missions in a workspace (id, title, status) with the time window and data limits that bound the list. "
        + "Use it to find a mission_id, or to see what is running or waiting for approval.",
      annotations: READ,
      inputSchema: z.object({
        workspace_id: workspaceIdParam(),
        window_hours: z.number().int().min(1).max(168).optional(),
      }),
    },
    withApi(async (api, { workspace_id, window_hours }) => {
      /* The plane has no `missions` action (it answered 400 "unknown action");
       * the mission list lives in the `os` snapshot. Only the list and what
       * bounds it are returned. The plane omits `missions` when its read
       * failed — that is UNKNOWN, never an empty list. */
      const os = await api.workspace("os", { workspace_id: api.workspaceId(workspace_id), window_hours });
      const read = Array.isArray(os?.missions);
      return {
        content: [
          {
            type: "text",
            text: jsonText({
              ok: os?.ok ?? null,
              workspace_id: os?.workspace_id ?? null,
              missions: read ? os.missions : null,
              ...(read
                ? {}
                : { missions_status: "UNKNOWN — the plane's snapshot carried no missions list (its missions read failed); this is not zero missions" }),
              window: os?.window ?? null,
              data_limits: os?.data_limits ?? null,
              source: "workspace action os",
            }),
          },
        ],
      };
    })
  );

  server.registerTool(
    "sessiontwin_get_mission",
    {
      title: "Mission detail",
      description:
        "Returns one mission's detail: its steps, approvals, verdict and contract. "
        + "Use it to read what a mission did and whether it passed.",
      annotations: READ,
      inputSchema: z.object({
        mission_id: idParam("Mission id, from sessiontwin_list_missions or sessiontwin_start_cli_mission"),
        workspace_id: workspaceIdParam(),
      }),
    },
    withApi(async (api, { mission_id, workspace_id }) => ({
      content: [
        {
          type: "text",
          text: jsonText(
            await api.workspace("mission_detail", {
              mission_id,
              workspace_id: api.workspaceId(workspace_id),
            })
          ),
        },
      ],
    }))
  );

  server.registerTool(
    "sessiontwin_get_brief",
    {
      title: "Daily Brief",
      description:
        "Returns the workspace's Daily Brief: a summary of recent mission activity, the decisions waiting on a person, and links. "
        + "Use it for a morning or after-the-run overview.",
      annotations: READ,
      inputSchema: z.object({
        workspace_id: workspaceIdParam(),
        window_hours: z.number().int().min(1).max(168).optional(),
      }),
    },
    withApi(async (api, { workspace_id, window_hours }) => ({
      content: [
        {
          type: "text",
          text: jsonText(
            await api.workspace("brief", {
              workspace_id: api.workspaceId(workspace_id),
              window_hours,
            })
          ),
        },
      ],
    }))
  );

  server.registerTool(
    "sessiontwin_get_os_snapshot",
    {
      title: "OS snapshot",
      description:
        "Returns the workspace's full snapshot: brief, team, missions and memory. Large; prefer sessiontwin_get_brief or "
        + "sessiontwin_list_missions unless you need all of it. Long results are truncated with a marker.",
      annotations: READ,
      inputSchema: z.object({
        workspace_id: workspaceIdParam(),
        window_hours: z.number().int().min(1).max(168).optional(),
      }),
    },
    withApi(async (api, { workspace_id, window_hours }) => ({
      content: [
        {
          type: "text",
          text: jsonText(
            await api.workspace("os", {
              workspace_id: api.workspaceId(workspace_id),
              window_hours,
            })
          ),
        },
      ],
    }))
  );

  server.registerTool(
    "sessiontwin_founder_query",
    {
      title: "Founder query",
      description:
        "Returns an answer to a plain-language question, built from the workspace's recent mission records, with citations. "
        + "Use it for questions such as what failed overnight.",
      annotations: READ,
      inputSchema: z.object({
        query: z.string().min(1).max(INPUT_LIMITS.query, { message: `at most ${INPUT_LIMITS.query} characters` }),
        workspace_id: workspaceIdParam(),
        window_hours: z.number().int().min(1).max(168).optional(),
      }),
    },
    withApi(async (api, { query, workspace_id, window_hours }) => ({
      content: [
        {
          type: "text",
          text: jsonText(
            await api.workspace("founder_query", {
              query,
              workspace_id: api.workspaceId(workspace_id),
              window_hours,
            })
          ),
        },
      ],
    }))
  );

  server.registerTool(
    "sessiontwin_founder_instruct",
    {
      title: "Founder instruct",
      description:
        "Sends the workspace owner's instruction to the company's assistants, which may act on email and payment approvals. "
        + "Use it only when the owner asks you to instruct the company. NOT available to a machine credential "
        + "(refused with reason cli_token_not_owner).",
      annotations: WRITE_OPEN_WORLD,
      inputSchema: z.object({
        instruction: z.string().min(8).max(INPUT_LIMITS.text, { message: `at most ${INPUT_LIMITS.text} characters` }),
        workspace_id: workspaceIdParam(),
      }),
    },
    withApi(async (api, { instruction, workspace_id }) => ({
      content: [
        {
          type: "text",
          text: jsonText(
            await api.workspace("founder_instruct", {
              instruction,
              workspace_id: api.workspaceId(workspace_id),
            })
          ),
        },
      ],
    }))
  );

  server.registerTool(
    "sessiontwin_gmail_status",
    {
      title: "Connection status",
      description:
        "Returns the workspace's external connections (Gmail, GitHub, Stripe), each with its status. "
        + "Use it to check whether a connection is set up. It does not read mail.",
      annotations: READ,
      inputSchema: z.object({
        workspace_id: workspaceIdParam(),
      }),
    },
    withApi(async (api, { workspace_id }) => ({
      content: [
        {
          type: "text",
          text: jsonText(
            await api.workspace("list_connections", {
              workspace_id: api.workspaceId(workspace_id),
            })
          ),
        },
      ],
    }))
  );

  server.registerTool(
    "sessiontwin_audit_ledger",
    {
      title: "Audit ledger",
      description:
        "Returns an integrity check of one mission's signed step ledger: signature results, the Merkle root and any tamper findings. "
        + "Use it when asked to prove a mission's record is unaltered.",
      annotations: READ,
      inputSchema: z.object({
        mission_id: idParam("Mission id, from sessiontwin_list_missions or sessiontwin_start_cli_mission"),
        prove_seq: z.number().int().min(0).optional(),
      }),
    },
    withApi(async (api, { mission_id, prove_seq }) => ({
      content: [{ type: "text", text: jsonText(await api.audit({ mission_id, prove_seq })) }],
    }))
  );

  server.registerTool(
    "sessiontwin_start_cli_mission",
    {
      title: "Start CLI mission",
      description:
        "Registers a new mission for a caller that will report its own steps (sessiontwin_append_steps) and close it "
        + "(sessiontwin_close_mission). Does not run an agent. Each call reserves one run on the workspace's plan, so do not "
        + "call it for work that already registers itself. Returns mission_id and claim_token; keep the claim_token, which "
        + "sessiontwin_close_mission requires.",
      annotations: WRITE,
      inputSchema: z.object({
        goal: z.string().min(1).max(INPUT_LIMITS.text, { message: `at most ${INPUT_LIMITS.text} characters` }),
        title: capped(INPUT_LIMITS.title).optional(),
        repo: capped(INPUT_LIMITS.repo).optional().describe("owner/name"),
        // A verifier NAME, not a command. The server rejects anything else with a
        // 400 (shared/done-when-vocabulary.js), so declaring this as a free string
        // only moves the failure later and invites callers to send shell text at a
        // boundary whose whole point since G-4 is that it never does.
        // Deliberately not imported from the shared module: that is Deno-flavoured
        // backend code and this is the MCP client package. The drift test in
        // sessiontwin/test/done-when-drift.test.js pins the two lists together.
        done_when: z.enum([
          "npm-test", "npm-build", "yarn-test", "pnpm-test", "node-test",
          "pytest", "unittest", "cargo-test", "go-test", "make-test",
          "dotnet-test", "mvn-test", "gradle-test", "proof-note",
          "dept-marketing", "dept-content", "dept-sales", "dept-product", "dept-research", "dept-design", "dept-growth", "dept-analytics", "dept-finance", "dept-cs", "dept-legal", "dept-operations", "dept-people", "dept-founder-brand", "dept-ceo",
        ]).optional().describe("verifier name, e.g. npm-test — not a shell command"),
        executor: capped(INPUT_LIMITS.executor).optional().describe('e.g. cli://claude-code'),
        fleet: z.boolean().optional(),
        max_streams: z.number().int().min(1).max(8).optional(),
        workspace_id: workspaceIdParam(),
      }),
    },
    withApi(async (api, body) => ({
      content: [
        {
          type: "text",
          text: jsonText(await api.report("start", { ...body, workspace_id: body.workspace_id })),
        },
      ],
    }))
  );

  server.registerTool(
    "sessiontwin_append_steps",
    {
      title: "Append mission steps",
      description:
        "Appends steps to an open mission that this caller registered with sessiontwin_start_cli_mission.",
      annotations: WRITE,
      inputSchema: z.object({
        mission_id: idParam("Mission id, from sessiontwin_list_missions or sessiontwin_start_cli_mission"),
        claim_token: capped(INPUT_LIMITS.claim_token).optional().describe("claim_token from sessiontwin_start_cli_mission; required for a leased (queued) mission"),
        steps: z.array(
          z.object({
            /* The plane's closed vocabulary (`supabase/functions/_shared/
             * step-kind.ts`) minus `completed` and `ledger_head`, which report
             * writes itself. A kind outside it is stored as "note" without an
             * error — this list once offered read/edit/test and lost them that
             * way. Pinned by test/the-mcp-offers-only-step-kinds-the-plane-keeps.test.js. */
            kind: z
              .enum(["think", "plan", "command", "verify", "approval", "note", "refuse", "assistant"])
              .optional(),
            title: capped(INPUT_LIMITS.title).optional(),
            detail: capped(INPUT_LIMITS.step_detail).optional(),
            payload: boundedRecord("Structured step data").optional(),
            /* A STRING: the plane stores String(local_event).slice(0, 120), and
             * morning sends an event type name. Declared as a record it was
             * stored as "[object Object]". */
            local_event: capped(INPUT_LIMITS.local_event).optional().describe("Local event type name, e.g. ToolUse"),
          })
        ).min(1, { message: "at least one step" }).max(INPUT_LIMITS.steps, { message: `at most ${INPUT_LIMITS.steps} steps per call; send the rest in another call` }),
      }),
    },
    withApi(async (api, { mission_id, claim_token, steps }) => ({
      content: [{ type: "text", text: jsonText(await api.report("steps", { mission_id, claim_token, steps })) }],
    }))
  );

  server.registerTool(
    "sessiontwin_close_mission",
    {
      title: "Close mission",
      description: "Closes a mission this caller registered, with its final status and an optional summary. The close cannot be undone. "
        + "Requires the claim_token sessiontwin_start_cli_mission returned.",
      annotations: WRITE,
      inputSchema: z.object({
        mission_id: idParam("Mission id, from sessiontwin_list_missions or sessiontwin_start_cli_mission"),
        /* REQUIRED, because the plane requires it: report `close` answers 400
         * "mission_id and claim_token required" without one. Undeclared, zod
         * stripped it before the handler ran, so no close could ever succeed
         * (audit F178). */
        claim_token: z.string().min(1).max(INPUT_LIMITS.claim_token, { message: `at most ${INPUT_LIMITS.claim_token} characters` }).describe("claim_token from sessiontwin_start_cli_mission"),
        status: z.enum(["completed", "refused", "failed"]).optional(),
        passed: z.boolean().optional(),
        refused: z.boolean().optional(),
        summary: capped(INPUT_LIMITS.text).optional(),
        executor: capped(INPUT_LIMITS.executor).optional(),
        runtime_snapshot: boundedRecord("Runtime details of the closing caller").optional(),
      }),
    },
    withApi(async (api, body) => ({
      content: [{ type: "text", text: jsonText(await api.report("close", body)) }],
    }))
  );

  server.registerTool(
    "sessiontwin_start_cloud_mission",
    {
      title: "Start cloud mission",
      description:
        "Starts a mission run by a SessionTwin cloud worker, optionally against a registered repo. "
        + "Read its progress with sessiontwin_get_mission.",
      annotations: WRITE_OPEN_WORLD,
      inputSchema: z.object({
        goal: z.string().min(1).max(INPUT_LIMITS.text, { message: `at most ${INPUT_LIMITS.text} characters` }),
        workspace_id: workspaceIdParam(),
        repo: capped(INPUT_LIMITS.repo).optional().describe("Registered owner/name"),
        path: capped(INPUT_LIMITS.path).optional().describe("File path in repo for repo missions"),
      }),
    },
    withApi(async (api, { goal, workspace_id, repo, path }) => ({
      content: [
        {
          type: "text",
          text: jsonText(
            await api.chat({
              goal,
              workspace_id: api.workspaceId(workspace_id),
              repo,
              path,
            })
          ),
        },
      ],
    }))
  );

  server.registerTool(
    "sessiontwin_list_repos",
    {
      title: "List registered repos",
      description:
        "Returns the Git repositories registered in the workspace (owner/name). Use it to pick a repo for a mission.",
      annotations: READ,
      inputSchema: z.object({
        workspace_id: workspaceIdParam(),
      }),
    },
    withApi(async (api, { workspace_id }) => ({
      content: [
        {
          type: "text",
          text: jsonText(
            await api.workspace("list_repos", { workspace_id: api.workspaceId(workspace_id) })
          ),
        },
      ],
    }))
  );

  server.registerTool(
    "sessiontwin_register_repo",
    {
      title: "Register repo",
      description:
        "Registers a Git repository (owner/name) in the workspace so missions can work on it. "
        + "Use it only when the workspace owner asks. NOT available to a machine credential "
        + "(refused with reason cli_token_not_owner).",
      annotations: WRITE_OPEN_WORLD,
      inputSchema: z.object({
        workspace_id: workspaceIdParam(),
        full_name: z.string().min(1).max(INPUT_LIMITS.repo, { message: `at most ${INPUT_LIMITS.repo} characters` }).describe("owner/name"),
        connection_id: capped(INPUT_LIMITS.id).optional().describe("Git connection id, if the workspace has more than one"),
        local_hint: capped(INPUT_LIMITS.path).optional().describe("Local checkout path hint"),
      }),
    },
    withApi(async (api, { workspace_id, full_name, connection_id, local_hint }) => ({
      content: [
        {
          type: "text",
          text: jsonText(
            await api.workspace("register_repo", {
              workspace_id: api.workspaceId(workspace_id),
              full_name,
              connection_id,
              local_hint,
            })
          ),
        },
      ],
    }))
  );

  server.registerTool(
    "sessiontwin_answer_approval",
    {
      title: "Answer approval",
      description:
        "Approves or denies a pending mission approval as the workspace owner. Use it only on the owner's explicit answer. "
        + "NOT available to a machine credential (refused with reason cli_token_cannot_answer).",
      annotations: WRITE,
      inputSchema: z.object({
        approval_id: idParam("Approval id (from sessiontwin_get_mission)"),
        answer: z.enum(["approve", "deny"]),
      }),
    },
    withApi(async (api, { approval_id, answer }) => ({
      content: [{ type: "text", text: jsonText(await api.answer({ approval_id, answer })) }],
    }))
  );
}

/**
 * TOOLS LISTED ONLY WHERE THEY CAN SUCCEED.
 *
 * tools/list is what a client (and a connector reviewer) takes as callable.
 * These five have no success path on the Supabase plane or on a dev/loopback
 * base serving this repository's functions: `audit` and `chat` are not edge
 * functions there (client.js refuseIfNotOnPlane), founder_instruct and
 * register_repo are owner-only actions the CLI token is not granted
 * (client.js CLI_TOKEN_REFUSED, and the plane's iam.ts answers 403), and
 * `answer` refuses every machine credential (client.js answer). Their only
 * remaining path is the operator's own session on an explicit base44 base —
 * a retired plane this repository cannot read, so whether it still serves
 * them is UNVERIFIED. They are registered only there.
 *
 * sessiontwin_list_inbox and sessiontwin_route_mission were refused before
 * any request on every base (the plane has neither action) and are no longer
 * registered at all.
 *
 * The plane is read once, when the server is built: per request on HTTP, once
 * per process on stdio — so a stdio server re-pointed to another base by a
 * later `morning link` lists the old plane's tools until it restarts.
 *
 * Defined after the registrations so a reader of this file meets each tool's
 * registration before its name in this list.
 */
export const BASE44_SESSION_ONLY_TOOLS = Object.freeze([
  "sessiontwin_founder_instruct",
  "sessiontwin_audit_ledger",
  "sessiontwin_start_cloud_mission",
  "sessiontwin_register_repo",
  "sessiontwin_answer_approval",
]);

/** Whether a base44-session-only tool can be called with this config. */
export function base44SessionServed(cfg) {
  return cfg.plane === "base44" && cfg.principal !== "oauth";
}

/**
 * THE TOOLS A USER SIGNED IN THROUGH THE OAUTH DOOR CAN CALL — an allowlist,
 * so a tool added later is not listed to them until it is added here on
 * purpose. Each calls only an action in client.js SIGNED_IN_WORKSPACE_ACTIONS /
 * SIGNED_IN_REPORT_ACTIONS. Not listed: start_cli_mission, append_steps and
 * close_mission (the plane gives `report start|steps|close` to a machine
 * credential only — `_shared/done-when.ts` forbidUserJwtMachineMutation), and
 * the five base44-only tools above.
 *
 * Their session is routed only on the Supabase plane (client.js `signedIn`); on
 * any other plane nothing would succeed for them, so nothing is listed.
 */
export const SIGNED_IN_TOOLS = Object.freeze([
  "sessiontwin_link_status",
  "sessiontwin_list_workspaces",
  "sessiontwin_list_missions",
  "sessiontwin_get_mission",
  "sessiontwin_get_brief",
  "sessiontwin_get_os_snapshot",
  "sessiontwin_founder_query",
  "sessiontwin_gmail_status",
  "sessiontwin_list_repos",
]);

/** Whether a tool is listed to a signed-in (OAuth) caller with this config. */
export function signedInServed(cfg, name) {
  return cfg.plane === "supabase" && SIGNED_IN_TOOLS.includes(name);
}
