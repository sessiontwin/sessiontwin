/**
 * A PROMPT NAMES NO TOOL THE PLANE REFUSES.
 *
 * `approve_from_phone` told Claude, for a founder away from their laptop:
 * "If approval pending, explain risk in one sentence and wait for my
 * approve/deny", then "If completed, sessiontwin_audit_ledger and summarize
 * pass/fail". On the Supabase plane — the default plane — the only way Claude
 * could act on their approve/deny is `sessiontwin_answer_approval`, which the
 * client refuses before any request (`cli_token_cannot_answer`), and
 * `sessiontwin_audit_ledger` is refused the same way (`function_not_on_plane`).
 * So the mobile approval flow led them into two guaranteed refusals and failed
 * the "proof" step it advertised. `overnight_review` offered the same audit.
 *
 * This file renders every registered prompt through
 * `registerSessionTwinPrompts` on a real McpServer, over an in-memory
 * transport, and fails when a prompt's text, title or description names a tool
 * the client refuses on the Supabase plane whatever credential it holds. The
 * refused set is not taken on trust: each tool in it is driven through the
 * real server under three credential shapes, with `fetch` replaced by a
 * recorder, and must come back an error before any request is made. A tool
 * that the plane starts serving fails that row, and leaves the set.
 *
 * Nothing here reaches a network, the real ~/.morning or the login Keychain:
 * HOME and MORNING_HOME are a temp directory and MORNING_CREDENTIAL_STORE=file.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { registerSessionTwinPrompts } from "../src/resources.js";
import { createSessionTwinMcpServer } from "../src/server.js";
import * as toolsModule from "../src/tools.js";

/** Refused by the client on the Supabase plane before any request, for every credential. */
const REFUSED_BY_CLIENT = [
  "sessiontwin_answer_approval",   // client.answer → cli_token_cannot_answer
  "sessiontwin_audit_ledger",      // client.audit → refuseIfNotOnPlane("audit")
  "sessiontwin_start_cloud_mission", // client.chat → refuseIfNotOnPlane("chat")
];
/* Refused on every base (the plane has neither action), so no longer registered at all. */
const REFUSED_BY_TOOLS = ["sessiontwin_list_inbox", "sessiontwin_route_mission"];
/* Owner-only actions the CLI token is not granted (client.js CLI_TOKEN_REFUSED). */
const REFUSED_FOR_MACHINE = ["sessiontwin_founder_instruct", "sessiontwin_register_repo"];
const REFUSED = [...new Set([...REFUSED_BY_CLIENT, ...REFUSED_BY_TOOLS, ...REFUSED_FOR_MACHINE])];

/** Minimal valid arguments for each refused tool, so a schema error cannot pass for a refusal. */
const ARGS = {
  sessiontwin_answer_approval: { approval_id: "appr-fixture-1", answer: "approve" },
  sessiontwin_audit_ledger: { mission_id: "mission-fixture-1" },
  sessiontwin_start_cloud_mission: { goal: "fixture goal", workspace_id: "ws-fixture-1" },
  sessiontwin_list_inbox: {},
  sessiontwin_route_mission: { goal: "fixture goal" },
};


const MISSION_ID = "mission-fixture-7f3a";
const PROMPT_ARGS = { mission_id: MISSION_ID, workspace_id: "ws-fixture-1", goal: "fix the flaky test", repo: "acme/app" };

/** A refused tool is named by its full name, or by its bare suffix (`audit_ledger`). */
function namedRefused(text) {
  const s = String(text || "");
  return REFUSED.filter((name) => {
    const bare = name.replace(/^sessiontwin_/, "");
    return new RegExp(`\\b(?:sessiontwin_)?${bare}\\b`).test(s);
  });
}

/** An instruction to wait for their approve/deny — which Claude cannot carry out. */
const WAITS_FOR_AN_ANSWER = /\bwait\b[^.\n]{0,40}\b(?:approve|deny|answer|approval|decision)\b/i;

/** Query keys that carry a credential or an identifier. */
const SECRET_OR_ID_KEY = /(?:^|_)(?:id|ids|mission|approval|workspace|token|claim|key|secret|code|session|auth)(?:$|_)/i;

function urlsIn(text) {
  return [...String(text || "").matchAll(/https?:\/\/[^\s)<>"'`]+/g)].map((m) => m[0].replace(/[.,;:]+$/, ""));
}

/** URLs whose query string carries a token or an id (by key, or by the mission id's value). */
function leakyUrls(text) {
  return urlsIn(text).filter((raw) => {
    let u;
    try { u = new URL(raw); } catch { return true; }
    if (raw.includes(MISSION_ID) || raw.includes("<id>") || raw.includes("{")) return true;
    for (const [k, v] of u.searchParams) {
      if (SECRET_OR_ID_KEY.test(k)) return true;
      if (/^(?:stwin_|stsa_|eyJ)/.test(v)) return true;
    }
    return false;
  });
}

const ENV_KEYS = [
  "HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE",
  "STWIN_API_BASE", "STWIN_TOKEN", "STWIN_ACCESS_TOKEN", "STWIN_WORKSPACE_ID",
  "STWIN_OFFICE_URL",
];

/** The office these renders name. Not the hosted product's: there is no built-in office. */
const OFFICE = "https://office.example.test";

/** Render every registered prompt on a fresh prompts-only server. */
async function renderPrompts() {
  const server = new McpServer({ name: "prompts-under-test", version: "0.0.0" }, { capabilities: { prompts: {} } });
  registerSessionTwinPrompts(server);
  const client = new Client({ name: "prompt-refused-test", version: "0.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  const out = [];
  try {
    const { prompts } = await client.listPrompts();
    for (const p of prompts) {
      const args = {};
      for (const a of p.arguments || []) args[a.name] = PROMPT_ARGS[a.name] ?? `fixture-${a.name}`;
      const got = await client.getPrompt({ name: p.name, arguments: args });
      const text = got.messages.map((m) => m.content?.text || "").join("\n");
      out.push({ name: p.name, title: p.title || "", description: p.description || "", text });
    }
  } finally {
    await client.close();
    await server.close();
  }
  return out;
}

let tmpHome;
let savedEnv;
let savedFetch;
let promptClient;
let promptServer;
let rendered = []; // { name, title, description, text }
let instructions = "";

before(async () => {
  tmpHome = mkdtempSync(join(tmpdir(), "mcp-prompt-refused-"));
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.HOME = tmpHome;
  process.env.MORNING_HOME = join(tmpHome, ".morning");
  process.env.MORNING_CREDENTIAL_STORE = "file";
  for (const k of ["STWIN_API_BASE", "STWIN_TOKEN", "STWIN_ACCESS_TOKEN", "STWIN_WORKSPACE_ID"]) delete process.env[k];
  process.env.STWIN_OFFICE_URL = OFFICE;

  savedFetch = globalThis.fetch;

  /* Prompts only: a bare McpServer with nothing but registerSessionTwinPrompts. */
  promptServer = new McpServer({ name: "prompts-under-test", version: "0.0.0" }, { capabilities: { prompts: {} } });
  registerSessionTwinPrompts(promptServer);
  promptClient = new Client({ name: "prompt-refused-test", version: "0.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([promptServer.connect(st), promptClient.connect(ct)]);

  const { prompts } = await promptClient.listPrompts();
  for (const p of prompts) {
    const args = {};
    for (const a of p.arguments || []) args[a.name] = PROMPT_ARGS[a.name] ?? `fixture-${a.name}`;
    const got = await promptClient.getPrompt({ name: p.name, arguments: args });
    const text = got.messages.map((m) => m.content?.text || "").join("\n");
    rendered.push({ name: p.name, title: p.title || "", description: p.description || "", text });
  }

  /* The server instructions, from the real server. */
  const full = createSessionTwinMcpServer();
  const c = new Client({ name: "instructions-reader", version: "0.0.0" });
  const [ct2, st2] = InMemoryTransport.createLinkedPair();
  await Promise.all([full.connect(st2), c.connect(ct2)]);
  instructions = c.getInstructions() || "";
  await c.close();
  await full.close();
});

after(async () => {
  globalThis.fetch = savedFetch;
  await promptClient?.close();
  await promptServer?.close();
  for (const [k, v] of Object.entries(savedEnv || {})) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (tmpHome) rmSync(tmpHome, { recursive: true, force: true });
});

describe("the refused set is measured, not assumed", () => {
  test("the tool layer's base44-only list covers every tool refused on the Supabase plane", () => {
    for (const name of [...REFUSED_BY_CLIENT, ...REFUSED_FOR_MACHINE]) {
      assert.ok(toolsModule.BASE44_SESSION_ONLY_TOOLS.includes(name), `${name} is not gated to the base44 session plane`);
    }
  });

  const CREDENTIALS = {
    "no credential": {},
    "a linked CLI token": { STWIN_TOKEN: "stwin_fixture_not_a_real_token", STWIN_WORKSPACE_ID: "ws-fixture-1" },
    "a browser session only": { STWIN_ACCESS_TOKEN: "fixture-session-not-a-jwt", STWIN_WORKSPACE_ID: "ws-fixture-1" },
  };

  for (const [shape, env] of Object.entries(CREDENTIALS)) {
    test(`with ${shape}, no refused tool is listed on the Supabase plane, and a call to one reaches no network`, async () => {
      for (const k of ["STWIN_API_BASE", "STWIN_TOKEN", "STWIN_ACCESS_TOKEN", "STWIN_WORKSPACE_ID"]) delete process.env[k];
      Object.assign(process.env, env);
      const calls = [];
      globalThis.fetch = async (url) => {
        calls.push(String(url));
        throw new Error(`no network in this test: ${url}`);
      };
      const server = createSessionTwinMcpServer();
      const client = new Client({ name: "refusal-prober", version: "0.0.0" });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      try {
        await Promise.all([server.connect(st), client.connect(ct)]);
        const listed = new Set((await client.listTools()).tools.map((t) => t.name));
        assert.ok(listed.has("sessiontwin_get_mission"), "tools/list is empty — this row would pass vacuously");
        for (const name of REFUSED) {
          assert.equal(listed.has(name), false, `${name} is listed on the Supabase plane, where it can never succeed (${shape})`);
          const r = await client.callTool({ name, arguments: ARGS[name] ?? {} }).catch((e) => ({ isError: true, content: [{ text: String(e?.message || e) }] }));
          assert.equal(r.isError, true, `${name} was answered with ${shape}`);
        }
        assert.deepEqual(calls, [], `a refused tool reached the network with ${shape}`);
      } finally {
        globalThis.fetch = savedFetch;
        await client.close();
        await server.close();
        for (const k of Object.keys(env)) delete process.env[k];
      }
    });
  }
});

describe("the detector is a detector", () => {
  test("the old approve_from_phone text is flagged on both counts", () => {
    const old = `I'm away from my laptop. Mission id: x.
1. sessiontwin_get_mission — show last steps and any open approval
2. If approval pending, explain risk in one sentence and wait for my approve/deny
3. If completed, sessiontwin_audit_ledger and summarize pass/fail`;
    assert.deepEqual(namedRefused(old), ["sessiontwin_audit_ledger"]);
    assert.match(old, WAITS_FOR_AN_ANSWER);
  });

  test("a bare suffix is a name too", () => {
    assert.deepEqual(namedRefused("then call answer_approval with approve"), ["sessiontwin_answer_approval"]);
  });

  test("a link that carries an id or a token is flagged; a bare one is not", () => {
    assert.equal(leakyUrls(`https://sessiontwin.ai/os?view=mission&id=${MISSION_ID}`).length, 1);
    assert.equal(leakyUrls("https://sessiontwin.ai/app?mission=<id>").length, 1);
    assert.equal(leakyUrls("https://sessiontwin.ai/os?token=stwin_abc").length, 1);
    assert.equal(leakyUrls("https://sessiontwin.ai/os?view=needs-you").length, 0);
    assert.equal(leakyUrls("https://sessiontwin.ai/os").length, 0);
  });
});

describe("every registered prompt", () => {
  test("rendered (not vacuous)", () => {
    const names = rendered.map((p) => p.name);
    for (const n of ["approve_from_phone", "overnight_review", "register_overnight_run"]) {
      assert.ok(names.includes(n), `prompt ${n} was not rendered; got ${names.join(", ")}`);
    }
    for (const p of rendered) assert.ok(p.text.length > 40, `prompt ${p.name} rendered empty`);
  });

  test("names no tool the client refuses on the Supabase plane", () => {
    const bad = rendered
      .map((p) => ({ name: p.name, hits: namedRefused(`${p.title}\n${p.description}\n${p.text}`) }))
      .filter((r) => r.hits.length);
    assert.deepEqual(bad, [], bad.map((r) => `${r.name} names ${r.hits.join(", ")}`).join("; "));
  });

  test("never tells Claude to wait for an approve/deny it cannot carry out", () => {
    const bad = rendered.filter((p) => WAITS_FOR_AN_ANSWER.test(p.text)).map((p) => p.name);
    assert.deepEqual(bad, []);
  });
});

describe("approve_from_phone", () => {
  const get = () => rendered.find((p) => p.name === "approve_from_phone");

  test("reads the mission with sessiontwin_get_mission", () => {
    assert.match(get().text, /sessiontwin_get_mission/);
    assert.ok(get().text.includes(MISSION_ID), "the mission id the user gave is not in the prompt");
  });

  test("tells their where to answer: Needs You in the office STWIN_OFFICE_URL names", () => {
    assert.match(get().text, /Needs You/);
    assert.ok(urlsIn(get().text).some((u) => new URL(u).origin === OFFICE),
      `no ${OFFICE} link in:\n${get().text}`);
  });

  test("its links carry no token and no id", () => {
    assert.deepEqual(leakyUrls(get().text), []);
  });

  test("its proof step is the mission's own verdict, from get_mission", () => {
    assert.match(get().text, /verdict/i);
  });

  test("its description promises no persona or future date", () => {
    assert.doesNotMatch(`${get().title}\n${get().description}`, /Maor|20\d\d/);
  });
});

describe("overnight_review", () => {
  const get = () => rendered.find((p) => p.name === "overnight_review");

  test("its proof step is sessiontwin_get_mission's verdict and steps", () => {
    assert.match(get().text, /sessiontwin_get_mission/);
    assert.match(get().text, /verdict/i);
  });

  test("its links carry no token and no id", () => {
    assert.deepEqual(leakyUrls(get().text), []);
  });
});

describe("with no STWIN_OFFICE_URL there is no office address at all", () => {
  /* A self-hosted MCP without the setting must not send its founder to
   * somebody else's office. Before 2026-10-24 every prompt hard-coded the
   * hosted product's address, and this row would have listed it. */
  let bare = [];
  before(async () => {
    const saved = process.env.STWIN_OFFICE_URL;
    delete process.env.STWIN_OFFICE_URL;
    try {
      bare = await renderPrompts();
    } finally {
      if (saved === undefined) delete process.env.STWIN_OFFICE_URL;
      else process.env.STWIN_OFFICE_URL = saved;
    }
  });

  test("rendered (not vacuous)", () => {
    assert.ok(bare.find((p) => p.name === "approve_from_phone"), "approve_from_phone was not rendered without the setting");
  });

  test("no prompt carries any absolute link, and the gap is said", () => {
    const linked = bare.map((p) => ({ name: p.name, urls: urlsIn(`${p.description}\n${p.text}`) })).filter((r) => r.urls.length);
    assert.deepEqual(linked, [], linked.map((r) => `${r.name}: ${r.urls.join(", ")}`).join("; "));
    const phone = bare.find((p) => p.name === "approve_from_phone").text;
    assert.match(phone, /\/os\?view=needs-you/);
    assert.match(phone, /no STWIN_OFFICE_URL/);
  });

  test("the same prompts DO link once the setting is there (the row above can fail)", () => {
    assert.ok(urlsIn(rendered.find((p) => p.name === "approve_from_phone").text).length > 0);
  });
});

describe("server instructions", () => {
  test("were read (not vacuous)", () => {
    assert.match(instructions, /SessionTwin MCP/);
  });

  test("every line that names a refused tool says it is refused, or base44-only", () => {
    const bad = instructions
      .split("\n")
      .filter((line) => namedRefused(line).length)
      .filter((line) => !/refused|not on the Supabase plane|base44 only|base44-only/i.test(line));
    assert.deepEqual(bad, []);
  });
});
