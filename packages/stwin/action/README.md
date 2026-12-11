# stwin verify — a GitHub Action

The [stwin done gate](../plugin/README.md) refuses "done" on the author's machine
until the check you committed passes. Its receipt ends with *local, unsigned: this
receipt proves nothing off this machine*, because Claude runs as the same user
and can rewrite it.

This Action runs the same check, `check()` from
[`plugin/lib/gate.mjs`](../plugin/lib/gate.mjs) with stwin's own verifier, on a
GitHub Actions runner, where the agent that wrote the change never had a shell.
GitHub keeps the run, its log and its job summary. That is the receipt off the
machine.

## What it grades, and against what

- **The work:** the checked-out pull request head (or pushed commit).
- **The bar:** `.stwin/done-when` (or the test command the project's committed
  config declares) **as committed in the base**: the merge-base of the pull
  request with its target branch, or the commit before a push.
- **The base's test files are put back before the bar runs.** A pull request that
  edits the bar to `true`, deletes the failing test, or edits it to assert nothing
  is still graded by the base's bar and the base's test. Each of those is a case
  in [`test/the-verify-action-grades-a-pull-request-against-its-base-bar.test.js`](../test/the-verify-action-grades-a-pull-request-against-its-base-bar.test.js).

| verdict | step | meaning |
|---|---|---|
| `PASS` | succeeds | the bar passed on a clean copy of the work |
| `FAIL` | fails | the bar ran and failed; the failing test names are listed |
| `INCONCLUSIVE` | fails (`inconclusive: pass` to let it through) | the check could not tell; never reported as PASS or FAIL |
| `NOT_CHECKED` | fails | nothing was graded (no bar committed, no base in the checkout); says why |

## Install

Commit a bar (once), then add one workflow:

```bash
mkdir -p .stwin && echo "npm test" > .stwin/done-when
git add .stwin/done-when && git commit -m "stwin: done-when"
```

```yaml
# .github/workflows/stwin-verify.yml
name: stwin verify
on:
  pull_request:
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
        with:
          fetch-depth: 0          # the base must be in the checkout
          persist-credentials: false
      - uses: sessiontwin/sessiontwin/packages/stwin/action@<a commit sha of this repository>
```

Pin the Action to a commit sha, as for any third-party Action. Make the job a
required status check in the branch protection rules, and a pull request cannot
merge while its bar is red.

Inputs: `base` (a commit to read the bar from, for events other than
`pull_request` / `push`), `inconclusive` (`fail` or `pass`), `working-directory`.
Outputs: `verdict`, `receipt` (path of the receipt JSON on the runner; keep it
with `actions/upload-artifact` if you want the file as well as the summary).

## Trust model

- **Use `on: pull_request`, never `pull_request_target`.** The Action runs the
  project's committed test command, which is the pull request's code. Under
  `pull_request` a fork's run gets a read-only token and no secrets, as any CI
  does. Under `pull_request_target` it would run untrusted code with your
  secrets.
- **It proves what the runner saw, not more.** The verifier still executes the
  project's own code, so a change that disarms an assertion in product code
  rather than in a test file is not caught (KNOWN-LIMITS). What it adds over the
  plugin is that the verdict is computed where the author's agent cannot rewrite
  it, and kept by GitHub.
- **It opens no network connection itself.** The verifier's install step
  (`npm ci --ignore-scripts` in the clean copy) fetches the project's
  dependencies from its registry. On Linux each graded command runs in its own
  network namespace where the runner allows unprivileged user namespaces; where
  it does not, the verifier says the write-deny is not contained, and a run of
  two or more graded commands is INCONCLUSIVE rather than PASS.

## Measured, and not

- PASS (participant-executed): the test file above, 12 cases, on Linux with the
  GitHub runner's environment and event payload reproduced locally; three
  mutations (base taken from the pull request itself; INCONCLUSIVE or FAIL
  exiting 0) each turn it red.
- **NOT_MEASURED: a run on GitHub's own runners.** This repository's Actions do
  not run (billing), so the composite step, `GITHUB_ACTION_PATH` and the
  runner's user-namespace setting are code-read only.
