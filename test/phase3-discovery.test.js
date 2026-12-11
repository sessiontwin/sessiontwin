/**
 * Phase 3 — PATH + git origin are proposals.
 * Cursor.app / PATH never becomes Connected. No credential scrape.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packagePath } from "../bin/packages.mjs";
import {
  classifyCompanionTool,
  companionDiscovery,
  matchGithubRepo,
  normalizeRepoIdentity,
} from "../src/lib/companion-discovery.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const parent = join(root, "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const readParent = (rel) => readFileSync(join(parent, rel), "utf8");

describe("Phase 3 companion discovery", () => {
  it("normalizes owner/name and rejects paths", () => {
    assert.equal(normalizeRepoIdentity("Acme/App"), "acme/app");
    assert.equal(normalizeRepoIdentity("/Users/me/app"), "");
    assert.equal(normalizeRepoIdentity("just-a-folder"), "");
    assert.equal(normalizeRepoIdentity("git@github.com:acme/app"), "");
  });

  it("matches a GitHub list row without registering", () => {
    const hit = matchGithubRepo(
      [{ full_name: "acme/app" }, { full_name: "acme/other" }],
      "Acme/App",
    );
    assert.equal(hit.full_name, "acme/app");
    assert.equal(matchGithubRepo([{ full_name: "acme/other" }], "acme/app"), null);
  });

  it("Cursor on PATH is Blocked — never Connected, even if Cursor.app exists", () => {
    const row = classifyCompanionTool("cli://cursor");
    assert.equal(row.status, "blocked");
    assert.equal(row.pill, "Blocked");
    assert.notEqual(row.pill, "Connected");
    assert.doesNotMatch(row.detail, /\bConnected\b/);
    const d = companionDiscovery({
      ok: true,
      tools: ["cli://cursor"],
      repo_identity: "acme/app",
      cursor_app: true,
    });
    assert.equal(d.cursorSeen, true);
    assert.equal(d.proposals[0].status, "blocked");
    assert.equal(d.proposals.some((p) => /connected/i.test(p.pill)), false);
  });

  it("Claude is Ready; Codex/Gemini stay ungoverned", () => {
    const d = companionDiscovery({
      ok: true,
      tools: ["cli://claude-code", "cli://codex", "cli://gemini"],
      repo_identity: "acme/app",
    });
    assert.equal(d.claudeReady, true);
    assert.equal(d.proposals.find((p) => p.id === "claude-code").pill, "Ready");
    assert.equal(d.proposals.find((p) => p.id === "codex").status, "ungoverned");
    assert.equal(d.proposals.find((p) => p.id === "gemini").status, "ungoverned");
  });

  it("door shows proposals and never Cursor Connected", () => {
    const door = read("src/components/ConnectWorkspacePreview.jsx");
    assert.match(door, /companionDiscovery/);
    assert.match(door, /matchGithubRepo/);
    assert.match(door, /Proposal from this machine/);
    assert.match(door, /Not registered until you confirm/);
    assert.match(door, /Use proposed repo/);
    assert.doesNotMatch(door, /Cursor Connected/);
    assert.doesNotMatch(door, /Cursor\.app/);
    assert.doesNotMatch(door, /startMachineMission/);
  });

  it("companion and helper do not scrape credentials", (t) => {
    const companionPath = packagePath("morning", "lib", "companion.js");
    const helperPath = join(parent, "helpers/macos/connect.sh");
    if (!existsSync(companionPath) || !existsSync(helperPath)) {
      t.skip(
        "packages/morning/lib/companion.js and/or the parent workspace's helpers/macos/connect.sh "
        + "absent — helpers/ is a folder of the private workspace, not of this repository; this "
        + "guard only runs inside the workspace folder, not a clean checkout of "
        + "sessiontwin alone",
      );
      return;
    }
    const companion = readFileSync(companionPath, "utf8");
    const helper = readParent("helpers/macos/connect.sh");
    const scrape = /find-generic-password|gh auth token|credentials\.json|process\.env\.GITHUB_TOKEN|readFileSync\([^)]*\.env/i;
    assert.doesNotMatch(companion, scrape);
    assert.doesNotMatch(helper, scrape);
    assert.match(companion, /resolveRepoIdentity/);
    assert.match(companion, /detectWorkerTools/);
  });
});
