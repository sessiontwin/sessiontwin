/**
 * The participant's only way to reach the ledger — a request channel, not a
 * remote control.
 *
 * WHY THIS EXISTS. Under `--isolate user` the participant runs as a different
 * OS user, and the ledger HMAC key lives in the FOUNDER's `~/.stwin/keys` at
 * 0700. That is deliberate: `PARTICIPANT_FORBIDDEN_ENV` strips
 * `STWIN_LEDGER_HMAC_KEY` precisely so an agent can never sign its own ledger.
 * But the PreToolUse hook runs INSIDE the participant and needs two things from
 * the ledger — `status` (is this repo governed, is the chain intact) and
 * `effect propose` (record what I am about to do). Both need the key.
 *
 * Measured 2026-08-16 on a real mission: the hook, running as `stwin-agent`,
 * got `EACCES` on `~/.stwin/keys`, `stwin status` exited 1, and every single
 * tool call was refused. Claude could read and think and nothing else. The
 * refusal was correct — a control plane that cannot be asked has not said yes —
 * but the participant had no way to ask at all.
 *
 * `runStwin` tries to fix this by re-running stwin as the founder via `sudo -H`.
 * That cannot work and must not: the sudoers rule is one-directional by design
 * (founder → agent), and granting agent → founder would hand the sandboxed
 * agent the founder's whole account. The three obvious repairs are each worse
 * than the bug: give the participant the key (it can then forge a ledger),
 * share the key store (same), or set `STWIN_ALLOW_UNKEYED_LEDGER` (throws away
 * the only authentication the ledger has).
 *
 * So the participant stops touching the ledger. It asks the supervisor — which
 * already runs as the founder, already holds an open `Log`, and already lives
 * for the whole duration of the run — to do it. That is §19 applied literally:
 * the worker proposes, the governor writes.
 *
 * ── THE PROPERTY THIS FILE EXISTS TO ENFORCE ────────────────────────────────
 *
 * A channel from an untrusted process to a keyholder is a privilege boundary,
 * and the failure mode is not "it breaks" — it is that it quietly becomes a
 * general-purpose stwin RPC. If the participant could name any stwin command,
 * it would name `effect resolve` and authorise its own effect. The worker would
 * be the governor, through a hole we opened for its convenience.
 *
 * Hence `PARTICIPANT_VERBS`: an ALLOWLIST of the two things a worker is allowed
 * to ask for, both of which are requests. `propose` records an intention; it
 * does not authorise it. Nothing here can approve, resolve, close, settle, or
 * write a verdict — and `isParticipantVerb` is a closed set, so a verb added to
 * the CLI later is refused here until somebody deliberately adds it.
 *
 * ── WHAT CHANGED, 2026-09-03: THE TRANSPORT ─────────────────────────────────
 *
 * This file used to end at `argvFor` and say, in as many words, "This module is
 * pure on purpose: no sockets, no fs, no spawn." That was honest and it was the
 * whole defect: `.stwin/selfcheck-baseline.json` recorded all five exported
 * functions as `no-guard-without-a-production-caller` since 2026-08-20, with the
 * reason "OPEN because the caller that ships is the transport, and the transport
 * is not written". The isolation decision of 2026-08-22 (see the header of
 * `src/participant-isolate.js`) calls the same thing option A: the fix that
 * keeps both uid isolation and governed work.
 *
 * The transport is now written, BELOW the protocol and in the same file, and the
 * split is preserved rather than abandoned: everything above the TRANSPORT
 * banner still touches no socket, no fs and no spawn, so the rules stay testable
 * without a wire. What moved is that a wire now exists to test them over.
 *
 * The shape, and why each piece is the way it is:
 *
 *   SUPERVISOR SIDE   `serveParticipantChannel()` listens on a unix socket in a
 *                     0711 directory under /tmp, decodes with `decodeRequest`,
 *                     checks the per-launch token with `authoriseRequest`, and
 *                     runs the argv `argvFor` built — never an argv the peer
 *                     sent. It runs it AS ITSELF, which is the whole point: the
 *                     supervisor is the process that can read the key.
 *
 *   PARTICIPANT SIDE  `runViaChannel(args, env)` is spawnSync-shaped, so a call
 *                     site that today does `spawnSync(stwin, args)` becomes one
 *                     `??` away from asking the supervisor instead. It returns
 *                     `null` — not a refusal, not a pass — when there is no
 *                     channel or the args are not one of the two things a
 *                     participant may ask for, so the caller falls back to
 *                     whatever it did before and this can never silently become
 *                     the only path.
 *
 *   /tmp, NOT `os.tmpdir()`. On macOS `TMPDIR` is a per-user 0700 directory
 *   (`/var/folders/…/T`), which a foreign-uid participant cannot traverse. That
 *   is not a hypothesis: it is the `product-check` P3 defect written up at
 *   `src/participant.js` — the brief was there, 2507 bytes, and
 *   `existsSync(STWIN_BRIEF)` answered false because the participant was not
 *   allowed to look. A channel socket under `TMPDIR` would reproduce it exactly.
 */

import { createServer, connect } from "node:net";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

/** Protocol version. A peer that does not send exactly this is refused. */
export const CHANNEL_VERSION = 1;

/**
 * Everything a participant may ask the supervisor to do, and nothing else.
 *
 * `status` — read: is this repo under a governed mission, is the chain intact.
 * `propose` — record an intended effect and return the control plane's answer.
 *
 * Deliberately absent: resolve, approve, settle, close, verdict, start, abort,
 * key, log. Those are the governor's, and a worker that could reach them would
 * be the governor. See the module header.
 */
export const PARTICIPANT_VERBS = Object.freeze(["status", "propose"]);

const VERBS = new Set(PARTICIPANT_VERBS);

/** @param {unknown} verb */
export function isParticipantVerb(verb) {
  return typeof verb === "string" && VERBS.has(verb);
}

/** Refusal reasons, so a caller can branch without matching on prose. */
export const REFUSED = Object.freeze({
  BAD_JSON: "bad_json",
  BAD_SHAPE: "bad_shape",
  BAD_VERSION: "bad_version",
  FORBIDDEN_VERB: "forbidden_verb",
  BAD_SPEC: "bad_spec",
  TOO_LARGE: "too_large",
  BAD_TOKEN: "bad_token",
});

/**
 * A request larger than this is refused unread.
 *
 * An effect spec is a small object. A megabyte of JSON from the participant is
 * either a bug or an attempt to make the keyholder do unbounded work, and the
 * supervisor is the one process in the system that must not fall over.
 */
export const MAX_REQUEST_BYTES = 64 * 1024;

/**
 * Build a request. Used by the hook side; kept here so both ends agree by
 * construction rather than by two hand-written JSON literals.
 *
 * `token` is the per-launch shared secret the supervisor handed this participant
 * in its environment. It is carried in the PAYLOAD and never in argv, because
 * argv is world-readable in `ps`.
 *
 * @param {{ id: string, verb: string, spec?: unknown, repo?: string, token?: string }} input
 */
export function encodeRequest({ id, verb, spec = null, repo = null, token = null }) {
  return JSON.stringify({
    v: CHANNEL_VERSION,
    id: String(id || ""),
    verb,
    spec,
    repo,
    ...(token == null ? {} : { token: String(token) }),
  });
}

/**
 * Parse and VET a request. Returns `{ok:true, request}` or `{ok:false, reason}`.
 *
 * Fails closed at every step: anything not positively recognised is refused.
 * Never throws — the supervisor must answer a malformed peer, not die of it.
 *
 * THIS DOES NOT AUTHENTICATE. It carries `token` through to the caller and has
 * no opinion about it, and that separation is deliberate. Making the check an
 * OPTIONAL argument here — `decodeRequest(raw, { token })` — is the rule 11
 * shape exactly: a caller that omits the option does not get a FAILING check,
 * it gets NO check, and the boundary quietly ceases to exist. `authoriseRequest`
 * is a separate call that refuses an empty expectation, and
 * `serveParticipantChannel` will not listen at all without a token.
 *
 * @param {string|Buffer} raw
 */
export function decodeRequest(raw) {
  const text = typeof raw === "string" ? raw : String(raw ?? "");
  if (text.length > MAX_REQUEST_BYTES) {
    return { ok: false, reason: REFUSED.TOO_LARGE, error: `request exceeds ${MAX_REQUEST_BYTES} bytes` };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: REFUSED.BAD_JSON, error: "request is not JSON" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: REFUSED.BAD_SHAPE, error: "request is not an object" };
  }
  // Strict equality, not `>=`: a peer speaking a version this build does not
  // know is refused rather than guessed at.
  if (parsed.v !== CHANNEL_VERSION) {
    return { ok: false, reason: REFUSED.BAD_VERSION, error: `unsupported protocol version ${String(parsed.v)}` };
  }
  if (!isParticipantVerb(parsed.verb)) {
    return {
      ok: false,
      reason: REFUSED.FORBIDDEN_VERB,
      error: `a participant may ask for ${PARTICIPANT_VERBS.join(" or ")} — not ${JSON.stringify(parsed.verb)}`,
    };
  }
  if (parsed.verb === "propose") {
    const spec = parsed.spec;
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      return { ok: false, reason: REFUSED.BAD_SPEC, error: "propose requires an effect spec object" };
    }
    if (typeof spec.kind !== "string" || !spec.kind.trim()) {
      return { ok: false, reason: REFUSED.BAD_SPEC, error: "effect spec has no kind" };
    }
  }
  return {
    ok: true,
    request: {
      v: CHANNEL_VERSION,
      id: String(parsed.id || ""),
      verb: parsed.verb,
      spec: parsed.verb === "propose" ? parsed.spec : null,
      // Carried, never judged — see the note above.
      token: typeof parsed.token === "string" ? parsed.token : "",
    },
  };
}

/**
 * Is this vetted request from the participant this launch handed a token to?
 *
 * The unix socket is 0666 in an 0711 directory, because a foreign uid has to be
 * able to connect to it at all; the directory name is 16 random bytes and this
 * token is 32, so the defence is the secret rather than the path. That makes the
 * comparison itself security-relevant, hence `timingSafeEqual`.
 *
 * AN EMPTY EXPECTATION IS A REFUSAL, not a wildcard. `""` is what you get from
 * an unset environment variable, a truncated config read, or a caller that
 * forgot the argument, and in every one of those cases the honest answer is "I
 * cannot tell who this is" — which is a no. Rule 11: name the input that makes
 * this stop being a check, then make that input refuse.
 *
 * @param {{token?: string}} request  already through decodeRequest
 * @param {string} expected
 */
export function authoriseRequest(request, expected) {
  const want = typeof expected === "string" ? expected : "";
  if (want.length < MIN_CHANNEL_TOKEN_CHARS) {
    return { ok: false, reason: REFUSED.BAD_TOKEN, error: "the supervisor has no token to check against" };
  }
  const got = String(request?.token ?? "");
  const a = Buffer.from(got, "utf8");
  const b = Buffer.from(want, "utf8");
  // Length is compared first because `timingSafeEqual` THROWS on a mismatch
  // rather than returning false. Length is not the secret; the bytes are.
  if (a.length !== b.length) {
    return { ok: false, reason: REFUSED.BAD_TOKEN, error: "request carries no usable channel token" };
  }
  if (!timingSafeEqual(a, b)) {
    return { ok: false, reason: REFUSED.BAD_TOKEN, error: "request carries no usable channel token" };
  }
  return { ok: true, reason: null, error: null };
}

/**
 * The supervisor's answer, shaped like `spawnSync` so the hook's existing call
 * sites read the same whether stwin ran locally or over the channel.
 *
 * @param {{ id?: string, status: number, stdout?: string, stderr?: string }} r
 */
export function encodeResponse({ id = "", status, stdout = "", stderr = "" }) {
  return JSON.stringify({
    v: CHANNEL_VERSION,
    id: String(id),
    status: Number.isInteger(status) ? status : 1,
    stdout: String(stdout ?? ""),
    stderr: String(stderr ?? ""),
  });
}

/**
 * Read an answer. A response that cannot be understood is a REFUSAL, never a
 * pass: `status` falls back to non-zero so a caller that ignores `ok` still
 * fails closed. This is the direction that decides whether a tool call runs,
 * so ambiguity here has to land on "no".
 *
 * @param {string|Buffer} raw
 */
export function decodeResponse(raw) {
  const text = typeof raw === "string" ? raw : String(raw ?? "");
  const refuse = (error) => ({ ok: false, status: 1, stdout: "", stderr: error, error });
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return refuse("supervisor answer is not JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return refuse("supervisor answer is not an object");
  }
  if (parsed.v !== CHANNEL_VERSION) {
    return refuse(`supervisor answered protocol version ${String(parsed.v)}`);
  }
  if (!Number.isInteger(parsed.status)) {
    return refuse("supervisor answer carries no exit status");
  }
  return {
    ok: true,
    id: String(parsed.id || ""),
    status: parsed.status,
    stdout: String(parsed.stdout ?? ""),
    stderr: String(parsed.stderr ?? ""),
  };
}

/**
 * The argv the supervisor runs for a vetted request.
 *
 * Built HERE, from the verb, rather than accepted from the peer — the whole
 * point is that the participant names an intention and the supervisor decides
 * the command. A request never contributes an argv word except as the JSON
 * payload of its own spec.
 *
 * @param {{verb: string, spec?: unknown}} request  already through decodeRequest
 */
export function argvFor(request) {
  if (!request || !isParticipantVerb(request.verb)) return null;
  if (request.verb === "status") return ["status"];
  return ["effect", "propose", JSON.stringify(request.spec)];
}

/**
 * The inverse of `argvFor`, and the reason the participant side needs no new
 * vocabulary: a call site that already builds an argv for the CLI hands it here and
 * gets back the request it is allowed to make, or `null`.
 *
 * `null` means "this is not something a participant may ask the supervisor for"
 * — it does NOT mean refused. The caller falls back to running the CLI in its
 * own process, which is exactly what it did before this file had a wire, so
 * adding the channel can never remove a path that worked.
 *
 * Deliberately EXACT-MATCH rather than prefix-match. `["effect", "propose", …]`
 * with a fourth word is not a propose this file knows how to make, and guessing
 * would be the same mistake `argvFor` exists to avoid, run backwards.
 *
 * @param {string[]} args
 */
export function channelRequestForArgs(args) {
  const a = (Array.isArray(args) ? args : []).map((w) => String(w));
  if (a.length === 1 && a[0] === "status") return { verb: "status", spec: null };
  if (a.length === 3 && a[0] === "effect" && a[1] === "propose") {
    let spec;
    try { spec = JSON.parse(a[2]); } catch { return null; }
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) return null;
    return { verb: "propose", spec };
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// THE TRANSPORT
//
// Everything above this line is pure. Everything below opens a socket, makes a
// directory or spawns a process, and none of it is reachable from the functions
// above — so the rules stay testable without a wire, which was the original
// design and is still worth keeping.
// ─────────────────────────────────────────────────────────────────────────────

/** This file, resolved once. The sync client re-enters it as a script. */
const SELF = fileURLToPath(import.meta.url);

/** The stwin CLI the supervisor runs on a participant's behalf. */
const CLI = join(dirname(SELF), "..", "bin", "stwin.js");

/** argv[2] that turns this module from a library into the one-shot client. */
export const CHANNEL_CLIENT_FLAG = "--participant-channel-client";

/**
 * How the supervisor tells the participant where to ask, and how to prove it is
 * the participant this launch admitted.
 *
 * Both names are on `RUNTIME_CONTROLLED_ENV` (src/participant-isolate.js), so an
 * adapter in the participant's own `participants.json` cannot supply either one,
 * and `launch()` clears both when the launch did not author them — an inherited
 * address from an outer run is a live socket belonging to somebody else's
 * mission, which is authority this launch did not earn.
 */
export const CHANNEL_ENV = Object.freeze({
  SOCKET: "STWIN_PARTICIPANT_CHANNEL",
  TOKEN: "STWIN_PARTICIPANT_CHANNEL_TOKEN",
});

/** Below this a token is not a secret, and `authoriseRequest` refuses it. */
export const MIN_CHANNEL_TOKEN_CHARS = 32;

/** A peer that has not finished asking by now is not asking. */
export const CHANNEL_REQUEST_TIMEOUT_MS = 15_000;

/**
 * How long the supervisor will spend running one request.
 *
 * `stwin effect propose` can queue a REQUIRE_APPROVAL decision, which is a
 * human, so this is generous. It is not unbounded: the supervisor is the one
 * process that must not wedge, and an unbounded child here would let a
 * participant hang the mission by proposing.
 */
export const CHANNEL_COMMAND_TIMEOUT_MS = 120_000;

/** A per-launch shared secret. 32 bytes of urandom, hex. */
export function newChannelToken() {
  return randomBytes(32).toString("hex");
}

/**
 * Where channel sockets live.
 *
 * `/tmp` and NOT `os.tmpdir()`, and this is the one line in the file most likely
 * to be "simplified" later, so: on macOS `os.tmpdir()` returns `TMPDIR`, which is
 * a PER-USER directory at mode 0700 (`/var/folders/f4/…/T`). A foreign-uid
 * participant cannot traverse it, so a socket placed there is unreachable by the
 * only process this channel exists to serve. That is not speculation — it is the
 * measured `product-check` P3 failure documented at `src/participant.js`, where a
 * brief that existed read as missing for exactly this reason.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string|undefined>} [env]
 */
export function channelRoot(env = process.env) {
  const explicit = String(env.STWIN_CHANNEL_DIR || "").trim();
  if (explicit) return explicit;
  return existsSync("/tmp") ? "/tmp" : tmpdir();
}

/**
 * A private directory for one launch's socket.
 *
 * 0711 — traversable, NOT listable. A foreign uid that already knows the path
 * (because the supervisor put it in its environment) can reach the socket; one
 * that does not cannot enumerate the directory to find other missions' sockets.
 * The socket itself is 0666 because cross-uid connect requires it, so the name
 * plus the token are the secret, not the mode.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string|undefined>} [env]
 */
export function makeChannelDir(env = process.env) {
  const dir = join(channelRoot(env), `stwin-channel-${randomBytes(8).toString("hex")}`);
  mkdirSync(dir, { recursive: true, mode: 0o711 });
  // `mkdirSync`'s mode is masked by umask; chmod is not.
  try { chmodSync(dir, 0o711); } catch { /* best-effort: the token is the secret */ }
  return dir;
}

/**
 * What the supervisor actually runs for a vetted request: the stwin CLI, as
 * ITSELF, in the repo it governs.
 *
 * This is the entire fix in one function. The participant could not run this
 * because it cannot read `~/.stwin/keys/ledger-hmac`; the supervisor can, and
 * always could. Nothing about the key changed and nothing was shared — the work
 * moved to the process that was already allowed to do it.
 *
 * `env` overrides come from the supervisor, never from the peer. In particular
 * `STWIN_FENCING_TOKEN` must be the generation the participant was ADMITTED
 * under, so a superseded participant's proposal is refused by `log.js` exactly
 * as it would be if the participant had run the CLI itself.
 *
 * stdin is `ignore`: a CLI that decides to ask a question must not be able to
 * park the supervisor on a read nobody will answer.
 *
 * @param {{repo: string, env?: Record<string,string|undefined>, timeoutMs?: number, cli?: string}} opts
 */
export function defaultChannelRunner({ repo, env = {}, timeoutMs = CHANNEL_COMMAND_TIMEOUT_MS, cli = CLI } = {}) {
  return (argv) => {
    const childEnv = { ...process.env };
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined || v === null) delete childEnv[k];
      else childEnv[k] = String(v);
    }
    // Last, so nothing above can point the supervisor's own CLI at another repo.
    childEnv.STWIN_REPO = repo;
    const r = spawnSync(process.execPath, [cli, ...argv], {
      cwd: repo,
      encoding: "utf8",
      timeout: timeoutMs,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (r.error) {
      return { status: 1, stdout: "", stderr: `supervisor could not run stwin: ${r.error.message}` };
    }
    // `status` is null when the child was killed by a signal — the timeout above
    // is the realistic case. Null is not zero and must never read as one.
    return {
      status: Number.isInteger(r.status) ? r.status : 1,
      stdout: r.stdout || "",
      stderr: r.stderr || (Number.isInteger(r.status) ? "" : `the CLI was killed (${r.signal || "no signal"})`),
    };
  };
}

/**
 * Listen for participant requests on a unix socket, and answer them by running
 * the argv `argvFor` builds — as the supervisor, which holds the key.
 *
 * REFUSES TO START WITHOUT A TOKEN, and that is the structural reason the
 * authentication cannot be forgotten: there is no code path that produces a
 * listening socket and no expectation to check against. Rule 13 — a gate that
 * can silently pass is worse than no gate, so this one cannot exist un-gated.
 *
 * The server is `unref`ed. A supervisor is kept alive by its own poll loop; a
 * referenced listener would additionally keep any process that ever started one
 * alive forever, which in a test harness reads as a hang with no cause.
 *
 * One request per connection, terminated by the client's half-close, so there is
 * no delimiter to get wrong and the size bound is the read itself.
 *
 * @param {{
 *   repo: string,
 *   token?: string,
 *   dir?: string|null,
 *   env?: Record<string,string|undefined>,
 *   run?: ((argv: string[]) => {status:number,stdout:string,stderr:string})|null,
 *   requestTimeoutMs?: number,
 *   commandTimeoutMs?: number,
 * }} opts
 * @returns {Promise<{socketPath: string, token: string, dir: string, stats: object, close: () => Promise<void>}>}
 */
export function serveParticipantChannel(opts = {}) {
  const {
    repo,
    token = newChannelToken(),
    dir = null,
    env = {},
    run = null,
    requestTimeoutMs = CHANNEL_REQUEST_TIMEOUT_MS,
    commandTimeoutMs = CHANNEL_COMMAND_TIMEOUT_MS,
  } = opts;

  if (!repo || typeof repo !== "string") {
    throw new Error("serveParticipantChannel needs the repo it is answering for");
  }
  if (typeof token !== "string" || token.length < MIN_CHANNEL_TOKEN_CHARS) {
    throw new Error(
      `serveParticipantChannel refuses to listen without a token of at least ${MIN_CHANNEL_TOKEN_CHARS} chars — `
      + "an unauthenticated channel to the keyholder is a general-purpose stwin RPC for anyone on this machine",
    );
  }

  const home = dir || makeChannelDir();
  const socketPath = join(home, "channel.sock");
  const exec = run || defaultChannelRunner({ repo, env, timeoutMs: commandTimeoutMs });

  const stats = { served: 0, refused: 0, lastRefusal: null };

  // `allowHalfOpen: true` is load-bearing, not tidiness. Without it node ends
  // the server's writable side the moment the client half-closes — which is the
  // signal that the request is complete — so every answer would be written to a
  // socket that had already been closed, and every request would time out.
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let answered = false;

    const answer = (line) => {
      if (answered) return;
      answered = true;
      try { socket.end(line); } catch { /* the peer is gone; nothing to say */ }
    };
    const refuse = (reason, error, id = "") => {
      stats.refused++;
      stats.lastRefusal = reason;
      answer(encodeResponse({ id, status: 1, stderr: `${reason}: ${error}` }));
    };

    // Two idle periods, not one, and the order matters. The FIRST fire answers
    // and half-closes; DESTROYING here instead would kill the write before it
    // flushed, and the peer would get silence where a named refusal was sent.
    // The SECOND fire is a peer that was answered and still will not go away.
    socket.setTimeout(requestTimeoutMs, () => {
      if (answered) { socket.destroy(); return; }
      refuse("timeout", "the peer did not finish asking");
    });
    // A peer that resets the connection is not the supervisor's problem, and it
    // must not become one: an unhandled 'error' on a socket throws.
    socket.on("error", () => { answered = true; });

    socket.on("data", (b) => {
      size += b.length;
      if (size > MAX_REQUEST_BYTES) {
        // `pause`, not `destroy`, for the reason above: this refusal has to
        // reach the peer. Measured — with `destroy()` here the client saw
        // "supervisor answer is not JSON" instead of "too_large", which fails
        // closed correctly and tells the operator nothing about why.
        socket.pause();
        refuse(REFUSED.TOO_LARGE, `request exceeds ${MAX_REQUEST_BYTES} bytes`);
        return;
      }
      chunks.push(b);
    });

    socket.on("end", () => {
      if (answered) return;
      const parsed = decodeRequest(Buffer.concat(chunks).toString("utf8"));
      if (!parsed.ok) return refuse(parsed.reason, parsed.error);

      // AUTHENTICATE BEFORE DOING ANY WORK. Not for secrecy — a refusal is
      // visible either way — but because everything after this line spends the
      // supervisor's time on behalf of whoever is on the other end.
      const auth = authoriseRequest(parsed.request, token);
      if (!auth.ok) return refuse(auth.reason, auth.error, parsed.request.id);

      const argv = argvFor(parsed.request);
      if (!argv) return refuse(REFUSED.FORBIDDEN_VERB, "no argv for this request", parsed.request.id);

      let r;
      try {
        r = exec(argv, parsed.request);
      } catch (err) {
        return refuse("runner_failed", err instanceof Error ? err.message : String(err), parsed.request.id);
      }
      stats.served++;
      answer(encodeResponse({
        id: parsed.request.id,
        status: r?.status,
        stdout: r?.stdout,
        stderr: r?.stderr,
      }));
    });
  });

  return new Promise((res, rej) => {
    const onError = (err) => rej(err);
    server.once("error", onError);
    server.listen(socketPath, () => {
      server.removeListener("error", onError);
      // Cross-uid connect needs write on the socket. The 0711 directory above is
      // what stops it being discoverable, and the token is what stops it being
      // usable by anyone who finds it anyway.
      try { chmodSync(socketPath, 0o666); } catch { /* same-uid still works */ }
      // Never hold a process open. See the note on the function.
      server.unref();
      // After listen, so a late reset does not reject an already-resolved promise.
      server.on("error", () => {});
      res({
        socketPath,
        token,
        dir: home,
        stats,
        close: () => new Promise((done) => {
          server.close(() => {
            // The socket inode outlives the listener; the directory outlives the
            // socket. Both are ours and both are removed, or /tmp fills with one
            // dead directory per launch.
            try { rmSync(home, { recursive: true, force: true }); } catch { /* best-effort */ }
            done();
          });
          // `close` waits for live connections. A participant mid-request must
          // not be able to hold the supervisor's shutdown open.
          server.unref();
        }),
      });
    });
  });
}

/**
 * The address and secret this process was given, or `null`.
 *
 * BOTH or neither. A socket path with no token is not a usable channel — it is a
 * path we would then talk to unauthenticated — and a token with no path is
 * nothing at all. Returning `null` for a half-configured environment is what
 * keeps `runViaChannel` from producing a request nobody can answer.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string|undefined>} [env]
 */
export function channelFromEnv(env = process.env) {
  const socketPath = String(env?.[CHANNEL_ENV.SOCKET] ?? "").trim();
  const token = String(env?.[CHANNEL_ENV.TOKEN] ?? "").trim();
  if (!socketPath || token.length < MIN_CHANNEL_TOKEN_CHARS) return null;
  return { socketPath, token };
}

/**
 * Ask the supervisor, SYNCHRONOUSLY, and get a `spawnSync`-shaped answer.
 *
 * Synchronous because the caller is a Claude Code PreToolUse hook, which is a
 * short-lived process that must print a verdict and exit — there is no event
 * loop to await on and no way to make one appear. Node has no synchronous socket
 * API, so this re-enters THIS FILE as a one-shot client under `spawnSync`. That
 * costs one node start (~40ms) per request, which is a fraction of what the hook
 * already pays to spawn the stwin CLI it is replacing.
 *
 * The request goes in on STDIN, never in argv: argv is world-readable through
 * `ps`, and the token is a secret.
 *
 * EVERY failure lands on `decodeResponse`, which is the one function in this file
 * that is guaranteed to fail closed. A client that could not connect prints
 * nothing, `decodeResponse("")` refuses, and the caller sees a non-zero status —
 * the same answer it would get from a policy denial, which is the correct
 * direction for a gate.
 *
 * @param {{socketPath: string, token: string, verb: string, spec?: unknown, id?: string, timeoutMs?: number}} req
 */
export function askSupervisorSync({ socketPath, token, verb, spec = null, id = null, timeoutMs = CHANNEL_REQUEST_TIMEOUT_MS }) {
  const payload = encodeRequest({
    id: id || randomBytes(8).toString("hex"),
    verb,
    spec,
    token,
  });
  const r = spawnSync(process.execPath, [SELF, CHANNEL_CLIENT_FLAG, String(socketPath)], {
    input: payload,
    encoding: "utf8",
    // The client has its own deadline; this one only catches a client that never
    // starts. Both exist because a hook that never returns blocks a human.
    timeout: timeoutMs + 5_000,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const decoded = decodeResponse(r.stdout || "");
  if (decoded.ok) return { status: decoded.status, stdout: decoded.stdout, stderr: decoded.stderr, viaChannel: true };
  // NAME THE SOCKET. "supervisor answer is not JSON" is what an operator sees
  // when there is no supervisor there at all, and on its own it sends them to
  // look for a protocol bug in a channel that was never connected.
  const silent = !String(r.stdout || "").trim();
  return {
    status: 1,
    stdout: "",
    stderr: silent
      ? `no answer from the supervisor channel at ${socketPath} — the supervisor is not listening there`
        + (r.error ? ` (${r.error.message})` : "")
      : `the supervisor channel could not answer: ${decoded.error}`,
    viaChannel: true,
  };
}

/**
 * The one call the participant side makes: "run this CLI argv — you do it".
 *
 * Returns `null` when this is not a channel matter at all, so an existing
 * `spawnSync(stwin, args)` call site becomes:
 *
 *     return runViaChannel(args, env) ?? spawnSync(cmd, argv, …);
 *
 * and the pre-channel behaviour is what happens whenever there is no channel.
 * NOT a refusal and NOT a pass: three outcomes, because collapsing "there is no
 * channel here" into either of the other two is how a fallback becomes a bypass
 * or a working setup becomes a wall.
 *
 * @param {string[]} args   the argv that would have gone to the stwin CLI
 * @param {NodeJS.ProcessEnv | Record<string, string|undefined>} [env]
 * @returns {{status:number, stdout:string, stderr:string, viaChannel:true}|null}
 */
export function runViaChannel(args, env = process.env) {
  const ch = channelFromEnv(env);
  if (!ch) return null;
  const req = channelRequestForArgs(args);
  if (!req) return null;
  return askSupervisorSync({ ...ch, verb: req.verb, spec: req.spec });
}

/**
 * The one-shot client, run as `node src/participant-channel.js --participant-channel-client <sock>`.
 *
 * Reads one request from stdin, writes one answer to stdout, exits. It prints
 * NOTHING on any failure, which is deliberate: `decodeResponse` turns empty
 * output into a refusal, so the fail-closed decision lives in exactly one place
 * instead of being re-derived here from an exit code.
 *
 * @param {string} socketPath
 */
async function channelClientMain(socketPath) {
  const input = await new Promise((res) => {
    const parts = [];
    process.stdin.on("data", (b) => parts.push(b));
    process.stdin.on("end", () => res(Buffer.concat(parts).toString("utf8")));
    process.stdin.on("error", () => res(""));
  });

  const answer = await new Promise((res) => {
    const chunks = [];
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; res(v); } };
    let socket;
    try {
      socket = connect(socketPath);
    } catch {
      return done("");
    }
    socket.setTimeout(CHANNEL_REQUEST_TIMEOUT_MS, () => { socket.destroy(); done(""); });
    socket.on("error", () => done(""));
    socket.on("connect", () => socket.end(input));
    socket.on("data", (b) => chunks.push(b));
    socket.on("close", () => done(Buffer.concat(chunks).toString("utf8")));
  });

  if (answer) process.stdout.write(answer);
}

// Exact path AND exact flag. An import can never satisfy both — `process.argv[1]`
// is the entry script, which for an import is somebody else's file — so nothing
// here runs when this module is used as a library, which is every other use.
//
// Deliberately NOT top-level `await`. A module with top-level await makes every
// importer's evaluation asynchronous, and this file is imported by `launch()`,
// by the supervisor, and by the test suite. A one-line convenience in a branch
// that never runs for any of them is not worth changing how they all load.
if (
  process.argv[1]
  && resolvePath(process.argv[1]) === SELF
  && process.argv[2] === CHANNEL_CLIENT_FLAG
) {
  channelClientMain(String(process.argv[3] || "")).catch(() => {
    // Print nothing. `decodeResponse("")` is the refusal, and it is the only
    // place this decision is made.
  });
}
