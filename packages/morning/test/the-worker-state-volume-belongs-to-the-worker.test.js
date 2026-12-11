/**
 * THE WORKER'S STATE VOLUME BELONGS TO THE WORKER.
 *
 * deploy/README.md tells the operator to `docker volume create morning-state`
 * and mount it at /home/node/.morning. Docker initialises a new volume from the
 * image's directory at that path — owner included — and when the image has no
 * such directory, the volume is created owned by root. The recipe never made
 * one, so the worker (USER node) could not write machine-id, hosted.json or
 * its claims. Found by building the image for the first time (audit v2 M8,
 * 2026-10-20): with a named volume `doctor --hosted` crashed with EACCES on
 * /home/node/.morning, and `watch --hosted` stopped with "could not write
 * /home/node/.morning/hosted.json".
 *
 * Observable: in the recipe, a root RUN before USER creates the VOLUME's
 * directory owned by node, mode 0700, and the VOLUME comes after it. The check
 * is shown to refuse the recipe without that line, and one that creates it
 * after USER (where the RUN would not be root and could not chown).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOCKERFILE = readFileSync(join(ROOT, "deploy", "Dockerfile"), "utf8");

function instructions(dockerfile) {
  return dockerfile
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

/** Why a fresh volume at the state path would not be writable by the worker — or null. */
function volumeProblem(dockerfile) {
  const lines = instructions(dockerfile);
  const volAt = lines.findIndex((l) => /^VOLUME\s/i.test(l));
  if (volAt < 0) return "no VOLUME";
  const path = JSON.parse(lines[volAt].replace(/^VOLUME\s+/i, ""))[0];
  const userAt = lines.findIndex((l) => /^USER\s/i.test(l));
  const makes = lines.findIndex((l) => /^RUN\s/i.test(l) && new RegExp(`install -d -o node -g node -m 0700 ${path}(\\s|$)`).test(l));
  if (makes < 0) return `nothing creates ${path} owned by node — a new volume there is root's`;
  if (userAt >= 0 && makes > userAt) return `${path} is created after USER, where the RUN cannot give it to node`;
  if (makes > volAt) return `${path} is created after the VOLUME is declared`;
  return null;
}

test("the state directory is node's in the image, before the VOLUME a new volume is copied from", () => {
  assert.equal(volumeProblem(DOCKERFILE), null, volumeProblem(DOCKERFILE));
});

test("the check refuses a recipe without the line, and one that makes it after USER", () => {
  const line = instructions(DOCKERFILE).find((l) => /^RUN install -d -o node/.test(l));
  assert.ok(line, "HARNESS — the recipe has no install -d line to plant against");
  const without = DOCKERFILE.replace(`${line}\n`, "");
  assert.notEqual(without, DOCKERFILE, "HARNESS — removing the line changed nothing");
  assert.notEqual(volumeProblem(without), null, "the check passed a recipe that never creates the directory");
  const late = without.replace("WORKDIR /home/node", `WORKDIR /home/node\n${line}`);
  assert.notEqual(late, without, "HARNESS — the late plant changed nothing");
  assert.notEqual(volumeProblem(late), null, "the check passed a recipe that creates it as node, after USER");
});
