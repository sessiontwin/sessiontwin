/**
 * The container recipe in deploy/ carries no secret, and pins what it runs on.
 *
 * An image is copied, pushed, cached and inspected by people who were never
 * meant to hold the company's executor key or its Mission Control link. So the
 * key arrives at `docker run` time and the link lives in a mounted volume, and
 * this test refuses a Dockerfile that bakes either in — as ENV, as ARG (build
 * args are recorded in the image history), as a literal, or by copying a file
 * that holds one.
 *
 * It also refuses a floating Node: the worker must run on the Node major the
 * package declares it supports, and `node:latest` changes underneath a company.
 *
 * What it cannot hold: whether the image builds, and whether the executor
 * accepts the credential passed to it. Neither was run where this was written;
 * deploy/README.md says UNVERIFIED and names `morning doctor` as the decider.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

/** Instruction lines only — comments may NAME a secret to forbid it. */
function instructions(dockerfile) {
  return dockerfile
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

const SECRET_NAME = /(API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL(?!_STORE)|AUTH)/i;

/**
 * The ONLY names the image may set. A list of forbidden words caught only the
 * names someone thought of (`ENV MY_KEY=abc` passed it); an allowlist, like
 * the systemd unit's `SYSTEMD_FORWARDABLE_ENV`, refuses every name nobody
 * reviewed. Adding one is a reviewed edit to this list.
 */
const ALLOWED_ENV = new Set(["MORNING_CREDENTIAL_STORE", "NO_COLOR"]);
const ALLOWED_ARG = new Set(["CLAUDE_CODE_VERSION"]);

/** The names one ENV or ARG instruction sets, in either ENV form (`K=v …` or the legacy `K v`). */
function namesSet(line) {
  const [, kind, rest] = line.match(/^(ENV|ARG)\s+(.*)$/i);
  const tokens = rest.trim().split(/\s+/);
  if (kind.toUpperCase() === "ENV" && !tokens[0].includes("=")) return [tokens[0]];
  // `K="a b"` splits into fragments; a fragment is then read as a name and refused — stricter, never looser.
  return tokens.map((kv) => kv.split("=")[0]);
}

/** Every ENV / ARG name in a Dockerfile's instructions that the allowlist does not hold. */
function unlistedNames(dockerfile) {
  const out = [];
  for (const l of instructions(dockerfile).filter((x) => /^(ENV|ARG)\s/i.test(x))) {
    const allowed = /^ENV/i.test(l) ? ALLOWED_ENV : ALLOWED_ARG;
    for (const n of namesSet(l)) if (!allowed.has(n)) out.push(`${n} (${l})`);
  }
  return out;
}
const SECRET_VALUE = [/sk-ant-[A-Za-z0-9_-]{8,}/, /stwin_[A-Za-z0-9]{16,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];

describe("an always-on worker carries no secret", () => {
  const dockerfile = read("deploy/Dockerfile");
  const lines = instructions(dockerfile);
  const readme = read("deploy/README.md");

  test("every ENV and ARG name is on the allowlist — an unreviewed name is refused whatever it is called", () => {
    assert.deepEqual(unlistedNames(dockerfile), [], "a name the image sets that nobody reviewed — a credential is passed with docker run -e");
  });

  test("the allowlist check refuses a planted secret under a name no word list would guess", () => {
    const base = dockerfile;
    for (const plant of [
      "ENV MY_KEY=abc",
      "ENV MY_KEY abc",
      "ENV NO_COLOR=1 \\\n    OPENAI_KEY=abc",
      "ARG MY_KEY",
      "ARG DEPLOY_PASS=hunter2",
      "env lowercase_key=abc",
    ]) {
      const planted = base.replace("USER node", `${plant}\nUSER node`);
      assert.notDeepEqual(unlistedNames(planted), [], `${JSON.stringify(plant)} passed the allowlist`);
    }
  });

  test("no ENV or ARG names a credential", () => {
    for (const l of lines.filter((x) => /^(ENV|ARG)\s/i.test(x))) {
      const names = l.replace(/^(ENV|ARG)\s+/i, "").split(/\s+/).map((kv) => kv.split("=")[0]);
      for (const n of names) {
        assert.doesNotMatch(n, SECRET_NAME, `${l} — a credential is passed with docker run -e, never baked into the image`);
      }
    }
  });

  test("no credential-shaped literal anywhere in the recipe or its README", () => {
    for (const [name, text] of [["deploy/Dockerfile", dockerfile], ["deploy/README.md", readme]]) {
      for (const re of SECRET_VALUE) assert.doesNotMatch(text, re, `${name} holds something shaped like a credential`);
    }
    // The README shows the run-time form that copies the key from the shell, never a value.
    assert.match(readme, /-e ANTHROPIC_API_KEY \\\n/);
    assert.doesNotMatch(readme, /ANTHROPIC_API_KEY=\S/);
  });

  test("nothing that holds a credential is copied in, and the build context admits only the tarball", () => {
    for (const l of lines.filter((x) => /^(COPY|ADD)\s/i.test(x))) {
      assert.doesNotMatch(l, /\.morning|\.env\b|cli\.token|\.npmrc|\.claude/, `${l} copies a credential store into the image`);
      assert.match(l, /sessiontwin-morning-\*\.tgz/, `${l} — only the morning release tarball belongs in this image`);
    }
    const ignore = instructions(read("deploy/Dockerfile.dockerignore"));
    assert.deepEqual(ignore, ["*", "!sessiontwin-morning-*.tgz"]);
  });

  test("Node is pinned to one major the package supports", () => {
    const from = lines.filter((x) => /^FROM\s/i.test(x));
    assert.equal(from.length, 1, "one base image");
    const m = from[0].match(/^FROM\s+(?:--platform=\S+\s+)?node:(\d+)(?:[.-][\w.-]*)?(?:\s|$)/i);
    assert.ok(m, `${from[0]} — the base image must be node:<major>…, never node, node:latest or node:lts`);
    const major = Number(m[1]);
    const engines = JSON.parse(read("package.json")).engines.node;
    const floor = Number(String(engines).match(/>=\s*(\d+)/)[1]);
    assert.ok(major >= floor, `node:${major} is below the package's engines floor (${engines})`);
  });

  test("the credential store is a file in a mounted volume, and the worker is not root", () => {
    assert.ok(lines.some((l) => /^ENV\s.*\bMORNING_CREDENTIAL_STORE=file\b/.test(l)), "MORNING_CREDENTIAL_STORE=file");
    assert.ok(lines.some((l) => /^VOLUME\s.*\/home\/node\/\.morning/.test(l)), "~/.morning must be a volume, or every restart is unlinked");
    const users = lines.filter((l) => /^USER\s/i.test(l));
    assert.ok(users.length, "no USER — the worker and its participant would run as root");
    assert.doesNotMatch(users.at(-1), /^USER\s+(root|0)(:|\s|$)/i);
  });

  test("the README names git's dubious-ownership refusal of a mounted repository, and a remedy that survives a restart", () => {
    assert.match(readme, /detected dubious ownership/);
    assert.match(readme, /GIT_CONFIG_KEY_0=safe\.directory/);
    assert.match(readme, /GIT_CONFIG_VALUE_0=\/work/);
    // doctor's git row is `which git`; the README may not send their there for this.
    assert.doesNotMatch(readme, /doctor[^\n]*git rows/);
  });

  test("the README says which docker lifecycle loses `git config --global`: recreating the container, not restarting it", () => {
    // A named -d container keeps its writable layer across docker restart and stop/start; only a new container loses it.
    assert.doesNotMatch(readme, /restart forgets/);
    assert.match(readme, /docker restart[\s\S]{0,120}survives/);
    assert.match(readme, /recreating the container[^.]*loses it/);
  });

  test("the README does not claim the image was run", () => {
    assert.match(readme, /\*\*Status: UNVERIFIED\.\*\*/);
  });
});
