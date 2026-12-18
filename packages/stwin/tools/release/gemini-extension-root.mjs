#!/usr/bin/env node
// gemini-extension-root — make a sessiontwin-verify tree a Gemini CLI extension.
//
//   node tools/release/gemini-extension-root.mjs --out <tree>
//
// Gemini CLI reads gemini-extension.json and hooks/hooks.json at an
// extension's root, and its gallery lists a public repository only when the
// manifest is at the repository's root (google-gemini/gemini-cli
// docs/extensions). The public tree keeps the plugin in plugin/, so this writes
// the two root files from plugin/engines/gemini/ into <tree>. Their paths name
// ${extensionPath}/plugin/..., which is <tree>/plugin/... once installed.
//
// Exit codes: 0 written; 2 usage error, or <tree>/plugin/hooks/gate-hook.mjs is
// missing (nothing is written: a manifest pointing at nothing is worse than none).

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "plugin", "engines", "gemini");

const i = process.argv.indexOf("--out");
const out = i === -1 ? null : process.argv[i + 1];
if (!out) { process.stderr.write("usage: gemini-extension-root.mjs --out <tree>\n"); process.exit(2); }
const tree = resolve(out);
if (!existsSync(join(tree, "plugin", "hooks", "gate-hook.mjs"))) {
  process.stderr.write(`gemini-extension-root: ${tree} has no plugin/hooks/gate-hook.mjs; nothing written\n`);
  process.exit(2);
}
copyFileSync(join(SRC, "gemini-extension.json"), join(tree, "gemini-extension.json"));
mkdirSync(join(tree, "hooks"), { recursive: true });
copyFileSync(join(SRC, "hooks.json"), join(tree, "hooks", "hooks.json"));
process.stdout.write(`gemini-extension-root: wrote gemini-extension.json and hooks/hooks.json in ${tree}\n`);
