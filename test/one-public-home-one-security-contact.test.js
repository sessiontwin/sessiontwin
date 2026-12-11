// ONE PUBLIC HOME, ONE SECURITY CONTACT.
//
// Maintainer decision 2026-10-30: one public repository, sessiontwin/
// sessiontwin, holds the Company OS, packages/morning, packages/stwin and
// plugins/workforce. The separate repositories the packages were published
// to before carried {{OWNER}} and {{SECURITY_CONTACT}} placeholders, which the
// private workspace's publish.sh filled at publish time. Nothing in this
// repository fills them (verifier finding 10, 2026-10-30), so a placeholder
// here is what a reader sees: a security page nobody can report to, and an
// install line that names a repository that is not the public home.
//
// The observable: the tracked files a reader reads (not tests), the
// placeholder tokens and the old repository name in them, and the contact
// every SECURITY.md and CODE_OF_CONDUCT.md names.
//
// NO EXCEPTION (fix round 3, 2026-10-30). packages/stwin's SECURITY.md and
// CODE_OF_CONDUCT.md used to keep the contact placeholder, because stwin's own
// release leak gate refuses this product's name, so the address cannot be
// written there. They now point to the contact instead of naming it: "the
// security contact named in the SECURITY.md at the root of this repository".
// The rule is stricter than the exception it replaces: every SECURITY.md and
// CODE_OF_CONDUCT.md either names the one contact or points to the root
// SECURITY.md (which itself must name it), no e-mail address in any of them is
// a different one, and no file a reader reads carries a placeholder at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, basename, posix } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONTACT = "security@sessiontwin.ai";
const HOME = "sessiontwin/sessiontwin";
// Spelled in parts, so this file does not carry the tokens it hunts for.
const PLACEHOLDERS = ["OWNER", "SECURITY_CONTACT"].map((n) => ["{{", n, "}}"].join(""));
const OLD_HOME = /(?:github\.com\/|\b)[\w.{}-]+\/sessiontwin-workforce\b/;
// The pointer, compared on whitespace-normalised text. A file that carries it
// sends the reader to the root SECURITY.md; a markdown link it makes to a
// SECURITY.md must resolve to that file, not to itself or a package's own.
const POINTER = "the security contact named in the SECURITY.md at the root of this repository";
const ROOT_POLICY = "SECURITY.md";
const POINTERS = ["packages/stwin/SECURITY.md", "packages/stwin/CODE_OF_CONDUCT.md"];
const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** Why the policy at repository path `p` with text `text` does not reach the one contact, or [] when it does. */
export function contactFaults(p, text) {
  const faults = [];
  const flat = text.replace(/\s+/g, " ");
  for (const ph of PLACEHOLDERS) if (text.includes(ph)) faults.push(`carries ${ph}`);
  for (const a of flat.match(ADDRESS) || []) if (a.toLowerCase() !== CONTACT) faults.push(`names a different address: ${a}`);
  const names = flat.includes(CONTACT);
  const points = p !== ROOT_POLICY && flat.toLowerCase().includes(POINTER.toLowerCase());
  if (!names && !points) faults.push(`neither names ${CONTACT} nor points to the root ${ROOT_POLICY}`);
  if (points) {
    for (const m of text.matchAll(/\]\(\s*<?([^)\s>]+)>?\s*\)/g)) {
      const target = m[1].replace(/[#?].*$/, "");
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || basename(target) !== "SECURITY.md") continue;
      if (posix.normalize(posix.join(posix.dirname(p), target)) !== ROOT_POLICY) faults.push(`links ${target}, which is not the root ${ROOT_POLICY}`);
    }
  }
  return faults;
}

function tracked() {
  const r = spawnSync("git", ["-C", ROOT, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  assert.equal(r.status, 0, `harness failure: git ls-files did not run: ${r.stderr}`);
  return r.stdout.split("\0").filter(Boolean);
}
// What a reader reads: documents and manifests, not tests or fixtures.
const isTest = (p) => /(^|\/)(test|tests|__tests__|fixtures?)\//.test(p) || /\.test\.[cm]?[jt]s$/.test(p);
const isReadable = (p) => /\.(md|json|html|txt)$/.test(p) || /(^|\/)(NOTICE|LICENSE)$/.test(p);

const files = tracked();
const readerFiles = files.filter((p) => isReadable(p) && !isTest(p) && !p.includes("node_modules/"));
const policies = files.filter((p) => /^(SECURITY|CODE_OF_CONDUCT)\.md$/.test(basename(p)) && !isTest(p));

// Where a manifest sends a reader. Forbidding the old name is not enough
// (verifier round 2: plugins/workforce's plugin.json pointed at another real
// repository, sessiontwin/workforce, and this file stayed green), so
// every repository, homepage and bugs URL in a tracked package.json,
// plugin.json or marketplace.json must BE the public home, or a path under it.
const HOME_URL = /^https:\/\/github\.com\/sessiontwin\/sessiontwin(?:\/\S*)?$/;
const HOME_KEYS = new Set(["repository", "homepage", "bugs"]);
const manifests = files.filter((p) => /(^|\/)(package|plugin|marketplace)\.json$/.test(p) && !isTest(p) && !p.includes("node_modules/"));
// Every value under a HOME_KEYS key, anywhere in the manifest. A string is the
// URL; an object must carry a string `url`. Anything else is reported as it
// is, so a field this walk cannot read fails rather than being skipped.
function homeUrls(node, at = "") {
  const out = [];
  if (Array.isArray(node)) node.forEach((v, i) => out.push(...homeUrls(v, `${at}[${i}]`)));
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (HOME_KEYS.has(k)) out.push({ at: `${at}.${k}`, url: typeof v === "string" ? v : (v && typeof v.url === "string" ? v.url : JSON.stringify(v)) });
      else out.push(...homeUrls(v, `${at}.${k}`));
    }
  }
  return out;
}

test("the walk sees the files it grades (it is not vacuous)", () => {
  assert.ok(readerFiles.length > 200, `harness failure: only ${readerFiles.length} reader files listed`);
  for (const p of ["SECURITY.md", "plugins/workforce/SECURITY.md", "plugins/workforce/.claude-plugin/plugin.json", "plugins/workforce/README.md", ...POINTERS]) {
    assert.ok(readerFiles.includes(p), `harness failure: ${p} is not among the files read`);
  }
  assert.ok(policies.length >= 8, `harness failure: only ${policies.length} SECURITY/CODE_OF_CONDUCT files: ${policies.join(", ")}`);
});

test("no file a reader reads carries an unfilled placeholder", () => {
  const found = [];
  for (const p of readerFiles) {
    const text = readFileSync(join(ROOT, p), "utf8");
    for (const ph of PLACEHOLDERS) if (text.includes(ph)) found.push(`${p}: ${ph}`);
  }
  assert.deepEqual(found, []);
});

test("no file a reader reads sends them to a repository that is not the public home", () => {
  const found = [];
  for (const p of readerFiles) {
    const m = readFileSync(join(ROOT, p), "utf8").match(OLD_HOME);
    if (m) found.push(`${p}: ${m[0]}`);
  }
  assert.deepEqual(found, [], `the public home is ${HOME}`);
});

test(`every repository, homepage and bugs URL in a manifest is https://github.com/${HOME}`, () => {
  assert.ok(manifests.length >= 10, `harness failure: only ${manifests.length} manifests listed: ${manifests.join(", ")}`);
  const seen = [];
  const wrong = [];
  for (const p of manifests) {
    let json;
    try { json = JSON.parse(readFileSync(join(ROOT, p), "utf8")); } catch (e) { wrong.push(`${p}: not readable JSON (${e.message})`); continue; }
    for (const { at, url } of homeUrls(json)) {
      seen.push(`${p}${at}`);
      if (!HOME_URL.test(url)) wrong.push(`${p}${at}: ${url}`);
    }
  }
  for (const p of ["plugins/workforce/.claude-plugin/plugin.json.repository", "packages/morning/employees/.claude-plugin/plugin.json.repository"]) {
    assert.ok(seen.includes(p), `harness failure: ${p} was not read, so this test grades less than it says (read: ${seen.join(", ")})`);
  }
  assert.deepEqual(wrong, [], `the public home is https://github.com/${HOME}`);
});

test(`every SECURITY.md and CODE_OF_CONDUCT.md names ${CONTACT} or points to the root SECURITY.md, and names no other address`, () => {
  assert.ok(policies.includes(ROOT_POLICY), `harness failure: the root ${ROOT_POLICY} is not among the policies`);
  const wrong = [];
  const pointing = [];
  for (const p of policies) {
    const text = readFileSync(join(ROOT, p), "utf8");
    for (const f of contactFaults(p, text)) wrong.push(`${p}: ${f}`);
    if (!text.replace(/\s+/g, " ").includes(CONTACT)) pointing.push(p);
  }
  assert.deepEqual(wrong, []);
  // The pointer is only as good as what it points to: the root names the contact.
  assert.ok(readFileSync(join(ROOT, ROOT_POLICY), "utf8").replace(/\s+/g, " ").includes(CONTACT), `the root ${ROOT_POLICY} does not name ${CONTACT}`);
  assert.deepEqual(pointing.sort(), [...POINTERS].sort(), "harness failure: the files that reach the contact by the pointer are not the ones this file expects");
});

test("planted: the guard sees a placeholder, the old home and a missing contact", () => {
  const hit = (text) => PLACEHOLDERS.some((ph) => text.includes(ph));
  assert.ok(hit(`e-mail **${PLACEHOLDERS[1]}**`) && hit(`https://github.com/${PLACEHOLDERS[0]}/x`));
  for (const s of [`/plugin marketplace add ${PLACEHOLDERS[0]}/sessiontwin-workforce`, "https://github.com/someone/sessiontwin-workforce/security", "claude plugin marketplace add a-b/sessiontwin-workforce"]) {
    assert.match(s, OLD_HOME, s);
  }
  assert.doesNotMatch(`https://github.com/${HOME}/security/advisories/new`, OLD_HOME);
  assert.ok(!"Report to the maintainers.".replace(/\s+/g, " ").includes(CONTACT));
});

test("planted: a policy with a placeholder, a different address or a pointer elsewhere is refused; the contact and the pointer are not", () => {
  const ok = (p, t) => assert.deepEqual(contactFaults(p, t), [], `${p}: ${t}`);
  const bad = (p, t) => assert.notDeepEqual(contactFaults(p, t), [], `not refused: ${p}: ${t}`);
  ok("SECURITY.md", `e-mail **${CONTACT}**`);
  ok("packages/stwin/SECURITY.md", `report to the security contact named in the\nSECURITY.md at the root of this repository ([root](../../SECURITY.md))`);
  ok("packages/stwin/CODE_OF_CONDUCT.md", "privately to the security\ncontact named in the SECURITY.md at the root of this repository (`../../SECURITY.md`).");
  bad("packages/stwin/SECURITY.md", `e-mail **${PLACEHOLDERS[1]}**`);
  bad("packages/stwin/SECURITY.md", `e-mail **${PLACEHOLDERS[1]}**, or the security contact named in the SECURITY.md at the root of this repository`);
  bad("packages/stwin/SECURITY.md", "e-mail **security@example.org**");
  bad("packages/stwin/SECURITY.md", "the security contact named in the SECURITY.md at the root of this repository, or security@example.org");
  bad("plugins/workforce/SECURITY.md", `${CONTACT}, or conduct@example.org`);
  bad("packages/stwin/SECURITY.md", "the security contact named in the SECURITY.md at the root of this repository ([here](SECURITY.md))");
  bad("SECURITY.md", "the security contact named in the SECURITY.md at the root of this repository");
  bad("packages/stwin/CODE_OF_CONDUCT.md", "Report it to the maintainers.");
});

test("planted: a manifest URL that is not the public home is refused, in every shape it is written", () => {
  const bad = (doc) => homeUrls(doc).filter(({ url }) => !HOME_URL.test(url)).map(({ at }) => at);
  assert.deepEqual(bad({ repository: "https://github.com/sessiontwin/workforce" }), [".repository"]);
  assert.deepEqual(bad({ repository: "https://github.com/sessiontwin/sessiontwin-workforce" }), [".repository"]);
  assert.deepEqual(bad({ repository: { type: "git", url: "https://github.com/sessiontwin/morning" } }), [".repository"]);
  assert.deepEqual(bad({ bugs: { email: "x@example.org" } }), [".bugs"], "a bugs field with no url is not skipped");
  assert.deepEqual(bad({ plugins: [{ homepage: "https://example.org" }] }), [".plugins[0].homepage"], "a nested entry is read");
  assert.deepEqual(bad({ repository: `https://github.com/${HOME}`, homepage: `https://github.com/${HOME}/tree/main/plugins/workforce`, bugs: { url: `https://github.com/${HOME}/issues` } }), []);
});
