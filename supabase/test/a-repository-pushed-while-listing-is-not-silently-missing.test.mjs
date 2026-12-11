/**
 * A REPOSITORY PUSHED WHILE THE PICKER LISTS IS NOT SILENTLY MISSING.
 *
 * Audit F226 (wave 2, 2026-09-29). `listGithubRepos` pages
 * `/user/repos?sort=pushed`. A push between two page reads moves the pushed
 * repository UP into a page already read and shifts every row between down by
 * one: the row at the page boundary arrives twice (the dedupe drops it), and
 * the pushed repository itself appears on no page read. With 150 repositories
 * and a push to maya/r120 after page 1 was served, the list held 149 rows,
 * maya/r120 was not among them, and `truncated: false` said the list was
 * whole — the repository missing is the one the user is working in right now.
 *
 * The duplicate is the proof the order moved, so it is now SAID:
 * `order_moved: true`, and the picker tells them to list again.
 */
import { test } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { listGithubRepos } = await import(pathToFileURL(join(ROOT, "functions/_shared/github-repos-edge.ts")).href);

const TOKEN = "github_pat_" + "A1b2C3d4E5f6G7h8I9j0_kLmNoPqRsTuVwXyZ";
const PER_PAGE = 100;

/** A GitHub that orders by pushed_at, newest first, and lets the test push
 * to a repository between two page reads. */
function fakeGithub(n, { pushAfterPage = null, pushed = null } = {}) {
  let order = Array.from({ length: n }, (_, i) => `maya/r${i + 1}`);
  let pagesRead = 0;
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get("page"));
    const rows = order.slice((page - 1) * PER_PAGE, page * PER_PAGE)
      .map((full_name) => ({ full_name, default_branch: "main", private: true, pushed_at: "2026-09-20T10:00:00Z" }));
    pagesRead += 1;
    if (pushAfterPage === pagesRead && pushed) order = [pushed, ...order.filter((r) => r !== pushed)];
    return new Response(JSON.stringify(rows), { status: 200 });
  };
  return { fetchImpl, pagesRead: () => pagesRead };
}

describe("a push between two page reads", () => {
  test("control: nothing pushed — 150 listed, the order did not move", async () => {
    const gh = fakeGithub(150);
    const out = await listGithubRepos(TOKEN, gh.fetchImpl);
    assert.equal(out.ok, true);
    assert.equal(out.repos.length, 150);
    assert.equal(out.truncated, false);
    assert.equal(out.order_moved, false);
  });

  test("maya/r120 pushed after page 1 — the list either has it or says it may not", async () => {
    const gh = fakeGithub(150, { pushAfterPage: 1, pushed: "maya/r120" });
    const out = await listGithubRepos(TOKEN, gh.fetchImpl);
    assert.equal(out.ok, true);
    assert.equal(gh.pagesRead(), 2);
    const has = out.repos.some((r) => r.full_name === "maya/r120");
    assert.ok(
      has || out.order_moved === true,
      `maya/r120 exists on GitHub but is missing (listed ${out.repos.length}), `
        + `and order_moved=${out.order_moved} truncated=${out.truncated} say the list is whole`,
    );
  });
});
