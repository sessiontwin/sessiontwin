# Contributing to morning

## Running the suite: the result depends on the layout, and that is on purpose

`npm test` gives a different answer depending on what sits around this
checkout. The tests do not get any looser. Two things in the machine around the
repository decide the answer:

1. **Are the sibling checkouts there?** Some test files read `../sessiontwin`
   and `../stwin`, the plane's own rules and the runtime's source
   (`test/helpers/sibling.mjs`, and the README's "Running the tests" paragraph).
2. **Is `node_modules/` an install of this tree?** That means `npm ci` from this
   commit's `package-lock.json`, not a `node_modules/` copied from another
   checkout.

Pick one of the two layouts below. Do not mix them.

| layout | command | what a healthy tree gives |
|---|---|---|
| side by side: `<dir>/morning`, `<dir>/stwin`, `<dir>/sessiontwin`, after `npm ci` in morning | `npm test` | exit 0, `# fail 0` |
| morning alone (a fresh clone, or CI), after `npm ci` | `MORNING_TEST_SIBLINGS=absent npm test` | exit 0, `# fail 0`; the tests that read a sibling are skipped, and each skip names the file it needed |

Anything else is a harness failure, and the suite says so loudly:

- **Siblings absent and not declared:** the tests that need a sibling fail
  with `HARNESS: sessiontwin/… is not beside morning — looked in: …` (or
  `stwin/…`), and that message names the fix. The tests left in a suite whose
  setup threw this error are reported as `cancelledByParent` ("test did not
  finish before its parent and was cancelled"). So the summary shows both
  `# fail` and `# cancelled`. It is one cause, not two.
- **A `node_modules/` that is not an install of this tree:** these fail by name:
  - `node_modules/stwin was installed from the tarball this tree vendors`
  - `the vendored runtime is the runtime that is actually installed`
    (`test/a-vendored-runtime-that-drifted-is-not-the-runtime.test.js`)

  A test whose behaviour depends on the runtime version can fail as well. In
  the run below that was `an employee runs its own repository's tests without
  a human`. The fix is `npm ci`. Do not loosen the test.

### Measured, 2026-10-29

These runs were made as an unprivileged user under `env -i`, with HOME and
TMPDIR of the run's own, on Linux. The commit was `415394f`, with stwin
`53cb928` and sessiontwin `e785996` as siblings where present. Each row
changes one thing.

| siblings | `node_modules/` | `MORNING_TEST_SIBLINGS` | exit | tests | fail | cancelled |
|---|---|---|---|---|---|---|
| present | `npm ci` of this tree | unset | 0 | 2931 | 0 | 0 |
| absent | copied from a checkout installed 2026-10-24 | unset | 1 | 2931 | 20 | 20 |
| absent | `npm ci` of this tree | unset | 1 | 2931 | 17 | 20 |
| absent | copied from a checkout installed 2026-10-24 | `absent` | 1 | 2911 | 3 | 0 |
| absent | `npm ci` of this tree | `absent` | 0 | 2911 | 0 | 0 |

How the rows add up:

- The 20 failed and 20 cancelled in the second row are the third row's
  HARNESS results (17 failed, 20 cancelled by their parent) plus the fourth
  row's 3 stale-runtime failures.
- In the third row, every failing test that was not cancelled carried a
  `HARNESS:` error.
- The copied `node_modules/stwin` had been installed from an older
  `vendor/stwin-0.1.0.tgz`. It has the same name and version as the current
  tarball, but a different integrity hash from the one in `package-lock.json`.

This is how one commit gave "0 failures" in one session and "20 failures, 20
cancelled" in another. Both runs were correct for the layout they ran in.

### Before you report a red suite

- Say which layout you ran, and give the exit code and the `# fail` /
  `# cancelled` lines.
- If every failure says `HARNESS:`, or the failure is one of the two
  installed-runtime names above, you have a machine condition. Fix the
  layout. It is not a finding against the code.
- A failure that is neither of those is a real result. Report it by name.

## AI-assisted contributions

Contributions written with an AI coding tool are welcome here, on the same
terms as any other contribution.

- **Say which tool you used.** Name it in the pull request description (for
  example "written with Claude Code"), and say which parts it wrote.
- **The person who opens the pull request is accountable for it**, whoever or
  whatever typed it. You answer the review, and you fix what it breaks.
- **Proof is a test, not a statement.** For a fix, show a test that fails
  without your change and passes with it, and paste both outputs. Then run the
  full suite (`npm test` in the layout you use, see above) and paste its summary. "The AI checked it" is not
  evidence, and neither is "all tests pass" without the output.
- **Never loosen a test, and never edit what grades you** (a test, a grader or
  a CI workflow) to make your change pass. If a check refuses work you believe
  is correct, say so in the pull request and leave the check alone.

### Asking the repository bot (`@claude`)

When a maintainer has enabled the bot on this repository, you can write
`@claude` in an issue or in a pull request comment. **The bot answers
questions and reviews; it does not change code.**

- **Anyone who is not a maintainer can ask.** The bot reads the repository and
  replies in the thread. It cannot run commands, change files, push or open a
  pull request.
- **No coding job, for anyone.** A maintainer's `@claude` runs nothing for
  now. The coding job is deferred until it is verified on a real GitHub
  runner, for two reasons found in review: its commit tool could read
  `.git/config`, where the action writes its token, and commit it (NEW-A);
  and CI on the pull request it opened would have run with the default token
  permissions (NEW-B). The bot never pushes, and it never merges.
- **Never on a pull request from a fork.** On a pull request from a fork, the
  bot does not run, for anyone, maintainers included: the fork's files would
  be in the checkout next to the key. If your question is about a fork's pull
  request, ask in an issue. A pull request whose branch is in this repository
  gets the bot as above.

Until a maintainer has installed the Claude GitHub App and added the key,
`@claude` does nothing. The bot follows this file. Its workflow is the repository's one bot workflow,
`.github/workflows/claude.yml` at the repository root, and the root
`test/the-repository-bot-is-gated.test.js` checks who can reach the ask job and that no job can write.

## Conduct

This project follows the code of conduct in
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
