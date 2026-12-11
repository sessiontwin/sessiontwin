/**
 * THE WORKER IMAGE KEEPS ITS PLANE TOKEN FROM THE PARTICIPANT.
 *
 * Audit v2 (2026-10-20) F11, roadmap item 8, "pass the hosted token over a fd
 * or file, not the initial environ": Docker puts SESSIONTWIN_WORKER_TOKEN in
 * the initial environment of PID 1 (tini) and of morning. `holdHostedToken`
 * deletes it from process.env, but a deleted variable stays in
 * /proc/<pid>/environ, which every process of the same user may read — and the
 * participant runs as that user. The M8 verifier: a child of a real morning
 * process printed "participant read parent environ: SESSIONTWIN_WORKER_TOKEN=…".
 * A file or a descriptor would not close it (the same user reads the file),
 * and a separate participant user cannot do governed work yet
 * (stwin/src/participant-isolate.js, "ISOLATION AND GOVERNED EFFECTS CANNOT
 * BOTH WORK AS BUILT").
 *
 * What closes it is the kernel's dumpability rule: a process started from a
 * binary its user may execute but not read is non-dumpable, and its /proc
 * entries (environ, mem, fd) are then root's — no same-user process without
 * CAP_SYS_PTRACE may open them. So the image starts tini and morning from
 * execute-only binaries, through `env` (the container runtime's own first exec
 * can read any file, so the kernel does not mark that one).
 *
 * Two layers, two guards:
 *   · the RECIPE: the ENTRYPOINT starts env → tini → an execute-only node →
 *     morning.js, the RUN that makes them execute-only runs as root before
 *     USER, and the participant's node is left readable. Each is shown to
 *     refuse a planted recipe that drops it.
 *   · the KERNEL, on Linux: with the modes the recipe applies, a child of the
 *     process holding the token cannot read its parent's environ — and, the
 *     control, a child of a process started from a READABLE node can. On a
 *     host without /proc (macOS) this arm says so and does not pass.
 *
 * What it cannot hold: the PID 1 half (that the runtime's first exec is not
 * judged, and env's is) needs a real container. It was measured in this image
 * on 2026-10-20 and is recorded in deploy/README.md, not repeated here.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, chownSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
// uid 65534 must reach the probe binary; a 0700 TMPDIR made this a HARNESS failure (QA-34).
import { worldTraversableTmpdir } from "./helpers/world-traversable-tmp.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOCKERFILE = readFileSync(join(ROOT, "deploy", "Dockerfile"), "utf8");

/** Instruction lines only, continuations joined — comments may name what they forbid. */
function instructions(dockerfile) {
  return dockerfile
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

/** The base image's node — what `#!/usr/bin/env node` (the `morning` shim) runs. */
const IMAGE_NODE = "/usr/local/bin/node";
/** Mode of a file the recipe never chmods: the base image's 0755. */
const DEFAULT_MODE = 0o755;

function entrypoint(dockerfile) {
  const e = instructions(dockerfile).filter((l) => /^ENTRYPOINT\s/i.test(l));
  if (e.length !== 1) return null;
  try {
    const argv = JSON.parse(e[0].replace(/^ENTRYPOINT\s+/i, ""));
    return Array.isArray(argv) ? argv : null;
  } catch {
    return null;
  }
}

/** The mode the recipe's root-run `chmod` gives `path` before USER, or the base image default. */
function modeOf(dockerfile, path) {
  const lines = instructions(dockerfile);
  const lastUser = lines.map((l, i) => (/^USER\s/i.test(l) ? i : -1)).filter((i) => i >= 0).pop() ?? lines.length;
  let mode = DEFAULT_MODE;
  lines.forEach((l, i) => {
    if (i > lastUser || !/^RUN\s/i.test(l)) return;
    for (const m of l.matchAll(/\bchmod\s+(0?[0-7]{3,4})\s+([^&;|]+)/g)) {
      if (m[2].trim().split(/\s+/).includes(path)) mode = parseInt(m[1], 8);
    }
  });
  return mode;
}

/** Is `copy` made from the image's node by a root RUN before USER? */
function copiedFromNode(dockerfile, copy) {
  const lines = instructions(dockerfile);
  const lastUser = lines.map((l, i) => (/^USER\s/i.test(l) ? i : -1)).filter((i) => i >= 0).pop() ?? lines.length;
  return lines.slice(0, lastUser).some((l) => /^RUN\s/i.test(l) && l.includes(`cp ${IMAGE_NODE} ${copy}`));
}

/** Can the image's user (not root, not the owner) read a root-owned file of this mode? */
const userCanRead = (mode) => (mode & 0o4) !== 0;
const userCanExec = (mode) => (mode & 0o1) !== 0;

/**
 * Why this recipe leaves the plane token readable to a same-user process — or
 * null when every holder of it starts non-dumpable.
 */
function recipeProblem(dockerfile) {
  const argv = entrypoint(dockerfile);
  if (!argv) return "no exec-form ENTRYPOINT";
  const at = argv.findIndex((a) => /\/bin\/morning\.js$/.test(a));
  if (at < 0) return `the ENTRYPOINT starts morning through its shim (${JSON.stringify(argv)}), so morning runs on ${IMAGE_NODE}, which its user can read`;
  const node = argv[at - 1];
  const tiniAt = argv.indexOf("/usr/bin/tini");
  if (tiniAt < 0 || argv[tiniAt + 1] !== "--" || tiniAt + 2 !== at - 1) return `PID 1 is not tini starting morning's node: ${JSON.stringify(argv)}`;
  if (tiniAt === 0) return "tini is the runtime's first exec, which the kernel does not judge — PID 1 stays dumpable and its environ holds the token";
  if (argv[0] !== "/usr/bin/env" || tiniAt !== 1) return `the first exec is not env re-executing tini: ${JSON.stringify(argv)}`;
  for (const [what, path] of [["tini", "/usr/bin/tini"], ["morning's node", node]]) {
    const mode = modeOf(dockerfile, path);
    if (userCanRead(mode) || !userCanExec(mode)) return `${what} (${path}) is mode ${mode.toString(8)}: its user must execute it and must not read it`;
  }
  if (node === IMAGE_NODE) return `morning's node is ${IMAGE_NODE} itself — the participant would start non-dumpable too`;
  if (!copiedFromNode(dockerfile, node)) return `${node} is not made from ${IMAGE_NODE} by a root RUN before USER`;
  if (modeOf(dockerfile, IMAGE_NODE) !== DEFAULT_MODE) return `${IMAGE_NODE} was chmodded — the participant's node must stay as the base image ships it`;
  return null;
}

/** The node binary the recipe runs morning on. */
function morningNode(dockerfile) {
  const argv = entrypoint(dockerfile) || [];
  const at = argv.findIndex((a) => /\/bin\/morning\.js$/.test(a));
  return at > 0 ? argv[at - 1] : IMAGE_NODE;
}

const HOLDER = `
  const { spawnSync } = require("node:child_process");
  // What holdHostedToken does: the value leaves process.env before any child.
  delete process.env.SESSIONTWIN_WORKER_TOKEN;
  const r = spawnSync("/bin/sh", ["-c", 'cat "/proc/$PPID/environ"'], { env: process.env });
  process.stdout.write(JSON.stringify({
    ran: true,
    childEnvHasToken: "SESSIONTWIN_WORKER_TOKEN" in process.env,
    status: r.status,
    leaked: String(r.stdout || "").includes(process.argv[1]),
    stderr: String(r.stderr || ""),
  }));
`;

/**
 * Start a process holding the token in its INITIAL environment the way the
 * image starts morning — through env, on a node of `mode` — and have its child
 * (the participant's position) read the parent's /proc environ. As root the
 * holder runs as nobody, so the file is root's and the mode's "other" bits
 * decide, as they do for `node` in the image; as a user, the owner bits are
 * set to the same thing.
 */
function childOfHolderReads(mode) {
  const dir = mkdtempSync(join(worldTraversableTmpdir(), "worker-dumpable-"));
  try {
    chmodSync(dir, 0o755);
    const bin = join(dir, "node");
    copyFileSync(process.execPath, bin);
    const asRoot = process.getuid() === 0;
    const other = mode & 0o7;
    chmodSync(bin, asRoot ? mode : (other << 6) | (other << 3) | other);
    if (asRoot) chownSync(bin, 0, 0);
    const token = `stsa_dumpable_probe_${process.pid}_${Date.now()}`;
    const r = spawnSync("/usr/bin/env", [bin, "-e", HOLDER, token], {
      env: { PATH: "/usr/bin:/bin", SESSIONTWIN_WORKER_TOKEN: token },
      encoding: "utf8",
      cwd: dir,
      ...(asRoot ? { uid: 65534, gid: 65534 } : {}),
    });
    let seen = null;
    try { seen = JSON.parse(r.stdout); } catch { seen = null; }
    assert.ok(seen?.ran, `HARNESS — the holder never ran (status ${r.status}, error ${r.error}): ${r.stdout} ${r.stderr}`);
    assert.equal(seen.childEnvHasToken, false, "HARNESS — the token was not taken out of the holder's env before the child");
    return seen;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const LINUX_PROC = process.platform === "linux" && existsSync("/proc/self/environ");

describe("the worker image keeps its plane token from the participant", () => {
  test("the recipe starts every holder of the token non-dumpable: env → tini → an execute-only node → morning.js", () => {
    assert.equal(recipeProblem(DOCKERFILE), null, recipeProblem(DOCKERFILE));
  });

  test("the check refuses each planted recipe that leaves a holder readable", () => {
    const entry = instructions(DOCKERFILE).find((l) => /^ENTRYPOINT\s/i.test(l));
    const argv = entrypoint(DOCKERFILE);
    const plant = (next) => DOCKERFILE.replace(entry, `ENTRYPOINT ${JSON.stringify(next)}`);
    const plants = {
      "tini as the runtime's first exec": plant(argv.slice(1)),
      "morning through its shim": plant(["/usr/bin/env", "/usr/bin/tini", "--", "morning"]),
      "morning on the participant's node": plant([...argv.slice(0, 3), IMAGE_NODE, argv.at(-1)]),
      "a readable copy": DOCKERFILE.replace(/chmod 0711 /, "chmod 0755 "),
      "the participant's node made execute-only": DOCKERFILE.replace(/chmod 0711 /, `chmod 0711 ${IMAGE_NODE} `),
    };
    for (const [name, text] of Object.entries(plants)) {
      assert.notEqual(text, DOCKERFILE, `HARNESS — the plant "${name}" changed nothing`);
      assert.notEqual(recipeProblem(text), null, `the check passed a recipe with ${name}`);
    }
  });

  test("on Linux: a child of morning started as the recipe starts it cannot read the token — and a child of a readable node can", { skip: LINUX_PROC ? false : `no /proc on ${process.platform} — this arm measures a Linux kernel rule and is NOT run here` }, () => {
    const mode = modeOf(DOCKERFILE, morningNode(DOCKERFILE));
    const control = childOfHolderReads(DEFAULT_MODE);
    assert.equal(control.leaked, true, `CONTROL — a child of a process on a readable node could not read its parent's environ, so this arm cannot tell anything apart: ${JSON.stringify(control)}`);
    const recipe = childOfHolderReads(mode);
    assert.equal(recipe.leaked, false, `the participant read the plane token from morning's /proc environ (morning's node is mode ${mode.toString(8)}): ${JSON.stringify(recipe)}`);
    assert.notEqual(recipe.status, 0, `the read did not fail — it found nothing to leak by accident: ${JSON.stringify(recipe)}`);
  });
});
