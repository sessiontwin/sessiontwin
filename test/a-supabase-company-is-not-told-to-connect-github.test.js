/**
 * A Supabase company is not told to connect GitHub.
 *
 * On the Supabase plane `connection_health` answers `github_connected: false`
 * and `gmail_connected: false` for every company, always
 * (`supabase/functions/_shared/connection-health-edge.ts`), and the reply
 * around them says why: `github` and `gmail` are `not_configured`, and
 * `deferred` lists both (`supabase/functions/workspace/index.ts`, the
 * `connection_health` action). `buildFounderNextSuggestions` read only the two
 * false booleans, so on every /os load a fully set-up stranger's first
 * sentence from the rail was "I'd start here: Connect GitHub." — a step the
 * plane cannot offer and the user cannot clear. And because "Register a repository"
 * was nested behind `github_connected`, the one nudge this plane can act on
 * (`register_repo`) could never show.
 *
 * The health here is the plane's own: `workspace` comes from the shipped
 * `buildSupabaseWorkspaceHealth`, and the envelope around it is checked
 * against the `connection_health` reply in the shipped function source, so a
 * fixture that drifted from what the server sends fails here, not silently.
 *
 * The legacy plane sends no deferred marker, and there a missing GitHub
 * connection is still a real next step — that half is held below too.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildFounderNextSuggestions,
  founderChatOpener,
} from "../src/lib/founder-next.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const edge = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/connection-health-edge.ts")).href
);
const WORKSPACE_FN = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");

const NOW = Date.parse("2026-10-08T12:00:00.000Z");
const REPO = "stranger/app";

/** The reply the shipped `connection_health` action sends, around the shipped workspace health. */
function planeHealth(repoCount) {
  const env = {
    label: "stranger-mac",
    machine_fingerprint: `stranger-mac:${REPO}`,
    last_seen_at: new Date(NOW - 15_000).toISOString(),
    tools: ["claude-code"],
  };
  const workspace = edge.buildSupabaseWorkspaceHealth(
    { cli_token_hash: "h", cli_token_prefix: "stw_live" },
    [env],
    repoCount,
    NOW,
    { includePrefix: true, missions: [], missionsTruncated: false },
  );
  return {
    ok: true,
    platform: "supabase",
    workspace,
    machine_tools: edge.machineToolsFromEnvironments([env]),
    github: { status: "not_configured", note: "OAuth deferred — use register_repo" },
    gmail: { status: "not_configured", note: "OAuth deferred" },
    stripe: { status: "not_configured", note: "Checkout deferred" },
    cli: { status: "linked", environments: 1, repositories: repoCount },
    deferred: ["github", "gmail", "stripe"],
  };
}

/** A company with nothing else to say: a live objective and a ready hire. */
const SET_UP = {
  objectives: [{ id: "o1", status: "executing" }],
  agents: [{ id: "a1", hire_phase: "ready" }],
};

const ids = (list) => list.map((s) => s.id);

describe("the fixture is the plane's reply, not a guess at it", () => {
  it("the shipped connection_health action still marks github and gmail deferred and not_configured", () => {
    const at = WORKSPACE_FN.indexOf('if (action === "connection_health")');
    assert.ok(at > 0, "connection_health action not found in supabase/functions/workspace/index.ts");
    const end = WORKSPACE_FN.indexOf("if (action ===", at + 10);
    assert.ok(end > at, "no action follows connection_health; the slice would be the rest of the file");
    const reply = WORKSPACE_FN.slice(at, end);
    assert.match(reply, /deferred:\s*\[\s*"github",\s*"gmail",\s*"stripe"\s*\]/);
    assert.match(reply, /github:\s*\{\s*status:\s*"not_configured"/);
    assert.match(reply, /gmail:\s*\{\s*status:\s*"not_configured"/);
  });

  it("the shipped workspace health answers github and gmail false whatever the company did", () => {
    const w = planeHealth(1).workspace;
    assert.equal(w.github_connected, false);
    assert.equal(w.gmail_connected, false);
    assert.equal(w.cli_linked, true);
    assert.equal(w.worker_online, true);
    assert.equal(w.repos_registered, 1);
  });
});

describe("a fully set-up Supabase company", () => {
  const health = planeHealth(1);
  const list = buildFounderNextSuggestions(SET_UP, health);

  it("is not told to connect GitHub", () => {
    assert.ok(!ids(list).includes("conn:github"), `got ${JSON.stringify(ids(list))}`);
  });

  it("is not told to connect Gmail", () => {
    assert.ok(!ids(list).includes("conn:gmail"), `got ${JSON.stringify(ids(list))}`);
  });

  it("has a registered repo, so is not asked to register one", () => {
    assert.ok(!ids(list).includes("conn:repo"), `got ${JSON.stringify(ids(list))}`);
  });

  it("the rail's first sentence does not say Connect GitHub or Connect Gmail", () => {
    const opener = founderChatOpener(null, list);
    assert.doesNotMatch(opener, /Connect GitHub/i);
    assert.doesNotMatch(opener, /Connect Gmail/i);
  });
});

describe("a Supabase company with no repository registered", () => {
  const list = buildFounderNextSuggestions(SET_UP, planeHealth(0));

  it("is asked to register a repository", () => {
    const repo = list.find((s) => s.id === "conn:repo");
    assert.ok(repo, `got ${JSON.stringify(ids(list))}`);
    assert.equal(repo.label, "Register a repository");
    assert.equal(repo.action.section, "connections");
  });

  it("is not told GitHub is connected, because it is not", () => {
    const repo = list.find((s) => s.id === "conn:repo");
    assert.ok(repo);
    assert.doesNotMatch(repo.why, /GitHub is connected/i);
  });

  it("is not told to connect GitHub or Gmail instead", () => {
    assert.ok(!ids(list).includes("conn:github"), `got ${JSON.stringify(ids(list))}`);
    assert.ok(!ids(list).includes("conn:gmail"), `got ${JSON.stringify(ids(list))}`);
    assert.doesNotMatch(founderChatOpener(null, list), /Connect GitHub/i);
  });
});

describe("either marker alone is enough", () => {
  it("deferred alone, with no per-integration status, still suppresses both nudges", () => {
    const { github, gmail, ...rest } = planeHealth(1);
    void github; void gmail;
    const list = buildFounderNextSuggestions(SET_UP, rest);
    assert.ok(!ids(list).includes("conn:github"));
    assert.ok(!ids(list).includes("conn:gmail"));
  });

  it("not_configured alone, with no deferred list, still suppresses both nudges", () => {
    const { deferred, ...rest } = planeHealth(1);
    void deferred;
    const list = buildFounderNextSuggestions(SET_UP, rest);
    assert.ok(!ids(list).includes("conn:github"));
    assert.ok(!ids(list).includes("conn:gmail"));
  });
});

describe("the legacy plane, which sends no deferred marker, is unchanged", () => {
  const legacy = {
    workspace: {
      cli_linked: true,
      worker_online: true,
      github_connected: false,
      gmail_connected: false,
      repos_registered: 0,
    },
  };

  it("a disconnected GitHub is still a next step, ahead of a repository", () => {
    const list = buildFounderNextSuggestions(SET_UP, legacy);
    assert.ok(ids(list).includes("conn:github"));
    assert.ok(ids(list).includes("conn:gmail"));
    assert.ok(!ids(list).includes("conn:repo"));
  });

  it("a connected GitHub with no repo still asks for one, in the old words", () => {
    const list = buildFounderNextSuggestions(SET_UP, {
      workspace: { ...legacy.workspace, github_connected: true },
    });
    const repo = list.find((s) => s.id === "conn:repo");
    assert.ok(repo);
    assert.match(repo.why, /GitHub is connected/);
  });
});
