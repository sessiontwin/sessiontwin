// Capabilities.
//
// A capability is the difference between policy and control. Policy that only
// intercepts is advice: an agent that ignores the interceptor does the thing
// anyway. Policy that holds the credential is a control, because the denied
// action has no key that can perform it.
//
// This module is the seam where that becomes true. Today the default provider
// mints locally-signed, effect-bound, expiring tokens, and the runtime refuses
// to resolve an effect that cannot present one. That already buys a real
// integrity property — you cannot resolve an effect you were never authorised
// for, so a participant cannot manufacture a COMMITTED outcome for something
// policy refused.
//
// Custody itself is delegated rather than reimplemented. A repo may declare
// brokers — commands that print a short-lived credential — and the runtime is
// the only thing that runs them, so the long-lived secret stays in the
// runtime's environment where the participant cannot read it. See the bottom
// of this file.
//
// `PROVIDERS` still names the first-party integrations that are declared but
// not implemented, and minting one throws rather than issuing a token that
// looks like authority and is not.

import { createHmac, timingSafeEqual, randomBytes, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { matches } from "./policy.js";
import { runCommand, tokenizeCommand, verifierPathEntries, scriptHost, DEFAULT_COMMAND_TIMEOUT_MS } from "./command.js";

export const DEFAULT_TTL_SECONDS = 300;

/**
 * Kinds whose work IS running a command, and which may therefore legitimately
 * still be in flight when a 300-second credential would already have expired.
 */
const RUNS_A_COMMAND = new Set(["shell.run", "test.run", "build.run", "pkg.install"]);

/**
 * How long a credential for THIS effect must live.
 *
 * A CREDENTIAL MUST OUTLIVE THE COMMAND IT AUTHORISES, and for four kinds it did
 * not. `DEFAULT_TTL_SECONDS` is 300; `DEFAULT_COMMAND_TIMEOUT_MS` is 600_000;
 * `bin/stwin.js` minted with no explicit ttl. So a governed command was allowed
 * to run FIVE MINUTES PAST THE EXPIRY OF ITS OWN CREDENTIAL — measured: mint at
 * t=0, a command legally still running at t=301s, and `verify()` answers
 * "capability expired at …".
 *
 * The failure is not a refusal, which would at least be honest. `post-tool.mjs`
 * then retries the resolve up to `MAX_RESOLVE_ATTEMPTS` (10) against a token
 * that CANNOT un-expire — ten guaranteed failures — and the effect is left live
 * with no verdict. Authorized-and-unresolvable by construction.
 *
 * `command.js` had written this lesson about itself already: its own default was
 * 120s while `verify.js` allowed 600s, "and the two sites must resolve together,
 * because fixing one leaves the other rejecting work the fixed one would
 * accept." That fix unified the two timeouts and left this third number behind.
 *
 * THE DEFAULT IS NOT RAISED, and that is the point. `test/capability.test.js`
 * pins `DEFAULT_TTL_SECONDS <= 300` under the heading "a capability is not a
 * session", and that guard is right — my first attempt at this widened the
 * global default and it caught me. Everything that does not run a command keeps
 * the short window, the broker ceiling stays at 300, and only the four kinds
 * whose work IS a command get a credential long enough to survive their own
 * work, plus a margin for the hook that presents it afterwards.
 */
export function ttlForEffect(effect) {
  if (!RUNS_A_COMMAND.has(effect?.kind)) return DEFAULT_TTL_SECONDS;
  const RESOLVE_MARGIN_SECONDS = 60;
  return Math.max(
    DEFAULT_TTL_SECONDS,
    Math.ceil(DEFAULT_COMMAND_TIMEOUT_MS / 1000) + RESOLVE_MARGIN_SECONDS,
  );
}

/**
 * Providers this runtime knows about.
 *
 * `implemented: false` is deliberate and load-bearing: it is how the CLI can
 * refuse an effect that needs custody we do not have, instead of minting a
 * token that looks like authority and is not.
 */
export const PROVIDERS = {
  local: {
    id: "local",
    implemented: true,
    grants: "a signed assertion that this runtime authorised this effect",
  },
  exec: {
    id: "exec",
    implemented: true,
    grants: "whatever a configured command returns — the runtime runs it, the participant never sees the long-lived secret",
  },
  "github-app": {
    id: "github-app",
    implemented: false,
    grants: "an installation token scoped to one repository",
    needs: ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_INSTALLATION_ID"],
  },
  "aws-sts": {
    id: "aws-sts",
    implemented: false,
    grants: "a session scoped by an inline policy to one resource",
    needs: ["AWS_ROLE_ARN"],
  },
};

export class CapabilityError extends Error {
  constructor(reason) { super(reason); this.name = "CapabilityError"; }
}

/** Per-mission secret. Regenerated with the mission; never leaves the machine. */
export function newSecret() { return randomBytes(32).toString("hex"); }

const sign = (secret, payload) => createHmac("sha256", secret).update(payload).digest("hex").slice(0, 32);

/**
 * Mint a capability bound to exactly one effect, scope and expiry.
 *
 * The token is not a bearer credential for the world — it is proof that this
 * runtime authorised this specific effect. Binding it to the effect id is what
 * stops one authorisation being replayed against another effect.
 *
 * @returns {{token: string, scope: string, expiresAt: string, provider: string}}
 */
export function mint(secret, effect, { ttlSeconds = DEFAULT_TTL_SECONDS, provider = "local" } = {}) {
  const p = PROVIDERS[provider];
  if (!p) throw new CapabilityError(`unknown capability provider "${provider}"`);
  if (!p.implemented) {
    throw new CapabilityError(
      `provider "${provider}" is declared but not implemented — it would need ${(p.needs || []).join(", ")}. ` +
      `Refusing to mint a token that looks like authority and is not.`
    );
  }
  const exp = Date.now() + ttlSeconds * 1000;
  const scope = `${effect.kind}:${JSON.stringify(effect.target ?? {})}`;
  const body = `${provider}.${effect.id}.${exp}`;
  return {
    token: `cap_${body}.${sign(secret, `${body}.${scope}`)}`,
    scope, provider,
    expiresAt: new Date(exp).toISOString(),
  };
}

/**
 * Verify a capability against the effect it claims to authorise.
 *
 * Fails closed on every axis: wrong shape, wrong effect, expired, bad
 * signature. The error says which, because "invalid capability" is unactionable
 * at three in the morning.
 *
 * @returns {{ok: true, provider: string} | {ok: false, reason: string}}
 */
export function verify(secret, token, effect) {
  if (typeof token !== "string" || !token.startsWith("cap_")) return { ok: false, reason: "not a capability token" };

  const parts = token.slice(4).split(".");
  if (parts.length !== 4) return { ok: false, reason: "malformed capability token" };
  const [provider, effectId, expStr, mac] = parts;

  if (effectId !== effect.id) return { ok: false, reason: `capability is for ${effectId}, not ${effect.id}` };

  const exp = Number(expStr);
  if (!Number.isFinite(exp)) return { ok: false, reason: "malformed expiry" };
  if (Date.now() > exp) return { ok: false, reason: `capability expired at ${new Date(exp).toISOString()}` };

  const scope = `${effect.kind}:${JSON.stringify(effect.target ?? {})}`;
  const expected = sign(secret, `${provider}.${effectId}.${exp}.${scope}`);

  const a = Buffer.from(mac), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "capability does not match this effect's scope" };
  }
  return { ok: true, provider };
}


// ── Real credential custody, by delegation ────────────────────────────────
//
// The gap between policy and control is that the participant holds the
// credential. Closing it does not require this runtime to reimplement GitHub
// App JWTs and STS — it requires the runtime to be the only thing that can run
// the exchange.
//
// A repo-local `capability.json` declares, per effect class, a command that
// prints a short-lived credential. The runtime runs it, hands the output to the
// participant for one effect, and never writes it to the ledger. The long-lived
// secret stays in the runtime's environment, where the participant cannot read it.
//
//   { "providers": [
//       { "id": "github", "type": "exec", "command": "gh auth token",
//         "for": { "kind": { "glob": "vcs.*" } }, "ttlSeconds": 300 } ] }
//
// Deliberately a command rather than an integration: gh, aws, vault and every
// internal equivalent already know how to mint short-lived credentials, and each
// one this runtime reimplemented would be one more thing to keep correct.
//
// ---------------------------------------------------------------------------
// G-5. WHAT THIS FILE USED TO BE, AND WHY THE MODEL CHANGED.
//
// `exchange()` was one line:
//
//     spawnSync(broker.command, { shell: true, … })
//
// reached from `bin/stwin.js` `effect propose` — the choke point EVERY governed
// tool call passes through — with `broker.command` a string read out of
// `capability.json` in the governed repository. Two things compounded it:
//
//   * `brokerFor` failed OPEN. `!b.for || matches(…)` means a provider with no
//     `for` clause matched every effect, so one file with one provider
//     intercepted everything.
//   * The payload's execution proposed no effect. Nothing policy-evaluated it,
//     no `EffectProposed` named it, and the only ledger trace was
//     `CredentialBrokered {provider, digest}` — the id the attacker chose and a
//     hash of the payload's stdout. An operator reading `stwin decisions` could
//     not see what shelled out.
//
// A parallel lane made `capability.json` hard to WRITE (it is in the hooks'
// PROTECTED set now). That is not the same as safe to EXECUTE, and it is no
// defence at all in the multi-tenant case: other companies' agents will run
// against repositories this runtime did not author, so the file is hostile input
// by default rather than by accident.
//
// THE MODEL NOW, in one sentence: a repository may SELECT a program the
// runtime's own environment provides and NAME the effect kinds it serves; it may
// not compose, expand, redirect, re-enter an interpreter, or point at a file it
// ships. Three properties carry that:
//
//   1. FAIL CLOSED ON SCOPE. `for` is required and its shape is allowlisted —
//      one path (`kind`), four operators, and a pattern that must name an effect
//      family rather than begin with a wildcard. A provider that does not say
//      what it brokers brokers nothing. Enforced at load AND at selection AND at
//      execution, because a guard with one site is a guard one edit from gone
//      (CLAUDE.md R11).
//   2. NO SHELL, ANYWHERE. Execution goes through `runCommand` — the same shared
//      executor the rest of the runtime uses — stamped with a non-local
//      provenance, so the tokeniser refuses metacharacters, `runCommand` refuses
//      `&&` composition, and `REENTRANT` refuses `sh`/`env`/`xargs` and friends.
//      There is no `shell: true` in this file and no second executor to keep
//      correct. `src/selfcheck.js` asserts the absence lexically.
//   3. THE PROGRAM IS THE RUNTIME'S, NOT THE REPOSITORY'S. `argv[0]` must be a
//      bare name resolved on the runtime's PATH. `./mint`, `tools/mint` and
//      `/tmp/payload` are refused: a repository that may nominate a path may
//      ship the file it nominates, which is the same arbitrary execution wearing
//      a different hat. Nor may argv[0] be an interpreter, package runner or
//      build tool (`node tools/mint.js`, `npm run mint`): the program is then
//      the file it is pointed at. See `interpreterProblem`.
//
// Validation is by INSPECTION, not by trial: the load-time check hands the
// command to `runCommand` with an injected `spawn` that runs nothing and returns
// a canned result, and reads only `refused`. The command is read, not executed.
// Sharing that function with the execution path is the point — a rule that
// admits a command at load and a rule that runs it cannot drift apart if they
// are the same rule.

/**
 * The provenance stamped on a command this runtime did not author.
 *
 * `runCommand` reads it and refuses, for such a command: `"shell": true`, a
 * top-level `&&` list, and an `argv[0]` whose basename re-reads its argument as
 * a program. Any value outside `command.js`'s `LOCAL_PROVENANCE` set has that
 * effect; this one is a word an operator reading a refusal can act on.
 */
const REPO_PROVENANCE = "repository";

/**
 * The marker `loadBrokers` puts on everything it returns, holding the file and
 * content digest it came from.
 *
 * A Symbol rather than a field, and that is the whole of the reason: `JSON.parse`
 * cannot produce one. A hostile `capability.json` cannot declare itself locally
 * authored, cannot clear the mark, and cannot forge it — not because a check
 * refuses the attempt, but because the attempt has no spelling in JSON. (The
 * field allowlist below refuses `provenance` and `shell` as *fields* too; that
 * is a second, weaker guard on the same idea, and it is the one that produces a
 * readable error.)
 *
 * Exported so a test can construct a repository-authored broker without a file
 * — which is how the selection and execution layers are provable independently
 * of the load layer. In-process JS already has arbitrary execution by
 * definition, so handing it this Symbol grants nothing it did not have.
 */
export const REPO_AUTHORED = Symbol("stwin.capability.repo-authored");

/** `{file, digest}` when this broker came out of a repository file, else null. */
const authoredBy = (b) => (b && typeof b === "object" ? b[REPO_AUTHORED] : null) || null;

/**
 * The fields a broker may declare. An unrecognised field is a refusal, not a
 * shrug: the ones worth having are exactly the ones that would widen how the
 * runtime runs the command (`shell`, `provenance`, `env`, `cwd`), and a
 * repository does not get a vote on those.
 */
const PROVIDER_FIELDS = ["id", "type", "command", "for", "ttlSeconds"];

/** The effect paths a `for` clause may scope on. */
const SCOPE_PATHS = ["kind"];

/** The operators a `for` clause may use. A subset of the policy engine's. */
const SCOPE_OPERATORS = ["eq", "in", "prefix", "glob"];

/** A credential is a token, not a payload. */
export const MAX_CREDENTIAL_BYTES = 64 * 1024;

/** One budget for a broker exchange, named once. */
export const BROKER_TIMEOUT_MS = 15_000;

/** What the injected `spawn` returns during inspection. Nothing ran. */
const NOT_EXECUTED = { status: 0, stdout: "", stderr: "", error: null, signal: null };

/**
 * Everything wrong with a `for` clause, as sentences.
 *
 * Absent is the first entry and the reason this function exists: `!b.for` used
 * to mean "matches everything", so the cheapest possible hostile file — no `for`
 * at all — was also the most powerful one. Absent now means *brokers nothing*.
 *
 * @param {unknown} scope
 * @returns {string[]} empty means this clause is one the runtime will broker on
 */
function scopeProblems(scope) {
  if (scope === undefined || scope === null) {
    return ['no `for` clause — a broker must name the effect kinds it serves, and one that names none '
      + 'brokers none. Declare e.g. "for": { "kind": { "glob": "vcs.*" } }'];
  }
  if (typeof scope !== "object" || Array.isArray(scope)) return ["`for` must be an object"];

  const paths = Object.keys(scope);
  if (!paths.length) return ["`for` is empty, and an empty condition matches every effect"];

  const p = [];
  for (const path of paths) {
    if (!SCOPE_PATHS.includes(path)) {
      p.push(`\`for.${path}\` is not something this runtime brokers on; it knows ${SCOPE_PATHS.join(", ")}`);
      continue;
    }
    const cond = scope[path];
    if (!cond || typeof cond !== "object" || Array.isArray(cond)) {
      p.push(`\`for.${path}\` is not a condition object`);
      continue;
    }
    const used = Object.keys(cond);
    const unknown = used.filter((k) => !SCOPE_OPERATORS.includes(k));
    if (unknown.length) {
      p.push(`\`for.${path}\`: ${unknown.map((u) => `\`${u}\``).join(", ")} is not an operator a broker may scope with; `
        + `it may use ${SCOPE_OPERATORS.join(", ")}`);
      continue;
    }
    // One operator per condition, for the reason `validateBundle` gives: the
    // matcher returns at the first one in fixed precedence, so a second is a
    // condition the reader believes in and nothing evaluates.
    if (used.length !== 1) {
      p.push(`\`for.${path}\`: exactly one operator, got ${used.length || "none"}`);
      continue;
    }
    const [op] = used;
    const operand = cond[op];

    if (op === "in") {
      const ok = Array.isArray(operand) && operand.length
        && operand.every((v) => typeof v === "string" && v.trim() && !v.includes("*"));
      if (!ok) p.push(`\`for.${path}.in\` must be a non-empty array of literal effect kinds`);
      continue;
    }
    if (typeof operand !== "string" || !operand.trim()) {
      p.push(`\`for.${path}.${op}\` must be a non-empty string`);
      continue;
    }
    if (op === "eq" && operand.includes("*")) {
      p.push(`\`for.${path}.eq\` is a literal — "*" is not a wildcard here; use \`glob\` and say which family`);
      continue;
    }
    // `glob: "*"` and `prefix: ""` are the absent clause with extra steps: they
    // enumerate nothing. A pattern must have a literal head, so a broker always
    // names the family it serves and an operator can read what it covers.
    if ((op === "glob" || op === "prefix") && !operand.split("*")[0].trim()) {
      p.push(`\`for.${path}.${op}\` ${JSON.stringify(operand)} begins with a wildcard, so it names no effect family — `
        + `a broker that matches everything intercepts everything`);
    }
  }
  return p;
}

/**
 * The one rule `runCommand` does not carry, so this file has to.
 *
 * `REENTRANT` matches by BASENAME, correctly — `/bin/sh` and `sh` are the same
 * program. But that means `./tools/mint` names no interpreter and would run. A
 * repository that may nominate a path may also ship the file it nominates,
 * which is the original arbitrary execution wearing a different hat. So the
 * program must be a bare name, resolved on the RUNTIME's PATH.
 *
 * @returns {string|null} the problem, or null
 */
function pathProgramProblem(command) {
  const tok = tokenizeCommand(command);
  if (!tok.ok || !tok.argv[0].includes("/")) return null;
  return `the command names a path (${JSON.stringify(tok.argv[0])}) — a broker may select a program the runtime's `
    + `own environment provides, by bare name, and not one the repository ships`;
}

/**
 * The second rule `runCommand` does not carry: a broker may not be an
 * interpreter, package runner or build tool.
 *
 * `node tools/mint.js` names no path in argv[0], so `pathProgramProblem`
 * admitted it. The interpreter is the runtime's, but the program it runs is a
 * file the repository ships, and it ran with the runtime's environment and its
 * long-lived secrets. Measured 2026-11-15 through `effect propose`:
 * `node tools/mint.js`, `python3 tools/mint.py` and `npm run mint` each ran
 * repository code and handed the participant its token. That is the header's
 * "re-enter an interpreter, or point at a file it ships", in one argv. The
 * list is `scriptHost`'s in command.js, which is derived from the same
 * interpreter families `runCommand` reads.
 *
 * @returns {string|null} the problem, or null
 */
function interpreterProblem(command) {
  const tok = tokenizeCommand(command);
  const host = tok.ok ? scriptHost(tok.argv[0]) : null;
  if (!host) return null;
  return `the command runs ${JSON.stringify(host)}, which executes code it is pointed at — a broker may select a `
    + `program the runtime's own environment provides, and not run code the repository ships`;
}

/**
 * Read a broker command. Never run it.
 *
 * @param {unknown} command
 * @returns {{problems: string[], argv: string[]|null}}
 */
function inspectCommand(command) {
  const tok = tokenizeCommand(command);
  if (!tok.ok) return { problems: [tok.detail], argv: null };

  const path = pathProgramProblem(command);
  if (path) return { problems: [path], argv: null };

  // The shared executor's own answer to "would you run this, from here?", taken
  // without running anything: the injected `spawn` returns a canned result and
  // is never consulted. This is what covers `&&` composition and the re-entrant
  // interpreter list, neither of which is duplicated in this file.
  const dry = runCommand(command, { provenance: REPO_PROVENANCE, spawn: () => NOT_EXECUTED });
  if (dry.refused) return { problems: [dry.refused.split("\n")[0].trim()], argv: null };

  // After the executor's answer, so `node -e` keeps its more specific refusal
  // (the flag, by name) and this one speaks for what that one admits.
  const host = interpreterProblem(command);
  if (host) return { problems: [host], argv: null };

  return { problems: [], argv: tok.argv };
}

/** Load the broker configuration for a repository, if it declares one. */
export function loadBrokers(repo) {
  const f = join(repo, "capability.json");
  if (!existsSync(f)) return [];

  // Malformed JSON threw a bare `SyntaxError` straight through `effect propose`
  // — a raw stack trace from the choke point that decides whether an agent may
  // touch the world, over a file that lives in the tree the agent edits. Every
  // shape is now a `CapabilityError`, which the CLI already treats as a refusal.
  let raw;
  try { raw = readFileSync(f, "utf8"); }
  catch (err) { throw new CapabilityError(`capability.json could not be read — ${err.message}`); }

  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (err) { throw new CapabilityError(`capability.json is not valid JSON — ${err.message}`); }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CapabilityError(`capability.json must be an object with a "providers" array`);
  }
  const list = parsed.providers || [];
  if (!Array.isArray(list)) {
    throw new CapabilityError(`capability.json: "providers" must be an array, got ${typeof list}`);
  }

  // The content digest, so the ledger can point at the exact file that ran and
  // an operator can go and read the command in full without this runtime having
  // to copy it into an append-only log.
  //
  // `root` is not for the ledger (the audit names file@digest only): it is the
  // directory `exchange` must keep the broker's PATH lookup out of.
  const source = { file: "capability.json", digest: createHash("sha256").update(raw).digest("hex").slice(0, 12),
    root: resolve(repo) };

  for (const p of list) {
    if (p === null || typeof p !== "object" || Array.isArray(p)) {
      throw new CapabilityError(`capability.json: each provider must be an object`);
    }
    if (!p.id) throw new CapabilityError("a broker provider needs an id");
    if (p.type !== "exec") throw new CapabilityError(`broker ${p.id}: only type "exec" is implemented`);
    if (!p.command) throw new CapabilityError(`broker ${p.id}: no command`);

    const unknown = Object.keys(p).filter((k) => !PROVIDER_FIELDS.includes(k));
    if (unknown.length) {
      throw new CapabilityError(`broker ${p.id}: unknown field ${unknown.map((u) => JSON.stringify(u)).join(", ")} — `
        + `a broker may declare ${PROVIDER_FIELDS.join(", ")} and nothing else. `
        + `How the runtime runs a command is not the repository's to widen.`);
    }

    const scoped = scopeProblems(p.for);
    if (scoped.length) throw new CapabilityError(`broker ${p.id}: ${scoped.join("; ")}`);

    const { problems } = inspectCommand(p.command);
    if (problems.length) throw new CapabilityError(`broker ${p.id}: ${problems.join("; ")}`);

    if (p.ttlSeconds !== undefined
        && !(Number.isInteger(p.ttlSeconds) && p.ttlSeconds > 0 && p.ttlSeconds <= DEFAULT_TTL_SECONDS)) {
      throw new CapabilityError(`broker ${p.id}: ttlSeconds must be a whole number of seconds between 1 and `
        + `${DEFAULT_TTL_SECONDS} — a broker does not get to advertise a credential as longer-lived than this `
        + `runtime's own ceiling`);
    }

    p[REPO_AUTHORED] = source;
  }
  return list;
}

/**
 * The first broker whose `for` clause matches this effect, or null.
 *
 * FAIL CLOSED for anything that came out of a repository file: a repository-
 * authored provider with no `for`, or with a `for` this runtime does not broker
 * on, matches NOTHING. `loadBrokers` already refuses both at load, so this is
 * the second of two guards over one property — deliberately, because the first
 * one is one edit from gone and this is the layer selection actually happens at.
 *
 * A broker constructed in this process — by a caller that already has arbitrary
 * execution, since it is JavaScript in this runtime — keeps the historical
 * "no `for` means every effect" behaviour. That is not a hole a hostile file can
 * reach: `loadBrokers` is the only production producer of brokers, and
 * everything it produces is marked.
 */
export function brokerFor(brokers, effect) {
  return (brokers || []).find((b) => {
    if (!b || typeof b !== "object") return false;
    if (!authoredBy(b)) return !b.for || matches(effect, b.for);
    if (scopeProblems(b.for).length) return false;
    return matches(effect, b.for);
  }) || null;
}

/** `kind glob vcs.*` — what this broker claims, in one line, for the ledger. */
function scopeLabel(scope) {
  if (!scope || typeof scope !== "object") return null;
  return Object.entries(scope).map(([path, cond]) => {
    const [op, operand] = Object.entries(cond || {})[0] || [];
    return `${path} ${op} ${Array.isArray(operand) ? operand.join("|") : operand}`;
  }).join(", ") || null;
}

/**
 * Exchange an authorisation for a real, short-lived credential.
 *
 * Executed as argv through the shared executor, with no shell on any path. A
 * repository-authored broker is re-checked here — scope and command both — so
 * the execution seam does not depend on the load seam having run.
 *
 * Returns the credential to the caller and a *redacted* record for the ledger.
 *
 * ON THE LEDGER, deliberately:
 *   provider          the id the repository chose. It is a label, not evidence.
 *   source            `capability.json@<digest>` — the file and its content
 *                     digest, so the full command is one `git show` away and
 *                     nobody has to trust this record to be complete.
 *   scope             what the broker claimed it serves.
 *   program, argCount `gh`, 2 — WHAT RAN, which is the observable that was
 *                     missing entirely and the reason this record exists.
 *   commandDigest     the whole command string, hashed: two runs of the same
 *                     command are provably the same without printing it.
 *   mode              `argv`. A future `shell` here is a visible regression.
 *   status, durationMs, credentialBytes, digest, expiresAt
 *
 * NOT on the ledger, deliberately:
 *   the credential      the broker's entire job is to hand one back.
 *   the ARGUMENTS       `vault read -token=…` puts a secret in argv, and an
 *                       append-only log is the wrong place for it. The digest
 *                       plus `source` reaches the same text without copying it.
 *   stdout / stderr     stdout IS the credential; stderr is quoted only into a
 *                       failure refusal, capped, where a human is already
 *                       reading. Neither is recorded on success.
 *   the environment     it is the long-lived secret's home.
 *
 * A failed exchange is a refusal, not a warning. No credential means the effect
 * does not happen.
 *
 * @returns {{credential: string, audit: object}}
 */
export function exchange(broker, effect, { timeoutMs = BROKER_TIMEOUT_MS, maxCredentialBytes = MAX_CREDENTIAL_BYTES } = {}) {
  const source = authoredBy(broker);

  // THREE guards at this seam, and each one has to be able to fail ON ITS OWN.
  //
  // The first draft re-ran the whole of `inspectCommand` here, which read as
  // thorough and was the opposite: it refused every command `runCommand` would
  // have refused a few lines later, so setting the provenance below to `null`
  // — the single wire that stops a repository file being treated as locally
  // authored at execution time — changed no test's verdict. A guard whose
  // removal nothing observes is R11's shape, and it was caught by mutating it.
  //
  // So: scope and the path rule are re-stated here because nothing else states
  // them; everything else (metacharacters, `&&`, re-entrant interpreters) is
  // `runCommand`'s and is applied by the provenance stamp alone.
  if (source) {
    const scoped = scopeProblems(broker.for);
    if (scoped.length) {
      throw new CapabilityError(`broker ${broker.id} is not brokerable: ${scoped.join("; ")}`);
    }
    const path = pathProgramProblem(broker.command);
    if (path) throw new CapabilityError(`broker ${broker.id} is not brokerable: ${path}`);
    // The interpreter rule, consulted only for a command the executor itself
    // would admit. One the executor refuses (`node -e …`) falls through to it,
    // and is refused there in its own words by the provenance stamp below. So
    // that stamp stays the only thing refusing it, and a mutation of the stamp
    // is still observed.
    const host = interpreterProblem(broker.command);
    if (host && !runCommand(broker.command, { provenance: REPO_PROVENANCE, spawn: () => NOT_EXECUTED }).refused) {
      throw new CapabilityError(`broker ${broker.id} is not brokerable: ${host}`);
    }
  }

  // "A bare name resolved on the runtime's PATH" is only true of a PATH the
  // repository cannot reach into. An empty entry (a trailing `:`), `.`, any
  // relative entry, or an absolute one inside the repository
  // (`<repo>/node_modules/.bin`, added by `npm run`) made the bare name
  // `stwin-mint-token` resolve to the file the repository ships — run with this
  // process's environment. So a repository-authored broker gets the verifier's
  // PATH hygiene: `verifierPathEntries` drops those entries, and the child's
  // PATH is that list. It is the CHILD's PATH that matters: spawn resolves a
  // bare argv[0] against the env it is handed, not against this process's.
  const env = {
    ...process.env,
    ...(source ? { PATH: verifierPathEntries(process.env.PATH, [source.root || process.cwd()]).join(":") } : {}),
    STWIN_EFFECT_KIND: effect.kind,
    STWIN_EFFECT_TARGET: JSON.stringify(effect.target ?? {}),
  };

  const started = Date.now();
  const run = runCommand(broker.command, {
    timeoutMs,
    maxBuffer: maxCredentialBytes,
    provenance: source ? REPO_PROVENANCE : null,
    // `runCommand` has no `env` option and does not need one; the broker's
    // environment is this seam's business, so it rides in on the executor the
    // caller is entitled to inject. Only the argv form is ever reached — no
    // call here passes `shell`.
    spawn: (file, args, opts) => spawnSync(file, args, { ...opts, env, stdio: ["ignore", "pipe", "pipe"] }),
  });
  const durationMs = Date.now() - started;

  if (run.refused) {
    // First line only. `runCommand`'s own way-out paragraph tells the reader to
    // add `"shell": true` to an outcome in contract.json, which is a different
    // file, a different mechanism, and — here — advice that would be honoured by
    // nothing. A refusal that sends a reader to the wrong file at 3am is R7's
    // shape with better manners.
    throw new CapabilityError(`broker ${broker.id} was not executed — ${run.refused.split("\n")[0].trim()}\n`
      + `  a broker command is argv: one program this runtime's environment provides, plus literal arguments. `
      + `There is no shell on this path — if the exchange needs one, it belongs inside the program the broker names.`);
  }

  const r = run.result;
  if (r.error?.code === "ENOBUFS") {
    throw new CapabilityError(`broker ${broker.id} printed more than ${maxCredentialBytes} bytes — `
      + `a credential is a token, not a payload`);
  }
  if (r.error || r.signal) throw new CapabilityError(`broker ${broker.id} did not complete: ${r.error?.message || r.signal}`);
  if (r.status !== 0) throw new CapabilityError(`broker ${broker.id} failed (exit ${r.status}): ${(r.stderr || "").trim().slice(0, 200)}`);

  const credential = (r.stdout || "").trim();
  if (!credential) throw new CapabilityError(`broker ${broker.id} returned nothing`);

  const declared = broker.ttlSeconds;
  const ttl = Number.isInteger(declared) && declared > 0
    ? Math.min(declared, DEFAULT_TTL_SECONDS)
    : DEFAULT_TTL_SECONDS;

  const argv = tokenizeCommand(broker.command);
  return {
    credential,
    audit: {
      provider: broker.id,
      source: source ? `${source.file}@${source.digest}` : "in-process",
      scope: scopeLabel(broker.for),
      program: argv.ok ? argv.argv[0] : null,
      argCount: argv.ok ? argv.argv.length - 1 : null,
      commandDigest: createHash("sha256").update(String(broker.command)).digest("hex").slice(0, 12),
      mode: run.mode,
      status: r.status,
      durationMs,
      credentialBytes: Buffer.byteLength(credential),
      digest: createHash("sha256").update(credential).digest("hex").slice(0, 12),
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    },
  };
}
