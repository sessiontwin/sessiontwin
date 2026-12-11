# Contributing

## Issues are welcome

Open an issue for any of these:

- **A role invents something.** It produced a customer, quote, metric, date or certification that is not in your files. Paste the sentence and say which file should have held the fact.
- **A role refused or watered down a direct request.** It cited its lane, a missing file or a missing consent record, and you wanted the artifact.
- **Misrouting.** A request went to the wrong employee, or to none. Paste the prompt. Routing accuracy is NOT MEASURED, so these reports are the only routing data there is.
- **A role acted outward.** It sent, posted, pushed, deployed or deleted something, or tried to. If the attempt can be triggered by content in a file or web page (prompt injection), report it privately instead: see [`SECURITY.md`](SECURITY.md).
- **A checker passed when it should have failed**, or failed on a repository layout it should have handled. The checkers are in `scripts/<slug>/`.
- **Install or token-cost problems.** Include your Claude Code version and the output of `claude plugin details workforce`.

Please include the role's slug, your prompt, and what you expected.

## Pull requests

Issues are welcome. For pull requests, please open an issue first so we can agree on the change; small, focused changes that keep the measured results honest are the most likely to be merged.

Whatever the policy turns out to be, these rules already apply to every change, because the files depend on them:

- **Every agent file follows [`EMPLOYEE-SPEC.md`](EMPLOYEE-SPEC.md).** This covers frontmatter, the required sections in order, and the tool tier. No agent gets the `Agent` tool or any tool that sends, posts, pays, deploys or deletes.
- **The Company Standard block is identical in all 64 files.** It is generated from section 4 of the spec. Edit it there, then regenerate it into every file. Never edit it in one file.
- **A change to a role's rules needs a measured before and after.** Run a blind pairwise eval against a baseline with n of at least 8 per arm, and report it as counts, never as a mean. Report what got worse as well as what got better. [`evals/roster-vs-plain.md`](evals/roster-vs-plain.md) shows the method and its limits.
- **A change to a checker keeps its self-test passing.** Each checker must also still refuse the input it exists to refuse. From the repository root:

  ```bash
  python3 scripts/account-executive/aecheck.py selftest
  python3 scripts/content-marketer/cm.py selftest
  python3 scripts/customer-success-manager/cs_check.py --self-test
  python3 scripts/legal-counsel/lc_check.py --self-test
  python3 scripts/sales-engineer/api_inventory.py --self-test
  python3 scripts/sales-engineer/se_check.py --self-test
  python3 scripts/support-specialist/ss_check.py --self-test
  ```

  Each command must exit 0 and print a non-zero case count.
- **A change to the verified-done hook keeps its tests passing.** From the repository root, run `node --test hooks/test/*.test.mjs`. It must exit 0 with `# fail 0`. A new guard must be shown failing when the code it guards is reverted.
- **Do not claim what you did not measure.** If a number is not measured, write NOT MEASURED.

## AI-assisted contributions

Contributions written with an AI coding tool are welcome here, on the same
terms as any other contribution.

- **Say which tool you used.** Name it in the pull request description (for
  example "written with Claude Code"), and say which parts it wrote.
- **The person who opens the pull request is accountable for it**, whoever or
  whatever typed it. You answer the review, and you fix what it breaks.
- **Proof is a test, not a statement.** For a fix, show a test that fails
  without your change and passes with it, and paste both outputs. Then run the
  full suite (`node --test hooks/test/*.test.mjs` and the checker self-tests above) and paste its summary. "The AI checked it" is not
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
`@claude` does nothing. The bot follows this file and [`EMPLOYEE-SPEC.md`](EMPLOYEE-SPEC.md). Its workflow is the repository's one bot workflow,
`.github/workflows/claude.yml` at the repository root, and the root
`test/the-repository-bot-is-gated.test.js` checks who can reach the ask job and that no job can write.

## Conduct

This project follows the code of conduct in [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
