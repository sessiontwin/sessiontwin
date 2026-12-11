/*
 * KNOWN-LIMITS.md CITES ONLY WHAT THE RUNTIME SHIPS.
 *
 * The page's first version told a reader that three hook gaps live in
 * `hooks/lib.mjs` (`bindTree`, `treeAbove`). Neither function exists in the
 * stwin that ships (5795d52): both are on a rejected, unmerged branch. It also
 * cited a stwin test at `test/…` that lives at `test/attack/…`. A reader who
 * goes to check a limit lands on nothing, and nothing went red.
 *
 * DISTINGUISHING OBSERVABLES (rule 4), read against the sibling ../stwin (and
 * ../morning for the one path the page attributes to it):
 *   - every backticked path the page cites exists in the repository it names:
 *     "stwin `path`" and any `hooks/…` are stwin's, "`morning`'s `path`" is
 *     morning's, and an unattributed path must exist in this repository;
 *   - every backticked code name (camelCase or snake_case) in a paragraph,
 *     list item or table row that cites a stwin file occurs in one of the
 *     files that block cites.
 *
 * Rule 11: a missing sibling is not a pass. This file is listed in
 * test/prerequisites.json, so `npm test` without ../stwin reports it by name
 * as NOT_MEASURED; run directly, it fails saying the sibling is absent.
 * Rule 9: the checker is fed the page's own bad citations, re-wrapped, and
 * must name each one.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageDir } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SIBLINGS = { stwin: packageDir("stwin", ROOT), morning: packageDir("morning", ROOT) };

/** A backticked token that is a file path: no spaces, a slash, an extension, not a dot-directory. */
const PATH = /^[A-Za-z][\w.-]*(?:\/[\w.-]+)+\.[A-Za-z0-9]+$/;
/** A backticked token that is a code name. */
const NAME = /^(?:[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)$/;

/** Paragraphs, list items and table rows, each with the raw text it holds. */
function blocks(md) {
  const out = [];
  let cur = [];
  const flush = () => { if (cur.length) out.push(cur.join("\n")); cur = []; };
  for (const line of String(md).split("\n")) {
    if (!line.trim()) { flush(); continue; }
    if (/^\s*\|/.test(line)) { flush(); out.push(line); continue; }
    if (/^\s*(?:[-*]|\d+\.)\s/.test(line)) flush();
    cur.push(line);
  }
  flush();
  return out;
}

/** The repository a cited path belongs to, read from the words right before it. */
function ownerOf(block, index, path) {
  const before = block.slice(0, index).replace(/\s+/g, " ");
  if (/\bstwin $/.test(before) || path.startsWith("hooks/")) return "stwin";
  if (/`morning`'s $/.test(before)) return "morning";
  return "here";
}

/**
 * Every citation in the page that does not resolve, as sentences, given a
 * reader for each repository (`read(repo, path)` returns the text or null).
 */
export function deadCitations(md, read) {
  const dead = [];
  for (const b of blocks(md)) {
    const cited = [];
    for (const m of b.matchAll(/`([^`]+)`/g)) {
      const tok = m[1].replace(/\s+/g, " ").trim();
      if (!PATH.test(tok)) continue;
      const repo = ownerOf(b, m.index, tok);
      const text = read(repo, tok);
      if (text === null) dead.push(`${repo === "here" ? "this repository" : repo} has no ${tok}`);
      else if (repo === "stwin") cited.push({ path: tok, text });
    }
    if (!cited.length) continue;
    for (const m of b.matchAll(/`([^`]+)`/g)) {
      const name = m[1].trim();
      if (!NAME.test(name)) continue;
      const word = new RegExp(`\\b${name}\\b`);
      if (!cited.some((c) => word.test(c.text))) {
        dead.push(`\`${name}\` is in none of ${cited.map((c) => `stwin ${c.path}`).join(", ")}`);
      }
    }
  }
  return dead;
}

const readFrom = (repo, p) => {
  const base = repo === "here" ? ROOT : SIBLINGS[repo];
  const f = join(base, p);
  return existsSync(f) ? readFileSync(f, "utf8") : null;
};

test("every stwin path and code name KNOWN-LIMITS.md cites exists in packages/stwin", () => {
  for (const [name, dir] of Object.entries(SIBLINGS)) {
    assert.ok(existsSync(join(dir, "package.json")),
      `HARNESS: ../${name} is not beside this checkout, so the page's ${name} citations cannot be read (npm test lists this file as NOT_MEASURED for that)`);
  }
  assert.equal(JSON.parse(readFileSync(join(SIBLINGS.stwin, "package.json"), "utf8")).name, "stwin",
    "HARNESS: packages/stwin is not the stwin runtime");
  const md = readFileSync(join(ROOT, "KNOWN-LIMITS.md"), "utf8");
  // The page cites at least the hook files and the verifier; a parse that finds
  // none of them has stopped being a check (rule 11).
  let seen = 0;
  deadCitations(md, (repo, p) => { if (repo === "stwin") seen += 1; return readFrom(repo, p); });
  assert.ok(seen >= 6, `HARNESS: only ${seen} stwin citation(s) parsed from KNOWN-LIMITS.md`);
  assert.deepEqual(deadCitations(md, readFrom), []);
});

test("rule 9: the checker names the page's first-version citations, however they are wrapped", () => {
  const files = {
    "stwin:hooks/lib.mjs": "export function repoRoot() {}\nexport function insideTree() {}\n",
    "stwin:test/attack/a-guard.test.js": "test()",
    "morning:vendor/stwin-0.1.0.tgz": "x",
  };
  const read = (repo, p) => files[`${repo}:${p}`] ?? null;
  const bad = [
    "| 1 | a gap | `hooks/lib.mjs` (`bindTree`, `treeAbove`) |",
    "",
    "Closed since: a hook (stwin",
    "`test/a-guard.test.js`).",
    "",
    "Built from `morning`'s `vendor/stwin-0.1.0.tgz` and `vendor/gone.tgz`.",
  ].join("\n");
  const found = deadCitations(bad, read);
  assert.ok(found.some((d) => d.includes("`bindTree`")), `bindTree not named: ${found}`);
  assert.ok(found.some((d) => d.includes("`treeAbove`")), `treeAbove not named: ${found}`);
  assert.ok(found.includes("stwin has no test/a-guard.test.js"), `the wrapped stwin citation was not read as stwin's: ${found}`);
  assert.ok(found.includes("this repository has no vendor/gone.tgz"), `an unattributed path was not checked: ${found}`);
  const good = bad.replace("`bindTree`, `treeAbove`", "`repoRoot`,\n`insideTree`")
    .replace("`test/a-guard.test.js`", "`test/attack/a-guard.test.js`").replace(" and `vendor/gone.tgz`", "");
  assert.deepEqual(deadCitations(good, read), []);
});
