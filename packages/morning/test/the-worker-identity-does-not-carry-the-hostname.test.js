/**
 * The machine id Mission Control sees on every claim and heartbeat used to be
 * the hostname — on a Mac, usually the owner's name ("Jordans-MacBook-Pro").
 * It is now a random slug kept in ~/.morning/machine-id: stable across runs,
 * silent about who owns the Mac.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { machineIdFor } from "../lib/watch.js";

const repo = process.cwd();

function home() {
  return mkdtempSync(join(tmpdir(), "morning-machine-id-"));
}

test("the machine id never contains the hostname", () => {
  const h = home();
  const id = machineIdFor(repo, h);
  const host = hostname().replace(/[^a-zA-Z0-9._-]/g, "");
  assert.match(id, /^mac-[a-f0-9]{8}:/);
  if (host.length >= 3) assert.equal(id.includes(host), false, `hostname ${host} leaked into ${id}`);
  rmSync(h, { recursive: true, force: true });
});

test("the machine id is the same on the next run", () => {
  const h = home();
  const a = machineIdFor(repo, h);
  const b = machineIdFor(repo, h);
  assert.equal(a, b);
  assert.equal(readFileSync(join(h, ".morning", "machine-id"), "utf8").trim(), a.split(":")[0]);
  rmSync(h, { recursive: true, force: true });
});

test("two Macs get two ids", () => {
  const h1 = home();
  const h2 = home();
  assert.notEqual(machineIdFor(repo, h1).split(":")[0], machineIdFor(repo, h2).split(":")[0]);
  rmSync(h1, { recursive: true, force: true });
  rmSync(h2, { recursive: true, force: true });
});

test("a tampered machine-id file is not trusted as an identity", () => {
  const h = home();
  mkdirSync(join(h, ".morning"), { recursive: true });
  writeFileSync(join(h, ".morning", "machine-id"), "Jordans-MacBook-Pro\n");
  const id = machineIdFor(repo, h);
  assert.equal(id.includes("Jordans"), false);
  assert.match(id, /^mac-[a-f0-9]{8}:/);
  rmSync(h, { recursive: true, force: true });
});

test("a home where ~/.morning cannot be created still yields an id without the hostname", () => {
  const h = home();
  // A plain file where the directory should be: mkdir fails for every user, root included.
  writeFileSync(join(h, ".morning"), "not a directory");
  const a = machineIdFor(repo, h);
  const b = machineIdFor(repo, h);
  assert.match(a, /^mac-[a-f0-9]{8}:/);
  assert.equal(a, b, "within one process the fallback id is stable");
  rmSync(h, { recursive: true, force: true });
});
