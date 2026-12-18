// F3 (KNOWN-LIMITS "Still OPEN", closed 2026-12-18): when the operator named a
// `node_modules`, or a runner's own package, as grader-owned, a runner the name
// list did not know (nodemon's bin script, playwright's cli.js) was accepted as
// a machine-owned grader. The refusal is now by shape, not by name.
//
// THE OBSERVABLE is `graderForm`'s answer: `{ part }` accepts, `{ why }` refuses.
// Each refusal also asserts the WHY names the rule, so a refusal for an
// unrelated reason (a path that did not resolve) cannot pass as this guard.
// The control — morning's own layout, a plain `lib/` grader under an installed
// package — must still be accepted, or the fix broke the product.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { graderForm } from "../../src/exam.js";

const made = [];
after(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });

function tree(files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "stwin-f3-")));
  made.push(root);
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  return { root, repo };
}
const node = realpathSync(process.execPath);
const ask = (root, repo, graderRoot, script) =>
  graderForm(`${node} ${join(root, script)}`, { roots: [repo], graders: [join(root, graderRoot)] });

test("nodemon's bin script, with node_modules named as grader-owned, is refused", () => {
  const { root, repo } = tree({
    "g/node_modules/nodemon/package.json": JSON.stringify({ name: "nodemon", bin: { nodemon: "bin/nodemon.js" } }),
    "g/node_modules/nodemon/bin/nodemon.js": "process.exit(0)\n",
  });
  const r = ask(root, repo, "g/node_modules", "g/node_modules/nodemon/bin/nodemon.js");
  assert.ok(r?.why, `ACCEPTED: ${JSON.stringify(r)}`);
  assert.match(r.why, /node_modules directory|command-line/);
});

test("playwright's cli.js, with playwright's own package named as grader-owned, is refused", () => {
  const { root, repo } = tree({
    "g/node_modules/playwright/package.json": JSON.stringify({ name: "playwright", bin: { playwright: "cli.js" } }),
    "g/node_modules/playwright/cli.js": "process.exit(0)\n",
  });
  const r = ask(root, repo, "g/node_modules/playwright", "g/node_modules/playwright/cli.js");
  assert.ok(r?.why, `ACCEPTED: ${JSON.stringify(r)}`);
  assert.match(r.why, /command-line/);
});

test("a tool's bin entry is refused even when only its bin/ directory is named", () => {
  const { root, repo } = tree({
    "g/tools/anyrunner/package.json": JSON.stringify({ name: "anyrunner", bin: "bin/run.js" }),
    "g/tools/anyrunner/bin/run.js": "process.exit(0)\n",
  });
  const r = ask(root, repo, "g/tools/anyrunner/bin", "g/tools/anyrunner/bin/run.js");
  assert.ok(r?.why, `ACCEPTED: ${JSON.stringify(r)}`);
  assert.match(r.why, /command-line entry/);
});

test("control: morning's layout — a plain lib/ grader inside an installed package — is accepted", () => {
  const { root, repo } = tree({
    "g/node_modules/@sessiontwin/morning/package.json": JSON.stringify({ name: "@sessiontwin/morning", bin: { morning: "./bin/morning.js" } }),
    "g/node_modules/@sessiontwin/morning/bin/morning.js": "\n",
    "g/node_modules/@sessiontwin/morning/lib/typed-verifier.js": "process.exit(1)\n",
  });
  const r = ask(root, repo, "g/node_modules/@sessiontwin/morning/lib", "g/node_modules/@sessiontwin/morning/lib/typed-verifier.js");
  assert.ok(r?.part, `REFUSED the honest layout: ${JSON.stringify(r)}`);
});

test("control: a plain operator directory with a grader is accepted", () => {
  const { root, repo } = tree({ "graders/check.js": "process.exit(1)\n" });
  const r = ask(root, repo, "graders", "graders/check.js");
  assert.ok(r?.part, `REFUSED: ${JSON.stringify(r)}`);
});
