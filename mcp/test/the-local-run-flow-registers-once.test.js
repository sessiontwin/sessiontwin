/**
 * THE LOCAL-RUN FLOW REGISTERS ONE MISSION, NOT TWO.
 *
 * `morning run "<goal>"` registers its own mission with the plane (morning
 * `lib/run.js` → `cloudStart` → report `start`, which calls
 * `reserve_mission_run`), syncs its steps and closes it with its verdict. The
 * MCP's `register_overnight_run` prompt, its server instructions, its README's
 * "Local agent flow" and docs/SUBMISSION.md all told them to call
 * `sessiontwin_start_cli_mission` first and then run plain `morning run`. That is
 * two `start`s for one task: two of their three free runs, and an orphan mission
 * that nobody ever closes.
 *
 * `sessiontwin_start_cli_mission` stays, for a caller that reports its own steps
 * and closes the mission itself. This file fails the day any of those texts puts
 * an MCP-side registration (start / append / close, or "register a CLI
 * mission") in the same flow as a plain `morning run` again — and the day any
 * of them offers start_cli_mission as a way to start a mission without, in the
 * same flow, the self-report cycle it belongs to (append_steps and
 * close_mission). A refusal that said "start with sessiontwin_start_cli_mission
 * instead" sent a stranger to reserve a run for a mission no agent runs.
 *
 * The prompt, the server instructions and the tool descriptions are read from
 * the real server over an in-memory transport, not grepped out of the source,
 * so an interpolated or reworded string is what is graded.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createSessionTwinMcpServer } from "../src/server.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MCP = join(HERE, "..");
const README = join(MCP, "README.md");
const SUBMISSION = join(MCP, "docs", "SUBMISSION.md");

const GOAL = "fix the flaky checkout test";

/** A plain local run: `morning run`, with or without a goal after it. */
const MORNING_RUN = /\bmorning run\b/;
/** Anything that registers or drives a mission from the MCP side. */
const MCP_REGISTRATION = /start_cli_mission|append_steps|close_mission|register (?:a|the|an overnight) CLI mission/i;

/** A mention of the self-reporting registration tool. */
const START_CLI = /start_cli_mission/;
/** The self-report cycle start_cli_mission belongs to. */
const SELF_REPORT = [/append_steps/, /close_mission/];

/**
 * Split text into flows: paragraphs separated by blank lines, with a fenced
 * code block kept whole (a blank line inside one does not end the flow). A
 * markdown table row is its own flow: each row describes one tool, and two
 * rows of a table are not one set of instructions.
 */
function flows(text) {
  const out = [];
  let cur = [];
  let fenced = false;
  const flush = () => {
    if (cur.length) out.push(cur.join("\n"));
    cur = [];
  };
  for (const line of String(text).split("\n")) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (!fenced && line.trim() === "") {
      flush();
    } else if (!fenced && /^\s*\|/.test(line)) {
      flush();
      out.push(line);
    } else {
      cur.push(line);
    }
  }
  flush();
  return out;
}

function pairsBoth(flow) {
  return MORNING_RUN.test(flow) && MCP_REGISTRATION.test(flow);
}

function offending(label, text) {
  return flows(text)
    .filter(pairsBoth)
    .map((f) => `${label}:\n${f}`);
}

/** Flows that offer start_cli_mission without the self-report cycle beside it. */
function startCliOutOfCycle(label, text) {
  return flows(text)
    .filter((f) => START_CLI.test(f) && !SELF_REPORT.every((re) => re.test(f)))
    .map((f) => `${label}:\n${f}`);
}

/**
 * The two tools that ARE the self-report cycle may name the start that issued
 * their claim_token; every other text that names start_cli_mission must name
 * the cycle too.
 */
const CYCLE_TOOLS = new Set(["sessiontwin_append_steps", "sessiontwin_close_mission"]);

let tmpHome;
let saved;
let client;
let server;
let promptText;
let instructions;
let tools;

before(async () => {
  /* Nothing here reaches a plane, but loadConfig reads ~/.morning: never the real one. */
  tmpHome = mkdtempSync(join(tmpdir(), "mcp-local-run-once-"));
  saved = { HOME: process.env.HOME, MORNING_HOME: process.env.MORNING_HOME };
  process.env.HOME = tmpHome;
  process.env.MORNING_HOME = join(tmpHome, ".morning");

  server = createSessionTwinMcpServer();
  client = new Client({ name: "local-run-once-test", version: "0.0.0" });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverT), client.connect(clientT)]);

  const prompt = await client.getPrompt({ name: "register_overnight_run", arguments: { goal: GOAL } });
  promptText = prompt.messages.map((m) => m.content?.text || "").join("\n");
  instructions = client.getInstructions() || "";
  tools = (await client.listTools()).tools;
});

after(async () => {
  await client?.close();
  await server?.close();
  for (const [k, v] of Object.entries(saved || {})) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (tmpHome) rmSync(tmpHome, { recursive: true, force: true });
});

describe("the detector is a detector (it would have caught the old texts)", () => {
  test("the old prompt's flow pairs both and is flagged", () => {
    const old = `1. sessiontwin_link_status — confirm CLI token
2. sessiontwin_start_cli_mission with this goal — keep the mission_id and claim_token it returns
3. Tell me to run locally: morning run "x"
4. After run, I will sync steps with sessiontwin_append_steps and close with sessiontwin_close_mission`;
    assert.equal(offending("old prompt", old).length, 1);
  });

  test("the old SUBMISSION line, which never names the tool, is flagged", () => {
    const old = "3. **Register overnight run** — Use `register_overnight_run` to register a CLI mission goal; user runs `morning run` locally, then Claude syncs with `sessiontwin_append_steps`.";
    assert.equal(offending("old submission", old).length, 1);
  });

  test("a fenced block with a blank line inside is still one flow", () => {
    const old = "```\nsessiontwin_start_cli_mission { goal }\n\nmorning run \"g\"\n```";
    assert.equal(offending("fenced", old).length, 1);
  });

  test("the two halves in separate paragraphs are not one flow", () => {
    assert.equal(offending("split", "morning run \"g\"\n\nsessiontwin_start_cli_mission { goal }").length, 0);
  });

  test("the old README table row, which paired both in one row, is flagged", () => {
    const old = "| Tool | Auth | Purpose |\n|------|------|---------|\n| `sessiontwin_start_cli_mission` | CLI | Register local `morning run` |";
    assert.equal(offending("old row", old).length, 1);
  });

  test("two rows of one table are two flows", () => {
    const rows = "| `sessiontwin_start_cli_mission` | CLI | x |\n| `sessiontwin_start_cloud_mission` | — | run `morning run` |";
    assert.equal(offending("rows", rows).length, 0);
    assert.equal(flows(rows).length, 2);
  });

  test("the old route_mission refusal, which offered start_cli_mission alone, is flagged", () => {
    const old = "Preview a routing manifest. NOT served by the SessionTwin control plane — refused here, before any request, with reason action_not_on_plane. Start the mission with sessiontwin_start_cli_mission instead.";
    assert.equal(startCliOutOfCycle("old route", old).length, 1);
  });

  test("the old README refusal rows, which offered start_cli_mission alone, are flagged", () => {
    const old = [
      "| `sessiontwin_start_cloud_mission` | — | **Refused** on the Supabase plane (`function_not_on_plane`): use `sessiontwin_start_cli_mission` |",
      "| `sessiontwin_route_mission` | — | **Refused** (`action_not_on_plane`): the plane has no routing preview. Start with `sessiontwin_start_cli_mission` |",
    ].join("\n");
    assert.equal(startCliOutOfCycle("old rows", old).length, 2);
  });

  test("start_cli_mission named with its whole self-report cycle is not flagged", () => {
    const ok = "register with sessiontwin_start_cli_mission, push steps with sessiontwin_append_steps, close with sessiontwin_close_mission";
    assert.equal(startCliOutOfCycle("cycle", ok).length, 0);
    assert.equal(startCliOutOfCycle("half", "sessiontwin_start_cli_mission then sessiontwin_append_steps").length, 1);
  });
});

describe("register_overnight_run: one local run, read back with get_mission", () => {
  test("the prompt rendered (not vacuous)", () => {
    assert.ok(promptText.includes(GOAL), `prompt did not carry the goal:\n${promptText}`);
  });

  test("it names `morning run` with their goal", () => {
    assert.ok(promptText.includes(`morning run "${GOAL}"`), `prompt does not name morning run "<goal>":\n${promptText}`);
  });

  test("it reads the result back with sessiontwin_get_mission", () => {
    assert.match(promptText, /sessiontwin_get_mission/);
  });

  test("it registers nothing from the MCP side", () => {
    assert.doesNotMatch(promptText, MCP_REGISTRATION, `the local-run prompt still registers from the MCP:\n${promptText}`);
  });

  test("no flow in it pairs an MCP registration with `morning run`", () => {
    assert.deepEqual(offending("prompt", promptText), []);
  });
});

describe("server instructions", () => {
  test("they were read (not vacuous) and still describe local runs", () => {
    assert.match(instructions, MORNING_RUN, "server instructions no longer mention `morning run` — this file would pass vacuously");
  });

  test("the local-run paragraph names get_mission to read the result back", () => {
    const local = flows(instructions).filter((f) => MORNING_RUN.test(f));
    assert.ok(local.some((f) => /sessiontwin_get_mission/.test(f)), `no local-run paragraph names sessiontwin_get_mission:\n${local.join("\n---\n")}`);
  });

  test("no paragraph pairs an MCP registration with `morning run`", () => {
    assert.deepEqual(offending("server instructions", instructions), []);
  });
});

describe("tool descriptions", () => {
  test("start_cli_mission is still offered", () => {
    assert.ok(tools.some((t) => t.name === "sessiontwin_start_cli_mission"), "sessiontwin_start_cli_mission disappeared — it stays, for self-reporting callers");
  });

  test("start_cli_mission is described for a caller that closes its own mission", () => {
    const d = tools.find((t) => t.name === "sessiontwin_start_cli_mission")?.description || "";
    assert.match(d, /sessiontwin_append_steps/);
    assert.match(d, /sessiontwin_close_mission/);
  });

  test("no tool description pairs an MCP registration with `morning run`", () => {
    const bad = tools.flatMap((t) => offending(`tool ${t.name}`, t.description || ""));
    assert.deepEqual(bad, []);
  });

  test("the cycle-tool exemption is not vacuous: both cycle tools exist", () => {
    for (const name of CYCLE_TOOLS) assert.ok(tools.some((t) => t.name === name), `${name} is gone`);
  });

  test("no other tool description offers start_cli_mission outside its self-report cycle", () => {
    const bad = tools
      .filter((t) => !CYCLE_TOOLS.has(t.name))
      .flatMap((t) => startCliOutOfCycle(`tool ${t.name}`, t.description || ""));
    assert.deepEqual(bad, []);
  });
});

describe("start_cli_mission is offered only with its self-report cycle", () => {
  test("the prompt", () => {
    assert.deepEqual(startCliOutOfCycle("prompt", promptText), []);
  });

  test("the server instructions", () => {
    assert.deepEqual(startCliOutOfCycle("server instructions", instructions), []);
  });

  test("README.md", () => {
    assert.deepEqual(startCliOutOfCycle("README.md", readFileSync(README, "utf8")), []);
  });

  test("docs/SUBMISSION.md", () => {
    assert.deepEqual(startCliOutOfCycle("docs/SUBMISSION.md", readFileSync(SUBMISSION, "utf8")), []);
  });
});

describe("docs", () => {
  const readme = readFileSync(README, "utf8");
  const submission = readFileSync(SUBMISSION, "utf8");

  test("both docs still talk about `morning run` (not vacuous)", () => {
    assert.match(readme, MORNING_RUN);
    assert.match(submission, MORNING_RUN);
  });

  test("README: no flow pairs an MCP registration with `morning run`", () => {
    assert.deepEqual(offending("README.md", readme), []);
  });

  test("README 'Local agent flow' runs `morning run` and reads back with get_mission", () => {
    const m = readme.match(/^## Local agent flow\n([\s\S]*?)(?=^## )/m);
    assert.ok(m, "README has no '## Local agent flow' section");
    /* The flow itself, not the section: a later line about cloud missions
     * also names get_mission, and on the base that made this pass vacuously. */
    const fence = m[1].match(/```[^\n]*\n([\s\S]*?)```/);
    assert.ok(fence, "'Local agent flow' has no fenced flow");
    assert.match(fence[1], MORNING_RUN);
    assert.match(fence[1], /sessiontwin_get_mission/);
    assert.ok(
      fence[1].indexOf("sessiontwin_get_mission") > fence[1].search(MORNING_RUN),
      `get_mission must read the run back, after it:\n${fence[1]}`
    );
  });

  test("SUBMISSION: no flow pairs an MCP registration with `morning run`", () => {
    assert.deepEqual(offending("docs/SUBMISSION.md", submission), []);
  });
});
