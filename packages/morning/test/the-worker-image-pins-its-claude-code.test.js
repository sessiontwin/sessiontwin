/**
 * THE WORKER IMAGE INSTALLS ONE PINNED CLAUDE CODE, AND REFUSES TO FLOAT.
 *
 * Audit v2 (2026-10-20), roadmap item 8, "pin the Claude Code version":
 * deploy/Dockerfile said `ARG CLAUDE_CODE_VERSION=latest`, so every rebuild of
 * the hosted worker could put a different agent under a running company — one
 * nobody had run `doctor --hosted` against.
 *
 * Observables, each one a value that differs between the pinned recipe and the
 * floating one:
 *   · the ARG default is an exact x.y.z (it was the word `latest`);
 *   · the one Claude Code install reads that ARG, after the gate — a pin that
 *     no install reads is a pin that is not connected;
 *   · the gate's own shell command, run with sh exactly as Docker runs a RUN
 *     line, exits 0 for the pinned default and non-zero for `latest`, `next`,
 *     a range and an EMPTY value (npm reads `pkg@` as `*`, the newest release —
 *     the input that would make a check silently stop being one);
 *   · each check is shown to refuse a planted floating recipe;
 *   · the README carries the procedure for moving the pin.
 *
 * What it cannot hold: that the image builds, or that the pinned release
 * accepts the worker's credential. No image was built where this was written;
 * deploy/README.md says UNVERIFIED and names `doctor --hosted` as the decider.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

/** Instruction lines only, continuations joined — comments may name `latest` to forbid it. */
function instructions(dockerfile) {
  return dockerfile
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

const EXACT = /^[0-9]+\.[0-9]+\.[0-9]+$/;

/** The ARG default for CLAUDE_CODE_VERSION, or null when there is no default. */
function pinnedDefault(dockerfile) {
  const args = instructions(dockerfile).filter((l) => /^ARG\s+CLAUDE_CODE_VERSION\b/.test(l));
  if (args.length !== 1) return null;
  const m = args[0].match(/^ARG\s+CLAUDE_CODE_VERSION=(\S+)$/);
  return m ? m[1] : null;
}

/** Why this recipe does not install exactly the pinned version — or null when it does. */
function pinProblem(dockerfile) {
  const lines = instructions(dockerfile);
  const pin = pinnedDefault(dockerfile);
  if (!pin || !EXACT.test(pin)) return `ARG CLAUDE_CODE_VERSION default is ${JSON.stringify(pin)}, not an exact x.y.z`;
  const installs = lines.filter((l) => /^RUN\s/.test(l) && l.includes("@anthropic-ai/claude-code"));
  if (installs.length !== 1) return `${installs.length} RUN lines install @anthropic-ai/claude-code, expected exactly one`;
  if (!installs[0].includes('"@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"')) {
    return `the install does not read the pinned ARG: ${installs[0]}`;
  }
  const at = (l) => lines.indexOf(l);
  const argAt = lines.findIndex((l) => /^ARG\s+CLAUDE_CODE_VERSION\b/.test(l));
  const gate = gateLine(dockerfile);
  if (!gate) return "no RUN line refuses a CLAUDE_CODE_VERSION that is not an exact version";
  if (!(argAt < at(gate) && at(gate) < at(installs[0]))) return "the gate does not sit between the ARG and the install";
  return null;
}

/** The RUN instruction that gates the version, or null. */
function gateLine(dockerfile) {
  return instructions(dockerfile).find((l) => /^RUN\s+case\s+"\$\{CLAUDE_CODE_VERSION\}"/.test(l)) || null;
}

/** Run the gate's shell command the way Docker runs a shell-form RUN: /bin/sh -c, the ARG in the environment. */
function runGate(command, version) {
  const r = spawnSync("/bin/sh", ["-c", command], {
    encoding: "utf8",
    env: { PATH: process.env.PATH || "/usr/bin:/bin", CLAUDE_CODE_VERSION: version },
  });
  assert.equal(r.error, undefined, `harness: /bin/sh did not run: ${r.error}`);
  assert.equal(typeof r.status, "number", `harness: the gate did not exit (signal ${r.signal})`);
  return r;
}

describe("the worker image pins its Claude Code", () => {
  const dockerfile = read("deploy/Dockerfile");
  const readme = read("deploy/README.md");

  test("the ARG default is an exact x.y.z, and the one install reads it after the gate", () => {
    assert.equal(pinProblem(dockerfile), null);
  });

  test("the check refuses each planted floating recipe — it is a check, not a formality", () => {
    const pin = pinnedDefault(dockerfile);
    assert.ok(pin, "harness: no pinned default to plant over");
    const planted = {
      latest: dockerfile.replace(`ARG CLAUDE_CODE_VERSION=${pin}`, "ARG CLAUDE_CODE_VERSION=latest"),
      "no default": dockerfile.replace(`ARG CLAUDE_CODE_VERSION=${pin}`, "ARG CLAUDE_CODE_VERSION"),
      range: dockerfile.replace(`ARG CLAUDE_CODE_VERSION=${pin}`, "ARG CLAUDE_CODE_VERSION=^2.1.0"),
      "install ignores the pin": dockerfile.replace('"@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"', "@anthropic-ai/claude-code"),
      "a second, unpinned install": dockerfile.replace("USER node", "RUN npm install -g @anthropic-ai/claude-code@latest\nUSER node"),
      "no gate": dockerfile.replace(/RUN case "\$\{CLAUDE_CODE_VERSION\}"[\s\S]*?>&2; exit 1\n/, ""),
    };
    for (const [name, text] of Object.entries(planted)) {
      assert.notEqual(text, dockerfile, `harness: the ${name} plant changed nothing`);
      assert.notEqual(pinProblem(text), null, `the ${name} recipe passed the pin check`);
    }
  });

  test("the build gate passes the pinned default and refuses latest, next, a range and an empty value", () => {
    const gate = gateLine(dockerfile);
    assert.ok(gate, "no RUN line gates CLAUDE_CODE_VERSION");
    const command = gate.replace(/^RUN\s+/, "");
    const pin = pinnedDefault(dockerfile);
    const ok = runGate(command, pin);
    assert.equal(ok.status, 0, `the gate refused the pinned default ${pin}: ${ok.stderr}`);
    for (const bad of ["latest", "next", "stable", "", "^2.1.0", "~2.1.304", "2.1", "v2.1.304", "2.1.304-beta.1", "2.1.304 || >=3.0.0", "*", "2.1.304\nlatest", ".2.1.304", "2..1", "2.1.304.1"]) {
      const r = runGate(command, bad);
      assert.notEqual(r.status, 0, `the gate let ${JSON.stringify(bad)} through to npm`);
      assert.match(r.stderr, /must be an exact x\.y\.z version/, `refusing ${JSON.stringify(bad)} said nothing a reader can act on`);
    }
  });

  test("the README tells the operator how to move the pin, and no longer offers a floating default", () => {
    assert.match(readme, /^## Updating the pinned Claude Code$/m);
    const section = readme.split(/^## Updating the pinned Claude Code$/m)[1].split(/^## /m)[0];
    assert.match(section, /ARG CLAUDE_CODE_VERSION=<x\.y\.z>/, "the procedure does not name the line to change");
    assert.match(section, /npm view @anthropic-ai\/claude-code/, "the procedure does not say where to find a release");
    assert.match(section, /doctor --hosted/, "the procedure does not make doctor the decider before the worker is replaced");
    assert.doesNotMatch(readme, /default follows the registry/);
    assert.doesNotMatch(dockerfile, /CLAUDE_CODE_VERSION=latest/);
  });
});
