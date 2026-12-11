/**
 * What the cloud may accept as a definition of done — G-4, Edge half.
 *
 * Port of `base44/shared/done-when-vocabulary.js`. Keep tables identical to
 * that file and to `morning/lib/done-when.js` (drift test owns the Base44↔morning
 * bond; Edge mirrors Base44).
 *
 * Free-form shell text is refused at the wire with a 400 that names the
 * accepted verifier set. Absent done_when is allowed (machine default applies).
 *
 * ─────────────────────────────────────────────────────────────────────────
 * MEASURED FINDING, 2026-08-17 — the vocabulary cannot honestly grade THIS repo
 * ─────────────────────────────────────────────────────────────────────────
 * The hardest question this table has to answer: what predicate can a customer's
 * repository offer that is FALSE before the work and TRUE after? Against
 * `sessiontwin` today, every accepted verifier fails that test, and both halves
 * were measured — not reasoned:
 *
 *   · The suite-runners (`npm-test` and its siblings) are not hermetic. From a
 *     fleet worktree, `npm test` is 2633/2607/20-FAIL because tests such as
 *     `test/done-when-drift.test.js` resolve `../../morning/lib/done-when.js`
 *     relative to the checkout — a sibling that does not exist inside a
 *     worktree, so its `before` hook throws and the whole suite is red for a
 *     reason that has nothing to do with the mission. So no suite-runner can
 *     grade a sessiontwin stream: it is red before the work and red after.
 *
 *   · `proof-note` greps `docs/LIVE-PROOF-NOTE.md` for `supabase-participant-ok`.
 *     Measured fact: `git show HEAD:docs/LIVE-PROOF-NOTE.md` prints that token —
 *     it IS committed to the repository at HEAD. That makes `proof-note` true for
 *     any worktree of this repo, which means it cannot serve as a false-now/true-after
 *     predicate for an ordinary mission: it passes before the work and after it.
 *     It is a D1/LIVE artifact that reflects a one-time accreditation event, not a
 *     general definition of done, so the proof-note verifier always returns true
 *     against this repo and provides no meaningful signal about mission completion.
 *
 * So a fleet or chat mission enqueued against a HEALTHY sessiontwin repo cannot
 * be given an honest false-now/true-after verifier from this set. THAT IS THE
 * FINDING, and it outranks the wiring around it.
 *
 * Why the table is not widened HERE: G-4 forbids executing a string off the
 * network, so the only honest fix is to add a NAMED verifier — and this table is
 * bound key-for-key to `morning/lib/done-when.js` and `base44/shared/
 * done-when-vocabulary.js` by `test/done-when-drift.test.js`. Widening the cloud
 * side alone turns that drift test red (a guard broken, not a guard added).
 * A real widening is a single deliberate change across all three tables at once,
 * co-owned with the machine session — not a unilateral edit from the Edge. Until
 * then, the honest state for a generic sessiontwin mission is: omit done_when and
 * let the machine run its own local (operator-authorised) predicate, or make the
 * suite hermetic so a suite-runner becomes a legitimate false-now/true-after.
 */
import { sliceChars } from "./char-length.ts";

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
}) as Readonly<Record<string, string>>;

export const DONE_WHEN_VERIFIER_NAMES = Object.freeze(
  Object.keys(DONE_WHEN_VERIFIERS),
) as readonly string[];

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
}) as Readonly<Record<string, string>>;

const ALIASES = new Map<string, string>();
for (const [id, command] of Object.entries(DONE_WHEN_VERIFIERS)) {
  ALIASES.set(id, id);
  ALIASES.set(command.toLowerCase(), id);
}
for (const [spelling, id] of Object.entries(EXTRA_SPELLINGS)) ALIASES.set(spelling, id);

export const DONE_WHEN_SPELLINGS = Object.freeze([...ALIASES.keys()]) as readonly string[];

/* ── TYPED, PARAMETERISED VERIFIERS ─────────────────────────────────────────
 *
 * THE GAP THIS CLOSES. Everything above is a whole-suite command: fourteen
 * ways to say "run the tests". A founder asking for a login page cannot say
 * "done when src/login.jsx exists" — the only honest answers were to omit
 * done_when (no bar) or to name a suite that has nothing to do with the work.
 * `morning` grew two parameterised verifiers on 2026-09-17; the cloud side did
 * not, so a bar a founder typed in the office could not reach the machine.
 *
 * WHY THIS IS NOT THE WIDENING THE HEADER ABOVE FORBIDS. That paragraph
 * forbids executing a string off the network, and forbids widening one table
 * without the other two. Neither happens here. A typed done_when is an OBJECT
 * with a NAMED verifier and validated parameters — never a command line — and
 * the program that runs it (`morning/lib/typed-verifier.js`) re-validates
 * every argument with its own copy of these rules before doing anything,
 * because the contract file sits on disk between the two and a check that
 * trusts that file is a check that stopped existing.
 *
 * These rules are the SAME rules, mirrored key for key from
 * `morning/lib/done-when.js`, and `test/done-when-drift.test.js` holds the two
 * copies together over a shared corpus. Nothing is accepted here that the
 * machine would refuse, which is the only direction that matters: the cloud
 * may be stricter and the mission simply never runs; if the cloud were laxer,
 * a founder would be promised a bar the machine cannot grade.
 */
export const TYPED_DONE_WHEN_VERIFIERS = Object.freeze({
  "path-exists": Object.freeze({
    params: Object.freeze(["path"]) as readonly string[],
    describe: "exit 0 when <path> exists inside the clean checkout",
  }),
  "grep-q": Object.freeze({
    params: Object.freeze(["path", "pattern"]) as readonly string[],
    describe: "exit 0 when some line of <path> contains the literal <pattern>",
  }),
  /* THE STRONG BAR, CLOUD HALF (2026-10-07). The wire names it and nothing
   * else — no parameters, so nothing a founder types reaches a command. The
   * MACHINE half (`morning/lib/done-when.js` `resolveRepoTestsBar`) reads the
   * repository's own declared test command and writes it into the contract
   * beside a `no_changes_under` guard over the test files, so a worker that
   * adds, edits or deletes a test to go green FAILS. It is participant-
   * executed: the PASS is the repository's own tests reporting, on the
   * founder's machine — the guard stops the tests being rewritten, it does not
   * make them independent. Only a single mission carries that guard: the
   * machine refuses this bar on a fleet, and `start_fleet_mission` refuses it
   * at the door rather than queue work the machine will refuse. */
  "repo-tests": Object.freeze({
    params: Object.freeze([]) as readonly string[],
    describe: "exit 0 when the repository's own declared test command passes in the clean checkout, "
      + "and FAIL when the mission added, edited or deleted a test file; a PASS is participant-executed",
  }),
  /* THE BAR A NON-ENGINEERING EMPLOYEE CAN MEET ON A CUSTOMER'S REPOSITORY
   * (audit v2, 2026-10-20, F10). Every `dept-*` name above runs a grader file
   * that exists only in sessiontwin's own `test/`, so on a customer's
   * repository none of them can ever PASS. This bar names the department and
   * the document; the program that grades it is the machine's own copy of
   * `src/lib/department-grade.js` — the department's substance rules (its
   * layout rituals do not travel, CTO decision 2026-10-21), and every number
   * citing a line of the customer's checkout that carries it, or labelled an
   * assumption — so no grader has to exist in the customer's repository. */
  "department": Object.freeze({
    params: Object.freeze(["department", "path"]) as readonly string[],
    describe: "exit 0 when <path> in the clean checkout meets <department>'s document rules, names only "
      + "files of that checkout, and every number in it cites a path:line of that checkout carrying it "
      + "or is labelled an assumption",
  }),
}) as Readonly<Record<string, { params: readonly string[]; describe: string }>>;

/**
 * The departments a `department` bar may name: exactly the ones the string
 * vocabulary already has a `dept-*` grader for, derived rather than listed so
 * the two cannot disagree. `test/a-department-deliverable-is-graded-in-the-
 * customers-own-repo.test.js` binds this set to `department-standard.js`'s
 * ROLES, which is where each one's rules live.
 */
export const DEPARTMENT_BAR_IDS = Object.freeze(
  Object.keys(DONE_WHEN_VERIFIERS).filter((k) => k.startsWith("dept-")).map((k) => k.slice("dept-".length)),
) as readonly string[];

/** Why this `department` may not be graded, or null. Mirrors morning's typedDepartmentProblem. */
export function typedDepartmentProblem(department: unknown): string | null {
  if (typeof department !== "string") {
    return `"department" must be a string, got ${department === undefined ? "nothing" : typeof department}`;
  }
  if (!DEPARTMENT_BAR_IDS.includes(department)) {
    return `no department grader for ${JSON.stringify(sliceChars(department, 80))} — one of: ${DEPARTMENT_BAR_IDS.join(", ")}`;
  }
  return null;
}

export const TYPED_PATTERN_CAP = 256;
export const TYPED_PATH_CAP = 512;

const CONTROL_CHAR = new RegExp("[\\x00-\\x1f\\x7f]");
const LINE_BREAK = new RegExp("[\\r\\n\\x00]");

/** Why this `path` may not be graded, or null. Mirrors morning's typedPathProblem. */
export function typedPathProblem(path: unknown): string | null {
  if (typeof path !== "string") return `"path" must be a string, got ${path === undefined ? "nothing" : typeof path}`;
  if (!path.trim()) return '"path" is empty';
  if (path.length > TYPED_PATH_CAP) return `"path" is ${path.length} characters; the cap is ${TYPED_PATH_CAP}`;
  if (CONTROL_CHAR.test(path)) return '"path" contains a control character';
  if (path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:/.test(path)) {
    return `"path" is absolute (${JSON.stringify(sliceChars(path, 80))}) — a typed done_when names a path inside the repository`;
  }
  if (path.startsWith("~")) return '"path" starts with "~" — a typed done_when names a path inside the repository';
  if (path.split(/[\\/]+/).includes("..")) {
    return `"path" climbs out of the repository ("..": ${JSON.stringify(sliceChars(path, 80))})`;
  }
  return null;
}

/** Why this `pattern` may not be graded, or null. Mirrors morning's typedPatternProblem. */
export function typedPatternProblem(pattern: unknown): string | null {
  if (typeof pattern !== "string") return `"pattern" must be a string, got ${pattern === undefined ? "nothing" : typeof pattern}`;
  if (!pattern.length) return '"pattern" is empty';
  if (pattern.length > TYPED_PATTERN_CAP) return `"pattern" is ${pattern.length} characters; the cap is ${TYPED_PATTERN_CAP}`;
  if (LINE_BREAK.test(pattern)) return '"pattern" contains a newline — grep-q matches within one line';
  return null;
}

export type TypedDoneWhen = { verifier: string } & Record<string, unknown>;

/**
 * A typed done_when, validated, or the reason it is refused. Unknown keys are
 * a refusal rather than a silent drop: a founder who typed `patern` gets told,
 * instead of a bar that quietly grades something else.
 */
export function validateTypedDoneWhen(
  obj: unknown,
): { ok: true; typed: TypedDoneWhen } | { ok: false; reason: string } {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, reason: `a typed done_when is a JSON object, got ${obj === null ? "null" : Array.isArray(obj) ? "an array" : typeof obj}` };
  }
  const src = obj as Record<string, unknown>;
  const verifier = src.verifier;
  if (typeof verifier !== "string" || !verifier) {
    return { ok: false, reason: `a typed done_when names its "verifier"; this one ${verifier === undefined ? "has none" : `has ${JSON.stringify(verifier)}`}` };
  }
  const spec = Object.prototype.hasOwnProperty.call(TYPED_DONE_WHEN_VERIFIERS, verifier)
    ? TYPED_DONE_WHEN_VERIFIERS[verifier]
    : null;
  if (!spec) {
    return { ok: false, reason: `unknown typed verifier ${JSON.stringify(sliceChars(verifier, 80))} — this plane knows: ${Object.keys(TYPED_DONE_WHEN_VERIFIERS).join(", ")}` };
  }
  for (const key of Object.keys(src)) {
    if (key === "verifier" || spec.params.includes(key)) continue;
    return { ok: false, reason: `${verifier} does not take ${JSON.stringify(sliceChars(key, 80))} — only: ${spec.params.join(", ") || "no parameters"}` };
  }
  const typed: TypedDoneWhen = { verifier };
  for (const param of spec.params) {
    const problem = param === "path"
      ? typedPathProblem(src[param])
      : param === "pattern"
        ? typedPatternProblem(src[param])
        : param === "department"
          ? typedDepartmentProblem(src[param])
          : `no validator for parameter ${param}`;
    if (problem) return { ok: false, reason: `${verifier}: ${problem}` };
    typed[param] = src[param];
  }
  return { ok: true, typed };
}

/** What a founder reads for a typed bar. Never the raw JSON. */
export function describeTypedDoneWhen(typed: TypedDoneWhen): string {
  if (typed.verifier === "path-exists") return `the file ${String(typed.path)} exists`;
  if (typed.verifier === "grep-q") return `${String(typed.path)} contains ${JSON.stringify(String(typed.pattern))}`;
  if (typed.verifier === "repo-tests") {
    return "the repository's own tests pass in a clean checkout, with no test file added, edited or deleted "
      + "— a pass those tests report themselves, not an independent check";
  }
  if (typed.verifier === "department") {
    return `${String(typed.path)} meets the ${String(typed.department)} document rules, `
      + "with every number citing the file and line of this repository it came from, or labelled an assumption";
  }
  return String(typed.verifier);
}

export const DONE_WHEN_CHECK_PREFIX = "Local verification: ";
export const DONE_WHEN_QUARANTINE_PREFIX =
  "Local note (not an authorised verifier, never executed): ";

function normalise(raw: unknown): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

export type DoneWhenResolved =
  | { ok: true; verifier: string | null; command: string | null; source: "absent" | "vocabulary" }
  | {
    ok: false;
    error: string;
    accepted: readonly string[];
    blocked: { missing: string; why: string; do: string };
  };

export function resolveDoneWhen(raw: unknown): DoneWhenResolved {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { ok: true, verifier: null, command: null, source: "absent" };

  const verifier = ALIASES.get(normalise(text));
  if (verifier) {
    return {
      ok: true,
      verifier,
      command: DONE_WHEN_VERIFIERS[verifier],
      source: "vocabulary",
    };
  }

  return {
    ok: false,
    error:
      `done_when must name a verifier this workspace's machines know — got ${
        JSON.stringify(sliceChars(text, 200))
      }`,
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

export function doneWhenCheckDescription(raw: unknown, fallbackDescription: string) {
  const resolved = resolveDoneWhen(raw);
  if (resolved.ok) {
    return resolved.verifier
      ? {
        description: `${DONE_WHEN_CHECK_PREFIX}${resolved.verifier}`,
        verifier: resolved.verifier,
        rejected: null,
      }
      : { description: fallbackDescription, verifier: null, rejected: null };
  }
  const text = sliceChars(String(raw ?? "").trim(), 200);
  return {
    description: `${DONE_WHEN_QUARANTINE_PREFIX}${text}`,
    verifier: null,
    rejected: { raw: text, why: resolved.error, accepted: DONE_WHEN_VERIFIER_NAMES },
  };
}

export function doneWhenForWorker(raw: unknown, typedRaw?: unknown): {
  done_when: string | null;
  done_when_typed: TypedDoneWhen | null;
  done_when_rejected: { raw: string; why: string; accepted: readonly string[] } | null;
} {
  /* THE PARAMETERS TRAVEL WITH THE NAME (2026-09-17). `missions.done_when`
   * holds the verifier name and `missions.done_when_typed` the parameters, so
   * the worker needs both to grade a typed bar — and it needs them validated
   * HERE too, not trusted because they came out of our own database: a column
   * is a place values sit between two checks, and the program that finally
   * runs them validates a third time for the same reason.
   *
   * A stored typed bar that no longer validates is reported as REJECTED rather
   * than dropped: the worker must not be told "no bar" for a mission a founder
   * gave a bar to. */
  if (typedRaw !== undefined && typedRaw !== null) {
    const typed = validateTypedDoneWhen(typedRaw);
    if (typed.ok) {
      return { done_when: typed.typed.verifier, done_when_typed: typed.typed, done_when_rejected: null };
    }
    return {
      done_when: null,
      done_when_typed: null,
      done_when_rejected: {
        raw: sliceChars(JSON.stringify(typedRaw), 200),
        why: typed.reason,
        accepted: Object.keys(TYPED_DONE_WHEN_VERIFIERS),
      },
    };
  }
  const resolved = resolveDoneWhen(raw);
  if (resolved.ok) return { done_when: resolved.verifier, done_when_typed: null, done_when_rejected: null };
  return {
    done_when: null,
    done_when_typed: null,
    done_when_rejected: {
      raw: sliceChars(String(raw ?? "").trim(), 200),
      why: resolved.error,
      accepted: DONE_WHEN_VERIFIER_NAMES,
    },
  };
}

/** Network-boundary gate: accept a verifier name, or refuse with 400 naming accepted set. */
export function doneWhenGate(
  raw: unknown,
):
  | { verifier: string | null; typed?: TypedDoneWhen | null; error?: undefined }
  | { error: Response; verifier?: undefined; typed?: undefined } {
  /* A TYPED BAR ARRIVES AS AN OBJECT (2026-09-17). A string is the whole-suite
   * vocabulary above; an object is a named verifier with validated parameters,
   * and it is stored verbatim for the machine rather than turned into a command
   * here — the cloud never writes a command line for the machine to run. */
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const typed = validateTypedDoneWhen(raw);
    if (typed.ok) return { verifier: typed.typed.verifier, typed: typed.typed };
    return {
      error: Response.json({
        error: typed.reason,
        accepted: Object.keys(TYPED_DONE_WHEN_VERIFIERS),
        blocked: {
          missing: "a bar this machine can grade",
          why: typed.reason,
          do: 'Send {"verifier":"path-exists","path":"src/login.jsx"} or '
            + '{"verifier":"grep-q","path":"README.md","pattern":"<literal>"} — '
            + "a path inside the repository, no `..`, no absolute path — "
            + 'or {"verifier":"repo-tests"} with nothing else, '
            + 'or {"verifier":"department","department":"finance","path":"docs/finance/FINANCE-MODEL.md"}.',
        },
      }, { status: 400 }),
    };
  }
  const resolved = resolveDoneWhen(raw);
  if (resolved.ok) return { verifier: resolved.verifier, typed: null };
  return {
    error: Response.json({
      error: resolved.error,
      accepted: resolved.accepted,
      blocked: resolved.blocked,
    }, { status: 400 }),
  };
}

/** Machine claim-surface actions that must not run under a browser user JWT. */
export const MACHINE_MUTATION_ACTIONS = Object.freeze([
  "pending",
  "claim",
  "step",
  "steps",
  "close",
  /* Posted by `morning` immediately after `close`, from the same machine, with
   * the same claim token (`cloudLearnings`, morning/lib/cloud.js:1100). It
   * WRITES — asserted rows into `session_learnings` — so it belongs on this
   * list for the reason every other name is here: a browser session must not be
   * able to put words in a worker's mouth, and this action's whole subject is
   * what the company now believes. A mutating action absent from this array is
   * reachable under a user JWT; that is the shape of hole
   * `an-owner-gate-not-in-its-own-list-is-not-a-gate.test.mjs` exists for. */
  "learnings",
  /* The worker's account of which granted skills reached `.claude/skills/` on
   * its own disk — an UPDATE onto `public.skill_carries`'s `reported_*` block
   * (`report/index.ts`, action `skills_carried`). It WRITES, and what it writes
   * is the number the skill-retirement policy reads, so a browser session must
   * not be able to say a skill was carried on a worker's behalf. Same reason
   * `learnings` is on this list, one column family over.
   *
   * Its required service-token scope falls out of the ternary below this array's
   * only reader: not `pending`/`start`/`learnings`, therefore
   * `mission:claim_lease` — which is right, because it is a claim-token
   * operation about a lease this caller holds. */
  "skills_carried",
  "release",
  "start",
  /* The derived company map the scan worker uploads after scanning a
   * repository. It WRITES — inserts into `company_maps` (report/index.ts,
   * action `scan_result`) — so a browser session must not be able to
   * overwrite the map the scan produced. Same reason every other name is
   * here: a mutating action absent from this array is reachable under a
   * user JWT, which is the shape of hole
   * `a-machine-write-not-in-its-own-list-is-not-a-gate.test.mjs` exists
   * for. */
  "scan_result",
]) as readonly string[];

/**
 * Forbid user_jwt on machine mutations (claim lease / evidence / close).
 * CLI and service tokens keep access. `status` stays allowed for JWT.
 */
export function forbidUserJwtMachineMutation(
  mode: string,
  action: string,
): Response | null {
  if (mode !== "user_jwt") return null;
  if (!MACHINE_MUTATION_ACTIONS.includes(action)) return null;
  return Response.json({
    error: "forbidden — machine mutations require a CLI or service token",
  }, { status: 403 });
}
