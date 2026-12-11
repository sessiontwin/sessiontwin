import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { isRepoAllowed } from "../base44/shared/github-allow.js";

const ENV_KEYS = ["GITHUB_ALLOWED_REPOS", "ALLOW_ANY_GITHUB_REPO"];
const saved = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

test("deny by default", () => {
  assert.equal(isRepoAllowed("owner/repo"), false);
  assert.equal(isRepoAllowed(""), false);
});

test("allowlist works", () => {
  process.env.GITHUB_ALLOWED_REPOS = "Acme/App, other/thing";
  assert.equal(isRepoAllowed("acme/app"), true);
  assert.equal(isRepoAllowed("other/thing"), true);
  assert.equal(isRepoAllowed("evil/other"), false);
});

test("ALLOW_ANY_GITHUB_REPO=1 allows", () => {
  process.env.ALLOW_ANY_GITHUB_REPO = "1";
  assert.equal(isRepoAllowed("any/repo"), true);
});
