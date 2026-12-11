/**
 * THE APP DOES NOT SAY GITHUB SIGN-IN IS ABSENT (audit F97).
 *
 * A3 put a GitHub sign-in on the Supabase plane: it lists repository names
 * once and keeps no connection. b272c31 rewrote the Tools row to say so
 * ("Sign-in with GitHub (onboarding) lists your repositories once"), but the
 * Repositories panel a few lines below it still said "GitHub OAuth remains
 * not on tip", and Settings said "OAuth stays “not on tip.”" — two opposite
 * sentences on one screen.
 *
 * Pinned across every shipped source file: no sentence says OAuth is absent
 * from the tip, and the two panels say what is true — no connection is kept.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(jsx?|mjs)$/.test(e.name) ? [p] : [];
  });
}

const ABSENT = [
  /OAuth (remains|stays)\W{0,3}not on tip/i,
  /no GitHub OAuth\)/,
];

it("no shipped source says GitHub OAuth is not on the tip", () => {
  const files = sources(join(ROOT, "src"));
  assert.ok(files.length > 50, `HARNESS: only ${files.length} source files found`);
  const hits = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const re of ABSENT) {
      const m = re.exec(src);
      if (m) hits.push(`${relative(ROOT, f)}: ${m[0]}`);
    }
  }
  assert.deepEqual(hits, [], "a sentence still says GitHub sign-in is absent");
});

it("the Repositories panel and Settings say no connection is kept", () => {
  const view = readFileSync(join(ROOT, "src/components/os/views/ConnectionsView.jsx"), "utf8");
  const settings = readFileSync(join(ROOT, "src/pages/Settings.jsx"), "utf8");
  assert.match(view, /Register owner\/name for mission routing\. No GitHub connection is kept/);
  assert.match(settings, /No GitHub connection is kept\. This only stores owner\/name for mission routing/);
});
