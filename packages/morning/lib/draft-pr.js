/**
 * A DRAFT PULL REQUEST — ONLY WHEN THE USER ASKED, ONLY AFTER A PASS.
 *
 * The receipt (lib/receipt.js) makes a verdict portable; this puts it where a
 * team reviews work: a DRAFT PR whose body is the receipt. It pushes a branch
 * and talks to GitHub, which are the two things a verified run otherwise never
 * does, so every door is shut by default:
 *
 *   · OPT-IN. Nothing below runs unless the caller passes `optIn: true` —
 *     `morning run --draft-pr` today (`runMission({draftPr})`). Absent, false,
 *     "yes", 1: not asked. No `git push`, no `gh` call — not even `gh auth
 *     status` — happens on any path that was not asked for.
 *   · AFTER A PASS. A receipt whose verdict is not PASS, or whose mission did
 *     not reach COMPLETED, proposes nothing.
 *   · REFUSED, WITH THE REASON, BEFORE ANYTHING LEAVES. No remote, `gh` absent
 *     or not authenticated, a detached HEAD, no commit on top of the base: each
 *     is refused before the push, so a refusal never leaves a stray branch.
 *   · NEVER THE BRANCH THE USER IS ON. The push is `<head commit>:refs/heads/
 *     morning/<mission>` — a new branch named for the mission, at exactly the
 *     commit the receipt names, never forced. The checked-out branch is the
 *     PR's base and is never pushed.
 *   · A DRAFT. `gh pr create --draft`, body from the receipt's own file. A
 *     person still decides whether it is ready for review.
 *
 * `git` and `gh` are injected (`{status, stdout, stderr, error}` runners) so
 * the tests drive a fake `gh` and a throwaway bare remote and never reach a
 * network.
 *
 * NO PROGRAM THE REPOSITORY NAMES RUNS AS THEM. The push runs with them
 * credentials, after the verdict, in a repository the agent could write — and
 * `.git/config` is not on the runtime-protected list. So:
 *
 *   · Every git this file spawns goes through lib/git.js (`{transport: true}`:
 *     this is the one git morning runs that must reach a remote), and every git
 *     `gh` spawns under it (gh shells out to git in the repository) reads the
 *     same hardening from GIT_CONFIG_COUNT/KEY/VALUE (`gitHardeningEnv`) — so
 *     the filters a populated SUBMODULE's own config names are emptied too.
 *     On top of that, `core.hooksPath=/dev/null`, `core.fsmonitor=false`,
 *     `submodule.recurse=false`, `push.recurseSubmodules=no`,
 *     `push.gpgSign=false` and `protocol.ext.allow=never` at command scope,
 *     which outranks every config file (stwin/src/verify.js GIT_NO_PROGRAMS is
 *     the same idea for the verifier). No pre-push, reference-transaction or
 *     other hook runs, from `.git/hooks` or from a directory config names.
 *   · Before anything leaves, the repository's OWN config (scope local or
 *     worktree, include.path followed) is read, and the push is refused with
 *     code `git_failed` when it sets a key that names a program to run or a
 *     place to send the push: core.sshCommand, core.askPass, core.gitProxy,
 *     credential.helper / credential.<url>.helper, remote.<r>.pushurl,
 *     remote.<r>.receivepack, remote.<r>.uploadpack (a push lazily fetches an
 *     object it lacks in a repository that says it is a partial clone),
 *     url.<base>.insteadOf / pushInsteadOf,
 *     protocol.allow / protocol.<name>.allow, filter.<x>.clean / smudge /
 *     process, and the TLS keys with no safe value to put back:
 *     http.sslCAInfo / sslCAPath / sslCert / sslKey / sslBackend / sslVersion
 *     / sslCipherList / extraHeader / curloptResolve / proxyAuthMethod /
 *     proxySSL* / emptyAuth / cookieFile (and their http.<url>. forms),
 *     remote.<r>.proxyAuthMethod. A proxy the repository sets (http.proxy,
 *     http.<url>.proxy, remote.<r>.proxy) and any sslVerify are not refused:
 *     lib/git.js `{transport: true}` pins `http.sslVerify=true` and puts each
 *     back to their own value (audit morning-run-1). Their own (system, global) config is honoured — their credential
 *     helper is how the push authenticates. `git_failed` and not a new code:
 *     the code is a closed word the plane's CHECK also holds.
 *   · NOT closed: a remote whose URL is a local path runs that repository's
 *     own receive-side hooks — measured, git 2.50.1: a bare remote's
 *     pre-receive ran under `-c core.hooksPath=/dev/null` — and `remote.<r>.url` itself is not refused — it is the one
 *     key every remote has, and nothing here can tell their URL from a planted one.
 *     The injected `git` seam is not given the `-c` prefix (tests read its argv);
 *     the config refusal runs through it all the same.
 */
import { spawnSync } from "node:child_process";
import { gitHardeningEnv, spawnGit } from "./git.js";
import { writeReceipt } from "./receipt.js";

const QUIET_ENV = { GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" };

/** Command-scope config every git spawned from here (or under gh) runs with. */
export const GIT_NO_PROGRAMS = Object.freeze([
  ["core.hooksPath", "/dev/null"],
  ["core.fsmonitor", "false"],
  ["submodule.recurse", "false"],
  ["push.recurseSubmodules", "no"],
  ["push.gpgSign", "false"],
  ["protocol.ext.allow", "never"],
]);

/**
 * The repository-scope keys that refuse the push. Matched case-insensitively
 * against git's canonical key (section and name lower-case, subsection as
 * written).
 */
const REPO_PROGRAM_KEYS = [
  /^core\.(sshcommand|askpass|gitproxy)$/i,
  /^credential\.(.+\.)?helper$/is,
  /^remote\..+\.(pushurl|receivepack|uploadpack)$/is,
  /^url\..+\.(insteadof|pushinsteadof)$/is,
  /^protocol\.(.+\.)?allow$/is,
  /^filter\..+\.(clean|smudge|process)$/is,
  // A weaker check on where the push lands, with no value lib/git.js could
  // safely put back: a planted CA or client certificate, a resolve override,
  // a header, a cookie file, a TLS version or cipher list (audit
  // morning-run-1). http.<url>.* outranks any command-scope pin, so the
  // URL-scoped forms are refused too. The proxy keys and sslVerify are not
  // here: lib/git.js `{transport: true}` puts those back to their own values.
  /^http\.(.+\.)?(sslcainfo|sslcapath|sslcert|sslkey|sslcertpasswordprotected|sslbackend|sslversion|sslcipherlist|extraheader|curloptresolve|proxyauthmethod|proxysslcert|proxysslkey|proxysslcainfo|emptyauth|cookiefile)$/is,
  /^remote\..+\.proxyauthmethod$/is,
];
const PARTICIPANT_SCOPES = new Set(["local", "worktree"]);

/** GIT_NO_PROGRAMS as GIT_CONFIG_* variables, after any the environment already holds. */
function noProgramsEnv(base) {
  const n0 = Number.parseInt(base.GIT_CONFIG_COUNT || "0", 10);
  const start = Number.isInteger(n0) && n0 > 0 ? n0 : 0;
  const env = { GIT_CONFIG_COUNT: String(start + GIT_NO_PROGRAMS.length) };
  GIT_NO_PROGRAMS.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${start + i}`] = k;
    env[`GIT_CONFIG_VALUE_${start + i}`] = v;
  });
  return env;
}

const SPAWN = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 };
const childEnv = () => ({ ...process.env, ...QUIET_ENV, ...noProgramsEnv(process.env) });
const answer = (r) => ({ status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", error: r.error || null });

/** git in `repo`, through lib/git.js, with the push-scope overrides. */
function gitRunner(repo) {
  const prefix = GIT_NO_PROGRAMS.flatMap(([k, v]) => ["-c", `${k}=${v}`]);
  return (args) => answer(spawnGit(repo, [...prefix, ...args], { ...SPAWN, env: childEnv(), transport: true }));
}

/** gh in `repo`; every git it spawns there reads lib/git.js's hardening for `repo`. */
function ghRunner(repo) {
  return (args) => {
    let env;
    try {
      env = gitHardeningEnv(repo, childEnv(), { transport: true });
    } catch (error) {
      return answer({ status: null, error });
    }
    return answer(spawnSync("gh", args, { ...SPAWN, cwd: repo, env }));
  };
}

function firstLine(s) {
  return String(s || "").trim().split("\n").find(Boolean)?.slice(0, 300) || "";
}

/**
 * The keys in REPO_PROGRAM_KEYS that the repository's own config sets, or
 * `{error}` when the config cannot be read. With `-z --show-scope` every entry
 * is `<scope>\0<key>\n<value>\0` (git 2.50.1); an included file is reported
 * under the scope that included it. Values are never returned — a credential
 * helper line can carry a secret.
 */
export function repoProgramKeys(runGit) {
  const r = runGit(["config", "--show-scope", "-z", "--list"]);
  if (r.error || r.status !== 0) {
    return { error: firstLine(r.stderr) || r.error?.message || `exit ${r.status}` };
  }
  const keys = [];
  const fields = String(r.stdout || "").split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i];
    const entry = fields[i + 1];
    const nl = entry.indexOf("\n");
    const key = nl === -1 ? entry : entry.slice(0, nl);
    if (!PARTICIPANT_SCOPES.has(scope)) continue;
    if (REPO_PROGRAM_KEYS.some((re) => re.test(key)) && !keys.includes(key)) keys.push(key);
  }
  return { keys };
}

/** `morning/<mission>`, safe as a git ref component. */
export function missionBranch(receipt) {
  const id = String(receipt?.mission?.local_id || receipt?.observed?.cloud_mission_id || "")
    .toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60);
  return id ? `morning/${id}` : null;
}

export function draftPrTitle(receipt) {
  const goal = String(receipt?.mission?.goal || "verified mission").replace(/\s+/g, " ").trim();
  const t = `morning: ${goal}`;
  return t.length > 72 ? `${t.slice(0, 71)}…` : t;
}

/**
 * A refusal carries a CODE beside its sentence. The sentence is for the person
 * at this terminal; the code is the closed word the plane stores
 * (`DRAFT_PR_OUTCOME_REASONS`, and the CHECK on `missions.draft_pr_outcome`).
 */
function refused(code, reason, extra = {}) {
  return { attempted: true, ok: false, refused: true, code, reason, pushed: false, ...extra };
}

/**
 * @param {object} o
 * @param {string} o.repo
 * @param {boolean} o.optIn       only `true` is a yes
 * @param {object|null} o.receipt the receipt written for this mission
 * @param {string|null} o.bodyFile the receipt's markdown file — the PR body
 * @param {Function} [o.git]       (args) => {status, stdout, stderr, error}
 * @param {Function} [o.gh]        (args) => {status, stdout, stderr, error}
 */
export function openDraftPr({ repo, optIn, receipt, bodyFile, git = null, gh = null } = {}) {
  if (optIn !== true) {
    return { attempted: false, ok: false, reason: "not asked for — a draft PR is opt-in (morning run --draft-pr)" };
  }
  const runGit = git || gitRunner(repo);
  const runGh = gh || ghRunner(repo);

  if (!receipt) return refused("no_receipt", "no receipt was written for this mission, so there is nothing to put in a PR body");
  if (receipt.verdict?.word !== "PASS" || receipt.verdict?.mission_status !== "completed") {
    return refused("not_passed", `the mission did not PASS and complete (verdict ${receipt.verdict?.label ?? "none"}, `
      + `mission ${receipt.verdict?.mission_status ?? "unknown"}) — a draft PR is opened only after a PASS`);
  }
  if (!bodyFile) return refused("no_receipt", "the receipt's markdown file is missing, so there is no PR body");
  const head = receipt.commits?.head;
  if (!head) return refused("no_receipt", "the head commit could not be read, so there is no commit to push");
  if (head === receipt.commits?.base) {
    return refused("nothing_to_propose", "the mission left no commit on top of its base commit — there is nothing to propose");
  }
  const branch = missionBranch(receipt);
  if (!branch) return refused("no_receipt", "the receipt names no mission id to name a branch after");

  const remotes = runGit(["remote"]);
  if (remotes.error || remotes.status !== 0) {
    return refused("git_failed", `git could not list this repository's remotes: ${firstLine(remotes.stderr) || remotes.error?.message || `exit ${remotes.status}`}`);
  }
  const names = remotes.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  if (!names.length) {
    return refused("no_remote", "this repository has no git remote, so there is nowhere to push the mission branch — add one (git remote add origin <url>)");
  }
  let remote = null;
  if (names.includes("origin")) remote = "origin";
  else if (names.length === 1) [remote] = names;
  else return refused("ambiguous_remote", `this repository has several remotes and none is called origin (${names.join(", ")}) — morning will not guess which one to push to`);

  const planted = repoProgramKeys(runGit);
  if (planted.error) {
    return refused("git_failed", `git could not read this repository's config, so morning cannot tell what a push would run: ${planted.error}`);
  }
  if (planted.keys.length) {
    return refused("git_failed", `this repository's own git config sets ${planted.keys.join(", ")} — a program or a push destination `
      + "the repository names, which a push would use with your credentials, so morning will not push. "
      + "Remove it (git config --local --unset <key>) or push the branch yourself");
  }

  const auth = runGh(["auth", "status"]);
  if (auth.error) {
    return refused(auth.error.code === "ENOENT" ? "gh_missing" : "gh_failed", auth.error.code === "ENOENT"
      ? "gh (the GitHub CLI) is not installed on this machine — install it and run gh auth login"
      : `gh could not be run: ${auth.error.message}`);
  }
  if (auth.status !== 0) {
    return refused("gh_not_authenticated", `gh is not authenticated — run gh auth login (${firstLine(auth.stderr || auth.stdout) || `exit ${auth.status}`})`);
  }

  const current = runGit(["rev-parse", "--abbrev-ref", "HEAD"]);
  const base = current.status === 0 ? current.stdout.trim() : "";
  if (!base || base === "HEAD") {
    return refused("detached_head", "HEAD is detached, so there is no branch for the PR to propose into");
  }
  if (base === branch) return refused("on_mission_branch", `the checked-out branch is already ${branch} — morning will not push the branch you are on`);

  const push = runGit(["push", remote, `${head}:refs/heads/${branch}`]);
  if (push.error || push.status !== 0) {
    return refused("push_failed", `git push to ${remote} failed: ${firstLine(push.stderr) || push.error?.message || `exit ${push.status}`}`, { remote, branch });
  }

  const pr = runGh([
    "pr", "create", "--draft",
    "--head", branch,
    "--base", base,
    "--title", draftPrTitle(receipt),
    "--body-file", bodyFile,
  ]);
  if (pr.error || pr.status !== 0) {
    return {
      attempted: true, ok: false, refused: false, pushed: true, remote, branch, base,
      code: "pr_create_failed",
      reason: `the branch ${branch} was pushed to ${remote}, but gh pr create failed: ${firstLine(pr.stderr) || pr.error?.message || `exit ${pr.status}`}`,
    };
  }
  const url = (pr.stdout.match(/https?:\/\/\S+/) || [null])[0];
  return { attempted: true, ok: true, pushed: true, remote, branch, base, url };
}

/**
 * The one call `runMission` makes after a verdict: write the receipt, then —
 * only when asked — open the draft PR. Never throws and never changes the
 * mission's outcome: a receipt or PR that fails is a line in the output.
 */
export function afterVerdict(repo, { cloudMissionId = null, draftPr = false, git = null, gh = null, log = console, agentGitConfigWithheld = null, agent = null } = {}) {
  let receipt = null;
  try {
    const w = writeReceipt(repo, { cloudMissionId, agentGitConfigWithheld, agent });
    if (w.ok) {
      receipt = { path: w.path, md_path: w.mdPath, label: w.receipt.verdict.label, body: w.receipt };
      log.log(`  ⛨ receipt: .stwin/receipt.md — ${w.receipt.verdict.label} · mission ${w.receipt.verdict.mission_status}`);
    }
  } catch (e) {
    log.error(`  ⛨ receipt not written: ${e.message}`);
  }
  if (draftPr !== true) return { receipt: receipt ? { path: receipt.path, label: receipt.label } : null, draft_pr: null };
  let draft;
  try {
    draft = openDraftPr({ repo, optIn: true, receipt: receipt?.body || null, bodyFile: receipt?.md_path || null, git, gh });
  } catch (e) {
    draft = { attempted: true, ok: false, code: "error", reason: `draft PR failed: ${e.message}` };
  }
  if (draft.ok) log.log(`  ⛨ draft PR: ${draft.url || `${draft.branch} → ${draft.base}`}`);
  else log.error(`  ⛨ draft PR not opened: ${draft.reason}`);
  return { receipt: receipt ? { path: receipt.path, label: receipt.label } : null, draft_pr: draft };
}

/**
 * THE OUTCOME, AS THE PLANE STORES IT (`missions.draft_pr_outcome`).
 *
 * The draft PR's result used to stay on this machine: a line on stderr and a
 * field on `runMission`'s return value. Their mission page could not say whether
 * the pull request the user asked for was opened. This is the one shape that leaves
 * the machine, as its own step sent just before the mission's close
 * (`reportDraftPrOutcome` in lib/run.js — the plane refuses steps once a
 * mission is closed, so an outcome step that fails is lost, not retried):
 *
 *   {opened: true,  url: "https://github.com/<owner>/<repo>/pull/<n>"}
 *   {opened: true,  url: null}       — gh said it opened one, but printed no
 *                                      github.com PR address this side could
 *                                      vouch for (a GitHub Enterprise host,
 *                                      or no URL at all). Opened, address
 *                                      unknown — never a link to a guess.
 *   {opened: false, reason: <one of DRAFT_PR_OUTCOME_REASONS>}
 *
 * Nothing else: no sentence (it can carry a remote's URL or gh's stderr), no
 * branch, no remote name. The plane refuses any other shape with a 400 and the
 * database's CHECK refuses it again, with this same vocabulary and this same
 * URL pattern — this function is the reason a worker never sends one.
 *
 * `null` means NOT ASKED (or nothing to say): no outcome step is sent, and the
 * close is byte for byte the close that shipped before.
 */
export const DRAFT_PR_OUTCOME_REASONS = Object.freeze([
  "not_passed",
  "no_receipt",
  "nothing_to_propose",
  "git_failed",
  "no_remote",
  "ambiguous_remote",
  "gh_missing",
  "gh_failed",
  "gh_not_authenticated",
  "detached_head",
  "on_mission_branch",
  "push_failed",
  "pr_create_failed",
  "error",
]);

/** An https github.com pull-request address, exactly — no query, no fragment, no trailing slash. */
export const GITHUB_PR_URL = /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}\/pull\/[1-9][0-9]{0,9}$/;

export function draftPrOutcomeForPlane(draft) {
  if (!draft || typeof draft !== "object" || draft.attempted !== true) return null;
  if (draft.ok === true) {
    const url = typeof draft.url === "string" && GITHUB_PR_URL.test(draft.url) ? draft.url : null;
    return { opened: true, url };
  }
  const reason = DRAFT_PR_OUTCOME_REASONS.includes(draft.code) ? draft.code : "error";
  return { opened: false, reason };
}
