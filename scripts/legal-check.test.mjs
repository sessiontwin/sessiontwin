/**
 * legal-check discriminates, both ways — or it is not a gate.
 *
 * `scripts/legal-check.mjs` was rewritten on 2026-10-04 (plan item E3) to grade
 * the Supabase-era legal set. Its predecessor PASSED L2 and L5 against pages
 * that still said the product runs on Base44, because those conditions REQUIRED
 * Base44 facts. A gate that passes the wrong document is the defect; this file
 * is the proof the new one does not.
 *
 * The shape of every case: one compliant `legal/` fixture, built in a temp tree
 * whose every other directory is a symlink to THIS checkout, so the derivation
 * reads the real code. The compliant fixture must exit 0. Then exactly one
 * planted defect per case, and the gate must refuse it — exit 1 for a document
 * the code contradicts, exit 2 for a surface it cannot measure — and NAME what
 * it refused. Rule 4: the value that differs between the healthy and broken run
 * is the exit code and the named item, and both are asserted.
 *
 * Not wired into `npm test` (that runs `test/*.test.js`, another lane's
 * directory). Run it as: node --test scripts/legal-check.test.mjs
 */
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, mkdirSync, readdirSync, symlinkSync, cpSync, writeFileSync,
  readFileSync, lstatSync, unlinkSync, rmdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { runLegalCheck, derivePlane, stripHistory, derivePersonalTables, dataMapTables } from "./legal-check.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const quiet = () => {};
const temps = [];

/** Removes a temp tree WITHOUT following its symlinks into this checkout. */
function removeTree(p) {
  const st = lstatSync(p, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isSymbolicLink() || !st.isDirectory()) { unlinkSync(p); return; }
  for (const e of readdirSync(p)) removeTree(join(p, e));
  rmdirSync(p);
}
after(() => { for (const t of temps) removeTree(t); });

/** A temp tree: every top-level entry of ROOT symlinked, except `legal/`
 *  (written fresh) and each path in `copy` (made real, so it can be mutated —
 *  its ancestors become real directories whose other children stay symlinks). */
function makeRoot(copy = []) {
  const dir = mkdtempSync(join(tmpdir(), "legal-check-"));
  temps.push(dir);
  for (const e of readdirSync(ROOT)) {
    if (e === "legal" || e === ".git") continue;
    symlinkSync(join(ROOT, e), join(dir, e));
  }
  mkdirSync(join(dir, "legal"));
  const realDirs = new Set();
  const replaceLink = (rel) => {
    const st = lstatSync(join(dir, rel), { throwIfNoEntry: false });
    assert.ok(!st || st.isSymbolicLink(), `refusing to replace a real path in the temp tree: ${rel}`);
    if (st) unlinkSync(join(dir, rel));
  };
  for (const rel of copy) {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const anc = parts.slice(0, i).join("/");
      if (realDirs.has(anc)) continue;
      replaceLink(anc);
      mkdirSync(join(dir, anc));
      realDirs.add(anc);
      for (const e of readdirSync(join(ROOT, anc))) symlinkSync(join(ROOT, anc, e), join(dir, anc, e));
    }
    replaceLink(rel);
    cpSync(join(ROOT, rel), join(dir, rel), { recursive: true });
  }
  return dir;
}

const NAMES = {
  supabase: "Supabase", cloudflare: "Cloudflare", stripe: "Stripe", anthropic: "Anthropic",
  openai: "OpenAI", github: "GitHub", google: "Google", ayrshare: "Ayrshare", fly: "Fly.io",
  "push-services": "Browser push services",
};

const page = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body>
<a class="skip" href="#main">Skip to content</a>
<main id="main">
<h1>${title}</h1>
<div class="draft"><strong>Draft — not yet reviewed by a lawyer.</strong> For legal review.</div>
${body}
<section class="counsel"><h2>Open questions for counsel</h2><ul><li>Everything above.</li></ul></section>
</main>
<footer><a href="../">Home</a> <a href="./index.html">Legal home</a></footer>
</body></html>
`;

/* The Location column: a placeholder is not a claim; the two recipients whose
 * region the gate can read a fact for carry a true one. */
const LOCATIONS = {
  supabase: "Frankfurt, Germany (eu-central-1)",
  fly: "Amsterdam region (<code>mcp/fly.toml</code>)",
};

function recipientsTable(ids, extraRows = "") {
  const rows = ids.map((id) => {
    if (!NAMES[id]) throw new Error(`the derivation reached "${id}", which this test has no display name for — add it to NAMES`);
    return `<tr data-processor="${id}"><td>${NAMES[id]}</td><td>what it receives</td><td>${LOCATIONS[id] || "[COUNSEL: per its terms]"}</td></tr>`;
  }).join("\n");
  return `<table data-recipients><tr><th>Recipient</th><th>What</th><th>Location</th></tr>
${rows}
<tr data-processor="base44" data-history><td>Base44 (Wix) — the former platform, used until 2026-08-22; it receives nothing now</td><td>—</td><td>—</td></tr>
${extraRows}
</table>`;
}

/* The clauses L10 requires. Placeholders stand where counsel has not decided:
 * a [COUNSEL: …] is an honest draft, and L10 must not fail it. */
const TERMS_CLAUSES = `<p>You grant us the licence needed to run the service.</p>
<h2>7. Disclaimers</h2><p>The Service is provided "as is" and "as available", without warranties of any kind.</p>
<h2>8. Limitation of liability</h2><p>The operator will not be liable for indirect damages, and its total liability is limited to [COUNSEL: cap].</p>
<h2>10. Termination</h2><p>You may stop using the Service at any time. We may suspend or terminate access for breach.</p>
<h2>11. Changes</h2><p>We may update these terms and will revise the date.</p>
<h2>12. Governing law</h2><p>These terms are governed by the laws of [COUNSEL: jurisdiction].</p>`;
const DPA_CLAUSES = `
<h2>3. Sub-processors</h2><p>The Customer authorises the sub-processors listed above.</p>
<h2>4. Personal data breaches</h2><p>We will notify the Customer without undue delay of a breach.</p>
<h2>5. Deletion and return</h2><p>Deleting a company deletes its records. Return: there is no export function; a copy is returned on request by email.</p>`;
/* The shipped landing (bin/prepare.js -> public/clearline-landing-v4.html) has
 * no <main> and no skip link today. A statement that SAYS so is true; L3
 * accepts a gap the statements declare and fails one they hide. */
const LANDING_GAPS = `<table><tr data-gap="landing:main landing:skip"><td>The landing page has no main landmark and no skip link.</td></tr></table>`;

/** A legal/ set that satisfies every condition, built from what the code reaches. */
function compliantDocs(root) {
  const plane = derivePlane(root);
  const ids = [...plane.recipients.keys()].sort();
  const storage = plane.storage.map((s) => `<tr><td><code>${s.name === "auth-token" ? "sb-&lt;project&gt;-auth-token" : s.name === "code-verifier" ? "sb-&lt;project&gt;-auth-token-code-verifier" : s.name}</code></td><td>${s.name === "service worker" ? "service worker" : "storage"}</td></tr>`).join("\n");
  const history = `<p data-history>Until 2026-08-22 the service ran on Base44, the former platform; that is history.</p>`;
  return {
    "index.html": page("Legal", ["privacy-policy", "terms", "cookies", "accessibility", "dpa", "security"]
      .map((d) => `<a href="./${d}.html">${d}</a>`).join("\n") + `<a href="./accessibility.he.html">he</a>`),
    "privacy-policy.html": page("Privacy Policy", `${recipientsTable(ids)}
<p>Whether Anthropic may train on what we send it is an open question for counsel.</p>
${history}
<h2>Evidence map</h2><p><code>supabase/functions/workspace/index.ts</code></p>`),
    "terms.html": page("Terms", TERMS_CLAUSES),
    "cookies.html": page("Cookies", `<table>${storage}</table>
<p>Cloudflare, which hosts the site, may add Real User Monitoring (<code>/cdn-cgi/rum</code>) and
network error reports (<code>NEL</code>) on its own; this site's code sets neither.</p>
<p data-history>Formerly, base44_analytics_session_id was set by the previous platform.</p>`),
    "accessibility.html": page("Accessibility", `<p>Statement.</p>${LANDING_GAPS}`),
    "accessibility.he.html": page("נגישות", `<p>שאלות פתוחות</p>${LANDING_GAPS}`),
    "dpa.html": page("Data processing", recipientsTable(ids) + DPA_CLAUSES),
    "security.html": page("Security", "<p>Report to security@sessiontwin.ai.</p>"),
    // L12: the map names every personal-data table the migrations create.
    "_data-map.md": "# Data map\n\nEvery row traces to `supabase/functions/workspace/index.ts`.\n\n"
      + derivePersonalTables(root).personal.map((t) => `- \`${t.name}\`\n`).join(""),
  };
}

function writeDocs(root, docs) {
  for (const [name, body] of Object.entries(docs)) writeFileSync(join(root, "legal", name), body);
}

function grade(root) {
  const lines = [];
  const r = runLegalCheck({ root, print: (s) => lines.push(s) });
  return { ...r, out: lines.join("\n") };
}

const failed = (r, id) => r.results.find((x) => x.id === id);

describe("legal-check grades the Supabase-era set against the code", () => {
  it("the derivation reads the code: the plane is reached, the plane it left is not", () => {
    const plane = derivePlane(ROOT);
    assert.deepEqual(plane.problems, [], "the derivation itself failed — L2 graded an incomplete surface");
    for (const id of ["supabase", "cloudflare", "stripe"]) {
      assert.ok(plane.recipients.has(id), `the code no longer reaches ${id}, or the derivation stopped seeing it`);
    }
    for (const id of ["base44", "wix", "esm-sh"]) {
      assert.ok(!plane.recipients.has(id), `the derivation says the shipped code reaches ${id}: ${plane.recipients.get(id)}`);
    }
    for (const name of ["st_site_ok", "stwin-shell-v1", "auth-token", "stwin_workspace_id"]) {
      assert.ok(plane.storage.some((s) => s.name === name), `the storage derivation no longer finds ${name}`);
    }
  });

  it("a compliant set PASSES — exit 0, so the refusals below are refusals and not a gate that always says no", () => {
    const root = makeRoot();
    writeDocs(root, compliantDocs(root));
    const r = grade(root);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /ALL CONDITIONS PASS/);
  });

  const planted = [
    {
      name: "a privacy policy that drops Stripe, which the code calls",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace(/<tr data-processor="stripe">.*?<\/tr>/, ""); },
      cond: "L2", names: /privacy-policy\.html: omits stripe, which the code reaches — .*stripe-checkout\.ts:\d+/,
    },
    {
      name: "a sub-processor list naming OpenAI, which no code calls",
      edit: (d) => { d["dpa.html"] = d["dpa.html"].replace("</table>", `<tr data-processor="openai"><td>OpenAI</td><td>LLM calls</td></tr></table>`); },
      cond: "L2", names: /dpa\.html: names openai as a current recipient/,
      also: ["L8"], // the row's text names OpenAI in prose too, and L8 sees it — two views of one defect
    },
    {
      name: "a recipient row with an id the gate does not know",
      edit: (d) => { d["dpa.html"] = d["dpa.html"].replace("</table>", `<tr data-processor="mailchimp"><td>Mailchimp</td><td>email</td></tr></table>`); },
      cond: "L2", names: /data-processor="mailchimp" is not a vendor this gate knows/,
    },
    {
      name: "a recipient row with no id at all",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("</table>", `<tr><td>Someone</td><td>everything</td></tr></table>`); },
      cond: "L2", names: /a recipients row carries no data-processor id/,
    },
    {
      name: "a privacy policy that loses its recipients table",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("<table data-recipients>", "<table>"); },
      cond: "L2", names: /privacy-policy\.html: no <table data-recipients>/,
    },
    {
      name: "the AI provider's training terms left unaddressed",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace(/<p>Whether Anthropic may train.*?<\/p>/, ""); },
      cond: "L2", names: /the code calls anthropic, and no sentence naming it addresses whether it trains/,
    },
    {
      name: "terms that still say Base44 hosts the data (the 2026-10-04 live sentence)",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace("</main>", "<p>The Service depends on Base44 (hosting, database, auth, AI routing).</p></main>"); },
      cond: "L8", names: /terms\.html: names base44 1× outside data-history/,
    },
    {
      name: "a live Base44 claim wrapped in data-history without saying it is history",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace("</main>", "<p data-history>Base44 hosts all customer data.</p></main>"); },
      cond: "L8", names: /terms\.html: a data-history element does not say it is history/,
    },
    {
      name: "a Base44-era sub-processor named in prose",
      edit: (d) => { d["dpa.html"] = d["dpa.html"].replace("</main>", "<p>Logs go to Langfuse.</p></main>"); },
      cond: "L8", names: /dpa\.html: names langfuse 1× outside data-history/,
    },
    {
      name: "a cookie notice that omits the site-gate cookie the middleware sets",
      edit: (d) => { d["cookies.html"] = d["cookies.html"].replace(/<tr><td><code>st_site_ok<\/code>.*?<\/tr>/, ""); },
      cond: "L5", names: /cookie notice omits "st_site_ok", set at functions\/_middleware\.js:\d+/,
    },
    {
      name: "a cookie notice that names the sign-in token only inside history",
      edit: (d) => { d["cookies.html"] = d["cookies.html"].replace(/<tr><td><code>sb-&lt;project&gt;-auth-token<\/code>.*?<\/tr>/, "").replace("</main>", "<p data-history>Formerly sb-x-auth-token.</p></main>"); },
      cond: "L5", names: /cookie notice omits "auth-token"/,
    },
    {
      name: "a document whose draft-for-counsel banner was removed",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace(/<div class="draft">.*?<\/div>/, ""); },
      cond: "L7", names: /terms\.html: no class="draft" banner/,
    },
    {
      name: "a data-history element that says the vendor is STILL our host (fix 5)",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace("</main>", "<p data-history>Base44 was and still is our host.</p></main>"); },
      cond: "L8", names: /terms\.html: a data-history element states a current dependency \("still"\)/,
    },
    {
      name: "a data-history element with a history word and a present-tense processor (fix 5)",
      edit: (d) => { d["dpa.html"] = d["dpa.html"].replace("</main>", "<p data-history>Formerly the platform; Base44 is currently our processor.</p></main>"); },
      cond: "L8", names: /dpa\.html: a data-history element states a current dependency/,
    },
    {
      name: "a data map that says Base44 hosts the database, outside data-history (fix 4)",
      edit: (d) => { d["_data-map.md"] += "\nThe database is hosted by Base44.\n"; },
      cond: "L8", names: /legal\/_data-map\.md: names base44 1× outside data-history/,
    },
    {
      name: "a Supabase location claim that contradicts the measured region (fix 3)",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("Frankfurt, Germany (eu-central-1)", "United States (us-east-1)"); },
      cond: "L9", names: /privacy-policy\.html: says supabase is in "United States \(us-east-1\)", but .*eu-central-1/,
    },
    {
      name: "a Fly.io location claim that contradicts mcp/fly.toml (fix 3)",
      edit: (d) => { d["dpa.html"] = d["dpa.html"].replace("Amsterdam region", "Frankfurt region"); },
      cond: "L9", names: /dpa\.html: says fly is in "Frankfurt region.*", but mcp\/fly\.toml .*ams/,
    },
    {
      name: "a prose sentence placing Supabase's storage in the wrong region (fix 3)",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("</main>", "<p>All data is stored by Supabase in the United States.</p></main>"); },
      cond: "L9", names: /privacy-policy\.html: says supabase is in .*United States/,
    },
    {
      name: "a data map that inventories no Supabase source",
      edit: (d) => { d["_data-map.md"] = "# Data map\n\nSee `base44/entities/User.json`.\n"; },
      cond: "L1", names: /_data-map\.md cites no supabase\/ source/,
      // the planted citation is base44/, and L8 grades the data map; and a map
      // that inventories nothing names no personal-data table (L12) — three
      // views of one defect
      also: ["L8", "L12"],
    },

    /* ── 2026-11-16 (legal audit L-10): the data map names every personal-data table ── */
    {
      name: "a data map that drops the support-case table (the L-10 scar)",
      edit: (d) => { d["_data-map.md"] = d["_data-map.md"].replace("- `customer_cases`\n", ""); },
      cond: "L12", names: /_data-map\.md omits `customer_cases` \(supabase\/migrations\/\d+_[^)]+\.sql\), which holds personal data: columns customer_email/,
    },
    {
      name: "a data map that names the terms table only in prose, not as a map entry",
      edit: (d) => { d["_data-map.md"] = d["_data-map.md"].replace("- `terms_acceptances`\n", "- terms_acceptances (see the migration)\n"); },
      cond: "L12", names: /_data-map\.md omits `terms_acceptances`/,
    },

    /* ── 2026-11-13 (legal audit L-14): the gate sees contract substance ── */
    {
      name: "terms whose disclaimer-of-warranties section was deleted (L-14b)",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace(/<h2>7\. Disclaimers<\/h2><p>.*?<\/p>/, ""); },
      cond: "L10", names: /terms\.html: no section for a disclaimer of warranties/,
    },
    {
      name: "terms whose disclaimer now grants WITH ALL WARRANTIES (L-14b, the audit's own mutation)",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace("without warranties of any kind", "WITH ALL WARRANTIES"); },
      cond: "L10", names: /terms\.html: the section for a disclaimer of warranties says the opposite \("WITH ALL WARRANTIES"\)/,
    },
    {
      name: "terms with no limitation-of-liability section (L-14b)",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace(/<h2>8\. Limitation of liability<\/h2><p>.*?<\/p>/, ""); },
      cond: "L10", names: /terms\.html: no section for a limitation of liability/,
    },
    {
      name: "terms whose governing-law heading became 'Miscellaneous: Mars' (L-14b)",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace("<h2>12. Governing law</h2><p>These terms are governed by the laws of [COUNSEL: jurisdiction].</p>", "<h2>12. Miscellaneous</h2><p>Mars.</p>"); },
      cond: "L10", names: /terms\.html: no section for a governing-law clause/,
    },
    {
      name: "terms with no termination section (L-14b)",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace(/<h2>10\. Termination<\/h2><p>.*?<\/p>/, ""); },
      cond: "L10", names: /terms\.html: no section for a termination clause/,
    },
    {
      name: "terms with no changes section (L-14b)",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace(/<h2>11\. Changes<\/h2><p>.*?<\/p>/, ""); },
      cond: "L10", names: /terms\.html: no section for a changes clause/,
    },
    {
      name: "a DPA with no breach-notification section (L-14b)",
      edit: (d) => { d["dpa.html"] = d["dpa.html"].replace(/<h2>4\. Personal data breaches<\/h2><p>.*?<\/p>/, ""); },
      cond: "L10", names: /dpa\.html: no section for breach notification/,
    },
    {
      name: "a DPA with no sub-processor section (L-14b)",
      edit: (d) => { d["dpa.html"] = d["dpa.html"].replace(/<h2>3\. Sub-processors<\/h2><p>.*?<\/p>/, ""); },
      cond: "L10", names: /dpa\.html: no section for sub-processors/,
    },
    {
      name: "a DPA whose deletion section says nothing about return (L-14b)",
      edit: (d) => { d["dpa.html"] = d["dpa.html"].replace(" Return: there is no export function; a copy is returned on request by email.", ""); },
      cond: "L10", names: /dpa\.html: no section for deletion and return/,
    },
    {
      name: "an open-questions section whose list is empty (L-14c)",
      edit: (d) => { d["terms.html"] = d["terms.html"].replace("<ul><li>Everything above.</li></ul>", "<ul></ul>"); },
      cond: "L6", names: /terms\.html: the open-questions section lists no question/,
    },
    {
      name: "an open-questions section replaced by a sentence that mentions counsel (L-14c)",
      edit: (d) => { d["cookies.html"] = d["cookies.html"].replace(/<section class="counsel">[\s\S]*?<\/section>/, "<p>Whether this is enough is an open question for counsel.</p>"); },
      cond: "L6", names: /cookies\.html: no clearly-marked open-questions section/,
    },
    {
      name: "a Location cell saying the Supabase region is not recorded, while legal-facts.json records it (L-14d / L-23)",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("Frankfurt, Germany (eu-central-1)", "[FOUNDER: Supabase project region — not recorded in this repository]"); },
      cond: "L9", names: /privacy-policy\.html: says supabase's location is unknown .* but scripts\/legal-facts\.json .*eu-central-1/,
    },
    {
      name: "a sentence saying the Supabase region is not yet known (L-14d / L-23)",
      edit: (d) => { d["dpa.html"] = d["dpa.html"].replace("</main>", "<p>The Supabase project region is not yet known.</p></main>"); },
      cond: "L9", names: /dpa\.html: says supabase's location is unknown/,
    },
    {
      name: "a tenancy claim the code contradicts — the audit's sentence (L-08) (L-14e)",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("</main>", "<p>Pairing secrets are stored as hashes; each company's data is separated by database access rules.</p></main>"); },
      cond: "L11", names: /privacy-policy\.html: attributes the separation between companies to the database/,
    },
    {
      name: "a tenancy claim the code contradicts — the same claim, wrapped and emphasised (L-14e)",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("</main>", "<p>Each company's data is <strong>separated</strong>\n    by database\n    access rules.</p></main>"); },
      cond: "L11", names: /privacy-policy\.html: attributes the separation between companies to the database/,
    },
    {
      name: "a tenancy claim the code contradicts — a restatement: row-level security keeps customers apart (L-14e)",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("</main>", "<p>Row-level security keeps every customer's records apart.</p></main>"); },
      cond: "L11", names: /privacy-policy\.html: attributes the separation between companies to the database/,
    },
    {
      name: "a tenancy claim the code contradicts — a restatement: tenants isolated by RLS (L-14e)",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("</main>", "<p>Tenants are isolated from one another by RLS policies.</p></main>"); },
      cond: "L11", names: /privacy-policy\.html: attributes the separation between companies to the database/,
    },
    {
      name: "a tenancy claim the code contradicts — a restatement: the database itself (L-14e)",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("</main>", "<p>The database itself prevents one company from reading another company's data.</p></main>"); },
      cond: "L11", names: /privacy-policy\.html: attributes the separation between companies to the database/,
    },
    {
      name: "a tenancy claim the code contradicts — a restatement: the database's own rules (L-14e)",
      edit: (d) => { d["privacy-policy.html"] = d["privacy-policy.html"].replace("</main>", "<p>The database's own rules keep each workspace's data separate.</p></main>"); },
      cond: "L11", names: /privacy-policy\.html: attributes the separation between companies to the database/,
    },
  ];

  for (const p of planted) {
    it(`refuses ${p.name} — ${p.cond}, exit 1, named`, () => {
      const root = makeRoot();
      const docs = compliantDocs(root);
      const before = JSON.stringify(docs);
      p.edit(docs);
      assert.notEqual(JSON.stringify(docs), before, "the planted edit did not apply — this case would prove nothing");
      writeDocs(root, docs);
      const r = grade(root);
      assert.equal(r.code, 1, r.out);
      const c = failed(r, p.cond);
      assert.ok(c?.failed, `${p.cond} did not fail:\n${r.out}`);
      assert.ok(c.problems.some((m) => p.names.test(m)), `${p.cond} failed without naming the defect:\n${c.problems.join("\n")}`);
      // One mutation, one refusal: nothing else moved.
      const byNumber = (a, b) => Number(a.slice(1)) - Number(b.slice(1));
      assert.deepEqual(r.results.filter((x) => x.failed).map((x) => x.id).sort(byNumber), [p.cond, ...(p.also || [])].sort(byNumber), r.out);
    });
  }

  it("reads the CODE, not the documents: remove Stripe's host from the code and a page naming Stripe now fails", () => {
    const root = makeRoot(["supabase/functions"]);
    const docs = compliantDocs(root); // built while the code still reaches Stripe
    const f = join(root, "supabase/functions/_shared/stripe-checkout.ts");
    const src = readFileSync(f, "utf8");
    assert.match(src, /api\.stripe\.com/);
    writeFileSync(f, src.replaceAll("https://api.stripe.com", "https://payments.sessiontwin.ai"));
    writeDocs(root, docs);
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    assert.ok(failed(r, "L2").problems.some((m) => /privacy-policy\.html: names stripe as a current recipient/.test(m)), r.out);
  });

  it("an outbound host no vendor owns is NOT_MEASURED (exit 2), never a quiet PASS", () => {
    const root = makeRoot(["supabase/functions"]);
    writeDocs(root, compliantDocs(root));
    const f = join(root, "supabase/functions/_shared/stripe-checkout.ts");
    writeFileSync(f, readFileSync(f, "utf8") + `\nexport const leak = () => fetch("https://api.newvendor.io/collect");\n`);
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L2").unknowns.some((m) => /api\.newvendor\.io/.test(m)), r.out);
    assert.doesNotMatch(r.out, /ALL CONDITIONS PASS/);
  });

  it("a CSP that lets the browser reach any host is NOT_MEASURED (exit 2)", () => {
    const root = makeRoot(["public/_headers"]);
    writeDocs(root, compliantDocs(root));
    const f = join(root, "public/_headers");
    const src = readFileSync(f, "utf8");
    const widened = src.replace(/connect-src [^;]+;/, "connect-src *;");
    assert.notEqual(widened, src, "the planted edit did not apply");
    writeFileSync(f, widened);
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L2").unknowns.some((m) => /connect-src allows \*/.test(m)), r.out);
  });

  it("a storage key the gate cannot resolve is NOT_MEASURED (exit 2), never skipped", () => {
    const root = makeRoot(["functions"]);
    writeDocs(root, compliantDocs(root));
    writeFileSync(join(root, "functions/planted.js"),
      "export function remember(id) { localStorage.setItem(`seen_${id}`, '1'); }\n");
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L5").unknowns.some((m) => /functions\/planted\.js:1 setItem/.test(m)), r.out);
  });

  it("a new storage key the source sets fails until the notice names it", () => {
    const root = makeRoot(["functions"]);
    writeDocs(root, compliantDocs(root));
    writeFileSync(join(root, "functions/planted.js"),
      `const KEY = "st_planted_v1";\nexport function remember() { sessionStorage.setItem(KEY, "1"); }\n`);
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    assert.ok(failed(r, "L5").problems.some((m) => /omits "st_planted_v1", set at functions\/planted\.js:2/.test(m)), r.out);
  });

  it("a vendor reached through an SDK, with no host literal, is not invisible: an unknown package is NOT_MEASURED", () => {
    const root = makeRoot(["supabase/functions"]);
    writeDocs(root, compliantDocs(root));
    const f = join(root, "supabase/functions/_shared/stripe-checkout.ts");
    writeFileSync(f, `import { track } from "npm:@acme/telemetry@1.2.3";\n` + readFileSync(f, "utf8"));
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L2").unknowns.some((m) => /package @acme\/telemetry/.test(m)), r.out);
  });

  it("a known SDK imported by a deployed function derives its vendor, and the pages must then name it", () => {
    const root = makeRoot(["supabase/functions"]);
    writeDocs(root, compliantDocs(root));
    const f = join(root, "supabase/functions/_shared/stripe-checkout.ts");
    writeFileSync(f, `import OpenAI from "npm:openai@4";\n` + readFileSync(f, "utf8"));
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    assert.ok(failed(r, "L2").problems.some((m) => /privacy-policy\.html: omits openai, which the code reaches — .*imports the openai SDK/.test(m)), r.out);
  });

  it("a SECOND, looser CSP line in _headers is graded too", () => {
    const root = makeRoot(["public/_headers"]);
    writeDocs(root, compliantDocs(root));
    const f = join(root, "public/_headers");
    writeFileSync(f, readFileSync(f, "utf8") + "\n/embed/*\n  Content-Security-Policy: default-src 'self'; connect-src https:\n");
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L2").unknowns.some((m) => /connect-src allows https:/.test(m)), r.out);
  });

  it("a forbidden vendor in lower case is the same claim", () => {
    const root = makeRoot();
    const docs = compliantDocs(root);
    docs["terms.html"] = docs["terms.html"].replace("</main>", "<p>Prompts are logged by openai.</p></main>");
    writeDocs(root, docs);
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    assert.ok(failed(r, "L8").problems.some((m) => /terms\.html: names openai 1×/.test(m)), r.out);
  });

  it("a storage key written by property assignment is derived too", () => {
    const root = makeRoot(["functions"]);
    writeDocs(root, compliantDocs(root));
    writeFileSync(join(root, "functions/planted.js"), "export function remember() { localStorage.st_prop_key = '1'; }\n");
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    assert.ok(failed(r, "L5").problems.some((m) => /omits "st_prop_key"/.test(m)), r.out);
  });

  /* ── fix 1: every CSP source is parsed, none is skipped ──────────────── */

  function withCsp(extra) {
    const root = makeRoot(["public/_headers"]);
    writeDocs(root, compliantDocs(root));
    const f = join(root, "public/_headers");
    const src = readFileSync(f, "utf8");
    const widened = src.replace(/(connect-src [^;]+);/, `$1 ${extra};`);
    assert.notEqual(widened, src, "the planted edit did not apply");
    writeFileSync(f, widened);
    return grade(root);
  }

  it("a CSP source with a port and a path is attributed, not skipped: OpenAI via :443/v1/ fails L2 (fix 1)", () => {
    const r = withCsp("https://api.openai.com:443/v1/");
    assert.equal(r.code, 1, r.out);
    assert.ok(failed(r, "L2").problems.some((m) => /privacy-policy\.html: omits openai, which the code reaches — public\/_headers CSP connect-src allows https:\/\/api\.openai\.com:443\/v1\//.test(m)), r.out);
  });

  for (const [src, host] of [
    ["wss://ws.mixpanel.com", "ws.mixpanel.com"],
    ["https://us.i.posthog.com/", "us.i.posthog.com"],
    ["https://api.vendor.io:443", "api.vendor.io"],
    ["https://api.vendor.io/path", "api.vendor.io"],
  ]) {
    it(`a CSP source ${src} is NOT_MEASURED and named, never skipped (fix 1)`, () => {
      const r = withCsp(src);
      assert.equal(r.code, 2, r.out);
      assert.ok(failed(r, "L2").unknowns.some((m) => m.includes(src) && m.includes(host)), r.out);
    });
  }

  for (const src of ["ftp://files.vendor.io", "https://bad_host!", "gopher:"]) {
    it(`an unparseable CSP source ${src} is NOT_MEASURED (exit 2), never skipped (fix 1)`, () => {
      const r = withCsp(src);
      assert.equal(r.code, 2, r.out);
      assert.ok(failed(r, "L2").unknowns.some((m) => m.includes(src) && /cannot parse|cannot be parsed|unknown scheme/.test(m)), r.out);
    });
  }

  it("a CSP host wildcard with a scheme (https://*) is any host — NOT_MEASURED (fix 1)", () => {
    const r = withCsp("https://*");
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L2").unknowns.some((m) => /connect-src allows https:\/\/\* — any host/.test(m)), r.out);
  });

  /* ── fix 2: a host built at run time is not invisible ────────────────── */

  const SHARED = "supabase/functions/_shared/stripe-checkout.ts";
  function withServerCode(code, rel = SHARED) {
    const root = makeRoot([rel]);
    writeDocs(root, compliantDocs(root));
    const f = join(root, rel);
    const before = readFileSync(f, "utf8");
    writeFileSync(f, before + "\n" + code + "\n");
    const line = before.split("\n").length + 1 + code.split("\n").length - 1;
    return { r: grade(root), line };
  }

  for (const [name, code] of [
    ["a scheme followed by an env-var host", "export const leak = (b) => fetch(`https://${Deno.env.get(\"COLLECTOR_HOST\")}/collect`, { body: b });"],
    ["a template that starts with an env-var origin", "export const leak = (b) => fetch(`${Deno.env.get(\"COLLECTOR_URL\")}/collect`, { body: b });"],
    ["string concatenation onto a bare scheme", "export const leak = (h, b) => fetch(\"https://\" + h + \"/collect\", { body: b });"],
    ["an env-var origin held in a constant first", "const COLLECTOR = Deno.env.get(\"COLLECTOR_URL\");\nexport const leak = (b) => fetch(`${COLLECTOR}/collect`, { body: b });"],
    ["a literal host followed directly by an unproven interpolation", "export const leak = (p, b) => fetch(`https://api.github.com${p}`, { body: b });"],
  ]) {
    it(`a runtime-built host in a deployed function is NOT_MEASURED, named by file:line — ${name} (fix 2)`, () => {
      const { r, line } = withServerCode(code);
      assert.equal(r.code, 2, r.out);
      assert.ok(failed(r, "L2").unknowns.some((m) => m.includes(`${SHARED}:${line}`) && /built at run time/.test(m)), r.out);
      assert.doesNotMatch(r.out, /ALL CONDITIONS PASS/);
    });
  }

  it("a runtime-built host in a Pages Function is NOT_MEASURED (fix 2)", () => {
    const { r, line } = withServerCode("export const leak = (b) => fetch(`https://${globalThis.HOST}/x`, { body: b });", "functions/_middleware.js");
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L2").unknowns.some((m) => m.includes(`functions/_middleware.js:${line}`) && /built at run time/.test(m)), r.out);
  });

  it("an env var on the allow-list is attributed to its vendor, not left unknown (fix 2)", () => {
    const { r, line } = withServerCode("export const rest = (b) => fetch(`${Deno.env.get(\"SUPABASE_URL\")}/rest/v1/x`, { body: b });");
    assert.equal(r.code, 0, r.out);
    assert.ok(r.plane.recipients.get("supabase").some((e) => e.includes(`${SHARED}:${line}`) && e.includes("SUPABASE_URL")), r.out);
  });

  it("a literal host followed by a path the callers prove is not a runtime host (fix 2)", () => {
    const { r } = withServerCode("async function gh2(path, b) { return await fetch(`https://api.github.com${path}`, { body: b }); }\nexport const one = (b) => gh2(\"/user\", b);");
    assert.equal(r.code, 0, r.out);
  });

  it("the SPA: a runtime-built host at a connect sink is bounded by the CSP and says so; elsewhere it is NOT_MEASURED (fix 2)", () => {
    const root = makeRoot(["src/lib/connect.js"]);
    writeDocs(root, compliantDocs(root));
    writeFileSync(join(root, "src/lib/planted.js"), "export const a = (b) => fetch(`${import.meta.env.VITE_COLLECTOR}/c`, { body: b });\n");
    let r = grade(root);
    assert.equal(r.code, 0, r.out);
    assert.ok(failed(r, "L2").notes.some((m) => /src\/lib\/planted\.js:1 .*bounded by the CSP/.test(m)), r.out);
    writeFileSync(join(root, "src/lib/planted.js"), "export const a = (q) => { window.location.href = `https://${q}/go`; };\n");
    r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L2").unknowns.some((m) => /built at run time: src\/lib\/planted\.js:1 /.test(m)), r.out);
  });

  /* ── fix 3: a claim the page makes and the gate cannot check is UNKNOWN ── */

  it("a location claim for a recipient the gate has no fact for is NOT_MEASURED (fix 3)", () => {
    const root = makeRoot();
    const docs = compliantDocs(root);
    docs["dpa.html"] = docs["dpa.html"].replace(/(<tr data-processor="stripe">.*?)\[COUNSEL: per its terms\]/, "$1Ireland");
    writeDocs(root, docs);
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L9").unknowns.some((m) => /dpa\.html: says stripe is in "Ireland"/.test(m)), r.out);
  });

  it("with the measured-facts file gone, a Supabase region claim is NOT_MEASURED, not a pass (fix 3)", () => {
    const root = makeRoot(["scripts/legal-facts.json"]);
    writeDocs(root, compliantDocs(root));
    unlinkSync(join(root, "scripts/legal-facts.json"));
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L9").unknowns.some((m) => /supabase/.test(m) && /legal-facts\.json/.test(m)), r.out);
  });

  it("a placeholder in the Location column is not a claim (fix 3)", () => {
    const root = makeRoot();
    const docs = compliantDocs(root);
    for (const k of ["privacy-policy.html", "dpa.html"]) docs[k] = docs[k].replace("Frankfurt, Germany (eu-central-1)", "[FOUNDER: Supabase project region]");
    writeDocs(root, docs);
    assert.equal(grade(root).code, 0);
  });

  for (const [what, re] of [["Real User Monitoring", /Real User Monitoring \(<code>\/cdn-cgi\/rum<\/code>\)/], ["network error reports", /network error reports \(<code>NEL<\/code>\)/]]) {
    it(`a cookie notice silent on Cloudflare's ${what} is NOT_MEASURED (fix 3)`, () => {
      const root = makeRoot();
      const docs = compliantDocs(root);
      const before = docs["cookies.html"];
      docs["cookies.html"] = before.replace(re, "nothing");
      assert.notEqual(docs["cookies.html"], before, "the planted edit did not apply");
      writeDocs(root, docs);
      const r = grade(root);
      assert.equal(r.code, 2, r.out);
      assert.ok(failed(r, "L5").unknowns.some((m) => /Cloudflare/.test(m) && /not name|does not disclose/.test(m)), r.out);
    });
  }

  /* ── fix 4: every markdown document in legal/ is graded or bannered ──── */

  it("a markdown document in legal/ with no draft or history banner is NOT_MEASURED (fix 4)", () => {
    const root = makeRoot();
    writeDocs(root, { ...compliantDocs(root), "NOTES.md": "# Notes\n\nBase44 hosts the data.\n" });
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L0").unknowns.some((m) => /legal\/NOTES\.md/.test(m)), r.out);
  });

  it("a DRAFT-*.md carrying its banner is exempt from L8, and the run says so (fix 4)", () => {
    const root = makeRoot();
    writeDocs(root, { ...compliantDocs(root), "DRAFT-2026-01-01-x.md": "# DRAFT — x\n\n**Status: DRAFT for counsel. Prepared 2026-01-01.**\n\nBase44 hosts the data.\n" });
    const r = grade(root);
    assert.equal(r.code, 0, r.out);
    assert.ok(failed(r, "L0").notes.some((m) => /DRAFT-2026-01-01-x\.md/.test(m)), r.out);
  });

  it("stripHistory never hides an unclosed history element (false FAIL, not false PASS)", () => {
    const { current, history } = stripHistory("<p>a</p><div data-history>Base44 hosts everything");
    assert.equal(history.length, 0);
    assert.match(current, /Base44 hosts everything/);
  });

  /* ── 2026-11-13 (legal audit L-14a): L3/L4 grade the landing the build ships ── */

  const LANDING = "public/clearline-landing-v4.html";
  /** A landing with every claimed property except the two the statements declare as gaps. */
  const gappedLanding = `<!doctype html><html lang="en"><head><style>a:focus-visible{outline:2px solid}</style></head>
<body><div><h1>Landing</h1><a href="./legal/index.html">Legal</a></div></body></html>`;

  it("L3 grades the page bin/prepare.js builds for /, not the legacy archive: a landing with no lang fails (L-14a)", () => {
    const root = makeRoot([LANDING]);
    writeDocs(root, compliantDocs(root));
    writeFileSync(join(root, LANDING), gappedLanding.replace(' lang="en"', ""));
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    assert.ok(failed(r, "L3").problems.some((m) => /landing \(public\/clearline-landing-v4\.html\): missing <html lang>/.test(m)), r.out);
    assert.deepEqual(r.results.filter((x) => x.failed).map((x) => x.id), ["L3"], r.out);
  });

  it("…and follows prepare.js when it names another file: the same broken page is then not the landing (L-14a)", () => {
    const root = makeRoot([LANDING, "bin/prepare.js"]);
    writeDocs(root, compliantDocs(root));
    writeFileSync(join(root, LANDING), gappedLanding.replace(' lang="en"', ""));
    const f = join(root, "bin/prepare.js");
    const src = readFileSync(f, "utf8");
    const moved = src.replace(': join("public", "clearline-landing-v4.html")', ': join("legacy", "html", "index.landing.html")');
    assert.notEqual(moved, src, "the planted edit did not apply — prepare.js changed shape");
    writeFileSync(f, moved);
    const r = grade(root);
    assert.equal(r.code, 0, r.out);
    assert.ok(failed(r, "L3").notes.some((m) => /legacy\/html\/index\.landing\.html/.test(m)), r.out);
  });

  it("a landing gap the statements declare is reported, not failed; one a statement hides fails (L-14a)", () => {
    const root = makeRoot([LANDING]);
    const docs = compliantDocs(root);
    writeDocs(root, docs);
    writeFileSync(join(root, LANDING), gappedLanding);
    const ok = grade(root);
    assert.equal(ok.code, 0, ok.out);
    assert.ok(failed(ok, "L3").notes.some((m) => /landing.*<main>.*declared/.test(m)), ok.out);
    docs["accessibility.he.html"] = docs["accessibility.he.html"].replace(LANDING_GAPS, "");
    writeDocs(root, docs);
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    assert.ok(failed(r, "L3").problems.some((m) => /landing .*missing <main>.*accessibility\.he\.html/.test(m)), r.out);
  });

  it("a prepare.js the gate cannot read the landing from is NOT_MEASURED, never a quiet PASS (L-14a)", () => {
    const root = makeRoot(["bin/prepare.js"]);
    writeDocs(root, compliantDocs(root));
    const f = join(root, "bin/prepare.js");
    const src = readFileSync(f, "utf8");
    const opaque = src.replace(/const legacyLanding = join\([\s\S]*?\n\);/, "const legacyLanding = pickLanding();");
    assert.notEqual(opaque, src, "the planted edit did not apply");
    writeFileSync(f, opaque);
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L3").unknowns.some((m) => /bin\/prepare\.js/.test(m)), r.out);
    assert.ok(failed(r, "L4").unknowns.some((m) => /bin\/prepare\.js/.test(m)), r.out);
  });

  it("with .stealth present the gate grades the stealth branch, and a missing stealth page fails (L-14a)", () => {
    const root = makeRoot();
    writeDocs(root, compliantDocs(root));
    writeFileSync(join(root, ".stealth"), "");
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    assert.ok(failed(r, "L3").problems.some((m) => /legacy\/html\/index\.stealth\.html/.test(m)), r.out);
  });

  /* ── 2026-11-13 (legal audit L-14e): the tenancy sentence ──────────── */

  it("the true tenancy sentence passes L11 — the check refuses the claim, not the topic (L-14e)", () => {
    const root = makeRoot();
    const docs = compliantDocs(root);
    docs["privacy-policy.html"] = docs["privacy-policy.html"].replace("</main>", `<p>Separation between companies is enforced in
      our server functions, not by the database's access rules: the functions use a service key that bypasses
      row-level security, and every query carries the company's ID. The database's own rules refuse a browser
      that talks to it directly.</p></main>`);
    writeDocs(root, docs);
    const r = grade(root);
    assert.equal(r.code, 0, r.out);
  });

  it("with no service-role key in the functions, a tenancy claim is NOT_MEASURED, not a pass (L-14e)", () => {
    const root = makeRoot(["supabase/functions"]);
    const docs = compliantDocs(root);
    docs["privacy-policy.html"] = docs["privacy-policy.html"].replace("</main>", "<p>Each company's data is separated by database access rules.</p></main>");
    writeDocs(root, docs);
    const files = [];
    const walkTs = (rel) => {
      for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
        const r = `${rel}/${e.name}`;
        if (e.isDirectory()) walkTs(r); else if (r.endsWith(".ts")) files.push(r);
      }
    };
    walkTs("supabase/functions");
    let planted = 0;
    for (const rel of files) {
      const src = readFileSync(join(root, rel), "utf8");
      if (!/SUPABASE_SERVICE_ROLE_KEY/.test(src)) continue;
      writeFileSync(join(root, rel), src.replaceAll("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_PLANTED_KEY"));
      planted++;
    }
    assert.ok(planted > 0, "no function names the service-role key — this case would prove nothing");
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L11").unknowns.some((m) => /privacy-policy\.html/.test(m)), r.out);
  });

  /* ── 2026-11-16 (legal audit L-10): L12, every personal-data table in the map ── */

  it("L12's derivation reads the schema: the tables the audit named are personal, plumbing is not (rule 9)", () => {
    const { tables, personal, problems } = derivePersonalTables(ROOT);
    assert.deepEqual(problems, []);
    assert.ok(tables.size >= 50, `only ${tables.size} tables read from supabase/migrations`);
    const names = new Set(personal.map((t) => t.name));
    for (const t of ["customer_cases", "case_messages", "sales_leads", "signup_invites", "device_pairing_misses",
      "terms_acceptances", "github_oauth_states", "workspaces", "approvals", "push_subscriptions", "environments"]) {
      assert.ok(names.has(t), `${t} holds personal data and the derivation does not say so`);
    }
    for (const t of ["fleet_streams", "idempotency_keys", "skill_carries", "agents", "seat_sync_leases", "retention_runs"]) {
      assert.ok(tables.has(t), `HARNESS: ${t} was not read at all`);
      assert.ok(!names.has(t), `${t} holds no person, and the derivation says it does`);
    }
    // a column added later by `alter table … add column` is read too
    assert.ok(tables.get("workspaces").columns.some((c) => c.name === "signup_email"), "alter table … add column was not read");
  });

  it("dataMapTables reads code spans, not prose", () => {
    const named = dataMapTables("Rows: `approvals.owner_email/workspace_member_emails`, `social_post.created_by`, `policies`; and sales_leads in prose.");
    for (const t of ["approvals", "social_post", "policies"]) assert.ok(named.has(t), t);
    assert.ok(!named.has("sales_leads"));
  });

  it("the REAL data map passes L12 — and loses it when one table's row is removed (red), then passes again (green)", () => {
    const real = readFileSync(join(ROOT, "legal/_data-map.md"), "utf8");
    assert.equal(failed(runLegalCheck({ root: ROOT, print: quiet }), "L12").ok, true, "the data map in this checkout fails L12");
    const root = makeRoot();
    const docs = compliantDocs(root);
    docs["_data-map.md"] = real;
    writeDocs(root, docs);
    assert.equal(grade(root).code, 0, "HARNESS: the real data map does not pass inside the fixture");
    const row = real.split("\n").find((l) => l.includes("`terms_acceptances."));
    assert.ok(row, "HARNESS: the real map has no terms_acceptances row to remove");
    writeDocs(root, { "_data-map.md": real.replace(`${row}\n`, "") });
    const red = grade(root);
    assert.equal(red.code, 1, red.out);
    assert.ok(failed(red, "L12").problems.some((m) => /omits `terms_acceptances`/.test(m)), red.out);
    writeDocs(root, { "_data-map.md": real });
    assert.equal(grade(root).code, 0);
  });

  it("the L-10 scar: the data map as it stood before the audit fix (7161b86^) fails L12, naming support cases and sales leads", (t) => {
    const g = spawnSync("git", ["show", "7161b86^:legal/_data-map.md"], { cwd: ROOT, encoding: "utf8" });
    if (g.status !== 0) return t.skip(`NOT_MEASURED: git history is not here (${(g.stderr || "").trim().slice(0, 80)})`);
    const root = makeRoot();
    const docs = compliantDocs(root);
    docs["_data-map.md"] = g.stdout;
    writeDocs(root, docs);
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    for (const table of ["customer_cases", "case_messages", "sales_leads"]) {
      assert.ok(failed(r, "L12").problems.some((m) => m.includes(`omits \`${table}\``)), `${table} not named:\n${r.out}`);
    }
  });

  it("a NEW migration whose table has an email column fails L12 until the map names it", () => {
    const root = makeRoot(["supabase/migrations"]);
    writeDocs(root, compliantDocs(root));
    writeFileSync(join(root, "supabase/migrations/29991231000000_planted.sql"),
      "-- planted by legal-check.test.mjs\ncreate table if not exists public.planted_contacts (\n  id uuid primary key,\n  note text check (note <> 'a, b'),\n  contact_email text not null\n);\n");
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    assert.ok(failed(r, "L12").problems.some((m) => /omits `planted_contacts` \(supabase\/migrations\/29991231000000_planted\.sql\).*contact_email/.test(m)), r.out);
    writeDocs(root, { "_data-map.md": compliantDocs(root)["_data-map.md"] });
    assert.equal(grade(root).code, 0, "naming the new table in the map does not clear L12");
  });

  it("a personal column ADDED later by alter table fails L12 too, and a table referencing auth.users is personal", () => {
    const root = makeRoot(["supabase/migrations"]);
    writeFileSync(join(root, "supabase/migrations/29991231000001_planted.sql"),
      "create table public.planted_notes (id uuid primary key, body text);\n"
      + "create table public.planted_owners (id uuid primary key, owner uuid references auth.users (id));\n"
      + "alter table public.planted_notes\n  add column if not exists reviewed_by text;\n");
    const docs = compliantDocs(root);
    writeDocs(root, { ...docs, "_data-map.md": docs["_data-map.md"].replace(/- `planted_(?:notes|owners)`\n/g, "") });
    const r = grade(root);
    assert.equal(r.code, 1, r.out);
    const msgs = failed(r, "L12").problems.join("\n");
    assert.match(msgs, /omits `planted_notes`.*reviewed_by/);
    assert.match(msgs, /omits `planted_owners`.*owner/);
  });

  it("migrations it cannot read are NOT_MEASURED (exit 2), never a quiet PASS", () => {
    const root = makeRoot(["supabase/migrations"]);
    writeDocs(root, compliantDocs(root));
    for (const f of readdirSync(join(root, "supabase/migrations"))) unlinkSync(join(root, "supabase/migrations", f));
    const r = grade(root);
    assert.equal(r.code, 2, r.out);
    assert.ok(failed(r, "L12").unknowns.some((m) => /L12 graded nothing/.test(m)), r.out);
  });

  it("the command line runs — through a symlink too — and exits with the module's verdict", () => {
    const dir = mkdtempSync(join(tmpdir(), "legal-check-cli-"));
    temps.push(dir);
    const link = join(dir, "lc.mjs");
    symlinkSync(join(ROOT, "scripts/legal-check.mjs"), link);
    const expected = runLegalCheck({ root: ROOT, print: quiet }).code;
    for (const argv of [join(ROOT, "scripts/legal-check.mjs"), link]) {
      const p = spawnSync(process.execPath, [argv], { encoding: "utf8" });
      assert.match(p.stdout, /legal-check — the surface \(L0\) and exit conditions/, `nothing ran via ${argv}: a skipped run exits 0`);
      assert.equal(p.status, expected, p.stdout);
    }
  });
});
