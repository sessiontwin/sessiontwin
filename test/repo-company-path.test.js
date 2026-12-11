import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  observeRepository,
  codeContextFromObservation,
} from "../base44/shared/repo-observe.js";
import { recommendFormationOrg, approvedHires } from "../base44/shared/formation-recommend.js";
import { readCompanyModel } from "../base44/shared/company-brain.js";
import { buildAgentRecord } from "../base44/shared/hire-agent.js";

describe("repo-observe", () => {
  it("codeContextFromObservation never invents a framework", () => {
    const ctx = codeContextFromObservation({
      code_context_lines: [
        "- Repository — acme/app",
        "- Language — unknown",
        "- Framework — unknown",
      ],
    }, "acme/app");
    assert.equal(ctx.digest, "repo-observed");
    assert.ok(ctx.lines.every((l) => !/next|react|vue/i.test(l) || /unknown/i.test(l)));
  });

  it("observeRepository marks unread contents as unknown (mocked fetch)", async () => {
    const orig = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/languages")) {
        return {
          ok: true,
          json: async () => ({ TypeScript: 1000, JavaScript: 200 }),
        };
      }
      if (u.includes("/contents/package.json")) {
        return {
          ok: true,
          json: async () => ({
            encoding: "base64",
            content: Buffer.from(JSON.stringify({
              dependencies: { next: "14.0.0", react: "18.0.0" },
              scripts: { test: "vitest" },
              devDependencies: { vitest: "1.0.0" },
            })).toString("base64"),
          }),
        };
      }
      return { ok: false, status: 404, text: async () => "" };
    };
    try {
      const obs = await observeRepository("tok", "acme/app", {
        full_name: "acme/app",
        default_branch: "main",
        private: true,
      });
      assert.equal(obs.language, "TypeScript");
      assert.equal(obs.framework, "next");
      assert.equal(obs.has_tests, true);
      assert.ok(obs.facts.every((f) => f.provenance === "observed" || f.provenance === "unknown"));
      assert.match(obs.code_context_lines.join("\n"), /next/);
    } finally {
      globalThis.fetch = orig;
    }
  });
});

describe("repo-observe does not guess a package manager", () => {
  it("a package.json that declares no manager records unknown, not npm (mocked fetch)", async () => {
    const orig = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).includes("/contents/package.json")) {
        return {
          ok: true,
          json: async () => ({
            encoding: "base64",
            content: Buffer.from(JSON.stringify({ dependencies: { react: "18.0.0" } })).toString("base64"),
          }),
        };
      }
      return { ok: false, status: 404, text: async () => "" };
    };
    try {
      const obs = await observeRepository("tok", "acme/yarn-app", { full_name: "acme/yarn-app" });
      assert.equal(obs.framework, "react", "HARNESS: the mocked package.json was not read");
      assert.equal(obs.package_manager, null, `observed package_manager=${JSON.stringify(obs.package_manager)}`);
      const fact = obs.facts.find((f) => f.key === "package_manager");
      assert.equal(fact.provenance, "unknown");
      assert.ok(obs.code_context_lines.includes("- Package manager — unknown"));
    } finally {
      globalThis.fetch = orig;
    }
  });
});

describe("formation uses observed stack", () => {
  it("engineering evidence cites observed language/framework", () => {
    const rec = recommendFormationOrg(
      { workspace: { cli_linked: true, github_connected: true, repos_registered: 1 } },
      [],
      {
        companyName: "Acme",
        defaultRepo: "acme/app",
        repoUnderstanding: {
          language: "TypeScript",
          framework: "next",
          package_manager: "npm",
          has_tests: true,
          code_context: {
            digest: "repo-observed",
            lines: ["- Repository — acme/app", "- Framework — next"],
          },
        },
      },
    );
    const eng = rec.proposals.find((p) => p.department_id === "engineering");
    assert.ok(eng);
    assert.match(eng.evidence, /TypeScript|next/);
    assert.match(eng.primary_mission_goal, /acme\/app/);
    const hire = approvedHires([{ ...eng, approved: true, already_hired: false }])[0];
    assert.equal(hire.repo, "acme/app");
    assert.ok(hire.code_context.lines.some((l) => /Framework — next/.test(l)));
  });
});

describe("Agent persists repo binding", () => {
  it("buildAgentRecord keeps repo and code_context", () => {
    const row = buildAgentRecord({
      workspace: { id: "ws-1", owner_email: "a@b.c", acl_epoch: 0 },
      ownerEmail: "a@b.c",
      members: ["a@b.c"],
      hire: {
        display_name: "Alex",
        role_title: "Engineer",
        department_id: "engineering",
        executor_uri: "cli://claude-code",
        primary_mission_goal: "Ship",
        autonomy_level: "guided",
        repo: "acme/app",
        code_context: { digest: "repo-observed", lines: ["- Repository — acme/app"], shown: 1, node_count: 1 },
      },
    });
    assert.equal(row.repo, "acme/app");
    assert.equal(row.code_context.digest, "repo-observed");
  });
});

describe("Brain reads registered repositories", () => {
  it("names observed stack facts from repositories", () => {
    const model = readCompanyModel({
      snapshot: { objectives: [], agents: [], environments: [], missions: [], judgment: { items: [] } },
      workspace: { id: "ws-1", owner_email: "a@b.c", cli_token_hash: "x" },
      repositories: [{
        id: "r1",
        full_name: "acme/app",
        language: "TypeScript",
        framework: "next",
        package_manager: "npm",
        has_tests: true,
      }],
    });
    const facts = model.beliefs.filter((b) => b.kind === "fact").map((b) => b.statement).join("\n");
    assert.match(facts, /acme\/app/);
    assert.match(facts, /TypeScript|next/);
  });
});
