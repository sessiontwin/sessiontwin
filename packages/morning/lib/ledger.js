/**
 * Map stwin ledger events → SessionTwin Step rows for Mission Control.
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * PER-PREDICATE EVIDENCE, CARRIED THROUGH — NEVER MANUFACTURED, NEVER RAW.
 *
 * 2026-08-31 · `verdictEvent()` (`stwin/src/verify.js:947`) puts the
 * per-predicate evidence on `results`, one entry per predicate in the shape
 * `runPredicate` actually returns (`stwin/src/verify.js:1290` on down):
 * `{id, status, judged, detail, output?}`. Until today this mapper dropped
 * `results` on the floor, so every genuine PASS reached the cloud citing
 * nothing — and `_shared/verdict-write.ts`'s `evidenceFromVerdictStep` (which
 * reads exactly `p.results[].{id,status,judged,detail,exit_code}`) had
 * nothing to read, so a PASS that cited nothing was recorded INCONCLUSIVE by
 * design (correctly — see that file's header), and after migration
 * `20260901093000` a PASS with an empty evidence array is refused outright by
 * `verdicts_a_measured_verdict_cites_evidence`.
 *
 * WHAT CROSSES THE WIRE AND WHAT DOES NOT:
 *   - `id`, `status`, `judged` — small, structural, exactly what the cloud's
 *     migration comment names as the shape. Carried verbatim, capped only
 *     against pathological input.
 *   - `detail` — a short prose line. Usually a template string
 *     (`pred.run`, "N matches (max M)", "unchanged: …"), but on a FAIL it can
 *     include `failureLine(out)`, which is a line of the command's own
 *     stdout/stderr and could in principle contain repository content. It is
 *     capped hard (`DETAIL_CAP`, tighter than the cloud's own 1000-char
 *     column cap) as a second, independent bound rather than trusting the far
 *     side alone.
 *   - `output` — DELIBERATELY DROPPED. This is the last 3-12 lines of a
 *     command's raw stdout/stderr (`stwin/src/verify.js:1290` on down) — the
 *     one field in this shape that looks like a diff or a source excerpt
 *     rather than a verdict about one. The migration's own shape comment
 *     names only `{id, status, judged, detail}`; `evidenceFromVerdictStep`
 *     does not read `output` either. Derived data (a verdict) goes up; command
 *     output that can carry file content does not.
 *   - `exit_code` — not produced by `verify()`'s `results` entries at all
 *     (it lives on the separate, ledger-internal `evidence` array in
 *     `verify.js`, not on `results`), so nothing is invented for it here.
 *
 * BOUNDED, NOT JUST TRUNCATED PER-FIELD. A contract can in principle name many
 * predicates; `RESULTS_CAP` bounds the array itself so a large contract's
 * evidence cannot become an unbounded upload no matter how many predicates it
 * declares. Entries beyond the cap are dropped, not summarised — a summary
 * would be exactly the "manufactured citation" migration `20260901093000`
 * refuses by name.
 *
 * NO RESULTS IN ⇒ NO `results` KEY OUT. A verdict that carries no results
 * (an independence refusal with zero measurements, an older ledger written
 * before this field existed, a caller that never populated it) must not gain
 * one manufactured for it — that is exactly the fabricated-evidence shape
 * this whole change exists to avoid on the other end.
 */
const RESULTS_CAP = 500;
const DETAIL_CAP = 500;
const ID_CAP = 300;
const JUDGED_CAP = 120;

function capText(v, max) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * @param {*} results — `data.results` off a VerificationVerdict event, if any
 * @returns {object[]|undefined} bounded, privacy-trimmed evidence entries, or
 *   `undefined` when there is nothing real to carry (never `[]` manufactured
 *   from nothing, and never omitted when real entries exist).
 */
export function evidenceResults(results) {
  if (!Array.isArray(results) || !results.length) return undefined;
  const out = [];
  for (const raw of results) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const id = capText(raw.id, ID_CAP);
    const status = capText(raw.status, 40);
    const judged = capText(raw.judged, JUDGED_CAP);
    const detail = capText(raw.detail, DETAIL_CAP);
    // Mirrors the cloud's own rule: an entry naming neither an id nor a
    // status cites nothing, so it is not carried at all.
    if (!id && !status) continue;
    const entry = {};
    if (id) entry.id = id;
    if (status) entry.status = status;
    if (judged) entry.judged = judged;
    if (detail) entry.detail = detail;
    out.push(entry);
    if (out.length >= RESULTS_CAP) break;
  }
  return out.length ? out : undefined;
}

/**
 * @param {string} repo
 * @returns {object[]}
 */
export function readLocalEvents(repo) {
  const path = join(repo, ".stwin", "events.jsonl");
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const out = [];
  for (const line of lines) {
    try { out.push(JSON.parse(line)); } catch { /* skip corrupt */ }
  }
  return out;
}

/**
 * WHAT A STEP TITLE MAY SAY — THE WORK, NOT THE MECHANISM.
 *
 * Measured 2026-09-17 against the real proof-run ledger
 * (`docs/proof-run-2026-09-04/ledger.jsonl`): every effect step the founder
 * saw read "Proposed: effect" / "Resolved: effect", because the titles below
 * were built from `data.tool || data.name`, two fields that `EffectProposed`
 * and `EffectResolved` have never carried. What they DO carry
 * (`stwin/src/effects.js`, `state.js`): a `kind` from the closed effect
 * vocabulary and a `target` — `{path}` for a file effect, `{command}` for
 * test.run / build.run / shell.run / vcs.commit. The file name and the command
 * were in the event the whole time; the title just never read them.
 *
 * WHAT CROSSES THE WIRE. A title is metadata about an effect the ledger
 * already ships in full (`pushCloudDelta` → `cloudSteps`, payload included).
 * Nothing new is uploaded: no transcript, no prompt, no model prose
 * (`cloud.js`'s posture is unchanged). Two bounds are still applied to the
 * command text, because a title is what gets READ:
 *   · credential shapes are redacted (`redactSecrets`) — a `Bearer …` header,
 *     a `stwin_…` / `stsa_…` CLI token, an `sk-…` API key. Redacted, never
 *     dropped, so the founder still sees WHICH command carried a secret.
 *   · `COMMAND_TITLE_CAP` characters, whitespace collapsed. A `git commit -m`
 *     with a heredoc is one command; its message is not the title.
 * The `detail` of an effect step used to be `JSON.stringify(data)` — the whole
 * payload, 2000 characters of it. It is now the runtime's own two words about
 * the effect (reversibility, adapter note), which are template strings.
 *
 * `EffectResolved` carries `{id, outcome, evidence, via}` and NOT the kind or
 * target — those live on the `EffectProposed` with the same `id`. So
 * `eventsToSteps` indexes proposals by id over the WHOLE slice it is handed
 * and passes that index in as context; a resolution whose proposal is in the
 * same ledger is titled by the work it resolved. A resolution seen alone
 * (`pushCloudDelta` maps one event at a time) falls back to the runtime's
 * `outcome` and `evidence` — "COMMITTED: bin/check-secrets.js exists" — which
 * still names the work, and is never the bare word "effect".
 *
 * Nothing here is a count that could read as zero when unmeasured:
 * `ParticipantLaunchResult` carries tokens and model ONLY when the launch
 * reported them (§38 — an unmeasured spend displayed as 0 is a free mission).
 */
const COMMAND_TITLE_CAP = 120;
const DETAIL_TEXT_CAP = 500;

/**
 * THE ONE TABLE OF KEY PREFIXES (debt S3). Each row is one family of key
 * prefixes: `detect` holds the regex fragments `session-learnings.js` builds
 * its `KNOWN_KEY_PREFIX_RE` from (the transcript-prose detector), `mask` is the
 * substitution `redactSecrets` applies, and `samples` are real-shaped keys that
 * `test/a-key-the-detector-knows-is-a-key-the-masker-masks.test.js` runs
 * through both. There used to be two vocabularies: the detector knew Stripe,
 * Supabase and Google keys and the masker did not, so a key the prose path
 * refused could still ride a step title or a Needs You question off the Mac.
 * Add a prefix HERE, never to either consumer, and both learn it at once.
 *
 * A row's `mask` may be wider than its `detect` (the `sk-` row masks every
 * `sk-` key, but the detector only refuses prose on the four named forms,
 * because a bare `sk-` is too common in prose to refuse on). It may never be
 * narrower: the test checks every detected prefix is masked.
 */
export const SECRET_PREFIXES = Object.freeze([
  {
    name: "sk- API keys (Anthropic, OpenAI, dash-form live/test)",
    detect: ["sk-ant-", "sk-live-", "sk-test-", "sk-proj-"],
    mask: [/\bsk-[A-Za-z0-9_-]{8,}/g, "sk-[redacted]"],
    samples: ["sk-ant-api03-AbCdEf0123456789", "sk-proj-AbCdEf0123456789"],
  },
  {
    name: "Stripe secret keys",
    detect: ["sk_live_", "sk_test_"],
    mask: [/\b(sk_(?:live|test)_)[A-Za-z0-9]{8,}/g, "$1[redacted]"],
    samples: ["sk_live_AbCdEf0123456789GhIj", "sk_test_AbCdEf0123456789GhIj"],
  },
  {
    name: "GitHub classic, OAuth and app tokens",
    detect: ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"],
    mask: [/\b(gh[pousr]_)[A-Za-z0-9]{20,}/g, "$1[redacted]"],
    samples: ["ghp_0123456789abcdefABCDEF0123456789abcd", "ghs_0123456789abcdefABCDEF01"],
  },
  {
    name: "GitHub fine-grained tokens",
    detect: ["github_pat_"],
    mask: [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "github_pat_[redacted]"],
    samples: ["github_pat_11ABCDEFG0123456789_abcdefghijklmnop"],
  },
  {
    name: "Supabase secret and publishable keys",
    detect: ["sb_secret_", "sb_publishable_"],
    mask: [/\b(sb_(?:secret|publishable)_)[A-Za-z0-9_-]{8,}/g, "$1[redacted]"],
    samples: ["sb_secret_AbCdEf0123456789GhIj", "sb_publishable_AbCdEf0123456789GhIj"],
  },
  {
    name: "AWS access key ids",
    detect: ["AKIA[0-9A-Z]{12,}"],
    mask: [/\bAKIA[0-9A-Z]{12,}/g, "AKIA[redacted]"],
    samples: ["AKIAABCDEFGHIJKLMNOP"],
  },
  {
    name: "Slack tokens",
    detect: ["xox[baprs]-"],
    mask: [/\b(xox[abposr])-[A-Za-z0-9-]{10,}/g, "$1-[redacted]"],
    samples: ["xoxb-123456789012-abcdefghijkl", "xoxp-123456789012-abcdefghijkl"],
  },
  {
    name: "Google API keys",
    detect: ["AIza[0-9A-Za-z_-]{20,}"],
    mask: [/\bAIza[0-9A-Za-z_-]{20,}/g, "AIza[redacted]"],
    samples: ["AIzaSyAbCdEf0123456789GhIjKlMnOpQr"],
  },
]);

/**
 * Credential shapes that are not a key prefix. They are masked on every step
 * but live outside the prefix table: the prose detector has its own branches
 * for URL userinfo and bearer/JWT (`URL_CREDENTIALS_RE`, `BEARER_OR_JWT_RE`),
 * and the stwin CLI tokens are this product's own and arrive in command lines.
 */
/**
 * A NAME THAT SAYS ITS VALUE IS A CREDENTIAL — the evidence when the value has
 * no shape of its own (audit v2, roadmap item 8). The name must END in one of
 * these words, in any case and any spelling of the separators: `PGPASSWORD`,
 * `db_password`, `aws_secret_access_key`, `apiKey`, `x-api-key`,
 * `Proxy-Authorization`. Ending is the point: `input_tokens`, `token_ttl_ms`,
 * `aws_access_key_id` and `head_hmac` (the keyed ledger head the plane must
 * read) name a count, a setting, an identifier and a public MAC — not secrets.
 * A bare `key` is a map key, so `…key` needs a word in front that makes it one.
 *
 * Two short words count only as a whole word — at the start or after a
 * separator — never inside another (verifier attack A6): `pat`, a personal
 * access token (`GITHUB_PAT`, not `compat`), and `pass` (`DB_PASS`,
 * `smtp_pass`, `{ pass: … }` — not `bypass`; third verifier round). `pwd`
 * counts at the end of any name (`{ pwd: … }`, `DB_PWD`, `DBPWD`): the env
 * matcher in lib/stwin.js withheld `DBPWD` while this masker let it cross.
 * `AccountKey` is an Azure storage key. A camelCase name is read at its
 * capitals too (`namesASecret`), so `gitlabPat` is `gitlab_Pat`.
 *
 * Fourth verifier round. "Ends in" means: ends in the word, then any number
 * of QUALIFIERS — an index, an environment, an age, `value` — because
 * `DB_PASS_PROD`, `GIT_PASS_2`, `DB_PASSWORD_PROD` and `secretValue` crossed
 * the close whole. A qualifier is a closed list, not "any word", so
 * `token_ttl_ms`, `input_tokens` and `aws_access_key_id` still name no
 * secret. And `sshpass` is a word of its own: `SSHPASS=<secret> sshpass -e`
 * is how sshpass is handed a password, and `pass` after a letter is not the
 * word `pass`.
 */
const SECRET_NAME_WORD = String.raw`(?:secret|password|passwd|passphrase|token|credentials?|authorization|auth|cookie|(?:api|access|secret|private|signing|encryption|master|client|role|license|session|deploy|ssh|hmac|account)[_.-]?key|pwd|sshpass|(?:(?<![a-z0-9])|(?<=[_.-]))(?:pat|pass))`;
// `\d+(?!\d)` takes a run of digits whole: a run split many ways would
// backtrack exponentially on a long one that fails to match.
const SECRET_NAME_QUALIFIER = String.raw`(?:[_.-]?(?:\d+(?!\d)|prod(?:uction)?|dev(?:elopment)?|stag(?:e|ing)|test|qa|uat|live|local|old|new|prev(?:ious)?|next|current|backup|alt|primary|secondary|value|val))*`;
const SECRET_NAME_TAIL = String.raw`(?:${SECRET_NAME_WORD}${SECRET_NAME_QUALIFIER})`;
const SECRET_NAME_RE = new RegExp(`${SECRET_NAME_TAIL}$`, "i");

/** Does this field or variable NAME say its value is a credential? */
export function namesASecret(name) {
  return typeof name === "string"
    && (SECRET_NAME_RE.test(name) || SECRET_NAME_RE.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2")));
}

/** A value a row before this one already masked keeps that row's mask. */
const keepMasked = (whole, value, masked) => (value.includes("[redacted") ? whole : masked);

/**
 * The same rule for a whole value judged outside a regex (a field, an argv
 * element): `redacted` is that value after every row. Keep the rows' mask when
 * they made one; otherwise mask it whole. Never the raw value — `keepMasked`'s
 * `whole` is the raw value here, and `{ api_token: "ghp_…" }` crossed the wire
 * through exactly that.
 */
const maskWhole = (redacted, masked = "[redacted]") => (redacted.includes("[redacted") ? redacted : masked);

/**
 * SSHPASS'S PASSWORD, READ AS SSHPASS READS ITS OWN ARGUMENTS (M8, sixth
 * round). sshpass parses its options with getopt, `+f:d:p:P:heVv`: options
 * may cluster (`-vp <secret>`, `-vp<secret>`), each of -f -d -p -P takes the
 * rest of its token or, when that is empty, the WHOLE next token — whatever it
 * starts with, `-` included — and the first token that is not an option (or
 * `--`) is the command sshpass runs, whose own `-p 22` is a port. Two rounds of
 * regex rows each missed a spelling of that grammar: a prompt flag
 * (`-Password:`, `-P Password:`), then a flag BETWEEN the prompt and `-p`
 * (`-P Password: -v -p <secret>`), then a password that starts with `-`. This
 * walks the grammar instead of spelling it.
 *
 * @param {string[]} tokens — the arguments after `sshpass`
 * @returns {[number, number][]} [token index, offset] where each password starts
 */
const SSHPASS_TAKES_ARG = "fdpP";
const SSHPASS_MAX_TOKENS = 64;
export function sshpassPasswordSpans(tokens) {
  const spans = [];
  for (let t = 0; t < tokens.length && t < SSHPASS_MAX_TOKENS; t += 1) {
    const tok = tokens[t];
    if (typeof tok !== "string" || tok === "--" || tok === "-" || !tok.startsWith("-")) break;
    for (let c = 1; c < tok.length; c += 1) {
      const ch = tok[c];
      if (!SSHPASS_TAKES_ARG.includes(ch)) continue;
      if (c + 1 < tok.length) {
        if (ch === "p") spans.push([t, c + 1]);
      } else {
        t += 1;
        if (ch === "p" && t < tokens.length && typeof tokens[t] === "string" && tokens[t] !== "") spans.push([t, 0]);
      }
      break;
    }
  }
  return spans;
}

/**
 * The shell words of one command in `text` from `from`, with where each one
 * is: up to the end of the line or a `;`, `&`, `|`, backtick or parenthesis.
 * A quote runs to its closing quote on the same line.
 *
 * A backslash right before a newline is a LINE CONTINUATION (M8, seventh
 * round): the shell deletes both and the command goes on, so
 * `sshpass -P Password: \<newline>  -p <secret> ssh host` is one command
 * whose password is on the second line. Between words it is blank; inside a
 * word it joins the two halves, and the word's text keeps it (the mask covers
 * it too).
 */
function lineContinuationAt(text, i) {
  if (text[i] !== "\\") return 0;
  if (text[i + 1] === "\n") return 2;
  if (text[i + 1] === "\r" && text[i + 2] === "\n") return 3;
  return 0;
}
function commandWords(text, from) {
  const words = [];
  let i = from;
  while (words.length <= SSHPASS_MAX_TOKENS) {
    for (;;) {
      if (i < text.length && (text[i] === " " || text[i] === "\t")) i += 1;
      else if (lineContinuationAt(text, i)) i += lineContinuationAt(text, i);
      else break;
    }
    if (i >= text.length || /[\r\n;&|`()]/.test(text[i])) break;
    const start = i;
    while (i < text.length && !/[\s;&|`()]/.test(text[i])) {
      const cont = lineContinuationAt(text, i);
      if (cont) {
        // `-p\<newline>secret` is `-psecret`; `-p \<newline>` ends the word.
        if (i + cont < text.length && !/[\s;&|`()]/.test(text[i + cont])) { i += cont; continue; }
        break;
      }
      if (text[i] === '"' || text[i] === "'") {
        const close = text.indexOf(text[i], i + 1);
        const eol = text.slice(i + 1).search(/[\r\n]/);
        i = close !== -1 && (eol === -1 || close < i + 1 + eol) ? close + 1 : i + 1;
      } else {
        i += 1;
      }
    }
    words.push({ start, end: i, text: text.slice(start, i) });
  }
  return words;
}

/** A password as it is masked: quotes kept when it was quoted whole. */
function maskedPassword(rest) {
  const q = rest[0];
  return (q === '"' || q === "'") && rest.length > 1 && rest.endsWith(q) ? `${q}[redacted]${q}` : "[redacted]";
}

/** Every sshpass password in `text` masked (`sshpassPasswordSpans`). */
function maskSshpass(text) {
  const edits = [];
  for (const m of text.matchAll(/\bsshpass\b/g)) {
    const words = commandWords(text, m.index + m[0].length);
    for (const [t, off] of sshpassPasswordSpans(words.map((w) => w.text))) {
      const w = words[t];
      const rest = w.text.slice(off);
      if (rest.includes("[redacted")) continue;
      edits.push([w.start + off, w.end, maskedPassword(rest)]);
    }
  }
  let out = text;
  for (const [a, b, sub] of edits.sort((x, y) => y[0] - x[0])) out = out.slice(0, a) + sub + out.slice(b);
  return out;
}

const SECRET_SHAPES = [
  // A PEM private key, whole: the body is base64 lines no other row can tell
  // from prose. To the END line, or to the end of the text when it was cut.
  [/-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g, "[redacted private key]"],
  // A password in URL userinfo (`https://user:<secret>@host`) — first, so a
  // token riding there is masked whatever its shape.
  [/(\/\/[^\s:@\/]+):[^\s@\/]+@/g, "$1:[redacted]@"],
  // `Authorization: Bearer <token>` — the token, not the scheme word.
  [/\b(bearer)\s+[A-Za-z0-9._~+\/=-]{8,}/gi, "$1 [redacted]"],
  // SessionTwin CLI / service tokens.
  [/\bst(win|sa)_[A-Za-z0-9._-]{4,}/g, "st$1_[redacted]"],
  // Every key prefix, from the one table above.
  ...SECRET_PREFIXES.map((row) => row.mask),
  // A JWT — the Supabase service-role and anon keys are JWTs.
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted jwt]"],
  // A credential carried by its HEADER, whatever its shape: `Authorization:
  // Basic <b64>`, `x-api-key: <hex>`. The value has no prefix to know it by;
  // the header name is the only evidence. The scheme word is kept. A value
  // already masked by a row above is left as that row wrote it.
  [
    /\b((?:proxy-)?authorization|x-api-key|api-key|x-auth-token)(["']?\s*[:=]\s*["']?)(?!(?:(?:basic|bearer|token|digest)\s+)?[^\s"'`,;]*\[redacted)(?:(basic|bearer|token|digest)\s+)?[^\s"'`,;]+/gi,
    (_m, name, sep, scheme) => `${name}${sep}${scheme ? `${scheme} ` : ""}[redacted]`,
  ],
  // A cookie header carries every cookie to the end of the line — `;` is its
  // separator, not the value's end, so it has a row of its own, before the
  // name row below would stop at the first `;`.
  [
    /\b((?:set-)?cookie)(["']?[ \t]*:[ \t]*["']?)(?![^\r\n"'`]*\[redacted)[^\r\n"'`]+/gi,
    "$1$2[redacted]",
  ],
  // sshpass's password, wherever its options put it — before the NAME row
  // below, which would otherwise read a prompt (`-P Password:`) as a name and
  // the next flag as its value (`maskSshpass`).
  // A line continuation (`\` then a newline) keeps the command on the next line.
  [/\bsshpass\b(?:\\\r?\n|[^\r\n])*/g, (line) => maskSshpass(line)],
  // A credential carried by its NAME (see SECRET_NAME_TAIL): `NAME=value`,
  // `name = value` (INI, ~/.aws/credentials), `NAME: value` (YAML, headers),
  // `"name": "value"` (JSON), `?access_token=…`. A quoted value is masked to
  // its closing quote, so `PGPASSWORD="two words"` leaves neither word.
  //
  // A run of one-letter FLAGS after the separator is not the value; the token
  // after the run is, whatever it starts with (M8, fifth and sixth rounds):
  // `password: -v -p <secret>`, `password: -p -<secret>`. The flags are kept
  // and the next token masked. A flag with nothing after it is still masked as
  // the value.
  [
    new RegExp(
      String.raw`(?<![A-Za-z0-9_.-])(["']?)([A-Za-z0-9_.-]*?${SECRET_NAME_TAIL})\1([ \t]*(?:=(?![=>~])|:(?![:/]))[ \t]*)`
      + String.raw`((?:-[A-Za-z][ \t]+(?=\S)){0,16})`
      + String.raw`("(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*'|(?:(?:basic|bearer|digest)[ \t]+)?[^\s"'\x60,;&|(){}]+)`,
      "gi",
    ),
    (whole, q, name, sep, flag, value) => keepMasked(whole, value,
      `${q}${name}${q}${sep}${flag}${/^["']/.test(value) ? `${value[0]}[redacted]${value[0]}` : "[redacted]"}`),
  ],
  // The same, as a long flag and its argument: `--password x`, `--api-key x`.
  [
    new RegExp(String.raw`(?<![A-Za-z0-9_-])(--[A-Za-z0-9_-]*?${SECRET_NAME_TAIL})([ \t]+)(?!-)([^\s"'\x60,;&|]+)`, "gi"),
    (whole, flag, sep, value) => keepMasked(whole, value, `${flag}${sep}[redacted]`),
  ],
  // mysql's password, attached to its flag (`mysql -uroot -p<secret>`): the
  // client family only — `-p` is a port to ssh and a parent flag to mkdir.
  [
    /\b((?:mysql(?:dump|admin|import|show|check|pump|sh)?|mariadb(?:-dump|-admin)?)\b[^\n|;&]*?[ \t])-p(?!\[redacted)("[^"\n]*"|'[^'\n]*'|[^\s"'\x60;&|]+)/g,
    "$1-p[redacted]",
  ],
  // A signed URL's signature is its credential: an Azure SAS `sig=`, and the
  // AWS (SigV4 `X-Amz-Signature`, SigV2 `Signature`) and Google presigned
  // forms. In a query string only.
  [
    /([?&](?:sig|signature|x-amz-signature|x-goog-signature)=)(?!\[redacted)[^&\s"'#\x60]+/gi,
    "$1[redacted]",
  ],
  // Userinfo with no URL around it: `curl -u user:<secret>`, `--user=user:<secret>`.
  [
    /(?<![A-Za-z0-9_-])(-u|--user)(=|[ \t]*)(["']?)([^\s:"'@]+):([^\s"']+)/g,
    (whole, flag, sep, q, user, value) => keepMasked(whole, value, `${flag}${sep}${q}${user}:[redacted]`),
  ],
];

/** @param {string} text @returns {string} the same text with credential shapes masked */
export function redactSecrets(text) {
  let out = String(text ?? "");
  for (const [rx, sub] of SECRET_SHAPES) out = out.replace(rx, sub);
  return out;
}

/**
 * A value that IS a credential, by what names it: every non-empty string and
 * every number in it masked, at any depth; its shape (array, object, which
 * fields) kept, so the founder still sees where one stood. `true`, `null` and
 * "" say nothing and stay.
 */
function maskEveryLeaf(value) {
  if (typeof value === "string") return value === "" ? value : maskWhole(redactSecrets(value));
  if (typeof value === "number" || typeof value === "bigint") return "[redacted]";
  if (Array.isArray(value)) return value.map(maskEveryLeaf);
  if (value && typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return "[redacted]";
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [redactSecrets(k), maskEveryLeaf(v)]));
  }
  return value;
}

/** The fields that can hold a pair's NAME: `{ <field>: "DB_PASSWORD", value: … }`. */
const PAIR_NAME_FIELD = /^(?:name|key|label|var|variable|parameter[_-]?(?:key|name)|env[_-]?(?:var|name)?|secret[_-]?name)$/i;

/**
 * `redactSecrets` over every string in a JSON-shaped value — keys included,
 * since a map keyed by a credential carries it in the key — arrays and plain
 * objects are copied, non-string leaves are kept as they are, the input is
 * never mutated. For a structure that leaves the machine whole (the close's
 * `runtime_snapshot`), where a credential can sit at any depth. Two keys that
 * mask to the same text both stay: the later one is numbered, never dropped.
 * `Object.fromEntries` defines own properties, so a `"__proto__"` key from
 * JSON stays a key and never becomes a prototype.
 *
 * A key that NAMES a credential (`namesASecret`) masks its string value whole:
 * `{ AWS_SECRET_ACCESS_KEY: "…" }` is the same evidence as
 * `AWS_SECRET_ACCESS_KEY=…`, and the value alone has no shape to know it by.
 * A non-empty string only — a number under such a key is a count or a
 * generation, and an empty string says the field was empty.
 */
export function redactSecretsDeep(value) {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return redactArgv(value);
  if (value && typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const entries = Object.entries(value);
    // `{ name: "DB_PASSWORD", value: "…" }` — an env list, a container spec:
    // the NAME is a sibling field, and it is the same evidence as the key. So
    // every OTHER field of that object is the credential, whatever it is
    // called (`value`, `default`, `valueFrom`) and whatever its type — an
    // array, a number, an object (second verifier round: all three crossed
    // whole). Only the field that names it is kept.
    // The name may sit under other field names: CloudFormation's
    // `{ ParameterKey, ParameterValue }`, a CI's `{ variable, value }`, an
    // `{ env_name, … }` (third verifier round), and a form's or a CI's
    // `{ label, value }` (fourth verifier round).
    const isPairName = ([k, v]) => PAIR_NAME_FIELD.test(k) && namesASecret(v);
    const pairNamesASecret = entries.some(isPairName);
    const seen = new Set();
    return Object.fromEntries(entries.map(([k, v]) => {
      let key = redactSecrets(k);
      for (let n = 2; seen.has(key); n += 1) key = `${redactSecrets(k)} (${n})`;
      seen.add(key);
      if (pairNamesASecret && !isPairName([k, v])) return [key, maskEveryLeaf(v)];
      if (typeof v === "string" && v !== "" && namesASecret(k)) {
        return [key, maskWhole(redactSecrets(v))];
      }
      return [key, redactSecretsDeep(v)];
    }));
  }
  return value;
}

const MYSQL_CLIENT = /^(?:mysql(?:dump|admin|import|show|check|pump|sh)?|mariadb(?:-dump|-admin)?)$/;

/**
 * An array, element by element — and, where it is argv, with what one element
 * says about the next (verifier attack A6), which no row over a single string
 * can see: `["psql", "--password", "<secret>"]` masks the value after a flag
 * that names a secret (not one that starts with `-`: that is the next flag),
 * and after a mysql client `-p<secret>` masks the attached password. Among
 * sshpass's own options (before the command it runs), `-p <secret>` and
 * `-p<secret>` are its password; the `-p 22` of the ssh after them is a port.
 */
function redactArgv(arr) {
  const out = arr.map(redactSecretsDeep);
  let mysql = false;
  for (let i = 0; i < arr.length; i += 1) {
    const el = arr[i];
    if (typeof el !== "string") continue;
    // sshpass's own options, read as its getopt reads them (`sshpassPasswordSpans`).
    if (el.split("/").pop() === "sshpass") {
      for (const [t, off] of sshpassPasswordSpans(arr.slice(i + 1))) {
        const at = i + 1 + t;
        out[at] = off === 0 ? maskWhole(out[at]) : maskWhole(out[at], `${arr[at].slice(0, off)}[redacted]`);
      }
      continue;
    }
    if (MYSQL_CLIENT.test(el.split("/").pop())) mysql = true;
    else if (mysql && /^-p./.test(el)) out[i] = maskWhole(out[i], "-p[redacted]");
    const next = arr[i + 1];
    if (/^--?[A-Za-z0-9_.-]+$/.test(el) && namesASecret(el) && typeof next === "string" && next !== "" && !next.startsWith("-")) {
      out[i + 1] = maskWhole(out[i + 1]);
    }
  }
  return out;
}

/** One line, whitespace collapsed, secrets masked, hard-capped. */
export function commandTitle(command, cap = COMMAND_TITLE_CAP) {
  const one = redactSecrets(command).replace(/\s+/g, " ").trim();
  if (!one) return null;
  return one.length > cap ? `${one.slice(0, cap - 1)}…` : one;
}

/**
 * The thing an effect acts on, in the founder's words: a path for a file
 * effect, the command for a run. `null` when the event names neither — the
 * caller says so rather than inventing one.
 * @param {object} target — `data.target` off an EffectProposed
 */
export function effectTargetLabel(target) {
  if (typeof target === "string") return commandTitle(target);
  if (!target || typeof target !== "object") return null;
  if (typeof target.path === "string" && target.path.trim()) return commandTitle(target.path);
  if (typeof target.command === "string" && target.command.trim()) return commandTitle(target.command);
  if (typeof target.url === "string" && target.url.trim()) return commandTitle(target.url);
  return null;
}

/** `kind` + target, or the honest gap when one is missing. */
function effectLabel(kind, target) {
  const k = typeof kind === "string" && kind.trim() ? kind.trim() : null;
  const t = effectTargetLabel(target);
  if (k && t) return `${k} ${t}`;
  if (k) return `${k} (target not recorded)`;
  if (t) return t;
  return "(kind not recorded)";
}

/**
 * `EffectAuthorized.scope` is written by the runtime as
 * `${kind}:${JSON.stringify(target)}` (`stwin/src/effects.js:743`). Read back
 * into the same label the proposal got; anything else is left alone.
 */
function scopeLabel(scope) {
  if (typeof scope !== "string") return null;
  const colon = scope.indexOf(":");
  if (colon <= 0) return null;
  const kind = scope.slice(0, colon);
  let target = null;
  try { target = JSON.parse(scope.slice(colon + 1)); } catch { return null; }
  return effectLabel(kind, target);
}

/** A non-negative, finite number — or nothing. Never coerced, never zeroed. */
function measured(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

/**
 * Index `EffectProposed` events by effect id, so a later `EffectResolved` in
 * the same slice can be titled by the work it resolved.
 * @param {object[]} events
 * @returns {Map<string, {kind: string|null, target: *}>}
 */
export function indexProposals(events) {
  const byId = new Map();
  for (const ev of Array.isArray(events) ? events : []) {
    if ((ev?.type || ev?.event) !== "EffectProposed") continue;
    const data = ev?.data || ev?.payload || {};
    if (typeof data.id !== "string" || !data.id) continue;
    byId.set(data.id, { kind: typeof data.kind === "string" ? data.kind : null, target: data.target ?? null });
  }
  return byId;
}

/**
 * @param {object} ev — stwin event
 * @param {{proposals?: Map<string, {kind: string|null, target: *}>}} [ctx]
 *   `proposals` — `indexProposals()` over the slice this event came from, so a
 *   resolution can name the effect it resolves. Optional: without it the
 *   resolution is titled from its own outcome and evidence.
 * @returns {{ kind: string, title: string, detail?: string, payload?: object, local_event: string } | null}
 */
export function mapEventToStep(ev, ctx = {}) {
  const type = ev?.type || ev?.event || "";
  const data = ev?.data || ev?.payload || ev || {};
  const proposals = ctx?.proposals instanceof Map ? ctx.proposals : null;

  const map = {
    MissionCreated: () => ({
      kind: "plan",
      title: "Mission created locally",
      // What the contract says about the repository's own tests reaches the
      // plane here, one line per command — including the one that does NOT
      // grade this mission because it was red before it ran. The founder must
      // not read a PASS whose regression half was silently absent
      // (lib/repo-tests.js, mission e8bdb7d7).
      detail: [
        data.goal || data.brief || "",
        ...(Array.isArray(data.contract?.repo_tests) ? data.contract.repo_tests : [])
          .filter((r) => r && typeof r.command === "string" && typeof r.reason === "string")
          .map((r) => `repo tests \`${r.command.slice(0, 200)}\`: ${r.reason.slice(0, 300)}`),
      ].filter(Boolean).join("\n"),
    }),
    MissionPhaseChanged: () => ({
      kind: "note",
      title: `Phase → ${data.phase || data.to || "?"}`,
      detail: data.reason || "",
    }),
    SupervisorDecision: () => ({
      kind: "think",
      title: data.decision || data.action || "Supervisor decision",
      detail: data.reason || data.rationale || JSON.stringify(data).slice(0, 2000),
    }),
    EffectProposed: () => {
      const adapterNote = typeof data.adapter?.note === "string" ? data.adapter.note : "";
      const parts = [];
      if (typeof data.reversibility === "string" && data.reversibility) parts.push(data.reversibility);
      if (adapterNote) parts.push(adapterNote);
      return {
        kind: "command",
        // The work: `file.write bin/check-secrets.js`, `test.run npm test`.
        title: effectLabel(data.kind, data.target),
        detail: capText(parts.join(" · "), DETAIL_TEXT_CAP) || "",
        payload: {
          effect_id: typeof data.id === "string" ? data.id : null,
          effect_kind: typeof data.kind === "string" ? data.kind : null,
          reversibility: typeof data.reversibility === "string" ? data.reversibility : null,
        },
      };
    },
    EffectResolved: () => {
      const outcome = typeof data.outcome === "string" && data.outcome ? data.outcome : null;
      const evidence = typeof data.evidence === "string" ? commandTitle(data.evidence, DETAIL_TEXT_CAP) : null;
      const proposal = proposals && typeof data.id === "string" ? proposals.get(data.id) : null;
      const failed = data.ok === false || data.status === "failed"
        || outcome === "FAILED" || outcome === "REFUSED";
      let title;
      if (proposal) {
        title = `${effectLabel(proposal.kind, proposal.target)} → ${outcome || "resolved"}`;
      } else if (outcome && evidence) {
        title = `${outcome}: ${commandTitle(evidence)}`;
      } else if (outcome) {
        title = `${outcome} (evidence not recorded)`;
      } else if (evidence) {
        title = commandTitle(evidence);
      } else {
        title = "Resolved (outcome not recorded)";
      }
      return {
        kind: failed ? "refuse" : "command",
        title,
        detail: evidence || data.detail || data.error || "",
        payload: {
          effect_id: typeof data.id === "string" ? data.id : null,
          effect_outcome: outcome,
          resolved_via: typeof data.via === "string" ? data.via : null,
        },
      };
    },
    // An effect allowed with a receipt: named like its proposal, never as the
    // raw `target` JSON the unmapped branch would ship.
    ReceiptIssued: () => ({
      kind: "note",
      title: `Receipt issued: ${effectLabel(data.kind, data.target)}`,
      detail: typeof data.revocableUntil === "string" ? `revocable until ${data.revocableUntil}` : "",
      payload: {
        effect_id: typeof data.effectId === "string" ? data.effectId : null,
        effect_kind: typeof data.kind === "string" ? data.kind : null,
      },
    }),
    EffectAuthorized: () => {
      const what = scopeLabel(data.scope);
      const rule = typeof data.rule === "string" && data.rule ? data.rule : null;
      return {
        kind: "approval",
        title: what
          ? `Authorized ${what}${rule ? ` · rule ${rule}` : ""}`
          : "Effect authorized by policy/hooks",
        detail: data.reason || (rule && !what ? `rule ${rule}` : ""),
      };
    },
    VerificationVerdict: () => {
      // `verdictWord` is read once and shared by `passed` and `title` below —
      // 2026-08-31: this title used to be a plain passed/failed ternary, which
      // wrote "Local verification failed" into the ledger for a genuine
      // INCONCLUSIVE verdict. Ledger rows are permanent; no later fix repairs
      // a title already appended, so this reads the same word `passed` does,
      // not a second boolean.
      const verdictWord = String(data.verdict || "").toUpperCase();
      const passed = data.passed === true || verdictWord === "PASS";
      const results = evidenceResults(data.results);
      const title = passed ? "Local verification passed"
        : verdictWord === "INCONCLUSIVE" ? "Local verification inconclusive"
        : verdictWord === "ABANDONED" ? "Local verification abandoned"
        : "Local verification failed";
      // How many predicates were graded, and how many of them passed — read
      // off the same bounded `results` the payload carries, so it can never
      // claim a count the evidence does not. No results ⇒ no count. It goes
      // in the DETAIL: the title is pinned byte for byte by
      // a-verdict-word-not-a-boolean-decides-the-status.test.js, because a
      // ledger row is permanent and the cloud reads the title as the verdict.
      const graded = results ? `${results.filter((r) => r.status === "PASS").length}/${results.length} predicates` : null;
      return {
        /* A VERDICT IS A VERDICT, WHICHEVER WAY IT RULED.
         *
         * This was `passed ? "verify" : "refuse"`, which conflated two axes.
         * Whether the verifier ruled for or against lives in the PAYLOAD
         * (`passed`, `verdict`); `kind` is what the cloud uses to decide whether
         * this is a verdict at all — and it is one either way.
         *
         * The cloud is deliberately strict here and stays exactly as it is:
         * report/index.ts rewrites `stwin_type` to "WorkerClaimedVerdict" for a
         * VerificationVerdict that is not kind=verify ("Worker cannot mint
         * independent evidence by stuffing VerificationVerdict into a note"),
         * and verdict-write.ts drops any step whose kind is not "verify". So the
         * independent verifier's honest FAIL arrived under the label reserved
         * for a worker LYING about its own work, and was then dropped from the
         * evidence set — which made verdict-write's own `explicitFail` branch
         * unreachable for every real payload this client sends.
         *
         * A mission whose only verdict was FAIL got 409 "no independent
         * VerificationVerdict in storage", which is false. Worse: on a ledger
         * with PASS earlier and FAIL last — reachable, because a verdict can
         * pass while completion is still illegal, after which the mission goes
         * REPAIRING and the next attempt can verify FAIL — the cloud's "last
         * independent verdict" was the STALE PASS, and it wrote a bound PASS
         * for a mission the governed runtime finished on FAIL.
         *
         * `refuse` keeps its own meaning: an effect was refused (employee-chat
         * maps it to status "refused"). A failed verification is not that. */
        kind: "verify",
        title,
        detail: data.detail || data.summary || graded || "",
        payload: {
          passed,
          /* The ledger's own word, or nothing. A bare `passed: true` used to
           * become "PASS" here, and a verdict naming no verifier used to be
           * given `fn://verify` — one of the two names the cloud accepts as
           * independent evidence. Together that turned a verdict nobody
           * signed off into evidence (measured 2026-09-23). With no word, a
           * bare `passed: true` is no verdict at all; anything else is still
           * FAIL, as before — under-claiming is the safe error. */
          verdict: data.verdict || (data.passed === true ? null : "FAIL"),
          // The cloud requires an explicit verifier before a step counts as
          // independent evidence (supabase _shared/verdict-write.ts). A local
          // stwin verdict that names no verifier is recorded — not as evidence.
          verifier: data.verifier || null,
          // Carried, bounded and privacy-trimmed by `evidenceResults` above —
          // see its header for what crosses and what is dropped. Omitted
          // entirely (never an empty array) when there is nothing real to
          // cite, so a manufactured citation is never possible on this side
          // of the wire either.
          ...(results ? { results } : {}),
        },
      };
    },
    MissionCompleted: () => ({
      kind: "verify",
      title: "Mission completed locally",
      detail: data.summary || "",
    }),
    ParticipantDied: () => {
      // `clean: true` with `reason: "exit 0"` is the participant FINISHING.
      // "Participant died | exit 0" was the runtime's word for it, and it read
      // as a crash on the founder's screen. The event type is unchanged in the
      // payload (`stwin_type`); only the words are theirs.
      const reason = typeof data.reason === "string" ? data.reason : (data.error || "");
      if (data.clean === true) {
        return { kind: "note", title: `Participant finished${reason ? ` · ${reason}` : ""}`, detail: "" };
      }
      return { kind: "refuse", title: `Participant died${reason ? ` · ${reason}` : ""}`, detail: reason };
    },
    ParticipantLaunchResult: () => {
      // Model and tokens ONLY when the launch measured them. A launch that
      // reported neither gets a title with neither — never `0 tokens`.
      const participant = typeof data.participant === "string" && data.participant ? data.participant : "participant";
      const launch = Number.isInteger(data.launch) ? ` launch ${data.launch}` : "";
      const bits = [];
      const reason = typeof data.reason === "string" && data.reason ? data.reason : null;
      const exit = Number.isInteger(data.exitCode) ? data.exitCode : null;
      if (reason === "exit" && exit !== null) bits.push(`exit ${exit}`);
      else if (reason) bits.push(reason);
      else if (exit !== null) bits.push(`exit ${exit}`);
      const model = typeof data.model === "string" && data.model.trim() ? data.model.trim() : null;
      if (model) bits.push(model);
      const input = measured(data.tokens?.input);
      const output = measured(data.tokens?.output);
      const tokens = input !== null && output !== null ? { input, output } : null;
      if (tokens) bits.push(`${input + output} tokens (${input} in, ${output} out)`);
      const durationMs = measured(data.durationMs);
      const stopReason = typeof data.stopReason === "string" && data.stopReason ? data.stopReason : null;
      const detail = [];
      if (durationMs !== null) detail.push(`${Math.round(durationMs / 100) / 10}s`);
      if (Number.isInteger(data.numTurns)) detail.push(`${data.numTurns} turns`);
      if (stopReason) detail.push(`stopped: ${stopReason}`);
      return {
        kind: "note",
        title: `${participant}${launch}${bits.length ? ` · ${bits.join(" · ")}` : ""}`,
        detail: detail.join(" · "),
        // Deliberately NOT carried: `transcript.path` (a path into the
        // operator's home), `sessionId`. Neither is about the work.
        payload: {
          participant,
          launch: Number.isInteger(data.launch) ? data.launch : null,
          exit_code: exit,
          model,
          tokens,
          duration_ms: durationMs,
        },
      };
    },
    ParticipantSwapped: () => ({
      kind: "note",
      title: `Participant → ${data.to || data.participant || "?"}`,
      detail: data.reason || "",
    }),
    FleetStarted: () => ({
      kind: "plan",
      title: "Fleet started",
      detail: data.goal || `${data.stream_count || "?"} streams`,
    }),
    StreamSpawned: () => ({
      kind: "note",
      title: data.stream_key ? `Stream spawned: ${data.stream_key}` : "Streams spawning",
      detail: data.path_prefix || "",
      payload: { stream_key: data.stream_key || null },
    }),
    StreamVerdict: () => ({
      kind: data.status === "completed" ? "verify" : "refuse",
      title: `Stream ${data.stream_key}: ${data.status}`,
      detail: data.detail || "",
      payload: {
        stream_key: data.stream_key,
        stream_status: data.status,
        decisions_pending: data.decisions_pending || 0,
        needs_founder: Number(data.decisions_pending) > 0,
      },
    }),
    DecisionQueued: () => {
      // `stwin/src/decisions.js` `queue()`: {id, effectId, question, options,
      // byDefault, deadline, reason}. The question is the runtime's own
      // sentence about an effect; it is capped and redacted like a command.
      const question = typeof data.question === "string" ? commandTitle(data.question) : null;
      const options = Array.isArray(data.options) ? data.options.filter((o) => typeof o === "string") : [];
      return {
        kind: "approval",
        title: question
          ? `Decision needed: ${question}`
          : (typeof data.summary === "string" && data.summary ? commandTitle(data.summary) : "Decision needs founder"),
        detail: [
          typeof data.reason === "string" && data.reason ? data.reason : (data.detail || ""),
          options.length ? `options: ${options.join(" / ")}` : "",
          typeof data.byDefault === "string" && data.byDefault ? `default: ${data.byDefault}` : "",
          typeof data.deadline === "string" && data.deadline ? `by ${data.deadline}` : "",
        ].filter(Boolean).join(" · "),
        payload: {
          needs_founder: true,
          decision_id: data.id || data.decision_id || null,
          effect_id: typeof data.effectId === "string" ? data.effectId : null,
          risk: data.risk || "medium",
        },
      };
    },
    DecisionMade: () => {
      // The Twin's ruling (`supervise.js` `consultTwin`): {decisionId, effectId,
      // outcome: approve|deny|abstain, rule, why, confidence}.
      const outcome = typeof data.outcome === "string" && data.outcome ? data.outcome : null;
      const rule = typeof data.rule === "string" && data.rule ? data.rule : null;
      return {
        kind: "think",
        title: outcome
          ? `Twin ${outcome === "abstain" ? "abstained" : `decided: ${outcome}`}${rule ? ` (${rule})` : ""}`
          : "Twin consulted (outcome not recorded)",
        detail: capText(typeof data.why === "string" ? data.why : "", DETAIL_TEXT_CAP) || "",
        payload: {
          decision_id: typeof data.decisionId === "string" ? data.decisionId : null,
          effect_id: typeof data.effectId === "string" ? data.effectId : null,
          outcome,
          rule,
          confidence: measured(data.confidence),
        },
      };
    },
    DecisionResolved: () => {
      // `decisions.js` `resolve()`: {id, choice, author, rationale}. This used
      // to read `data.answer || data.decision || "ok"` — none of which the
      // event carries — so every resolution was titled "Decision resolved: ok",
      // including a `deny`.
      const choice = typeof data.choice === "string" && data.choice ? data.choice
        : typeof data.answer === "string" && data.answer ? data.answer
        : typeof data.decision === "string" && data.decision ? data.decision
        : null;
      const author = typeof data.author === "string" && data.author ? data.author : null;
      return {
        kind: "note",
        title: choice
          ? `Decision: ${choice}${author ? ` (by ${author})` : ""}`
          : "Decision resolved (choice not recorded)",
        detail: capText(data.rationale || data.reason || "", DETAIL_TEXT_CAP) || "",
        payload: { decision_id: typeof data.id === "string" ? data.id : null, choice, author },
      };
    },
    DecisionAnswered: () => {
      const answer = typeof data.answer === "string" && data.answer ? data.answer : null;
      return {
        kind: "note",
        title: answer ? `Decision answered: ${answer}` : "Decision answered (answer not recorded)",
        detail: data.reason || "",
      };
    },
    FleetRollup: () => ({
      kind: "verify",
      title: "Fleet rollup",
      detail: `${data.streams_pass}/${data.streams_total} streams · parent ${data.parent_verdict}`,
    }),
    GraphIndexed: () => ({
      kind: "note",
      title: `Code graph indexed: ${data.digest || "?"}`,
      detail: data.code_context?.lines?.length
        ? `${data.nodeCount ?? "?"} nodes · ${data.buildMs ?? "?"}ms\n${data.code_context.lines.slice(0, 12).join("\n")}`
        : `${data.nodeCount ?? "?"} nodes · ${data.buildMs ?? "?"}ms build`,
      payload: {
        graph_digest: data.digest,
        node_count: data.nodeCount,
        build_ms: data.buildMs,
        code_context: data.code_context || null,
      },
    }),
    BudgetConsumed: () => {
      const tok = data.tokens && typeof data.tokens.input === "number" && typeof data.tokens.output === "number"
        ? data.tokens.input + data.tokens.output
        : null;
      const parts = [];
      if (typeof data.usd === "number") parts.push(`$${data.usd}`);
      if (tok != null) parts.push(`${tok} tokens`);
      return {
        kind: "note",
        title: parts.length ? `Budget consumed: ${parts.join(" · ")}` : "Budget consumed",
        detail: data.note || "",
        payload: { usd: data.usd ?? null, tokens: data.tokens ?? null },
      };
    },
    LeaseAcquired: () => null, // noisy
    ComprehensionGateResult: () => null,
    ComprehensionGatePassed: () => null,
    PolicyEvaluated: () => null,
    EffectStarted: () => null,
  };

  const fn = map[type];
  if (!fn) {
    // Unknown types still leave evidence — trust rule: never silently discard.
    return {
      kind: "note",
      title: type || "local event",
      // Redacted before it is cut: an unmapped event (PreauthorizationIssued,
      // GuardViolation, CredentialBrokered …) can carry a command or a URL.
      detail: redactSecrets(JSON.stringify(data)).slice(0, 1500),
      local_event: type || "unknown",
      payload: { raw_type: type, ...chainCitation(ev) },
    };
  }
  const mapped = fn();
  if (!mapped) return null;
  return {
    ...mapped,
    local_event: type,
    payload: { ...(mapped.payload || {}), stwin_type: type, ...chainCitation(ev) },
  };
}

/**
 * The chain coordinates of the event this Step was made from.
 *
 * These were dropped here, so every Step row in Mission Control was prose about
 * an event with no way back to it: two rows claiming to be the same run could
 * not be told apart, and a row invented from nothing looked exactly like a row
 * folded from the ledger. The hash costs 64 bytes and makes the step citable —
 * `local_hash` is the event's own chain hash, `local_seq` its position.
 *
 * Never fabricated. An event without them (a hand-written step, an event that
 * never went through `Log.append`) carries `null`, which is the state "this did
 * not come off a chain" and must not read as position zero.
 */
function chainCitation(ev) {
  return {
    local_seq: Number.isInteger(ev?.seq) ? ev.seq : null,
    local_hash: typeof ev?.hash === "string" && /^[0-9a-f]{64}$/.test(ev.hash) ? ev.hash : null,
  };
}

/**
 * @param {object[]} events
 * @param {number} fromIndex
 */
export function eventsToSteps(events, fromIndex = 0) {
  const steps = [];
  // Indexed over the WHOLE slice, not from `fromIndex`: the proposal a
  // resolution answers is usually before the cursor.
  const ctx = { proposals: indexProposals(events) };
  for (let i = fromIndex; i < events.length; i++) {
    const s = mapEventToStep(events[i], ctx);
    if (s) steps.push(s);
  }
  return steps;
}

/**
 * Infer pass/fail from the local ledger.
 *
 * DEFECT, 2026-08-31: this used to read only `last.data?.passed ?? last.passed`.
 * `verdictEvent()` (`stwin/src/verify.js:1046`) writes NO `passed` key at
 * all — confirmed by reading it, not assumed — so that boolean was `false`
 * for every real verdict, including a genuine runtime PASS, and every
 * non-MissionCompleted close read as `status: "failed"` with the summary
 * "Verification failed locally.", regardless of what the verifier actually
 * said. `ledger.js:153`'s `mapEventToStep` already read `data.verdict`
 * correctly; this function had not. One idiom, shared here, is the fix — see
 * `repo-lock.js:150-175` for why this codebase does not tolerate a second
 * copy of a thing it already got right once.
 *
 * This was latent, not cosmetic, because of the case this file's own
 * `mapEventToStep` comment names at `:173-179`: a verdict can PASS while
 * completion is still illegal (an effect left deferred, a frontier item still
 * open), after which the mission goes REPAIRING and a LATER attempt can
 * verify FAIL or INCONCLUSIVE. `MissionCompleted` is never appended in that
 * case, so this function fell through past the early return above and hit
 * the broken boolean — a genuine PASS on an earlier verdict, still findable
 * in the ledger, was never the bug; a REPAIRING mission's own outcome read as
 * FAILED regardless of what its own last verdict said.
 *
 * `verdict` is the closed four-word vocabulary
 * (`stwin/src/verifiers/index.js:33`: PASS | FAIL | INCONCLUSIVE | ABANDONED).
 * `status` is a SEPARATE, DELIBERATELY COARSER four-word vocabulary — the
 * control plane's accepted status list (`close_mission`, `report/index.ts`,
 * `verify/index.ts`) is exactly completed/failed/refused/inconclusive, four
 * words, not five, and a caller does not get to widen it from this side of
 * the wire:
 *   PASS         → "completed" only when the mission reached COMPLETED;
 *                  otherwise "inconclusive" (completion refused, REPAIRING,
 *                  still VERIFYING — `report-snapshot.js` `missionStatus`)
 *   FAIL         → "failed"
 *   INCONCLUSIVE → "inconclusive" (the work was not graded, which is a
 *                  different fact from "graded and wrong")
 *   ABANDONED    → "inconclusive" — NOT its own status word, and NOT
 *                  "refused" either. See the comment on this branch itself
 *                  for why: in short, `refused` already carries two meanings
 *                  in this codebase (an effect refusal; `MissionQuarantined`
 *                  three lines above) and `abandoned` is already a status
 *                  transition the schema uses for a different fact
 *                  (`20260821170000_bounded_claims.sql:33`, a capped mission
 *                  closed `failed`). Both ABANDONED and INCONCLUSIVE verdicts
 *                  answer "not graded", so both fold into `status:
 *                  "inconclusive"` — the `verdict` field in the payload still
 *                  reads ABANDONED, so the finer fact is never lost, only the
 *                  coarser column stops trying to hold a fifth word.
 *   (no word)    → a pre-column ledger, from before `verdict` existed on this
 *                  event. Falls back to the exact prior boolean read, byte
 *                  for byte — this function must not change behaviour on a
 *                  ledger it has already seen.
 *
 * CASE IS A NAMESPACE, NOT A STYLE CHOICE. Verdicts are UPPERCASE
 * (`stwin/src/verifiers/index.js` `VERDICTS`); statuses are lowercase
 * (`public.close_mission`'s status column and every existing status this
 * function already returns — "completed", "failed", "refused"). The widened
 * control plane enforces this as two different accepted vocabularies:
 * `{status:'inconclusive'}` is stored, `{status:'INCONCLUSIVE'}` is a 400.
 * `verdictWord` above is deliberately upper-cased for the comparison and the
 * `status` values below are deliberately hand-written lowercase literals, not
 * `verdictWord.toLowerCase()` threaded through — do not "simplify" this back
 * into passing the verdict word straight through; that reintroduces the 400.
 *
 * DEPLOY ORDER IS THREE STEPS, NOT ONE FUNCTION LANDING:
 *   0. migration-hand widens `public.close_mission`'s
 *      `p_status not in ('completed','failed','refused')` guard to the
 *      SAME four words this function uses — completed/failed/refused/
 *      inconclusive, never a fifth — BLOCKING, dispatched separately, and
 *      this function's one new word 409s against the RPC even once the edge
 *      function in front of it accepts it.
 *   1. `report` AND `verify` (`verify/index.ts` held the same three-word
 *      `CLOSED` check independently — widened alongside step 0, or a mission
 *      closed `inconclusive` gets its Verdict call refused `still_running`
 *      and no Verdict is ever written for exactly the missions the new word
 *      exists to describe) deploy.
 *   2. only THEN may this function's new word reach the wire. This function
 *      is correct the moment it lands in the repo; it is not safe to run
 *      unattended against the current cloud until steps 0 and 1 are deployed
 *      — sending `inconclusive` before then gets the close refused
 *      (`deployed_status_vocabulary: false`) and the mission never closes.
 */
export function inferOutcome(events) {
  // stwin's `Log.append` writes `{seq, ts, actor, type, payload}` — no `data`
  // key. Reading only `.data` made every branch below find `{}` on a real
  // ledger, and a PASS closed as "Verification failed locally." (measured
  // 2026-10-01 on a real `stwin complete` ledger). Same idiom as
  // `mapEventToStep`; `.data` stays first for ledgers already written that way.
  const bodyOf = (e) => e?.data || e?.payload || {};
  const types = events.map((e) => e?.type || e?.event);
  if (types.includes("MissionCompleted")) {
    return { passed: true, status: "completed", summary: "Local runtime reported MissionCompleted." };
  }
  if (types.includes("MissionQuarantined")) {
    const q = events.filter((e) => (e?.type || e?.event) === "MissionQuarantined").pop();
    const detail = bodyOf(q).question || bodyOf(q).reason || q?.question || "Mission quarantined.";
    return { passed: false, refused: true, status: "refused", summary: detail };
  }

  /**
   * A MISSION-LEVEL ABANDON OUTRANKS THE VERDICT WORD — the same ordering
   * `stwin`'s own `report-snapshot.js` documents ("QUARANTINED and ABANDONED
   * ... are facts about the MISSION that outrank what any predicate said").
   *
   * ABANDONED has no dedicated event type of its own the way `MissionCompleted`
   * and `MissionQuarantined` do: the supervisor records it as a plain
   * `MissionPhaseChanged` event (`{to: "ABANDONED", reason}` —
   * `stwin/src/lifecycle.js` `transition()`), the SAME event type an ordinary
   * DRAFT → PLANNED move uses, and it does not necessarily append a fresh
   * `VerificationVerdict` alongside it.
   *
   * MEASURED 2026-09-18, live, eight governed missions run with a real model:
   * four did the work correctly, verified PASS, and were recorded ABANDONED
   * anyway — one `shell.run` effect resolved UNKNOWN, and an UNKNOWN effect
   * cannot satisfy `all-effects-resolved`, so the mission could never legally
   * reach COMPLETED and was eventually given up on. The runtime's own final
   * ledger state for each of those missions was `MissionPhaseChanged{to:
   * "ABANDONED"}` with the LAST `VerificationVerdict` still reading PASS from
   * the attempt before. Without this check, `inferOutcome` fell straight
   * through to the `verdicts` branch below, read that stale PASS, and would
   * have reported `passed: true, status: "completed"` — a false positive close
   * for a mission the runtime itself gave up on.
   *
   * This is currently MASKED everywhere `inferOutcome` is called in this
   * package: `run.js`, `fleet.js` and `fleet-claim.js` all prefer
   * `stwinReportSnapshot()` — which already gets this right via the identical
   * ordering in `report-snapshot.js` — over this function's own reading, and
   * only fall back to it when the snapshot itself is unreadable. That fallback
   * is exactly the moment a founder can least afford a lie: `stwin report
   * --json` already failed once, and the ONE OTHER thing standing between them
   * and a false "completed" close was this function trusting a verdict that
   * the mission's own lifecycle had already overruled.
   */
  const phaseChanges = events.filter((e) => (e?.type || e?.event) === "MissionPhaseChanged");
  const lastPhaseChange = phaseChanges[phaseChanges.length - 1];
  const lastPhaseTo = bodyOf(lastPhaseChange).to || bodyOf(lastPhaseChange).phase
    || lastPhaseChange?.to || lastPhaseChange?.phase;
  if (String(lastPhaseTo || "").toUpperCase() === "ABANDONED") {
    const reason = bodyOf(lastPhaseChange).reason || lastPhaseChange?.reason
      || "the runtime stopped and the mission was not completed";
    const verdictsSoFar = events.filter((e) => (e?.type || e?.event) === "VerificationVerdict");
    const lastVerdictWord = verdictsSoFar.length
      ? String(bodyOf(verdictsSoFar[verdictsSoFar.length - 1]).verdict || "").toUpperCase()
      : null;
    return {
      passed: false,
      status: "failed",
      summary: `ABANDONED — ${reason}`
        + (lastVerdictWord === "PASS"
          // The finer fact survives even though the coarse word does not —
          // this is the sentence that would otherwise have been lost.
          ? " (the last verification verdict was PASS — the work verified; the mission still did not complete)"
          : ""),
    };
  }

  const verdicts = events.filter((e) => (e?.type || e?.event) === "VerificationVerdict");
  const last = verdicts[verdicts.length - 1];
  if (last) {
    const data = bodyOf(last);
    const verdictWord = typeof data.verdict === "string" ? data.verdict.toUpperCase() : null;
    const summaryOf = (fallback) => data.detail || data.summary || fallback;
    if (verdictWord === "PASS") {
      // A PASS is a verdict on the predicates, not a completed mission.
      // `MissionCompleted` already returned above; a phase of COMPLETED is the
      // only other proof the mission closed — `report-snapshot.js`'s `verified`
      // (phase COMPLETED and every verdict PASS). Anything else — completion
      // refused by a guard (`CompletionRejected`), REPAIRING, still VERIFYING —
      // is `inconclusive`, the word `stwin report --json` gives the same ledger.
      // Reading PASS as "completed" here closed a mission the runtime REFUSED.
      if (String(lastPhaseTo || "").toUpperCase() === "COMPLETED") {
        return { passed: true, status: "completed", summary: summaryOf("Verified locally.") };
      }
      const lastIndex = events.lastIndexOf(last);
      const rejection = events.slice(lastIndex + 1)
        .filter((e) => (e?.type || e?.event) === "CompletionRejected").pop();
      const guards = rejection ? bodyOf(rejection).failedGuards : null;
      return {
        passed: false,
        status: "inconclusive",
        summary: Array.isArray(guards) && guards.length
          ? `The verification verdict was PASS, but completion was refused by ${guards.join(", ")} — the mission did not complete.`
          : "The verification verdict was PASS, but the mission did not reach COMPLETED.",
      };
    }
    if (verdictWord === "FAIL") {
      return { passed: false, status: "failed", summary: summaryOf("Verification failed locally.") };
    }
    if (verdictWord === "INCONCLUSIVE") {
      return { passed: false, status: "inconclusive", summary: summaryOf("The verifier could not decide.") };
    }
    if (verdictWord === "ABANDONED") {
      // NOT its own status word. The control plane's accepted status list is
      // exactly four words — completed/failed/refused/inconclusive — and
      // `edge-hand` considered `abandoned` a fifth and refused it deliberately:
      // `20260821170000_bounded_claims.sql:33` already transitions a capped
      // mission ("claimed and abandoned 3x") to `failed`, so a `status:
      // "abandoned"` here would put a SECOND, different meaning on a word the
      // schema already uses — the exact shape of the `fleet/coordinator.js:472`
      // collision this whole effort exists to avoid, reproduced one layer up.
      // `migration-hand` confirmed on a live cluster: anything outside the
      // four words 400s at the edge or raises `invalid close status` in
      // `close_mission`, and a mission whose verdict is ABANDONED would never
      // close — the worker would retry against a lease it still holds, which
      // is the exact failure this whole change exists to eliminate.
      //
      // So this folds into the coarser word, matching a precedent the SPA
      // plane already set today independently: `_shared/verdict-evidence.ts:
      // 337-344` folds ABANDONED into `state: "INCONCLUSIVE"` while carrying
      // `state_reason: "verdict_abandoned"` beside it. Both ABANDONED and
      // INCONCLUSIVE answer the coarse question the `status` column asks —
      // was this graded at all — with "no". The `verdict` column (payload,
      // `mapEventToStep`) still reads ABANDONED; nothing here erases the
      // finer fact, it just does not try to smuggle a fifth word into a
      // four-word column.
      return {
        passed: false,
        status: "inconclusive",
        summary: summaryOf("The attempt stopped and the work was not graded."),
      };
    }
    // No `verdict` word on this ledger entry at all — a pre-column ledger.
    // Byte-for-byte the prior behaviour: never reinterpreted, never upgraded.
    const passed = Boolean(data.passed ?? last.passed);
    return {
      passed,
      status: passed ? "completed" : "failed",
      summary: summaryOf(passed ? "Verified locally." : "Verification failed locally."),
    };
  }
  if (types.includes("ParticipantDied")) {
    return { passed: false, status: "failed", summary: "Participant died before completion." };
  }
  return { passed: false, status: "failed", summary: "Run ended without a clear verified completion." };
}

/**
 * ATTEMPT COST, READ STRAIGHT OFF THE LOCAL LEDGER — NEVER ESTIMATED.
 *
 * `BudgetConsumed` (stwin's `supervise.js`, `recordLaunchResult`) is written
 * only when a launch actually reported spend, and it already carries the
 * discipline this function inherits rather than loosens: `usd: null` on a
 * tokens-only launch, and no event at all on a launch that reported neither.
 * `nonNeg` below mirrors `measured()` in the cloud's
 * `_shared/verdict-evidence-write.ts` on purpose — same rule, same reason,
 * both sides of the wire: a value is either a real non-negative number or it
 * is not reported, never coerced and never zeroed.
 *
 * `wall_seconds` is the span between the FIRST and LAST timestamp in the
 * slice handed in. The caller is expected to pass THIS mission's own window
 * (`events.slice(evidenceFromIndex)` in `run.js`'s `syncToCloud` — the
 * mission's own start, NOT `pushCloudDelta`'s progress cursor, which has
 * usually advanced well past it by the time this runs), never the whole repo
 * ledger — a repo that carried an earlier mission before this one started
 * must not inflate this one's duration.
 *
 * `usd` is reported only when EVERY `BudgetConsumed` event in the window
 * measured it. A partial sum across mixed measured/unmeasured launches would
 * read as a complete cost and be an undercount — worse than the NULL it
 * would replace — so it is withheld entirely rather than guessed at. The
 * token sums follow the same rule (audit F187): a `{ usd: 4, tokens: null }`
 * launch is a valid event, and a token figure missing it is not the attempt's.
 *
 * @param {object[]} events  a slice of raw stwin ledger events (each has `.ts`, `.type`)
 * @returns {{wall_seconds?:number, input_tokens?:number, output_tokens?:number, usd?:number}|null}
 */
export function attemptCostEvidence(events) {
  const list = Array.isArray(events) ? events : [];
  if (!list.length) return null;

  const nonNeg = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  const out = {};

  const times = list.map((e) => Date.parse(e?.ts)).filter((t) => Number.isFinite(t));
  if (times.length >= 2) {
    const span = (Math.max(...times) - Math.min(...times)) / 1000;
    if (span >= 0) out.wall_seconds = Math.round(span * 1000) / 1000;
  }

  let inputSum = 0;
  let outputSum = 0;
  let tokensKnownForAll = true;
  let usdSum = 0;
  let sawBudgetEvent = false;
  let usdKnownForAll = true;

  for (const ev of list) {
    if ((ev?.type || ev?.event) !== "BudgetConsumed") continue;
    sawBudgetEvent = true;
    const data = ev?.data || ev?.payload || {};
    const input = nonNeg(data?.tokens?.input);
    const output = nonNeg(data?.tokens?.output);
    if (input !== null && output !== null) {
      inputSum += input;
      outputSum += output;
    } else {
      tokensKnownForAll = false;
    }
    const usd = nonNeg(data.usd);
    if (usd !== null) {
      usdSum += usd;
    } else {
      usdKnownForAll = false;
    }
  }
  if (sawBudgetEvent && tokensKnownForAll) {
    out.input_tokens = inputSum;
    out.output_tokens = outputSum;
  }
  if (sawBudgetEvent && usdKnownForAll) out.usd = usdSum;

  return Object.keys(out).length ? out : null;
}
