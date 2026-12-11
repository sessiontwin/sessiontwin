/**
 * THE ROOT MARKETPLACE LISTS THE PLUGINS THIS REPOSITORY SHIPS, AND THE TWO
 * COPIES OF THE WORKFORCE ROSTER STAY ONE ROSTER.
 *
 * Since 2026-10-30 this is one repository, and `/plugin marketplace add
 * <owner>/sessiontwin` reads .claude-plugin/marketplace.json at its root. That
 * file lists plugins/workforce and the stwin done-gate plugin
 * (packages/stwin/plugin). The packages' own marketplace files stay: their own
 * suites guard them (packages/stwin/test/the-plugin-manifest-is-well-formed),
 * and they are what a package published on its own would carry.
 *
 * THE DUPLICATE, DECIDED (2026-10-30, conservative): packages/morning/employees
 * is the roster morning bundles into its worker tarball (package.json `files`),
 * and plugins/workforce is the same roster as a Claude Code plugin. They were
 * two repositories' copies; 72 of morning's 74 files were byte-identical and
 * the other two are each copy's own front matter. Neither is generated from the
 * other in this cut — moving morning's bundled files is a change to the worker
 * tarball, which is not this change's to make. Instead this file holds them to
 * one roster: every file morning's copy has, the plugin has, byte for byte,
 * except the two named below with the reason each differs.
 *
 * DISTINGUISHING OBSERVABLES (rule 4): an entry whose source is not a
 * directory with a .claude-plugin/plugin.json of the same name; a missing or
 * extra plugin; a roster file edited in one copy only (its path, named).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { REPO_ROOT, packageDir } from "../bin/packages.mjs";

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

test("the root marketplace lists exactly workforce and sessiontwin-verify (the stwin plugin), each at a plugin of that name in this repository", () => {
  const p = join(REPO_ROOT, ".claude-plugin", "marketplace.json");
  assert.ok(existsSync(p), ".claude-plugin/marketplace.json is missing at the repository root");
  const market = readJson(p);
  assert.match(String(market.name), KEBAB, "marketplace name is not kebab-case");
  const entries = Array.isArray(market.plugins) ? market.plugins : [];
  // the stwin done-gate plugin is named sessiontwin-verify since 2026-11-30
  assert.deepEqual(entries.map((e) => e.name).sort(), ["sessiontwin-verify", "workforce"]);
  const want = { workforce: join(packageDir("workforce")), "sessiontwin-verify": join(packageDir("stwin"), "plugin") };
  for (const e of entries) {
    assert.equal(typeof e.source, "string", `${e.name}: source is not a path`);
    assert.ok(e.source.startsWith("./"), `${e.name}: source ${e.source} is not relative to the repository`);
    const root = resolve(REPO_ROOT, e.source);
    assert.ok(root === REPO_ROOT || root.startsWith(REPO_ROOT + sep), `${e.name}: source leaves the repository`);
    assert.equal(root, want[e.name], `${e.name}: listed at ${e.source}, but the plugin is ${relative(REPO_ROOT, want[e.name])}`);
    const pj = join(root, ".claude-plugin", "plugin.json");
    assert.ok(existsSync(pj), `${e.source}/.claude-plugin/plugin.json is missing`);
    const plugin = readJson(pj);
    assert.equal(plugin.name, e.name, `${e.source} is "${plugin.name}", listed as "${e.name}"`);
    for (const key of ["skills", "hooks", "agents", "commands"]) {
      if (typeof plugin[key] !== "string") continue;
      assert.ok(existsSync(resolve(root, plugin[key])), `${e.source}: plugin.json ${key} -> ${plugin[key]} does not exist`);
    }
  }
});

/** The two files that differ between the copies, and why each does. */
const OWN_FRONT_MATTER = {
  ".claude-plugin/plugin.json": "the plugin's manifest names its own repository and licence; morning's names the worker's",
  "README.md": "each copy's README addresses its own reader (the worker's roster vs. the plugin's installer)",
};

function filesUnder(dir, base = dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) filesUnder(p, base, out);
    else out.push(relative(base, p).split(sep).join("/"));
  }
  return out.sort();
}

test("every roster file morning bundles is the plugin's file, byte for byte, but the two named", () => {
  const employees = join(packageDir("morning"), "employees");
  const plugin = packageDir("workforce");
  assert.ok(existsSync(employees) && statSync(employees).isDirectory(), `HARNESS: ${employees} is not a directory`);
  const files = filesUnder(employees);
  assert.ok(files.length >= 70, `HARNESS: only ${files.length} files under morning's employees/ — the comparison would prove little`);
  const missing = [];
  const differ = [];
  for (const f of files) {
    const other = join(plugin, f);
    if (!existsSync(other)) { missing.push(f); continue; }
    if (f in OWN_FRONT_MATTER) continue;
    if (!readFileSync(join(employees, f)).equals(readFileSync(other))) differ.push(f);
  }
  assert.deepEqual(missing, [], "morning bundles roster files the plugin does not have");
  assert.deepEqual(differ, [], "these roster files differ between packages/morning/employees and plugins/workforce — edit both, or neither");
  for (const f of Object.keys(OWN_FRONT_MATTER)) {
    assert.ok(files.includes(f), `the exemption for ${f} names a file morning's copy does not have — drop it`);
  }
});
