/**
 * The container recipe in deploy/ runs the HOSTED worker, and its README
 * names only flags and variables that morning really reads.
 *
 * Wave 1 gave morning a headless mode (`watch --hosted`, `doctor --hosted`):
 * the plane credential comes from SESSIONTWIN_WORKER_TOKEN in the environment,
 * MORNING_HOME holds machine-id, hosted.json and claims (never a token), and
 * there is no `connect` step. A recipe that still runs `watch --repo /work`
 * and tells the operator to `connect` first puts a Mac-shaped worker in a box
 * with no browser and no Mac — and a volume that once held a `connect` link is
 * refused by hosted mode (exit 2), so following the old step 2 and then the
 * new CMD would stop the worker before its first claim.
 *
 * The README is a document an operator acts on without anyone to ask, so
 * every `--flag` it passes to morning and every name it passes with `-e` is
 * checked against the source by grep: a renamed variable turns this test red
 * instead of leaving a recipe that sets a name nothing reads.
 *
 * What it cannot hold: whether the image builds or runs. Neither was done
 * where this was written (no Docker); the README must say so.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

/** Instruction lines only — comments may name `connect` to say it is gone. */
function instructions(dockerfile) {
  return dockerfile
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

/** The source morning runs: bin/morning.js and every lib/*.js. */
function morningSource() {
  const libs = readdirSync(join(ROOT, "lib")).filter((f) => f.endsWith(".js")).sort();
  return [read("bin/morning.js"), ...libs.map((f) => read(join("lib", f)))].join("\n");
}

/**
 * Every code span in a markdown document: fenced blocks (backslash line
 * continuations joined, one entry per logical line) and inline `…` spans.
 * Prose is not a command; only what the reader would type is checked.
 */
function codeLines(md) {
  const out = [];
  const fenced = /```[^\n]*\n([\s\S]*?)```/g;
  for (const m of md.matchAll(fenced)) {
    for (const l of m[1].replace(/\\\r?\n/g, " ").split(/\r?\n/)) if (l.trim()) out.push(l.trim());
  }
  const prose = md.replace(fenced, "\n");
  for (const m of prose.matchAll(/`([^`\n]+)`/g)) out.push(m[1].trim());
  return out;
}

/**
 * The morning invocations in a set of code lines: `morning <sub> …` or the
 * image `morning-worker <sub> …` (whose ENTRYPOINT is morning). The subcommand
 * is a bare word; `morning-worker -C /work status` (git, via --entrypoint) and
 * `--name morning-worker` are not invocations of morning.
 */
function morningInvocations(lines) {
  const out = [];
  for (const line of lines) {
    for (const m of line.matchAll(/(?:^|[\s(])morning(?:-worker)?\s+([a-z][a-z-]*)((?:\s+[^\s|;&]+)*)/g)) {
      out.push({ sub: m[1], args: m[2].trim().split(/\s+/).filter(Boolean), line });
    }
  }
  return out;
}

/** Every `--flag` passed to morning in the README's code. */
function morningFlags(md) {
  const flags = new Set();
  for (const inv of morningInvocations(codeLines(md))) {
    for (const a of inv.args) {
      const f = a.match(/^(--[a-z][a-z0-9-]*)/);
      if (f) flags.add(f[1]);
    }
  }
  return [...flags].sort();
}

/** Every name passed with `-e NAME` or `-e NAME=…` in the README's code. */
function envNames(md) {
  const names = new Set();
  for (const line of codeLines(md)) {
    for (const m of line.matchAll(/(?:^|\s)-e\s+([A-Za-z_][A-Za-z0-9_]*)/g)) names.add(m[1]);
  }
  return [...names].sort();
}

/**
 * Names git reads for itself (`git help config`, "GIT_CONFIG_COUNT"). morning
 * does not read them; the README passes them so git accepts a mounted /work.
 * They are named here, exactly, rather than waved through by a prefix.
 */
const READ_BY_GIT = /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/;

/** Does the source READ this flag — a quoted literal, as argv checks spell it? */
function sourceReadsFlag(src, flag) {
  return new RegExp(`["'\`]${flag.replace(/-/g, "\\-")}["'\`]`).test(src);
}

/** Does the source READ this env name — `"NAME"`, `'NAME'`, `.NAME` or `?.NAME`, never a bare comment word? */
function sourceReadsEnv(src, name) {
  return new RegExp(`(["'\`]|\\.)${name}\\b`).test(src);
}

function unreadNames(md, src) {
  return envNames(md).filter((n) => !READ_BY_GIT.test(n) && !sourceReadsEnv(src, n));
}

function unreadFlags(md, src) {
  return morningFlags(md).filter((f) => !sourceReadsFlag(src, f));
}

const SECRET_VALUE = [
  /sk-ant-[A-Za-z0-9_-]{8,}/,
  /stwin_[A-Za-z0-9]{16,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /stsa_[a-f0-9]{16,}/,
];

describe("the container runs the hosted worker", () => {
  const dockerfile = read("deploy/Dockerfile");
  const lines = instructions(dockerfile);
  const readme = read("deploy/README.md");
  const src = morningSource();

  test("the Dockerfile CMD runs `watch --hosted`, and no instruction runs `connect`", () => {
    const cmds = lines.filter((l) => /^CMD\s/i.test(l));
    assert.equal(cmds.length, 1, "one CMD");
    assert.match(cmds[0], /"watch"/, `${cmds[0]} — the container's job is the watch loop`);
    assert.match(cmds[0], /"--hosted"/, `${cmds[0]} — without --hosted the worker looks for a Mac's link that a container never makes`);
    for (const l of lines) assert.doesNotMatch(l, /\b(connect|link)\b/, `${l} — a hosted worker has no link step`);
  });

  test("every `docker run` the README gives names the plane, so a copied command does not refuse no_plane", () => {
    // The verifier of 2026-10-24: the plane has no default, and the commands as
    // printed passed none, so a stranger who copied them got exit 2.
    // The commands, not the prose: each fenced block's `docker run` up to the block's end.
    const blocks = readme.split("```").filter((_, i) => i % 2 === 1);
    // A run with its own --entrypoint (`git -C /work status`) does not start morning.
    const runs = blocks.flatMap((b) => b.split(/^docker run\b/m).slice(1)).filter((r) => !/--entrypoint\b/.test(r));
    assert.ok(runs.length >= 2, `HARNESS: found ${runs.length} docker run command(s) in deploy/README.md`);
    for (const r of runs) {
      assert.match(r, /-e (MORNING_API_BASE|MORNING_SUPABASE_REF) \\/, `a docker run with no plane:\ndocker run${r}`);
    }
  });

  test("the README never has the reader run `connect` or `link` as a step", () => {
    const steps = morningInvocations(codeLines(readme)).filter((i) => i.sub === "connect" || i.sub === "link");
    assert.deepEqual(steps.map((s) => s.line), [], "a hosted volume that ever held a connect link is refused with exit 2");
  });

  test("the README passes the plane token from the shell, never as a value", () => {
    assert.match(readme, /-e SESSIONTWIN_WORKER_TOKEN \\\n/);
    assert.doesNotMatch(readme, /SESSIONTWIN_WORKER_TOKEN=\S/);
  });

  test("the README asks `doctor --hosted`, and says the hosted image was never built or run", () => {
    assert.match(readme, /doctor --hosted/);
    assert.match(readme, /\*\*Status: UNVERIFIED\.\*\*/);
    assert.match(readme, /hosted[- ]mode\s+image\s+was\s+never\s+built\s+or\s+run/i);
  });

  test("every --flag the README passes to morning is one bin/morning.js or lib/*.js reads", () => {
    const flags = morningFlags(readme);
    assert.ok(flags.includes("--hosted") && flags.includes("--repo"), `flags found: ${flags.join(" ")}`);
    assert.deepEqual(unreadFlags(readme, src), [], "a flag morning never reads");
  });

  test("every -e name the README passes is one bin/morning.js or lib/*.js reads (git's own GIT_CONFIG_* aside)", () => {
    const names = envNames(readme);
    for (const n of ["SESSIONTWIN_WORKER_TOKEN", "ANTHROPIC_API_KEY", "MORNING_API_BASE"]) {
      assert.ok(names.includes(n), `${n} is not passed with -e; names found: ${names.join(" ")}`);
    }
    assert.deepEqual(unreadNames(readme, src), [], "a variable no line of morning reads");
  });

  test("the grep refuses a renamed variable and an invented flag — it is a check, not a formality", () => {
    const renamedSrc = src.replaceAll("SESSIONTWIN_WORKER_TOKEN", "SESSIONTWIN_HOSTED_TOKEN");
    assert.deepEqual(unreadNames(readme, renamedSrc), ["SESSIONTWIN_WORKER_TOKEN"]);
    const planted = readme.replace("doctor --hosted", "doctor --hosted --headless");
    assert.notEqual(planted, readme);
    assert.deepEqual(unreadFlags(planted, src), ["--headless"]);
    const plantedEnv = readme.replace("-e ANTHROPIC_API_KEY \\\n", "-e ANTHROPIC_API_KEY \\\n  -e MORNING_WORKER_SECRET \\\n");
    assert.deepEqual(unreadNames(plantedEnv, src), ["MORNING_WORKER_SECRET"]);
    // A name only a comment mentions is not read.
    assert.equal(sourceReadsEnv("// set NOT_READ_ANYWHERE here", "NOT_READ_ANYWHERE"), false);
  });

  test("no credential-shaped literal in the recipe or its README", () => {
    for (const [name, text] of [["deploy/Dockerfile", dockerfile], ["deploy/README.md", readme]]) {
      for (const re of SECRET_VALUE) assert.doesNotMatch(text, re, `${name} holds something shaped like a credential`);
    }
  });
});
