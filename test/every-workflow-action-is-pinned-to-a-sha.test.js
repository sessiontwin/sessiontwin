/**
 * SEC-34 (security audit 2026-11-13). Every `uses:` in every GitHub workflow
 * and composite action in this monorepo names its action by a full 40-hex
 * commit SHA, not by a tag or a branch.
 *
 * WHY. `actions/checkout@v4` is a moving pointer: whoever controls the action's
 * repository (or a token of theirs) can move `v4` to new code, and every job
 * here runs that code on its next trigger with this repository's GITHUB_TOKEN
 * and whatever secrets the job holds. A commit SHA cannot be moved. The tag the
 * SHA was resolved from is kept as a trailing `# <tag>` comment, so a reader
 * (and an update bot) can still see which release it is.
 *
 * WHAT IS OUT OF SCOPE, AND STILL GRADED. A local action (`uses: ./...`) is
 * this repository's own code at the checked-out commit, so it passes. A docker
 * reference passes only when pinned by `@sha256:<64 hex>` digest; none exists
 * today, and a tag-pinned one would be refused here like any other.
 *
 * THE DISTINGUISHING OBSERVABLE: the list of `file:line uses: <ref>` findings.
 * Empty on a healthy tree; naming the exact line when one ref is a tag.
 *
 * HOW THIS COULD STOP BEING A CHECK (rule 11), AND WHAT STOPS THAT:
 *   - reading no files      → the harness requires the known workflow files
 *                             and a floor on how many were read;
 *   - reading no `uses:`    → a floor on how many refs were classified;
 *   - a `uses:` written in a form the line reader does not parse (quoted key,
 *     flow mapping `{ uses: x }`, `- uses:` vs `uses:` under `- name:`) →
 *     every occurrence of the word `uses:` outside a comment must have been
 *     classified, or the file is named as unreadable, which fails;
 *   - the classifier itself → planted refs of every form must be refused.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Every workflow and composite-action file in the monorepo, repo-relative. */
function workflowFiles() {
  const homes = [ROOT];
  for (const group of ["packages", "plugins", "apps"]) {
    const dir = join(ROOT, group);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) homes.push(p);
    }
  }
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.ya?ml$/.test(name)) out.push(relative(ROOT, p));
    }
  };
  for (const home of homes) {
    for (const sub of [join(".github", "workflows"), join(".github", "actions")]) {
      const dir = join(home, sub);
      if (existsSync(dir)) walk(dir);
    }
  }
  return out.sort();
}

const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /@sha256:[0-9a-f]{64}$/;

/** null when `ref` is pinned (or local); otherwise why it is not. */
export function refProblem(ref, comment) {
  if (ref.startsWith("./") || ref.startsWith("../")) return null;
  if (ref.startsWith("docker://")) return DIGEST.test(ref) ? null : "a docker image not pinned by @sha256 digest";
  const at = ref.lastIndexOf("@");
  if (at < 0) return "no @ref at all (the default branch, which moves)";
  const pin = ref.slice(at + 1);
  if (!SHA.test(pin)) return `pinned to "${pin}", a tag or branch that can be moved`;
  if (!/^#\s*\S/.test(comment || "")) return "pinned to a SHA with no `# <tag>` comment naming the release";
  return null;
}

/**
 * Every `uses:` in the text, as { line, ref, comment }, plus how many
 * occurrences of the bare word `uses:` there were outside comments — the two
 * counts must agree, or some form went unread.
 */
export function usesIn(text) {
  const found = [];
  let mentions = 0;
  const lines = String(text).split("\n");
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k];
    const code = line.replace(/(^|\s)#.*$/, "");
    mentions += (code.match(/(^|[\s{,'"-])uses['"]?\s*:/g) || []).length;
    // block form: `uses: x`, `- uses: x`, `"uses": x`, value optionally quoted, optional trailing comment
    const m = /^\s*(?:-\s+)?["']?uses["']?\s*:\s*(["']?)([^\s"'#]+)\1\s*(#.*)?$/.exec(line);
    if (m) { found.push({ line: k + 1, ref: m[2], comment: (m[3] || "").trim() }); continue; }
    // flow form: `{ uses: x, with: ... }` on one line
    for (const f of code.matchAll(/[{,]\s*["']?uses["']?\s*:\s*(["']?)([^\s,}"']+)\1/g)) {
      found.push({ line: k + 1, ref: f[2], comment: (line.match(/#.*$/) || [""])[0].trim() });
    }
  }
  return { found, mentions };
}

/** `file:line uses: ref — problem` for every unpinned ref, plus unread forms. */
export function findings(files, read) {
  const out = [];
  let classified = 0;
  for (const f of files) {
    const { found, mentions } = usesIn(read(f));
    if (found.length !== mentions) out.push(`${f}: ${mentions} uses: mentions but ${found.length} read — a form this reader does not parse`);
    for (const u of found) {
      classified += 1;
      const p = refProblem(u.ref, u.comment);
      if (p) out.push(`${f}:${u.line} uses: ${u.ref} — ${p}`);
    }
  }
  return { out, classified };
}

const read = (f) => readFileSync(join(ROOT, f), "utf8");

test("every `uses:` in every workflow and composite action is a local path or a 40-hex commit SHA (SEC-34)", () => {
  const files = workflowFiles();
  // Rule 11: reading nothing is not a pass.
  for (const must of [
    ".github/workflows/ci.yml", ".github/workflows/stwin.yml",
    "packages/stwin/.github/workflows/ci.yml", "packages/morning/.github/workflows/ci.yml",
    "plugins/workforce/.github/workflows/ci.yml",
  ]) assert.ok(files.includes(must), `harness failure: ${must} not found among ${files.length} files`);
  assert.ok(files.length >= 10, `harness failure: only ${files.length} workflow/action files read`);
  const { out, classified } = findings(files, read);
  assert.ok(classified >= 60, `harness failure: only ${classified} uses: refs classified`);
  assert.deepEqual(out, [], `unpinned action references:\n  ${out.join("\n  ")}`);
});

test("planted: every unpinned form is refused, and every pinned form passes", () => {
  const sha = "11d5960a326750d5838078e36cf38b85af677262";
  const refused = {
    "a major tag": "      - uses: actions/checkout@v4\n",
    "a full tag": "      - uses: actions/checkout@v4.4.0\n",
    "a branch": "      - uses: denoland/setup-deno@main\n",
    "no ref": "      - uses: actions/checkout\n",
    "a short SHA": `      - uses: actions/checkout@${sha.slice(0, 12)} # v4.4.0\n`,
    "a quoted ref": "      - uses: \"actions/checkout@v4\"\n",
    "a quoted key": "      - \"uses\": actions/checkout@v4\n",
    "uses under a name": "      - name: check out\n        uses: actions/checkout@v4\n",
    "a flow mapping": "      - { uses: actions/checkout@v4, with: { fetch-depth: 0 } }\n",
    "a reusable workflow by tag": "    uses: someone/workflows/.github/workflows/x.yml@v1\n",
    "a docker tag": "      - uses: docker://alpine:3.20\n",
    "a SHA with no tag comment": `      - uses: actions/checkout@${sha}\n`,
  };
  for (const [name, body] of Object.entries(refused)) {
    const { out } = findings(["planted.yml"], () => `jobs:\n  j:\n    steps:\n${body}`);
    assert.equal(out.length, 1, `${name}: expected one finding, got ${JSON.stringify(out)}`);
    assert.match(out[0], /^planted\.yml:\d+ uses: /, `${name}: the finding does not name the line: ${out[0]}`);
  }
  const passed = {
    "a pinned step": `      - uses: actions/checkout@${sha} # v4.4.0\n`,
    "a local action": "      - uses: ./.github/actions/stwin-runner-preflight\n",
    "a digest-pinned image": `      - uses: docker://alpine@sha256:${"a".repeat(64)}\n`,
    "a comment mentioning uses: v4": `      # uses: actions/checkout@v4 was the old line\n      - uses: actions/checkout@${sha} # v4.4.0\n`,
  };
  for (const [name, body] of Object.entries(passed)) {
    const { out, classified } = findings(["planted.yml"], () => `jobs:\n  j:\n    steps:\n${body}`);
    assert.deepEqual(out, [], `${name} was refused`);
    assert.equal(classified, 1, `${name}: harness failure, ${classified} refs classified`);
  }
});

test("planted: one unpinned line in the real ci.yml is named by file and line", () => {
  const f = ".github/workflows/ci.yml";
  const real = read(f);
  const at = real.indexOf("uses: actions/checkout@");
  assert.ok(at >= 0, "harness failure: ci.yml has no actions/checkout step to un-pin");
  const end = real.indexOf("\n", at);
  const planted = real.slice(0, at) + "uses: actions/checkout@v4" + real.slice(end);
  const line = real.slice(0, at).split("\n").length;
  const { out } = findings([f], (x) => (x === f ? planted : read(x)));
  assert.deepEqual(out, [`${f}:${line} uses: actions/checkout@v4 — pinned to "v4", a tag or branch that can be moved`]);
});
