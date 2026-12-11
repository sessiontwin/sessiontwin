// Connecting a repository must produce a company, not a routing string.
//
// Found 2026-08-22 by audit. On the live plane `register_repo` inserted a
// workspace id, a full name, a default branch and a status — nothing else. It
// never fetched the repository, never read a file, never derived a stack.
// `observeRepository` existed only under base44/, and the onboarding page read
// `repository.language / .framework / .package_manager` back and found them
// permanently undefined while its button said "Register + observe".
//
// Everything downstream begins here: a Super Agent that understands the company,
// an employee carrying real code context, a plan grounded in the actual stack. A
// company that is a name cannot be understood by anything.
//
// These tests hold the port honest in the two ways it can rot: by drifting from
// the base44 observer it mirrors, and by guessing when it cannot observe.

import { test } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  frameworkFromDeps, packageManagerFrom, hasTestsFrom,
} from "../functions/_shared/repo-observe-edge.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const JS_OBSERVER = readFileSync(join(ROOT, "base44/shared/repo-observe.js"), "utf8");
const EDGE = readFileSync(join(ROOT, "supabase/functions/_shared/repo-observe-edge.ts"), "utf8");
const HANDLER = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");
const SNAPSHOT = readFileSync(join(ROOT, "supabase/functions/_shared/os-snapshot.ts"), "utf8");

describe("a registered repo is a defined company", () => {
  test("the edge port derives the same stack as the observer it mirrors", () => {
    // Every framework the base44 observer knows must be a framework this one
    // knows. `claim.ts` carries the same "matches base44/…" promise with nothing
    // enforcing it; this is that enforcement, for this pair.
    const jsFrameworks = [...JS_OBSERVER.matchAll(/framework = "([a-z-]+)"/g)].map((m) => m[1]);
    assert.ok(jsFrameworks.length >= 5, `expected the observer to know several frameworks, saw ${jsFrameworks}`);

    const depFor = { next: "next", nuxt: "nuxt", react: "react", vue: "vue",
      "@angular/core": "angular", express: "node-server" };
    for (const [dep, expected] of Object.entries(depFor)) {
      assert.equal(frameworkFromDeps({ [dep]: "1.0.0" }), expected,
        `the edge port does not recognise ${dep}; the base44 observer does`);
      assert.ok(jsFrameworks.includes(expected), `${expected} is not in the observer this port mirrors`);
    }
    assert.equal(frameworkFromDeps({}), null, "an unknown stack must be null, never a guess");
  });

  test("package manager and tests follow the same rules", () => {
    assert.equal(packageManagerFrom({ packageManager: "pnpm@9" }, {}), "pnpm");
    assert.equal(packageManagerFrom({}, { pnpm: "1" }), "pnpm");
    // CHANGED 2026-09-29 (audit F96): this line pinned `"npm"` — a guess stored
    // as an observed fact. A yarn or bun repo with no `packageManager` field was
    // recorded as npm and an employee was told to run npm in it. Undeclared is
    // null, which is what this file's own header promises.
    assert.equal(packageManagerFrom({}, {}), null,
      `observed package_manager=${JSON.stringify(packageManagerFrom({}, {}))} — a guess stored as a fact`);
    assert.equal(hasTestsFrom({ scripts: { test: "node --test" } }, {}), true);
    assert.equal(hasTestsFrom({ scripts: {} }, { vitest: "1" }), true);
    assert.equal(hasTestsFrom({ scripts: {} }, {}), false);
  });

  test("an undeclared package manager is absent from the stored row and the employee's context", async () => {
    const { observeRepositoryEdge } = await import("../functions/_shared/repo-observe-edge.ts");
    const orig = globalThis.fetch;
    const pkg = { dependencies: { react: "18.0.0" }, scripts: { test: "vitest" } };
    globalThis.fetch = async (url) => {
      const u = String(url);
      const body = u.endsWith("/languages") ? { JavaScript: 10 }
        : u.includes("/contents/package.json")
          ? { encoding: "base64", content: Buffer.from(JSON.stringify(pkg)).toString("base64") }
          : u.includes("/contents/") ? null
          : { private: false, default_branch: "main" };
      return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response("", { status: 404 });
    };
    try {
      const obs = await observeRepositoryEdge("acme/yarn-app", "main", null);
      assert.equal(obs.source, "github");
      assert.equal(obs.framework, "react", "HARNESS: the mocked package.json was not read");
      assert.equal(obs.package_manager, null);
      assert.ok(!obs.code_context_lines.some((l) => /Package manager/.test(l)),
        `code context claims a manager nobody declared: ${obs.code_context_lines.join(" | ")}`);
    } finally {
      globalThis.fetch = orig;
    }
  });

  test("observation can never fail a registration — at EVERY call site", () => {
    // Checking the first call site by character window broke the moment a second
    // one was added (the backfill), while the behaviour was still correct. Every
    // site is checked now, so adding a third cannot pass by being late in the file.
    const sites = [...HANDLER.matchAll(/observeRepositoryEdge\(/g)].map((m) => m.index);
    assert.ok(sites.length >= 2,
      `expected the insert path and the backfill to observe; found ${sites.length} call site(s)`);

    for (const i of sites) {
      const before = HANDLER.slice(Math.max(0, i - 400), i);
      const after = HANDLER.slice(i, i + 200);
      assert.match(before, /try \{\s*$|try \{[\s\S]*$/,
        `an observation at index ${i} is not inside a try — a rate limit would fail a registration`);
      assert.match(after, /catch \{[\s\S]*?=\s*null;/,
        `an observation at index ${i} has no catch that nulls the result`);
    }
    assert.match(HANDLER, /observed_at: observed \? observed\.observed_at : null/,
      "observed_at must stay NULL when nothing was observed — that null is the honest record");
  });

  test("nothing is guessed: an unobserved repo carries nulls, not defaults", () => {
    const i = HANDLER.indexOf("language: observed?.language");
    assert.ok(i > 0, "the insert no longer carries the observation");
    const insert = HANDLER.slice(i, i + 700);
    for (const field of ["language", "framework", "package_manager", "has_tests", "visibility"]) {
      assert.match(insert, new RegExp(`${field}: observed\\?\\.${field} \\?\\? null`),
        `${field} is not defaulted to null — a guess about someone else's repository is worse than an absence`);
    }
    assert.match(SNAPSHOT, /language: row\.language \?\? null/,
      "publicRepositoryRow drops the observation the page has always tried to read");
  });

  test("the port declares what it mirrors, so the next reader can find the original", () => {
    assert.match(EDGE, /base44\/shared\/repo-observe\.js/,
      "a port that does not name its original is a fork nobody knows they are maintaining");
  });
});
