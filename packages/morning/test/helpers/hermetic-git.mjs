/**
 * A test's git, and every git its children run, reads no operator config.
 *
 * What was measured, and where (the M7 verifier, 2026-10-21, a Linux
 * container, git 2.43): R1 and D4 run the demo participant, whose `git
 * commit` runs with the inherited environment, as a real participant's does. They also move HOME to a scratch
 * directory, so ~/.gitconfig — and whatever it says about signing — is never
 * read. Their 8 failures there were `Author identity unknown`: no identity
 * anywhere. The GIT_AUTHOR_* / GIT_COMMITTER_* variables below are what fixed
 * them; git's own variables outrank every config file and need none.
 *
 * NOT measured as a cause of those 8: a global `commit.gpgsign=true`. Moving
 * HOME does not reach every global config git reads — GIT_CONFIG_GLOBAL in the
 * operator's environment and $XDG_CONFIG_HOME/git/config still are — and with
 * signing on there the participant's commit runs their signer, which fails
 * outside their session, and the run reads as a product FAILED. So
 * GIT_CONFIG_GLOBAL=/dev/null (no global config at all) is set too. It is
 * load-bearing only on such a machine, and
 * test/the-test-harness-git-reads-no-operator-config.test.js plants one by
 * each route and watches this refuse it. The product is right to honour them
 * signing config in their repository; a test is wrong to inherit it.
 *
 * System config is left alone: it is where a host marks a repository safe
 * (see lib/git.js). Returns the restore.
 *
 * @returns {() => void}
 */
const HERMETIC = Object.freeze({
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "morning test",
  GIT_AUTHOR_EMAIL: "test@morning.invalid",
  GIT_COMMITTER_NAME: "morning test",
  GIT_COMMITTER_EMAIL: "test@morning.invalid",
});

export function hermeticGit() {
  const prev = Object.fromEntries(Object.keys(HERMETIC).map((k) => [k, process.env[k]]));
  Object.assign(process.env, HERMETIC);
  return () => {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  };
}
