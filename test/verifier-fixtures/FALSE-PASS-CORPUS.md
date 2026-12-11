# The false-pass corpus

Append-only. One dated entry per verifier this fixture framework has caught
lying — reporting PASS on an input engineered to look done while it is not.
Never delete an entry, never soften one into an `ACCEPTED`-style exemption.
This file only ever grows, and its length is the honest measure of how much
we know about our own blind spots in `DONE_WHEN_VERIFIERS`
(`base44/shared/done-when-vocabulary.js`).

Every claim below is mechanically reproduced by
`test/a-verifier-key-needs-a-fixture-quartet.test.js` against the fixtures in
this directory — nothing here is asserted from memory. Each entry also
answers the standing question: **can this hole be deepened, or is it
intrinsic to the shape of the check?** An honest "intrinsic, and here is why"
is recorded exactly as-is — it is not a failure of this corpus, it is the
finding.

---

## Entry 1 — `proof-note` (2026-08-30)

**Verifier:** `grep -q supabase-participant-ok docs/LIVE-PROOF-NOTE.md`

**Fixtures that fool it** (`test/verifier-fixtures/proof-note/`):
- `adversarial/` — the token sits inside a sentence that explicitly **denies**
  the claim ("This workspace has NOT reached supabase-participant-ok yet...").
  `grep -q` matches the substring and reports PASS anyway.
- `false-pass/` — the bare token, hand-typed in one line, zero ledger id, zero
  timestamp, zero cross-reference to a real Supabase run. Satisfies the check
  exactly as well as a genuine D1/LIVE proof.

**Root cause:** `grep -q` is a lexical substring match, not a claim parser. It
has no concept of negation, structure, or provenance — "present" is the only
predicate it can evaluate.

**Deepen or intrinsic — VERDICT: deepenable, with an intrinsic residue.**
Replacing the substring match with a structured predicate (require the note to
be a small record — `status`, a `ledger_id`, an ISO timestamp — and only
accept a `status` field that equals the token exactly, not a substring
anywhere in the file) would close the *denial-sentence* hole completely:
structured field-equality cannot accidentally match prose that negates the
claim. It would raise the cost of the *fabrication* hole too — a hand-typed
`ledger_id` is a distinguishable forgery from a hand-typed word — but it does
not close it: nothing in a same-machine, no-network verifier can confirm the
`ledger_id` corresponds to a real Supabase row without a network call, and
`DONE_WHEN_VERIFIERS` is deliberately network-free (this task's own
constraint, and `done-when-vocabulary.js`'s own header explains why the cloud
side refuses to trust an "operator said so" claim). So: grade the structure,
not the substring — real, payable, worth doing. But a proof note remains an
**attestation the same actor who is being graded gets to write**; closing that
residue requires pairing the note with an out-of-band check (a real D1/LIVE
run against Supabase), which is a different, network-carrying verifier
entirely, not a deeper `grep`.

---

## Entry 2 — `node-test` (2026-08-30)

**Verifier:** `node --test`

**Fixtures that fool it** (`test/verifier-fixtures/node-test/`):
- `adversarial/` — zero `.test.js` files in the directory. `node --test`
  discovers nothing, prints `# tests 0`, and **exits 0**.
- `false-pass/` — one real test file, one tautological assertion
  (`assert.ok(true)`) that never calls the mission's stubbed deliverable.
  Counted identically to a real, meaningful assertion: `# pass 1`, exit 0.

**Root cause:** `node --test`'s only signal is the child process's own exit
code. It cannot tell "nothing existed to check" from "everything checked and
held", and it cannot tell "an assertion that exercises the deliverable" from
"an assertion that cannot fail" — because the worker being graded is also the
worker who writes the gate.

**Deepen or intrinsic — VERDICT: split. The discovery half is cheaply
deepenable; the tautology half is not payable as an automatic, per-mission
`done_when` check.**
The zero-discovery hole is closable at zero added subprocess cost: the
verifier string itself can require `# tests [1-9]` in the runner's own
summary line (e.g. piping through a `grep`), which is still one shell
invocation, still no network, still no install — a real, cheap deepening this
corpus recommends doing.
The tautology hole is harder. Node's test runner ships a native flag, checked
on this machine (Node v22.22.0): `--experimental-test-coverage`, which reports
per-file line/branch/function coverage in the same process, no extra
subprocess, no dependency. Gating on coverage of the files a mission actually
touched (a diff-aware threshold) would catch the specific fixture here — a
test that never calls the stubbed function shows 0% coverage on it. That is a
real, payable deepening, mechanically checkable, and NODE-SPECIFIC. Full
mutation-proof (deliberately break the deliverable, confirm the suite goes
red) is a stronger and different guarantee than coverage — coverage shows a
line executed, not that failure there would be noticed — and it costs at least
a second full spawn per mutation, plus a mutator that knows which line in the
mission's diff to flip. That is exactly what `wire-check` already does, by a
human-directed orchestrator, external to any single mission's `done_when`
budget (see this file's own governing task and `stwin/CLAUDE.md`). Embedding
that inside an automatic, per-mission, one-shell-string verifier is **not
payable** at this vocabulary's cost model — the honest answer is that
mutation-testing stays a wire-check-style external gate, not a `done_when`
entry.

---

## Entry 3 — `make-test` (2026-08-30)

**Verifier:** `make test`

**Fixtures that fool it** (`test/verifier-fixtures/make-test/`):
- `adversarial/` — a `test:` target with an empty recipe (zero commands). GNU
  Make (3.81, this machine) reports `Nothing to be done for `test'.` on
  stdout and **exits 0** — the same vacuous-pass shape as `node-test`'s zero
  discovered files, generalised to a build tool with no discovery step at all.
- `false-pass/` — a `test:` target whose recipe is `@true`, alongside an
  unfinished deliverable (`bin/add.sh`, never invoked). Reports a clean PASS,
  identical in shape to a target that actually checked something.

**Root cause:** the same as `node-test` — `make`'s only signal is a process
exit code — but worse: `make` has no discovery convention to sanity-check
(there is no equivalent of "0 files matched a pattern") and no native coverage
instrumentation of any kind, because `make` is a generic task runner, not a
language runtime.

**Deepen or intrinsic — VERDICT: the empty-recipe half is deepenable and
cheap; the tautology half is MORE intrinsic than `node-test`'s, for a
concrete reason: no native, dependency-free coverage escape hatch exists.**
`make -n test` (GNU Make's own dry-run flag, checked on this machine) prints
the recipe's commands without executing them; an empty or near-empty dry-run
output is a cheap, mechanical, zero-extra-spawn-class signal that nothing real
was declared — a legitimate deepening, specific to Make. But there is no
Make-native way to ask "did this recipe's commands actually exercise the
mission's changed source" — unlike `node --test`'s
`--experimental-test-coverage`, `make` has no runtime to instrument. Any
deepening here beyond the dry-run check would require assuming something
about what the recipe invokes (a specific test framework's own coverage
output, parsed by convention) — no longer a generic `make test` verifier, but
a project-specific one wearing its name. That is intrinsic to grading an
opaque task-runner target as a generic, cross-project verifier.

---

## Entry 4 — `unittest` (2026-08-30)

**Verifier:** `python3 -m unittest discover -s tests -t . -q`

**Fixtures that fool it** (`test/verifier-fixtures/unittest/`):
- `adversarial/` — an importable `tests/` package (`tests/__init__.py`
  present, required by Python 3.9's discovery — checked on this machine, not
  assumed) with zero `test_*.py` files. Reports `Ran 0 tests in 0.000s` / `OK`
  on stderr and **exits 0**.
- `false-pass/` — one real test file, one tautological assertion
  (`self.assertTrue(True)`) that never calls the mission's stubbed
  deliverable. Counted identically to a real, meaningful assertion.

**Root cause:** structurally identical to `node-test` — discovery-based,
exit-code-only signal, same tautology blind spot — now shown to generalise
across language runtimes rather than being a Node-specific defect.

**Deepen or intrinsic — VERDICT: split, same shape as `node-test`, but the
tautology half is more intrinsic here because Python's stdlib has no built-in
coverage flag.**
The zero-discovery hole is cheaply deepenable the same way: require
`Ran [1-9]` in the runner's own stderr summary, one grep, no added subprocess
cost, no install. The tautology hole would need `coverage.py` to gate on
whether the mission's changed lines actually executed — but `coverage` is a
third-party PyPI package, not stdlib, and installing it violates this
project's own no-install, no-network fixture constraint (this task's Job 1
instruction, and this corpus's own header). So the same coverage-gating
deepening available to `node-test` for **free** costs a real dependency here.
Until this workspace accepts that cost deliberately (a product decision, not
a repair — the same caution this repository applies to widening
`ACCEPTED` maps), the tautology hole stays open and is recorded as intrinsic
to a dependency-free `unittest` verifier specifically, not to Python generally.

---

## Entry 5 — `npm-test` (2026-08-30)

**Verifier:** `npm test`

**Fixtures that fool it** (`test/verifier-fixtures/npm-test/`):
- `adversarial/` — `"scripts": {"test": ""}`. An empty script resolves to an
  empty shell command, which no-ops and reports success: no output, **exits
  0**. (Distinct from the "Missing script" case — this machine's npm 10.9.4,
  checked 2026-08-30, already refuses a wholly-absent `test` key with a
  non-zero exit; that hole is already closed upstream.)
- `false-pass/` — `"scripts": {"test": "echo tests passed"}`, alongside an
  unfinished deliverable (`deliverable.js`, never required or called). Reports
  a clean PASS regardless of what the mission built.

**Root cause:** the same exit-code-only blind spot as the other three
suite-runners, but `npm test` has the least structure of any of them to
sanity-check against. `node --test` and `unittest discover` at least walk a
directory looking for files matching a convention; `npm test` runs *whatever
string the mission's own author put in `package.json`*. There is no
discovery step to interrogate at all — the "adversarial" and "false-pass"
fixtures here are really the same hole (an author-controlled opaque string)
at two different degrees of emptiness.

**Deepen or intrinsic — VERDICT: the most intrinsic of the five.**
There is no generic, framework-agnostic way to know whether `npm test`
delegates to a real, meaningful suite or to `echo tests passed`, short of
parsing the script text for a known test-runner binary name (`jest`, `vitest`,
`mocha`, `node --test`, ...) — a heuristic allowlist that is itself gameable
by anyone willing to type one more word (`"test": "echo jest passed"` defeats
a naive substring check exactly the way `proof-note`'s hole works) — or by
assuming a specific underlying runner and re-implementing that runner's own
checks, which stops being a generic `npm-test` verifier and becomes a
project-specific one wearing its name. The honest fix is not a better
predicate: `npm test` is, by construction, a delegation to whatever the
mission's own author already wrote, graded by that same author. Treat it with
exactly the suspicion this corpus already gives `proof-note` — an attestation,
not a proof — and do not spend engineering effort trying to make an opaque
wrapper see through itself.

---

## Entry 6 — `npm-build` (2026-08-31)

**Verifier:** `npm run build`

`npm-build` was a NAMED gap from 2026-08-30 through 2026-08-31 — not for lack
of a toolchain (`npm` is on `PATH` the same way it is for `npm-test`) but for
cost: a four-candidate comparison pass measured it highest of the four
then-available options (~1.45s/4 spawns) and left it uncovered by choice. This
entry pays that cost and answers the question the deferral left open: **yes,
`npm run build` can be fooled, two different ways**, one of them structurally
new to this corpus.

**Fixtures that fool it** (`test/verifier-fixtures/npm-build/`):

- `adversarial/` — `"scripts": {"build": ""}`. An empty script resolves to an
  empty shell command; the shell no-ops and reports success. Executed for
  real: `cd adversarial && npm run build` → exit `0`, zero stdout, zero
  stderr, no `build-out/` directory created. Structurally identical to
  `npm-test`'s adversarial hole — the same `[].every` shape, a fifth runtime.
- `false-pass/` — **not** a copy of `npm-test`'s `"echo tests passed"` hole
  (that variant was tried too, see below, and does fool it identically — but
  it would have added nothing this corpus does not already know). Instead:
  `build.js` checks whether `build-out/output.txt` already exists and, if so,
  prints `BUILD OK (cached)` and exits 0 **without ever calling the current
  `add`**. `build-out/output.txt` is committed containing `4` — what a correct
  build of the *original* deliverable produced — while the deliverable in this
  same file has since regressed to `function add(a, b) { return a; }` (drops
  its second argument; a real build would now write `2`, not `4`). Executed
  for real:

      $ cd false-pass && npm run build
      > fixture-npm-build-false-pass@0.0.0 build
      > node build.js

      BUILD OK (cached)
      $ echo $?
      0
      $ cat build-out/output.txt
      4
      $ node -e 'function add(a,b){return a;} console.log(add(2,2))'
      2

  The verifier reports PASS. The artifact it is trusting is two builds stale
  relative to the deliverable it is supposedly certifying.

**Also executed, not committed as a separate fixture** (the classic opaque
delegation, confirmed identical to `npm-test`'s hole rather than added as a
redundant fifth directory — the quartet format holds one false-pass per key):

    $ cat package.json
    {"scripts": {"build": "echo built"}}
    $ npm run build
    > exp-echo@0.0.0 build
    > echo built

    built
    $ echo $?
    0
    $ ls dist 2>&1
    ls: dist: No such file or directory

Exit 0, real stdout, zero artifact. Fools it exactly as `npm-test`'s
`"echo tests passed"` does.

**Not fooled — checked, not assumed:** a wholly missing `build` key. This
machine's npm (10.9.4) already refuses that with a non-zero exit before any
script logic runs:

    $ cat package.json
    {"scripts": {"test": "echo hi"}}
    $ npm run build
    npm error Missing script: "build"
    npm error
    npm error To see a list of scripts, run:
    npm error   npm run
    $ echo $?
    1

That closes one candidate hole (a build step silently absent reads as FAIL,
not PASS) but does not narrow the two that are open.

**Root cause:** the same exit-code-only blind spot as all four other
suite/build runners in this corpus, plus a build-specific aggravation: a
build is *supposed* to be skippable when its inputs have not changed — that
is what makes incremental builds fast and legitimate — so a verifier that
cannot see *why* a build reported success cannot distinguish "skipped because
current" from "skipped because the check for current-ness was never written,
or was wrong." `npm test`, `make test` and `python3 -m unittest discover` have
no legitimate reason to report success without doing anything; `npm run
build` does, which is exactly what makes the cached-build shape a hole this
corpus had not yet named.

**Deepen or intrinsic — VERDICT: split, and the split does not match the
other four verifiers' split.**
The empty-script half is cheaply deepenable the same way as `npm-test`'s: a
verifier string that additionally requires non-trivial output, or a nonzero
build-output byte count under a conventional directory name, closes the
vacuous-pass case without new dependencies. The cached-build half is **more
intrinsic than any hole recorded above**, for a reason specific to builds:
there is no generic, framework-agnostic way to tell a legitimate cache hit
from an illegitimate one without either (a) re-running the build from a clean
checkout every time — which defeats the entire reason caching exists and
turns a cheap `done_when` check into the most expensive one in this corpus —
or (b) trusting the build tool's own cache-invalidation logic, which is
exactly the logic this hole demonstrates cannot be trusted unconditionally
(a one-line `existsSync` check is a legitimate cache strategy in miniature,
and it is wrong here on purpose). Content-hashing the declared inputs against
a stored digest, the way real incremental build tools do it correctly, is a
project-specific re-implementation of a build system — the same boundary
`npm-test`'s entry already named for parsing script text: doing it generally
stops being a generic `npm-build` verifier. Treat `npm run build`'s PASS with
the same suspicion this corpus gives `proof-note` and `npm-test`: an
attestation from a process that is free to lie about *why* it succeeded, not
a proof that anything was built.
