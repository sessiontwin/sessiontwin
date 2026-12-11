import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRemoteUrl, resolveRepoIdentity } from "../lib/repo.js";

test("parseRemoteUrl normalizes GitHub URLs", () => {
  assert.equal(parseRemoteUrl("https://github.com/sessiontwin/demo.git"), "sessiontwin/demo");
  assert.equal(parseRemoteUrl("git@github.com:sessiontwin/demo.git"), "sessiontwin/demo");
});

test("resolveRepoIdentity reads git remote origin", () => {
  const dir = mkdtempSync(join(tmpdir(), "morning-git-"));
  try {
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/widget.git"], {
      cwd: dir,
      stdio: "ignore",
    });
    assert.equal(resolveRepoIdentity(dir), "acme/widget");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveRepoIdentity falls back to basename without remote", () => {
  const dir = mkdtempSync(join(tmpdir(), "morning-nogit-"));
  try {
    mkdirSync(join(dir, "my-project"));
    assert.equal(resolveRepoIdentity(join(dir, "my-project")), "my-project");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
