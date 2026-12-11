#!/usr/bin/env node
// Release gate. Decides whether this checkout may be published as a release.
//
//   node tools/release/check-release.mjs --tag v0.2.0     # before tagging
//   node tools/release/check-release.mjs                  # on a tag (CI)
//   node tools/release/check-release.mjs --self-test      # planted defects
//
// Options:
//   --root <dir>              repository to check (default: two levels up)
//   --tag <vX.Y.Z>            the release tag; otherwise GITHUB_REF_NAME when
//                             GITHUB_REF_TYPE=tag, otherwise the one v* tag
//                             that points at HEAD
//   --plugin-manifest <path>  plugin.json, relative to --root
//                             (default: .claude-plugin/plugin.json)
//
// The rules (tools/release/RELEASE.md):
//   R1  package.json version is plain X.Y.Z
//   R2  plugin.json version === package.json version
//   R3  every marketplace.json entry for this plugin that names a version
//       names the same one
//   R4  the tag is exactly v<version>
//   R5  the version is greater than every other vX.Y.Z tag (a release bumps,
//       because plugin users receive updates only on a version bump)
//   R6  if the tag already exists, it points at HEAD (a tag is never reused)
//   R7  the working tree is clean (provenance attests the commit, so the
//       packed files must be the committed files)
//
// Exit codes, the same as the other oracles in this workspace:
//   0  RELEASABLE  every rule held
//   1  REFUSED     at least one rule is broken; each is printed
//   3  UNKNOWN     an input could not be read (no tag, no git), so a rule
//                  could not be decided. UNKNOWN never releases.
//
// It reads files and runs read-only git commands. It never tags, commits,
// packs or publishes.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const PLAIN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseArgs(argv) {
  const out = { root: resolve(HERE, "..", ".."), tag: null, pluginManifest: ".claude-plugin/plugin.json", selfTest: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--root") out.root = resolve(val());
    else if (a === "--tag") out.tag = val();
    else if (a === "--plugin-manifest") out.pluginManifest = val();
    else if (a === "--self-test") out.selfTest = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.error) return { ok: false, out: "", err: String(r.error.message) };
  return { ok: r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

function readJson(path) {
  if (!existsSync(path)) return { absent: true };
  try {
    return { value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (e) {
    return { error: e.message };
  }
}

function cmp(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

export function checkRelease({ root, tag, pluginManifest = ".claude-plugin/plugin.json", env = process.env }) {
  const refused = [];
  const unknown = [];
  const facts = [];

  // R1 package.json
  const pkg = readJson(join(root, "package.json"));
  let version = null;
  if (pkg.absent) refused.push("R1 package.json is absent");
  else if (pkg.error) refused.push(`R1 package.json is not JSON: ${pkg.error}`);
  else if (typeof pkg.value.version !== "string") refused.push("R1 package.json has no string \"version\"");
  else if (!PLAIN.test(pkg.value.version)) refused.push(`R1 package.json version "${pkg.value.version}" is not plain X.Y.Z`);
  else version = pkg.value.version;
  facts.push(`package.json version   ${pkg.value?.version ?? "(none)"}`);

  // R2 plugin.json
  const plug = readJson(join(root, pluginManifest));
  let pluginName = null;
  if (plug.absent) refused.push(`R2 ${pluginManifest} is absent; a release ships the plugin manifest`);
  else if (plug.error) refused.push(`R2 ${pluginManifest} is not JSON: ${plug.error}`);
  else {
    pluginName = typeof plug.value.name === "string" ? plug.value.name : null;
    const pv = plug.value.version;
    if (typeof pv !== "string") refused.push(`R2 ${pluginManifest} has no string "version"; plugin users are only offered an update when it changes`);
    else if (version !== null && pv !== version) refused.push(`R2 ${pluginManifest} version "${pv}" != package.json version "${version}"`);
  }
  facts.push(`plugin.json version    ${plug.absent ? "(file absent)" : plug.value?.version ?? "(none)"}`);

  // R3 marketplace.json (optional file; checked only when present)
  const mpPath = join(root, ".claude-plugin", "marketplace.json");
  const mp = readJson(mpPath);
  if (mp.error) refused.push(`R3 .claude-plugin/marketplace.json is not JSON: ${mp.error}`);
  else if (!mp.absent) {
    const entries = Array.isArray(mp.value.plugins) ? mp.value.plugins : [];
    for (const e of entries) {
      if (!e || typeof e !== "object" || !("version" in e)) continue;
      if (pluginName !== null && e.name !== pluginName) continue;
      if (version !== null && e.version !== version) {
        refused.push(`R3 marketplace.json entry "${e.name}" version "${e.version}" != package.json version "${version}"`);
      }
    }
  }
  facts.push(`marketplace.json       ${mp.absent ? "(file absent, R3 not applicable)" : "present"}`);

  // Which tag is being released.
  let tagSource = "--tag";
  const head = git(root, ["rev-parse", "--verify", "HEAD"]);
  if (!head.ok) {
    unknown.push(`git cannot read HEAD in ${root}: ${head.err || "no output"}`);
  }
  if (!tag && env.GITHUB_REF_TYPE === "tag" && env.GITHUB_REF_NAME) {
    tag = env.GITHUB_REF_NAME;
    tagSource = "GITHUB_REF_NAME";
  }
  if (!tag && head.ok) {
    const at = git(root, ["tag", "--points-at", "HEAD", "--list", "v*"]);
    const list = at.ok ? at.out.split("\n").filter((t) => RELEASE_TAG.test(t)) : [];
    if (!at.ok) unknown.push(`git cannot list tags at HEAD: ${at.err}`);
    else if (list.length === 1) {
      tag = list[0];
      tagSource = "tag at HEAD";
    } else if (list.length > 1) unknown.push(`${list.length} release tags point at HEAD (${list.join(", ")}); pass --tag to name one`);
  }
  if (!tag && unknown.length === 0) unknown.push("no release tag: pass --tag vX.Y.Z, or run on a tag");
  facts.push(`release tag            ${tag ?? "(unknown)"}${tag ? ` (from ${tagSource})` : ""}`);

  // R4 tag === v<version>
  if (tag) {
    if (!RELEASE_TAG.test(tag)) refused.push(`R4 tag "${tag}" is not vX.Y.Z`);
    else if (version !== null && tag !== `v${version}`) refused.push(`R4 tag "${tag}" != "v${version}"`);
  }

  // R5, R6 against the repository's tags.
  if (head.ok) {
    const all = git(root, ["tag", "--list", "v*"]);
    if (!all.ok) unknown.push(`git cannot list tags: ${all.err}`);
    else {
      const releases = all.out.split("\n").filter((t) => RELEASE_TAG.test(t));
      if (tag && releases.includes(tag)) {
        const at = git(root, ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`]);
        if (!at.ok) unknown.push(`git cannot resolve tag ${tag}`);
        else if (at.out !== head.out) refused.push(`R6 tag ${tag} already exists at ${at.out.slice(0, 12)}, not HEAD ${head.out.slice(0, 12)}; a tag is never reused, bump the version`);
      }
      const others = releases.filter((t) => t !== tag).map((t) => t.slice(1));
      const prev = others.sort(cmp).at(-1) ?? null;
      facts.push(`previous release       ${prev ? `v${prev}` : "(none)"}`);
      if (version !== null && prev !== null && cmp(version, prev) <= 0) {
        refused.push(`R5 version ${version} does not bump past the previous release v${prev}`);
      }
    }

    // R7 clean tree
    const st = git(root, ["status", "--porcelain", "--untracked-files=normal"]);
    if (!st.ok) unknown.push(`git cannot read the working tree status: ${st.err}`);
    else if (st.out !== "") {
      const n = st.out.split("\n").length;
      refused.push(`R7 the working tree has ${n} uncommitted path(s); the packed files must be the committed files`);
    }
  }

  const verdict = refused.length ? "REFUSED" : unknown.length ? "UNKNOWN" : "RELEASABLE";
  const code = refused.length ? 1 : unknown.length ? 3 : 0;
  return { verdict, code, refused, unknown, facts, tag, version };
}

function report(root, r) {
  const lines = [`check-release: ${root}`, ...r.facts.map((f) => `  ${f}`)];
  for (const x of r.refused) lines.push(`  REFUSED  ${x}`);
  for (const x of r.unknown) lines.push(`  UNKNOWN  ${x}`);
  if (r.verdict === "RELEASABLE") lines.push(`RELEASABLE ${r.tag}`);
  else if (r.verdict === "REFUSED") lines.push(`REFUSED (${r.refused.length} rule${r.refused.length === 1 ? "" : "s"} broken)`);
  else lines.push("UNKNOWN (a rule could not be decided; this does not release)");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// --self-test: builds throwaway repositories, plants one defect in each, and
// runs this script against them as a child process. The first case is the
// control: a script that always exits 1 fails the self-test on it.

function selfTest() {
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "release-self-test", GIT_AUTHOR_EMAIL: "self-test@invalid",
    GIT_COMMITTER_NAME: "release-self-test", GIT_COMMITTER_EMAIL: "self-test@invalid",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const cleanEnv = { ...process.env };
  delete cleanEnv.GITHUB_REF_TYPE;
  delete cleanEnv.GITHUB_REF_NAME;
  const sh = (cwd, args) => {
    const r = spawnSync("git", args, { cwd, env: gitEnv, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const base = mkdtempSync(join(tmpdir(), "check-release-"));
  let n = 0;
  const fixture = ({ pkg = "0.2.0", plugin = "0.2.0", market = "0.2.0", prevTags = ["v0.1.0"], noPlugin = false, dirty = false, extraTagAtOther = null, tagAtHead = null } = {}) => {
    const dir = join(base, `case-${++n}`);
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    sh(dir, ["init", "-q"]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "stwin", version: "0.1.0" }));
    writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "stwin", version: "0.1.0" }));
    sh(dir, ["add", "-A"]);
    sh(dir, ["commit", "-q", "-m", "first"]);
    for (const t of prevTags) sh(dir, ["tag", t]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "stwin", version: pkg }));
    if (noPlugin) rmSync(join(dir, ".claude-plugin", "plugin.json"));
    else writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "stwin", version: plugin }));
    writeFileSync(join(dir, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "stwin", plugins: [{ name: "stwin", source: "./", version: market }] }));
    sh(dir, ["add", "-A"]);
    sh(dir, ["commit", "-q", "-m", "release"]);
    if (extraTagAtOther) sh(dir, ["tag", extraTagAtOther, "HEAD~1"]);
    if (tagAtHead) sh(dir, ["tag", tagAtHead]);
    if (dirty) writeFileSync(join(dir, "stray.txt"), "uncommitted\n");
    return dir;
  };
  // [name, repo, args, wanted exit, the line that must appear, extra env]
  const cases = [
    ["control: versions agree, bumped, clean", fixture(), ["--tag", "v0.2.0"], 0, "RELEASABLE v0.2.0"],
    ["control: rerun on the tagged HEAD, tag found at HEAD", fixture({ tagAtHead: "v0.2.0" }), [], 0, "RELEASABLE v0.2.0"],
    ["control: CI tag from GITHUB_REF_NAME", fixture(), [], 0, "RELEASABLE v0.2.0", { GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v0.2.0" }],
    ["plugin.json version mismatched", fixture({ plugin: "0.2.1" }), ["--tag", "v0.2.0"], 1, "REFUSED  R2"],
    ["marketplace entry version mismatched", fixture({ market: "0.1.0" }), ["--tag", "v0.2.0"], 1, "REFUSED  R3"],
    ["tag mismatched", fixture(), ["--tag", "v0.2.1"], 1, "REFUSED  R4"],
    ["CI tag from GITHUB_REF_NAME mismatched", fixture(), [], 1, "REFUSED  R4", { GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v0.3.0" }],
    ["version not bumped past previous tag", fixture({ prevTags: ["v0.3.0"] }), ["--tag", "v0.2.0"], 1, "REFUSED  R5"],
    ["tag already used on another commit", fixture({ prevTags: [], extraTagAtOther: "v0.2.0" }), ["--tag", "v0.2.0"], 1, "REFUSED  R6"],
    ["working tree dirty", fixture({ dirty: true }), ["--tag", "v0.2.0"], 1, "REFUSED  R7"],
    ["plugin.json absent", fixture({ noPlugin: true }), ["--tag", "v0.2.0"], 1, "REFUSED  R2"],
    ["package.json version not X.Y.Z", fixture({ pkg: "0.2.0-rc.1" }), ["--tag", "v0.2.0"], 1, "REFUSED  R1"],
    ["no tag given and none at HEAD", fixture(), [], 3, "UNKNOWN  no release tag"],
  ];
  let bad = 0;
  try {
    for (const [name, dir, extra, want, line, env = {}] of cases) {
      const r = spawnSync(process.execPath, [SELF, "--root", dir, ...extra], { encoding: "utf8", env: { ...cleanEnv, ...env } });
      const got = r.status;
      // A refusal case must trip exactly the one planted rule, or it would
      // pass on some other rule while the planted one went unchecked.
      const refusals = (r.stdout.match(/^  REFUSED  /gm) || []).length;
      const ok = got === want && r.stdout.includes(line) && refusals === (want === 1 ? 1 : 0);
      if (!ok) bad++;
      console.log(`${ok ? "ok    " : "WRONG "} exit ${got} (want ${want}, "${line}")  ${name}`);
      if (!ok) console.log((r.stdout + r.stderr).replace(/^/gm, "        "));
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
  console.log(bad ? `self-test: ${bad} of ${cases.length} cases WRONG` : `self-test: ${cases.length} of ${cases.length} cases as planted`);
  return bad ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`check-release: ${e.message}`);
    process.exit(3);
  }
  if (args.selfTest) process.exit(selfTest());
  const r = checkRelease(args);
  console.log(report(args.root, r));
  process.exit(r.code);
}
