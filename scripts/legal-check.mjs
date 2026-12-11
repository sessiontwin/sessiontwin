#!/usr/bin/env node
/**
 * legal-check — the exit conditions for the /legal documents, scripted.
 *
 * Grades the documents in `legal/` against the repository as it stands. Prints
 * a raw PASS / FAIL / NOT_MEASURED per condition and exits:
 *
 *   0  every condition passed, on a surface the gate fully measured
 *   1  a condition failed — a document says something the code contradicts,
 *      or omits something the code does
 *   2  nothing failed, but part of the surface could not be measured (an
 *      ungraded document, an outbound host or a storage key the gate cannot
 *      attribute). Never 0: "I could not look" is not "it is fine".
 *
 *   L0  Every document in legal/ is one this gate grades.
 *   L1  Privacy-policy claims trace to source (file:line): the evidence map's
 *       cited files exist, at least one cites the Supabase plane, and the data
 *       map exists and inventories the Supabase plane.
 *   L2  The recipients the documents name are the recipients the CODE reaches —
 *       derived from the deployed edge functions' import graph, the site's
 *       Content-Security-Policy and the deploy scripts, never from a document.
 *       Both the privacy policy and the sub-processor page carry a
 *       `<table data-recipients>` whose rows are `<tr data-processor="<id>">`.
 *       A wired recipient missing from the table fails; a current row for a
 *       recipient the code does not reach fails. A wired AI model provider must
 *       have its training terms addressed.
 *   L3  The accessibility fixes the statement claims are actually present in the
 *       shipped pages (a re-audit of the concrete, checkable claims).
 *   L4  Every legal document is reachable from every page, by keyboard (real
 *       <a href> links), via the /legal index.
 *   L5  Every cookie, storage key, cache and service worker the SHIPPED SOURCE
 *       sets appears in the cookie notice — derived from `src/`, `web/`,
 *       `public/`, `functions/` and `index.html` at run time.
 *   L6  Each document has a clearly-marked open-questions-for-counsel section.
 *   L7  Each document still says it is a draft for counsel. The documents are
 *       counsel-review drafts; nothing in this gate may ever reward removing
 *       that banner, and this condition makes removing it a failure.
 *   L8  A vendor the code does not reach — Base44 and Wix first among them, the
 *       plane this product LEFT on 2026-08-22 — appears only inside an element
 *       marked `data-history`, and every such element says it is history and
 *       states no present-tense dependency ("still", "currently", "is our
 *       host"). Graded in the HTML set AND in `legal/_data-map.md`.
 *   L9  Every location claim a document makes ("Supabase: Frankfurt") matches a
 *       fact this gate can read — `scripts/legal-facts.json` for the Supabase
 *       region, `mcp/fly.toml` for Fly.io. A placeholder makes no claim. A claim
 *       for a recipient with no readable fact is NOT_MEASURED, never a note.
 *   L10 The contract documents carry their required clauses.
 *   L11 No document credits the database with separating companies while the
 *       functions bypass row level security.
 *   L12 Every table in supabase/migrations that holds personal data is named in
 *       legal/_data-map.md (legal audit 2026-11-13, L-10). Which tables hold
 *       personal data is decided by a documented heuristic plus two explicit
 *       lists — see the L12 block above derivePersonalTables().
 *
 * WHAT WAS TIGHTENED LATER ON 2026-10-04 (an independent wire-check on 7d4c90f
 * found each of these green while the thing it guards was broken):
 *
 *   - The CSP loop skipped every source that was not a bare `https://host`:
 *     `wss://ws.mixpanel.com`, `https://us.i.posthog.com/`, a `:443` port, a
 *     path. Every source is now parsed — scheme, host, port, path — and one
 *     that cannot be parsed is NOT_MEASURED, never skipped.
 *   - A host built at run time (``fetch(`https://${Deno.env.get("X")}/c`)``)
 *     produced zero hits. Such a URL is now NOT_MEASURED, named by file:line,
 *     unless its origin is an env var on ENV_ORIGINS, each entry naming the
 *     vendor it resolves to and why.
 *   - The region claim and the live site's own additions (Cloudflare RUM, NEL)
 *     printed a note and exited 0. A claim the page makes that the gate cannot
 *     check is now NOT_MEASURED (L9, L5).
 *   - `legal/*.md` was graded by nothing but L1's citation check. L0 now
 *     accounts for every markdown file, and L8 grades the data map.
 *   - "says it is history" was a word list: `<p data-history>Base44 was and
 *     still is our host</p>` passed. L8 now refuses present-tense dependency.
 *
 * WHAT WAS RETIRED ON 2026-10-04, AND WHY (plan item E3,
 * docs/PLAN-TO-100-2026-09-24.md §6 in the workspace repository). Each retired
 * requirement was a Base44 fact this gate had made mandatory, so a CORRECT
 * Supabase-era page failed it and a page still describing Base44 passed it:
 *
 *   - L2 "the known Base44 training-licence conflict must be disclosed": Base44
 *     receives no customer data from the shipped code (L2 derives that), so the
 *     conflict is history, not a disclosure duty. The duty that survives —
 *     address the AI provider's training terms — now attaches to whichever model
 *     provider the edge functions actually call.
 *   - L2 "US default data location disclosed": Base44's default hosting. The
 *     page's region claim is now graded by L9 against a measured fact instead
 *     (the region was measured later that day and committed as
 *     `scripts/legal-facts.json`); a page is never required to state it.
 *   - L2 "terms disclose the platform licence flow-through": the platform was
 *     Base44. The half that is still true — the terms grant the licence needed to
 *     operate — is kept.
 *   - L5 LIVE_SET `base44_analytics_session_id`, `cdn-cgi/rum`, `esm.sh`: a
 *     2026-07-30 observation of the Base44-hosted site. None of the three is set
 *     or requested by the shipped source; the set is now derived from source.
 *   - L5 "flag the signed-in Base44 token": the sign-in library is now
 *     supabase-js, and its storage keys are derived and required by name.
 *   - L1 citation prefixes `base44|web|bin|test`: widened to the current plane's
 *     directories. A `base44/` citation outside `data-history` now fails L8,
 *     because it cites the retired plane as evidence of current processing.
 *
 * No dependencies; Node >= 20. `runLegalCheck({ root })` is exported for the
 * test at scripts/legal-check.test.mjs; the command line ALWAYS grades this
 * checkout — it reads no argument and no environment variable that could point
 * it at a friendlier tree.
 */
import { readFileSync, existsSync, readdirSync, statSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LEGAL_DIR = "legal";

/* THIS LIST IS WHAT L4, L6, L7 AND L8 GRADE, AND IT IS KEPT BY HAND.
 *
 * `LEGAL_DIR` was declared here and used by nothing — the intent to ask the
 * directory was written down and never wired. So `legal/` and this array are
 * two lists answering one question ("which legal documents exist"), which is
 * the defect shape at `stwin/hooks/lib.mjs:2432`: one door locked, the other
 * not. Today they happen to agree. Nothing made them agree, and nothing would
 * have said so: a new `legal/refunds.html` is reachable from the index, shipped
 * to readers, and graded by NOTHING — no back-link check, no
 * open-questions-for-counsel check — while this gate goes on printing
 * ALL CONDITIONS PASS.
 *
 * The list is not replaced by the directory. A list derived from `readdir`
 * alone would make DELETING a policy a silent pass, which is the same hole
 * facing the other way. Both are kept and COMPARED, and a disagreement is a
 * refusal that names which direction it went — see the L0 block below.
 */
const DOCS = [
  "legal/index.html",
  "legal/privacy-policy.html",
  "legal/terms.html",
  "legal/cookies.html",
  "legal/accessibility.html",
  "legal/accessibility.he.html",
  "legal/dpa.html",
  "legal/security.html",
];
/* The markdown documents this gate GRADES (L1, L8, L9). Every other `.md` in
 * legal/ must carry, in its first lines, a banner saying it is a draft or a
 * dated record — or L0 reports it as a document nobody grades. */
const MD_DOCS = ["legal/_data-map.md"];
const MD_BANNER_LINES = 6;
const MD_BANNER = /\b(draft|history|historical|for counsel review)\b/i;
const MD_BANNER_DATE = /\b\d{4}-\d{2}-\d{2}\b/;
/* The two documents that list recipients. Both are graded against the ONE
 * derived set below, so they cannot drift from each other without one failing. */
const RECIPIENT_DOCS = ["legal/privacy-policy.html", "legal/dpa.html"];
/* The two accessibility statements: a gap L3 accepts must be declared in both. */
const A11Y_DOCS = ["legal/accessibility.html", "legal/accessibility.he.html"];

/* The pages L3 and L4 grade. The landing is NOT in this list: until 2026-11-13
 * it was a hard-coded `legacy/html/index.landing.html`, an archive the build
 * never serves, so L3 re-audited a page nobody sees while the page at / — the
 * one `bin/prepare.js` writes to dist/index.html — went ungraded (legal audit
 * 2026-11-13, L-14). It is now resolved from prepare.js itself: see
 * resolveLanding() below. */
const SITE_PAGES = [
  { id: "app", paths: ["index.html", "src/pages/Runtime.jsx", "src/styles/runtime.css"] },
  { id: "ledger", paths: ["web/ledger.html"] },
];

/* ── the landing the build ships at "/" (L3, L4) ─────────────────────────
 *
 * `bin/prepare.js` decides which file becomes dist/index.html:
 *
 *   const legacyLanding = join(ROOT, STEALTH ? join(<stealth page>) : join(<landing>));
 *
 * The gate reads that declaration — the same source the build reads — rather
 * than a second, hand-kept copy of the answer. It reads no environment
 * variable (see the header), so it grades the DEFAULT build, or the stealth
 * branch when the `.stealth` marker file prepare.js also honours is present.
 * The residual, named: `STEALTH=1` set in a deploy's environment selects the
 * stealth branch without the gate knowing. A declaration this parser cannot
 * read is NOT_MEASURED, never a fallback to some other page. */
const PREPARE = "bin/prepare.js";
const LANDING_DECL = /const\s+legacyLanding\s*=\s*join\(\s*ROOT\s*,\s*STEALTH\s*\?\s*(join\([^()]*\)|"[^"]*")\s*:\s*(join\([^()]*\)|"[^"]*")\s*,?\s*\)/;
function literalPath(expr) {
  // Only string literals joined: anything computed is not a path this gate can name.
  if (expr.replace(/^join\(|\)$|"[^"]*"|[\s,]/g, "") !== "") return null;
  return [...expr.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join("/");
}
export function resolveLanding(root) {
  if (!has(root, PREPARE)) return { problem: `${PREPARE} is missing — the gate cannot tell which page the build serves at /` };
  const m = LANDING_DECL.exec(readAt(root, PREPARE));
  if (!m) return { problem: `${PREPARE}: no \`const legacyLanding = join(ROOT, STEALTH ? … : …)\` declaration this gate can read — the page the build serves at / is unknown, so it was not graded` };
  const stealth = has(root, ".stealth");
  const path = literalPath(stealth ? m[1] : m[2]);
  if (!path) return { problem: `${PREPARE}: the ${stealth ? "stealth" : "default"} landing is not a literal path (${stealth ? m[1] : m[2]}) — not graded` };
  return { path, how: `${PREPARE} → ${path} (${stealth ? "STEALTH branch: .stealth is present" : "default build"})` };
}

/* ── the vendor vocabulary ────────────────────────────────────────────────
 *
 * Every recipient a document may name, each with the regex that recognises it
 * in prose and the outbound hosts that attribute a request to it. A
 * `data-processor` id outside this list fails L2: a new vendor arrives with a
 * host rule here, in a reviewed change, or it does not arrive.
 *
 * `kind`:
 *   derived      required wherever the code reaches it, forbidden (outside
 *                data-history) wherever it does not
 *   conditional  the repository cannot settle whether it is live (Fly.io hosts
 *                the optional MCP server only if someone deployed it there):
 *                may be named, never required
 *   absent       no rule in this gate can ever derive it; it may be named only
 *                as history. These are the Base44-era sub-processors and the
 *                analytics vendors the pages promise are not used.
 *
 * Deliberately NOT in the vocabulary: AWS (Supabase runs on it, so "hosted on
 * AWS" is a true sentence this gate must not fail), and vendor names that are
 * ordinary English words (Render, Segment, Plausible, Modal). A vendor outside
 * the vocabulary escapes L8's prose scan; it cannot escape L2's table, where an
 * unknown id fails.
 */
const VENDORS = [
  { id: "supabase", re: /Supabase/, kind: "derived", hosts: [/(^|\.)supabase\.co$/, /(^|\.)supabase\.com$/] },
  { id: "cloudflare", re: /Cloudflare/, kind: "derived", hosts: [/(^|\.)cloudflare\.com$/, /(^|\.)pages\.dev$/] },
  { id: "stripe", re: /Stripe/, kind: "derived", hosts: [/(^|\.)stripe\.com$/] },
  { id: "anthropic", re: /Anthropic/, kind: "derived", hosts: [/(^|\.)anthropic\.com$/], modelProvider: true },
  { id: "openai", re: /OpenAI/, kind: "derived", hosts: [/(^|\.)openai\.com$/], modelProvider: true },
  { id: "github", re: /GitHub/, kind: "derived", hosts: [/(^|\.)github\.com$/, /(^|\.)githubusercontent\.com$/] },
  { id: "ayrshare", re: /Ayrshare/i, kind: "derived", hosts: [/(^|\.)ayrshare\.com$/] },
  { id: "google", re: /Google(?! Cloud| Analytics)/, kind: "derived", hosts: [/(^|\.)googleapis\.com$/, /(^|\.)google\.com$/] },
  { id: "base44", re: /base44/i, kind: "derived", hosts: [/(^|\.)base44\.app$/, /(^|\.)base44\.com$/] },
  { id: "wix", re: /\bWix\b/, kind: "derived", hosts: [/(^|\.)wix\.com$/, /(^|\.)wixstatic\.com$/] },
  { id: "esm-sh", re: /esm\.sh/, kind: "derived", hosts: [/^esm\.sh$/] },
  { id: "fly", re: /Fly\.io/, kind: "conditional", evidence: (root) => has(root, "mcp/fly.toml") ? "mcp/fly.toml (optional MCP server; deployment not recorded in the repository)" : null },
  { id: "push-services", re: /push service/i, kind: "conditional", evidence: (root) => has(root, "supabase/functions/_shared/web-push.ts") ? "supabase/functions/_shared/web-push.ts (endpoint chosen by the browser)" : null },
  { id: "mongodb", re: /MongoDB/, kind: "absent" },
  { id: "sendgrid", re: /SendGrid/i, kind: "absent" },
  { id: "langfuse", re: /Langfuse/, kind: "absent" },
  { id: "logfire", re: /Logfire/, kind: "absent" },
  { id: "datadog", re: /DataDog/i, kind: "absent" },
  { id: "google-cloud", re: /Google Cloud/, kind: "absent" },
  { id: "google-analytics", re: /Google Analytics|gtag/, kind: "absent" },
  { id: "sentry", re: /Sentry/, kind: "absent" },
  { id: "posthog", re: /PostHog/i, kind: "absent" },
  { id: "mixpanel", re: /Mixpanel/i, kind: "absent" },
  { id: "hotjar", re: /Hotjar/i, kind: "absent" },
  { id: "mailgun", re: /Mailgun/i, kind: "absent" },
  { id: "twilio", re: /Twilio/i, kind: "absent" },
  { id: "vercel", re: /Vercel/i, kind: "absent" },
  { id: "netlify", re: /Netlify/i, kind: "absent" },
];
const VENDOR_BY_ID = new Map(VENDORS.map((v) => [v.id, v]));

/* A vendor reached through its SDK leaves no host literal in our code: the
 * package name is the evidence. A package outside this list and outside the
 * runtime's standard library is NOT_MEASURED until someone attributes it. */
const SDK_PACKAGES = [
  [/^@supabase\//, "supabase"], [/^stripe$/, "stripe"], [/^@anthropic-ai\//, "anthropic"],
  [/^openai$/, "openai"], [/^@base44\//, "base44"], [/^@sendgrid\//, "sendgrid"],
  [/^@sentry\//, "sentry"], [/^posthog/, "posthog"], [/^mixpanel/, "mixpanel"],
];
const STDLIB = /^(node:|jsr:@std\/|https:\/\/deno\.land\/std)/;
function packageOf(spec) {
  const s = spec.replace(/^https:\/\/esm\.sh\//, "").replace(/^(npm|jsr):/, "");
  const parts = s.split("/");
  const name = s.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  return name.replace(/(?<=.)@[^/]*$/, "");
}

/* ── location vocabulary (L9) ──────────────────────────────────────────── */

/* The places a page may name, as a vocabulary. A place outside it is a claim L9
 * does not see — the residual, named here rather than discovered. */
const PLACE_SRC = String.raw`\b(?:Frankfurt|Germany|Amsterdam|Netherlands|Ireland|Dublin|London|United Kingdom|Paris|France|Stockholm|Sweden|Zurich|Switzerland|Milan|Italy|Madrid|Spain|Warsaw|Poland|United States|USA|Virginia|Ohio|Oregon|California|Canada|Montreal|Toronto|Singapore|Sydney|Australia|Tokyo|Japan|Seoul|Korea|Mumbai|India|São Paulo|Sao Paulo|Brazil|Israel|Tel Aviv|Hong Kong|Johannesburg|Bahrain|Dubai|European Union|European Economic Area|Europe|EU|EEA|UK|US)\b|\bU\.S\.|\b(?:us|eu|ap|sa|ca|me|af|il|mx)-(?:north|south|east|west|central|northeast|southeast|northwest|southwest)-\d\b|[` + "`" + String.raw`"'](?:ams|fra|lhr|cdg|arn|waw|mad|otp|iad|ord|sjc|lax|sea|dfw|ewr|atl|den|mia|bos|phx|yyz|yul|gru|scl|bog|qro|gdl|nrt|sin|syd|hkg|bom|jnb)[` + "`" + String.raw`"']`;
const PLACE = new RegExp(PLACE_SRC);
const PLACE_G = new RegExp(PLACE_SRC, "g");
const EU_WIDE = /^(?:EU|EEA|European Union|European Economic Area|Europe)$/;
const LOCATION_VERB = /\b(?:hosted|hosts|stored|stores|store|located|resides?|kept|held|data cent(?:re|er)s?|regions?)\b/i;
const PLACEHOLDER = /\[[^\]]*\]/g;
/* Region codes this gate can name, and the words a page may use for each. */
const REGION_PLACES = {
  "eu-central-1": { re: /^(?:Frankfurt|Germany|eu-central-1)$/i, eu: true },
  ams: { re: /^(?:Amsterdam|Netherlands|ams)$/i, eu: true },
};
const FACTS_FILE = "scripts/legal-facts.json";

/** recipient id -> { code, places, eu, source } | { missing }: only facts a
 *  file in this checkout states. The Supabase region is not in any config
 *  here; it was MEASURED (management API) and committed to FACTS_FILE with
 *  the date and the method, so a stale fact is visible as one. */
function locationFacts(root) {
  const facts = new Map();
  let j = null;
  let missing = null;
  try { j = JSON.parse(readAt(root, FACTS_FILE)); } catch (e) { missing = `${FACTS_FILE} unreadable: ${e.code || e.message}`; }
  const code = j?.supabase_region;
  if (!missing && !REGION_PLACES[code]) missing = `${FACTS_FILE} supabase_region ${JSON.stringify(code)} is not a region this gate can name`;
  if (!missing && !(j.measured && j.how)) missing = `${FACTS_FILE} does not say when and how supabase_region was measured`;
  facts.set("supabase", missing ? { missing } : { code, places: REGION_PLACES[code].re, eu: REGION_PLACES[code].eu, source: `${FACTS_FILE} (measured ${j.measured}: ${j.how})` });
  if (has(root, "mcp/fly.toml")) {
    const r = /^\s*primary_region\s*=\s*"([a-z0-9-]+)"/m.exec(readAt(root, "mcp/fly.toml"))?.[1];
    facts.set("fly", REGION_PLACES[r]
      ? { code: r, places: REGION_PLACES[r].re, eu: REGION_PLACES[r].eu, source: "mcp/fly.toml primary_region" }
      : { missing: `mcp/fly.toml primary_region ${r ? `"${r}" is not a region this gate can name` : "is not set"}` });
  }
  return facts;
}

/* L9 (c): words that say a location is not known. */
const UNKNOWN_SRC = String.raw`\bnot (?:yet )?(?:recorded|known|measured|decided|disclosed|published|confirmed|stated)\b|\bunknown\b|\bUNVERIFIED\b|\bNOT_MEASURED\b|\bnot in (?:this|the) repository\b`;
const UNKNOWN_WORD = new RegExp(UNKNOWN_SRC, "i");
const UNKNOWN_G = new RegExp(UNKNOWN_SRC, "gi");
const REGION_G = /\b(?:region|location|data cent(?:re|er)s?)\b/gi;
function regionUnknown(seg) {
  for (const r of seg.matchAll(REGION_G)) for (const u of seg.matchAll(UNKNOWN_G)) if (Math.abs(r.index - u.index) <= 80) return u[0];
  return null;
}

/* L10: the clauses a contract document must carry. `heading` finds the
 * section, `body` says it points the right way, `never` is its opposite. */
const REQUIRED_CLAUSES = {
  "legal/terms.html": [
    { what: "a disclaimer of warranties", heading: /disclaim|warrant/i, body: /\bas is\b|without (?:any )?warrant|disclaim/i,
      never: /\bwith (?:all|full|every) warrant\w*|\bwe (?:hereby )?warrant\b|\bis (?:fully )?warranted\b|\bguarantee[sd]? (?:that )?the service\b/i },
    { what: "a limitation of liability", heading: /liabilit/i, body: /\bnot be liable\b|\blimit|\bexclu|\bcap\b/i,
      never: /\bunlimited liability\b|\bliable for all\b/i },
    { what: "a governing-law clause", heading: /governing law|applicable law|jurisdiction/i, body: /\blaws?\b|\bcourts?\b|jurisdiction/i },
    { what: "a termination clause", heading: /terminat/i, body: /terminat|suspend|stop using|cancel/i },
    { what: "a changes clause", heading: /\bchanges\b|\bamendments?\b/i, body: /\bupdate|\bchange|\bamend/i },
  ],
  "legal/dpa.html": [
    { what: "breach notification", heading: /breach/i, body: /\bnotif/i },
    { what: "sub-processors", heading: /sub-?processors?/i, body: /sub-?processor/i },
    { what: "deletion and return", heading: /delet|\breturn\b/i, body: /\bdelet/i, also: /\breturn/i },
  ],
};

/* L11: a sentence that credits the database with separating companies. */
const TENANCY_SUBJECT = /\b(?:compan(?:y|y's|ies|ies')|tenants?|customers?|customer's|workspaces?|workspace's|organi[sz]ations?|accounts?)\b/i;
const TENANCY_SEPARATION = /\b(?:separat\w*|isolat\w*|segregat\w*|partition\w*|apart|walled|fenced|cannot (?:see|read|access)|can't (?:see|read|access)|prevents? \w+(?: \w+)? from (?:seeing|reading|accessing))/i;
const TENANCY_MECH = /\bdatabase(?:'s)?\s+(?:own\s+)?(?:access\s+)?(?:rules|policies|permissions|security|access controls?|level)\b|\brow[- ]level security\b|\bRLS\b|\bthe database itself\b|\b(?:enforced|done|handled) (?:by|in|at) the database\b|\bPostgres(?:'s)? (?:own )?(?:policies|rules|security)\b/i;
const TENANCY_NEGATED = /\b(?:not|never|rather than|instead of)\s+(?:(?:enforced|separated|isolated|kept apart|done|handled|provided)\s+)?(?:by|in|through|via|with|at)\s+(?:the\s+)?(?:database(?:'s)?\b(?:\s+(?:own\s+)?(?:access\s+)?(?:rules|policies|permissions|security|level))?|row[- ]level security|RLS(?:\s+policies)?)|\bbypass\w*\s+(?:the\s+)?(?:database(?:'s)?\s+)?(?:own\s+)?(?:row[- ]level security|RLS|(?:access\s+)?(?:rules|policies))(?:\s+policies)?/gi;
function tenancyClaim(seg) {
  const s = seg.replace(TENANCY_NEGATED, " ");
  return TENANCY_SUBJECT.test(s) && TENANCY_SEPARATION.test(s) && TENANCY_MECH.test(s);
}
function serviceRoleUse(root) {
  for (const f of walk(root, "supabase/functions", [".ts", ".js", ".mjs"])) {
    const text = stripComments(readAt(root, f));
    const m = /SUPABASE_SERVICE_ROLE_KEY/.exec(text);
    if (m) return `${f}:${lineOf(text, m.index)}`;
  }
  return null;
}

/* ── L12: every personal-data table is in the data map ────────────────────
 *
 * Legal audit 2026-11-13, L-10: support cases and sales leads had tables in
 * supabase/migrations/ and no row in legal/_data-map.md, and nothing noticed.
 *
 * WHICH TABLES. Every `create table` in supabase/migrations/*.sql (comments
 * stripped), with the columns it creates and those later `alter table … add
 * column`s add. The migrations are the schema of record here; the live
 * database is NOT_MEASURED by this gate, as by the data map itself.
 *
 * WHICH ARE PERSONAL DATA — a documented heuristic, then two explicit lists:
 *   1. A column whose NAME says it holds a person: anything containing
 *      `email`; anything ending `_by` (who created / answered / granted /
 *      uploaded / ruled / decided …); `actor`, `author`, `user_id`,
 *      `user_agent`, `ip`, `ip_address`, `phone`, `machine_label`, and
 *      `<customer|sender|contact|person>_name`. Or a column that `references
 *      auth.users` — an account, which is a person.
 *   2. PERSONAL_TABLES: personal data the column names do not show, each with
 *      the reason. A table here is personal whatever its columns say.
 *   3. NOT_PERSONAL_TABLES: a table step 1 flags that holds no person, each
 *      with the reason — an argument somebody can have, written down.
 * An entry in either list for a table no migration creates FAILS (rot: the
 * list is about a schema that is not this one), and so does a table in both.
 *
 * WHAT COUNTS AS "IN THE MAP": the table's name as the table part of a code
 * span in legal/_data-map.md — `customer_cases`, `customer_cases.subject`,
 * `approvals.owner_email/workspace_member_emails`. A word in prose is not a
 * map entry. Removing a row removes the table from the map; the check fails.
 */
const MIGRATIONS_DIR = "supabase/migrations";
const DATA_MAP = "legal/_data-map.md";
const PERSONAL_COLUMN = /email|_by$|^(?:actor|author|user_id|user_agent|ip|ip_address|phone|machine_label)$|^(?:customer|sender|contact|person)_name$/;
const PERSONAL_TABLES = {
  environments: "`label` defaults to the Mac's hostname, which often carries a person's name (data map §2.5)",
  social_account: "`display_name` and `external_id` identify the customer's own social-network account (data map §2.7)",
  checkout_redemptions: "Stripe customer and subscription IDs identify a paying person (data map §2.6)",
  stripe_events: "Stripe customer and subscription IDs identify a paying person (data map §2.6)",
  case_drafts: "reply drafts written to a named person who wrote to the customer (data map §2.10)",
  sales_drafts: "first emails drafted to a named prospect (data map §2.11)",
  sales_offers: "`sender_name` is the name the customer signs their sales emails with (data map §2.11)",
};
const NOT_PERSONAL_TABLES = {
  retention_runs: "`invoked_by` is filled with `session_user`, the database role that ran the job, never a person (20260927150000, the enforce_retention insert)",
};

function stripSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}
/** Top-level, string-aware split of a `create table (…)` body into column definitions. */
function sqlColumns(body) {
  const parts = [];
  let depth = 0, quoted = false, cur = "";
  for (const ch of body) {
    if (ch === "'") quoted = !quoted;
    if (!quoted && (ch === "(" || ch === "[")) depth++;
    if (!quoted && (ch === ")" || ch === "]")) depth--;
    if (!quoted && ch === "," && depth === 0) { parts.push(cur); cur = ""; } else cur += ch;
  }
  parts.push(cur);
  return parts.map((s) => s.trim()).filter(Boolean)
    .filter((s) => !/^(?:constraint|primary|unique|check|foreign|exclude|like)\b/i.test(s))
    .map((s) => ({ name: (/^"?(\w+)"?/.exec(s) || [, ""])[1].toLowerCase(), def: s }))
    .filter((c) => c.name);
}

/**
 * The tables supabase/migrations creates, and which of them hold personal data.
 * @returns {{ tables: Map<string, {file: string, columns: {name: string, def: string}[]}>,
 *   personal: {name: string, file: string, why: string}[], problems: string[] }}
 */
export function derivePersonalTables(root) {
  const problems = [];
  const tables = new Map();
  let files = [];
  try {
    files = readdirSync(join(root, MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  } catch (e) {
    problems.push(`cannot read ${MIGRATIONS_DIR}/ (${e.message})`);
  }
  for (const f of files) {
    const sql = stripSqlComments(readAt(root, `${MIGRATIONS_DIR}/${f}`));
    for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?(\w+)"?\s*\(/gi)) {
      let i = m.index + m[0].length, depth = 1, quoted = false;
      const start = i;
      while (i < sql.length && depth) {
        if (sql[i] === "'") quoted = !quoted;
        else if (!quoted && sql[i] === "(") depth++;
        else if (!quoted && sql[i] === ")") depth--;
        i++;
      }
      if (depth) { problems.push(`${MIGRATIONS_DIR}/${f}: \`create table ${m[1]}\` never closes — its columns were not read`); continue; }
      const name = m[1].toLowerCase();
      const t = tables.get(name) || { file: `${MIGRATIONS_DIR}/${f}`, columns: [] };
      t.columns.push(...sqlColumns(sql.slice(start, i - 1)));
      tables.set(name, t);
    }
    for (const m of sql.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:public\.)?"?(\w+)"?([^;]*);/gi)) {
      const t = tables.get(m[1].toLowerCase());
      if (!t) continue;
      for (const c of m[2].matchAll(/add\s+column\s+(?:if\s+not\s+exists\s+)?"?(\w+)"?([^,]*)/gi)) {
        t.columns.push({ name: c[1].toLowerCase(), def: c[0] });
      }
    }
  }
  const personal = [];
  for (const [name, t] of [...tables].sort(([a], [b]) => a.localeCompare(b))) {
    if (NOT_PERSONAL_TABLES[name]) continue;
    const cols = t.columns.filter((c) => PERSONAL_COLUMN.test(c.name) || /\breferences\s+auth\.users\b/i.test(c.def)).map((c) => c.name);
    const why = PERSONAL_TABLES[name] || (cols.length ? `column${cols.length > 1 ? "s" : ""} ${[...new Set(cols)].join(", ")}` : "");
    if (why) personal.push({ name, file: t.file, why });
  }
  return { tables, personal, problems };
}

/** Table names the data map names in code spans (the part before `.`). */
export function dataMapTables(md) {
  const named = new Set();
  for (const m of md.matchAll(/`([^`]+)`/g)) {
    for (const tok of m[1].split(/[\s,;/()]+/)) {
      const t = /^([a-z_][a-z0-9_]*)(?:\.|$)/.exec(tok.trim());
      if (t) named.add(t[1]);
    }
  }
  return named;
}

/* Our own origins: a request to them is not a disclosure to a third party. */
const OWN_HOSTS = [/(^|\.)sessiontwin\.ai$/];
/* RFC 2606 / RFC 6761 reserved names: they cannot resolve on the internet, so
 * no data can reach anyone through them. Not an argued exemption — a standard. */
const RESERVED_HOSTS = [
  /\.(invalid|test|example|localhost)$/, /^localhost$/, /(^|\.)example\.(com|net|org)$/,
  // Loopback (RFC 1122 §3.2.1.3, RFC 4291): the user's own machine, never the internet.
  /^127(\.\d{1,3}){3}$/, /^\[::1\]$/,
];

/* ENV_ORIGINS — the ONLY env vars whose value may stand in for a request's
 * origin without making the request NOT_MEASURED. Each entry names the var, the
 * vendor its value resolves to, and how that is known. An entry is an argument
 * somebody can have, written down: add one only with the proof beside it. */
const ENV_ORIGINS = [
  {
    env: "SUPABASE_URL", vendor: "supabase",
    why: "set by the Supabase platform in every deployed edge function to the project's own API origin (https://<ref>.supabase.co); the functions pass it to createClient, e.g. supabase/functions/_shared/auth.ts",
  },
];

/* ── small helpers ─────────────────────────────────────────────────────── */

function has(root, p) { return existsSync(join(root, p)); }
function readAt(root, p) { return readFileSync(join(root, p), "utf8"); }

/** Line comments (only where `//` starts a comment, never inside `https://`)
 *  and block / HTML comments, removed so prose about a host is not a request. */
function stripComments(src) {
  // Newlines are kept, so a line number computed on the stripped text is the
  // line number in the file — evidence that cites file:line must be true.
  const blank = (m) => m.replace(/[^\n]/g, " ");
  return src
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[\s;{}(),])\/\/[^\n]*/gm, "$1");
}

function walk(root, rel, exts, skip = () => false) {
  const out = [];
  const abs = join(root, rel);
  if (!existsSync(abs)) return out;
  const st = statSync(abs);
  if (st.isFile()) return exts.some((e) => rel.endsWith(e)) ? [rel] : [];
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    const r = `${rel}/${e.name}`;
    if (skip(r) || e.name === "node_modules" || e.name.startsWith(".")) continue;
    if (e.isDirectory() || (e.isSymbolicLink() && statSync(join(root, r)).isDirectory())) out.push(...walk(root, r, exts, skip));
    else if (exts.some((x) => e.name.endsWith(x))) out.push(r);
  }
  return out;
}

function lineOf(text, index) { return text.slice(0, index).split("\n").length; }

/** HTML to readable text: scripts and styles dropped, tags to spaces, a few entities decoded. */
function textOf(html) {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Removes every element carrying a `data-history` attribute, and returns what
 * was removed. A history element whose close tag cannot be found is NOT
 * removed — a malformed block stays in the graded text, so the failure mode of
 * this parser is a false FAIL, never a false PASS.
 */
export function stripHistory(html) {
  return stripMarked(html, /<([a-zA-Z][\w-]*)\b[^>]*\sdata-history\b[^>]*>/g);
}

/** The same, for any element whose open tag matches `open` (global regex,
 *  group 1 the tag name). */
function stripMarked(html, open) {
  const blocks = [];
  let out = "";
  let i = 0;
  for (;;) {
    open.lastIndex = i;
    const m = open.exec(html);
    if (!m) { out += html.slice(i); break; }
    const tag = m[1].toLowerCase();
    const tagRe = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "gi");
    tagRe.lastIndex = m.index + m[0].length;
    let depth = 1;
    let end = -1;
    for (let t; (t = tagRe.exec(html));) {
      if (t[1] === "/") depth--;
      else if (t[2] !== "/") depth++;
      if (depth === 0) { end = t.index + t[0].length; break; }
    }
    if (end < 0) { out += html.slice(i, m.index + m[0].length); i = m.index + m[0].length; continue; }
    out += html.slice(i, m.index) + " ";
    blocks.push(html.slice(m.index, end));
    i = end;
  }
  return { current: out, history: blocks };
}

/** Prose split into sentences and cells: a cell, list item, paragraph or
 *  heading ends a sentence, so an unmarked table is read cell by cell, never
 *  as one run-on "sentence"; in markdown, so does a blank line, a list item, a
 *  heading or a table row. Line wraps and inline markup do not. */
function segments(html) {
  const marked = html.replace(/<\/(?:td|th|tr|li|p|h[1-6]|dt|dd|div|section)>|<br\s*\/?>/gi, " \u0000 ")
    .replace(/\n\s*\n|\n(?=[ \t]*(?:[-*+]|\d+\.|#{1,6}|\|)\s)/g, " \u0000 ");
  return textOf(marked).split(/(?<=[.!?])\s+|\s*\|\s*|\s*\u0000\s*/).filter((x) => x.trim());
}

/* Cloudflare's own additions to the live site, which no source file sets. */
const LIVE_ADDITIONS = [
  { id: "rum", what: "Cloudflare Real User Monitoring (the /cdn-cgi/rum beacon)", re: /cdn-cgi\/rum|Real User Monitoring|cloudflareinsights|Web Analytics/i },
  { id: "nel", what: "Cloudflare network error reports (NEL / Report-To headers)", re: /\bNEL\b|Network Error Logging|nel\.cloudflare|network error report/i },
];

/* Inside a data-history element, a sentence that says the dependency is
 * CURRENT. "Base44 was and still is our host" carries the history word "was"
 * and passed the word list alone. Negations ("is no longer our host") do not
 * match: "is" must be followed directly by the possessive. */
const PRESENT_DEPENDENCY = /\b(?:still|currently|presently|at present|today)\b|\b(?:is|are|remains?)\s+(?:also\s+)?(?:our|the|its|their|sessiontwin's|the Service's)\s+(?:[\w-]+\s+){0,2}?(?:host|hosting|processor|sub-?processor|platform|provider|database|vendor|router|recipient)\b|עדיין|כיום|כרגע/i;

/** Words that say a sentence is about the past. Heuristic, and named as one. */
const HISTORY_WORDS = /\b(former|formerly|previous|previously|until|no longer|superseded|retired|legacy|historical|history|replaced|left|moved|was|were|used to)\b|קודם|לשעבר|עד /i;

/* ── derivation: what the code reaches ─────────────────────────────────── */

/** Resolve `X` in `fn(X, …)` to a string: a literal, a same-file constant, or —
 *  for a wrapper's parameter — every literal its callers in the same file pass.
 *  Returns { values, unresolved } and never guesses. */
function resolveArg(arg, text, index, depth = 0) {
  const a = arg.trim();
  const lit = /^(["'`])([^"'`]*)\1$/.exec(a);
  if (lit) {
    if (lit[1] === "`" && lit[2].includes("${")) return { values: [], unresolved: [a] };
    return { values: [lit[2]], unresolved: [] };
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(a)) return { values: [], unresolved: [a] };
  const decl = new RegExp(`(?:const|let|var)\\s+${a.replace(/\$/g, "\\$")}\\s*=\\s*(["'\`])([^"'\`]*)\\1`).exec(text);
  if (decl && !(decl[1] === "`" && decl[2].includes("${"))) return { values: [decl[2]], unresolved: [] };
  if (depth >= 2) return { values: [], unresolved: [a] };
  // A wrapper's parameter: find the nearest enclosing function declaring it.
  const before = text.slice(0, index);
  const fnRe = /(?:function\s+([\w$]+)\s*\(([^)]*)\)|(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>)/g;
  let enclosing = null;
  for (let f; (f = fnRe.exec(before));) enclosing = { name: f[1] || f[3], params: (f[2] ?? f[4]).split(",").map((p) => p.trim().replace(/\s*=.*$/, "")) };
  if (!enclosing || enclosing.params[0] !== a) return { values: [], unresolved: [a] };
  const values = [];
  const unresolved = [];
  const callRe = new RegExp(`(?<![\\w$.])${enclosing.name.replace(/\$/g, "\\$")}\\(\\s*([^,)]+)`, "g");
  let calls = 0;
  for (let c; (c = callRe.exec(text));) {
    const pre = text.slice(Math.max(0, c.index - 12), c.index);
    if (/function\s*$/.test(pre)) continue; // the declaration itself
    calls++;
    const r = resolveArg(c[1], text, c.index, depth + 1);
    values.push(...r.values);
    unresolved.push(...r.unresolved);
  }
  if (calls === 0) unresolved.push(`${a} (wrapper ${enclosing.name} has no caller in this file)`);
  return { values, unresolved };
}

/** Which vendor (or "own" / "reserved" / null) a host belongs to. */
function attributeHost(host) {
  const h = host.toLowerCase();
  if (OWN_HOSTS.some((r) => r.test(h))) return "own";
  if (RESERVED_HOSTS.some((r) => r.test(h))) return "reserved";
  for (const v of VENDORS) if ((v.hosts || []).some((r) => r.test(h))) return v.id;
  return null;
}

const HOST_RE = /https?:\/\/([a-z0-9*][a-z0-9.*-]*\.[a-z]{2,})(?![a-z0-9.-])/gi;

/* ── hosts built at run time ──────────────────────────────────────────────
 *
 * HOST_RE sees a host only when it is a literal. ``fetch(`https://${Deno.env
 * .get("X")}/collect`)`` sends data to wherever X points and leaves no literal
 * at all — before 2026-10-04 it produced zero hits, and the gate said PASS.
 *
 * What is detected (on comment-stripped source):
 *   - anywhere: a template or a concatenation whose authority — the text after
 *     `scheme://` — runs into an interpolation (`https://${h}/`, `"https://" + h`,
 *     `https://api.github.com${p}` where p is not proven to start with `/`);
 *   - at an outbound sink (a callee named *fetch*, sendBeacon, new WebSocket,
 *     new EventSource): a first argument that is a template or concatenation
 *     STARTING with an expression, whose value is traced through same-file
 *     constants and function returns to a literal, the page's own location, or
 *     an env var.
 * A trace that ends in an env var on ENV_ORIGINS attributes the vendor named
 * there. Anything else is a host built at run time: NOT_MEASURED, by file:line.
 *
 * Not detected — the residual, named: a URL that arrives as a VALUE (a
 * parameter, an object member, a function from another file) at a sink is not
 * traced; a navigation (`location.href = x`) is graded only when it is one of
 * the URL shapes above. The trace reads one file, and its failure mode is a
 * false NOT_MEASURED (a reassigned constant, an unproven caller), never a
 * false PASS.
 */
const SCHEME_RE = /^(https?|wss?):\/\//i;
const AUTH_HOST_RE = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}|localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/i;
const SINK_RE = /(?:^|[^\w$])(?:[\w$]+\.)*(?:[\w$]*[Ff]etch[\w$]*|sendBeacon)\s*\(|\bnew\s+(?:WebSocket|EventSource)\s*\(/g;
const ANY_URL_TEMPLATE = /`(?:https?|wss?):\/\/[^`\/?#\s]*\$\{/gi;
const ANY_URL_CONCAT = /(["'])(?:https?|wss?):\/\/[^"'\/?#\s]*\1\s*\+/gi;

function skipString(text, i) {
  const q = text[i];
  for (i++; i < text.length; i++) {
    if (text[i] === "\\") { i++; continue; }
    if (text[i] === q || text[i] === "\n") return i;
  }
  return i;
}
/** Index of the backtick that closes the template opening at `i`. */
function skipTemplate(text, i) {
  for (i++; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") { i++; continue; }
    if (c === "`") return i;
    if (c === "$" && text[i + 1] === "{") i = scanExpr(text, i + 2, "");
  }
  return i;
}
/** End of the expression starting at `i`: the first depth-0 char in `stops`,
 *  or the bracket that closes an enclosing one. A newline stops only when the
 *  next line does not continue the expression. */
function scanExpr(text, i, stops = ",)") {
  let depth = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") { i = skipString(text, i); continue; }
    if (c === "`") { i = skipTemplate(text, i); continue; }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") { if (depth === 0) return i; depth--; }
    else if (depth === 0 && stops.includes(c)) {
      if (c === "\n" && /^\s*[+.?:|&]/.test(text.slice(i + 1, i + 200))) continue;
      return i;
    }
  }
  return text.length;
}
/** `…` → [str, expr, str, expr, …, str]. */
function templateParts(tpl) {
  const parts = [""];
  for (let i = 1; i < tpl.length; i++) {
    const c = tpl[i];
    if (c === "\\") { parts[parts.length - 1] += tpl.slice(i, i + 2); i++; continue; }
    if (c === "`") break;
    if (c === "$" && tpl[i + 1] === "{") { const end = scanExpr(tpl, i + 2, ""); parts.push(tpl.slice(i + 2, end).trim(), ""); i = end; continue; }
    parts[parts.length - 1] += c;
  }
  return parts;
}
function splitTopLevel(e, sep) {
  const out = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < e.length; i++) {
    const c = e[i];
    if (c === '"' || c === "'") { i = skipString(e, i); continue; }
    if (c === "`") { i = skipTemplate(e, i); continue; }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (depth === 0 && c === sep && e[i + 1] !== sep && e[i + 1] !== "=" && e[i - 1] !== sep) { out.push(e.slice(last, i)); last = i + 1; }
  }
  out.push(e.slice(last));
  return out.map((s) => s.trim());
}
function stripTs(x) {
  let e = String(x).trim();
  for (;;) {
    const n = e.replace(/\s+as\s+[\w$.<>[\]| ]+$/, "").replace(/!$/, "").replace(/^await\s+/, "").trim();
    if (n === e) break;
    e = n;
  }
  while (e.startsWith("(") && scanExpr(e, 1, "") === e.length - 1) e = e.slice(1, -1).trim();
  return e;
}
function stringValue(e) {
  const m = /^(["'])((?:\\.|(?!\1)[^\\])*)\1$/s.exec(e);
  if (m) return m[2];
  if (e.startsWith("`") && skipTemplate(e, 0) === e.length - 1 && !/\$\{/.test(e)) return e.slice(1, -1);
  return null;
}
/** A string or template, or a `+` chain of expressions, as [str, expr, str, …]. */
function piecesOf(e) {
  const ops = splitTopLevel(e, "+");
  const parts = [""];
  for (const op of ops) {
    const v = stringValue(op);
    if (v != null) { parts[parts.length - 1] += v; continue; }
    if (op.startsWith("`") && skipTemplate(op, 0) === op.length - 1) {
      const tp = templateParts(op);
      parts[parts.length - 1] += tp[0];
      parts.push(...tp.slice(1));
      continue;
    }
    parts.push(op, "");
  }
  return parts;
}
const short = (s) => (s.length > 70 ? `${s.slice(0, 67)}…` : s);
const runtimeHost = (why) => ({ kind: "runtime", why });
function pureEnv(e) {
  const m = /^(?:Deno\.env\.get\(\s*["'`]([A-Z][A-Z0-9_]*)["'`]\s*\)|(?:import\.meta\.env|process\.env)\??\.([A-Z][A-Z0-9_]*))$/.exec(e);
  return m ? m[1] || m[2] : null;
}
function escapeRe(s) { return s.replace(/[$.*+?^()[\]{}|\\]/g, "\\$&"); }
/** The initializer of a same-file `const|let|var NAME`, or null. Refused —
 *  `{ refused: why }` — when the name is declared more than once (which one is
 *  in scope is not traced) or assigned again (its first value proves nothing). */
function declInit(name, text) {
  const decls = [...text.matchAll(new RegExp(`(?:const|let|var)\\s+${escapeRe(name)}\\s*(?::[^=;]+)?=(?!=|>)\\s*`, "g"))];
  if (!decls.length) return null;
  if (decls.length > 1) return { refused: `${name} is declared ${decls.length}× in this file, and which one is in scope is not traced` };
  const d = decls[0];
  const start = d.index + d[0].length;
  const end = scanExpr(text, start, ";\n,");
  const reassigned = new RegExp(`(?<![\\w$.])${escapeRe(name)}\\s*(?:=(?!=|>)|\\+=)`, "g");
  for (const r of text.matchAll(reassigned)) if (r.index < d.index || r.index > d.index + d[0].length) return { refused: `${name} is reassigned, so its first value proves nothing` };
  return text.slice(start, end);
}
/** The expressions a same-file function NAME returns, or null. */
function fnReturns(name, text) {
  const n = escapeRe(name);
  const decl = new RegExp(`function\\s+${n}\\s*\\(|(?:const|let|var)\\s+${n}\\s*=\\s*(?:async\\s*)?(?:function\\s*)?\\(`).exec(text);
  if (!decl) return null;
  const close = scanExpr(text, decl.index + decl[0].length, "");
  const after = text.slice(close + 1);
  const arrow = /^\s*(?::[^={]+)?(=>)?\s*/.exec(after);
  const bodyAt = close + 1 + arrow[0].length;
  if (text[bodyAt] !== "{") return arrow[1] ? [text.slice(bodyAt, scanExpr(text, bodyAt, ";\n,"))] : null;
  const body = text.slice(bodyAt + 1, scanExpr(text, bodyAt + 1, ""));
  return [...body.matchAll(/\breturn\s+/g)].map((m) => body.slice(m.index + m[0].length, scanExpr(body, m.index + m[0].length, ";\n")));
}
/** True when the value of `x` provably starts with `/`, `?` or `#` — so it
 *  cannot extend a host it is appended to. */
function startsWithSep(x, text, index, depth = 0) {
  if (depth > 3) return false;
  const e = stripTs(x);
  const lit = stringValue(e);
  if (lit != null) return /^[/?#]/.test(lit);
  if (e.startsWith("`") || splitTopLevel(e, "+").length > 1) {
    const p = piecesOf(e);
    return p[0] !== "" ? /^[/?#]/.test(p[0]) : p.length > 1 && startsWithSep(p[1], text, index, depth + 1);
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(e)) return false;
  const init = declInit(e, text);
  if (typeof init === "string") return startsWithSep(init, text, index, depth + 1);
  if (init) return false;
  // A parameter: every same-file caller must pass a value that starts with a separator.
  const fnRe = /(?:function\s+([\w$]+)\s*\(([^)]*)\)|(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*(?::[^=]+)?=>)/g;
  let enclosing = null;
  for (let f; (f = fnRe.exec(text.slice(0, index)));) enclosing = { name: f[1] || f[3], params: (f[2] ?? f[4]).split(",").map((p) => p.trim().replace(/\s*[?]?\s*[:=].*$/, "")) };
  const pos = enclosing ? enclosing.params.indexOf(e) : -1;
  if (pos < 0) return false;
  let calls = 0;
  for (const c of text.matchAll(new RegExp(`(?<![\\w$.])${escapeRe(enclosing.name)}\\s*\\(`, "g"))) {
    if (/function\s*$|(?:const|let|var)\s*$/.test(text.slice(Math.max(0, c.index - 12), c.index))) continue;
    const open = c.index + c[0].length;
    const args = splitTopLevel(text.slice(open, scanExpr(text, open, "")), ",");
    if (args[pos] == null || !startsWithSep(args[pos], text, c.index, depth + 1)) return false;
    calls++;
  }
  return calls > 0;
}
function litState(s) {
  const m = SCHEME_RE.exec(s);
  if (m) {
    const rest = s.slice(m[0].length);
    const cut = rest.search(/[/?#]/);
    return { kind: "ok", pathed: cut >= 0 };
  }
  if (/^(?:\/|\.\.?\/|\?|#)/.test(s)) return { kind: "ok", pathed: true };
  return { kind: "none" };
}
/** Where the ORIGIN expression `x` (the `${x}` a URL starts with) points. */
function baseState(x, text, index, depth) {
  const e = stripTs(x);
  if (depth > 4) return runtimeHost(`its origin ${short(e)} could not be traced in four steps`);
  if (/^(?:(?:window|self|globalThis|document)\.)?location\.href$/.test(e)) return { kind: "ok", pathed: true };
  if (/^(?:(?:window|self|globalThis|document)\.)?location(?:\.origin)?$/.test(e)) return { kind: "ok", pathed: false };
  const env = pureEnv(e);
  if (env) {
    const a = ENV_ORIGINS.find((o) => o.env === env);
    return a ? { kind: "vendor", id: a.vendor, env, pathed: false } : runtimeHost(`its origin is the env var ${env}, which is not on ENV_ORIGINS`);
  }
  if (stringValue(e) != null) return litState(stringValue(e));
  if (e.startsWith("`") || splitTopLevel(e, "+").length > 1) return piecesState(piecesOf(e), text, index, depth + 1);
  if (/^[A-Za-z_$][\w$]*$/.test(e)) {
    const init = declInit(e, text);
    if (typeof init === "string") return baseState(init, text, index, depth + 1);
    return runtimeHost(init ? `its origin ${init.refused}` : `its origin is ${e}, a value this file does not define`);
  }
  const call = /^([A-Za-z_$][\w$]*)\s*\(/.exec(e);
  if (call && scanExpr(e, call[0].length, "") === e.length - 1) {
    const rets = fnReturns(call[1], text);
    if (!rets || !rets.length) return runtimeHost(`its origin is ${short(e)}, whose return value this file does not show`);
    const states = rets.map((r) => baseState(r, text, index, depth + 1));
    return states.find((s) => s.kind === "runtime") || states.find((s) => s.kind === "none") ||
      { ...(states.find((s) => s.kind === "vendor") || { kind: "ok" }), pathed: states.every((s) => s.pathed) };
  }
  return runtimeHost(`its origin is ${short(e)}, a value the gate cannot trace`);
}
/** Where a URL assembled from [str, expr, str, …] points. */
function piecesState(parts, text, index, depth = 0) {
  const s0 = parts[0];
  if (parts.length === 1) return litState(s0);
  const m = SCHEME_RE.exec(s0);
  if (m) {
    const rest = s0.slice(m[0].length);
    if (rest.search(/[/?#]/) >= 0) return litState(s0); // the authority closed before any interpolation
    if (rest.endsWith(":") && AUTH_HOST_RE.test(rest.slice(0, -1))) return { kind: "ok", pathed: false }; // only the port is built
    if (AUTH_HOST_RE.test(rest)) {
      return startsWithSep(parts[1], text, index, depth) ? { kind: "ok", pathed: true }
        : runtimeHost(`the host ${rest} is followed directly by \${${short(parts[1])}}, which is not proven to start with "/" and could extend it`);
    }
    // The host itself is interpolated: pinned only by a literal registrable suffix (`https://${ref}.supabase.co`).
    const suffix = /^[^/?#:]*/.exec(parts[2] || "")[0];
    if (rest === "" && /^\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(suffix)) {
      const id = attributeHost(`x${suffix}`);
      if (id === "own" || id === "reserved") return { kind: "ok", pathed: false };
      if (id) return { kind: "vendor", id, via: `*${suffix}`, pathed: false };
    }
    return runtimeHost(`its host is \${${short(parts[1])}}${rest ? ` after "${rest}"` : ""}`);
  }
  if (s0 !== "") return litState(s0);
  const base = baseState(parts[1], text, index, depth);
  if (base.kind !== "ok" && base.kind !== "vendor") return base;
  if (!base.pathed) {
    const next = parts[2] ?? "";
    const sealed = next !== "" ? /^[/?#:]/.test(next) : parts.length < 4 || startsWithSep(parts[3], text, index, depth + 1);
    if (!sealed) return runtimeHost(`its origin \${${short(parts[1])}} is followed by "${short(next)}", which could extend the host`);
  }
  return base;
}
function urlState(expr, text, index, depth = 0) {
  const e = stripTs(expr);
  if (depth > 4) return { kind: "untraced" };
  const lit = stringValue(e);
  if (lit != null) return litState(lit);
  if (e.startsWith("`") || splitTopLevel(e, "+").length > 1) return piecesState(piecesOf(e), text, index, depth);
  if (/^[A-Za-z_$][\w$]*$/.test(e)) {
    const init = declInit(e, text);
    if (typeof init === "string") return urlState(init, text, index, depth + 1);
    return init ? runtimeHost(`its URL ${init.refused}`) : { kind: "untraced" };
  }
  return { kind: "untraced" };
}

/** Every URL in `body` whose host is not a literal: [{ line, state, atSink }]. */
export function runtimeHostsIn(body) {
  const hits = new Map();
  const sinkArgs = [];
  const record = (index, state, atSink) => {
    if (state.kind !== "runtime" && state.kind !== "vendor") return;
    const line = lineOf(body, index);
    const key = `${line}:${state.kind}:${state.why || state.id}`;
    if (!hits.has(key)) hits.set(key, { line, state, atSink });
    else if (atSink) hits.get(key).atSink = true;
  };
  for (const m of body.matchAll(SINK_RE)) {
    const open = m.index + m[0].length - 1;
    const end = scanExpr(body, open + 1, ",)");
    sinkArgs.push([open, end]);
    record(open, urlState(body.slice(open + 1, end), body, open), true);
  }
  const inSink = (i) => sinkArgs.some(([a, b]) => i > a && i < b);
  for (const m of body.matchAll(ANY_URL_TEMPLATE)) {
    const end = skipTemplate(body, m.index);
    record(m.index, piecesState(templateParts(body.slice(m.index, end + 1)), body, m.index), inSink(m.index));
  }
  for (const m of body.matchAll(ANY_URL_CONCAT)) {
    const end = scanExpr(body, m.index, ",;)]}\n");
    record(m.index, urlState(body.slice(m.index, end), body, m.index), inSink(m.index));
  }
  return [...hits.values()].sort((a, b) => a.line - b.line);
}

/**
 * Everything L2 and L5 grade, derived from code at run time.
 *
 *   recipients   Map id -> [evidence strings]   vendors the code reaches
 *   unattributed [ "host (file)" ]               outbound hosts no vendor owns
 *   storage      [ { name, where } ]              what the shipped site sets
 *   unresolved   [ "file:line arg" ]              storage writes it cannot name
 *   problems     [ string ]                       the derivation itself failed
 */
export function derivePlane(root) {
  const recipients = new Map();
  const unattributed = [];
  const problems = [];
  const note = (id, ev) => { if (!recipients.has(id)) recipients.set(id, []); recipients.get(id).push(ev); };

  let pkg = null;
  try { pkg = JSON.parse(readAt(root, "package.json")); } catch (e) { problems.push(`cannot read package.json (${e.message}) — the deployed functions and the site host are unknown`); }
  const scripts = pkg?.scripts || {};

  // 1. The edge functions that are DEPLOYED, from the deploy script — not every
  //    directory under supabase/functions, and not a document's list.
  const deploy = Object.values(scripts).join(" && ");
  const fnNames = new Set();
  for (const m of deploy.matchAll(/supabase functions deploy((?:\s+[a-z0-9][\w-]*)+)/g)) {
    for (const n of m[1].trim().split(/\s+/)) fnNames.add(n);
  }
  if (pkg && fnNames.size === 0) problems.push("package.json deploys no edge function by name (`supabase functions deploy <names>`) — the server-side recipients cannot be derived");
  if (fnNames.size) note("supabase", `package.json deploys edge functions: ${[...fnNames].join(", ")}`);

  // 2. Walk the import graph from each deployed entry point.
  const reached = new Set();
  const queue = [];
  for (const n of fnNames) {
    const entry = ["index.ts", "index.js", "index.tsx"].map((f) => `supabase/functions/${n}/${f}`).find((p) => has(root, p));
    if (!entry) { problems.push(`package.json deploys edge function "${n}" but supabase/functions/${n}/index.ts does not exist`); continue; }
    queue.push(entry);
  }
  while (queue.length) {
    const f = queue.pop();
    if (reached.has(f)) continue;
    reached.add(f);
    const text = stripComments(readAt(root, f));
    const specs = [
      ...text.matchAll(/\b(?:import|export)\s+(?:type\s+)?[^;'"]*?\bfrom\s*["']([^"']+)["']/g),
      ...text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g),
      ...text.matchAll(/\bimport\s*["']([^"']+)["']/g),
    ].map((m) => m[1]);
    for (const s of specs.filter((x) => !x.startsWith("./") && !x.startsWith("../"))) {
      if (STDLIB.test(s)) continue;
      const pkgName = packageOf(s);
      const hit = SDK_PACKAGES.find(([re]) => re.test(pkgName));
      if (hit) note(hit[1], `deployed edge function ${f} imports the ${pkgName} SDK`);
      else unattributed.push(`package ${pkgName} (imported by ${f}) — a library may reach a vendor with no host literal in this code`);
    }
    for (const s of specs.filter((x) => x.startsWith("./") || x.startsWith("../"))) {
      const base = relative(root, resolve(root, dirname(f), s));
      const hit = [base, `${base}.ts`, `${base}.js`, `${base}/index.ts`].find((p) => has(root, p) && statSync(join(root, p)).isFile());
      if (hit) queue.push(hit);
      else problems.push(`${f} imports ${s}, which does not resolve — the import graph is incomplete`);
    }
  }

  // 3. Outbound hosts in reached server code, Pages Functions, and the CSP.
  const runtime = [];
  const bounded = [];
  // Bundle-time imports (`from "https://esm.sh/…"`) fetch code, not user data.
  // Blanked line for line, so every file:line below is the file's own line.
  const codeBody = (text) => stripComments(text).replace(/\b(?:import|export)\s+(?:type\s+)?[^;'"]*?\bfrom\s*["'][^"']+["']/g, (m) => m.replace(/[^\n]/g, " "));
  const scanHosts = (file, text, label) => {
    const body = codeBody(text);
    for (const m of body.matchAll(HOST_RE)) {
      const id = attributeHost(m[1]);
      if (id === "own" || id === "reserved") continue;
      if (id) note(id, `${label} ${file}:${lineOf(body, m.index)} (${m[1]})`);
      else unattributed.push(`${m[1]} (${file}:${lineOf(body, m.index)})`);
    }
    // Server code has no CSP above it: a host built at run time is unbounded.
    for (const h of runtimeHostsIn(body)) {
      if (h.state.kind === "vendor") note(h.state.id, `${label} ${file}:${h.line} (origin ${h.state.env ? `env ${h.state.env}, ENV_ORIGINS` : h.state.via})`);
      else runtime.push(`${file}:${h.line} — ${h.state.why}`);
    }
  };
  for (const f of reached) scanHosts(f, readAt(root, f), "deployed edge function reaches");
  for (const f of walk(root, "functions", [".js", ".mjs", ".ts"])) scanHosts(f, readAt(root, f), "Pages Function reaches");

  /* Every CSP source, parsed. Grammar (CSP3 §2.3.1): a 'quoted' keyword, nonce
   * or hash; a scheme-source `scheme:`; a host-source `[scheme://]host[:port]
   * [/path]`. Before 2026-10-04 anything that was not a bare `https://host`
   * was SKIPPED — `wss://`, a port, a path, a trailing slash — so a policy
   * permitting a tracker read as a policy permitting nothing. */
  const CSP_NOT_SOURCES = new Set(["sandbox", "trusted-types", "require-trusted-types-for", "plugin-types", "upgrade-insecure-requests", "block-all-mixed-content"]);
  const LOCAL_SCHEMES = /^(?:data|blob|mediastream|filesystem):$/i;
  const HOST_SOURCE = /^(?:([a-z][a-z0-9+.-]*):\/\/)?((?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::(\d{1,5}|\*))?(\/[^\s;,]*)?$/i;
  let cspBound = null; // the sources a `/*` policy lets the browser connect to, if it was fully measured
  const cspProblemsBefore = problems.length + unattributed.length;
  if (!has(root, "public/_headers")) {
    problems.push("public/_headers is missing — the browser's permitted destinations (CSP) are unknown");
  } else {
    const headers = readAt(root, "public/_headers");
    // EVERY policy line: a second, looser policy for another path is still a
    // policy the browser obeys on that path.
    const csps = [];
    let path = null;
    for (const line of headers.split("\n")) {
      if (/^\S/.test(line) && !line.startsWith("#")) path = line.trim();
      const m = /^\s+Content-Security-Policy:\s*(.+)$/.exec(line);
      if (m) csps.push({ path, policy: m[1] });
    }
    if (!csps.length) problems.push("public/_headers carries no Content-Security-Policy — every destination the browser may reach is unknown");
    for (const { path: cspPath, policy } of csps) {
      const directives = policy.split(";").map((d) => d.trim().split(/\s+/)).filter((d) => d[0]);
      const connect = directives.find(([n]) => n === "connect-src") || directives.find(([n]) => n === "default-src");
      if (!connect)
        problems.push("the CSP has neither connect-src nor default-src — the browser may send data anywhere, so its recipients cannot be derived");
      else if (cspPath === "/*") {
        cspBound = connect.slice(1);
        // SEC-36: the build adds exactly one more source, the Supabase project's
        // own origin (bin/deployed-csp.js); public/_headers names none, so say it.
        if (has(root, "bin/deployed-csp.js")) cspBound = [...cspBound, "+ the build's own Supabase project origin (stamped into dist/_headers by bin/deployed-csp.js)"];
      }
      for (const [name, ...sources] of directives) {
        if (CSP_NOT_SOURCES.has(name)) continue;
        if (name === "report-to") {
          problems.push(`the CSP's report-to sends violation reports to the endpoint group "${sources.join(" ")}", defined outside the policy — its recipient is unknown`);
          continue;
        }
        for (const s of sources) {
          if (/^'[^']*'$/.test(s)) continue; // 'self', 'none', a nonce or a hash: no host
          // A wildcard or a bare scheme lets the browser reach ANY host: the
          // derivation would read "no third party" off a policy that permits all.
          if (/^(\*|https?:|wss?:)$/i.test(s) || /^(?:[a-z][a-z0-9+.-]*:\/\/)?\*(?::(?:\d+|\*))?(?:\/\S*)?$/i.test(s)) {
            problems.push(`the CSP's ${name} allows ${s} — any host — so the browser's recipients cannot be derived from it`);
            continue;
          }
          if (LOCAL_SCHEMES.test(s)) continue; // data:, blob: — nothing leaves the browser
          if (/^[a-z][a-z0-9+.-]*:$/i.test(s)) {
            problems.push(`the CSP's ${name} allows the unknown scheme source ${s} — what it lets the browser reach cannot be parsed`);
            continue;
          }
          const p = HOST_SOURCE.exec(s);
          if (!p) { problems.push(`the CSP's ${name} source ${s} cannot be parsed — scheme, host, port, path — so what it permits is unknown`); continue; }
          if (p[1] && !/^(?:https?|wss?)$/i.test(p[1])) { problems.push(`the CSP's ${name} source ${s} names the unknown scheme ${p[1]}: — cannot parse what it permits`); continue; }
          const host = p[2];
          const id = attributeHost(host.replace(/^\*\./, "x."));
          if (id === "own" || id === "reserved") continue;
          if (id) note(id, `public/_headers CSP ${name} allows ${s}`);
          else unattributed.push(`${s} (public/_headers CSP ${name}, host ${host})`);
        }
      }
    }
  }
  const cspMeasured = cspBound && problems.length + unattributed.length === cspProblemsBefore;

  // 3b. The browser's own code: a host built at run time at a connect sink can
  //     reach only what the `/*` CSP's connect-src permits — the policy graded
  //     above — so it is bounded, and said so. Outside a sink (a link, a
  //     navigation) no CSP bounds it.
  const spaFiles = [
    ...walk(root, "src", [".js", ".jsx", ".mjs"]),
    ...walk(root, "web", [".js", ".mjs"]),
    ...walk(root, "public", [".js", ".mjs"], (r) => r.startsWith("public/legal")),
  ];
  for (const f of spaFiles) {
    for (const h of runtimeHostsIn(codeBody(readAt(root, f)))) {
      if (h.state.kind !== "runtime") continue;
      if (h.atSink && cspMeasured) bounded.push(`${f}:${h.line} builds its request host at run time (${h.state.why}) — bounded by the CSP: connect-src permits only ${cspBound.join(" ")}`);
      else runtime.push(`${f}:${h.line} — ${h.state.why}${h.atSink ? " (and the CSP that would bound it was not fully measured)" : " (not a connect sink, so no CSP bounds it)"}`);
    }
  }

  // 4. The site host and the sign-in provider.
  const cf = Object.entries(scripts).find(([, v]) => /wrangler pages deploy/.test(v));
  if (cf) note("cloudflare", `package.json "${cf[0]}" deploys the site with wrangler pages`);
  if (pkg && !cf) problems.push("no package.json script deploys the site (`wrangler pages deploy`) — the site host is unknown");
  for (const f of walk(root, "src", [".js", ".jsx"])) {
    const t = stripComments(readAt(root, f));
    const m = /signInWithOAuth[\s\S]{0,200}?["']google["']/.exec(t);
    if (m) note("google", `${f}:${lineOf(t, m.index)} signs in with the Google OAuth provider`);
  }
  for (const v of VENDORS) if (v.kind === "conditional") { const ev = v.evidence(root); if (ev) note(v.id, ev); }

  return { recipients, unattributed: [...new Set(unattributed)], runtime: [...new Set(runtime)], bounded: [...new Set(bounded)], ...deriveStorage(root), problems };
}

/** Cookies, browser storage, caches and service workers the shipped source sets. */
export function deriveStorage(root) {
  const storage = [];
  const unresolved = [];
  const add = (name, where, re) => { if (!storage.some((s) => s.name === name)) storage.push({ name, where, ...(re ? { re } : {}) }); };
  const files = [
    ...walk(root, "src", [".js", ".jsx", ".mjs"]),
    ...walk(root, "web", [".js", ".mjs", ".html"]),
    ...walk(root, "public", [".js", ".mjs", ".html"], (r) => r.startsWith("public/legal")),
    ...walk(root, "functions", [".js", ".mjs", ".ts"]),
    ...(has(root, "index.html") ? ["index.html"] : []),
  ];
  for (const f of files) {
    const text = stripComments(readAt(root, f));
    const take = (argText, index, what) => {
      const r = resolveArg(argText, text, index);
      for (const v of r.values) add(v, `${f}:${lineOf(text, index)}`);
      for (const u of r.unresolved) unresolved.push(`${f}:${lineOf(text, index)} ${what}(${u})`);
    };
    if (/\b(localStorage|sessionStorage)\b/.test(text)) {
      for (const m of text.matchAll(/\.setItem\(\s*([^,()]+?)\s*,/g)) take(m[1], m.index, "setItem");
      for (const m of text.matchAll(/\b(?:localStorage|sessionStorage)\s*\[\s*([^\]]+?)\s*\]\s*=(?!=)/g)) take(m[1], m.index, "storage[]=");
      for (const m of text.matchAll(/\b(?:localStorage|sessionStorage)\.(?!setItem\b|getItem\b|removeItem\b|clear\b|key\b|length\b)([A-Za-z_$][\w$]*)\s*=(?!=)/g)) add(m[1], `${f}:${lineOf(text, m.index)}`);
    }
    for (const m of text.matchAll(/set-cookie["']?\s*[:,]\s*(["'`])([^"'`]*?)=/gi)) {
      const lead = m[2];
      const ref = /^\$\{\s*([\w$]+)\s*\}$/.exec(lead);
      if (ref) take(ref[1], m.index, "set-cookie");
      else if (/^[\w.-]+$/.test(lead)) add(lead, `${f}:${lineOf(text, m.index)}`);
      else unresolved.push(`${f}:${lineOf(text, m.index)} set-cookie(${lead})`);
    }
    for (const m of text.matchAll(/document\.cookie\s*=(?!=)\s*(["'`])([^"'`=]*)=/g)) {
      const ref = /^\$\{\s*([\w$]+)\s*\}$/.exec(m[2]);
      if (ref) take(ref[1], m.index, "document.cookie");
      else add(m[2], `${f}:${lineOf(text, m.index)}`);
    }
    for (const m of text.matchAll(/\bcookieStore\.set\(\s*([^,)]+)/g)) {
      if (/^\{/.test(m[1].trim())) unresolved.push(`${f}:${lineOf(text, m.index)} cookieStore.set({…})`);
      else take(m[1], m.index, "cookieStore.set");
    }
    for (const m of text.matchAll(/\bcaches\.open\(\s*([^)]+?)\s*\)/g)) take(m[1], m.index, "caches.open");
    const sw = /serviceWorker\.register\(/.exec(text);
    if (sw) add("service worker", `${f}:${lineOf(text, sw.index)}`);
    if (/indexedDB\.open\(/.test(text)) {
      for (const m of text.matchAll(/indexedDB\.open\(\s*([^,)]+)/g)) take(m[1], m.index, "indexedDB.open");
    }
    // supabase-js keeps the session in localStorage under `sb-<project-ref>-auth-token`
    // unless told not to; with the PKCE flow it adds `…-code-verifier`.
    if (f.startsWith("src/") && /createClient\s*\(/.test(text) && /@supabase\/supabase-js/.test(text)) {
      // Matched as the session key itself: "auth-token" alone is satisfied by
      // the "…-auth-token-code-verifier" row, which is a different item.
      if (!/persistSession\s*:\s*false/.test(text) && !/storageKey\s*:/.test(text)) add("auth-token", `${f} (supabase-js session, key sb-<project-ref>-auth-token)`, /sb-\S*-auth-token(?!-code-verifier)/);
      else if (/storageKey\s*:/.test(text)) unresolved.push(`${f} supabase-js storageKey (custom key — read it and add it here)`);
      if (/flowType\s*:\s*["']pkce["']/.test(text)) add("code-verifier", `${f} (supabase-js PKCE, key sb-<project-ref>-auth-token-code-verifier)`);
    }
  }
  return { storage, unresolved: [...new Set(unresolved)] };
}

/* ── the run ───────────────────────────────────────────────────────────── */

export function runLegalCheck({ root = ROOT, print = console.log } = {}) {
  const read = (p) => readAt(root, p);
  let failures = 0;
  let unmeasured = 0;
  const results = [];

  function readSitePage(entry) {
    return entry.paths.map((p) => {
      if (!has(root, p)) throw new Error(`missing shipped page source: ${p}`);
      return read(p);
    }).join("\n");
  }

  /* `fail` is a document the code contradicts. `unknown` is a part of the
   * surface this run could not measure. A thrown exception is a FAIL with the
   * message, as it always was here — it is never a PASS. */
  function check(id, desc, fn) {
    const problems = [];
    const unknowns = [];
    const notes = [];
    try {
      fn((msg) => problems.push(msg), (msg) => unknowns.push(msg), (msg) => notes.push(msg));
    } catch (e) {
      problems.push(`threw: ${e.message}`);
    }
    if (problems.length) failures++;
    else if (unknowns.length) unmeasured++;
    results.push({ id, desc, ok: problems.length === 0 && unknowns.length === 0, failed: problems.length > 0, problems, unknowns, notes });
  }

  /* ── L0 — the surface, before any condition is graded ────────────────── */
  /*
   * Three states, the shape `check-folder-docs.sh:14-21` requires, because
   * "every document passed" and "every document I happened to list passed" are
   * different sentences:
   *
   *   healthy   the directory and DOCS name the same documents
   *   rotted    DOCS names a document that is not on disk        -> exit 1
   *   unmeasured  the directory holds a document DOCS does not grade, or the
   *             directory cannot be read at all                  -> exit 2
   *
   * The third is deliberately NOT exit 1. An ungraded document is not a document
   * that failed; it is one nobody looked at, and the fix for each is different
   * (§38). What it must never be is exit 0.
   */
  check("L0", "Every document in legal/ is one this gate grades", (fail, unknown, note) => {
    let listing = null;
    try {
      listing = readdirSync(join(root, LEGAL_DIR)).sort();
    } catch (e) {
      unknown(`cannot read ${LEGAL_DIR}/ (${e.message}) — the set of legal documents is unknown, so L4 and L6 graded whatever this list happened to name`);
    }
    if (listing) {
      const onDisk = listing.filter((f) => f.endsWith(".html"));
      if (onDisk.length === 0) unknown(`${LEGAL_DIR}/ holds no .html documents at all — the conditions below would grade nothing`);
      const graded = new Set(DOCS.map((d) => d.slice(`${LEGAL_DIR}/`.length)));
      for (const f of onDisk) {
        if (!graded.has(f)) unknown(`${LEGAL_DIR}/${f} is shipped but graded by nothing — add it to DOCS (L4's back-link and L6's counsel section are not checked for it)`);
      }
      /* Markdown: graded (MD_DOCS), or exempt because its first lines say it is a
       * draft or a dated record. Anything else is a document nobody grades. */
      const gradedMd = new Set(MD_DOCS.map((d) => d.slice(`${LEGAL_DIR}/`.length)));
      for (const f of listing.filter((x) => x.endsWith(".md") && !gradedMd.has(x))) {
        const head = readAt(root, `${LEGAL_DIR}/${f}`).split("\n").slice(0, MD_BANNER_LINES).join("\n");
        if (MD_BANNER.test(head) && MD_BANNER_DATE.test(head)) note(`${LEGAL_DIR}/${f}: exempt from L8/L9 — its first ${MD_BANNER_LINES} lines say it is a dated draft or record ("${textOf(head.split("\n").find((l) => MD_BANNER.test(l))).slice(0, 70)}")`);
        else unknown(`${LEGAL_DIR}/${f} is graded by nothing and its first ${MD_BANNER_LINES} lines carry no dated draft/history banner — add it to MD_DOCS, or banner it as a dated draft or record`);
      }
    }
    /* The other direction is rot, not an unmeasured surface: the list promises a
     * document the repository does not have. */
    for (const d of [...DOCS, ...MD_DOCS]) if (!has(root, d)) fail(`${DOCS.includes(d) ? "DOCS" : "MD_DOCS"} names ${d}, which is not in the repository`);
  });

  const plane = derivePlane(root);

  /* ── L1 ───────────────────────────────────────────────────────────────── */
  check("L1", "Privacy-policy claims trace to source (file:line); the data map inventories the Supabase plane", (fail) => {
    if (!has(root, "legal/_data-map.md")) return fail("legal/_data-map.md (the data map) is missing");
    const pp = read("legal/privacy-policy.html");
    const CITE = /^(base44|supabase|src|functions|web|public|bin|test|mcp)\//;
    const cited = new Set();
    for (const m of pp.matchAll(/<code>([^<]+)<\/code>/g)) {
      for (const tok of m[1].split(/[\s;,]+/)) {
        const t = tok.trim().replace(/:.*$/, ""); // strip :line or :symbol suffix (paths have no colon)
        if (CITE.test(t)) cited.add(t);
      }
    }
    if (cited.size === 0) fail("no source-file citations found in the privacy policy evidence map");
    for (const f of cited) if (!f.includes("*") && !has(root, f)) fail(`cited source file does not exist: ${f}`);
    if (!/Evidence map/i.test(pp)) fail("privacy policy has no 'Evidence map' section");
    // The plane the product runs on must be among the evidence, not only the plane it left.
    const current = stripHistory(pp).current;
    const currentCites = [...current.matchAll(/<code>([^<]+)<\/code>/g)].flatMap((m) => m[1].split(/[\s;,]+/));
    if (!currentCites.some((t) => /^supabase\//.test(t.trim())))
      fail("the evidence map cites no supabase/ source — the privacy policy's claims do not trace to the plane the product runs on");
    // The data map: every cited sessiontwin path it names exists, and it inventories supabase/.
    const dm = read("legal/_data-map.md");
    const dmCites = [...dm.matchAll(/`([^`\s]+)`/g)].map((m) => m[1].replace(/:.*$/, "")).filter((t) => CITE.test(t));
    if (!dmCites.some((t) => t.startsWith("supabase/")))
      fail("legal/_data-map.md cites no supabase/ source — it inventories a plane other than the one the product runs on");
    for (const t of new Set(dmCites)) {
      if (/[*<>…]/.test(t)) continue;
      if (!has(root, t)) fail(`legal/_data-map.md cites a source file that does not exist: ${t}`);
    }
  });

  /* ── L2 ───────────────────────────────────────────────────────────────── */
  check("L2", "The recipients the documents name are the recipients the code reaches", (fail, unknown, note) => {
    for (const p of plane.problems) unknown(`derivation: ${p}`);
    for (const h of plane.unattributed) unknown(`outbound host attributed to no vendor: ${h} — add it to VENDORS with its rule, or show it carries no data`);
    for (const h of plane.runtime) unknown(`a request host built at run time: ${h} — build it from a literal, or name its origin on ENV_ORIGINS with the proof of where it points`);
    for (const h of plane.bounded) note(h);
    const reached = new Set([...plane.recipients.keys()]);
    const required = [...reached].filter((id) => VENDOR_BY_ID.get(id)?.kind === "derived");
    if (required.length === 0) unknown("the derivation reached no recipient at all — L2 graded nothing");
    for (const doc of RECIPIENT_DOCS) {
      if (!has(root, doc)) { fail(`${doc} is missing`); continue; }
      const html = read(doc);
      const tables = [...html.matchAll(/<table\b[^>]*\bdata-recipients\b[^>]*>([\s\S]*?)<\/table>/gi)].map((t) => t[1]);
      if (!tables.length) { fail(`${doc}: no <table data-recipients> — the recipients this page names cannot be compared with the recipients the code reaches`); continue; }
      const current = new Set();
      for (const row of tables.join("\n").matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
        const [, attrs, body] = row;
        if (!/<td\b/i.test(body)) continue; // a header row
        const id = /\bdata-processor\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
        const label = textOf(body).slice(0, 60);
        if (!id) { fail(`${doc}: a recipients row carries no data-processor id ("${label}")`); continue; }
        const v = VENDOR_BY_ID.get(id);
        if (!v) { fail(`${doc}: data-processor="${id}" is not a vendor this gate knows — add it to VENDORS with the rule that derives it`); continue; }
        if (!v.re.test(textOf(body))) fail(`${doc}: the row marked data-processor="${id}" does not name it ("${label}")`);
        if (/\sdata-history\b/.test(attrs)) {
          if (!HISTORY_WORDS.test(textOf(body))) fail(`${doc}: the history row for "${id}" does not say it is history ("${label}")`);
          continue;
        }
        current.add(id);
        if (!reached.has(id)) fail(`${doc}: names ${id} as a current recipient, but no code this gate can see sends it anything — mark the row data-history, or show the code that reaches it`);
      }
      for (const id of required) {
        if (!current.has(id)) fail(`${doc}: omits ${id}, which the code reaches — ${plane.recipients.get(id)[0]}`);
      }
    }
    // A model provider the edge functions call: its training terms are addressed.
    const providers = required.filter((id) => VENDOR_BY_ID.get(id).modelProvider);
    if (providers.length && has(root, "legal/privacy-policy.html")) {
      const sentences = textOf(stripHistory(read("legal/privacy-policy.html")).current).split(/(?<=[.!?])\s+/);
      for (const id of providers) {
        const v = VENDOR_BY_ID.get(id);
        if (!sentences.some((s) => v.re.test(s) && /train/i.test(s)))
          fail(`legal/privacy-policy.html: the code calls ${id}, and no sentence naming it addresses whether it trains on the data sent (an answer or an open question for counsel)`);
      }
    }
    const terms = has(root, "legal/terms.html") ? read("legal/terms.html") : "";
    if (!/licen[cs]e/i.test(terms)) fail("terms do not state the licence the operator needs to run the service");
    for (const id of [...reached].sort()) note(`reached ${id}: ${plane.recipients.get(id).slice(0, 2).join("; ")}${plane.recipients.get(id).length > 2 ? ` (+${plane.recipients.get(id).length - 2} more)` : ""}`);
  });

  /* ── L3 ───────────────────────────────────────────────────────────────── */
  /*
   * The landing is resolved from bin/prepare.js (resolveLanding). A missing
   * claimed property is a FAIL unless BOTH accessibility statements declare it
   * as a gap — `data-gap="<page>:<claim>"` on an element in their current
   * (non-history) text. A statement that admits the gap is true; one that
   * hides it is the defect (legal audit 2026-11-13, L-15: the statement said
   * "each page has a skip link and a <main>" while the page at / had neither).
   */
  const landing = resolveLanding(root);
  const sitePages = landing.path ? [{ id: "landing", paths: [landing.path] }, ...SITE_PAGES] : SITE_PAGES;
  check("L3", "Accessibility statement matches the shipped pages (re-audit)", (fail, unknown, note) => {
    if (landing.problem) unknown(landing.problem);
    else note(`landing graded: ${landing.how}`);
    const gaps = new Map();
    for (const d of A11Y_DOCS) {
      const set = new Set();
      if (has(root, d)) {
        for (const m of stripHistory(read(d)).current.matchAll(/\sdata-gap\s*=\s*"([^"]*)"/g)) for (const g of m[1].split(/\s+/)) if (g) set.add(g);
      }
      gaps.set(d, set);
    }
    const CLAIMS = [
      { key: "lang", re: /<html lang=/, say: "missing <html lang> (claimed: language declared)" },
      { key: "main", re: /<main\b/, say: "missing <main> landmark (claimed)" },
      { key: "skip", re: /class="skip"|className="skip"/, say: "missing skip link (claimed)" },
      { key: "focus", re: /:focus-visible/, say: "missing visible focus style (claimed)" },
    ];
    for (const entry of sitePages) {
      if (!entry.paths.every((p) => has(root, p))) { fail(`${entry.id}: the shipped page source ${entry.paths.filter((p) => !has(root, p)).join(", ")} does not exist${entry.id === "landing" ? ` — ${landing.how}; prepare.js would refuse to build` : ""}`); continue; }
      const s = readSitePage(entry);
      for (const c of CLAIMS) {
        const tag = `${entry.id}:${c.key}`;
        const declaredIn = A11Y_DOCS.filter((d) => gaps.get(d).has(tag));
        if (c.re.test(s)) {
          if (declaredIn.length) note(`${tag} is declared as a gap in ${declaredIn.join(", ")}, but the page now has it — the statement under-claims; update it`);
          continue;
        }
        if (declaredIn.length === A11Y_DOCS.length) note(`${entry.id} (${entry.paths.join(", ")}): ${c.say.replace(" (claimed)", "")} — declared as a gap in ${declaredIn.join(", ")}`);
        else fail(`${entry.id} (${entry.paths.join(", ")}): ${c.say}${declaredIn.length ? ` — declared as a gap in ${declaredIn.join(", ")} but not in ${A11Y_DOCS.filter((d) => !declaredIn.includes(d)).join(", ")}` : ` — and no statement declares it (data-gap="${tag}") in ${A11Y_DOCS.join(", ")}`}`);
      }
    }
    const app = readSitePage(SITE_PAGES.find((e) => e.id === "app"));
    if (!/<textarea[^>]*aria-label=/.test(app)) fail("app: mission input not labelled (claimed)");
    if (!/aria-live=/.test(app)) fail("app: mission stream not a live region (claimed)");
  });

  /* ── L4 ───────────────────────────────────────────────────────────────── */
  check("L4", "Every legal document reachable from every page by keyboard", (fail, unknown) => {
    if (landing.problem) unknown(landing.problem);
    // Each site page links into /legal (the index), which links to every doc.
    for (const entry of sitePages) {
      if (!entry.paths.every((p) => has(root, p))) { fail(`${entry.id}: the shipped page source ${entry.paths.join(", ")} does not exist`); continue; }
      const s = readSitePage(entry);
      if (!/href="[^"]*legal\//.test(s)) fail(`${entry.id}: no link into /legal`);
    }
    const index = read("legal/index.html");
    const targets = ["privacy-policy.html", "terms.html", "cookies.html", "accessibility.html", "dpa.html", "security.html"];
    for (const t of targets) if (!index.includes(t)) fail(`legal/index.html: does not link to ${t}`);
    // Every legal doc links back to the legal index or home (no dead ends).
    for (const d of DOCS) {
      const s = read(d);
      if (!/href="\.\.?\/?"|href="\.\/index\.html"|href="\.\.\/"/.test(s) && !/index\.html/.test(s))
        fail(`${d}: no link back to legal index or home`);
    }
  });

  /* ── L5 ───────────────────────────────────────────────────────────────── */
  check("L5", "Every cookie, storage key, cache and service worker the shipped source sets is in the cookie notice", (fail, unknown, note) => {
    for (const u of plane.unresolved) unknown(`a storage write whose name this gate cannot resolve: ${u}`);
    if (plane.storage.length === 0) unknown("the source derivation found nothing the site stores — L5 graded nothing");
    const notice = textOf(stripHistory(read("legal/cookies.html")).current);
    for (const item of plane.storage) {
      const present = item.re ? item.re.test(notice) : item.name === "service worker" ? /service worker/i.test(notice) : notice.includes(item.name);
      if (!present) fail(`cookie notice omits "${item.name}", set at ${item.where}`);
    }
    note(`derived from source: ${plane.storage.map((s) => s.name).join(", ")}`);
    /* What the live site adds on its own. Cloudflare can inject its Real User
     * Monitoring beacon and adds NEL / Report-To headers at the edge; no file in
     * this repository sets either, so the gate cannot see whether they are on.
     * Decided 2026-10-04: while the code deploys to Cloudflare, each may stay a
     * note ONLY if the cookie notice itself names it (current text, not
     * history) — then the page has made no claim the gate failed to check, it
     * has disclosed the possibility. A notice silent on either is NOT_MEASURED:
     * the reader is told nothing, and this gate cannot tell them either. */
    if (plane.recipients.has("cloudflare")) {
      for (const a of LIVE_ADDITIONS) {
        if (a.re.test(notice) && /Cloudflare/.test(notice)) note(`${a.what}: the live site may add it; the notice names it, and this gate cannot see whether it is on`);
        else unknown(`the code deploys to Cloudflare, which can add ${a.what} on its own, and legal/cookies.html does not name it — this gate cannot see the live site, so the reader is told nothing either way`);
      }
    }
  });

  /* ── L6 ───────────────────────────────────────────────────────────────── */
  /*
   * Until 2026-11-13 this passed on a heading alone — or on the phrase "open
   * question for counsel" anywhere in the prose, with no section at all (legal
   * audit L-14). A section is now an element marked class="counsel", or a
   * heading that says "open questions", and it must LIST at least one
   * question: an <li> with words in it beyond a bracketed placeholder.
   */
  check("L6", "Each document has an open-questions-for-counsel section that lists at least one question", (fail) => {
    const OPEN_Q = /open questions?|שאלות פתוחות/i;
    for (const d of DOCS) {
      if (d.endsWith("index.html")) continue; // the index is a directory, not a policy
      const s = stripHistory(read(d)).current;
      let sections = stripMarked(s, /<([a-zA-Z][\w-]*)\b[^>]*\sclass="[^"]*\bcounsel\b[^"]*"[^>]*>/g).history;
      if (!sections.length) {
        for (const h of s.matchAll(/<h([23])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
          if (!OPEN_Q.test(textOf(h[2]))) continue;
          const rest = s.slice(h.index + h[0].length);
          const end = rest.search(/<h2\b|<\/main>/i);
          sections.push(end < 0 ? rest : rest.slice(0, end));
        }
      }
      if (!sections.length) { fail(`${d}: no clearly-marked open-questions section (class="counsel", or a heading saying "open questions")`); continue; }
      const questions = sections
        .flatMap((b) => [...b.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => textOf(m[1]).replace(PLACEHOLDER, " ").trim()))
        .filter((t) => t.replace(/[^\p{L}\p{N}]+/gu, "").length >= 8);
      if (!questions.length) fail(`${d}: the open-questions section lists no question — a heading with an empty list is not a list of open questions`);
    }
  });

  /* ── L7 ───────────────────────────────────────────────────────────────── */
  check("L7", "Each document still carries its draft-for-counsel banner", (fail) => {
    for (const d of DOCS) {
      const s = read(d);
      const banner = /<(\w+)\b[^>]*\bclass="[^"]*\bdraft\b[^"]*"[^>]*>([\s\S]*?)<\/\1>/i.exec(s);
      if (!banner) { fail(`${d}: no class="draft" banner — these documents are counsel-review drafts and must say so`); continue; }
      if (!/draft|lawyer|counsel|legal review|טיוטה|משפטית/i.test(textOf(banner[2])))
        fail(`${d}: the class="draft" banner no longer says the document is a draft for legal review`);
    }
  });

  /* ── L8 ───────────────────────────────────────────────────────────────── */
  check("L8", "A vendor the code does not reach appears only as history — Base44 first", (fail) => {
    const reached = new Set(plane.recipients.keys());
    const forbidden = VENDORS.filter((v) => !reached.has(v.id));
    // The data map too: it is the evidence base the policies cite, so a live
    // Base44 claim there is the same defect. Markdown marks history with the
    // same raw-HTML element (`<p data-history>…</p>`) — one mechanism, not two.
    for (const d of [...DOCS, ...MD_DOCS]) {
      if (!has(root, d)) continue;
      const { current, history } = stripHistory(read(d));
      for (const h of history) {
        const t = textOf(h);
        if (!HISTORY_WORDS.test(t)) fail(`${d}: a data-history element does not say it is history ("${t.slice(0, 80)}")`);
        const now = PRESENT_DEPENDENCY.exec(t);
        if (now) fail(`${d}: a data-history element states a current dependency ("${now[0]}") — history may not say the vendor is in use now: "…${t.slice(Math.max(0, now.index - 50), now.index + 50).trim()}…"`);
      }
      const text = textOf(current);
      for (const v of forbidden) {
        // Case-insensitive here: "openai" or "BASE44" in prose is the same claim.
        const re = new RegExp(v.re.source, "gi");
        const hits = [...text.matchAll(re)];
        if (!hits.length) continue;
        const shown = hits.slice(0, 3).map((m) => `"…${text.slice(Math.max(0, m.index - 50), m.index + 50).trim()}…"`);
        fail(`${d}: names ${v.id} ${hits.length}× outside data-history, and the code reaches no ${v.id}: ${shown.join(" | ")}${hits.length > 3 ? ` (+${hits.length - 3} more)` : ""}`);
      }
    }
  });

  /* ── L9 ───────────────────────────────────────────────────────────────── */
  /*
   * A location claim is graded against a fact the gate can READ, or it is
   * NOT_MEASURED. Before 2026-10-04 this was a note ("UNVERIFIED by this
   * gate") and the run exited 0 whatever the page said — "Supabase: United
   * States" would have passed.
   *
   * A claim is (a) the Location/Region cell of a `<table data-recipients>` row,
   * or (b) a sentence naming a place AND a storage verb (hosted, stored,
   * located, region…). Bracketed placeholders (`[FOUNDER: …]`) are removed
   * first: a placeholder makes no claim. Questions are not claims. Detection is
   * a vocabulary, and named as one: a place this list does not know is a claim
   * this condition does not see.
   */
  check("L9", "Every location claim matches a fact the gate can read", (fail, unknown, note) => {
    const facts = locationFacts(root);
    const docs = [...DOCS, ...MD_DOCS].filter((d) => has(root, d));
    let claims = 0;
    const grade = (d, id, text) => {
      claims++;
      const f = facts.get(id);
      const shown = short(text.trim());
      if (!f) return unknown(`${d}: says ${id} is in "${shown}" — the gate has no measured fact for ${id}'s location, so the claim is unchecked`);
      if (f.missing) return unknown(`${d}: says ${id} is in "${shown}" — no measured region to grade it against (${f.missing})`);
      const places = [...text.matchAll(PLACE_G)].map((m) => m[0].replace(/^[`"']|[`"']$/g, ""));
      const wrong = places.filter((p) => !(f.places.test(p) || (f.eu && EU_WIDE.test(p))));
      if (wrong.length) fail(`${d}: says ${id} is in "${shown}", but ${f.source} reads ${f.code} (${wrong.join(", ")} is not there)`);
    };
    for (const d of docs) {
      let html = stripHistory(read(d)).current.replace(PLACEHOLDER, " ");
      // (a) recipient tables: the Location column, per data-processor row.
      for (const t of html.matchAll(/<table\b[^>]*\bdata-recipients\b[^>]*>([\s\S]*?)<\/table>/gi)) {
        const heads = [...t[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((h) => textOf(h[1]));
        const col = heads.findIndex((h) => /\b(location|region)\b|^where/i.test(h));
        if (col < 0) continue;
        for (const row of t[1].matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
          const id = /\bdata-processor\s*=\s*"([^"]*)"/.exec(row[1])?.[1];
          if (!id) continue;
          const cell = [...row[2].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => textOf(c[1]))[col];
          if (cell && PLACE.test(cell)) grade(d, id, cell);
        }
      }
      // (b) prose, outside the recipient tables and outside the section L6
      //     requires for open questions to counsel: a question put to counsel
      //     ("the Supabase project region, and the mechanism (EU-US Data
      //     Privacy Framework…)") does not tell the reader where data is. The
      //     residual, named: a statement written INTO that section is not graded.
      html = html.replace(/<table\b[^>]*\bdata-recipients\b[^>]*>[\s\S]*?<\/table>/gi, " ");
      html = stripMarked(html, /<([a-zA-Z][\w-]*)\b[^>]*\sclass="[^"]*\bcounsel\b[^"]*"[^>]*>/g).current;
      for (const s of segments(html)) {
        if (!PLACE.test(s) || !LOCATION_VERB.test(s) || /\?\s*$/.test(s)) continue;
        const named = VENDORS.filter((v) => v.re.test(s)).map((v) => v.id);
        const withFacts = named.filter((id) => facts.has(id));
        if (withFacts.length) for (const id of withFacts) grade(d, id, s);
        else { claims++; unknown(`${d}: a location claim names ${named.length ? named.join(", ") : "no recipient"} the gate has a fact for — "${short(s.trim())}"`); }
      }
    }
    /* (c) 2026-11-13 (legal audit L-14, L-23): a recipient whose location this
     *     gate HAS a measured fact for may not be described as unknown. The
     *     policy said "[FOUNDER: Supabase project region — not recorded in this
     *     repository]" for five weeks after legal-facts.json recorded it: an
     *     under-disclosure, and (a)/(b) could not see it because a placeholder
     *     makes no claim. So this pass reads the text WITH placeholders and WITH
     *     the counsel section — "not recorded" inside brackets is still the page
     *     telling the reader it does not know. A Location cell is graded per row;
     *     in prose, a region word and an unknown word within 80 characters of
     *     each other in a sentence that names the recipient. */
    for (const d of docs) {
      const raw = stripHistory(read(d)).current;
      for (const t of raw.matchAll(/<table\b[^>]*\bdata-recipients\b[^>]*>([\s\S]*?)<\/table>/gi)) {
        const heads = [...t[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((h) => textOf(h[1]));
        const col = heads.findIndex((h) => /\b(location|region)\b|^where/i.test(h));
        if (col < 0) continue;
        for (const row of t[1].matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
          const id = /\bdata-processor\s*=\s*"([^"]*)"/.exec(row[1])?.[1];
          const f = id && facts.get(id);
          if (!f || f.missing) continue;
          const cell = [...row[2].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => textOf(c[1]))[col];
          const u = cell && UNKNOWN_WORD.exec(cell);
          if (u) fail(`${d}: says ${id}'s location is unknown ("${short(cell)}") — but ${f.source} reads ${f.code}; publish it`);
        }
      }
      const prose = raw.replace(/<table\b[^>]*\bdata-recipients\b[^>]*>[\s\S]*?<\/table>/gi, " ");
      for (const seg of segments(prose)) {
        const u = regionUnknown(seg);
        if (!u) continue;
        for (const v of VENDORS) {
          const f = facts.get(v.id);
          if (!f || f.missing || !v.re.test(seg)) continue;
          fail(`${d}: says ${v.id}'s location is unknown ("${short(seg)}") — but ${f.source} reads ${f.code}; publish it`);
        }
      }
    }
    for (const [id, f] of facts) note(f.missing ? `${id}: no fact (${f.missing})` : `${id}: ${f.code}, per ${f.source}`);
    note(`${claims} location claim(s) found`);
  });

  /* ── L10 ──────────────────────────────────────────────────────────────── */
  /*
   * 2026-11-13 (legal audit L-14): a copy of terms.html with its disclaimer and
   * liability sections deleted, "WITH ALL WARRANTIES" written in, and governing
   * law set to "Mars" exited 0 — the gate could not see contract substance.
   * Each clause below must be present as a heading (h2/h3, outside the counsel
   * section and history) whose section says what the clause is for. A
   * [COUNSEL: …] placeholder inside an otherwise-present clause is an honest
   * draft and passes; a missing clause fails. The residual, named: this checks
   * that a clause EXISTS and points the right way, not that its wording is
   * enforceable — that is counsel's, and the open-questions list says so.
   */
  check("L10", "The contract documents carry their required clauses", (fail, unknown, note) => {
    for (const [d, clauses] of Object.entries(REQUIRED_CLAUSES)) {
      if (!has(root, d)) { fail(`${d} is missing`); continue; }
      const html = stripMarked(stripHistory(read(d)).current, /<([a-zA-Z][\w-]*)\b[^>]*\sclass="[^"]*\bcounsel\b[^"]*"[^>]*>/g).current;
      const heads = [...html.matchAll(/<h([23])\b[^>]*>([\s\S]*?)<\/h\1>/gi)];
      const sections = heads.map((h, i) => {
        const level = Number(h[1]);
        const after = heads.slice(i + 1).find((n) => Number(n[1]) <= level);
        return { heading: textOf(h[2]), body: textOf(html.slice(h.index + h[0].length, after ? after.index : html.length)) };
      });
      for (const c of clauses) {
        const found = sections.filter((x) => c.heading.test(x.heading));
        const good = found.filter((x) => c.body.test(x.body) && (!c.also || c.also.test(x.body)));
        if (!good.length) {
          fail(`${d}: no section for ${c.what}${found.length ? ` — "${found[0].heading}" does not say what the clause is for` : ""}`);
          continue;
        }
        for (const x of good) {
          const bad = c.never && c.never.exec(x.body);
          if (bad) fail(`${d}: the section for ${c.what} says the opposite ("${bad[0]}") — "${short(x.heading)}"`);
        }
        note(`${d}: ${c.what} — "${short(good[0].heading)}"`);
      }
    }
  });

  /* ── L11 ──────────────────────────────────────────────────────────────── */
  /*
   * 2026-11-13 (legal audit L-08): the privacy policy said "each company's data
   * is separated by database access rules". It is not. Every edge function uses
   * the service-role key, which bypasses row level security; the database's
   * policies refuse browser roles everything and refuse a function nothing.
   * Tenancy is the functions' own workspace_id filter (SECURITY.md, "The
   * surface, named"). A document that credits the database with separating
   * companies misrepresents a safeguard.
   *
   * Whether the claim is false is DERIVED, not assumed: the gate looks for the
   * service-role key in supabase/functions. Found → the claim fails. Not found
   * → the gate cannot say the database does the separating either, so a claim
   * is NOT_MEASURED. The matcher is sentence-level and proven against
   * restatements (rule 9: wrapped, emphasised, "row-level security keeps … apart",
   * "isolated by RLS", "the database itself prevents…"); a sentence that says
   * the database does NOT do it ("not by the database's access rules", "bypasses
   * row-level security") is the true one and passes. The residual, named: a
   * claim in a language other than English, or worded outside these
   * vocabularies, is not seen.
   */
  check("L11", "No document credits the database with separating companies while the functions bypass it", (fail, unknown, note) => {
    const bypass = serviceRoleUse(root);
    note(bypass ? `the functions bypass row level security: service-role key at ${bypass}` : "no service-role key found in supabase/functions");
    for (const d of [...DOCS, ...MD_DOCS]) {
      if (!has(root, d)) continue;
      for (const seg of segments(stripHistory(read(d)).current)) {
        if (!tenancyClaim(seg)) continue;
        if (bypass) fail(`${d}: attributes the separation between companies to the database ("${short(seg)}") — but the functions read and write with the service-role key (${bypass}), which bypasses row level security; tenancy is the functions' workspace_id filter`);
        else unknown(`${d}: attributes the separation between companies to the database ("${short(seg)}") — the gate found no service-role key, and cannot verify the database enforces it either`);
      }
    }
  });

  /* ── L12 ──────────────────────────────────────────────────────────────── */
  /* Legal audit 2026-11-13, L-10: a table that holds personal data and has no
   * row in the data map is processing the documents do not describe. */
  check("L12", "Every personal-data table in supabase/migrations is named in the data map", (fail, unknown, note) => {
    const { tables, personal, problems } = derivePersonalTables(root);
    for (const p of problems) unknown(`derivation: ${p}`);
    if (tables.size === 0) return unknown(`no \`create table\` was read from ${MIGRATIONS_DIR}/ — L12 graded nothing`);
    for (const [list, entries] of [["PERSONAL_TABLES", PERSONAL_TABLES], ["NOT_PERSONAL_TABLES", NOT_PERSONAL_TABLES]]) {
      for (const name of Object.keys(entries)) {
        if (!tables.has(name)) fail(`${list} names ${name}, which no migration in ${MIGRATIONS_DIR}/ creates — the list is about another schema`);
      }
    }
    for (const name of Object.keys(PERSONAL_TABLES)) {
      if (NOT_PERSONAL_TABLES[name]) fail(`${name} is in both PERSONAL_TABLES and NOT_PERSONAL_TABLES`);
    }
    if (personal.length === 0) return unknown(`${tables.size} tables read and none judged personal — the heuristic is blind, not the schema clean`);
    if (!has(root, DATA_MAP)) return fail(`${DATA_MAP} is missing`);
    const named = dataMapTables(read(DATA_MAP));
    for (const t of personal) {
      if (!named.has(t.name)) fail(`${DATA_MAP} omits \`${t.name}\` (${t.file}), which holds personal data: ${t.why} — add its row (mark it "not yet live" where its migration is not applied)`);
    }
    note(`${personal.length} of ${tables.size} tables hold personal data; ${Object.keys(NOT_PERSONAL_TABLES).length} flagged table(s) argued not personal: ${Object.keys(NOT_PERSONAL_TABLES).join(", ")}`);
  });

  /* ── report ───────────────────────────────────────────────────────────── */
  print("\nlegal-check — the surface (L0) and exit conditions L1–L12\n" + "=".repeat(40));
  for (const r of results) {
    const label = r.failed ? "FAIL" : r.unknowns.length ? "NOT_MEASURED" : "PASS";
    print(`\n[${label}] ${r.id} — ${r.desc}`);
    for (const p of r.problems) print(`   ✗ ${p}`);
    for (const p of r.unknowns) print(`   ? ${p}`);
    for (const p of r.notes) print(`   · ${p}`);
  }
  print("\n" + "=".repeat(40));
  if (failures > 0) {
    print(`${failures} CONDITION(S) FAILED${unmeasured ? `, ${unmeasured} NOT MEASURED` : ""}`);
  } else if (unmeasured > 0) {
    /* Never one number for two states. A surface this gate could not measure has
     * not passed these conditions and has not failed them — and the one thing it
     * must not be able to do is ride out of here inside the sentence "ALL
     * CONDITIONS PASS", which is what it did before 2026-09-18. */
    print("NO CONDITION FAILED, but the conditions marked NOT_MEASURED above graded");
    print("an incomplete surface. This run did not check that part, and that is not");
    print("the same as its being fine. Exit 2.");
  } else {
    print("ALL CONDITIONS PASS");
  }
  print("Reminder: every document is a DRAFT for legal review, not final.\n");
  const code = failures > 0 ? 1 : unmeasured > 0 ? 2 : 0;
  return { code, failures, unmeasured, results, plane };
}

/* Run when executed, not when imported. Compared by REAL path: a symlinked or
 * differently-spelled argv[1] that failed a URL comparison would skip the run
 * and exit 0 having graded nothing — a gate that ceased to exist, not one that
 * failed. */
const invoked = (() => {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (invoked) process.exit(runLegalCheck().code);
