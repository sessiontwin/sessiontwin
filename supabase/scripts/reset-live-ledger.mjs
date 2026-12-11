#!/usr/bin/env node
/**
 * Cutover ledger reset: archive live runtime dir, restore hooks from Base44 archive,
 * reinstall if needed. Avoids leaving ABANDONED ledger blocking the next start.
 */
import { existsSync, renameSync, cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { packagePath } from "../../bin/packages.mjs";

const repo = process.argv[2];
if (!repo) {
  console.error(JSON.stringify({ ok: false, error: "pass repo path" }));
  process.exit(1);
}

const live = join(repo, ".stwin");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const archive = join(repo, `.stwin.abandoned-cutover-${stamp}`);
const base44 = join(repo, ".stwin.abandoned-base44-20260812T183400Z");

const label = "ai.sessiontwin.morning.watch.a292e03f71b6ab21";
const uid = process.getuid();
spawnSync("launchctl", ["bootout", `gui/${uid}/${label}`], { encoding: "utf8" });

if (existsSync(live)) {
  renameSync(live, archive);
}

// Fresh runtime dir with hooks restored from Base44 archive (so start does not ABANDON)
mkdirSync(live, { recursive: true });
if (existsSync(join(base44, "hooks"))) {
  cpSync(join(base44, "hooks"), join(live, "hooks"), { recursive: true });
}

// Prefer byte-identical hooks from this repository's stwin (packages/stwin; Base44 archive drifts).
const shippedHooks = packagePath("stwin", "hooks");
mkdirSync(join(live, "hooks"), { recursive: true });
for (const name of ["lib.mjs", "pre-tool.mjs", "post-tool.mjs"]) {
  const src = join(shippedHooks, name);
  if (existsSync(src)) cpSync(src, join(live, "hooks", name));
}
const cfgPath = join(live, "hooks", "config.json");
const cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")) : {};
cfg.repo = repo;
const which = spawnSync("which", ["stwin"], { encoding: "utf8" });
const whichStwin = which.status === 0 ? String(which.stdout || "").trim().split("\n")[0] : "";
const shippedBin = join(shippedHooks, "..", "bin", "stwin.js");
if (whichStwin && existsSync(whichStwin)) cfg.stwin = whichStwin;
else if (existsSync(shippedBin)) cfg.stwin = shippedBin;
writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");


// Point settings at hooks if present
const settings = join(repo, ".claude", "settings.json");
// leave settings alone if hooks path already relative

const stwinBin = packagePath("stwin", "bin", "stwin.js");
const node = process.execPath;
let hooks = { ok: false };
if (existsSync(stwinBin)) {
  const r = spawnSync(node, [stwinBin, "hooks", "install", "--claude"], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, STWIN_REPO: repo },
  });
  hooks = { status: r.status, stdout: (r.stdout || "").slice(0, 300), stderr: (r.stderr || "").slice(0, 300) };
}

spawnSync("launchctl", ["bootstrap", `gui/${uid}`, join(process.env.HOME, "Library/LaunchAgents", `${label}.plist`)], {
  encoding: "utf8",
});
spawnSync("launchctl", ["kickstart", "-k", `gui/${uid}/${label}`], { encoding: "utf8" });

console.log(JSON.stringify({
  ok: true,
  archived: archive,
  hooks_restored_from: existsSync(join(live, "hooks")) ? "archive+install" : "none",
  hooks_install: hooks,
}));
