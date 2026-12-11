/*
 * THE IMAGE-PULL REFUSAL NAMES THE REGISTRY IT TRIED, AND SUGGESTS ONLY ONE IT DID NOT.
 *
 * Stranger walk 2026-10-29 (finding R1, first seen 2026-10-24): with
 * `SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io` already set and Docker Hub
 * answering 30 × "429 Too Many Requests", `npm run selfhost` stopped with
 * "→ … run again with SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io npm run
 * selfhost" — the remedy the user had just applied. What got them through was
 * `mirror.gcr.io` (Google's Docker Hub cache) plus two re-tags (R2), which no
 * document said.
 *
 * DISTINGUISHING OBSERVABLES (rule 4): for each registry value, which
 * `SUPABASE_INTERNAL_IMAGE_REGISTRY=<x> npm run selfhost` line the refusal
 * prints, and whether it names the registry that was tried. Rule 11: a value
 * spelled with other case or spaces is still the registry that was tried.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { imagePullAdvice } from "../scripts/selfhost/lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const words = (s) => String(s).replace(/[`*]/g, "").replace(/\s+/g, " ").trim();
const suggests = (text, reg) => new RegExp(`SUPABASE_INTERNAL_IMAGE_REGISTRY=${reg.replace(/\./g, "\\.")} npm run selfhost`).test(words(text));

test("no registry set: it names the default it tried (public.ecr.aws) and suggests docker.io", () => {
  for (const v of [undefined, "", "   "]) {
    const a = imagePullAdvice(v);
    assert.match(words(a), /public\.ecr\.aws/, `registry ${JSON.stringify(v)}: the default that was tried is not named`);
    assert.ok(suggests(a, "docker.io"), `registry ${JSON.stringify(v)}: docker.io is not suggested: ${a}`);
  }
});

test("docker.io already set: it says docker.io was tried and does not suggest it again; it suggests mirror.gcr.io and where the steps are", () => {
  for (const v of ["docker.io", " Docker.IO "]) {
    const a = imagePullAdvice(v);
    assert.match(words(a), /SUPABASE_INTERNAL_IMAGE_REGISTRY=docker\.io was set/i, `registry ${JSON.stringify(v)}: what was tried is not named: ${a}`);
    assert.ok(!suggests(a, "docker.io"), `registry ${JSON.stringify(v)}: it recommends the registry that just failed: ${a}`);
    assert.ok(suggests(a, "mirror.gcr.io"), `registry ${JSON.stringify(v)}: no other registry is suggested: ${a}`);
    assert.match(words(a), /SELF-HOST\.md/, "the re-tag steps a mirror needs are not pointed to");
  }
});

test("mirror.gcr.io already set: it does not suggest it again; it suggests docker.io", () => {
  const a = imagePullAdvice("mirror.gcr.io");
  assert.match(words(a), /SUPABASE_INTERNAL_IMAGE_REGISTRY=mirror\.gcr\.io was set/);
  assert.ok(!suggests(a, "mirror.gcr.io"), a);
  assert.ok(suggests(a, "docker.io"), a);
});

test("another registry set: it is named as tried, and docker.io is suggested", () => {
  const a = imagePullAdvice("registry.example.org");
  assert.match(words(a), /SUPABASE_INTERNAL_IMAGE_REGISTRY=registry\.example\.org was set/);
  assert.ok(suggests(a, "docker.io"), a);
});

test("bin/selfhost.mjs prints imagePullAdvice for the registry it ran with, and carries no copy of the remedy", () => {
  const bin = read("bin/selfhost.mjs");
  assert.match(bin, /imagePullAdvice\(process\.env\.SUPABASE_INTERNAL_IMAGE_REGISTRY\)/, "the tested text is not the printed text");
  assert.doesNotMatch(bin, /SUPABASE_INTERNAL_IMAGE_REGISTRY=docker\.io/, "bin/selfhost.mjs carries its own copy of the remedy again");
});

test("SELF-HOST.md documents the mirror path that worked: mirror.gcr.io, the two re-tags, and what was not verified", () => {
  const md = read("SELF-HOST.md");
  const at = md.indexOf("## If something goes wrong");
  assert.ok(at >= 0, "no troubleshooting section");
  const section = words(md.slice(at, md.indexOf("\n## ", at + 5)));
  assert.match(section, /SUPABASE_INTERNAL_IMAGE_REGISTRY=mirror\.gcr\.io npm run selfhost/, "the mirror run is not documented");
  assert.match(section, /docker pull mirror\.gcr\.io\/library\/kong:\S+/, "the kong pull is not documented");
  assert.match(section, /docker tag mirror\.gcr\.io\/library\/kong:(\S+) mirror\.gcr\.io\/supabase\/kong:\1/, "the kong re-tag is not documented");
  assert.match(section, /docker pull mirror\.gcr\.io\/postgrest\/postgrest:\S+/, "the postgrest pull is not documented");
  assert.match(section, /docker tag mirror\.gcr\.io\/postgrest\/postgrest:(\S+) mirror\.gcr\.io\/supabase\/postgrest:\1/, "the postgrest re-tag is not documented");
  assert.match(section, /UNVERIFIED/, "the mirror's images are presented as Supabase's without saying that was not checked");
});
