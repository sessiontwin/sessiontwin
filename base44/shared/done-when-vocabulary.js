/**
 * What the cloud may accept as a definition of done — G-4, the server half.
 *
 * THE CHAIN THIS FILE BREAKS, from the cloud's end:
 *
 *   POST /report {done_when}          caller-supplied string
 *     → Contract check description    stored verbatim
 *     → claim response .done_when     handed back to a linked machine
 *     → runMission({doneWhen}) → stwin init --done-when <s> → a shell
 *
 * `morning/lib/done-when.js` already closed the last hop: a claimed `done_when`
 * is resolved against a vocabulary of locally-defined verifiers before one byte
 * of it can reach a process. This file is the other end of the same rule, and it
 * exists because a machine-side refusal is a refusal that has already been
 * *delivered*. The founder's laptop is not the only place that string travels —
 * it sits in a Contract row, it renders in the dashboard, it is handed to every
 * worker that claims the mission, and it survives a worker that forgets to pass
 * `provenance: "remote"`. So the cloud refuses it too, at the boundary, before a
 * Mission or a Contract exists.
 *
 * THE RULE: what the wire may carry is a *choice among verifiers the machine
 * already knows* — a name, or a spelling of one that resolves exactly and
 * totally. Never a command. `npm test` is a choice; `npm test && rm -rf /` is a
 * string, and strings are refused by name with the accepted set attached.
 *
 * WHY THIS DUPLICATES morning/lib/done-when.js RATHER THAN IMPORTING IT.
 * Base44 functions run in Deno from a flat `shared/` copy (see bin/prepare.js);
 * they cannot reach into a sibling npm package on the founder's disk, and
 * `shared/` may not import node builtins (bin/verify.js enforces it) while
 * morning's module reads the operator's home directory. The two lists are
 * therefore kept honest by a test rather than by a module boundary:
 * `test/done-when-drift.test.js` loads morning's real file and fails if the
 * vocabularies stop agreeing. That is the point — a duplicated list nobody
 * checks is a list that has already drifted.
 *
 * WHY THE CLOUD IS STRICTER THAN THE MACHINE, DELIBERATELY.
 * The machine has a second door: `~/.morning/allowed-commands`, an operator file
 * on the operator's own disk that no network request can edit. The cloud has no
 * such door and must not pretend to — it cannot see that file, cannot know which
 * of a workspace's machines has it, and an "operator said so" claim arriving
 * over the wire is exactly the assertion this file refuses. So the cloud accepts
 * the vocabulary and nothing else. A bespoke local predicate stays reachable the
 * way it was authorised: typed at the machine that allows it.
 */

/**
 * Verifiers a linked machine knows how to run.
 *
 * MUST equal `VERIFIERS` in morning/lib/done-when.js, key for key and value for
 * value. `test/done-when-drift.test.js` is what makes "must" mean something.
 */
export const DONE_WHEN_VERIFIERS = Object.freeze({
  "npm-test": "npm test",
  "npm-build": "npm run build",
  "yarn-test": "yarn test",
  "pnpm-test": "pnpm test",
  "node-test": "node --test",
  "pytest": "python3 -m pytest -q",
  "unittest": "python3 -m unittest discover -s tests -t . -q",
  "cargo-test": "cargo test",
  "go-test": "go test ./...",
  "make-test": "make test",
  "dotnet-test": "dotnet test",
  "mvn-test": "mvn -q test",
  "gradle-test": "./gradlew test",
  // D1 / LIVE proof artifact — keep identical to morning/lib/done-when.js.
  "proof-note": "grep -q supabase-participant-ok docs/LIVE-PROOF-NOTE.md",
  // Document departments: each key runs exactly one department grader, a fixed string.
  // test/ is where bin/generate-department.js puts graders in this layout; a repo that keeps
  // tests elsewhere fails the verifier loudly (file not found), it never passes.
  "dept-marketing": "node --test test/a-marketing-claim-that-cannot-be-graded-is-not-a-mission.test.js",
  "dept-content": "node --test test/a-document-a-reader-cannot-act-on-is-not-a-deliverable.test.js",
  "dept-sales": "node --test test/an-outreach-a-machine-wrote-may-not-name-a-stranger.test.js",
  "dept-product": "node --test test/a-spec-engineering-cannot-check-is-not-a-spec.test.js",
  "dept-research": "node --test test/a-finding-nobody-can-trace-is-not-research.test.js",
  "dept-design": "node --test test/a-design-a-builder-cannot-implement-is-a-picture.test.js",
  "dept-growth": "node --test test/an-experiment-with-no-kill-rule-is-a-wish.test.js",
  "dept-analytics": "node --test test/a-metric-with-no-source-is-a-rumour.test.js",
  "dept-finance": "node --test test/a-number-nobody-can-rerun-is-not-a-model.test.js",
  "dept-cs": "node --test test/a-reply-a-machine-wrote-is-sent-by-a-human.test.js",
  "dept-legal": "node --test test/a-policy-that-describes-no-system-is-an-intention.test.js",
  "dept-operations": "node --test test/a-process-with-no-owner-is-not-a-process.test.js",
  "dept-people": "node --test test/a-role-with-no-rejection-rule-is-a-wish-list.test.js",
  "dept-founder-brand": "node --test test/a-founder-post-is-sent-by-the-founder.test.js",
  "dept-ceo": "node --test test/a-decision-with-no-default-is-a-delay.test.js",
});

/** The accepted wire values, in the order a refusal should name them. */
export const DONE_WHEN_VERIFIER_NAMES = Object.freeze(Object.keys(DONE_WHEN_VERIFIERS));

/**
 * Extra spellings that resolve to a verifier — the compatibility half.
 *
 * MUST equal the second alias table in morning/lib/done-when.js. Existing
 * clients say `pytest -q`, not `pytest`, and refusing those would break every
 * honest workspace to close a hole that `pytest -q` is not.
 */
const EXTRA_SPELLINGS = Object.freeze({
  "npm run test": "npm-test",
  "npm-run-test": "npm-test",
  "npm run build": "npm-build",
  "pytest -q": "pytest",
  "python -m pytest -q": "pytest",
  "python3 -m pytest": "pytest",
  "python -m unittest discover -s tests -t . -q": "unittest",
  "python3 -m unittest discover -q": "unittest",
  "go test ./...": "go-test",
  "cargo test": "cargo-test",
  "gradlew-test": "gradle-test",
});

/**
 * Every spelling that resolves, built exactly the way the machine builds it:
 * the NAME, the exact canonical command text, then the extra spellings.
 */
const ALIASES = new Map();
for (const [id, command] of Object.entries(DONE_WHEN_VERIFIERS)) {
  ALIASES.set(id, id);
  ALIASES.set(command.toLowerCase(), id);
}
for (const [spelling, id] of Object.entries(EXTRA_SPELLINGS)) ALIASES.set(spelling, id);

/**
 * Every spelling this side accepts, exposed so the drift test can enumerate the
 * accepted set instead of sampling it. A corpus can only catch a lax spelling it
 * happens to contain; this catches every one, by construction.
 */
export const DONE_WHEN_SPELLINGS = Object.freeze([...ALIASES.keys()]);

/**
 * Collapse runs of whitespace and case. Nothing else.
 *
 * No punctuation is touched, because punctuation is where the payload lives:
 * `;`, `&&`, `|` and `$(` are the difference between a verifier and a shell
 * program, and a normaliser that "tidied" them would be the vulnerability.
 * The match below is EXACT and TOTAL against the result — there is no prefix
 * match and no "starts with a known verifier".
 */
function normalise(raw) {
  return String(raw ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** The description prefix a machine parses back out as an executable done_when. */
export const DONE_WHEN_CHECK_PREFIX = "Local verification: ";

/**
 * The prefix for a `done_when` the cloud recorded but will not hand to a worker.
 *
 * It is deliberately NOT `Local verification:` — `doneWhenFromContract` matches
 * that prefix and only that prefix, so a quarantined string is structurally
 * unable to round-trip, not merely unlikely to. The text is kept because
 * deleting it would lose the audit trail of what was attempted.
 */
export const DONE_WHEN_QUARANTINE_PREFIX = "Local note (not an authorised verifier, never executed): ";

/**
 * Decide what a `done_when` off the wire may become.
 *
 * @param {unknown} raw exactly what the caller sent
 * @returns {{ok: true, verifier: string|null, command: string|null, source: "absent"|"vocabulary"}
 *          |{ok: false, error: string, accepted: readonly string[], blocked: {missing: string, why: string, do: string}}}
 */
export function resolveDoneWhen(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";

  // Absent is not a refusal. The mission simply did not name a definition of
  // done, and the machine's own locally-authored default applies. Nothing came
  // off the wire, so nothing is marked as having come off it.
  if (!text) return { ok: true, verifier: null, command: null, source: "absent" };

  const verifier = ALIASES.get(normalise(text));
  if (verifier) {
    return {
      ok: true,
      verifier,
      // The command text belongs to the machine, not to the wire. The wire chose.
      command: DONE_WHEN_VERIFIERS[verifier],
      source: "vocabulary",
    };
  }

  return {
    ok: false,
    error: `done_when must name a verifier this workspace's machines know — got ${JSON.stringify(text.slice(0, 200))}`,
    accepted: DONE_WHEN_VERIFIER_NAMES,
    blocked: {
      missing: "an accepted done_when verifier",
      why: "A done_when that arrived over the network is never executed as a command. "
        + "It must name one of the verifiers a linked machine already knows, and this one matched none.",
      do: `Send done_when as one of: ${DONE_WHEN_VERIFIER_NAMES.join(", ")}`
        + " — or omit it and the machine runs its own default."
        + " A bespoke local predicate is authorised on the machine that runs it"
        + " (`morning allow \"<command>\"`, then `morning run --done-when \"<command>\"`), never from the cloud.",
    },
  };
}

/**
 * The Contract check description for a `done_when`, and whether it was refused.
 *
 * A recognised value is stored as its verifier NAME, not as command text: the
 * name is what the wire is allowed to carry both ways, and it keeps the row
 * free of anything that reads like something to run. An unrecognised value is
 * quarantined under a prefix `doneWhenFromContract` cannot parse.
 *
 * @param {unknown} raw
 * @param {string} fallbackDescription used when no done_when was named
 */
export function doneWhenCheckDescription(raw, fallbackDescription) {
  const resolved = resolveDoneWhen(raw);
  if (resolved.ok) {
    return resolved.verifier
      ? { description: `${DONE_WHEN_CHECK_PREFIX}${resolved.verifier}`, verifier: resolved.verifier, rejected: null }
      : { description: fallbackDescription, verifier: null, rejected: null };
  }
  const text = String(raw ?? "").trim().slice(0, 200);
  return {
    description: `${DONE_WHEN_QUARANTINE_PREFIX}${text}`,
    verifier: null,
    rejected: { raw: text, why: resolved.error, accepted: DONE_WHEN_VERIFIER_NAMES },
  };
}

/**
 * What a claiming machine is handed for a `done_when` read off a stored Contract.
 *
 * Rows written before this vocabulary existed carry free-form command text under
 * the executable prefix. They are re-checked here on the way out, so a mission
 * that was already sitting in the queue when the boundary closed cannot deliver
 * its payload to the next worker that claims it.
 *
 * A refused legacy value becomes `null` rather than an error: the mission is not
 * the attacker, it is a queued unit of work, and the machine's own default
 * verifier is a real bar. The refusal travels beside it so the record does not
 * read as though the enqueuer's definition of done was honoured.
 *
 * @param {unknown} raw the value parsed out of the Contract
 * @returns {{done_when: string|null, done_when_rejected: {raw: string, why: string, accepted: readonly string[]}|null}}
 */
export function doneWhenForWorker(raw) {
  const resolved = resolveDoneWhen(raw);
  if (resolved.ok) return { done_when: resolved.verifier, done_when_rejected: null };
  return {
    done_when: null,
    done_when_rejected: {
      raw: String(raw ?? "").trim().slice(0, 200),
      why: resolved.error,
      accepted: DONE_WHEN_VERIFIER_NAMES,
    },
  };
}

/**
 * The network-boundary gate: accept a verifier, or refuse with a 400 that says why.
 *
 * Lives here rather than in a handler because there is more than one boundary that
 * takes `done_when` off the wire — `report` (enqueue/start) and `workspace`
 * (start_machine_mission) — and two hand-written 400 bodies drift. The refusal
 * shape is part of the contract with clients, so it belongs next to the vocabulary
 * that decides it.
 *
 * Returns `{ verifier }` on success or `{ error: Response }` to return as-is.
 *
 * @param {unknown} raw
 * @returns {{verifier: string|null, error?: undefined} | {error: Response, verifier?: undefined}}
 */
export function doneWhenGate(raw) {
  const resolved = resolveDoneWhen(raw);
  if (resolved.ok) return { verifier: resolved.verifier };
  return {
    error: Response.json({
      error: resolved.error,
      accepted: resolved.accepted,
      blocked: resolved.blocked,
    }, { status: 400 }),
  };
}
