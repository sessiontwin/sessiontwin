/**
 * THE REPO STEP STARTS FROM THE FOLDER THEIR MAC CHOSE.
 *
 * No GitHub OAuth serves this plane, so a stranger's repo list is empty and
 * the step opened on a blank owner/name field — even though the helper had
 * just made their pick a folder, and the companion reports that folder's origin.
 * And a folder with no `origin` remote reported its basename, which is not
 * owner/name, so the proposal silently vanished and the worker later sat idle
 * on a repository it could never match (morning/lib/repo.js resolveRepoIdentity).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeRepoIdentity } from "../src/lib/companion-discovery.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOOR = readFileSync(join(ROOT, "src/components/ConnectWorkspacePreview.jsx"), "utf8");

describe("the premise", () => {
  it("an origin-less folder's identity is its basename, and that is not a repo", () => {
    assert.equal(normalizeRepoIdentity("my-app"), "");
    assert.equal(normalizeRepoIdentity("acme/app"), "acme/app");
  });
});

describe("the repo step", () => {
  it("an empty list preselects the Mac's repo instead of a blank field", () => {
    assert.match(DOOR, /else if \(discovery\.repoIdentity\) setSelectedRepo\(discovery\.repoIdentity\);/);
  });
  it("a folder with no origin is named as the reason, with the fix", () => {
    assert.match(DOOR, /\{companion\?\.ok && !discovery\.repoIdentity && \(/);
    assert.match(DOOR, /has no GitHub remote named origin/);
    assert.match(DOOR, /git remote add origin/);
  });
});
