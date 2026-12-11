# Contributing to stwin

Thank you for looking. This file is short on purpose: the rules that matter
here are in [`CLAUDE.md`](CLAUDE.md) (the same text is in
[`AGENTS.md`](AGENTS.md)), and each one is there because someone already made
that mistake in this repository.

## Run the suite

You need Node and git. There are no dependencies to install.

```bash
npm test
```

Only Node 22 has been measured (see the README's [Limits](README.md#limits)).
The suite takes minutes, not seconds. A run with little free disk can exit
non-zero without naming a failing test; check free space before you believe
such a run.

The demos are the product's own end-to-end checks. Run them too when you touch
the runtime:

```bash
npm run demo
npm run night
npm run twin
```

## Say what you measured

Reports, pull request descriptions and test output here use four words, and
they are not synonyms:

- **PASS**: you ran it and it passed.
- **FAIL**: you ran it and it failed.
- **NOT_MEASURED**: it did not run. A skipped test is NOT_MEASURED, never a
  pass.
- **UNVERIFIED**: someone says it is true, and nothing checked it.

The runtime's own verifier answers PASS, FAIL or INCONCLUSIVE. INCONCLUSIVE
means it could not tell, and it is never rounded up to PASS.

## Before you open a pull request

The checklist is at the end of [`CLAUDE.md`](CLAUDE.md), under "Before you
claim something works". In short:

- the suite is green, and you ran it;
- for a fix: revert the fix alone, and a test you can name goes red. Paste
  that output in the pull request;
- you can say which value differs between the healthy run and the broken one
  (rule 4);
- a test that spawns a process asserts the process ran (rule 5, `must()` in
  `test/helpers/spawn.js`);
- a check you add can be shown to refuse when it should (rules 11 and 13);
- a guard over README prose is tested against a re-worded restatement of the
  claim it forbids (rule 9);
- anything you did not finish or did not measure is written down (rule 10).

Never loosen a test to make it pass. If a check refuses something you believe
is correct, say so in the pull request and leave the check alone.

## Security issues

Do not open a public issue for a vulnerability. See [`SECURITY.md`](SECURITY.md).

## AI-assisted contributions

Contributions written with an AI coding tool are welcome here, on the same
terms as any other contribution.

- **Say which tool you used.** Name it in the pull request description (for
  example "written with Claude Code"), and say which parts it wrote.
- **The person who opens the pull request is accountable for it**, whoever or
  whatever typed it. You answer the review, and you fix what it breaks.
- **Proof is a test, not a statement.** For a fix, show a test that fails
  without your change and passes with it, and paste both outputs. Then run the
  full suite (`npm test`) and paste its summary. "The AI checked it" is not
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
`@claude` does nothing. The bot follows [`CLAUDE.md`](CLAUDE.md) and this file. Its workflow is the repository's one bot workflow,
`.github/workflows/claude.yml` at the repository root, and the root
`test/the-repository-bot-is-gated.test.js` checks who can reach the ask job and that no job can write.

## Conduct

This project follows the code of conduct in
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## Licence of your contribution

stwin is licensed under Apache-2.0 ([`LICENSE`](LICENSE)). Unless you say
otherwise, a contribution you submit is licensed under the same terms, as
section 5 of the licence says. There is no contributor licence agreement and no
`Signed-off-by` line to add.
