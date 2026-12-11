import { spawnSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, statSync, mkdtempSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { preferClaudeSubscriptionEnv } from "stwin/prefer-subscription-env";
import { searchDirs } from "./which.js";
import { redactSecrets } from "./ledger.js";
import { configListing } from "./git.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
/** MORNING7 F3: the directory morning names to stwin as grader-owned — its own
 *  lib/, which holds typed-verifier.js (STWIN_GRADER_ROOTS in childEnv). */
export const MORNING_GRADER_ROOT = HERE;

/** Resolve stwin CLI — prefer linked package, fall back to sibling repo. */
export function stwinBin() {
  try {
    const req = createRequire(import.meta.url);
    const pkg = req.resolve("stwin/package.json");
    return join(dirname(pkg), "bin/stwin.js");
  } catch {
    const sibling = join(ROOT, "..", "stwin", "bin", "stwin.js");
    if (existsSync(sibling)) return sibling;
    throw new Error("stwin not found — run `npm install` from the morning/ directory");
  }
}

/**
 * Child env: strip stray Anthropic API keys so Claude Max/Pro OAuth wins.
 *
 * PATH is the list `which()` searched — this PATH, then beside the running
 * node, then $HOME/.local/bin. executor-ready calls a tool ready when it finds
 * it there; stwin's available() and the participant spawn look on PATH alone.
 * Handing the child the same list makes them one question (audit F259): under
 * launchd's default PATH, `codex` in ~/.local/bin was advertised, claimed, and
 * then refused at handover as "not on PATH".
 *
 * Morning's own credentials stay in morning. `applyMorningServiceEnv`
 * (lib/watch.js) loads SESSIONTWIN_SERVICE_TOKEN — an stsa_ token scoped
 * workspace:read + mission:enqueue — into process.env for the company clock.
 * stwin reads no SESSIONTWIN_* key, and its PARTICIPANT_FORBIDDEN_ENV does not
 * name this one, so leaving it here handed every mission's agent (and every
 * repo test command run through stwinChildEnv) a token that can enqueue its
 * own work. Removed after the merge, so an explicit `env` cannot put it back.
 * SESSIONTWIN_WORKSPACE_ID / SESSIONTWIN_API_BASE are not credentials and stay.
 *
 * SESSIONTWIN_WORKER_TOKEN is the hosted worker's /report bearer. holdHostedToken
 * (lib/hosted.js) moves it out of process.env at start, but any path that puts
 * it back — a service-env refill, an entrypoint that exports it after the
 * hold, an explicit `env` — would hand a mission's agent the credential to
 * report on its own mission (audit morning-control-hosted-token-refill;
 * hand-port of morning f33daf4). It is removed here too, so the child env is
 * the last gate, not the first.
 */
const MORNING_ONLY_ENV = Object.freeze(["SESSIONTWIN_SERVICE_TOKEN", "SESSIONTWIN_WORKER_TOKEN"]);

/**
 * WHAT OF MORNING'S OWN ENVIRONMENT REACHES STWIN — AN ALLOWLIST (audit v2,
 * roadmap item 8: "switch the participant environment from a denylist to an
 * allowlist").
 *
 * Every stwin child gets this environment, and through it the participant
 * (stwin strips only the 17 names on its PARTICIPANT_FORBIDDEN_ENV) and the
 * repository's own test commands (the verifier, `lib/repo-tests.js`,
 * `lib/scan-opportunities.js`) — all code an agent may have written. A
 * denylist passed every secret nobody had named: the founder's
 * AWS_SECRET_ACCESS_KEY, OPENAI_API_KEY and SUPABASE_SERVICE_ROLE_KEY reached
 * the agent. Now a name passes only when it is listed here:
 *
 *   - the names a process needs to run at all (PATH, HOME, locale, temp dir,
 *     terminal), proxies and CA bundles (a proxy URL may itself carry a
 *     password; without it nothing reaches the network), and SSH_AUTH_SOCK (the
 *     socket a governed `git push` signs through — a capability, not a value);
 *   - the executor credentials the participant runs on, by exact name;
 *   - stwin's own configuration (STWIN_*), passed whole: the runtime reads its
 *     key-store and ledger settings there and strips them from the participant;
 *   - configuration families — locale, XDG, morning, Claude Code and Anthropic
 *     settings, git, Node and npm, and toolchain locations (`*_HOME`, `*_ROOT`,
 *     `*_DIR`, `*_PATH`) — except any whose NAME says it holds a secret;
 *   - and the names the founder lists in MORNING_PASS_ENV (comma- or
 *     space-separated), knowingly, for a repository whose tests need one.
 *
 * A NAME CAN HIDE A CREDENTIAL (the verifier's second rejection): NEVER_PASS
 * below is refused whatever lists it, and git configuration — the counted
 * config pairs, git's own GIT_* variables, and the operator's config files —
 * passes by ALLOWLIST (GIT_CONFIG_ALLOWED, GIT_ENV_ALLOWED,
 * `operatorGitConfigFiles`), never by guessing which spelling carries a
 * credential.
 *
 * NOTHING IS DROPPED SILENTLY (stwin CLAUDE.md rule 7): every launch of an
 * agent prints the names it withheld (`withheldEnvLine`, never a value), and
 * `morning doctor` shows them as a warning row.
 *
 * The caller's explicit `env` is not filtered: those are values morning itself
 * chose for this child.
 */
export const PASS_ENV_VAR = "MORNING_PASS_ENV";
const PASS_ENV_NAMES = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "COLORTERM", "LANG", "LANGUAGE", "TZ",
  "TMPDIR", "TMP", "TEMP", "NO_COLOR", "FORCE_COLOR", "CI", "__CF_USER_TEXT_ENCODING",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy",
  "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "SSH_AUTH_SOCK",
  "PYTHONPATH", "VIRTUAL_ENV", "CONDA_PREFIX", "GOPATH", "GOROOT", "GOPROXY", "GOFLAGS",
  // Where Claude Code on Bedrock or Vertex sends the work — routing, not
  // credentials: the region, the named profile, the project, and the PATH of
  // the application-default credentials file. The AWS keys themselves
  // (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN,
  // AWS_BEARER_TOKEN_BEDROCK) open the founder's whole account to the agent,
  // so they stay out unless MORNING_PASS_ENV lists them.
  "AWS_REGION", "AWS_DEFAULT_REGION", "AWS_PROFILE",
  "CLOUD_ML_REGION", "GOOGLE_CLOUD_PROJECT", "GOOGLE_APPLICATION_CREDENTIALS",
  // The executor credentials (lib/hosted.js EXECUTOR_CREDENTIAL_ENVS, and the
  // two Claude Code also reads). The agent cannot run without one. A Claude.ai
  // refresh token is never passed on: Anthropic does not permit a third-party
  // product to collect or intermediate Claude.ai session tokens (legal audit
  // 2026-11-13, L-01), and stwin strips it from the child as well.
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
]);
const PASS_ENV_PREFIXES = Object.freeze(["LC_", "XDG_", "MORNING_", "CLAUDE_", "ANTHROPIC_", "GIT_", "NODE_", "npm_config_", "NPM_CONFIG_", "VERTEX_REGION_"]);
const PASS_ENV_SUFFIXES = Object.freeze(["_HOME", "_ROOT", "_DIR", "_PATH"]);
/**
 * A name that says it holds a secret. Refused inside every family above.
 *
 * Substrings, all of them, with exactly two carve-outs, because a compound is
 * the common spelling of a secret (MORNING_BASICAUTH, ANTHROPIC_AUTHKEY,
 * GIT_PROXYAUTH, MORNING_GHPAT, MORNING_DBPWD) and a word match let those
 * through (second verifier round):
 *   · AUTH, except AUTHOR — GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL and
 *     GIT_AUTHOR_DATE are the git identity, and withheld they failed the
 *     agent's `git commit` (verifier attack A3). AUTHORIZATION is still AUTH.
 *   · PAT and PWD only where a word ENDS, and PAT not as COMPAT — so PATH,
 *     PATTERN and NODE_COMPAT pass, and GIT_PAT, MORNING_GHPAT, DB_PWD do not.
 * The ledger's names (lib/ledger.js namesASecret) are here too: passphrase,
 * and the signing, hmac, encryption, master, deploy, ssh and account
 * keys.
 *
 * Third verifier round: PASS where a name ENDS (MORNING_DB_PASS, GIT_PASS,
 * GIT_ASKPASS — a password helper git runs — but not MORNING_PASS_ENV), and
 * PRIVKEY, JWT, BEARER and the stripe and webhook keys.
 *
 * Fourth verifier round: a word ends at `_` or a digit as well as at the end
 * of the name, so a qualifier after it hides nothing — MORNING_DB_PASS_PROD,
 * GIT_PASS_2, MORNING_GH_PAT2 reached the agent. PASS is not BYPASS or
 * COMPASS, and MORNING_PASS_ENV (the list of names to pass) is not one.
 */
const SECRET_ENV_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|PRIVATE|PRIV_?KEY|CREDENTIAL|COOKIE|SESSION|JWT|BEARER|(?:API|ACCESS|SIGNING|HMAC|ENCRYPTION|MASTER|DEPLOY|SSH|ACCOUNT|STRIPE|WEBHOOK)_?KEY|AUTH(?!OR(?!I[SZ]))|(?<!COM)PAT(?=_|\d|$)|PWD(?=_|\d|$)|(?<!BY|COM)PASS(?!_ENV$)(?=_|\d|$)/i;

/**
 * Refused whatever family or list would pass them: a credential whose NAME
 * says nothing.
 *   - MORNING_LICENSE — morning's own `morn_` license key.
 *   - GIT_CONFIG_PARAMETERS — `git -c` config, serialised; it carries
 *     `http.extraheader=Authorization: Bearer …` as readily as anything else,
 *     and unlike the counted form below it cannot be filtered pair by pair.
 *   - the authority stwin hands ITS OWN participant at each launch: the
 *     supervisor channel (an address and the secret that makes it answer)
 *     and the lease generation. In morning's environment they belong to
 *     whatever launched morning; stwin assigns or clears them for its own
 *     participant (src/participant.js LAUNCH_SCOPED_CONTROLS,
 *     CHANNEL_SCOPED_CONTROLS), and no other stwin child — the verifier, a
 *     repository's own test command — should present them either.
 */
const NEVER_PASS = new Set([
  "MORNING_LICENSE",
  "GIT_CONFIG_PARAMETERS",
  "STWIN_PARTICIPANT_CHANNEL", "STWIN_PARTICIPANT_CHANNEL_TOKEN", "STWIN_FENCING_TOKEN",
]);

/** git's counted config pairs (`GIT_CONFIG_COUNT`, `_KEY_n`, `_VALUE_n`): passed by `gitConfigPairs`, never by name. */
const GIT_CONFIG_PAIR = /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/;
/**
 * GIT CONFIGURATION REACHES THE AGENT BY ALLOWLIST, NOT DENYLIST (CTO
 * decision, audit v2 M8, fifth round).
 *
 * Four verifier rounds each found a new spelling of a credential the old
 * denylist did not know — an `extraHeader` with no bearer in it, a token in a
 * `url.<base>.insteadOf` KEY, a percent-encoded `@`, `sshpass -P <prompt>`,
 * `expect` typing a password into ssh, `credential.helper=store`. A denylist
 * can only lose that race. So a counted config pair (`GIT_CONFIG_KEY_n` /
 * `GIT_CONFIG_VALUE_n`) reaches a stwin child only when its key is one of the
 * small set below — what an agent's own `git add`, `git commit`, `git pull`
 * and `git merge` need — and its value has the shape that key takes. Each
 * value pattern is closed (a boolean, an enum, a ref name) except the four
 * free-text keys (user.name, user.email, safe.directory and nothing else),
 * and none of these keys names a program git would run.
 *
 * Everything else is withheld: credential.*, url.*, http.*, core.sshCommand,
 * core.askPass, core.editor, core.pager, core.hooksPath, core.fsmonitor,
 * gpg.*, include.*, diff and merge drivers, aliases, filters — whatever key a
 * later git adds. Each withheld pair is NAMED (`git config <key>`, its URL
 * userinfo masked) on the launch line, in `morning doctor`, and on the
 * mission's receipt; its value is never printed.
 *
 * Keys are matched lower-cased and whole: git's section and variable names are
 * case-insensitive, and none of these keys has a subsection — so
 * `user.<anything>.name` or `merge.<driver>.driver` is not `user.name`.
 *
 * RULE 11 — what input makes this stop being a check? A key that is not a
 * string, or a value that is not one: the pair is skipped (passed nowhere). A
 * value pattern that matches anything would turn a key into a channel, so the
 * free-text ones still refuse a newline, a NUL, and (`valueCarriesCredential`)
 * any value with a credential's shape.
 */
const BOOL = String.raw`true|false|yes|no|on|off|1|0`;
const oneOf = (...words) => new RegExp(`^(?:${words.join("|")})$`, "i");
const FREE_TEXT = /^[^\0\r\n]{0,256}$/;
export const GIT_CONFIG_ALLOWED = Object.freeze(new Map([
  // Identity — the agent's commits need it (verifier attack A3 on the env twins).
  ["user.name", FREE_TEXT],
  ["user.email", FREE_TEXT],
  ["user.useconfigonly", oneOf(BOOL)],
  // Line endings and the work tree's file system.
  ["core.autocrlf", oneOf(BOOL, "input")],
  ["core.eol", oneOf("lf", "crlf", "native")],
  ["core.safecrlf", oneOf(BOOL, "warn")],
  ["core.filemode", oneOf(BOOL)],
  ["core.ignorecase", oneOf(BOOL)],
  ["core.symlinks", oneOf(BOOL)],
  ["core.precomposeunicode", oneOf(BOOL)],
  ["core.quotepath", oneOf(BOOL)],
  ["init.defaultbranch", /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/],
  // Commit, pull, merge, rebase and push style — none takes a command. Not
  // `pull.rebase=interactive`: that opens an editor.
  ["commit.cleanup", oneOf("strip", "whitespace", "verbatim", "scissors", "default")],
  ["commit.status", oneOf(BOOL)],
  ["commit.verbose", oneOf(BOOL, String.raw`\d{1,2}`)],
  ["pull.rebase", oneOf(BOOL, "merges")],
  ["pull.ff", oneOf(BOOL, "only")],
  ["merge.ff", oneOf(BOOL, "only")],
  ["merge.conflictstyle", oneOf("merge", "diff3", "zdiff3")],
  ["rebase.autosquash", oneOf(BOOL)],
  ["rebase.autostash", oneOf(BOOL)],
  ["fetch.prune", oneOf(BOOL)],
  ["push.default", oneOf("nothing", "current", "upstream", "tracking", "simple", "matching")],
  ["push.autosetupremote", oneOf(BOOL)],
  // A host or container marks the repository safe this way (deploy/README.md).
  ["safe.directory", FREE_TEXT],
]));

/** Is this counted config pair one the allowlist passes? */
function gitPairAllowed(key, value) {
  const shape = GIT_CONFIG_ALLOWED.get(String(key).toLowerCase());
  return Boolean(shape) && shape.test(value) && !valueCarriesCredential(value);
}

/**
 * git's own environment names — the same allowlist, applied to git
 * configuration that arrives as a variable instead of a pair.
 * `GIT_SSH_COMMAND` is core.sshCommand, `GIT_ASKPASS` core.askPass,
 * `GIT_EDITOR` core.editor, `GIT_EXTERNAL_DIFF` a diff driver; `GIT_DIR`,
 * `GIT_WORK_TREE` and `GIT_INDEX_FILE` point the agent's git at another
 * repository, and `GIT_TRACE_CURL` writes its auth headers to a file. A name
 * git reads passes only when it is in GIT_ENV_ALLOWED; every other name git
 * reads is withheld, by name, whatever its value.
 *
 * "A name git reads" is git's vocabulary: the GIT_* names in the git 2.43
 * binary and its remote helpers (`strings $(which git) | grep '^GIT_'`), and
 * the prefixes those names share, so a variable a later git adds under one of
 * them is git's too. A GIT_* name outside that vocabulary (GIT_AUTHORS_FILE,
 * GIT_PATTERN_DIR — names a tool other than git reads) is judged by the
 * family rule like any other.
 *
 * The config FILES are the same allowlist (sixth round). GIT_CONFIG_GLOBAL,
 * GIT_CONFIG_SYSTEM and GIT_CONFIG_NOSYSTEM are not passed on; morning SETS
 * them for every child (`GIT_CONFIG_FILE_ENV`, `agentGitConfigFile`). The
 * round-five comment here said withholding GIT_CONFIG_GLOBAL "changes no
 * exposure" because git would read the same files through HOME. The verifier
 * measured that false: a CI file named only by GIT_CONFIG_GLOBAL, carrying
 * `credential.helper = "!f(){ echo password=…; }; f"`, reached the agent's
 * git with an empty withheld list, and $XDG_CONFIG_HOME/git/config carried
 * an `http.extraheader` the same way. Now git in a stwin child reads exactly
 * one operator file: a copy morning writes of the allowlisted entries of the
 * operator's system and global configuration (wherever git found them — the
 * system file, GIT_CONFIG_GLOBAL, ~/.gitconfig, $XDG_CONFIG_HOME/git/config,
 * and anything they include), with GIT_CONFIG_NOSYSTEM=1. Every other entry
 * is withheld and named like a withheld pair.
 */
const GIT_ENV_ALLOWED = new Set([
  "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_AUTHOR_DATE",
  "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_COMMITTER_DATE",
  "GIT_TERMINAL_PROMPT", "GIT_OPTIONAL_LOCKS", "GIT_DEFAULT_HASH", "GIT_FLUSH", "GIT_PROGRESS_DELAY",
  "GIT_MERGE_VERBOSITY", "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS",
  // CA bundles, as SSL_CERT_FILE is: a path to read, no program.
  "GIT_SSL_CAINFO", "GIT_SSL_CAPATH",
]);
/**
 * Where git finds its config FILES. Never passed on from morning's
 * environment and never reported withheld: morning sets all of them for every
 * child — GIT_CONFIG_GLOBAL to the allowlisted copy (or /dev/null),
 * GIT_CONFIG_NOSYSTEM to 1 — and the entries those files held are reported
 * one key at a time instead.
 */
const GIT_CONFIG_FILE_ENV = new Set(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"]);
/**
 * Names outside GIT_* that git, or the ssh it starts, reads to choose a
 * program: the askpass ssh runs (SSH_ASKPASS, and SSH_ASKPASS_REQUIRE, which
 * says when), and the editor and pager git falls back to. None is on the
 * allowlist; listed here so the receipt names them with the rest of the git
 * configuration the agent did not get (round-five verifier: SSH_ASKPASS was
 * withheld but only on the launch line).
 */
const GIT_READS_PROGRAM_ENV = new Set(["SSH_ASKPASS", "SSH_ASKPASS_REQUIRE", "EDITOR", "VISUAL", "PAGER"]);
const GIT_OWN_ENV = new Set([
  "GIT_ALLOC_LIMIT", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_ASKPASS", "GIT_AUTHOR_IDENT", "GIT_BASENAME_FACTOR",
  "GIT_CEILING_DIRECTORIES", "GIT_CHERRY_PICK_HELP", "GIT_COMMITTER_IDENT", "GIT_COMMON_DIR", "GIT_DEFAULT_BRANCH",
  "GIT_DEFAULT_REF_FORMAT", "GIT_DIR", "GIT_DISABLE_UNTRACKED_CACHE", "GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_EDITOR",
  "GIT_EXEC_PATH", "GIT_EXTERNAL_DIFF", "GIT_FORCE_THREADS", "GIT_FORCE_UNTRACKED_CACHE", "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE", "GIT_MAN_VIEWER", "GIT_MMAP_LIMIT", "GIT_NAMESPACE", "GIT_NO_LAZY_FETCH",
  "GIT_NO_REPLACE_OBJECTS", "GIT_OBJECT_DIRECTORY", "GIT_OVERRIDE_VIRTUAL_HOST", "GIT_PREFIX",
  "GIT_PRINT_SHA1_ELLIPSIS", "GIT_QUARANTINE_PATH", "GIT_REDACT_COOKIES", "GIT_REFLOG_ACTION", "GIT_REF_PARANOIA",
  "GIT_REPLACE_REF_BASE", "GIT_SEQUENCE_EDITOR", "GIT_SHALLOW_FILE", "GIT_SHELL_PATH", "GIT_SMART_HTTP",
  "GIT_TEMPLATE_DIR", "GIT_TEXTDOMAINDIR", "GIT_USER_AGENT", "GIT_WORK_TREE", "GIT_ADVICE",
]);
const GIT_OWN_ENV_PREFIX = /^GIT_(?:TRACE|TEST_|SSH|SSL_|PROXY|HTTP_|CURL_|DIFF|CONFIG|ATTR_|NOTES_|EXT_|MERGE|PAGER|INDEX_|COMMIT_GRAPH|ALLOW_|PROTOCOL|PUSH_OPTION|TRANSPORT_|TRANSLOOP_)/;
/** Is `name` git configuration git reads from the environment, and not one the allowlist passes? */
function gitEnvWithheld(name) {
  if (GIT_ENV_ALLOWED.has(name) || GIT_CONFIG_FILE_ENV.has(name)) return false;
  return GIT_OWN_ENV.has(name) || GIT_OWN_ENV_PREFIX.test(name);
}

/**
 * URL userinfo that is a credential: a password (`user:secret@`, its `:` as
 * written or percent-encoded), or any userinfo on http(s) or ftp, where a
 * token rides as the user name (`https://ghp_…@github.com`). An ssh user name
 * (`ssh://git@github.com`) is not one.
 *
 * The scheme is read as what ENDS before `://`: in a git key the URL follows a
 * dot (`url.https://tok@host/.insteadOf`), and the scheme pattern takes
 * `url.https` whole — so a token-only userinfo in an insteadOf KEY reached the
 * agent (third verifier round).
 *
 * The userinfo runs to the LAST `@` before the path, not the first: a raw `@`
 * in a user name (`ssh://me@corp.com:<pw>@host`) hid the password after it.
 * And a user, a `:` and then an `@` anywhere before the next space is a
 * password even when it holds a `/` (`https://user:<pw/with/slash>@host`) —
 * read wider than any parser would, because a pair dropped in error costs a
 * line in the launch output and a pair passed in error costs the secret
 * (fourth verifier round).
 */
function urlCredentialIn(text) {
  for (const m of String(text).matchAll(/([a-z][a-z0-9+.-]*):\/\/([^/\s]*)@/gi)) {
    // `git+https://tok@…` is https underneath: a package manager strips the prefix.
    if (/[:]|%3a/i.test(m[2]) || /(?:^|[+.])(?:https?|ftps?)$/i.test(m[1])) return true;
  }
  return /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:[^\s@]*@/i.test(String(text));
}

/**
 * A command line that carries a password: sshpass anywhere in it (its
 * password rides in its own argv, or in the environment it was handed),
 * plink's `-pw`, or a flag that says password (`--password x`, `-pass x`,
 * `--passwd=x`). `-o PasswordAuthentication=no` is an option VALUE, not a
 * flag, and `--password-file <path>` names a file — neither is one. Third
 * verifier round: `core.sshCommand=sshpass -P assword -p <secret> ssh` reached
 * the agent because the masker's sshpass row read the prompt as the command.
 */
const COMMAND_PASSWORD = /\bsshpass\b|(?:^|[\s"'=])-pw(?=[\s"'=]|$)|(?:^|[\s"'=])--?[A-Za-z0-9-]*?(?:pass(?:word|wd|phrase)?|pwd)(?=[\s"'=]|$)/i;
function commandCarriesPassword(text) {
  return COMMAND_PASSWORD.test(String(text));
}

/**
 * A value that carries a credential by its content: URL userinfo, a password
 * on a command line, or any shape the close's masker (`redactSecrets`) would
 * mask — a known token prefix, a bearer, `access_token=` in a query.
 *
 * Since the fifth round this judges VALUES only, and only where a value is
 * passed by a family or by an allowlisted key's free text: a family env value
 * (`MORNING_DATABASE_URL`), and user.name, user.email or safe.directory. No
 * git key, and no git variable, reaches the agent because this said "clean":
 * the allowlist decides those, and this is a second refusal on top of it.
 */
function valueCarriesCredential(value) {
  return urlCredentialIn(value) || commandCarriesPassword(value) || redactSecrets(value) !== value;
}

/**
 * The operator's counted git config pairs, split into the ones a stwin child
 * may have (`gitPairAllowed`: the allowlist above) and the ones it may not —
 * every other pair, whatever it holds. Only indices git itself would read
 * (below GIT_CONFIG_COUNT) and only complete pairs; anything else — a count
 * that is not a number, a key with no value — passes nothing.
 */
function gitConfigPairs(env) {
  const count = Number.parseInt(String(env?.GIT_CONFIG_COUNT ?? ""), 10);
  const kept = [];
  const dropped = [];
  if (!(count > 0)) return { kept, dropped };
  const indices = Object.keys(env)
    .map((k) => /^GIT_CONFIG_KEY_(\d+)$/.exec(k)?.[1])
    .filter((i) => i !== undefined && Number(i) < count)
    .map(Number)
    .sort((a, b) => a - b);
  for (const i of indices) {
    const key = env[`GIT_CONFIG_KEY_${i}`];
    const value = env[`GIT_CONFIG_VALUE_${i}`];
    if (typeof key !== "string" || typeof value !== "string") continue;
    (gitPairAllowed(key, value) ? kept : dropped).push([key, value]);
  }
  return { kept, dropped };
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });
const LOSSY_UTF8 = new TextDecoder("utf-8");
/**
 * Said, as a withheld name, when the operator's config files could not be
 * listed: none of their entries was handed over, and what they held is unknown.
 */
export const GIT_CONFIG_FILES_UNREAD = "git config — the operator's config files could not be read, so none of them was handed over";

/**
 * The operator's git config FILES, split as the counted pairs are: the
 * entries git reads at system and global scope in `repo` (`configListing`,
 * lib/git.js — include.path and includeIf followed, includeIf judged against
 * this repository) whose key and value the allowlist passes (`gitPairAllowed`),
 * and the keys of every other one. Read under `env` as a child would read it:
 * without the counted pairs and GIT_CONFIG_PARAMETERS (command scope, judged
 * on their own) and without any git variable the allowlist withholds
 * (GIT_DIR and the like point git elsewhere; the child never gets them).
 *
 * RULE 11 — what input makes this stop being a check? A listing git refuses
 * (a malformed file, an include it cannot read, no git), a `repo` that is not
 * a directory, an entry that is not UTF-8. The first comes back `unread`, and
 * the caller hands over NO file entry; a missing repo is listed from `/`
 * (includeIf gitdir then matches nothing — fewer entries, never more); an
 * entry that is not UTF-8 is withheld.
 *
 * @returns {{kept: [string, string][], dropped: string[], unread: boolean}}
 */
function operatorGitConfigFiles(env, repo) {
  const readEnv = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (v === undefined || GIT_CONFIG_PAIR.test(k) || k === "GIT_CONFIG_PARAMETERS" || gitEnvWithheld(k)) continue;
    readEnv[k] = v;
  }
  let dir = "/";
  try {
    if (repo && statSync(repo).isDirectory()) dir = repo;
  } catch { /* listed from / */ }
  let listing;
  try {
    listing = configListing(dir, { env: readEnv });
  } catch {
    return { kept: [], dropped: [], unread: true };
  }
  const kept = [];
  const dropped = [];
  // `<scope>\0<key>\n<value>\0` per entry; a key never holds a newline.
  let at = 0;
  while (at < listing.length) {
    const z1 = listing.indexOf(0, at);
    if (z1 === -1) break;
    let z2 = listing.indexOf(0, z1 + 1);
    if (z2 === -1) z2 = listing.length;
    const scope = listing.subarray(at, z1).toString("latin1");
    const entry = listing.subarray(z1 + 1, z2);
    at = z2 + 1;
    if (scope !== "system" && scope !== "global") continue;
    let text;
    try {
      text = STRICT_UTF8.decode(entry);
    } catch {
      const lossy = LOSSY_UTF8.decode(entry);
      dropped.push(lossy.split("\n")[0]);
      continue;
    }
    const nl = text.indexOf("\n");
    // A key with no `=` lists with no newline: a valueless entry. Withheld —
    // no allowlisted shape is the empty string.
    const key = nl === -1 ? text : text.slice(0, nl);
    const value = nl === -1 ? null : text.slice(nl + 1);
    if (value !== null && gitPairAllowed(key, value)) kept.push([key.toLowerCase(), value]);
    else dropped.push(key);
  }
  return { kept, dropped, unread: false };
}

/** A value as git config reads it back byte for byte: quoted, `\` and `"` escaped. */
function gitConfigQuoted(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\t/g, "\\t")}"`;
}

/**
 * The text of a config file holding exactly `entries`, in order. Only a key
 * of the allowlist's shape — `section.variable`, no subsection — can be
 * written this way; any other throws, and the child then gets no operator
 * file at all (`agentGitConfigEnv`), never a file git refuses to parse.
 */
export function agentGitConfigText(entries) {
  return entries.map(([key, value]) => {
    if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/i.test(key)) throw new Error(`not an allowlisted key shape: ${JSON.stringify(key)}`);
    const dot = key.indexOf(".");
    return `[${key.slice(0, dot)}]\n\t${key.slice(dot + 1)} = ${gitConfigQuoted(value)}\n`;
  }).join("");
}

/** Directories this process made for the agent's config copies; removed when it exits. */
const AGENT_GIT_DIRS = new Set();
let agentGitDir = null;

/**
 * Write `text` where a stwin child's git will read it as its global config,
 * and return the path. One private directory per process (mkdtemp, mode
 * 0700), one file per distinct content (named by its sha256, mode 0600),
 * re-made if anything removed it while morning ran (a long watch outlives a
 * temp cleaner). Removed when this process exits. Throws when it cannot write.
 */
function agentGitConfigFile(text) {
  if (!agentGitDir || !existsSync(agentGitDir)) {
    agentGitDir = mkdtempSync(join(tmpdir(), "morning-agent-git-"));
    if (!AGENT_GIT_DIRS.size) {
      process.once("exit", () => {
        for (const d of AGENT_GIT_DIRS) {
          try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort at exit */ }
        }
      });
    }
    AGENT_GIT_DIRS.add(agentGitDir);
  }
  const path = join(agentGitDir, `gitconfig-${createHash("sha256").update(text).digest("hex").slice(0, 16)}`);
  if (!existsSync(path)) {
    const staged = `${path}.${process.pid}.tmp`;
    writeFileSync(staged, text, { mode: 0o600 });
    renameSync(staged, path);
  }
  return path;
}

/** This process's cwd, or null when it was deleted (process.cwd() throws then). */
function cwdOrNull() {
  try { return process.cwd(); } catch { return null; }
}

/** The names MORNING_PASS_ENV lists. */
function foundersPassNames(env) {
  return new Set(String(env?.[PASS_ENV_VAR] ?? "").split(/[\s,]+/).filter(Boolean));
}

/**
 * Does `name` from morning's own environment reach a stwin child? With a
 * `value`, a name passed only by its FAMILY is also judged by what it holds
 * (third verifier round): `MORNING_DATABASE_URL=postgres://u:<pw>@h` says
 * nothing in its name. git's own names are the allowlist's (`gitEnvWithheld`):
 * `GIT_SSH_COMMAND` is withheld whatever it holds, as core.sshCommand is. A name
 * listed by name — the fixed list, or the founder's MORNING_PASS_ENV — passes
 * whatever it holds: the proxies may carry a password by design, and a listed
 * name was listed knowingly.
 */
export function passesToChild(name, passNames = foundersPassNames(process.env), value = undefined) {
  if (NEVER_PASS.has(name) || GIT_CONFIG_PAIR.test(name) || GIT_CONFIG_FILE_ENV.has(name)) return false;
  if (PASS_ENV_NAMES.has(name) || passNames.has(name)) return true;
  if (name.startsWith("STWIN_")) return true;
  // git configuration as a variable: the allowlist, before the family rule
  // (GIT_EXEC_PATH and GIT_TEMPLATE_DIR end in _PATH and _DIR).
  if (gitEnvWithheld(name)) return false;
  const family = PASS_ENV_PREFIXES.some((p) => name.startsWith(p)) || PASS_ENV_SUFFIXES.some((s) => name.endsWith(s));
  if (!family || SECRET_ENV_NAME.test(name)) return false;
  // Only a family name reaches here: a listed name and STWIN_* returned above.
  return !(typeof value === "string" && valueCarriesCredential(value));
}

/**
 * The part of `env` a stwin child may inherit — and no operator config FILE:
 * GIT_CONFIG_GLOBAL=/dev/null and GIT_CONFIG_NOSYSTEM=1, so git reads neither
 * ~/.gitconfig, $XDG_CONFIG_HOME/git/config, a GIT_CONFIG_GLOBAL file nor the
 * system file. A child of `stwin` gets the allowlisted copy of those files in
 * place of /dev/null (`childEnv`); a child that gets only this (the planner,
 * lib/claude-print.js) gets none of them.
 */
export function allowedChildEnv(env = process.env) {
  const passNames = foundersPassNames(env);
  const out = Object.fromEntries(Object.entries(env).filter(([k, v]) => v !== undefined && passesToChild(k, passNames, v)));
  out.GIT_CONFIG_GLOBAL = "/dev/null";
  out.GIT_CONFIG_NOSYSTEM = "1";
  const { kept } = gitConfigPairs(env);
  if (kept.length) {
    out.GIT_CONFIG_COUNT = String(kept.length);
    kept.forEach(([key, value], i) => {
      out[`GIT_CONFIG_KEY_${i}`] = key;
      out[`GIT_CONFIG_VALUE_${i}`] = value;
    });
  }
  return out;
}

/** Names a shell sets for itself; withholding them is not news. */
const SHELL_BOOKKEEPING = new Set(["PWD", "OLDPWD", "SHLVL", "_"]);

/**
 * What of `env` a stwin child does NOT get — names, and `git config <key>` for
 * a dropped config pair; never a value. `explicit` is the env morning itself
 * hands this child, which passes whatever it is called.
 */
export function withheldFromChild(env = process.env, explicit = {}, { repo = null, gitConfigFiles = true } = {}) {
  const passNames = foundersPassNames(env);
  const names = Object.keys(env)
    .filter((k) => env[k] !== undefined && !(k in explicit) && !SHELL_BOOKKEEPING.has(k)
      && !GIT_CONFIG_PAIR.test(k) && !GIT_CONFIG_FILE_ENV.has(k) && !passesToChild(k, passNames, env[k]))
    .sort();
  const keys = gitConfigPairs(env).dropped.map(([key]) => key);
  let unread = false;
  // The config files, unless morning's own explicit env chose them for this
  // child, or the caller may not spawn git (the watch hot path, lib/doctor.js).
  if (gitConfigFiles && !("GIT_CONFIG_GLOBAL" in explicit)) {
    const files = operatorGitConfigFiles(env, repo ?? cwdOrNull());
    keys.push(...files.dropped);
    unread = files.unread;
  }
  const git = [...new Set(keys.map((key) => `git config ${keyWithoutCredential(key)}`))];
  return [...names, ...git, ...(unread ? [GIT_CONFIG_FILES_UNREAD] : [])];
}

/**
 * A dropped pair's key as it may be printed: a key can carry the credential
 * itself (`url.https://oauth2:<token>@gitlab.com/.insteadOf`), and naming it
 * whole printed the token on every launch and in `morning doctor` (third
 * verifier round). The URL's userinfo is masked, and any shape the masker
 * knows.
 *
 * Masked to the LAST `@` in the key, past any `/`: a userinfo with a raw `@`
 * (`url.https://me@corp.com:<tok>@host/.insteadOf`) printed its token after
 * the first one (fourth verifier round). A key with an `@` in its path loses
 * more than its userinfo in the printed line; that line names, it does not
 * configure, and naming too little is the cheaper mistake.
 */
function keyWithoutCredential(key) {
  return redactSecrets(String(key).replace(/(:\/\/)\S*@/g, "$1[redacted]@"));
}

/**
 * The git configuration of `env` a stwin child does NOT get — `git config
 * <key>` for every counted pair outside the allowlist, and every git variable
 * the allowlist withholds. Names only. This is what the mission's receipt
 * records (lib/receipt.js `observed.agent_git_config_withheld`).
 */
export function withheldGitConfig(env = process.env, explicit = {}, { repo = null } = {}) {
  return withheldFromChild(env, explicit, { repo })
    .filter((n) => n.startsWith("git config ") || gitEnvWithheld(n) || GIT_READS_PROGRAM_ENV.has(n));
}

/** One line naming what the agent will not get and how to give it, or null when nothing is withheld. */
export function withheldEnvLine(env = process.env, explicit = {}, { repo = null } = {}) {
  const names = withheldFromChild(env, explicit, { repo });
  if (!names.length) return null;
  return `env: not passed to the agent (${names.length}): ${names.join(", ")}`
    + ` — if it needs one, list it in ${PASS_ENV_VAR} (names only; no value is printed)`;
}

/** `stwin run` and `stwin fleet run` are the calls that launch an agent. */
function launchesAnAgent(args) {
  return args[0] === "run" || (args[0] === "fleet" && args[1] === "run");
}

/** Say, before an agent is launched, what of this environment it will not get. */
function announceWithheld(args, env, repo) {
  if (!launchesAnAgent(args)) return;
  const line = withheldEnvLine(process.env, env, { repo });
  if (line) process.stderr.write(`${line}\n`);
}

function childEnv(repo, env = {}) {
  const merged = {
    ...allowedChildEnv(process.env),
    ...agentGitConfigEnv(process.env, repo),
    STWIN_REPO: repo,
    NO_COLOR: process.env.NO_COLOR || "1",
    // MORNING7 F3: the one directory morning names as grader-owned — its own
    // lib/, which holds typed-verifier.js. stwin grades a machine-owned grader
    // only from a directory the operator names; resolved from this package.
    STWIN_GRADER_ROOTS: MORNING_GRADER_ROOT,
    ...env,
  };
  for (const key of MORNING_ONLY_ENV) delete merged[key];
  merged.PATH = searchDirs(merged).join(":");
  const { env: preferred, stripped, preferredSubscription } = preferClaudeSubscriptionEnv(merged);
  if (preferredSubscription) {
    preferred.STWIN_STRIPPED_ANTHROPIC_API_ENV = stripped.join(",");
  }
  return preferred;
}

/**
 * GIT_CONFIG_GLOBAL for a stwin child: the allowlisted entries of the
 * operator's config files, as a file of their own (`operatorGitConfigFiles`,
 * `agentGitConfigFile`). When the files cannot be read or the copy cannot be
 * written, /dev/null — the agent's git then reads no operator file at all,
 * its own commits may lack an identity, and that is said on stderr: a launch
 * that loses their user.email is louder than one that hands over them
 * credential helper.
 */
function agentGitConfigEnv(env, repo) {
  const files = operatorGitConfigFiles(env, repo);
  if (files.unread) {
    process.stderr.write(`morning: ${GIT_CONFIG_FILES_UNREAD}\n`);
    return { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  }
  try {
    return { GIT_CONFIG_GLOBAL: agentGitConfigFile(agentGitConfigText(files.kept)), GIT_CONFIG_NOSYSTEM: "1" };
  } catch (err) {
    process.stderr.write(`morning: could not write the agent's allowlisted git config (${err?.code || "error"}) — its git reads no operator config file\n`);
    return { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  }
}

/**
 * The environment every stwin child of this process gets — exported so a
 * process that runs stwin's verifier OUTSIDE the stwin CLI (the pre-mission
 * baseline in `lib/repo-tests.js`) measures under the same PATH and the same
 * env rules the verifier inside `stwin run` will grade under.
 */
export function stwinChildEnv(repo, env = {}) {
  return childEnv(repo, env);
}

/**
 * The reason a spawn of stwin failed before stwin ran, in words a person can
 * act on. Node reports a `cwd` that does not exist as ENOENT on the BINARY
 * ("spawnSync …/bin/node ENOENT") — on macOS a cwd that is a file is ENOENT
 * too — so the code alone cannot say which one is missing. The paths are
 * looked at instead: the repo first (a typo in `--repo` is the first-hour
 * case), then the node binary. Without this, both wrappers dropped the error
 * and returned an empty stderr: `morning run --repo <typo>` printed
 * "✗ stopped at init" with no reason, `morning report` printed nothing, and
 * the empty string was the reason a claimed mission sent to Mission Control.
 */
export function describeSpawnError(err, { repo, exe = process.execPath } = {}) {
  const code = err?.code || "spawn error";
  const head = `could not run stwin in ${repo}: ${code}`;
  let st = null;
  try {
    st = statSync(repo);
  } catch {
    st = null;
  }
  if (!st) return `${head} — the directory does not exist; pass --repo <path to your project>`;
  if (!st.isDirectory()) return `${head} — that path is not a directory; pass --repo <path to your project>`;
  if (!existsSync(exe)) return `${head} — the node binary ${exe} was not found; reinstall node or run morning with a node that exists`;
  return `${head} — ${err?.message || String(err)}`;
}

/**
 * WHAT "INHERIT" HANDS A STWIN CHILD (2026-10-25).
 *
 * Under `node --test`, each test file runs in a child whose fd 1 is not a
 * terminal: it is the runner's v8-serialized result channel (NODE_TEST_CONTEXT
 * is "child-v8" there). `stdio: "inherit"` gave that fd to `stwin fleet run`
 * and `stwin run` — another process writing into the middle of a frame stream.
 * Measured: a full stranger suite went red once (1 fail of 2878) with
 * `uncaughtException 'Unable to deserialize cloned data due to invalid or
 * unsupported version.'` on test/a-fleet-close-nobody-accepted-is-not-a-close
 * after every subtest of the file had passed, and a two-file fixture whose
 * test spawns an inheriting writer reproduced the same exception in 2 of 3
 * runs. The stwin lines ("FLEET fi_… — 2/2 streams verified") were in that
 * channel on every run of the file.
 *
 * So inside a test-runner child — and only there: a CLI a test spawns may carry
 * the variable, but its own main module is not a test file — an inherited
 * stdout goes to fd 2, which the runner reads as text. Everywhere else
 * `inherit` is exactly "inherit". Guarded by
 * test/a-child-never-writes-into-the-test-runners-channel.test.js.
 */
export function inheritedStdio({ env = process.env, argv = process.argv } = {}) {
  const main = String(argv?.[1] || "");
  const testChild = env?.NODE_TEST_CONTEXT === "child-v8" && /\.test\.[cm]?js$/.test(main);
  return testChild ? ["inherit", 2, "inherit"] : "inherit";
}

export function stwin(args, { repo = process.cwd(), env = {}, inherit = false } = {}) {
  const bin = stwinBin();
  announceWithheld(args, env, repo);
  const r = spawnSync(process.execPath, [bin, ...args], {
    cwd: repo,
    env: childEnv(repo, env),
    encoding: "utf8",
    stdio: inherit ? inheritedStdio() : "pipe",
  });
  if (r.error) {
    const reason = describeSpawnError(r.error, { repo });
    // Under `inherit` the child owned the terminal and the caller prints
    // nothing of its own — the child never ran, so the reason is written here
    // or not at all.
    if (inherit) process.stderr.write(`${reason}\n`);
    return {
      status: typeof r.status === "number" && r.status !== 0 ? r.status : 1,
      stdout: r.stdout || "",
      stderr: [r.stderr, reason].map((x) => String(x || "").trim()).filter(Boolean).join("\n"),
      ok: false,
    };
  }
  return {
    status: r.status ?? 1,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    ok: r.status === 0,
  };
}

/**
 * Run stwin asynchronously — enables live cloud sync while a mission runs.
 * `bin` is injectable so the abort path can be watched against a stwin that
 * will not die on SIGTERM.
 */
export function stwinAsync(args, { repo = process.cwd(), env = {}, inherit = true, signal = null, bin = stwinBin() } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ status: 130, stdout: "", stderr: "aborted", ok: false, aborted: true });
      return;
    }
    announceWithheld(args, env, repo);
    const child = spawn(process.execPath, [bin, ...args], {
      cwd: repo,
      env: childEnv(repo, env),
      stdio: inherit ? inheritedStdio() : "pipe",
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener?.("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      // Force-kill if child ignores SIGTERM. Decided on exit state, not on
      // `child.killed`: that is true once SIGTERM is SENT, so it never let this
      // fire — and a stwin blocked in a spawnSync verifier cannot run its own
      // SIGTERM handler (audit F219).
      setTimeout(() => {
        try {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, 3_000).unref?.();
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    }
    if (!inherit) {
      child.stdout?.on("data", (d) => { stdout += d; });
      child.stderr?.on("data", (d) => { stderr += d; });
    }
    // A spawn that fails emits `error`, and an unheard `error` crashes morning.
    child.on("error", (err) => {
      const reason = describeSpawnError(err, { repo });
      if (inherit) process.stderr.write(`${reason}\n`);
      const text = [stderr, reason].map((x) => String(x || "").trim()).filter(Boolean).join("\n");
      finish({ status: 1, stdout, stderr: text, ok: false, aborted: Boolean(signal?.aborted) });
    });
    child.on("close", (code) => {
      finish({
        status: signal?.aborted ? 130 : (code ?? 1),
        stdout,
        stderr,
        ok: !signal?.aborted && code === 0,
        aborted: Boolean(signal?.aborted),
      });
    });
  });
}

/** Structured morning report from local ledger (stwin report --json). */
export function stwinReportSnapshot(repo) {
  const r = stwin(["report", "--json"], { repo });
  const raw = (r.stdout || "").trim();
  if (!raw) return null;
  // A non-zero exit that still printed a snapshot is a snapshot. Requiring
  // `r.ok` dropped the head on any report that graded FAIL, and the close
  // then went out with `runtime_snapshot: null` — locally-started CLI
  // landing UNBOUND even though the ledger had a chain.
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
