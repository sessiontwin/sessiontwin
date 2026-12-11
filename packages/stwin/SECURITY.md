# Security

This runtime's trust boundary is documented, deliberately, in the README —
its "Limits" section lists the defeats we know about,
because a trust product that hides its attack surface is asking you to take
the one thing it exists to remove: someone's word.

## Reporting

Report privately through the repository's **Security** tab (**Report a
vulnerability**), or to the security contact named in the SECURITY.md at the
root of this repository ([`../../SECURITY.md`](../../SECURITY.md)). The
Security tab opens a private advisory that only you and the maintainers can
read.

Please do not put an undisclosed vulnerability in a public issue, discussion
or pull request. If the Security tab shows no **Report a vulnerability**
button, private reporting has not been switched on there; the security
contact named in the root SECURITY.md still reaches us.

Send a reproduction. You do not need a polished writeup — a sequence of
commands that makes the runtime do something this repository's documents say
it cannot do is a complete report. If it touches the governed path (policy,
capabilities, the ledger, verification, recovery), say so in the title.

## What you can expect

- **Acknowledgement within 72 hours** of your report.
- **A public advisory within 7 days of a confirmed report.** Once we have
  reproduced it, we publish a GitHub security advisory within 7 days that
  states what the defect lets an agent do and which versions it affects. This
  is a promise about telling people, not a promise about fixing it: the
  advisory goes out on time whether or not a fix exists yet, and it says
  plainly when one does not.
- **Credit**, in the advisory, unless you ask not to be named.
- If we miss either deadline and have not told you why, you are free to
  publish.

## What happens to a confirmed finding

The same thing that happens to every defeat in this repository's history:

1. It is recorded with its reproduction in a finding record under `docs/`,
   as the verifier escape is recorded in
   [`docs/FINDING-2026-08-25-verifier-executes-participant-code.md`](docs/FINDING-2026-08-25-verifier-executes-participant-code.md),
   and while it is open it is listed in
   [`docs/launch/KNOWN-LIMITS.md`](docs/launch/KNOWN-LIMITS.md).
2. The fix ships with an attack test in `test/attack/` that fails if the
   defeat silently returns.
3. The README's "Limits" section is updated if the boundary moved.

A fix without a guard is not a fix here; a guard nobody watched refuse is
not a guard. Both rules exist because this repository has already made both
mistakes and wrote them down.

## Known open issues

These are already known. A report that restates one of them is welcome, but
it is not a new vulnerability. A report that shows one of them reaching
further than the documents below say is.

**The verifier runs code the agent wrote.** Your `--done-when` command runs
the agent's own code, such as its test suite, with the verifier's authority.
The effect plane governs the agent, not the verifier. Some vectors in this
class are detected and the verdict is downgraded to INCONCLUSIVE; that is
detection, not prevention, and the class is open. The record is
[`docs/FINDING-2026-08-25-verifier-executes-participant-code.md`](docs/FINDING-2026-08-25-verifier-executes-participant-code.md),
and the plain-language summary is
[`docs/launch/KNOWN-LIMITS.md`](docs/launch/KNOWN-LIMITS.md). Read the latter
before you trust a PASS.

**Known open issues in the hook layer.** The pre-tool hook can currently let
a tool call through ungoverned in two situations: when the hook's own input
is malformed, and when several hooks run at the same time and one of them
reads the ledger while another is still writing to it. In both cases the
call proceeds instead of being refused. Both have been reproduced. The fix,
which makes the hook refuse in these cases, is pending and not shipped. Until it ships, treat "the hook was installed" as weaker than
"every call was governed".

## Scope notes

- The participant is untrusted by design; findings of the form "the agent
  can do X inside its own workspace" are only findings if X crosses the
  governed path or the documented trust boundary.
- **Hook fail-open branches that remain on purpose** are inventoried in the
  README under "Hook fail-open inventory" (wrong-repo install, forged ledger /
  status 8, no-mission pass-through). A mute fail-open is a governed-path
  escape; a named one is a documented residual. Closed branches are guarded by
  `test/attack/a-hook-that-cannot-govern-does-not-shrug.test.js`.
- The ledger head is **keyed by default** (HMAC under `~/.stwin/keys/ledger-hmac`).
  The README states exactly what that does and does not catch — in short, it
  defeats an offline rewrite by someone without the key, and does not defeat a
  local process running as the same user, because that process can read the
  key. The ledger is **not** tamper-proof and must never be described that way.
  Reports that restate the documented boundary are appreciated but not
  vulnerabilities; reports that cross it are — including any path that
  silently disables keying, since a degradation the operator cannot see is
  worse than one they can.
