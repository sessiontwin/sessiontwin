/**
 * Every link the README hands a stranger has to resolve for the stranger.
 *
 * THE DEFECT (found 2026-09-06, and it was the FIRST link in the file):
 *
 *   > See [`../docs/NOW.md`](../docs/NOW.md).
 *
 * `../` from the repository root is above the repository. `git ls-files
 * docs/NOW.md` returns nothing; `ls ../docs/NOW.md` finds a 22 KB file, because
 * the one machine that wrote it keeps a `docs/` folder beside the checkout. So
 * the sequencing note — the pointer that tells a reader what the project is
 * currently doing — 404'd on GitHub and in every clone.
 *
 * And the guard written for exactly this could not see it. `bin/verify.js`
 * collected `/https?:\/\/…/g` and nothing else, so it read 3 of 12 links and
 * printed "✓ all 3 links in the README resolve" — a sentence that reads as "the
 * README's links resolve". Its own header says why it exists: "the one link a
 * reader actually clicks was the one thing nothing verified."
 *
 * bin/verify.js now checks relative targets too. This file is the second,
 * independent line: `npm run verify` reaches the network and is not run by
 * every contributor, and a rule this cheap belongs where the suite can see it.
 *
 * TWO DISTINCT FAILURES, kept apart on purpose. A target that does not exist is
 * a typo, caught the first time anyone looks. A target that escapes the
 * repository resolves on the author's machine forever and nowhere else — that
 * is the one that shipped.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const readme = readFileSync(join(ROOT, "README.md"), "utf8");

/** Markdown link targets that are paths, not URLs, anchors or mail. */
const targets = [...new Set(
  [...readme.matchAll(/\]\(([^)]+)\)/g)]
    .map((m) => m[1].trim())
    .filter((t) => !/^(?:https?:|mailto:|#)/.test(t))
    .map((t) => t.split("#")[0].split("?")[0].trim())
    .filter(Boolean),
)];

test("the README still has relative links for this to grade", () => {
  assert.ok(
    targets.length >= 5,
    `only ${targets.length} relative link(s) parsed out of the README. This test passes trivially ` +
      "on a README it cannot read — check the parser before believing the green.",
  );
});

test("no README link escapes the repository", () => {
  /* `relative()` rather than a `startsWith("../")` string test: `a/../../b` is
   * the same escape written so it does not look like one. */
  const escapes = targets.filter((t) => {
    const rel = relative(ROOT, join(ROOT, t));
    return rel.startsWith("..") || rel === "";
  });
  assert.deepEqual(
    escapes,
    [],
    "these README links resolve ABOVE the repository root, so they exist only on a machine " +
      "whose parent directory happens to hold them, and 404 for every other reader: " +
      escapes.join(", "),
  );
});

test("every README link points at a file that is in the repository", () => {
  const missing = targets.filter((t) => !existsSync(join(ROOT, t)));
  assert.deepEqual(missing, [], `README links to files that do not exist here: ${missing.join(", ")}`);
});

/**
 * `npm run check` used to promise "everything below", and `e2e:repo` — listed
 * directly below it, and the subject of its own README section — is not one of
 * the links `bin/check-all.js` runs. A reader who ran `check` believed the
 * repository-fixture PR path had just been exercised. It had not.
 *
 * DERIVED: the LINKS array is read out of bin/check-all.js and the command
 * block is read out of the README, so neither can be edited into agreement with
 * a stale copy of the other.
 */
test("the README does not claim `npm run check` runs commands it does not run", () => {
  const checkAll = readFileSync(join(ROOT, "bin", "check-all.js"), "utf8");
  const block = checkAll.match(/const LINKS = \[([\s\S]*?)\];/);
  assert.ok(block, "could not find `const LINKS = [...]` in bin/check-all.js — this test is grading nothing");
  const links = new Set([...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  assert.ok(links.size > 5, `parsed only ${links.size} links out of check-all.js — the parser is wrong`);

  /* The fenced block that contains the `npm run check` line, bounded to that
   * block — never to a character count. */
  const fences = [...readme.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
  const tryIt = fences.find((f) => /^npm run check\b/m.test(f));
  assert.ok(tryIt, "no ```bash block in the README runs `npm run check` — re-derive what this grades");

  const claim = tryIt.match(/^npm run check\s*(?:#(.*))?$/m);
  assert.ok(claim, "could not isolate the `npm run check` line");
  assert.ok(
    !/everything below/i.test(claim[1] ?? ""),
    "`npm run check` is annotated \"everything below\" in the README, and the commands below it " +
      `are not all links of the chain. bin/check-all.js runs: ${[...links].join(", ")}.`,
  );

  const alsoListed = [...tryIt.matchAll(/^npm run ([A-Za-z0-9:_-]+)/gm)]
    .map((m) => m[1])
    .filter((n) => n !== "check" && !links.has(n));
  for (const n of alsoListed) {
    assert.match(
      readme,
      new RegExp(`\`${n.replace(/[:]/g, "[:]")}\`[^\\n]*\\*\\*not\\*\\*|\\*\\*not\\*\\*[^\\n]*\`${n.replace(/[:]/g, "[:]")}\``),
      `The README's command block lists \`npm run ${n}\` beside \`npm run check\`, and ${n} is NOT ` +
        "one of check-all.js's links. Say so in the README, or add it to LINKS — a reader takes " +
        "that block as one chain.",
    );
  }
});
